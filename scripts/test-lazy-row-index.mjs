// A lazy file shown against its row number ("Row index") puts every row where
// the in-memory file puts it, however irregular its time.
//
//   node scripts/test-lazy-row-index.mjs
//
// The axis of a lazy file with a time column of its own, shown as the row
// number, used to place rows by their time, in proportion between the first
// and the last: right only when the time steps evenly. With a gap in the time
// the overview was drawn thousands of rows off, and the range of an analysis
// or a cursor named other rows of the file, or none. Such a file is now read
// in row mode (DuckDbSource.enterRowAxis): its queries number the rows that
// have a time, in the file's order, as memory numbers them.
//
// The same CSV is loaded lazily, through the app's DuckDbSource on a real
// DuckDB-WASM engine (the Node build of the package the app ships), and as the
// arrays the in-memory path holds; with a datetime and a numeric time column,
// both irregular (a burst, a pause, a gap of an hour) and with a row whose time
// is empty. Checked:
//
//   · every sample of the overview is drawn at its row (each value of `s` is
//     its row's number);
//   · the rows of a range, as an analysis reads them, are the in-memory ones;
//   · a zoom's query returns the rows at their place;
//   · the cursors read what memory reads, bit for bit;
//   · leaving row mode puts the time column's overview back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const { streamColumns } = await import(new URL('../src/data/column-stream.js', import.meta.url));
const { installPlotDataMethods } = await import(new URL('../src/plots/methods/data-methods.js', import.meta.url));
const { installPlotCursorLazyMethods } = await import(new URL('../src/plots/methods/cursor-lazy-methods.js', import.meta.url));

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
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
        '_cursorInterpolationMode', '_interpolateAt', '_cursorTraceBounds', '_clampCursorX', '_coerceAxisValue',
    ].map(sliceProtoMethod),
].join('\n'), { proto: methods, console, Float64Array, Number, Math, Map, Object, Error, Date, String });

class Harness {
    constructor() {
        this.files = new Map();
        this.plots = new Map();
        this.activeFileId = 'f';
        this.rebuilt = 0;
    }
    _syncCursorDisplay() {}
    _viewCursors(view) { return view.cursors; }
    _resolveCursorTrace(view) { return view.plot.traces[0]; }
    _rebuildPanel() { this.rebuilt++; }
    _capturePlotView() { return null; }
}
installPlotDataMethods(Harness);
installPlotCursorLazyMethods(Harness);
Object.assign(Harness.prototype, methods);

// ── Fixtures ────────────────────────────────────────────────────────────────
const ROWS = 30011;
const EMPTY_TIME_ROW = 7777;        // a row of the file with no time
function csv(kind) {
    const lines = ['t,s,w'];
    let ms = Date.UTC(2024, 0, 1);
    let row = 0;
    for (let i = 0; i < ROWS; i++) {
        // 1 s, then a burst at 0.1 s, an hour's pause, 1 s again.
        ms += i < 9000 ? 1000 : i < 18000 ? 100 : i === 18000 ? 3600000 : 1000;
        const t = kind === 'datetime'
            ? new Date(ms).toISOString().replace('T', ' ').replace('Z', '')
            : ((ms - Date.UTC(2024, 0, 1)) / 1000).toFixed(1);
        if (i === EMPTY_TIME_ROW) {
            lines.push(`,-1,0`);
            continue;
        }
        // s: the row's number among the rows with a time; w: a wave.
        lines.push(`${t},${row},${Math.round(Math.sin(row / 37) * 1e6) / 1e6}`);
        row++;
    }
    return lines.join('\n') + '\n';
}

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
const duck = new DuckDbSource();
duck._db = db;
duck._conn = db.connect();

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
const same = (got, want, label) => assert.ok(Object.is(got, want), `${label}: lazy ${got}, in memory ${want}`);
const INDEX = { timeDisplayMode: 'index' };

