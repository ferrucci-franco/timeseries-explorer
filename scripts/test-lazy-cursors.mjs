// The A|B cursors of a lazy file read its rows, and give the in-memory
// readings bit for bit (Codex re-audit M4).
//
//   node scripts/test-lazy-cursors.mjs
//
// The same CSV is loaded lazily, through the app's DuckDbSource on a real
// DuckDB-WASM engine (the Node build of the package the app ships), and as
// the arrays the in-memory path holds. Checked, with Object.is:
//
//   · the value a cursor reads at many positions (on a row, between rows,
//     at the ends, in holes), linear and as stairs, is the in-memory one —
//     and does not depend on what is drawn: the curve drawn is a stand-in
//     that the lazy reading must not use once the rows are here;
//   · until the rows come the reading is the drawn curve's, marked
//     provisional; a newer position supersedes an older request;
//   · the cursor reaches the file's ends, not the overview's;
//   · the jumps (max, min, zero crossing, sample; next and previous) land
//     where they do in memory;
//   · with every transform on (crop, time shift, gain, offset, inverted
//     sign), on a real time column and on a generated (row number) axis.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const { streamColumns } = await import(new URL('../src/data/column-stream.js', import.meta.url));
const { installPlotDataMethods } = await import(new URL('../src/plots/methods/data-methods.js', import.meta.url));
const { installPlotCursorLazyMethods, LAZY_CURSOR_CONTEXT_ROWS } = await import(new URL('../src/plots/methods/cursor-lazy-methods.js', import.meta.url));

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// PlotManager and the interaction methods import Plotly, so the methods the
// cursors use are sliced out of their sources (as the other lazy tests do).
const managerSource = read('src/plots/plot-manager.js');
function sliceManagerMethod(name) {
    const match = new RegExp(`\\n    (async )?${name}\\(([^)]*(?:\\{[^}]*\\}[^)]*)?)\\) \\{\\n`).exec(managerSource);
    assert.ok(match, `${name} is present`);
    const braceAt = match.index + match[0].length - 2;
    const end = managerSource.indexOf('\n    }\n', braceAt);
    return `proto.${name} = ${match[1] || ''}function(${match[2]}) ${managerSource.slice(braceAt, end + '\n    }'.length)};`;
}
const interactionSource = read('src/plots/methods/interaction-methods.js');
function sliceProtoMethod(name) {
    const start = interactionSource.indexOf(`\nproto.${name} = `);
    assert.ok(start >= 0, `${name} is present`);
    const end = interactionSource.indexOf('\n};\n', start);
    return interactionSource.slice(start + 1, end + 3);
}
const methods = {};
vm.runInNewContext([
    ...['_getTimeVar', 'isVariableSignInverted', '_timeShiftForMode', '_extractUnit', '_traceName'].map(sliceManagerMethod),
    ...['_cursorSeriesForTrace', '_traceInterpolationSeries', '_cursorNumericTimes', '_traceInterpolationMode',
        '_cursorInterpolationMode', '_interpolateAt', '_findNextExtremum', '_findNextZeroCrossing', '_findNextSampleValue',
        '_findCursorTargetInSeries', '_findLazyCursorTarget', '_cursorTraceBounds', '_clampCursorX', '_coerceAxisValue',
    ].map(sliceProtoMethod),
].join('\n'), { proto: methods, console, Float64Array, Number, Math, Map, Object, Error, Date, String });

class Harness {
    constructor() {
        this.files = new Map();
        this.activeFileId = 'f';
        this.synced = 0;
    }
    _syncCursorDisplay() { this.synced++; }
    _viewCursors(view) { return view.cursors; }
    _resolveCursorTrace(view) { return view.plot.traces[0]; }
}
installPlotDataMethods(Harness);
installPlotCursorLazyMethods(Harness);
Object.assign(Harness.prototype, methods);

