// What the Histogram panel writes when you ask it for data.
//
// It wrote nothing: the export dialog offered the CSV, and the writer had no
// branch for this mode, so Download closed the dialog and no file came. The
// table is the bars drawn (src/utils/histogram-export.js); the whole path, in
// memory and in memory-saving mode, is in scripts/e2e-lazy-histogram.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHistogramExportColumns } from '../src/utils/histogram-export.js';

// A bar as histogram-methods.js draws it: [lo, hi, count, percent, density, …].
const bar = (name, counts, extra = {}) => ({
    name,
    customdata: counts.map((count, i) => [i * 0.5, (i + 1) * 0.5, count, count * 10, count / 5, false, '', '', '']),
    ...extra,
});

{
    const { headers, columns } = buildHistogramExportColumns([bar('a', [1, 9]), bar('b', [4, 6])], { unit: 'V' });
    assert.deepEqual(headers, [
        'bin_start [V]', 'bin_end [V]',
        'a count', 'a percent [%]', 'a density [1/V]',
        'b count', 'b percent [%]', 'b density [1/V]',
    ], 'the bins once, then each signal');
    assert.deepEqual(columns, [[0, 0.5], [0.5, 1], [1, 9], [10, 90], [0.2, 1.8], [4, 6], [40, 60], [0.8, 1.2]]);
}
{
    const { headers } = buildHistogramExportColumns([bar('a', [1])]);
    assert.deepEqual(headers, ['bin_start', 'bin_end', 'a count', 'a percent [%]', 'a density'], 'no unit, no bracket');
}
{
    const { headers } = buildHistogramExportColumns([
        bar('hidden', [1], { visible: 'legendonly' }),
        { name: 'no values', customdata: undefined, x: [], y: [] },
        bar('=a', [1], { visible: true, meta: { varName: 'x' } }),
    ], { nameFor: item => `${item.name}!` });
    assert.equal(headers.length, 5, 'a hidden signal and one with nothing to count are left out');
    assert.ok(!headers.some(header => /^=/.test(header)), 'a name from the file never starts a formula');
}
for (const nothing of [undefined, [], [bar('a', [1], { visible: 'legendonly' })]]) {
    assert.deepEqual(buildHistogramExportColumns(nothing), { headers: [], columns: [] });
}

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
assert.match(read('plots/plot-manager.js'), /plot\.mode === 'histogram'\) \{\s*const table = this\._histogramExportTable\(plot\)/, 'the writer has a branch for the histogram');
assert.equal([...read('i18n/translations.js').matchAll(/exportCsvUnavailableHistogram:/g)].length, 5, 'why there is none, in all five languages');

console.log('Histogram CSV export checks passed.');
