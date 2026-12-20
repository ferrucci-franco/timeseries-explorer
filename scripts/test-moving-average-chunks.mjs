// The moving average fed a chunk at a time gives the doubles the array
// function gives, however the series is cut.
//
//   node scripts/test-moving-average-chunks.mjs
//
// The incremental form (createMovingAverage) is what the chunked executor runs
// over a file too large to hold, and what computeMovingAverage runs over an
// array. Checked here, bit for bit:
//   · the array function against the loop it runs, written out below: the
//     running sum compensated (Neumaier), started again when the window
//     holds no finite sample;
//   · its accuracy: after a spike of 1e16 or a netCDF fill value (9.97e36)
//     leaves the window, the means are those of the window, recomputed;
//   · chunks of 1, 2, 7, 1000 rows and random sizes against one push, with
//     windows wider than the series, holes, ±∞ and values whose sum overflows;
//   · the moving-average detrend, its fit points included, the same way.
import assert from 'node:assert/strict';
import { computeMovingAverage, createMovingAverage } from '../src/compute/kernels/moving-average.js';
import { computeDetrend, createMovingAverageDetrend, normalizeDetrendWindow } from '../src/compute/kernels/detrend.js';
import { normalizeMovingAverageWindow } from '../src/compute/kernels/shared.js';

// The kernel's loop, written out plainly (the incremental form below must give
// its doubles however the series is cut). Before 2026-12-20 the sum was not
// compensated: a spike's absorbed low bits were lost when it left the window.
function referenceMovingAverage(values, params = {}) {
    const n = values.length;
    const window = normalizeMovingAverageWindow(params.window, n);
    const left = Math.floor((window - 1) / 2);
    const right = window - left - 1;
    const out = new Float64Array(n).fill(NaN);
    let start = 0;
    let end = -1;
    let sum = 0;
    let comp = 0;
    let count = 0;
    const add = (value) => {
        const total = sum + value;
        comp += Math.abs(sum) >= Math.abs(value) ? (sum - total) + value : (value - total) + sum;
        sum = total;
    };
    for (let i = 0; i < n; i++) {
        const nextStart = i - left > 0 ? i - left : 0;
        const nextEnd = i + right < n - 1 ? i + right : n - 1;
        while (end < nextEnd) {
            const value = values[++end];
            if (Number.isFinite(value)) { add(value); count++; }
        }
        while (start < nextStart) {
            const value = values[start++];
            if (Number.isFinite(value)) {
                add(-value);
                if (--count === 0) { sum = 0; comp = 0; }
            }
        }
        out[i] = count ? (sum + comp) / count : NaN;
    }
    return out;
}

// The mean of each window, summed afresh with the compensation: what every
// output must be, to 1e-12 of its size.
function windowMeans(values, requested) {
    // A window wider than the series shrinks to it, as the kernel's does.
    const window = normalizeMovingAverageWindow(requested, values.length);
    const left = Math.floor((window - 1) / 2);
    const right = window - left - 1;
    return Float64Array.from(values, (_, i) => {
        let sum = 0; let comp = 0; let count = 0;
        for (let j = Math.max(0, i - left); j <= Math.min(values.length - 1, i + right); j++) {
            const value = values[j];
            if (!Number.isFinite(value)) continue;
            const total = sum + value;
            comp += Math.abs(sum) >= Math.abs(value) ? (sum - total) + value : (value - total) + sum;
            sum = total;
            count++;
        }
        return count ? (sum + comp) / count : NaN;
    });
}

function referenceDetrend(values, windowParam) {
    const n = values.length;
    const out = new Float64Array(n).fill(NaN);
    const window = normalizeDetrendWindow(normalizeDetrendWindow(windowParam), n);
    const baseline = referenceMovingAverage(values, { window });
    let used = 0;
    for (let i = 0; i < n; i++) {
        if (!Number.isFinite(values[i]) || !Number.isFinite(baseline[i])) continue;
        out[i] = values[i] - baseline[i];
        used++;
    }
    return { values: out, used };
}

let seed = 11;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

function series(n, kind) {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let v = Math.sin(i / 37) * 100 + random() * 3 + i / 50;
        if (kind === 'holes' && (i % 11 === 3 || (i > n / 3 && i < n / 3 + 40))) v = NaN;
        if (kind === 'wild') {
            if (i % 97 === 5) v = Infinity;
            else if (i % 89 === 7) v = -Infinity;
            else if (i % 13 === 0) v = NaN;
            else if (i % 31 === 1) v = (i % 2 ? 1 : -1) * 1.7e308;
        }
        out[i] = v;
    }
    return out;
}

