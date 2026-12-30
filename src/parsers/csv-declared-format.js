// How a CSV is to be read, as said by the app that sends it ("format" in
// 'unditas:open', docs/open-from-another-app.md). A text alone does not always
// say it: 01/02/2026 is a day of January or of February, a column of codes
// looks like numbers, a column of years does not look like the time.
//
// Every part is optional, and what is not said is found in the file as always:
//
//   { delimiter: ';',              between cells: ',' ';' tab or '|'
//     decimal: ',',                in numbers: '.' or ','
//     time: 't [s]',               the header of the time column; null: there is none
//     dates: 'DMY',                order of a date's parts: 'YMD', 'DMY' or 'MDY'
//     types: { Code: 'text' } }    'number' or 'text', by header
//
// What is said wins over what the file looks like. What does not fit the file
// (a column that is not there, dates that do not read in that order) is an
// error, never a guess: a wrong curve is worse than no curve.
//
// The result is a parsing profile, the same thing the parsing options of the
// user make, so every reader (in memory, worker, memory-saving) follows it.

import { parseCsvNumber, parseCsvTimeValue } from './csv-time-detection.js';
import { applyHeaderNamesToTimeSource, buildManualTimeSource, makeIndexTimeSource } from './csv-manual-time-source.js';

const DELIMITERS = [',', ';', '\t', '|'];
const DECIMALS = ['.', ','];
const DATE_ORDERS = ['YMD', 'DMY', 'MDY'];
const TYPES = ['number', 'text'];
// Of the time cells of the sample, how many must read as said.
const MIN_TIME_READ = 0.9;

/** The format does not fit the file; `detail` says why, in English, to the developer of the app that sent it. */
export class CsvFormatError extends Error {
    constructor(detail) {
        super(`The declared format does not fit the file: ${detail}`);
        this.name = 'CsvFormatError';
        this.reason = 'format';
        this.detail = detail;
    }
}

const quoted = value => JSON.stringify(String(value).slice(0, 80));

/**
 * Check a format as it was sent. Parts this version does not know are left
 * out: a newer app may say more.
 * @returns {object|null} null when nothing is said
 * @throws {CsvFormatError}
 */
export function readDeclaredFormat(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw new CsvFormatError('"format" is not an object');
    const format = {};
    for (const [key, allowed] of [['delimiter', DELIMITERS], ['decimal', DECIMALS], ['dates', DATE_ORDERS]]) {
        if (value[key] === undefined) continue;
        if (!allowed.includes(value[key])) throw new CsvFormatError(`"${key}" is one of ${allowed.map(quoted).join(', ')}`);
        format[key] = value[key];
    }
    if (value.time !== undefined) {
        if (value.time !== null && (typeof value.time !== 'string' || !value.time.trim())) {
            throw new CsvFormatError('"time" is the header of a column, or null');
        }
        format.time = value.time;
    }
    if (value.types !== undefined) {
        if (!value.types || typeof value.types !== 'object' || Array.isArray(value.types)) {
            throw new CsvFormatError('"types" is an object: { "header": "number" or "text" }');
        }
        const types = Object.entries(value.types);
        for (const [header, type] of types) {
            if (!TYPES.includes(type)) throw new CsvFormatError(`the type of ${quoted(header)} is "number" or "text"`);
        }
        if (types.length) format.types = types;
    }
    return Object.keys(format).length ? format : null;
}

// A column by its header as it is in the file, or by its name without the unit.
function columnIndex(name, profile) {
    const wanted = name.trim();
    for (const names of [profile.rawHeaders, profile.headers.map(header => header.name)]) {
        const found = names.flatMap((header, index) => (String(header ?? '').trim() === wanted ? [index] : []));
        if (found.length > 1) throw new CsvFormatError(`several columns are called ${quoted(name)}`);
        if (found.length) return found[0];
    }
    throw new CsvFormatError(`there is no column ${quoted(name)}; the columns are ${profile.rawHeaders.slice(0, 20).map(quoted).join(', ')}`);
}

/**
 * The parsing profile of a file whose sender said its format.
 * @param {import('./csv-parser.js').default} parser
 * @param {ArrayBuffer} sample - the file, or its start
 * @param {object} format - from readDeclaredFormat
 * @throws {CsvFormatError}
 */
