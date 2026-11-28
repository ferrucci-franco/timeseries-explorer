// rand() and randn() in a formula give the same doubles on a file in
// memory-saving (lazy) mode as on the same file in memory.
//
//   node scripts/test-lazy-noise.mjs
//
// A CSV is loaded lazily through the app's DuckDbSource on a real DuckDB-WASM
// engine (the Node build of the package the app ships), and as the arrays the
// in-memory path holds. The same formula variable is created on both, with the
// same seed, by the app's own derived-variable code: in memory the compiled
// formula (src/expr/compile.js), lazily its SQL form (src/expr/sql.js), which
// writes the same integer and IEEE arithmetic (src/expr/noise.js). Every row
// is compared bit for bit:
//
//   · rand() and randn() alone, in arithmetic with the file's columns, two
//     calls in one formula, an explicit seed;
//   · a random walk, cumsum(randn()), and diff() of a noise;
//   · a formula built on a noisy formula;
//   · a file whose rows are filtered and whose axis is the row number: the
//     noise follows the rows the app serves, not the lines of the file;
//   · a part of the rows (a zoomed read) is that part of the whole;
//   · the seed a new variable is given is kept, and gives the same noise again.
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import path from 'node:path';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const { streamColumns } = await import(new URL('../src/data/column-stream.js', import.meta.url));
const { installDerivedMethods } = await import(new URL('../src/app/methods/derived-methods.js', import.meta.url));
const { noiseSeries } = await import(new URL('../src/expr/noise.js', import.meta.url));

class Harness {
    constructor(data) {
        this.files = new Map([['f', { data }]]);
        this.activeFileId = 'f';
        this.derivedByFile = new Map();
        this.plotManager = { files: this.files, updateFileData() {}, plots: new Map() };
        this.parser = { _detectDataType: () => 'real', _isConstantValues: () => false };
    }
}
installDerivedMethods(Harness);
Object.assign(Harness.prototype, { _renderFilteredTree() {}, _rebuildPlotsUsingVariable() {}, _refreshLazyOverviewSoon() {} });

const ROWS = 60013;
const lines = ['t,a'];
for (let i = 0; i < ROWS; i++) {
    const a = i % 17 === 0 ? '' : String(Math.round(Math.sin(i / 300) * 1e6) / 1e5);
    lines.push(`${(i * 0.01).toFixed(2)},${a}`);
}
const filteredLines = ['tag,t,v'];
for (let i = 0; i < 12007; i++) {
    const tag = i % 5 === 2 ? 'drop' : 'keep';
    const t = i % 41 === 7 ? '' : (i * 0.5).toFixed(1);
    filteredLines.push(`${tag},${t},${String(Math.round(Math.cos(i / 70) * 1e5) / 1e3)}`);
}
const filteredProfile = {
    delimiter: ',',
    decimalSeparator: '.',
    rawHeaders: ['tag', 't', 'v'],
    headers: [{ name: 'tag' }, { name: 't' }, { name: 'v' }],
    dataStartIndex: 1,
    numericColumnIndexes: [1, 2],
    sampleRows: [],
    timeSource: { ok: true, kind: 'numeric', strategy: 'numeric', sourceIndexes: [1], name: 't' },
    rowFilter: { enabled: true, columnIndex: 0, operator: '==', value: 'keep' },
};
const generatedProfile = { ...filteredProfile, numericColumnIndexes: [2], timeSource: { ok: true, strategy: 'generated-index', name: 'index' } };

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
db.registerFileText('sig.csv', lines.join('\n') + '\n');
db.registerFileText('filtered.csv', filteredLines.join('\n') + '\n');
const duck = new DuckDbSource();
duck._db = db;
duck._conn = db.connect();

let tableId = 0;
const loadLazy = (handle, csvProfile = null) =>
    duck._loadIntoLegacy(handle, `omv_noise_${tableId++}`, { lazy: true, overviewPoints: 300, format: 'csv', csvProfile });
async function readAll(data, names, options = {}) {
    const out = new Map(names.map(name => [name, []]));
    const x = [];
    for await (const chunk of streamColumns(data, names, options)) {
        x.push(...chunk.x);
        for (const name of names) out.get(name).push(...chunk.yByVar.get(name));
    }
    return { x: Float64Array.from(x), y: new Map(names.map(name => [name, Float64Array.from(out.get(name))])) };
}
// The same file as the in-memory path holds it: the rows the lazy queries serve.
async function eagerFrom(lazy) {
    const names = Object.keys(lazy.variables).filter(name => name !== lazy.metadata.timeName);
    const { x, y } = await readAll(lazy, names);
    const data = structuredClone({ metadata: lazy.metadata, variables: Object.fromEntries(
        Object.entries(lazy.variables).map(([name, variable]) => [name, { ...variable, data: null }])) });
    data.variables[lazy.metadata.timeName].data = x;
    for (const name of names) data.variables[name].data = y.get(name);
    return data;
}
const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
let checks = 0;
function bitwise(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!same(actual[i], expected[i])) assert.fail(`${label}: row ${i} is ${actual[i]} on the lazy file, ${expected[i]} in memory`);
    }
    checks++;
}

