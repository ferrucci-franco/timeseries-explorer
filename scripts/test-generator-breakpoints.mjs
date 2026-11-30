// A shape's jumps fall on the samples they were asked for.
//
//   node scripts/test-generator-breakpoints.mjs
//
// A sawtooth at 50 Hz sampled at 1 kHz has 20 samples a tooth, and it had one
// tooth of 21: at sample 580, t = 0.58 and 50*t is 28.999999999999996 in
// doubles, a hair under 29, so mod(50*t, 1) was 0.99999… where 0 was meant.
// That happens whenever the frequency and the sampling have a whole ratio,
// which is how a signal is usually asked for.
//
// floor(), mod() and step(a - b) now read a value that is a whole number (or
// each other) to 14 digits as exactly that (src/expr/compile.js,
// WHOLE_TOLERANCE). This checks:
//
//   · the three functions against their definition, at the hair and away
//     from it, and what they leave alone (whole numbers, NaN, infinities,
//     values no nearer a whole number than the tolerance);
//   · the compiled formula against those reference functions, bit for bit;
//   · every periodic card at commensurate pairs of frequency and sampling —
//     50 Hz @ 1 kHz, 10 Hz @ 1 kHz, 60 Hz @ 44.1 kHz, a day @ 10 min, 20 ms @
//     1 ms… — sample i is sample i + period, and each jump is on its sample;
//   · the square's duty edge, for duties that fall on a sample;
//   · a step and a ramp that start on a sample start on that sample, with the
//     sampling given as a frequency or as a period;
//   · away from the breakpoints nothing changed: at a ratio that is not
//     whole, every sample is the double the plain formula gives.
import assert from 'node:assert/strict';
import { WHOLE_TOLERANCE, compileFormula, tolerantFloor, tolerantMod, tolerantStepOfDifference } from '../src/expr/compile.js';
import { axisLength, buildElapsed } from '../src/generator/axis.js';
import { generateSignals } from '../src/generator/generate.js';
import { defaultValues, signalCard, signalFormula } from '../src/generator/signals.js';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const same = (actual, expected, message) => { assert.ok(Object.is(actual, expected), `${message}: ${actual}, expected ${expected}`); checks++; };

const below = x => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, x); v.setBigInt64(0, v.getBigInt64(0) + (x > 0 ? -1n : 1n)); return v.getFloat64(0); };
const above = x => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, x); v.setBigInt64(0, v.getBigInt64(0) + (x > 0 ? 1n : -1n)); return v.getFloat64(0); };

// ── The defect, as it was ───────────────────────────────────────────────────
{
    const t = 580 / 1000;
    same(50 * t, 28.999999999999996, 'in doubles, 50 * 0.58 is a hair under 29');
    ok(50 * t - Math.floor(50 * t) > 0.99, 'so the plain mod is almost a whole period');
    same(tolerantMod(50 * t, 1), 0, 'and the mod of a formula is 0');
    same(tolerantFloor(50 * t), 29, 'its floor 29');
}

