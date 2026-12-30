// How to read a CSV, as said by the app that sends it (src/parsers/csv-declared-format.js):
// what is said wins, what is not is found in the file, and what does not fit is an error.
// In the app, in memory and in memory-saving mode: scripts/e2e-open-from-app.mjs.
import assert from 'node:assert/strict';
import CsvParser from '../src/parsers/csv-parser.js';
import { CsvFormatError, declaredCsvProfile, readDeclaredFormat } from '../src/parsers/csv-declared-format.js';

const parser = new CsvParser();
async function read(text, format) {
    const buffer = new TextEncoder().encode(text).buffer;
    const profile = declaredCsvProfile(parser, buffer, readDeclaredFormat(format));
    const { variables, metadata } = await parser.parseWithProfile(buffer, profile);
    const { timeKind: kind, timeName } = metadata;
    const values = {};
    for (const [name, variable] of Object.entries(variables)) {
        values[name] = Array.from(variable.data, value => (kind === 'datetime' && name === timeName ? new Date(value).toISOString().slice(0, 19) : value));
    }
    return { kind, time: values[timeName], values, variables, timeName, profile };
}
const misfit = async (text, format, detail) => {
    const error = await read(text, format).then(() => null, e => e);
    assert.ok(error instanceof CsvFormatError, `refused: ${JSON.stringify(format)}`);
    assert.equal(error.reason, 'format');
    assert.match(error.detail, detail);
};

// ── What may be said ────────────────────────────────────────────────────────
assert.equal(readDeclaredFormat(undefined), null);
assert.equal(readDeclaredFormat({}), null);
assert.equal(readDeclaredFormat({ something: 'newer' }), null, 'a newer app may say more');
assert.deepEqual(readDeclaredFormat({ time: null }), { time: null }, 'no time column is something said');
for (const wrong of ['csv', [], 3, { delimiter: 'x' }, { decimal: 'comma' }, { dates: 'dmy' }, { time: 1 }, { time: ' ' }, { types: [] }, { types: { a: 'string' } }]) {
    assert.throws(() => readDeclaredFormat(wrong), CsvFormatError, JSON.stringify(wrong));
}

// ── The order of the dates ──────────────────────────────────────────────────
const DATES = 'date,x\n01/02/2026,1\n02/02/2026,2\n03/02/2026,3\n';
assert.equal((await read(DATES, { dates: 'DMY' })).time[0], '2026-02-01T00:00:00');
assert.equal((await read(DATES, { dates: 'MDY' })).time[0], '2026-01-02T00:00:00');
assert.equal((await read('d;x\n03/04/2026 10:30;1\n03/04/2026 10:40;2\n', { dates: 'DMY', time: 'd' })).time[0], '2026-04-03T10:30:00', 'with a time of day');
assert.equal((await read(DATES, { dates: 'MDY', time: 'date' })).time[2], '2026-03-02T00:00:00');
assert.equal((await read('Date,Time,x\n01/02/2026,10:00:00,1\n02/02/2026,11:00:00,2\n', { dates: 'MDY' })).time[0], '2026-01-02T10:00:00', 'a date and an hour in two columns');
assert.equal((await read('date,x\n2026-02-01,1\n2026-02-02,2\n', { dates: 'DMY' })).time[0], '2026-02-01T00:00:00', 'an ISO date has one reading');
await misfit('date,x\n21/02/2026,1\n22/02/2026,2\n', { dates: 'MDY' }, /2 of the first 2 times cannot be read in the order MDY/);

// ── The time column ─────────────────────────────────────────────────────────
const years = await read('year,x\n2020,1\n2021,2\n', { time: 'year' });
assert.equal(years.kind, 'numeric');
assert.deepEqual(years.time, [2020, 2021]);
for (const time of ['t [s]', 't']) {
    const last = await read('a [m],t [s]\n5,0\n6,1\n', { time });
    assert.equal(last.timeName, 't', `${time}: with its unit or without`);
    assert.equal(last.variables.t.description, '[s]');
    assert.deepEqual(last.values.a, [5, 6]);
}
const none = await read('t [s],x\n0,1\n1,2\n', { time: null });
assert.equal(none.kind, 'index');
assert.deepEqual(none.values.t, [0, 1], 'the column is a signal like the others');
await misfit('t,x\n0,1\n', { time: 'z' }, /there is no column "z"; the columns are "t", "x"/);
await misfit('t,x,x\n0,1,2\n1,1,2\n', { time: 'x' }, /several columns are called "x"/);
await misfit('t,x\n0,on\n1,off\n', { time: 'x' }, /the time column cannot be read/);

// ── Separators ──────────────────────────────────────────────────────────────
assert.deepEqual((await read('t;x\n0,5;1.234,5\n1;2.500\n', { delimiter: ';', decimal: ',' })).values, { t: [0.5, 1], x: [1234.5, 2500] });
assert.deepEqual((await read('t;x\n0;1,234\n1;2,500\n', { decimal: '.' })).values.x, [1234, 2500]);
assert.deepEqual((await read('t|x\n0|1\n1|2\n', { delimiter: '|' })).values.x, [1, 2]);
await misfit('t,x\n0,1\n1,2\n', { delimiter: ';' }, /not separated by ";"/);
await misfit('t;x\n0;1.5\n1;2.5\n', { decimal: ',' }, /the decimal mark is not "," in "1\.5"/);
await misfit('t;x\n0;1,5\n1;2,5\n', { decimal: '.' }, /the decimal mark is not "\." in "1,5"/);

// ── Number or text, column by column ────────────────────────────────────────
const CODES = 't [s],Code,Power [kW]\n0,007,1\n1,008,2\n';
assert.deepEqual((await read(CODES, { dates: 'DMY' })).values.Code, [7, 8], 'not said: found in the file');
const typed = await read(CODES, { types: { Code: 'text', 'Power [kW]': 'number' } });
assert.deepEqual(typed.values.Code, ['007', '008']);
assert.deepEqual(typed.values.Power, [1, 2]);
assert.deepEqual(typed.profile.columnOverrides, { 1: { type: 'text' }, 2: { type: 'number' } }, 'the parsing options show it');
assert.deepEqual((await read('t,v\n0,1.2.3\n1,1.5\n', { decimal: ',', types: { v: 'text' } })).values.v, ['1.2.3', '1.5'], 'the decimal mark is not looked for in text');
const empty = await read('t,a\n0,\n1,\n', { types: { a: 'number' } });
assert.ok(empty.values.a.every(Number.isNaN), 'an empty column said to be numbers is one of gaps');
await misfit('t,a\n0,on\n1,off\n', { types: { a: 'number' } }, /"a" is said to be numbers, and holds "on"/);
await misfit(CODES, { types: { Kode: 'text' } }, /there is no column "Kode"/);
await misfit(CODES, { time: 't', types: { t: 'text' } }, /is the time, and is said to be text/);
assert.equal((await read('t,x\n0,1\n1,2\n', { types: { t: 'text' } })).kind, 'index', 'text is no time');

console.log('declared CSV format: ok');
