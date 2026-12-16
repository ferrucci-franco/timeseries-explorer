// What a command tells the model about a result: bounded summaries of numbers
// the app has already computed, never the curves themselves. Pure functions of
// plain data, so the tests check them in Node.

const round = (value, digits = 6) => (Number.isFinite(value) ? Number(value.toPrecision(digits)) : null);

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
            const ms = Date.parse(value);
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
