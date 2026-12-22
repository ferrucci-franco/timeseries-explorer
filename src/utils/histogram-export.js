// The histogram as a table: pure, no DOM, no Plotly (as fft-export.js).

import { csvTextCell } from './csv-cell.js';

/**
 * Columns for the Histogram panel's CSV, from the bars it has drawn: each
 * bin's limits, then each signal's count, percentage and density in it.
 *
 * The bars, and not a table kept beside them: what the panel shows is what the
 * file says, also while a new result is being computed or after a cancel. The
 * numbers are the ones computed, not rounded, and on a file in memory-saving
 * mode they count every row of it, as the bars do.
 *
 * Every signal shares the bins. A signal hidden in the legend is left out: the
 * bins do not follow it, and in a stack the percentages do not count it.
 *
 * @param {Array<{ customdata?: Array<Array<number>>, visible?: boolean|string }>} bars
 *   the traces of the chart; `customdata` starts [lo, hi, count, percent, density]
 * @param {object} [options]
 * @param {string} [options.unit] the values' unit, unbracketed; '' when none or mixed
 * @param {(bar: object) => string} [options.nameFor]
 * @returns {{ headers: string[], columns: Array<Array<number>> }}
 */
export function buildHistogramExportColumns(bars, { unit = '', nameFor = bar => bar.name || 'signal' } = {}) {
    const drawn = (bars || []).filter(bar => bar?.customdata?.length && bar.visible !== 'legendonly' && bar.visible !== false);
    const headers = [];
    const columns = [];
    if (!drawn.length) return { headers, columns };
    const add = (header, bar, index) => {
        headers.push(csvTextCell(header));
        columns.push(Array.from(bar.customdata, bin => bin[index]));
    };
    const suffix = unit ? ` [${unit}]` : '';
    add(`bin_start${suffix}`, drawn[0], 0);
    add(`bin_end${suffix}`, drawn[0], 1);
    for (const bar of drawn) {
        const name = nameFor(bar);
        add(`${name} count`, bar, 2);
        add(`${name} percent [%]`, bar, 3);
        add(`${name} density${unit ? ` [1/${unit}]` : ''}`, bar, 4);
    }
    return { headers, columns };
}
