// Remove outliers: the points picked by hand, and the spike detector's
// sensitivities past 10.
//
//   node scripts/test-outliers-manual.mjs
//
// The manual method keeps the actions done on the plot, in order, in the data's
// coordinates (src/compute/kernels/outliers.js, "Picked by hand"):
//
//   · a rectangle adds or takes out the points inside it, bounds included, in
//     whatever corner order it was drawn; a click flips one point; the last
//     action that touches a point decides;
//   · each row is judged alone, so a run of rows numbered from any first row
//     gives what the whole series gives for them (the lazy path's chunks);
//   · the time is the axis' own or the row's position (an index axis);
//   · a selection saved and read back (JSON) is the same selection;
//   · the tool built on it: NaN or the line between the neighbours kept.
//
// The spike detector: levels 1 to 10 keep their settings (a definition saved
// with one gives the same rows), 11 to 20 narrow the window and lower the
// threshold, and level 20 finds a glitch on a fast swing that 10 misses.
// The lazy parity of both is in scripts/test-lazy-window-tools.mjs.
import assert from 'node:assert/strict';
import {
    detectOutlierIndexes,
    detectSpikeOutliers,
    interpolateOutliers,
    manualOutlierFlags,
    manualPointSelected,
    normalizeManualOps,
    spikeOverlapRows,
} from '../src/compute/kernels/outliers.js';
import { runDataToolStep } from '../src/compute/kernels/index.js';
import { normalizeSensitivity, spikeParamsFromSensitivity, SENSITIVITY_MAX } from '../src/compute/kernels/shared.js';

// ── The operations ──────────────────────────────────────────────────────────
{
    const ops = normalizeManualOps([
        { op: 'add', t0: 5, t1: 1, v0: 3, v1: -3 },
        { op: 'bogus', t0: 0, t1: 1, v0: 0, v1: 1 },
        { op: 'add', t0: 0, t1: null, v0: 0, v1: 1 },
        { op: 'toggle', t: '2', v: 0.5 },
        { op: 'toggle', t: 2 },
    ]);
    assert.deepEqual(ops, [
        { op: 'add', t0: 1, t1: 5, v0: -3, v1: 3 },
        { op: 'toggle', t: 2, v: 0.5 },
    ], 'unknown actions and missing numbers are dropped, corners put in order');
    assert.deepEqual(normalizeManualOps(JSON.parse(JSON.stringify(ops))), ops, 'a selection saved as JSON reads back the same');
    assert.deepEqual(normalizeManualOps(null), []);

    const sel = (list, x, v) => manualPointSelected(normalizeManualOps(list), x, v);
    const box = { op: 'add', t0: 1, t1: 5, v0: -3, v1: 3 };
    assert.equal(sel([box], 1, -3), true, 'the bounds of a rectangle are inside it');
    assert.equal(sel([box], 5.0001, 0), false);
    assert.equal(sel([box], 3, 3.1), false, 'a point above the rectangle is not in it');
    assert.equal(sel([box, { op: 'remove', t0: 2, t1: 4, v0: -1, v1: 1 }], 3, 0), false, 'a later rectangle takes it out');
    assert.equal(sel([box, { op: 'remove', t0: 2, t1: 4, v0: -1, v1: 1 }], 3, 2), true, 'only what it covers');
    assert.equal(sel([box, { op: 'toggle', t: 3, v: 0 }], 3, 0), false, 'a click on a selected point takes it out');
    assert.equal(sel([{ op: 'toggle', t: 3, v: 0 }], 3, 0), true, 'a click on another selects it');
    assert.equal(sel([{ op: 'toggle', t: 3, v: 0 }, { op: 'toggle', t: 3, v: 0 }], 3, 0), false, 'twice is back');
    assert.equal(sel([{ op: 'toggle', t: 1.7e12, v: 0.1 }], 1.7e12 + 1e-3, 0.1 + 1e-17), true, 'a point matches within the last bits');
    assert.equal(sel([{ op: 'toggle', t: 3, v: 0 }], 3, 0.001), false, 'the other point at the same time does not');
    assert.equal(sel([box], 3, NaN), false, 'a missing value is never selected');
    console.log('outliers, manual: rectangles that add and take out, clicks that flip, the last one decides');
}

