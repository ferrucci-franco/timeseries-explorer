// The derivative the state animation draws for a file in memory-saving mode is
// the one it draws for the same file in memory.
//
//   node scripts/test-lazy-state-derivative.mjs
//
// The same CSV is loaded lazily, through the app's DuckDbSource on a real
// DuckDB-WASM engine (the Node build of the package the app ships), and as the
// arrays the in-memory path holds. Checked:
//
//   · which signal of the file is the derivative of each state variable: the
//     sums over every row (DuckDbSource.getDerivativeMatchSums) are those of
//     the in-memory kernel (utils/state-derivative.js) within rounding, and
//     the signal found is the same;
//   · the derivative computed when no signal is it
//     (DuckDbSource.getDerivativeAtTimes): at each instant of the overview, the
//     very value the in-memory kernel gives at that row — from the rows of the
//     file next to it, not from the overview's neighbours;
//   · the same once the overview has been read again as min/max buckets, on a
//     file with holes, and on one with no time column (rows are counted);
//   · a signal made by a data tool (SQL over the file) is a candidate and a
//     state variable like any other;
//   · the trajectory the animation plays (DuckDbSource.getStateTrajectory):
//     every row of the file when they fit the budget, one of every `stride`
//     otherwise — the in-memory arrays' values at those rows, and the
//     derivative of the file there;
//   · cancel stops the scan.
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import path from 'node:path';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const { streamColumns } = await import(new URL('../src/data/column-stream.js', import.meta.url));
const { derivativeWindows, quoteIdent } = await import(new URL('../src/data/lazy-tool-sql.js', import.meta.url));
const {
    DERIVATIVE_MATCH_TOLERANCE,
    derivativeCandidates,
    derivativeMatch,
    derivativeMatchError,
    derivativeMatchSums,
    derivativeTimeContext,
    numericalDerivative,
} = await import(new URL('../src/utils/state-derivative.js', import.meta.url));

// ── Fixtures: a mass, a spring and a damper, as a simulator writes them ─────
const ROWS = 30011;
const DT = 0.002;
const M = 1.2, C = 0.35, K = 40;
const force = t => (t < 1 ? 0 : 3);
let x = 0.05, v = 0;
const rows = [];
for (let i = 0; i < ROWS; i++) {
    const t = i * DT;
    const a = (force(t) - C * v - K * x) / M;
    rows.push({ t, x, v, a, F: force(t), other: Math.sin(7 * t) * 0.3 });
    // Semi-implicit Euler with small substeps: x, v and a agree to well
    // within the tolerance.
    for (let s = 0; s < 20; s++) {
        const acc = (force(t) - C * v - K * x) / M;
        v += acc * (DT / 20);
        x += v * (DT / 20);
    }
}
const text = value => String(Number(value.toPrecision(12)));
const header = 't,x,v,a,F,other,sparse';
const lines = [header];
rows.forEach((r, i) => {
    // `sparse`: the derivative of x, on one row in five — not enough to be it.
    lines.push([r.t.toFixed(3), text(r.x), text(r.v), text(r.a), text(r.F), text(r.other), i % 5 === 0 ? text(r.v) : ''].join(','));
});
// The same with holes in x and a signal that is not a number here and there.
const holed = [header];
rows.forEach((r, i) => {
    const xText = i % 211 === 17 ? '' : text(r.x);
    const vText = i % 503 === 5 ? 'nan' : text(r.v);
    holed.push([r.t.toFixed(3), xText, vText, text(r.a), text(r.F), text(r.other), ''].join(','));
});
const generatedProfile = {
    delimiter: ',',
    decimalSeparator: '.',
    rawHeaders: header.split(','),
    headers: header.split(',').map(name => ({ name })),
    dataStartIndex: 1,
    numericColumnIndexes: [1, 2, 3, 4, 5, 6],
    sampleRows: [],
    timeSource: { ok: true, strategy: 'generated-index', name: 'index' },
};

