// The columns Python is handed from a lazy file are the columns it is handed
// from the same file in memory: every row, as seen.
//
//   node scripts/test-lazy-python-load.mjs
//
// The same CSV is loaded lazily, through the app's DuckDbSource on a real
// DuckDB-WASM engine (the Node build of the package the app ships), and as the
// arrays the in-memory path holds. `_seenColumns`
// (src/plots/methods/seen-columns-methods.js) reads both; the Python panel
// fills `sig`, `t` and `df` from what it yields. Checked, bit for bit:
//
//   · the time and every column, whole, with holes and ±∞ in the data;
//   · with every transform on: crop, time shift, gain, offset, inverted sign;
//   · a calendar time (milliseconds since 1970) and a generated axis (row
//     numbers, and a fixed step);
//   · the same rows whatever the chunk size, and with no column asked for;
//   · what the lazy file holds in memory is an overview, and is not what is
//     read;
//   · the list of what can be loaded: text columns are told apart;
//   · cancel stops the read;
//   · the time alone, as the app reads it to draw a Python variable over the
//     time of an open file (`_pythonFileTime`): the same bits, cropped and
//     shifted, a calendar, the count past the limit, an unsound time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const { streamColumns } = await import(new URL('../src/data/column-stream.js', import.meta.url));
const { installPlotDataMethods } = await import(new URL('../src/plots/methods/data-methods.js', import.meta.url));
const { installPlotSeenColumnsMethods } = await import(new URL('../src/plots/methods/seen-columns-methods.js', import.meta.url));