// ── floor() ─────────────────────────────────────────────────────────────────
same(WHOLE_TOLERANCE, 1e-14, 'the tolerance');
for (const whole of [1, 2, 29, 1000, 123456, 1e9, -1, -29, -1e6]) {
    same(tolerantFloor(whole), whole, `floor(${whole})`);
    same(tolerantFloor(below(whole)), whole, `floor of the double below ${whole}`);
    same(tolerantFloor(above(whole)), whole, `floor of the double above ${whole}`);
    same(tolerantFloor(whole * (1 - 4e-15)), whole, `floor of ${whole} less 4e-15 of itself`);
    // Outside the tolerance: the plain floor.
    const short = whole * (1 - 3e-14);
    same(tolerantFloor(short), Math.floor(short), `floor of ${whole} less 3e-14 of itself is the plain floor`);
}
for (const x of [0.5, 0.999, 0.99999999999, 1.5, 2.25, -0.5, -0.001, -2.75, 28.9999, 1e-300, 0.1 + 0.2, Math.PI, -Math.PI, 123456.789]) {
    same(tolerantFloor(x), Math.floor(x), `floor(${x}) is the plain floor`);
}
same(tolerantFloor(0), 0, 'floor(0)');
same(tolerantFloor(-0), -0, 'floor(-0) keeps its sign');
same(tolerantFloor(1 - 1e-15), 1, 'floor of a hair under 1');
same(tolerantFloor(-1e-15), 0, 'floor of a hair under 0');
same(tolerantFloor(1e-15), 0, 'floor of a hair over 0');
same(tolerantFloor(NaN), NaN, 'floor(NaN)');
same(tolerantFloor(Infinity), Infinity, 'floor(∞)');
same(tolerantFloor(-Infinity), -Infinity, 'floor(-∞)');
// Past 1e14 a double has no two digits left after the point, and the
// tolerance is a whole unit: the plain floor.
for (const x of [1e14 + 0.99, 1e14 + 0.5, 4503599627370495.5, 2 ** 53, 1e300, -1e15 - 0.5]) {
    same(tolerantFloor(x), Math.floor(x), `floor(${x}) is the plain floor`);
}
// A time in seconds since 1970: a whole second within 17 µs of one, and not
// a millisecond before.
same(tolerantFloor(1.7e9 + 0.99999), 1.7e9 + 1, 'ten microseconds before a second of the epoch counts as that second');
same(tolerantFloor(1.7e9 + 0.999), 1.7e9, 'a millisecond before does not');

// ── mod() ───────────────────────────────────────────────────────────────────
const plainMod = (x, y) => x - y * Math.floor(x / y);
for (const [x, y] of [[0.3, 1], [7.25, 2], [-0.25, 1], [5.5, -3], [0.58, 0.02 + 1e-9], [Math.PI, 1], [1e6 + 0.123, 1], [0.999, 1], [0.001, 1], [100.5, 0.75]]) {
    same(tolerantMod(x, y), plainMod(x, y), `mod(${x}, ${y}) is x − y·floor(x/y), as it was`);
}
for (const [x, y] of [[50 * 0.58, 1], [0.58, 0.02], [0.3, 0.1], [0.7, 0.1], [below(29), 1], [above(29), 1], [-below(3), 1], [1 - 1e-16, 1], [1e-17, 1], [-1e-17, 1], [86400 * 3 - 1e-9, 86400]]) {
    same(tolerantMod(x, y), 0, `mod(${x}, ${y}) is 0`);
}
// Two whole numbers: exact arithmetic, whatever their size.
for (const [x, y] of [[7, 2], [-7, 2], [7, -2], [1700000000123456, 1000000], [1700000000999999, 1000000], [2 ** 53 - 1, 10], [86399999, 86400000], [5, 5], [0, 3]]) {
    same(tolerantMod(x, y), plainMod(x, y), `mod(${x}, ${y}) of two whole numbers is exact`);
}
same(tolerantMod(1700000000999999, 1000000), 999999, 'a count of microseconds keeps its remainder');
same(tolerantMod(5, 0), NaN, 'mod(x, 0)');
same(tolerantMod(0.5, 0), NaN, 'mod(x, 0), x not whole');
same(tolerantMod(NaN, 1), NaN, 'mod(NaN, 1)');
same(tolerantMod(1, NaN), NaN, 'mod(1, NaN)');
same(tolerantMod(Infinity, 1), NaN, 'mod(∞, 1)');
same(tolerantMod(0.5, Infinity), NaN, 'mod(x, ∞), as it was');
same(tolerantMod(0.5, 1), 0.5, 'mod(0.5, 1)');
same(tolerantMod(-0.5, 1), 0.5, 'mod(-0.5, 1) has the sign of the step');
same(tolerantMod(2.5, -1), -0.5, 'mod(2.5, -1)');