const require = createRequire(import.meta.url);
const esmArrow = await import('apache-arrow');
const arrowPath = require.resolve('apache-arrow');
require.cache[arrowPath] = { id: arrowPath, filename: arrowPath, loaded: true, exports: esmArrow };
const duckdb = require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs');
const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
const db = await duckdb.createDuckDB({
    mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
    eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
}, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
await db.instantiate();
db.open({});
db.registerFileText('msd.csv', lines.join('\n') + '\n');
db.registerFileText('holed.csv', holed.join('\n') + '\n');
const duck = new DuckDbSource();
duck._db = db;
duck._conn = db.connect();

let tableId = 0;
const loadLazy = (handle, csvProfile = null) =>
    duck._loadIntoLegacy(handle, `omv_sd_${tableId++}`, { lazy: true, overviewPoints: 300, format: 'csv', csvProfile });
// Every row of the lazy file, as the arrays an in-memory file holds.
async function eagerFrom(lazy) {
    const names = Object.keys(lazy.variables).filter(name => name !== lazy.metadata.timeName && lazy._duckdb.source.hasSqlValue(lazy.variables[name]));
    const chunks = [];
    for await (const chunk of streamColumns(lazy, names)) chunks.push(chunk);
    const concat = (pick) => {
        const out = new Float64Array(chunks.reduce((n, c) => n + c.x.length, 0));
        let at = 0;
        for (const c of chunks) { const part = pick(c); out.set(part, at); at += part.length; }
        return out;
    };
    const data = structuredClone({ metadata: lazy.metadata, variables: Object.fromEntries(
        Object.entries(lazy.variables).map(([name, variable]) => [name, { ...variable, data: null, _duckdbWindows: undefined }])) });
    data.variables[lazy.metadata.timeName].data = concat(c => c.x);
    for (const name of names) data.variables[name].data = concat(c => c.yByVar.get(name));
    return data;
}
const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b)) || a === b;
const close = (a, b, rel = 1e-9) => same(a, b) || Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b), 1e-300);

// The two paths, for one state variable.
function eagerMatch(eager, state) {
    const names = derivativeCandidates(eager, state);
    const values = eager.variables[state].data;
    const derivative = numericalDerivative(values, derivativeTimeContext(eager, values.length));
    const { rows: count, sums } = derivativeMatchSums(derivative, names.map(name => eager.variables[name].data));
    return { names, rows: count, sums, derivative, match: derivativeMatch(names, sums, count) };
}
async function lazyMatch(lazy, state, names, options = {}) {
    const kind = derivativeTimeContext(lazy, NaN).kind;
    const { rows: count, sums } = await duck.getDerivativeMatchSums(lazy, state, names, { kind, ...options });
    return { rows: count, sums, match: derivativeMatch(names, sums, count) };
}
async function assertSameMatch(lazy, eager, state, expected, label) {
    const want = eagerMatch(eager, state);
    const got = await lazyMatch(lazy, state, want.names);
    assert.equal(got.rows, want.rows, `${label}: the derivative of ${state} exists on the same rows`);
    want.sums.forEach((sum, i) => {
        const name = want.names[i];
        assert.equal(got.sums[i].n, sum.n, `${label}: ${state} against ${name}, rows in common`);
        assert.ok(close(got.sums[i].sumD2, sum.sumD2), `${label}: ${state} against ${name}, Σd² ${got.sums[i].sumD2} is ${sum.sumD2} in memory`);
        assert.ok(close(got.sums[i].sumE2, sum.sumE2, 1e-6) || Math.abs(got.sums[i].sumE2 - sum.sumE2) <= 1e-12 * sum.sumD2,
            `${label}: ${state} against ${name}, Σ(c−d)² ${got.sums[i].sumE2} is ${sum.sumE2} in memory`);
    });
    assert.equal(got.match?.name ?? null, want.match?.name ?? null, `${label}: the same signal is found for ${state}`);
    assert.equal(got.match?.name ?? null, expected, `${label}: the derivative of ${state} is ${expected}`);
    return want;
}
// The computed derivative at the overview's instants against the in-memory
// kernel's value at those rows.
async function assertSameDerivative(lazy, eager, state, label) {
    const values = eager.variables[state].data;
    const context = derivativeTimeContext(eager, values.length);
    const derivative = numericalDerivative(values, context);
    const times = lazy.variables[lazy.metadata.timeName].data;
    const eagerTimes = eager.variables[eager.metadata.timeName].data;
    const rowOf = new Map();
    for (let i = eagerTimes.length - 1; i >= 0; i--) rowOf.set(eagerTimes[i], i);
    const got = await duck.getDerivativeAtTimes(lazy, state, times, { kind: derivativeTimeContext(lazy, NaN).kind });
    assert.equal(got.length, times.length, `${label}: one value per instant of the overview`);
    let finite = 0;
    for (let i = 0; i < times.length; i++) {
        const row = rowOf.get(times[i]);
        assert.ok(row !== undefined, `${label}: the overview's instant ${times[i]} is a row of the file`);
        assert.ok(same(got[i], derivative[row]),
            `${label}: d(${state})/dt at t = ${times[i]} is ${got[i]}, in memory ${derivative[row]}`);
        if (Number.isFinite(got[i])) finite++;
    }
    assert.ok(finite > times.length / 2, `${label}: the derivative has values`);
    return { got, times, derivative, rowOf };
}

