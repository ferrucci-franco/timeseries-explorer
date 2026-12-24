// What a command tells the model about a result: bounded summaries of numbers
// the app has already computed, never the curves themselves. Pure functions of
// plain data, so the tests check them in Node.

// Six significant digits for a measured value; a whole number (a count of
// rows or pairs, an index) stays exact: 2 819 882 pairs is not 2 819 880
// (evaluation 1.0.0, E30; issue #631).
const round = (value, digits = 6) => (!Number.isFinite(value) ? null
    : Number.isInteger(value) ? value : Number(value.toPrecision(digits)));

/**
 * The strongest peaks of an amplitude spectrum: local maxima (the zero
 * frequency left out), largest first.
 * @param {ArrayLike<number>} frequencies in Hz
 * @param {ArrayLike<number>} amplitudes on the scale the panel shows
 * @returns {{ frequency: number, period: number|null, amplitude: number, bin: number }[]}
 */
export function spectrumPeaks(frequencies, amplitudes, { count = 10 } = {}) {
    const n = Math.min(frequencies?.length || 0, amplitudes?.length || 0);
    const peaks = [];
    // A bounded list kept sorted: at most `count` entries, smallest last.
    const offer = (bin) => {
        const amplitude = amplitudes[bin];
        if (peaks.length === count && amplitude <= peaks[count - 1].amplitude) return;
        let at = peaks.length;
        while (at > 0 && peaks[at - 1].amplitude < amplitude) at--;
        peaks.splice(at, 0, { bin, amplitude });
        if (peaks.length > count) peaks.pop();
    };
    for (let i = 1; i < n; i++) {
        const a = amplitudes[i];
        if (!Number.isFinite(a) || !(frequencies[i] > 0)) continue;
        const before = i > 0 ? amplitudes[i - 1] : -Infinity;
        const after = i + 1 < n ? amplitudes[i + 1] : -Infinity;
        if (a > (Number.isFinite(before) ? before : -Infinity) && a >= (Number.isFinite(after) ? after : -Infinity)) offer(i);
    }
    return peaks.map(({ bin, amplitude }) => ({
        frequency: round(frequencies[bin]),
        period: frequencies[bin] > 0 ? round(1 / frequencies[bin]) : null,
        amplitude: round(amplitude),
        bin,
    }));
}

/**
 * One spectrum, summarized: its resolution, its bins and its peaks.
 */
export function fftSpectrumSummary(entry, { count = 10 } = {}) {
    const f = entry?.frequencies;
    const n = f?.length || 0;
    return {
        signal: entry?.fileId ? { file: entry.fileId, name: entry.varName } : { name: entry?.varName ?? entry?.name },
        bins: n,
        resolution_hz: n > 2 ? round(f[2] - f[1]) : null,
        max_frequency_hz: n ? round(f[n - 1]) : null,
        peaks: spectrumPeaks(f || [], entry?.amplitudes || [], { count }),
    };
}

/**
 * A histogram, summarized: the shared bins and, per signal, the counts outside
 * the bins and the fullest bins.
 * @param {{ edges: ArrayLike<number>, k: number, width: number, lo: number, hi: number, method: string }} spec
 * @param {{ fileId?: string, varName?: string, name: string, nFinite: number, nInvalid: number,
 *   nBinned: number, underflow: number, overflow: number, counts?: ArrayLike<number> }[]} perSignal
 */
export function histogramSummary(spec, perSignal, { top = 5 } = {}) {
    const edges = spec?.edges || [];
    return {
        bins: {
            count: spec?.k ?? 0,
            width: round(spec?.width),
            from: round(spec?.lo),
            to: round(spec?.hi),
            method: spec?.method || null,
        },
        signals: (perSignal || []).map((entry) => {
            const counts = entry.counts || [];
            const order = Array.from({ length: counts.length }, (_, i) => i)
                .filter(i => counts[i] > 0)
                .sort((a, b) => counts[b] - counts[a] || a - b)
                .slice(0, top);
            return {
                signal: entry.fileId ? { file: entry.fileId, name: entry.varName } : { name: entry.name },
                finite: entry.nFinite,
                not_finite: entry.nInvalid,
                binned: entry.nBinned,
                below_range: entry.underflow,
                above_range: entry.overflow,
                fullest_bins: order.map(i => ({ from: round(edges[i]), to: round(edges[i + 1]), count: counts[i] })),
            };
        }),
    };
}