// ── Fixtures ────────────────────────────────────────────────────────────────
let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const ROWS = 40009;
// s: a noisy sine (many extrema and zero crossings), with holes; q: a slow
// ramp, stepped.
const lines = ['t,s,q'];
for (let i = 0; i < ROWS; i++) {
    const t = i * 0.01;
    const s = Math.sin(2 * Math.PI * t / 7.3) + (random() - 0.5) * 0.3;
    const sText = i % 389 === 11 ? '' : String(Math.round(s * 1e6) / 1e6);
    lines.push(`${t.toFixed(2)},${sText},${Math.floor(i / 97)}`);
}
const generatedProfile = {
    delimiter: ',',
    decimalSeparator: '.',
    rawHeaders: ['t', 's', 'q'],
    headers: [{ name: 't' }, { name: 's' }, { name: 'q' }],
    dataStartIndex: 1,
    numericColumnIndexes: [1, 2],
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
db.registerFileText('cursor.csv', lines.join('\n') + '\n');
const duck = new DuckDbSource();
duck._db = db;
duck._conn = db.connect();

let tableId = 0;
const loadLazy = (csvProfile = null) =>
    duck._loadIntoLegacy('cursor.csv', `omv_cursor_${tableId++}`, { lazy: true, overviewPoints: 300, format: 'csv', csvProfile });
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
        Object.entries(lazy.variables).map(([name, variable]) => [name, { ...variable, data: null }])) });
    data.variables[lazy.metadata.timeName].data = concat(c => c.x);
    for (const name of names) data.variables[name].data = concat(c => c.yByVar.get(name));
    data.metadata.numTimesteps = data.variables[lazy.metadata.timeName].data.length;
    return data;
}
function harness(data, transform = {}, inverted = []) {
    const h = new Harness();
    h.files.set('f', { data, transform, invertedVariables: new Set(inverted) });
    return h;
}
// A view whose drawn curve is a deliberately wrong stand-in: a reading that
// used it instead of the file's rows would show.
function viewFor(varName, lineShape = null) {
    const trace = { fileId: 'f', varName, ...(lineShape ? { lineShape } : {}) };
    const drawn = { x: [-1e9, 1e9], y: [123456, 123456] };
    return { id: 'main', panelId: 'p', isSpectrum: false, cursors: { a: NaN, b: NaN, enabled: true }, plot: { traces: [trace], div: { data: [drawn] } } };
}
const same = (got, want, label) => assert.ok(Object.is(got, want), `${label}: lazy ${got}, in memory ${want}`);

// On a generated axis the time is the row number: the same crop and shift,
// in rows.
const TRANSFORMS = (scale) => [
    { name: 'no transform', transform: {}, inverted: [] },
    { name: 'every transform', transform: { gain: 2.5, yOffset: -1.25, timeShift: String(3.5 * scale), cropStart: String(12.3 * scale), cropEnd: String(371.77 * scale) }, inverted: ['s'] },
];

