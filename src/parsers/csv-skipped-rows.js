// Rows the CSV reader left out of the file: rows with more or fewer cells
// than the header, and rows whose time could not be read. Said after the
// load, once per file: a logger row lost without a word looks like a gap in
// the process, not in the import (Codex re-audit A1). A profile the user
// reviewed in the parsing dialog was chosen with those rows in view.
export function csvSkippedRowCounts(metadata) {
    if (!metadata?.csv) return null;
    const columnCount = Math.max(0, Number(metadata.skippedColumnCountRows) || 0);
    const invalidTime = Math.max(0, Number(metadata.skippedInvalidTimeRows) || 0);
    // Only the DuckDB reader has these: a line it could not read at all.
    const malformed = Math.max(0, Number(metadata.skippedMalformedRows) || 0);
    const total = columnCount + invalidTime + malformed;
    return total ? { columnCount, invalidTime, malformed, total } : null;
}