// ── A file with a time column ───────────────────────────────────────────────
const lazy = await loadLazy('msd.csv');
const eager = await eagerFrom(lazy);
assert.ok(lazy.variables.x.data.length < ROWS / 10, 'what is in memory is an overview');
assert.equal(eager.variables.x.data.length, ROWS, 'the in-memory copy has every row');

const ofX = await assertSameMatch(lazy, eager, 'x', 'v', 'time column');
await assertSameMatch(lazy, eager, 'v', 'a', 'time column');
// Nothing is the derivative of the force (a step) or of a: the animation
// computes it.
await assertSameMatch(lazy, eager, 'a', null, 'time column');
await assertSameMatch(lazy, eager, 'other', null, 'time column');
// The one found is far inside the tolerance; a signal with values on a fifth
// of the rows is not the derivative however close it is there.
const errorOf = name => derivativeMatchError(ofX.sums[ofX.names.indexOf(name)], ofX.rows);
assert.ok(errorOf('v') < DERIVATIVE_MATCH_TOLERANCE / 10, `v is the derivative of x (${errorOf('v')})`);
assert.equal(errorOf('sparse'), null, 'a signal on one row in five is not a candidate');
assert.ok(errorOf('a') > 1, 'a is not the derivative of x');

const first = await assertSameDerivative(lazy, eager, 'x', 'reservoir overview');
await assertSameDerivative(lazy, eager, 'F', 'reservoir overview');
// Not the overview's own slope: between two of its instants there are a
// hundred rows, and the derivative read is the file's.
{
    const overview = numericalDerivative(lazy.variables.x.data, { values: first.times, kind: 'numeric' });
    let differs = 0;
    for (let i = 1; i < first.times.length - 1; i++) {
        if (Math.abs(overview[i] - first.got[i]) > 1e-6 * Math.max(1, Math.abs(first.got[i]))) differs++;
    }
    assert.ok(differs > first.times.length / 2, 'the derivative of the overview would be another one');
}

// The overview read again as min/max buckets (after a data tool): its instants
// are still rows of the file.
await duck.refreshOverview(lazy);
assert.ok(lazy.variables.x.data.length <= 400, 'the overview is still an overview');
await assertSameDerivative(lazy, eager, 'x', 'bucket overview');
await assertSameDerivative(lazy, eager, 'v', 'bucket overview');

// A signal made by a data tool — here the derivative of x, as SQL over the
// file — is a candidate (it is the derivative, exactly) and a state variable.
{
    const built = derivativeWindows(duck._valueExpressionSql(lazy.variables.x, 'x', { castDouble: true }), duck.timeValueSql(lazy), { kind: 'numeric', method: 'centered' });
    lazy.variables.dx_tool = { ...lazy.variables.x, name: 'dx_tool', _duckdbExpr: quoteIdent(built.column.column), _duckdbWindows: built.windows };
    delete lazy.variables.dx_tool._duckdbCol;
    const got = await lazyMatch(lazy, 'x', ['other', 'dx_tool', 'v']);
    assert.equal(got.match?.name, 'dx_tool', 'the data tool\'s derivative is found, ahead of v');
    assert.equal(got.sums[1].sumE2, 0, 'it is the derivative, exactly');
    const again = await duck.getDerivativeAtTimes(lazy, 'dx_tool', lazy.variables.t.data, { kind: 'numeric' });
    const want = numericalDerivative(numericalDerivative(eager.variables.x.data, derivativeTimeContext(eager, ROWS)), derivativeTimeContext(eager, ROWS));
    const rowOf = first.rowOf;
    for (let i = 0; i < again.length; i++) {
        assert.ok(same(again[i], want[rowOf.get(lazy.variables.t.data[i])]), 'the derivative of a data tool\'s signal is the in-memory one');
    }
    delete lazy.variables.dx_tool;
}

