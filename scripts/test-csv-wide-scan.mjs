// A CSV of many columns opens without the memory of the page growing with
// their number squared.
//
//   node scripts/test-csv-wide-scan.mjs
//
// Before a CSV is projected, one query counts, for every column, its filled
// cells, its numbers and its suspect cells, over the rows that have a time
// (_scanCsvLoad, csvColumnTypeScan). Each count used to carry a FILTER clause
// with the whole SQL of the time in it. DuckDB's memory for a query grows with
// the square of its filtered aggregates: a sweep of Bloquitos, 126 columns and
// 3.5 MB, took 1 GB more whatever its rows (20 rows took the same), and an
// iPhone closed the page, again and again. The counts are now a CASE inside
// the COUNT, over a column of the subquery that says once whether the row has
// a time.
//
// What is checked, on a real DuckDB-WASM engine (the Node build):
//   · the SQL: no FILTER clause for a column, the time's SQL not repeated for
//     each, and a length that grows with the columns, not faster;
//   · the counts: what the scan's query answers, column by column, is what
//     one plain query per column answers over the rows with a time — on a
//     file with rows without a time, text, missing values, numbers only a
//     per-cell reading reads, and columns that change after the sample;
//   · the types the load decides from them, against the in-memory reader;
//   · the memory: loading 126 and 400 columns stays far under what 126 took.
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import path from 'node:path';

register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const CsvParser = (await import(new URL('../src/parsers/csv-parser.js', import.meta.url))).default;
const { csvColumnTypeScan } = await import(new URL('../src/data/csv-sql-schema.js', import.meta.url));

const require = createRequire(import.meta.url);
// One Arrow for the whole process — see test-column-stream.mjs.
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
const conn = db.connect();
const parser = new CsvParser();
const SAMPLE_BYTES = 1024 * 1024;   // as _readFileSampleBuffer
const rssMb = () => process.memoryUsage().rss / 1048576;

// Every query the load sends, with the memory of the process around it.
const sent = [];
const duck = new DuckDbSource();
duck._db = db;
duck._conn = new Proxy(conn, {
    get(target, key) {
        if (key !== 'query') return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
        return (sql) => {
            const before = rssMb();
            const result = target.query(sql);
            sent.push({ sql, grew: rssMb() - before });
            return result;
        };
    },
});

let files = 0;
async function load(text, { lazy = false } = {}) {
    const bytes = new TextEncoder().encode(text);
    const profile = parser.inspectSample(bytes.buffer.slice(0, SAMPLE_BYTES), { maxRows: 700 });
    const handle = `wide-${++files}.csv`;
    db.registerFileBuffer(handle, bytes);
    sent.length = 0;
    const before = rssMb();
    const data = await duck._loadIntoLegacy(handle, `wide_${files}`, { lazy, overviewPoints: 10000, format: 'csv', csvProfile: profile });
    return { data, profile, grew: rssMb() - before, queries: sent.slice(), table: `wide_${files}`, read: await parser.parse(bytes.buffer) };
}
const scanOf = queries => queries.find(({ sql }) => /AS filled_0\b/.test(sql));

/** A sweep as Bloquitos writes it: `columns` signals of `rows` instants. */
function sweep(columns, rows) {
    const head = ['"t [s]"', ...Array.from({ length: columns }, (_, i) => `"k = ${Math.floor(i / 5)} N/m.s${i} [m]"`)];
    const lines = [head.join(',')];
    for (let r = 0; r < rows; r++) {
        const row = [String(+(r * 0.006).toPrecision(10))];
        for (let c = 0; c < columns; c++) row.push(String(+(Math.exp(-r * 0.001) * Math.cos(r * 0.01 * (c + 1))).toPrecision(10)));
        lines.push(row.join(','));
    }
    return lines.join('\r\n');
}

// ── 1. The SQL of the scan ──────────────────────────────────────────────────
{
    const small = await load(sweep(5, 50));
    const wide = await load(sweep(125, 50));
    const a = scanOf(small.queries).sql;
    const b = scanOf(wide.queries).sql;
    assert.ok(a && b, 'the load scans the columns');
    for (const sql of [a, b]) {
        assert.ok(!/AS (filled|numeric|suspect)_\d+[^,]*FILTER|FILTER \(WHERE[^)]*\)\s+AS (filled|numeric|suspect)_/.test(sql), 'no FILTER clause on a column\'s count');
        assert.ok((sql.match(/FILTER \(WHERE/g) || []).length <= 2, 'at most the two counts of the rows carry one');
        assert.equal((sql.match(/regexp_replace/g) || []).length, (a.match(/regexp_replace/g) || []).length, 'the time\'s SQL is written for the time, not for each column');
    }
    const perColumn = (b.length - a.length) / 120;
    assert.ok(perColumn < 800, `a column adds ${Math.round(perColumn)} characters to the scan (it was 5000)`);
    // The pure function, as the load calls it.
    const scan = csvColumnTypeScan(wide.profile, { filter: '"ok"' });
    if (scan) assert.ok(!/FILTER/.test(scan.selectList) && /CASE WHEN "ok" THEN/.test(scan.selectList));
    assert.equal(csvColumnTypeScan({ ...small.profile, scannedNumericColumns: [], scannedTextColumns: [], scannedPerCellColumns: [] }, {}).selectList.includes('CASE WHEN  THEN'), false);
}

