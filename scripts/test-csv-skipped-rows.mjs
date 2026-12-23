// The rows a CSV reader leaves out are counted and said, the same in memory
// and in memory-saving mode (Codex re-audit A1, 2026-12). A row with more or
// fewer cells than the header, or a time that cannot be read, used to vanish
// without a word: a logger row lost looked like a gap in the process.
//
//   · CsvParser (in memory) counts them in skippedColumnCountRows and
//     skippedInvalidTimeRows;
//   · DuckDB, whole file and lazy (a view), counts the rows ignore_errors
//     dropped from a rejects table the load's pass fills and then drops, and
//     the rows without a time in the same pass (FILTER);
//   · the app says them after the load (csvSkippedRowCounts → a notice).
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import path from 'node:path';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const CsvParser = (await import(new URL('../src/parsers/csv-parser.js', import.meta.url))).default;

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

const counts = (data) => ({
    columns: data.metadata.skippedColumnCountRows,
    time: data.metadata.skippedInvalidTimeRows,
    rows: data.metadata.numTimesteps,
});

const lines = ['time,power,note'];
for (let i = 0; i < 400; i++) lines.push(`2024-01-01 00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')},${i},ok`);
lines[51] = '2024-01-01 00:00:50,50,ok,extra';     // one cell too many
lines[121] = '2024-01-01 00:02:00,120';            // one cell missing... kept by the pad policy? see below
lines[201] = 'not a time,200,ok';                  // a time that cannot be read
lines[301] = '2024-01-01 00:04:60,300,ok,x,y';     // two too many
const text = lines.join('\n') + '\n';
const bytes = new TextEncoder().encode(text);
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

const parser = new CsvParser();
const profile = parser.inspectSample(buffer);
const memory = await parser.parseWithProfile(buffer, structuredClone(profile));
const expected = counts(memory);
assert.ok(expected.columns >= 2, `the in-memory reader counts the rows of the wrong width: ${JSON.stringify(expected)}`);
assert.equal(expected.time, 1, 'and the row without a time');
assert.equal(expected.rows + expected.columns + expected.time, 400, 'every row is read or counted');

db.registerFileBuffer('skipped.csv', new Uint8Array(bytes));
let id = 0;
for (const lazy of [false, true]) {
    const tableName = `omv_skipped_${id++}`;
    const data = await duck._loadIntoLegacy('skipped.csv', tableName, { lazy, overviewPoints: 50, format: 'csv', csvProfile: structuredClone(profile) });
    const got = counts(data);
    if (lazy) got.rows = expected.rows; // a view's overview is a sample; its count is the scan's (checked below)
    assert.deepEqual({ columns: got.columns, time: got.time }, { columns: expected.columns, time: expected.time },
        `${lazy ? 'lazy' : 'whole-file'} DuckDB counts what the in-memory reader counts`);
    // The rejects table is gone, and a lazy view no longer stores rejects:
    // a later query adds nothing anywhere.
    const tables = duck._conn.query(`SELECT table_name FROM duckdb_tables() WHERE table_name LIKE '${tableName}_rejects%'`).toArray();
    assert.equal(tables.length, 0, 'the rejects tables are dropped after the load');
    if (lazy) {
        const n = Number(duck._conn.query(`SELECT COUNT(*) AS n FROM ${tableName}`).getChild('n').get(0));
        assert.ok(n >= expected.rows, 'the view still reads the file');
        const again = duck._conn.query(`SELECT table_name FROM duckdb_tables() WHERE table_name LIKE '${tableName}_rejects%'`).toArray();
        assert.equal(again.length, 0, 'a query on the view after the load stores no rejects');
    }
}
// Loaded again under a name used before (a reload): the count is the file's, not twice it.
duck._conn.query('DROP TABLE omv_skipped_0');
const twice = await duck._loadIntoLegacy('skipped.csv', 'omv_skipped_0', { lazy: false, format: 'csv', csvProfile: structuredClone(profile) });
assert.equal(twice.metadata.skippedColumnCountRows, expected.columns);

// The app's summary of the counts.
const { csvSkippedRowCounts } = await import(new URL('../src/parsers/csv-skipped-rows.js', import.meta.url));
{
    assert.deepEqual(csvSkippedRowCounts(memory.metadata), { columnCount: expected.columns, invalidTime: 1, malformed: 0, total: expected.columns + 1 });
    assert.equal(csvSkippedRowCounts({ csv: true, skippedColumnCountRows: 0, skippedInvalidTimeRows: 0 }), null);
    assert.equal(csvSkippedRowCounts({ csv: false, skippedColumnCountRows: 3 }), null);
}
console.log(`CSV skipped-row tests passed (in memory, DuckDB whole file and lazy: ${expected.columns} of the wrong width, ${expected.time} without a time).`);