// Cancel stops the scan.
{
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(duck.getDerivativeMatchSums(lazy, 'x', ['v'], { kind: 'numeric', signal: controller.signal }), { name: 'AbortError' });
    await assert.rejects(duck.getDerivativeAtTimes(lazy, 'x', lazy.variables.t.data, { kind: 'numeric', signal: controller.signal }), { name: 'AbortError' });
}
// A signal with no SQL has no exact source: said, not read from the overview.
assert.equal(await duck.getDerivativeAtTimes(lazy, 'missing', [0, 1]), null);
assert.equal(await duck.getDerivativeMatchSums(lazy, 'missing', ['v']), null);

// ── Holes ───────────────────────────────────────────────────────────────────
{
    const lazyHoled = await loadLazy('holed.csv');
    const eagerHoled = await eagerFrom(lazyHoled);
    await assertSameMatch(lazyHoled, eagerHoled, 'x', 'v', 'holes');
    await assertSameMatch(lazyHoled, eagerHoled, 'v', 'a', 'holes');
    await assertSameDerivative(lazyHoled, eagerHoled, 'x', 'holes');
    await assertSameDerivative(lazyHoled, eagerHoled, 'v', 'holes');
}

// ── No time column: the rows are counted ────────────────────────────────────
{
    const lazyRows = await loadLazy('msd.csv', generatedProfile);
    const eagerRows = await eagerFrom(lazyRows);
    assert.equal(derivativeTimeContext(lazyRows, NaN).kind, 'index', 'a generated axis counts samples');
    // Per sample, v is no longer the derivative of x (it is, divided by the
    // step): nothing matches, and the computed one is per sample on both paths.
    await assertSameMatch(lazyRows, eagerRows, 'x', null, 'generated axis');
    const { got, derivative } = await assertSameDerivative(lazyRows, eagerRows, 'x', 'generated axis');
    assert.ok(got.some(Number.isFinite) && derivative.some(Number.isFinite));
}