// PlotManager imports Plotly, so the few of its methods the data methods call
// are sliced out of it (as scripts/test-lazy-histogram.mjs does).
const managerSource = readFileSync(new URL('../src/plots/plot-manager.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
assert.match(managerSource, /installPlotSeenColumnsMethods\(PlotManager\);/, 'the plot manager has the seen-columns methods');
function sliceMethod(name) {
    const match = new RegExp(`\\n    (async )?${name}\\(([^)]*(?:\\{[^}]*\\}[^)]*)?)\\) \\{\\n`).exec(managerSource);
    assert.ok(match, `${name} is present`);
    const braceAt = match.index + match[0].length - 2;
    const end = managerSource.indexOf('\n    }\n', braceAt);
    return `proto.${name} = ${match[1] || ''}function(${match[2]}) ${managerSource.slice(braceAt, end + '\n    }'.length)};`;
}
const managerMethods = {};
vm.runInNewContext(['_getTimeVar', 'isVariableSignInverted', '_timeShiftForMode', '_extractUnit', '_traceName'].map(sliceMethod).join('\n'), { proto: managerMethods, console });

class Harness {
    constructor() {
        this.files = new Map();
        this.activeFileId = 'f';
    }
}
installPlotDataMethods(Harness);
installPlotSeenColumnsMethods(Harness);
Object.assign(Harness.prototype, managerMethods);

// ── Fixtures ────────────────────────────────────────────────────────────────
let seed = 41;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const ROWS = 30011;
// Seconds, with holes and an infinity in `a`, and a text column.
const numeric = ['t,a,b,label'];
// A calendar time, a row every 250 ms.
const calendar = ['when,a,b'];
const startMs = Date.UTC(2024, 2, 9, 22, 15, 0);
for (let i = 0; i < ROWS; i++) {
    const a = Math.sin(i / 200) * 3 + random();
    const aText = i % 137 === 5 ? '' : (i % 6007 === 13 ? 'inf' : String(Math.round(a * 1e6) / 1e6));
    const b = String(Math.round((random() - 0.5) * 4000) / 100);
    numeric.push(`${(i * 0.02).toFixed(2)},${aText},${b},${i % 2 ? 'odd' : 'even'}`);
    calendar.push(`${new Date(startMs + i * 250).toISOString()},${aText},${b}`);
}
const generatedProfile = {
    delimiter: ',',
    decimalSeparator: '.',
    rawHeaders: ['t', 'a', 'b', 'label'],
    headers: [{ name: 't' }, { name: 'a' }, { name: 'b' }, { name: 'label' }],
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
db.registerFileText('numeric.csv', numeric.join('\n') + '\n');
db.registerFileText('calendar.csv', calendar.join('\n') + '\n');
const duck = new DuckDbSource();
duck._db = db;
duck._conn = db.connect();

let tableId = 0;
const loadLazy = (handle, csvProfile = null) =>
    duck._loadIntoLegacy(handle, `omv_py_${tableId++}`, { lazy: true, overviewPoints: 300, format: 'csv', csvProfile });
// The file as the in-memory path holds it: every row of every numeric column.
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
async function read(h, names, options = {}) {
    const chunks = [];
    for await (const chunk of h._seenColumns('f', names, options)) {
        assert.equal(chunk.time.length, chunk.rows, 'a chunk says how many rows it holds');
        assert.ok(chunk.time instanceof Float64Array, 'the time is a Float64Array');
        for (const name of names) {
            assert.ok(chunk.values.get(name) instanceof Float64Array, `${name} is a Float64Array`);
            assert.equal(chunk.values.get(name).length, chunk.rows, `${name} has the chunk's rows`);
        }
        chunks.push(chunk);
    }
    const rows = chunks.reduce((n, c) => n + c.rows, 0);
    const join = (pick) => {
        const out = new Float64Array(rows);
        let at = 0;
        for (const c of chunks) { out.set(pick(c), at); at += c.rows; }
        return out;
    };
    return { rows, chunks: chunks.length, time: join(c => c.time), values: new Map(names.map(name => [name, join(c => c.values.get(name))])) };
}
function assertSameBits(got, want, label) {
    assert.equal(got.length, want.length, `${label}: ${got.length} rows, in memory ${want.length}`);
    for (let i = 0; i < want.length; i++) {
        if (!Object.is(got[i], want[i])) assert.fail(`${label}: row ${i} is ${got[i]}, in memory ${want[i]}`);
    }
}
function assertSameRead(got, want, names, label) {
    assertSameBits(got.time, want.time, `${label}, time`);
    for (const name of names) assertSameBits(got.values.get(name), want.values.get(name), `${label}, ${name}`);
}

const EVERY = { gain: 2.5, yOffset: -3, timeShift: 7, cropStart: 40, cropEnd: 330 };
let checks = 0;

// ── Seconds ─────────────────────────────────────────────────────────────────
{
    const lazy = await loadLazy('numeric.csv');
    const eager = await eagerFrom(lazy);
    assert.ok(lazy.variables.a.data.length < ROWS / 10, 'what is in memory of the lazy file is an overview');
    assert.equal(eager.variables.a.data.length, ROWS, 'the in-memory copy has every row');

    for (const [label, transform, inverted] of [
        ['no transform', {}, []],
        ['crop, shift, gain, offset, sign', EVERY, ['b']],
        ['a crop that keeps nothing', { cropStart: 1e6, cropEnd: 2e6 }, []],
    ]) {
        const lh = harness(lazy, transform, inverted);
        const eh = harness(eager, transform, inverted);
        for (const names of [['a', 'b'], ['b'], []]) {
            const want = await read(eh, names);
            for (const chunkRows of [undefined, 4096, 1000]) {
                const got = await read(lh, names, { chunkRows });
                assertSameRead(got, want, names, `${label}, ${JSON.stringify(names)}, chunks of ${chunkRows}`);
                checks++;
            }
            // The in-memory read gives the same rows in pieces too.
            assertSameRead(await read(eh, names, { chunkRows: 777 }), want, names, `${label}, in memory in chunks`);
        }
    }

    const whole = await read(harness(lazy), ['a', 'b']);
    assert.equal(whole.rows, ROWS, 'every row of the file is read, not the overview');
    assert.equal(whole.time[ROWS - 1], Number(((ROWS - 1) * 0.02).toFixed(2)), 'down to the last row');
    assert.ok(Number.isNaN(whole.values.get('a')[5]), 'a hole is NaN');
    assert.equal(whole.values.get('a')[13], Infinity, 'an infinity stays one');
    const seen = await read(harness(lazy, EVERY, ['b']), ['a', 'b']);
    assert.ok(seen.rows > 0 && seen.rows < ROWS, 'the crop keeps a part');
    assert.equal(seen.time[0], 40 + 7, 'the time is the shifted one, from the crop\'s start');
    const row = Math.round(40 / 0.02);
    assert.equal(seen.values.get('b')[0], -Number(numeric[row + 1].split(',')[2]) * 2.5 - 3, 'gain, offset and sign are applied');

    const info = harness(lazy, EVERY)._seenColumnsInfo('f');
    assert.equal(info.lazy, true);
    assert.equal(info.timeName, 't');
    assert.equal(info.timeKind, 'seconds');
    assert.equal(info.rows, ROWS, 'the file\'s rows');
    assert.equal(info.rowsExact, false, 'with a crop the rows seen are not known before reading');
    assert.equal(harness(lazy)._seenColumnsInfo('f').rowsExact, true, 'without one they are');
    assert.deepEqual(info.variables.map(v => [v.name, v.reason]), [['a', ''], ['b', ''], ['label', 'text']], 'numbers can be loaded, text is told apart');
    const eagerInfo = harness(eager, EVERY)._seenColumnsInfo('f');
    assert.equal(eagerInfo.lazy, false);
    assert.equal(eagerInfo.rows, seen.rows, 'in memory the rows seen are counted');
    assert.equal(eagerInfo.rowsExact, true);
    console.log(`lazy python load: the columns read from the file are the in-memory ones (${checks} reads: 3 transforms, 3 column sets, 3 chunk sizes)`);
}

// ── A calendar time ─────────────────────────────────────────────────────────
{
    let elapsedChecked = false;
    const lazy = await loadLazy('calendar.csv');
    const eager = await eagerFrom(lazy);
    const lh = harness(lazy);
    assert.equal(lh._seenColumnsInfo('f').timeKind, 'calendar', 'a file of timestamps has a calendar time');
    const want = await read(harness(eager), ['a', 'b']);
    const got = await read(lh, ['a', 'b'], { chunkRows: 5000 });
    assertSameRead(got, want, ['a', 'b'], 'calendar');
    assert.equal(got.rows, ROWS);
    assert.equal(got.time[0], startMs, 'the time is milliseconds since 1970');
    assert.equal(got.time[ROWS - 1], startMs + (ROWS - 1) * 250);
    // Shown as elapsed time, it is seconds from the first row.
    const elapsed = { timeDisplayMode: 'elapsed' };
    const eh = harness(lazy, elapsed);
    if (eh._seenColumnsInfo('f').timeKind === 'seconds') {
        const wantElapsed = await read(harness(eager, elapsed), ['a']);
        const gotElapsed = await read(eh, ['a'], { chunkRows: 5000 });
        assertSameRead(gotElapsed, wantElapsed, ['a'], 'calendar shown as elapsed');
        assert.equal(lazy.metadata.timeOriginMs, startMs, 'elapsed time counts from the file\'s first row, not from the overview\'s');
        assert.equal(gotElapsed.time[0], 0, 'elapsed seconds start at the first row');
        assert.equal(gotElapsed.time[4], 1, 'and count seconds');
        elapsedChecked = true;
    }
    assert.ok(elapsedChecked, 'a calendar time shown as elapsed is seconds');
    console.log('lazy python load: a calendar time is read as milliseconds since 1970, and as seconds when shown elapsed');
}

// ── A generated axis ────────────────────────────────────────────────────────
{
    const lazy = await loadLazy('numeric.csv', generatedProfile);
    const eager = await eagerFrom(lazy);
    for (const [label, transform] of [['row numbers', {}], ['row numbers, cropped and scaled', { cropStart: 100, cropEnd: 20000, gain: -2 }]]) {
        const want = await read(harness(eager, transform), ['a', 'b']);
        const got = await read(harness(lazy, transform), ['a', 'b'], { chunkRows: 3000 });
        assertSameRead(got, want, ['a', 'b'], label);
    }
    const got = await read(harness(lazy), ['a']);
    assert.equal(got.rows, ROWS);
    assert.equal(got.time[12345], 12345, 'a generated axis counts the file\'s rows across chunks');
    console.log(`lazy python load: a generated axis is read whole (${harness(lazy)._seenColumnsInfo('f').timeKind})`);
}

// ── Cancel ──────────────────────────────────────────────────────────────────
{
    const lazy = await loadLazy('numeric.csv');
    for (const data of [lazy, await eagerFrom(lazy)]) {
        const controller = new AbortController();
        let chunks = 0;
        await assert.rejects(async () => {
            for await (const chunk of harness(data)._seenColumns('f', ['a'], { signal: controller.signal, chunkRows: 2000 })) {
                assert.ok(chunk.rows > 0);
                if (++chunks === 2) controller.abort();
            }
        }, { name: 'AbortError' });
        assert.equal(chunks, 2, 'no chunk comes after the cancel');
    }
    console.log('lazy python load: cancel stops the read, lazy and in memory');
}

// ── The time alone, as the X axis of a Python variable ──────────────────────
// A Python variable can be drawn over the time of an open file without that
// time being loaded into Python (src/app/methods/python-plot-methods.js): the
// app reads it with _pythonFileTime. The same numbers, lazy and in memory.
{
    const { installPythonPlotMethods } = await import(new URL('../src/app/methods/python-plot-methods.js', import.meta.url));
    class App {}
    installPythonPlotMethods(App);
    const timeOf = (data, transform, options) => {
        const app = new App();
        app.plotManager = harness(data, transform);
        return app._pythonFileTime('f', options);
    };
    const sameBits = (got, want, label) => {
        assert.equal(got.rows, want.rows, `${label}: the same number of rows`);
        assert.ok(got.time instanceof Float64Array && got.time.length === got.rows, `${label}: one value per row`);
        assert.ok(Buffer.from(got.time.buffer).equals(Buffer.from(want.time.buffer)), `${label}: the time, bit for bit`);
        assert.equal(got.sound, want.sound, label);
    };
    const lazy = await loadLazy('numeric.csv');
    const eager = await eagerFrom(lazy);
    for (const [label, transform] of [
        ['whole', {}],
        ['cropped and shifted', { cropStart: 12.5, cropEnd: 431.07, timeShift: -3.25 }],
        ['cropped to nothing', { cropStart: 5000, cropEnd: 6000 }],
    ]) {
        const want = await timeOf(eager, transform);
        const got = await timeOf(lazy, transform);
        sameBits(got, want, `the time of a file, ${label}`);
        assert.equal(got.sound, true);
        if (label === 'whole') {
            assert.equal(got.rows, ROWS);
            assert.equal(got.time[ROWS - 1], (ROWS - 1) * 0.02);
            // What a lazy file holds in memory is its overview: not what is read.
            assert.ok(lazy.variables.t.data.length < ROWS / 10, 'the lazy file holds an overview');
        }
        if (label === 'cropped and shifted') {
            assert.ok(got.rows > 20000 && got.rows < ROWS, `a crop leaves ${got.rows} of ${ROWS} rows`);
            assert.equal(harness(lazy, transform)._seenColumnsInfo('f').rowsExact, false, 'a cropped lazy file is counted by reading it');
        }
        if (label === 'cropped to nothing') assert.equal(got.rows, 0);
    }
    // The most a drag brings from Python has a limit of its own, twice a
    // load's, asked of Python and held to over a file's time too.
    {
        const { PYTHON_PLOT_MAX_VALUES } = await import(new URL('../src/app/methods/python-plot-methods.js', import.meta.url));
        assert.equal(PYTHON_PLOT_MAX_VALUES, 100_000_000);
        const asked = [];
        const drawOver = async (data, limit) => {
            const app = new App();
            app.plotManager = harness(data, {});
            app.files = new Map([['f', { name: 'numeric' }]]);
            app._pythonSyncState = () => {};
            app._pythonPlotMaxValuesForTest = limit;
            app._pythonEngine = () => ({
                async fetch(request) {
                    asked.push(request.maxValues);
                    return { ok: true, info: { ok: true, rows: ROWS, items: [{ ok: true }] }, arrays: [new Float64Array(ROWS), new Float64Array(ROWS)] };
                },
            });
            return app._pythonFetchOverFile({ axis: { kind: 'file', fileId: 'f' } }, [{ name: 'v' }]);
        };
        for (const data of [lazy, eager]) {
            const whole = await drawOver(data, 0);
            assert.equal(whole.failed, undefined, 'under the limit');
            assert.equal(asked.at(-1), PYTHON_PLOT_MAX_VALUES);
            assert.equal((await drawOver(data, 2 * ROWS)).failed, undefined, 'at the limit: the variable and its axis');
            const before = asked.length;
            assert.ok((await drawOver(data, 2 * ROWS - 1)).failed, 'past it, it is said');
            assert.equal(asked.length, before, 'and nothing is asked of Python');
        }
    }
    // A calendar: milliseconds since 1970.
    const lazyCalendar = await loadLazy('calendar.csv');
    const eagerCalendar = await eagerFrom(lazyCalendar);
    const calendarLazy = await timeOf(lazyCalendar, {});
    sameBits(calendarLazy, await timeOf(eagerCalendar, {}), 'a calendar time');
    assert.equal(calendarLazy.time[0], startMs);
    assert.equal(calendarLazy.time[ROWS - 1], startMs + (ROWS - 1) * 250);
    // The rows are counted as they come, for the panel's state.
    const counted = [];
    await timeOf(lazy, {}, { onRows: rows => counted.push(rows) });
    assert.ok(counted.length >= 1 && counted.at(-1) === ROWS && counted.every((rows, i) => i === 0 || rows > counted[i - 1]));
    // Past what may be kept, the rows are counted and the values let go.
    for (const data of [lazy, eager]) {
        const over = await timeOf(data, {}, { maxRows: 10000 });
        assert.equal(over.time, null);
        assert.equal(over.rows, ROWS, 'still counted whole: the message says how many');
        const exact = await timeOf(data, {}, { maxRows: ROWS });
        assert.equal(exact.time.length, ROWS);
    }
    // A time with a hole, or that goes back, is told apart.
    for (const [label, spoil] of [['a NaN', time => { time[777] = NaN; }], ['a step back', time => { time[900] = time[899] - 1; }], ['an infinity', time => { time[ROWS - 1] = Infinity; }]]) {
        const spoiled = structuredClone(eager);
        spoil(spoiled.variables.t.data);
        assert.equal((await timeOf(spoiled, {})).sound, false, `${label} is not a sound axis`);
    }
    const repeated = structuredClone(eager);
    repeated.variables.t.data[900] = repeated.variables.t.data[899];
    assert.equal((await timeOf(repeated, {})).sound, true, 'a repeated instant does not go back');
    // Cancel.
    for (const data of [lazy, eager]) {
        const controller = new AbortController();
        await assert.rejects(() => timeOf(data, {}, { signal: controller.signal, onRows: () => controller.abort() }), { name: 'AbortError' });
    }
    console.log(`lazy python load: the time of a file alone, for a Python plot's X axis — ${ROWS} rows, cropped, a calendar, counted, capped, cancelled`);
}

duck._conn.close();