for (const [axis, profile] of [['time column', null], ['generated axis', generatedProfile]]) {
    const lazy = await loadLazy(profile);
    const eager = await eagerFrom(lazy);
    assert.ok(lazy.variables.s.data.length < ROWS / 10, `${axis}: what is in memory is an overview`);
    assert.equal(eager.variables.s.data.length, ROWS, `${axis}: the in-memory copy has every row`);

    for (const { name, transform, inverted } of TRANSFORMS(profile ? 100 : 1)) {
        const label = `${axis}, ${name}`;
        const hl = harness(lazy, transform, inverted);
        const he = harness(eager, transform, inverted);
        const times = he._getTransformedTimeDataForVariable('f', 's');
        const n = times.length;
        assert.ok(n > 1000, `${label}: rows in range`);

        // The ends: the file's, transformed, not the overview's.
        const lazyBoundsView = viewFor('s');
        let lazyBounds = hl._cursorTraceBounds(lazyBoundsView, lazyBoundsView.plot.traces[0]);
        if (transform.cropStart) {
            // Cropped: the first and last rows inside the crop are read from
            // the file, then the cursors are clamped to them.
            await new Promise(resolve => setTimeout(resolve, 50));
            lazyBounds = hl._cursorTraceBounds(lazyBoundsView, lazyBoundsView.plot.traces[0]);
        }
        const eagerBounds = he._cursorTraceBounds(viewFor('s'), { fileId: 'f', varName: 's' });
        same(lazyBounds.start, eagerBounds.start, `${label}: first row`);
        same(lazyBounds.end, eagerBounds.end, `${label}: last row`);
        same(lazyBounds.end, times[n - 1], `${label}: the last row in memory`);

        // Readings: on rows, between rows, at the ends, next to holes.
        const positions = [times[0], times[n - 1], times[1], times[n - 2]];
        for (let k = 0; k < 40; k++) {
            const i = Math.floor(random() * (n - 1));
            positions.push(times[i], times[i] + (times[i + 1] - times[i]) * random());
        }
        const at = Array.prototype.findIndex.call(he._getTransformedVariableData('f', 's'), Number.isNaN);
        assert.ok(at > 0 && at < n - 1, `${label}: a hole in range`);
        positions.push(times[at], (times[at - 1] + times[at]) / 2, (times[at] + times[at + 1]) / 2);
        for (const [varName, lineShape] of [['s', null], ['q', 'hv']]) {
            const view = viewFor(varName, lineShape);
            const trace = view.plot.traces[0];
            const eagerView = viewFor(varName, lineShape);
            const mode = hl._cursorInterpolationMode(view, trace);
            assert.equal(mode, lineShape ? 'step' : 'linear');
            for (const x of positions) {
                // First read: provisional, from the drawn curve, and a request.
                const first = hl._cursorSeriesForTrace(view, trace, x, 'a');
                if (first.from === 'drawn') {
                    assert.equal(first.provisional, true, `${label}: provisional until the rows come`);
                    assert.equal(hl._interpolateAt(first.times, first.values, x, mode), 123456, 'the drawn curve stands in');
                    assert.equal(await hl._requestLazyCursorRows(view, 'a', trace, x), true, `${label}: rows read at ${x}`);
                }
                const series = hl._cursorSeriesForTrace(view, trace, x, 'a');
                assert.equal(series.from, 'file', `${label}: the file's rows at ${x}`);
                assert.ok(!series.provisional);
                const eagerSeries = he._cursorSeriesForTrace(eagerView, eagerView.plot.traces[0], x);
                const want = he._interpolateAt(eagerSeries.times, eagerSeries.values, x, mode);
                same(hl._interpolateAt(series.times, series.values, x, mode), want, `${label}, ${varName}: reading at ${x}`);
            }
        }

        // A newer position supersedes the request of an older one.
        {
            const view = viewFor('s');
            const trace = view.plot.traces[0];
            const xOld = times[Math.floor(n / 3)] + 1e-3;
            const xNew = times[Math.floor(2 * n / 3)] + 1e-3;
            const older = hl._requestLazyCursorRows(view, 'b', trace, xOld);
            const newer = hl._requestLazyCursorRows(view, 'b', trace, xNew);
            assert.equal(await older, false, `${label}: the older request is dropped`);
            assert.equal(await newer, true);
            assert.equal(hl._lazyCursorRowsAt(view.plot, trace, xOld), null, `${label}: nothing kept for the older position`);
            assert.ok(hl._lazyCursorRowsAt(view.plot, trace, xNew));
        }

        // The jumps land where they do in memory.
        const trace = { fileId: 'f', varName: 's' };
        const eTimes = he._getTransformedTimeDataForVariable('f', 's');
        const eValues = he._getTransformedVariableData('f', 's');
        const starts = [times[5], times[Math.floor(n / 2)] + 1e-4, times[n - 6]];
        for (const target of ['max', 'min', 'zero', 'sample']) {
            for (const direction of ['next', 'prev']) {
                for (const x of starts) {
                    const want = he._findCursorTargetInSeries(trace, target, eTimes, eValues, x, direction);
                    const got = await hl._findLazyCursorTarget(lazy, trace, x, target, direction);
                    same(got, want, `${label}: ${direction} ${target} from ${x}`);
                }
            }
        }
    }
}

assert.ok(LAZY_CURSOR_CONTEXT_ROWS >= 2);
console.log('Lazy cursor tests passed: the cursors read the file\'s rows and the in-memory values bit for bit, reach the file\'s ends and jump where memory does, with every transform, on a time column and a generated axis.');