const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
function assertBitwise(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!same(actual[i], expected[i])) assert.fail(`${label}: row ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
}

// Feed `values` cut by `sizes` (a number, or a function giving each size).
function chunked(kernel, values, sizes) {
    const parts = [];
    let at = 0;
    let k = 0;
    while (at < values.length) {
        const size = typeof sizes === 'function' ? sizes(k++) : sizes;
        const piece = values.subarray(at, Math.min(values.length, at + size));
        parts.push(kernel.push(piece));
        at += piece.length;
    }
    parts.push(kernel.flush());
    const out = new Float64Array(parts.reduce((n, part) => n + part.length, 0));
    let pos = 0;
    for (const part of parts) { out.set(part, pos); pos += part.length; }
    return out;
}

const cuts = [1, 2, 7, 1000, k => 1 + Math.floor(random() * 300), k => (k % 2 ? 0 : 5)];
const windows = [2, 3, 4, 21, 22, 101, 999, 5000, 0, -3, 'x', 1e9];
const lengths = [0, 1, 2, 3, 20, 21, 22, 1003, 6000];
let checked = 0;

for (const kind of ['plain', 'holes', 'wild']) {
    for (const n of lengths) {
        const values = series(n, kind);
        for (const window of windows) {
            const params = { window };
            const expected = referenceMovingAverage(values, params);
            assertBitwise(computeMovingAverage(values, params), expected, `array, ${kind}, n=${n}, window=${window}`);
            // A plain array in, as the worker can hand it.
            assertBitwise(computeMovingAverage(Array.from(values), params), expected, `JS array, ${kind}, n=${n}, window=${window}`);
            for (const cut of cuts) {
                const label = `chunks of ${typeof cut === 'function' ? 'varying size' : cut}, ${kind}, n=${n}, window=${window}`;
                assertBitwise(chunked(createMovingAverage(params), values, cut), expected, label);
                checked++;
            }
            if (typeof window === 'number' && window >= 3) {
                const ref = referenceDetrend(values, window);
                const report = computeDetrend(values, null, { method: 'movingAverage', window });
                if (n) {
                    assertBitwise(report.values, ref.values, `detrend, ${kind}, n=${n}, window=${window}`);
                    assert.equal(report.fitPoints, ref.used, `detrend fit points, ${kind}, n=${n}, window=${window}`);
                }
                for (const cut of [1, 7, 1000]) {
                    const detrend = createMovingAverageDetrend({ window });
                    assertBitwise(chunked(detrend, values, cut), ref.values, `detrend in chunks of ${cut}, ${kind}, n=${n}, window=${window}`);
                    assert.equal(detrend.used, ref.used, `detrend fit points in chunks of ${cut}`);
                }
            }
        }
    }
}
console.log(`moving average: the incremental form matches the array loop bit for bit (${checked} cuts, windows wider than the series, holes, ±∞, overflow)`);

// Outputs trail the input by `right` samples once a window's worth has come,
// and nothing is held beyond a window.
{
    const average = createMovingAverage({ window: 5 });
    assert.equal(average.push(new Float64Array([1, 2, 3, 4])).length, 0, 'below a window: nothing yet');
    const out = average.push(new Float64Array([5, 6]));
    assert.equal(average.lag, 2, 'window 5 looks 2 ahead');
    assert.equal(out.length, 4, '6 in, 2 still waiting');
    assert.equal(average.flush().length, 2, 'the last 2 at the end');
    assert.throws(() => average.push(new Float64Array([1])), /after flush/, 'a flushed kernel takes nothing more');
}
console.log('moving average: outputs trail the input by half a window, and a flush closes it');

// Accuracy: a spike, or a fill value nobody masked, leaves the window and the
// means after it are those of the window. The plain running sum gave six zeros
// and -0.5 for a signal of ones after 1e16, in one push and in chunks alike.
{
    const cases = [
        ['spike first', Float64Array.from([1e16, 1, 1, 1, 1, 1, 1, 1, 1])],
        ['spike last', Float64Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1e16])],
        ['fill value with holes', Float64Array.from({ length: 400 }, (_, i) => (i === 37 ? 9.96921e36 : i % 23 === 4 ? NaN : Math.sin(i / 7) * 3 + 0.25))],
        ['alternating spikes', Float64Array.from({ length: 300 }, (_, i) => (i % 50 === 10 ? (i % 100 === 10 ? 1e20 : -1e20) : 1 + (i % 7) * 1e-3))],
    ];
    for (const [label, values] of cases) {
        for (const window of [3, 5, 21]) {
            const want = windowMeans(values, window);
            const whole = computeMovingAverage(values, { window });
            for (const cut of [1, 7, 64]) {
                const average = createMovingAverage({ window });
                const parts = [];
                for (let at = 0; at < values.length; at += cut) parts.push(average.push(values.subarray(at, at + cut)));
                parts.push(average.flush());
                const chunked = Float64Array.from(parts.flatMap(part => [...part]));
                assertBitwise(chunked, whole, `${label}, window ${window}, chunks of ${cut}`);
            }
            for (let i = 0; i < values.length; i++) {
                if (Number.isNaN(want[i])) { assert.ok(Number.isNaN(whole[i]), `${label} [${i}]`); continue; }
                assert.ok(Math.abs(whole[i] - want[i]) <= 1e-12 * Math.max(Math.abs(want[i]), 1e-300),
                    `${label}, window ${window} [${i}]: ${whole[i]}, the window's mean is ${want[i]}`);
            }
        }
    }
    // Saved and loaded between chunks (live update): the same doubles.
    const values = cases[2][1];
    const average = createMovingAverage({ window: 21 });
    const first = average.push(values.subarray(0, 150));
    const saved = average.save();
    average.flush();
    average.load(saved);
    const rest = [...average.push(values.subarray(150)), ...average.flush()];
    assertBitwise(Float64Array.from([...first, ...rest]), computeMovingAverage(values, { window: 21 }), 'saved and loaded');
    console.log('moving average: a spike or a fill value that left the window leaves no trace in the means after it');
}