// ── step(a - b) ─────────────────────────────────────────────────────────────
same(tolerantStepOfDifference(5 * 0.000001, 0.000005), 1, 'step(t - 0.000005) at the fifth sample of a 1 µs period');
ok(5 * 0.000001 - 0.000005 < 0, 'where the plain difference is negative');
for (const [a, b, want] of [
    [1, 1, 1], [2, 1, 1], [1, 2, 0], [0, 0, 1], [-1, -1, 1], [below(0.2), 0.2, 1], [0.2, above(0.2), 1], [0.2 * (1 - 5e-15), 0.2, 1],
    [0.2 * (1 - 3e-14), 0.2, 0], [0.199, 0.2, 0], [-1e-300, 0, 0], [0, 1e-300, 0], [1e9 - 1e-6, 1e9, 1], [1e9 - 1e-4, 1e9, 0],
    [NaN, 1, NaN], [1, NaN, NaN], [Infinity, 5, 1], [5, Infinity, 0], [-Infinity, 5, 0], [5, -Infinity, 1], [Infinity, Infinity, NaN],
]) same(tolerantStepOfDifference(a, b), want, `step(${a} - ${b})`);

// ── The compiled formula is those functions ─────────────────────────────────
{
    let seed = 12345;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const corners = [0, -0, 1, -1, 29, below(29), above(29), 0.58, 0.02, 0.1, 0.3, 0.7, 0.000005, 5 * 0.000001, 1e-17, -1e-17, 1 - 1e-16, 5e13 + 0.5, 1e15, 1700000000999999,
        1000000, 86400, 0.25, 0.5, NaN, Infinity, -Infinity, 1e-300, 1e300, 2.5, -2.5, 7.999999999999999];
    const a = []; const b = [];
    for (const x of corners) for (const y of corners) { a.push(x); b.push(y); }
    for (let i = 0; i < 20000; i++) {
        const whole = Math.round((random() - 0.3) * 10 ** Math.floor(random() * 8));
        const step = [1, 0.1, 0.02, 0.25, 3, 1e-3, 7][Math.floor(random() * 7)];
        // Near a multiple of the step, on it, and anywhere.
        const kind = random();
        a.push(kind < 0.4 ? whole * step * (1 + (random() - 0.5) * 10 ** -Math.floor(11 + random() * 6)) : kind < 0.6 ? whole * step : (random() - 0.5) * 1000);
        b.push(step);
    }
    const columns = { a: Float64Array.from(a), b: Float64Array.from(b) };
    const variables = { a: { data: columns.a }, b: { data: columns.b } };
    const run = formula => compileFormula(formula, variables, () => 'series').run(columns, {}, a.length);
    const compare = (formula, reference) => {
        const got = run(formula);
        for (let i = 0; i < a.length; i++) {
            if (!Object.is(got[i], reference(columns.a[i], columns.b[i]))) {
                assert.fail(`${formula} at a=${columns.a[i]}, b=${columns.b[i]}: ${got[i]}, expected ${reference(columns.a[i], columns.b[i])}`);
            }
        }
        checks++;
    };
    compare('floor(a)', x => tolerantFloor(x));
    compare('floor(a / b)', (x, y) => tolerantFloor(x / y));
    compare('mod(a, b)', tolerantMod);
    compare('mod(a, 1)', x => tolerantMod(x, 1));
    compare('step(a - b)', tolerantStepOfDifference);
    compare('step(a - 0.2)', x => tolerantStepOfDifference(x, 0.2));
    // Anything but a difference: the sign of the operand, as it was.
    compare('step(a)', x => (x >= 0 ? 1 : (x < 0 ? 0 : NaN)));
    compare('step(a + b)', (x, y) => (x + y >= 0 ? 1 : (x + y < 0 ? 0 : NaN)));
    compare('step(-b + a)', (x, y) => (-y + x >= 0 ? 1 : (-y + x < 0 ? 0 : NaN)));
}