// ── Rows judged alone ───────────────────────────────────────────────────────
{
    const n = 5000;
    const t = Float64Array.from({ length: n }, (_, i) => i * 0.02);
    const v = Float64Array.from({ length: n }, (_, i) => (i % 97 === 0 ? NaN : Math.sin(i / 40) * 100));
    const ops = [
        { op: 'add', t0: 10, t1: 60, v0: 50, v1: 100 },
        { op: 'remove', t0: 20, t1: 30, v0: 60, v1: 100 },
        { op: 'toggle', t: t[4000], v: v[4000] },
        { op: 'add', t0: 3000, t1: 3500, v0: -1e6, v1: 1e6 }, // in rows, for the index axis
    ];
    const whole = manualOutlierFlags(v, t, 0, ops);
    for (const size of [1, 7, 333, 5000]) {
        const parts = new Uint8Array(n);
        for (let start = 0; start < n; start += size) {
            const end = Math.min(n, start + size);
            parts.set(manualOutlierFlags(v.subarray(start, end), t.subarray(start, end), start, ops), start);
        }
        assert.deepEqual(parts, whole, `in runs of ${size} rows: the same flags`);
        const rows = new Uint8Array(n);
        for (let start = 0; start < n; start += size) {
            const end = Math.min(n, start + size);
            rows.set(manualOutlierFlags(v.subarray(start, end), null, start, ops), start);
        }
        assert.deepEqual(rows, manualOutlierFlags(v, null, 0, ops), `on row numbers, in runs of ${size}: the same flags`);
    }
    const timed = detectOutlierIndexes(v, 'manual', { ops }, { values: t, kind: 'numeric' });
    assert.ok(timed.length > 100 && timed.includes(4000), `on the time axis (${timed.length} rows)`);
    const indexed = detectOutlierIndexes(v, 'manual', { ops }, { values: t, kind: 'index' });
    const byRow = [];
    manualOutlierFlags(v, null, 0, ops).forEach((flag, i) => { if (flag) byRow.push(i); });
    assert.deepEqual(indexed, byRow, 'an index axis reads row numbers');
    assert.ok(indexed.filter(i => i >= 3000 && i <= 3500).length > 400 && !indexed.includes(4000), 'the rectangle drawn in rows holds them');
    assert.deepEqual(detectOutlierIndexes(v, 'manual', { ops }, null), indexed, 'and so does a file with no time');

    for (const replacement of ['nan', 'interpolate']) {
        const { values, meta } = runDataToolStep(v, { values: t, kind: 'numeric' }, { tool: 'removeOutliers', method: 'manual', params: { ops }, replacement });
        assert.deepEqual(meta.outlierIndexes, timed, `${replacement}: the rows of the selection`);
        const want = replacement === 'nan'
            ? Float64Array.from(v, (x, i) => (whole[i] ? NaN : x))
            : interpolateOutliers(v, timed);
        assert.deepEqual(Array.from(values), Array.from(want), `${replacement}: the values`);
    }
    console.log('outliers, manual: each row judged alone — any run of rows gives what the series gives; NaN and interpolation');
}

// ── Sensitivity ─────────────────────────────────────────────────────────────
{
    assert.equal(SENSITIVITY_MAX, 20);
    assert.equal(normalizeSensitivity(25), 20);
    assert.equal(normalizeSensitivity(0), 1);
    assert.equal(normalizeSensitivity('x'), 6);
    const maxRuns = [1, 2, 3, 4, 5, 6, 8, 10, 13, 16];
    for (let level = 1; level <= 10; level++) {
        assert.deepEqual(spikeParamsFromSensitivity(level), { window: 51, threshold: Math.max(4, 12 - level), maxRun: maxRuns[level - 1] },
            `level ${level} keeps its settings`);
    }
    let lastWindow = 51;
    let lastThreshold = 4;
    for (let level = 11; level <= 20; level++) {
        const p = spikeParamsFromSensitivity(level);
        assert.ok(p.window % 2 === 1 && p.window <= lastWindow && p.threshold <= lastThreshold, `level ${level} is at least as sensitive as the one before`);
        assert.ok(p.window < lastWindow || p.threshold < lastThreshold, `level ${level} is more sensitive than the one before`);
        assert.ok(p.maxRun >= 1 && p.maxRun <= Math.floor(p.window / 2), `level ${level}: a run the window can judge`);
        assert.ok(spikeOverlapRows({ sensitivity: level }) >= Math.floor(p.window / 2), `level ${level}: the lazy overlap covers the window`);
        lastWindow = p.window;
        lastThreshold = p.threshold;
    }

    // A pendulum read every 20 ms (a period of 1.85 s), to a tenth of a degree,
    // swinging ±40°, with one sample that reads 0 in the middle of a swing (a
    // row of the logger out of place) — the case that asked for these levels.
    const n = 6000;
    const v = Float64Array.from({ length: n }, (_, i) => Math.round(400 * Math.exp(-i / 40000) * Math.sin(i / 14.7)) / 10);
    let glitch = 3001;
    while (!(v[glitch] < -10 && v[glitch] > -40 && v[glitch + 1] > v[glitch])) glitch++;
    v[glitch] = 0;
    assert.ok(!detectSpikeOutliers(v, { sensitivity: 10 }).includes(glitch), 'level 10 misses a glitch inside a fast swing');
    const found = detectSpikeOutliers(v, { sensitivity: 20 });
    assert.ok(found.includes(glitch), 'level 20 finds it');
    assert.ok(found.length <= 5, `and little else (${found.length} rows)`);
    console.log('outliers, sensitivity: 1–10 unchanged; 11–20 narrower and lower, and 20 finds a glitch on a fast swing that 10 misses');
}
