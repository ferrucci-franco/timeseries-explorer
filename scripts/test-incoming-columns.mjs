// A CSV another app sends with its numbers already read (src/app/incoming-columns.js).
//
//   · what opens is what the file holds when it is read: the same signals in
//     the same order, names, units, types, tree, folders, time axis and
//     metadata, and every value to the last bit;
//   · for a sweep, one run, names that are hard to keep (duplicates, numbers,
//     dots, parentheses, letters of other alphabets), missing and constant
//     values, runs that stopped early, and a file longer than the sample;
//   · columns that are not the file's are not used (null: the file is read):
//     a wrong value at either end, a row or a column more or less, an axis out
//     of order, something else than numbers;
//   · a file this way does not cover (dates, no time column, a units row) is
//     left to the reader.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import CsvParser from '../src/parsers/csv-parser.js';
import { dataFromColumns, usableColumns } from '../src/app/incoming-columns.js';

const parser = new CsvParser();
const SAMPLE_BYTES = 1024 * 1024;   // as _readFileSampleBuffer

const cell = value => (value === undefined ? '' : Number.isFinite(value) ? String(+value.toPrecision(10)) : 'NaN');
/** A CSV as Bloquitos writes it, and its columns. */
function table(heads, rows, valueAt) {
    const columns = heads.map(() => new Float64Array(rows));
    const lines = [heads.map(head => `"${head.replace(/"/g, '""')}"`).join(',')];
    for (let i = 0; i < rows; i++) {
        lines.push(heads.map((_, c) => {
            const text = cell(valueAt(i, c));
            columns[c][i] = text === '' ? NaN : Number(text);
            return text;
        }).join(','));
    }
    return { text: `\uFEFF${lines.join('\r\n')}`, columns };
}
const blobOf = text => new Blob([text]);
async function profileOf(file) {
    return parser.inspectSample(await file.slice(0, SAMPLE_BYTES).arrayBuffer(), { maxRows: 700 });
}
async function both({ text, columns }) {
    const file = blobOf(text);
    return {
        read: await parser.parse(await file.arrayBuffer()),
        given: await dataFromColumns(parser, file, await profileOf(file), columns),
    };
}
// 'real' for every number, as DuckDB says (the reader of a CSV picked by hand,
// which scripts/e2e-open-from-app.mjs compares in the real app): this parser
// calls a 0/1 signal boolean, and it would be drawn as stairs.
// Everything but the kind of array: a file in memory may hold either.
const plain = value => JSON.parse(JSON.stringify(value, (key, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v)));
function sameData(given, read, label) {
    assert.ok(given, `${label}: the columns are used`);
    assert.deepEqual(Object.keys(given.variables), Object.keys(read.variables), `${label}: the signals, in order`);
    for (const [name, variable] of Object.entries(read.variables)) {
        const other = given.variables[name];
        assert.ok(other.data instanceof Float64Array, `${label}: ${name} holds the array that was sent`);
        assert.deepEqual({ ...other, data: null }, { ...variable, data: null, dataType: 'real' }, `${label}: ${name}, all but its values`);
        assert.equal(other.data.length, variable.data.length);
        for (let i = 0; i < variable.data.length; i++) if (!Object.is(other.data[i], variable.data[i])) assert.fail(`${label}: ${name}[${i}] is ${other.data[i]}, the file says ${variable.data[i]}`);
    }
    assert.deepEqual(plain(given.tree), JSON.parse(JSON.stringify(plain(read.tree)).replaceAll('"dataType":"boolean"', '"dataType":"real"')), `${label}: the tree`);
    assert.deepEqual(given.metadata, read.metadata, `${label}: what is said of the file`);
}
const wave = (i, c) => (c ? Math.exp(-i * 0.001 * c) * Math.cos(i * 0.01 * c) * 10 ** (c % 7 - 3) : i * 0.005);