// ── 2. The counts, against one plain query per column ───────────────────────
{
    // Rows without a time, in and after the sample; text that becomes numbers
    // and numbers that become text after it; missing values written five
    // ways; numbers only the per-cell reading reads; an empty column.
    const head = ['time', 'plain', 'late text', 'late number', 'holes', 'spaced', 'empty', 'words', 'mixed'];
    const lines = [head.join(';')];
    for (let r = 0; r < 900; r++) {
        const time = r % 50 === 7 ? '' : r % 211 === 0 ? 'n/a' : String(r * 0.5);
        lines.push([
            time,
            String(r * 1.25),
            r < 400 ? String(r) : 'OFF',
            r < 300 ? 'wait' : String(r / 7),
            ['', 'NaN', '-', 'null', String(r)][r % 5],
            r % 3 ? `${r} 000,5` : String(r),
            '',
            ['on', 'off', 'auto'][r % 3],
            r % 10 ? String(r) : `${r}x`,
        ].join(';'));
    }
    const { queries, table, profile, data, read } = await load(lines.join('\n'));
    const scan = scanOf(queries);
    assert.ok(scan, 'the scan ran');
    const answer = conn.query(scan.sql);
    const value = alias => Number(answer.getChild(alias)?.get(0));
    const timed = /\(SELECT \*, \((.*)\) AS "__omv_scan_timed" FROM /s.exec(scan.sql)?.[1];
    assert.ok(timed, 'whether a row has a time is worked out once, in the subquery');
    const count = sql => Number(conn.query(sql).getChildAt(0).get(0));
    const total = count(`SELECT COUNT(*) FROM ${table}`);
    const withTime = count(`SELECT COUNT(*) FROM ${table} WHERE ${timed}`);
    assert.equal(total, 900);
    assert.ok(withTime < total && withTime > 800, 'some rows have no time');
    assert.equal(value('n'), withTime, 'the rows with a time');
    assert.equal(value('n_untimed'), total - withTime, 'and those without');
    // Each count of each column, asked alone with the rows filtered by WHERE.
    const inner = [...scan.sql.matchAll(/COUNT\(\(CASE WHEN "__omv_scan_timed" THEN (.*?) END\)\) AS ((?:filled|numeric|suspect)_\d+)/gs)];
    assert.ok(inner.length >= 3 * 7, `the counts of every column (${inner.length})`);
    for (const [, sql, alias] of inner) {
        assert.equal(value(alias), count(`SELECT COUNT(${sql}) FROM ${table} WHERE ${timed}`), `${alias}: the count of the scan is the count of the column alone`);
    }
    // And what the load made of them is what the in-memory reader says.
    const kind = source => Object.fromEntries(Object.entries(source.variables).map(([name, variable]) => [name, variable.dataType === 'string' ? 'text' : 'number']));
    assert.deepEqual(kind(data), kind(read), 'the same columns are numbers and text');
    assert.equal(data.metadata.numTimesteps, read.metadata.numTimesteps, 'the same rows');
    assert.ok(profile.scannedTextColumns.length >= 2 && profile.scannedNumericColumns.length >= 3, 'the verdicts are written on the profile');
}

// ── 3. The memory ───────────────────────────────────────────────────────────
// 126 columns took 1000 MB more, with 20 rows as with 2000. The limit is far
// from both what it takes now (about 50 MB) and what it took.
{
    const LIMIT_MB = 350;
    for (const [columns, rows, lazy] of [[125, 20, false], [125, 2001, false], [125, 2001, true], [400, 20, false]]) {
        const { data, queries, grew } = await load(sweep(columns, rows), { lazy });
        assert.equal(Object.keys(data.variables).length, columns + 1);
        const scan = scanOf(queries);
        assert.ok(scan.grew < LIMIT_MB, `${columns} columns, ${rows} rows${lazy ? ', memory-saving' : ''}: the scan took ${Math.round(scan.grew)} MB`);
        assert.ok(grew < LIMIT_MB + 100, `${columns} columns, ${rows} rows${lazy ? ', memory-saving' : ''}: the load took ${Math.round(grew)} MB`);
    }
}

console.log('csv wide scan: ok');
process.exit(0);
