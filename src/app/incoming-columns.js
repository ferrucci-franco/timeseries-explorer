// The numbers of a CSV another app sends, already read.
//
// Bloquitos holds the curves of a simulation as numbers. A sweep of 8 runs of
// 40 000 instants is 85 MB of CSV, and reading that text back into the same
// numbers took more than 2 GB for a moment: a phone closes the page. So the
// app sends, with the file, its columns (`columns`, one Float64Array for each
// column of the file, in its order), and the text is not read whole.
//
// What opens has to be what the file holds, whoever made the columns. The
// names, units, objects and types come from the file itself (the sample every
// CSV is inspected with), through the same code as a file read whole
// (CsvParser.fromColumns); and the first and the last rows of the file are
// read and compared with the columns, number by number. At the first doubt
// this answers null, and the file is read as any other: slower, never wrong.

/** How much of the end of the file is read for the comparison. */
const TAIL_BYTES = 256 * 1024;
/** Rows compared at each end, at most. */
const MAX_ROWS = 200;

/** Are these columns of a table: as many numbers in each, for a file of `width` columns? */
export function usableColumns(columns, width) {
    if (!Array.isArray(columns) || columns.length !== width || width < 2) return false;
    const rows = columns[0]?.length;
    return rows > 0 && columns.every(column => column instanceof Float64Array && column.length === rows);
}

// The axis of a file that is read whole is sorted, and its rows without a time are left out.
function isSortedAxis(time) {
    for (let i = 0; i < time.length; i++) if (!Number.isFinite(time[i]) || (i && time[i] < time[i - 1])) return false;
    return true;
}

/**
 * @param {import('../parsers/csv-parser.js').default} parser
 * @param {Blob} file - the whole file
 * @param {object} profile - what inspectSample says of its start
 * @param {Float64Array[]} columns
 * @returns {Promise<object|null>} the data, as CsvParser gives them, or null when the file is to be read instead
 */
export async function dataFromColumns(parser, file, profile, columns) {
    if (!profile || !usableColumns(columns, profile.rawHeaders?.length ?? 0)) return null;
    // A plain table only: its first column a number, the time, and its rows from the second line on.
    const { timeSource } = profile;
    if (timeSource?.kind !== 'numeric' || timeSource.sourceIndexes?.length !== 1 || timeSource.sourceIndexes[0] !== 0) return null;
    if (!profile.hasHeader || profile.headerIndex !== 0 || profile.dataStartIndex !== 1) return null;
    if (profile.rowFilter?.enabled) return null;
    if (!isSortedAxis(columns[0])) return null;

    const rows = columns[0].length;
    const same = (cells, row) => cells.length === columns.length
        && cells.every((value, c) => Object.is(value, columns[c][row]) || (Number.isNaN(value) && Number.isNaN(columns[c][row])));
    const head = parser.numericRows(profile.sampleRows, profile).slice(0, MAX_ROWS);
    // The sample stops in the middle of a row: on a very wide file, that one may be among these.
    if (head.length > 1 && head.length < rows) head.pop();
    if (!head.length || head.length > rows || !head.every(same)) return null;
    const start = Math.max(0, file.size - TAIL_BYTES);
    const text = await file.slice(start).text();
    // From the second line on: the first one is the header, or cut by the slice.
    const firstBreak = text.indexOf('\n');
    if (firstBreak < 0) return null;
    const tail = parser.numericRows(parser.rowsOf(text.slice(firstBreak + 1), profile), profile).slice(-MAX_ROWS);
    if (!tail.length || tail.length > rows || !tail.every((cells, i) => same(cells, rows - tail.length + i))) return null;
    return parser.fromColumns(profile, columns);
}