const sweep = (runs, signals) => ['t [s]', ...runs.flatMap(k => signals.map(signal => `k = ${k} N/m.${signal}`))];
const CASES = {
    'a sweep': table(sweep([2.5, 10, 17.5], ['x [m]', 'v [m/s]', 'F [N]', 'Gain']), 2001, wave),
    'one run': table(['t [s]', 'x [m]', 'Gain', 'Gain_2'], 500, wave),
    'boxes inside a sweep': table(sweep([0.05, 1], ['PID.u', 'PID.Gain', 'PID.Intégrateur [1/s]', 'vo [V]']).map(h => h.replace('k = ', 'PID Kp = ').replace(' N/m', ' 1/V')), 300, wave),
    'names hard to keep': table(['t [s]', '2', '1', 'R (1)', 'R (2)', 'θ [°]', 'a.b.c', 'V_R1 [V]', 'x "y" [m]', 'η [%]', 'i [Ω·m]'], 120, wave),
    'missing, constant and 0/1 values': table(['t [s]', 'holes', 'none', 'NaN only', 'constant', 'logic', 'zero', 'big'], 400,
        (i, c) => [i * 0.1, i % 3 ? i : NaN, undefined, NaN, 5, i % 2, 0, i * 1e300][c]),
    'a run that stopped early': table(['t [s]', 'k = 1.x [m]', 'k = 2.x [m]'], 900, (i, c) => (c === 2 && i > 350 ? undefined : wave(i, c))),
    'longer than the sample': table(['t [s]', ...Array.from({ length: 24 }, (_, i) => `k = ${i >> 2}.s${i} [V]`)], 12000, wave),
    'a sample that stops inside a row': table(['t [s]', ...Array.from({ length: 208 }, (_, i) => `k = ${i >> 5}.s${i} [V]`)], 1200, wave),
    'a very wide one': table(['t [s]', ...Array.from({ length: 1500 }, (_, i) => `k = ${i >> 5}.s${i} [V]`)], 150, wave),
    'two rows at one instant': table(['t [s]', 'x [m]'], 300, (i, c) => (c ? i : Math.floor(i / 2) * 0.1)),
    'a short one': table(['t [s]', 'x [m]'], 3, wave),
};
assert.ok(CASES['longer than the sample'].text.length > 2 * SAMPLE_BYTES);
for (const [label, made] of Object.entries(CASES)) {
    const { read, given } = await both(made);
    sameData(given, read, label);
}

// ── Columns that are not the file's: the file is read ───────────────────────
{
    const made = CASES['longer than the sample'];
    const file = blobOf(made.text);
    const profile = await profileOf(file);
    const use = columns => dataFromColumns(parser, file, profile, columns);
    const edit = (change) => { const columns = made.columns.map(column => column.slice()); return change(columns) || columns; };
    assert.ok(await use(edit(() => {})));
    const rows = made.columns[0].length;
    const refused = {
        'a value of the first rows': c => { c[3][7] += 1e-9; },
        'a value of the last row': c => { c[24][rows - 1] += 1e-9; },
        'a missing value that is not': c => { c[5][rows - 2] = NaN; },
        'two signals exchanged': c => { [c[1], c[2]] = [c[2], c[1]]; },
        'a row less': c => c.map(column => column.subarray(0, rows - 1)),
        'a row more': c => c.map((column) => { const longer = new Float64Array(rows + 1); longer.set(column); longer[rows] = 1e9; return longer; }),
        'a signal less': c => c.slice(0, -1),
        'a signal more': c => [...c, c[1]],
        'columns of different lengths': c => { c[2] = c[2].subarray(1); },
        'an axis out of order': c => { [c[0][5000], c[0][5001]] = [c[0][5001], c[0][5000]]; },
        'an axis with a hole': c => { c[0][6000] = NaN; },
        'arrays that are not numbers': c => c.map(column => Array.from(column)),
        'single precision': c => c.map(column => Float32Array.from(column)),
    };
    for (const [label, change] of Object.entries(refused)) assert.equal(await use(edit(change)), null, `${label}: not used`);
    for (const nothing of [null, undefined, 'x', {}, [], [1, 2]]) assert.equal(await use(nothing), null);
    assert.equal(usableColumns([new Float64Array(0), new Float64Array(0)], 2), false, 'no rows');
}

// ── Files left to the reader ────────────────────────────────────────────────
for (const [label, text] of Object.entries({
    dates: 'date,x\n2026-01-01 00:00,1\n2026-01-01 01:00,2\n2026-01-01 02:00,3\n',
    'no time column': 'a,b\n1,2\n2,4\n3,6\n',
    'a units row': 't,x\n[s],[m]\n0,1\n1,2\n2,3\n',
    'a title above the table': 'my file\nt,x\n0,1\n1,2\n2,3\n',
})) {
    const file = blobOf(text);
    const columns = [Float64Array.of(0, 1, 2), Float64Array.of(1, 2, 3)];
    assert.equal(await dataFromColumns(parser, file, await profileOf(file), columns), null, label);
}

// A file given on the command line, with its columns read from it: node scripts/test-incoming-columns.mjs big.csv
if (process.argv[2]) {
    const text = readFileSync(process.argv[2], 'utf8');
    const lines = text.split('\r\n');
    const columns = lines[0].split('","').map(() => new Float64Array(lines.length - 1));
    for (let i = 1; i < lines.length; i++) lines[i].split(',').forEach((value, c) => { columns[c][i - 1] = value === '' ? NaN : Number(value); });
    const { read, given } = await both({ text, columns });
    sameData(given, read, process.argv[2]);
    console.log(`${process.argv[2]}: ${columns.length} columns of ${lines.length - 1} rows, the same`);
}
console.log('incoming columns: ok');
