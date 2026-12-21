// Rows of a file whose columns are separated by runs of spaces or tabs.
//
// Some loggers quote every field ("4" "14" "norte"). A field quoted whole is
// one field even when it holds a space: "equipo norte" is one note, not two
// cells. Splitting the line on spaces first and removing the quotes after
// made such a row one cell too wide, and the row was dropped (Codex
// re-audit A1, 2026-12). So the line is read field by field:
//
// - a field that starts with " or ' is quoted when the same quote closes it
//   and the closing quote is followed by a space, a tab or the end of the
//   line; a doubled quote inside ("") is one quote, as in RFC 4180;
// - otherwise the quote is an ordinary character (5" pipe, don't) and the
//   field runs to the next space;
// - a quoted field may run over a line break, within the same bounds the
//   delimited reader keeps, so a stray quote never swallows the file.
//
// The inspection of a sample, the import and the time detection all call
// this one reader, so what the preview shows is what is loaded.

const MAX_QUOTED_FIELD_CHARS = 65536;
const MAX_QUOTED_FIELD_LINES = 100;

const isBlank = (ch) => ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v';
const isBreak = (ch) => ch === '\n' || ch === '\r';

// Where the quoted field opened at `start` closes: the index of its closing
// quote, or -1 when it does not close within reach (then it is not quoted).
function closingQuote(text, start, quote) {
    let lines = 0;
    const limit = Math.min(text.length, start + 1 + MAX_QUOTED_FIELD_CHARS);
    for (let i = start + 1; i < limit; i++) {
        const ch = text[i];
        if (ch === quote) {
            if (text[i + 1] === quote) { i++; continue; }
            const next = text[i + 1];
            if (next === undefined || isBlank(next) || isBreak(next)) return i;
            return -1;
        }
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) {
            if (++lines > MAX_QUOTED_FIELD_LINES) return -1;
        }
    }
    return -1;
}

/**
 * @param {string} text
 * @param {{ maxRows?: number }} [options]
 * @returns {string[][]} the non-empty rows, each a list of fields without
 *   their quotes
 */
export function parseWhitespaceRows(text, options = {}) {
    const source = String(text);
    const maxRows = Math.max(0, Number(options.maxRows) || 0);
    const rows = [];
    let row = [];
    let i = 0;
    const n = source.length;
    const endRow = () => {
        if (row.length) rows.push(row);
        row = [];
    };
    while (i < n) {
        const ch = source[i];
        if (isBlank(ch)) { i++; continue; }
        if (isBreak(ch)) {
            endRow();
            if (maxRows && rows.length >= maxRows) return rows;
            i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const close = closingQuote(source, i, ch);
            if (close > i) {
                row.push(source.slice(i + 1, close).split(ch + ch).join(ch));
                i = close + 1;
                continue;
            }
        }
        let j = i;
        while (j < n && !isBlank(source[j]) && !isBreak(source[j])) j++;
        row.push(source.slice(i, j));
        i = j;
    }
    endRow();
    return maxRows ? rows.slice(0, maxRows) : rows;
}

/** One line, as parseWhitespaceRows reads it (a quoted field may not span lines here). */
export function splitWhitespaceLine(line) {
    return parseWhitespaceRows(String(line).replace(/[\r\n]+/g, ' '))[0] || [];
}