for (const kind of ['datetime', 'numeric']) {
    db.registerFileText(`${kind}.csv`, csv(kind));
    const lazy = await duck._loadIntoLegacy(`${kind}.csv`, `omv_rows_${kind}`, { lazy: true, overviewPoints: 400, format: 'csv' });
    assert.equal(lazy.metadata.timeKind, kind === 'datetime' ? 'datetime' : 'numeric', `${kind}: the time column is read as such`);
    const eager = await eagerFrom(lazy);
    const n = eager.variables.s.data.length;
    assert.equal(n, ROWS - 1, `${kind}: the in-memory file has every row with a time`);
    const timeOverview = lazy.variables[lazy.metadata.timeName].data;
    const timeStart = lazy.metadata.timeStart;

    const hl = new Harness();
    hl.files.set('f', { data: lazy, transform: { ...INDEX }, invertedVariables: new Set() });
    const he = new Harness();
    he.files.set('f', { data: eager, transform: { ...INDEX }, invertedVariables: new Set() });

    // Entering row mode.
    assert.equal(hl._wantsLazyRowAxis('f'), true, `${kind}: a lazy file shown as Row index asks for row mode`);
    assert.equal(he._wantsLazyRowAxis('f'), false, `${kind}: a file in memory does not`);
    hl.plots.set('p', { traces: [{ fileId: 'f', varName: 's' }] });
    assert.equal(await hl._syncLazyRowAxis('f'), true, `${kind}: row mode entered`);
    assert.equal(hl.rebuilt, 1, `${kind}: the panel showing the file is drawn again`);
    assert.equal(lazy._duckdb.totalRows, n, `${kind}: the rows with a time are counted`);

    // The overview: every sample at its row.
    const x = hl._getTransformedTimeDataForVariable('f', 's');
    const s = hl._getTransformedVariableData('f', 's');
    assert.ok(s.length > 100 && s.length < n / 10, `${kind}: what is in memory is an overview`);
    for (let i = 0; i < s.length; i++) same(x[i], s[i], `${kind}: overview sample ${i} at its row`);
    same(x[0], 0, `${kind}: the overview starts at the first row`);
    same(x[x.length - 1], n - 1, `${kind}: the overview ends at the last row`);

    // A range, read as an analysis reads it: the in-memory rows.
    const eTimes = he._getTransformedTimeDataForVariable('f', 'w');
    const eValues = he._getTransformedVariableData('f', 'w');
    for (const [lo, hi] of [[0, 120.5], [8990.25, 9010], [17990, 18010.75], [n - 50, n - 1], [123.4, 123.6]]) {
        const source = hl._sourceRangeForDisplayRange('f', [lo, hi]);
        const rows = [];
        for await (const chunk of streamColumns(lazy, ['w'], { t0: source[0], t1: source[1] })) {
            const t = hl._transformFetchedPhaseTrajectory('f', chunk.x, chunk.x, chunk.yByVar, ['w']);
            for (let i = 0; i < t.time.length; i++) rows.push([t.time[i], t.valuesByVar.get('w')[i]]);
        }
        const want = [];
        for (let i = 0; i < eTimes.length; i++) if (eTimes[i] >= lo && eTimes[i] <= hi) want.push([eTimes[i], eValues[i]]);
        assert.equal(rows.length, want.length, `${kind}: rows in [${lo}, ${hi}]`);
        rows.forEach(([t, v], i) => { same(t, want[i][0], `${kind}: row ${i} of [${lo}, ${hi}]`); same(v, want[i][1], `${kind}: value ${i} of [${lo}, ${hi}]`); });
    }

    // A zoom's query: the rows at their place.
    const zoom = await duck.getColumnsRange(lazy, ['s'], 17000, 19000, 50000, { rows: true });
    assert.ok(zoom.x.length > 1000, `${kind}: a zoom reads the rows`);
    zoom.x.forEach((row, i) => same(row, zoom.yByVar.get('s')[i], `${kind}: zoomed row ${row}`));

    // The cursors: what memory reads, bit for bit.
    const view = () => ({ id: 'main', panelId: 'p', isSpectrum: false, cursors: { a: NaN, b: NaN, enabled: true },
        plot: { traces: [{ fileId: 'f', varName: 'w' }], div: { data: [{ x: [-1e9, 1e9], y: [123456, 123456] }] } } });
    const lv = view();
    const ev = view();
    for (const position of [0, 5.5, 8999.5, 9000, 17999.25, 18000, 18000.5, n - 1, n - 1.5]) {
        await hl._requestLazyCursorRows(lv, 'a', lv.plot.traces[0], position);
        const series = hl._cursorSeriesForTrace(lv, lv.plot.traces[0], position, 'a');
        assert.equal(series.from, 'file', `${kind}: the cursor at ${position} reads the file`);
        const eagerSeries = he._cursorSeriesForTrace(ev, ev.plot.traces[0], position);
        same(hl._interpolateAt(series.times, series.values, position, 'linear'),
            he._interpolateAt(eagerSeries.times, eagerSeries.values, position, 'linear'), `${kind}: cursor at ${position}`);
    }
    const lb = hl._cursorTraceBounds(lv, lv.plot.traces[0]);
    same(lb.end, n - 1, `${kind}: the cursor reaches the last row`);

    // Leaving: the time column's overview and description are back.
    hl.files.get('f').transform = {};
    hl.files.get('f')._transformCache = null;
    assert.equal(hl._syncLazyRowAxis('f'), null);
    assert.equal(lazy._duckdb.rowAxis, null, `${kind}: out of row mode`);
    assert.equal(lazy._duckdb.generatedTime, false);
    assert.equal(lazy.variables[lazy.metadata.timeName].data, timeOverview, `${kind}: the time overview is back`);
    assert.equal(lazy.metadata.timeStart, timeStart);
    // And in again, as many times as the axis changes.
    hl.files.get('f').transform = { ...INDEX };
    assert.equal(await hl._syncLazyRowAxis('f'), true, `${kind}: row mode entered again`);
    const again = await duck.getColumnsRange(lazy, ['s'], 100, 200, 50000, { rows: true });
    again.x.forEach((row, i) => same(row, again.yByVar.get('s')[i], `${kind}: row ${row} after entering again`));
    await duck.release(lazy);
}

console.log('Lazy row-index tests passed: a lazy file shown against its row number places every row, reads every range and gives every cursor reading as the file in memory does, with an irregular datetime or numeric time and a row with no time; leaving row mode restores the time axis.');