// ── The cards, at whole ratios of frequency and sampling ────────────────────
const hz = (value, unit = 'Hz') => ({ mode: 'frequency', value, unit });
const every = (value, unit) => ({ mode: 'period', value, unit });
const values = (axis, formula) => generateSignals({ axis, signals: [{ formula, seed: 1 }] }).signals[0].values;
const formulaOf = (id, axis, given) => {
    const card = signalCard(id);
    return signalFormula(id, { ...defaultValues(card, axis), ...given }, axis);
};
// [axis, the rhythm as typed, samples in a period]
const PAIRS = [
    [{ kind: 'seconds', rate: 1000, duration: 1 }, hz(50), 20],
    [{ kind: 'seconds', rate: 1000, duration: 2 }, hz(10), 100],
    [{ kind: 'seconds', rate: 1000, duration: 1 }, hz(250), 4],
    [{ kind: 'seconds', rate: 1000, duration: 1 }, hz(500), 2],
    [{ kind: 'seconds', rate: 44100, duration: 1 }, hz(60), 735],
    [{ kind: 'seconds', rate: 48000, duration: 0.5 }, hz(1, 'kHz'), 48],
    [{ kind: 'seconds', rate: 8000, duration: 2 }, hz(0.4, 'kHz'), 20],
    [{ kind: 'seconds', rate: 100, duration: 600 }, hz(0.1), 1000],
    [{ kind: 'seconds', rate: 1000, duration: 3000 }, hz(50), 20],
    [{ kind: 'seconds', rate: 1000, duration: 1 }, every(20, 'ms'), 20],
    [{ kind: 'seconds', step: 0.001, duration: 1 }, hz(50), 20],
    [{ kind: 'seconds', step: 0.001, duration: 1 }, every(20, 'ms'), 20],
    [{ kind: 'seconds', step: 0.0005, duration: 1 }, hz(100), 20],
    [{ kind: 'seconds', step: 0.003, duration: 6 }, every(30, 'ms'), 10],
    [{ kind: 'duration', step: 1, duration: 3600 }, every(1, 'min'), 60],
    [{ kind: 'duration', step: 0.5, duration: 600 }, every(20, 's'), 40],
    [{ kind: 'calendar', step: 600, duration: 14 * 86400 }, every(1, 'day'), 144],
    [{ kind: 'calendar', step: 3600, duration: 56 * 86400 }, every(1, 'week'), 168],
    [{ kind: 'calendar', step: 900, duration: 365 * 86400 }, every(12, 'h'), 48],
    [{ kind: 'calendar', step: 60, duration: 30 * 86400 }, every(1, 'day'), 1440],
];
const label = (axis, pair) => `${pair.value} ${pair.unit} ${pair.mode === 'period' ? 'period' : ''} @ ${axis.rate ? `${axis.rate} Hz` : `${axis.step} s`}`.replace('  ', ' ');