async function compare(label, handle, profile, formulas) {
    const lazy = await loadLazy(handle, profile);
    const eager = await eagerFrom(lazy);
    const lazyApp = new Harness(lazy);
    const eagerApp = new Harness(eager);
    const rows = eager.variables[eager.metadata.timeName].data.length;
    for (const [name, formula, seed] of formulas) {
        // In memory first: a formula given no seed is handed a new one, which
        // the lazy file's variable is then created with — as a view restores it.
        const made = eagerApp._createFormulaVariableFor('f', name, formula, { seed });
        assert.equal(made.name, name);
        const entry = eagerApp.derivedByFile.get('f').get(name);
        const usesSeed = /rand[n]?\(\s*\)/.test(formula);
        assert.equal(Number.isInteger(entry.seed), usesSeed, `${label}, ${formula}: a seed is kept exactly when the formula draws from one`);
        if (seed !== undefined && usesSeed) assert.equal(entry.seed, seed, `${label}, ${formula}: the seed given is the seed kept`);
        const result = lazyApp._createFormulaVariableFor('f', name, formula, { seed: entry.seed });
        assert.equal(result.lazyOverviewOnly, false, `${label}, ${formula}: the formula has a SQL form on the lazy file`);
        assert.ok(lazy.variables[name]._duckdbExpr, `${label}, ${formula}: and carries it`);
        assert.ok(lazy.variables[name]._duckdbWindows.length > 0, `${label}, ${formula}: with the row number as a window column`);
        const got = (await readAll(lazy, [name])).y.get(name);
        assert.equal(got.length, rows);
        bitwise(got, eager.variables[name].data, `${label}, ${name} = ${formula}`);
    }
    return { lazy, eager, lazyApp, eagerApp, rows };
}

const main = await compare('a CSV', 'sig.csv', null, [
    ['u', 'rand()', 11],
    ['z', 'randn()', 11],
    ['noisy', 'a + 0.2 * randn()', 20260101],
    ['two', 'randn() - randn() + rand()', 5],
    ['fixed', 'rand(7) + randn(123456789012)', undefined],
    ['walk', 'cumsum(randn())', 4294967295],
    ['jumps', 'diff(rand()) * 3', 3],
    ['fresh', 'a * rand() + randn()', undefined],
    // Formulas on formulas: the noise below is read, not drawn again.
    ['onNoisy', 'noisy * 2 + z', undefined],
    ['again', 'abs(walk) + randn()', 6],
]);
// The values are the generator's: row i of the file is sample i.
bitwise(main.eager.variables.u.data, noiseSeries('rand', 11, 0, main.rows), 'rand() is sample i of stream 0');
bitwise(main.eager.variables.z.data, noiseSeries('randn', 11, 0, main.rows), 'randn() is sample i of stream 0');
// A new variable without a seed got one, and it is not the same every time.
const fresh = main.eagerApp.derivedByFile.get('f').get('fresh').seed;
assert.ok(Number.isInteger(fresh) && fresh >= 0 && fresh < 2 ** 32, 'a new variable is given a 32-bit seed');
checks++;
// Recomputed from its definition (a reload, a restored view): the same values.
{
    const before = Float64Array.from(main.eager.variables.fresh.data);
    const entry = main.eagerApp.derivedByFile.get('f').get('fresh');
    assert.equal(main.eagerApp._reapplyDerivedVariable('f', main.eager, 'fresh', entry), true);
    bitwise(main.eager.variables.fresh.data, before, 'reapplied from its definition, in memory');
    const lazyEntry = main.lazyApp.derivedByFile.get('f').get('fresh');
    assert.equal(lazyEntry.seed, fresh, 'the lazy definition keeps the seed');
    assert.equal(main.lazyApp._reapplyDerivedVariable('f', main.lazy, 'fresh', lazyEntry), true);
    bitwise((await readAll(main.lazy, ['fresh'])).y.get('fresh'), before, 'reapplied from its definition, lazily');
}
// A zoomed read: a part of the rows is that part of the whole.
{
    const time = main.eager.variables[main.eager.metadata.timeName].data;
    const from = 20000; const to = 20500;
    const part = await readAll(main.lazy, ['z', 'noisy', 'walk'], { t0: time[from], t1: time[to] });
    assert.ok(part.x.length > 400 && part.x.length <= to - from + 1, `a range was read (${part.x.length} rows)`);
    const first = time.indexOf(part.x[0]);
    for (const name of ['z', 'noisy', 'walk']) {
        bitwise(part.y.get(name), main.eager.variables[name].data.slice(first, first + part.x.length), `rows ${first}… of ${name}`);
    }
}
// Rows filtered out and rows with no time: sample i is row i of what is served.
await compare('a filtered CSV', 'filtered.csv', filteredProfile, [
    ['z', 'randn()', 77],
    ['noisy', 'v + rand() - 0.5', 78],
    ['walk', 'cumsum(0.1 * randn())', 79],
]);
// An axis that is the row number.
await compare('a CSV with a generated axis', 'filtered.csv', generatedProfile, [
    ['z', 'randn()', 77],
    ['ramp', 'index + rand()', 78],
]);

console.log(`lazy noise: ${checks} comparisons, bit for bit, between a lazy file and the same file in memory`);
process.exit(0);
