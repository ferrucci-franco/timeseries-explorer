// Test for the CSV import "Numeric elapsed (seconds)" time format (design S4).
// The point of the elapsed format: a column like `s.SSS` with values > 59 must be
// read as plain elapsed numbers, NOT fed to the datetime clock parser (which
// anchors to year 2001 and rejects seconds > 59).
import assert from 'node:assert/strict';
import { buildManualTimeSource } from '../src/parsers/csv-manual-time-source.js';

const rawHeaders = ['t'];
// Values chosen to include seconds > 59 — fatal for the clock parser, fine here.
const numericRows = [['0'], ['0.1'], ['75.5'], ['120.25'], ['3600.125']];

// Elapsed format: numeric column ⇒ numeric strategy (elapsed seconds), no clock.
const elapsed = buildManualTimeSource(null, rawHeaders, numericRows, ',', 0, 'DMY', { timeFormat: 'elapsed' });
assert.equal(elapsed.ok, true, 'elapsed: numeric column accepted');
assert.equal(elapsed.kind, 'numeric', 'elapsed: kind is numeric');
assert.equal(elapsed.strategy, 'numeric', 'elapsed: strategy is numeric (bypasses the datetime clock parser)');
assert.equal(elapsed.sourceIndexes.length, 1);
assert.equal(elapsed.sourceIndexes[0], 0);
assert.equal(elapsed.format && Object.keys(elapsed.format).length, 0, 'elapsed: no datetime format attached');

// Elapsed format on a non-numeric column ⇒ rejected with a clear reason.
const nonNumericRows = [['apple'], ['banana'], ['cherry'], ['date']];
const rejected = buildManualTimeSource(null, rawHeaders, nonNumericRows, ',', 0, 'DMY', { timeFormat: 'elapsed' });
assert.equal(rejected.ok, false, 'elapsed: non-numeric column rejected');
assert.match(rejected.reason, /numeric/i);

// Empty column ⇒ rejected.
const empty = buildManualTimeSource(null, rawHeaders, [[''], ['']], ',', 0, 'DMY', { timeFormat: 'elapsed' });
assert.equal(empty.ok, false, 'elapsed: empty column rejected');

console.log('CSV elapsed-format (S4) tests passed.');