for (const [axis, frequency, period] of PAIRS) {
    const n = axisLength(axis);
    const where = label(axis, frequency);
    const periodic = (y, name, tolerance) => {
        for (let i = 0; i + period < n; i++) {
            if (!(Math.abs(y[i] - y[i + period]) <= tolerance)) assert.fail(`${name}, ${where}: sample ${i} is ${y[i]} and sample ${i + period}, a period later, ${y[i + period]}`);
        }
        checks++;
    };
    // The values between the jumps carry the rounding of the cycle count
    // (a few 1e-16 of it, so more over many periods): periodic to that.
    const hair = 1e-13 * Math.max(1, n / period);

    // Sawtooth: −A on the first sample of every period, rising by 2A/period,
    // and never the +A of a tooth one sample too long.
    for (const amplitude of [1, 2.5]) {
        const y = values(axis, formulaOf('sawtooth', axis, { amplitude, frequency }));
        periodic(y, 'sawtooth', hair * amplitude);
        for (let i = 0; i < n; i++) {
            const k = i % period;
            if (k === 0) { if (y[i] !== -amplitude) assert.fail(`sawtooth, ${where}: sample ${i} starts a tooth and is ${y[i]}, not ${-amplitude}`); continue; }
            const want = amplitude * (2 * k / period - 1);
            if (!(Math.abs(y[i] - want) <= hair * amplitude)) assert.fail(`sawtooth, ${where}: sample ${i} is ${y[i]}, expected ${want}`);
        }
        checks++;
    }

    // Square: exactly +A for the first duty of every period, exactly −A after
    // it, for every duty whose edge is on a sample.
    for (const duty of [50, 25, 75, 10, 20, 5, 1, 99]) {
        const up = duty * period / 100;
        if (!Number.isInteger(up) || up < 1 || up >= period) continue;
        for (const amplitude of [1, 3]) {
            const y = values(axis, formulaOf('square', axis, { amplitude, frequency, duty }));
            for (let i = 0; i < n; i++) {
                const want = i % period < up ? amplitude : -amplitude;
                if (y[i] !== want) assert.fail(`square ${duty} %, ${where}: sample ${i} (${i % period} of ${period}) is ${y[i]}, expected ${want}`);
            }
            checks++;
        }
    }
    // A duty whose edge is between two samples: periodic all the same.
    {
        const y = values(axis, formulaOf('square', axis, { frequency, duty: 33 }));
        if (!Number.isInteger(33 * period / 100)) periodic(y, 'square 33 %', 0);
    }

    // Triangle: continuous, so a hair is a hair; its corners are on their
    // samples (−1 at the start, +1 half a period later) where they fall on one.
    {
        const y = values(axis, formulaOf('triangle', axis, { frequency }));
        periodic(y, 'triangle', hair * 4);
        for (let i = 0; i < n; i += period) {
            if (!(Math.abs(y[i]) <= hair * 4)) assert.fail(`triangle, ${where}: sample ${i} starts a period and is ${y[i]}, not 0`);
        }
        if (period % 4 === 0) {
            for (let i = period / 4; i < n; i += period) if (!(Math.abs(y[i] - 1) <= hair * 4)) assert.fail(`triangle, ${where}: sample ${i} is a crest and is ${y[i]}`);
        }
        checks++;
    }

    // Sine and tones: the same hair.
    periodic(values(axis, formulaOf('sine', axis, { frequency })), 'sine', hair * 8);
}

// ── Formulas a student writes get the same reading ──────────────────────────
{
    const axis = { kind: 'seconds', rate: 1000, duration: 2 };
    const n = axisLength(axis);
    for (const [formula, want] of [
        ['mod(50*t, 1)', i => (i % 20) / 20],
        ['mod(t, 0.02) / 0.02', i => (i % 20) / 20],
        ['floor(50*t)', i => Math.floor(i / 20)],
        ['floor(t / 0.02)', i => Math.floor(i / 20)],
        ['floor(t / 0.001)', i => i],
        ['mod(floor(t / 0.001), 2)', i => i % 2],
        ['mod(2*pi*50*t, 2*pi) / (2*pi)', i => (i % 20) / 20],
        ['step(t - 0.58)', i => (i >= 580 ? 1 : 0)],
        ['step(0.58 - t)', i => (i <= 580 ? 1 : 0)],
        ['step(50*t - 29)', i => (i >= 580 ? 1 : 0)],
    ]) {
        const y = values(axis, formula);
        for (let i = 0; i < n; i++) {
            if (!(Math.abs(y[i] - want(i)) <= 1e-12)) assert.fail(`${formula}: sample ${i} is ${y[i]}, expected ${want(i)}`);
        }
        checks++;
    }
}