// ── The trajectory the animation plays ──────────────────────────────────────
// DuckDbSource.getStateTrajectory: the rows of the file in its order, each with
// the state variables, the derivative signals and the computed derivatives —
// every row when they fit the budget, one of every `stride` otherwise, and
// either way the in-memory arrays' values at those rows, bit for bit.
async function assertSameTrajectory(lazyData, eagerData, { names, computed, maxPoints, label }) {
    const kind = derivativeTimeContext(lazyData, NaN).kind;
    const got = await duck.getStateTrajectory(lazyData, names, { computed, kind, maxPoints });
    const total = eagerData.variables[names[0]].data.length;
    assert.equal(got.rowCount, total, `${label}: the rows of the file are counted`);
    const rowsKept = Array.from(got.rowIndex);
    if (total <= maxPoints) {
        assert.equal(got.stride, 1, `${label}: every row`);
        assert.equal(rowsKept.length, total, `${label}: every row is a frame`);
    } else {
        assert.ok(got.stride > 1, `${label}: a step is said`);
        assert.ok(rowsKept.length <= maxPoints + 1, `${label}: within the budget (${rowsKept.length} of ${maxPoints})`);
        assert.equal(rowsKept[0], 0, `${label}: the first row`);
        assert.equal(rowsKept.at(-1), total - 1, `${label}: the last row`);
        assert.ok(rowsKept.slice(0, -1).every(row => row % got.stride === 0), `${label}: one of every ${got.stride}`);
    }
    const eagerTime = eagerData.variables[eagerData.metadata.timeName].data;
    rowsKept.forEach((row, i) => {
        assert.ok(same(got.time[i], eagerTime[row]), `${label}: the time of row ${row}`);
        for (const name of names) {
            assert.ok(same(got.yByVar.get(name)[i], eagerData.variables[name].data[row]), `${label}: ${name} at row ${row}`);
        }
    });
    for (const name of computed) {
        const values = eagerData.variables[name].data;
        const derivative = numericalDerivative(values, derivativeTimeContext(eagerData, values.length));
        const read = got.derivativeByVar.get(name);
        assert.equal(read.length, rowsKept.length);
        rowsKept.forEach((row, i) => assert.ok(same(read[i], derivative[row]),
            `${label}: d(${name})/dt at row ${row} is ${read[i]}, in memory ${derivative[row]}`));
        assert.ok(read.some(Number.isFinite), `${label}: the derivative of ${name} has values`);
    }
    assert.deepEqual([...got.yByVar.keys()], names, `${label}: the signals asked for, and no other`);
    return got;
}
{
    // Every row: what a file in memory plays.
    await assertSameTrajectory(lazy, eager, { names: ['x', 'v', 'a'], computed: ['v', 'F'], maxPoints: ROWS, label: 'trajectory, every row' });
    // Over the budget: a step, and at each row kept the FILE's derivative.
    const stepped = await assertSameTrajectory(lazy, eager, { names: ['x', 'v'], computed: ['x', 'other'], maxPoints: 1000, label: 'trajectory, stepped' });
    assert.equal(stepped.stride, Math.ceil((ROWS - 1) / 999));
    {
        const own = numericalDerivative(stepped.yByVar.get('x'), { values: stepped.time, kind: 'numeric' });
        const read = stepped.derivativeByVar.get('x');
        let differs = 0;
        for (let i = 1; i < own.length - 1; i++) if (Math.abs(own[i] - read[i]) > 1e-9 * Math.max(1, Math.abs(read[i]))) differs++;
        assert.ok(differs > own.length / 2, 'the derivative of the rows kept would be another one');
    }
    // No derivative to compute: the signals alone.
    const plain = await assertSameTrajectory(lazy, eager, { names: ['x', 'v'], computed: [], maxPoints: 500, label: 'trajectory, signals only' });
    assert.equal(plain.derivativeByVar.size, 0);
    // A range of the file (the crop of its transform).
    {
        const kind = derivativeTimeContext(lazy, NaN).kind;
        const range = [10, 20];
        const got = await duck.getStateTrajectory(lazy, ['x'], { computed: ['x'], kind, maxPoints: ROWS, sourceTimeRange: range });
        const time = eager.variables.t.data;
        const inRange = [];
        for (let i = 0; i < time.length; i++) if (time[i] >= range[0] && time[i] <= range[1]) inRange.push(i);
        assert.equal(got.rowCount, inRange.length, 'the rows of the range');
        const derivative = numericalDerivative(eager.variables.x.data, derivativeTimeContext(eager, ROWS));
        inRange.forEach((row, i) => {
            assert.ok(same(got.time[i], time[row]) && same(got.yByVar.get('x')[i], eager.variables.x.data[row]), 'a row of the range');
            assert.ok(same(got.derivativeByVar.get('x')[i], derivative[row]), 'its derivative is the whole file\'s, at the ends of the range too');
        });
    }
    // Holes, and a file whose axis is the row's number.
    const lazyHoled = await loadLazy('holed.csv');
    await assertSameTrajectory(lazyHoled, await eagerFrom(lazyHoled), { names: ['x', 'v'], computed: ['x', 'v'], maxPoints: 2000, label: 'trajectory, holes' });
    const lazyRows = await loadLazy('msd.csv', generatedProfile);
    await assertSameTrajectory(lazyRows, await eagerFrom(lazyRows), { names: ['x', 'v'], computed: ['x'], maxPoints: 2000, label: 'trajectory, generated axis' });
    // A signal with no SQL form: said (null), not read from the overview.
    assert.equal(await duck.getStateTrajectory(lazy, ['x', 'missing'], { computed: [] }), null);
    assert.equal(await duck.getStateTrajectory(lazy, ['x'], { computed: ['missing'] }), null);
    // Cancel stops the read, and a cancelled read is not what the next gets.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(duck.getStateTrajectory(lazy, ['x', 'v'], { computed: ['a'], kind: 'numeric', maxPoints: 777, signal: controller.signal }), { name: 'AbortError' });
    const after = await duck.getStateTrajectory(lazy, ['x', 'v'], { computed: ['a'], kind: 'numeric', maxPoints: 777 });
    assert.ok(after.time.length > 700, 'asked again, it is read');
}

console.log('lazy state derivative: ok');
process.exit(0);