export function declaredCsvProfile(parser, sample, format) {
    const profile = parser.inspectSample(sample, { maxRows: 700, ...(format.delimiter ? { delimiter: format.delimiter } : {}) });
    const { delimiter, sampleRows } = profile;
    if (format.delimiter && profile.rawHeaders.length === 1 && parser.inspectSample(sample, { maxRows: 700 }).rawHeaders.length > 1) {
        throw new CsvFormatError(`the cells are not separated by ${quoted(format.delimiter)}`);
    }
    const detected = profile.detectedNumberFormat || {};
    const decimalSeparator = format.decimal || detected.decimalSeparator || 'auto';
    // With one mark for decimals, the other one groups thousands: 1.234 is
    // one thousand and more where the decimal mark is a comma.
    const other = format.decimal === ',' ? '.' : ',';
    const thousandsSeparator = format.decimal && [undefined, 'auto', 'none', '.', ','].includes(detected.thousandsSeparator)
        ? other
        : (detected.thousandsSeparator || 'auto');
    const numbers = { decimalSeparator, thousandsSeparator };

    const types = new Map((format.types || []).map(([header, type]) => [columnIndex(header, profile), type]));

    if (format.decimal) {
        // 1.5 with a decimal comma would be read as 15: the file is not as said.
        const wrong = other === '.' ? /^[+-]?\d*\.\d+$/ : /^[+-]?\d*,\d+$/;
        const grouped = other === '.' ? /^[+-]?[1-9]\d{0,2}\.\d{3}$/ : /^[+-]?[1-9]\d{0,2},\d{3}$/;
        for (const row of sampleRows) {
            const cell = row.find((text, index) => types.get(index) !== 'text' && wrong.test(text) && !grouped.test(text));
            if (cell) throw new CsvFormatError(`the decimal mark is not ${quoted(format.decimal)} in ${quoted(cell)}`);
        }
    }

    let timeSource = profile.timeSource;
    const order = format.dates || timeSource.format?.dateOrder;
    if (format.time === null) {
        timeSource = makeIndexTimeSource();
    } else {
        const said = typeof format.time === 'string';
        const index = said ? columnIndex(format.time, profile) : timeSource.sourceIndexes?.[0];
        if (types.get(index) === 'text') {
            if (said) throw new CsvFormatError(`${quoted(format.time)} is the time, and is said to be text`);
            timeSource = makeIndexTimeSource();
        } else if (timeSource.mode === 'split' && timeSource.sourceIndexes.includes(index)) {
            // A date and an hour in two columns: naming either is naming the pair.
            if (format.dates) timeSource = { ...timeSource, format: { ...timeSource.format, dateOrder: format.dates } };
        } else if (said || (format.dates && timeSource.kind === 'datetime')) {
            timeSource = buildManualTimeSource(parser, profile.rawHeaders, sampleRows, delimiter, index, order, {
                decimalSeparator,
                timeFormat: types.get(index) === 'number' ? 'elapsed' : 'auto',
            });
            if (!timeSource.ok) throw new CsvFormatError(`the time column cannot be read as numbers or dates: ${timeSource.reason}`);
        }
        if (timeSource.sourceIndexes?.length) {
            const rows = sampleRows.filter(row => timeSource.sourceIndexes.some(i => String(row[i] ?? '').trim()));
            const read = rows.filter((row, i) => Number.isFinite(parseCsvTimeValue(timeSource, row, i, delimiter, numbers)));
            if (read.length < rows.length * MIN_TIME_READ) {
                throw new CsvFormatError(`${rows.length - read.length} of the first ${rows.length} times cannot be read${format.dates ? ` in the order ${format.dates}` : ''}`);
            }
        }
        timeSource = applyHeaderNamesToTimeSource(timeSource, profile.headers);
    }

    const forced = type => [...types].filter(([index, said]) => said === type && !timeSource.sourceIndexes.includes(index)).map(([index]) => index);
    const forcedNumericColumns = forced('number');
    for (const index of forcedNumericColumns) {
        // Text where numbers were promised would be a column of gaps.
        const cells = sampleRows.map(row => String(row[index] ?? '').trim()).filter(cell => cell && !/^(nan|na|n\/a|null|none|-|[+-]?inf(inity)?)$/i.test(cell));
        if (cells.length && !cells.some(cell => Number.isFinite(parseCsvNumber(cell, delimiter, decimalSeparator, thousandsSeparator)))) {
            throw new CsvFormatError(`${quoted(profile.rawHeaders[index])} is said to be numbers, and holds ${quoted(cells[0])}`);
        }
    }
    return {
        ...profile,
        timeSource,
        decimalSeparator,
        thousandsSeparator,
        forcedNumericColumns,
        forcedTextColumns: forced('text'),
        // The parsing options show the same choices, and can change them.
        columnOverrides: Object.fromEntries([...types].map(([index, type]) => [index, { type }])),
        profileSource: 'user',
    };
}