const signalRef = (entry) => (entry?.fileId ? { file: entry.fileId, name: entry.varName } : { name: entry?.varName ?? entry?.name });
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const clockOf = (minutes) => {
    const m = Math.round(minutes);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** Each row's mean over its columns (a time of day, or a weekday): the highest and the lowest. */
function rowMeans(z, label) {
    const means = [];
    z.forEach((row, r) => {
        const values = (row || []).filter(Number.isFinite);
        if (values.length) means.push({ r, mean: values.reduce((a, b) => a + b, 0) / values.length, n: values.length });
    });
    if (means.length < 2) return {};
    const high = means.reduce((a, b) => (b.mean > a.mean ? b : a));
    const low = means.reduce((a, b) => (b.mean < a.mean ? b : a));
    const out = ({ r, mean, n }) => ({ row: label(r), mean: round(mean), columns: n });
    return {
        row_mean_max: out(high),
        row_mean_min: out(low),
        row_mean_note: 'The mean of each row over its columns: the typical time of day (or weekday) with the highest and the lowest value. "When is it highest?" is answered with this, max and min being one cell each.',
    };
}

/**
 * A calendar heatmap, summarized: per signal, the grid's shape, the range of
 * its colors and the cells at both ends — where (the column's first day, the
 * row's weekday or clock time) and what.
 * @param {{ calendarMode: string, aggregation: string, rowStepMs?: number }} settings
 * @param {{ fileId?: string, varName?: string, name?: string, x: number[], z: (number|null)[][] }[]} grids
 *   `x` the columns' start (ms since 1970, UTC), `z` the drawn values by row.
 */
export function heatmapSummary(settings, grids) {
    const weekDay = settings?.calendarMode === 'week-day';
    const rowStepMinutes = (Number(settings?.rowStepMs) || 3600000) / 60000;
    const where = (x, row, column) => ({
        column: isoOf(x[column])?.slice(0, 10) ?? null,
        row: weekDay ? WEEKDAYS[row] ?? String(row + 1) : clockOf(row * rowStepMinutes),
    });
    return {
        geometry: weekDay ? 'week-day (rows: ISO weekdays; columns: weeks, by their Monday)' : 'day-hour (rows: time of day, UTC; columns: days)',
        aggregation: settings?.aggregation ?? null,
        signals: (grids || []).map((grid) => {
            const z = grid.z || [];
            const x = grid.x || [];
            let min = null;
            let max = null;
            let cells = 0;
            z.forEach((row, r) => (row || []).forEach((value, c) => {
                if (!Number.isFinite(value)) return;
                cells++;
                if (!min || value < min.value) min = { value, r, c };
                if (!max || value > max.value) max = { value, r, c };
            }));
            return {
                signal: signalRef(grid),
                rows: z.length,
                columns: x.length,
                cells_with_data: cells,
                first_column: isoOf(x[0])?.slice(0, 10) ?? null,
                last_column: isoOf(x[x.length - 1])?.slice(0, 10) ?? null,
                max: max ? { value: round(max.value), ...where(x, max.r, max.c) } : null,
                min: min ? { value: round(min.value), ...where(x, min.r, min.c) } : null,
                // "At what hour is it highest?" asks for a typical row, not one cell:
                // the model answered with the single highest cell (01:00 of one day)
                // where the hour that is highest on average was 02:00.
                ...rowMeans(z, (r) => where(x, r, 0).row),
            };
        }),
    };
}

/**
 * A temporal profile, summarized: per signal and category (all days, or
 * workdays and weekends), the periods it averages and the profile itself —
 * each bin's mean and spread when there are at most `maxBins`, else the
 * highest and lowest bins.
 * @param {{ fileId?: string, varName?: string, name?: string, unit?: string, result: object }[]} models
 * @param {(id: string) => boolean} [enabled] the categories the panel shows
 */
export function temporalProfileSummary(models, { enabled = () => true, maxBins = 48 } = {}) {
    const first = models?.[0]?.result;
    const binLabel = (result, bin, index) => {
        if (result.absoluteBins) return String(result.binYears?.[index] ?? isoOf(bin.startHours * 3600000)?.slice(0, 4));
        const hours = bin.startHours;
        if (result.period === 'day') return clockOf(hours * 60);
        if (result.period === 'week') return `${WEEKDAYS[Math.floor(hours / 24)] ?? ''} ${clockOf((hours % 24) * 60)}`.trim();
        if (result.period === 'month') return `day ${Math.floor(hours / 24) + 1}${hours % 24 ? ` ${clockOf((hours % 24) * 60)}` : ''}`;
        // A year's template is a leap year (Feb 29 kept), so 2000 names its days.
        if (result.resolutionUnit === 'month') return MONTHS[index] ?? String(index + 1);
        return isoOf(Date.UTC(2000, 0, 1) + hours * 3600000)?.slice(5, 10) ?? null;
    };
    const binOut = (result, bin, index) => ({ bin: binLabel(result, bin, index), mean: round(bin.mean), std: round(bin.std), periods: bin.nPeriods });
    return {
        period: first?.period ?? null,
        resolution_minutes: first ? round(first.resolutionMinutes) : null,
        time_zone: first?.timeZone ?? 'UTC',
        signals: (models || []).flatMap(model => (model.result?.categories || [])
            .filter(category => enabled(category.id))
            .map((category) => {
                const bins = category.bins || [];
                const filled = bins.map((bin, index) => ({ bin, index })).filter(({ bin }) => Number.isFinite(bin.mean));
                const out = {
                    signal: signalRef(model),
                    ...(category.id && category.id !== 'all' ? { category: category.id } : {}),
                    unit: model.unit || null,
                    periods: { included: category.included, total: category.total, discarded: category.discarded, partial: category.partial },
                    bins: bins.length,
                };
                if (bins.length <= maxBins) {
                    out.profile = bins.map((bin, index) => binOut(model.result, bin, index));
                } else if (filled.length) {
                    const sorted = [...filled].sort((a, b) => b.bin.mean - a.bin.mean);
                    out.highest = sorted.slice(0, 5).map(({ bin, index }) => binOut(model.result, bin, index));
                    out.lowest = sorted.slice(-5).reverse().map(({ bin, index }) => binOut(model.result, bin, index));
                    out.note = `${bins.length} bins: only the highest and lowest are listed (a coarser resolution lists them all).`;
                }
                return out;
            })),
    };
}

/**
 * An integral, summarized from the rows its CSV export writes: per signal (and
 * calendar period, grouped), the total with its unit, per day and the mean, at
 * most `limit` rows.
 * @param {{ headers: string[], rows: any[][] }} table buildIntegralExportTable's
 */
export function integralSummary(table, { limit = 60 } = {}) {
    const headers = table?.headers || [];
    const rows = table?.rows || [];
    const pick = ['signal', 'group', 'period', 'period_start', 'period_end', 'integral', 'integral_unit',
        'per_day', 'per_day_unit', 'mean', 'mean_unit', 'value_unit_source', 'method', 'missing_policy',
        'sample_reading', 'covered', 'uncovered', 'samples'];
    const out = rows.slice(0, limit).map((row) => {
        const item = {};
        for (const key of pick) {
            const at = headers.indexOf(key);
            if (at < 0) continue;
            const value = row[at];
            if (value === '' || value === null || value === undefined) continue;
            item[key] = typeof value === 'number' ? round(value) : String(value).slice(0, 80);
        }
        return item;
    });
    const perHour = out.some(item => /·h$/.test(String(item.integral_unit || '')));
    return {
        rows: out,
        ...(rows.length > limit ? { rows_left_out: rows.length - limit } : {}),
        // "[?]·h" was read as joules: an integral over hours of watts is W·h, and
        // over seconds (× 3600) it is W·s, joules.
        ...(perHour ? { note: 'integral_unit ·h: the integral over hours (value × hours, as kW·h). Over seconds it is × 3600 (W·h × 3600 = J); integralUnit "second" shows it so.' } : {}),
    };
}

const NO_OFFSET_MODELS = { 'first-order': 'first-order-offset', exponential: 'exponential-offset' };
const WITH_OFFSET_MODELS = new Set(Object.values(NO_OFFSET_MODELS));
export function curveFitSummary(table) {
    const summary = tableSummary(table, 'fits');
    for (const fit of summary.fits) {
        const r2 = Number(fit.r_squared);
        if (!Number.isFinite(r2) || r2 >= 0.98) continue;
        const withOffset = NO_OFFSET_MODELS[fit.model];
        // Said to the user, not only read: the model reported τ = 51.9 s (true
        // 85 s) with this note in its result and said nothing of it.
        if (withOffset) {
            fit.note = `r_squared ${r2}: a poor fit, so its time constant is not to be trusted. ${fit.model} starts at 0 at the start of its range (t′ = 0); a signal that starts at another value there fits ${withOffset}, the same kind of model with an offset: fit that one and report its result, saying why.`;
        } else if (WITH_OFFSET_MODELS.has(fit.model)) {
            fit.note = `r_squared ${r2}: a poor fit, so its time constant is not to be trusted: tell the user so. A step response fits from the step on: its range starts at the step, not before it.`;
        }
    }
    return summary;
}

/**
 * A summary CSV the app exports ({ headers, columns }, one column per field),
 * as rows of named values: empty cells left out, numbers as numbers.
 * @param {{ headers: string[], columns: any[][] } | null} table
 * @param {string} key the name of the list in the answer
 */
export function tableSummary(table, key = 'rows', { limit = 60 } = {}) {
    const headers = table?.headers || [];
    const columns = table?.columns || [];
    const count = Math.max(0, ...columns.map(column => column?.length || 0));
    const rows = [];
    for (let i = 0; i < Math.min(count, limit); i++) {
        const row = {};
        headers.forEach((header, h) => {
            let value = columns[h]?.[i];
            if (value === '' || value === null || value === undefined) return;
            if (typeof value === 'string') {
                const text = value.replace(/^"(.*)"$/s, '$1').replace(/""/g, '"');
                const number = Number(text);
                value = text.trim() !== '' && Number.isFinite(number) && /^[-+.\d]/.test(text) ? round(number) : text.slice(0, 120);
            } else if (typeof value === 'number') {
                value = round(value);
            }
            row[header] = value;
        });
        rows.push(row);
    }
    return { [key]: rows, ...(count > limit ? { left_out: count - limit } : {}) };
}

/**
 * Correlation's pairs, one entry each (the stats table and the CSV's row):
 * Pearson's r and r², the rows paired and left out, and the means and
 * standard deviations. A pair with no r says why (status).
 */
export function correlationSummary(results, { limit = 24 } = {}) {
    const pairs = results.slice(0, limit).map((r, index) => {
        const out = { pair: index + 1, file: r?.pair?.fileId ?? null, x: r?.pair?.x ?? null, y: r?.pair?.y ?? null };
        out.status = r?.status || 'error';
        if (out.status === 'ok') {
            out.r = round(r.r);
            out.r_squared = round(r.r2);
        }
        for (const [key, value] of [
            ['n_pair', r?.n ?? r?.nPair], ['n_excluded', r?.nExcluded], ['n_scope', r?.nScope],
            ['mean_x', r?.meanX], ['std_x', r?.stdX], ['mean_y', r?.meanY], ['std_y', r?.stdY],
        ]) {
            if (Number.isFinite(value)) out[key] = round(value);
        }
        return out;
    });
    const summary = { method: 'pearson', pairs };
    if (results.length > limit) summary.left_out = results.length - limit;
    return summary;
}

/**
 * A value on a file's x axis, as the model reads it: an ISO date on a
 * calendar axis (the app keeps milliseconds since 1970, UTC), a number
 * otherwise.
 */
export function axisValueOut(value, kind) {
    if (!Number.isFinite(value)) return null;
    if (kind === 'calendar') {
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
    return round(value, 12);
}

/**
 * And back: what the model sent, in the axis' own units, or an error text.
 * @returns {{ value: number } | { error: string }}
 */
export function axisValueIn(value, kind) {
    if (kind === 'calendar') {
        if (typeof value === 'string') {
            // The axis shows the file's own clock, kept as UTC: a date-time
            // written without a zone is on that clock, not the browser's
            // (Date.parse would read it as local time, hours off).
            const naive = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value.trim());
            const ms = Date.parse(naive ? `${value.trim()}Z` : value);
            return Number.isFinite(ms) ? { value: ms } : { error: `"${value}" is not a date-time` };
        }
        return { error: 'this axis is a calendar: give an ISO 8601 date-time such as "2024-03-01T00:00:00Z"' };
    }
    if (typeof value === 'number' && Number.isFinite(value)) return { value };
    return { error: `this axis is in ${kind === 'index' ? 'rows' : 'seconds'}: give a number` };
}

/**
 * At most `limit` characters of text, and whether some were cut.
 */
export function capText(text, limit) {
    const value = String(text ?? '');
    if (value.length <= limit) return { text: value, cut: false };
    return { text: value.slice(0, limit), cut: true };
}

// A stable short fingerprint of a JSON value (FNV-1a over its text): the
// state's `revision`, so the model can tell that something changed.
export function fingerprint(value) {
    const text = JSON.stringify(value);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}