// ── A step and a ramp that start on a sample start on that sample ───────────
{
    const AXES = [
        { kind: 'seconds', rate: 1000, duration: 2 }, { kind: 'seconds', rate: 44100, duration: 0.2 }, { kind: 'seconds', rate: 8000, duration: 1 },
        { kind: 'seconds', step: 0.001, duration: 2 }, { kind: 'seconds', step: 0.0005, duration: 1 }, { kind: 'seconds', step: 0.000001, duration: 0.002 },
        { kind: 'seconds', step: 0.003, duration: 3 }, { kind: 'seconds', step: 0.07, duration: 70 }, { kind: 'seconds', step: 0.25, duration: 100 },
        { kind: 'duration', step: 0.5, duration: 600 }, { kind: 'calendar', step: 600, duration: 2 * 86400 },
    ];
    let starts = 0;
    let wouldHaveBeenLate = 0;
    for (const axis of AXES) {
        const n = axisLength(axis);
        const t = buildElapsed(axis);
        const stride = Math.max(1, Math.floor(n / 400));
        for (let i = 1; i < n; i += stride) {
            // The instant as it would be typed: the sample's time, in seconds,
            // to the six digits a field keeps.
            const typed = Number(t[i].toPrecision(6));
            if (Math.abs(typed - t[i]) > 1e-12 * typed) continue;
            const at = { value: typed, unit: 's' };
            if (t[i] - typed < 0) wouldHaveBeenLate++;
            const step = values(axis, formulaOf('step', axis, { at }));
            if (step[i] !== 1 || step[i - 1] !== 0) assert.fail(`step at ${typed} s, ${JSON.stringify(axis)}: sample ${i - 1} is ${step[i - 1]} and sample ${i} is ${step[i]}`);
            if (i + 1 < n && step[i + 1] !== 1) assert.fail(`step at ${typed} s: sample ${i + 1} is ${step[i + 1]}`);
            const ramp = values(axis, formulaOf('ramp', axis, { at, rise: { value: 1, unit: 's' } }));
            if (!(Math.abs(ramp[i]) <= 1e-12 * Math.max(1, typed)) || ramp[i - 1] !== 0) assert.fail(`ramp from ${typed} s: sample ${i - 1} is ${ramp[i - 1]} and sample ${i} is ${ramp[i]}`);
            if (i + 1 < n && !(ramp[i + 1] > 0)) assert.fail(`ramp from ${typed} s: sample ${i + 1} is ${ramp[i + 1]}`);
            starts++;
        }
    }
    ok(starts > 2000, `a step and a ramp were started on ${starts} samples`);
    ok(wouldHaveBeenLate > 20, `of which ${wouldHaveBeenLate} are a hair before the instant typed, and started a sample late before`);
}

// ── Away from the breakpoints, nothing changed ──────────────────────────────
{
    // Ratios that are not whole: no sample is within 1e-14 of a breakpoint,
    // and every one is the double the plain arithmetic gives.
    const axis = { kind: 'seconds', rate: 1000, duration: 20 };
    const n = axisLength(axis);
    const t = buildElapsed(axis);
    for (const f of [Math.SQRT2 * 10, 49.7, Math.PI, 123.456]) {
        const saw = values(axis, `2 * mod(${f}*t, 1) - 1`);
        const tri = values(axis, `1 - 4 * abs(mod(${f}*t + 0.25, 1) - 0.5)`);
        const floors = values(axis, `floor(${f}*t)`);
        // Between two samples.
        const at = f / 100 + 0.0003;
        const steps = values(axis, `step(t - ${at})`);
        for (let i = 1; i < n; i++) {
            const c = f * t[i];
            if (!Object.is(saw[i], 2 * (c - Math.floor(c)) - 1)) assert.fail(`sawtooth at ${f} Hz, sample ${i}: ${saw[i]} is not the plain ${2 * (c - Math.floor(c)) - 1}`);
            const shifted = c + 0.25;
            if (!Object.is(tri[i], 1 - 4 * Math.abs((shifted - Math.floor(shifted)) - 0.5))) assert.fail(`triangle at ${f} Hz, sample ${i}`);
            if (!Object.is(floors[i], Math.floor(c))) assert.fail(`floor at ${f} Hz, sample ${i}`);
            if (!Object.is(steps[i], t[i] - at >= 0 ? 1 : 0)) assert.fail(`step at ${at} s, sample ${i}`);
        }
        checks += 4;
    }
}

console.log(`generator breakpoints: ${checks} checks passed`);
