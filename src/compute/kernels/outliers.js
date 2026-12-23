import {
    asFloat64,
    copyFloat64,
    DataToolError,
    positiveNumber,
    quantileSorted,
    spikeParamsFromSensitivity,
    zeroMadTolerance,
} from './shared.js';

// ─── Spike detection ──────────────────────────────────────────────────────
//
// The original implementation, for EVERY sample, built a scratch array of the
// 51-wide window, sorted it, mapped it into a second array of absolute
// deviations, and sorted that too. Two heap allocations and ~600 comparator
// calls per sample: at 7.5M rows that is 15M short-lived arrays, which is why
// moving the sensitivity slider froze the tab for seconds.
//
// This version keeps the window itself sorted as it slides (binary-search
// insert / delete into a fixed 51-slot Float64Array) so the median is a rank
// lookup, and obtains the MAD without ever materializing the deviations:
// against a sorted window the deviations split into two already-ascending runs
// (med - s[j] walking left, s[j] - med walking right), so the median deviation
// is the k-th element of a merge of two sorted sequences — a ~27-step
// two-pointer walk with no allocation.
//
// Results are bit-for-bit identical to the sorted-scratch version: same
// multiset, same ranks, and `Math.abs(a - b)` for a <= b is exactly `b - a` in
// IEEE-754, so the deviation values themselves are unchanged.

// Interpolated quantile over a Float64Array prefix.
//
// This duplicates shared.js's quantileSorted on purpose. The run filter below
// calls the shared one with plain Arrays; if the hot detection loop called it
// too, that call site would go polymorphic and V8 would deoptimize it. Measured
// at 7.5M rows: 3.2 s on the first pass (monomorphic, before the run filter has
// ever run) and 11.5 s on every pass after it — a 3.6x cliff from one shared
// helper. Keeping the typed path monomorphic is what removes that cliff.
function quantileTyped(sorted, p, length) {
    if (!length) return NaN;
    const pos = (length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = base + 1 < length ? sorted[base + 1] : undefined;
    return next === undefined ? sorted[base] : sorted[base] + rest * (next - sorted[base]);
}

// Insert `value` into the ascending prefix sorted[0..count-1]. Returns count+1.
function sortedInsert(sorted, count, value) {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < value) lo = mid + 1;
        else hi = mid;
    }
    sorted.copyWithin(lo + 1, lo, count);
    sorted[lo] = value;
    return count + 1;
}

// Remove one occurrence of `value`. Returns count-1 (or count if absent).
function sortedRemove(sorted, count, value) {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < value) lo = mid + 1;
        else hi = mid;
    }
    if (lo >= count || sorted[lo] !== value) return count;
    sorted.copyWithin(lo, lo + 1, count);
    return count - 1;
}

// First index whose value is strictly greater than `pivot`.
function upperBound(sorted, count, pivot) {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] <= pivot) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

// Median absolute deviation of the sorted window around `median`, computed by
// merging the two monotone deviation runs. Equivalent to
// quantileSorted(window.map(v => Math.abs(v - median)).sort(), 0.5).
function medianAbsoluteDeviation(sorted, count, median) {
    if (!count) return NaN;
    const split = upperBound(sorted, count, median);
    const pos = (count - 1) * 0.5;
    const base = Math.floor(pos);
    const rest = pos - base;
    const limit = Math.min(base + 1, count - 1);

    let li = 0;              // walking left run: med - sorted[split-1-li]
    let ri = 0;              // walking right run: sorted[split+ri] - med
    let atBase = NaN;
    let atNext;

    for (let c = 0; c <= limit; c++) {
        const lv = li < split ? median - sorted[split - 1 - li] : Infinity;
        const rv = split + ri < count ? sorted[split + ri] - median : Infinity;
        let value;
        if (lv <= rv) { value = lv; li++; } else { value = rv; ri++; }
        if (c === base) atBase = value;
        else if (c === base + 1) atNext = value;
    }
    return atNext === undefined ? atBase : atBase + rest * (atNext - atBase);
}

// The scan is kept in its own function, taking and returning only typed arrays
// and numbers.
//
// This is not stylistic. When the loop lived inside detectSpikeOutliers — which
// also reads `params.sensitivity`, pushes into a JSArray and calls the
// plain-Array run filter — V8 deoptimized it after the first invocation
// ("Insufficient type feedback for generic keyed access") and never recovered:
// 2.5 s on the first call, 11 s on every call after it, on the same 7.5M-row
// input. Nothing here touches a JSArray or an object property, so there is no
// site that can go generic.
//
// `out` is written up to its capacity; `found` is the true candidate count and
// may exceed it, which tells the caller to re-scan with a bigger buffer. It is
// deliberately NOT grown in place: a grow branch inside the loop is cold, so
// the first time it is taken V8 hits a site with no type feedback and bails out
// of the optimized code — and once that happened, every later call ran ~4x
// slower for the rest of the process. Overflow is rare (candidates are well
// under 1% of samples in practice), so paying for one extra scan when it does
// happen is far cheaper than poisoning the common path.
function scanSpikeCandidates(src, threshold, half, out) {
    const n = src.length;
    const capacity = out.length;
    const sorted = new Float64Array(2 * half + 2);
    const buffer = out;
    let found = 0;
    let count = 0;
    let lo = 0;
    let hi = -1;

    for (let i = 0; i < n; i++) {
        const nextLo = i - half > 0 ? i - half : 0;
        const nextHi = i + half < n - 1 ? i + half : n - 1;
        while (hi < nextHi) {
            const value = src[++hi];
            if (Number.isFinite(value)) count = sortedInsert(sorted, count, value);
        }
        while (lo < nextLo) {
            const value = src[lo++];
            if (Number.isFinite(value)) count = sortedRemove(sorted, count, value);
        }

        const value = src[i];
        if (!Number.isFinite(value)) continue;
        if (count < 3) continue;

        const median = quantileTyped(sorted, 0.5, count);
        const mad = medianAbsoluteDeviation(sorted, count, median);
        // zeroMadTolerance() inlined: it is only reached on a flat window, so as
        // a call it is a cold site inside a hot loop — exactly the shape that
        // costs the whole function its optimized code on first use.
        const scale = mad > 0
            ? 1.4826 * mad
            : Math.max(Number.EPSILON * 32 * Math.max(1, Math.abs(median)), 1e-12);
        if (Math.abs(value - median) > threshold * scale) {
            if (found < capacity) buffer[found] = i;
            found++;
        }
    }
    return found;
}

export function detectSpikeOutliers(values, params = {}) {
    const src = asFloat64(values);
    const n = src.length;
    if (!n) return [];

    const spike = spikeParamsFromSensitivity(params.sensitivity);
    const half = Math.floor(spike.window / 2);

    // ~3% of samples is far above any realistic candidate rate; the re-scan
    // below is the correctness net for the pathological case.
    let buffer = new Int32Array(Math.max(4096, Math.min(n, n >> 5)));
    let found = scanSpikeCandidates(src, spike.threshold, half, buffer);
    if (found > buffer.length) {
        buffer = new Int32Array(found);
        found = scanSpikeCandidates(src, spike.threshold, half, buffer);
    }

    const indexes = new Array(found);
    for (let i = 0; i < found; i++) indexes[i] = buffer[i];
    return keepReturningOutlierRuns(indexes, src, spike.maxRun, half, spike.threshold);
}

// A bound left empty — null, undefined or '' — is open. (Number(null) is 0,
// which would otherwise read "no maximum" as a maximum of zero.)
export function boundValue(value) {
    if (value === null || value === undefined || value === '') return NaN;
    return Number(value);
}

export function detectBoundsOutliers(values, params = {}) {
    const hasLower = Number.isFinite(boundValue(params.lower));
    const hasUpper = Number.isFinite(boundValue(params.upper));
    if (!hasLower && !hasUpper) throw new DataToolError('outlierBoundsMissing');
    const lower = hasLower ? boundValue(params.lower) : -Infinity;
    const upper = hasUpper ? boundValue(params.upper) : Infinity;
    if (lower > upper) throw new DataToolError('outlierBoundsInvalid');

    const src = asFloat64(values);
    const indexes = [];
    for (let i = 0; i < src.length; i++) {
        const value = src[i];
        if (Number.isFinite(value) && (value < lower || value > upper)) indexes.push(i);
    }
    return indexes;
}

// Tukey's fences from the quartiles. Exported so the lazy path, which finds the
// quartiles with SQL (DuckDbSource.exactOrderStatistics), draws the same ones.
export function iqrFences(q1, q3, params = {}) {
    const factor = positiveNumber(params.factor ?? params.iqrFactor, 1.5);
    const iqr = q3 - q1;
    return {
        low: iqr > 0 ? q1 - factor * iqr : q1,
        high: iqr > 0 ? q3 + factor * iqr : q3,
    };
}

// The quantile the IQR detector reads, from the two order statistics around it.
// `lower` is the value of rank floor((n−1)·p), `upper` the next one (undefined
// when there is none) — the arithmetic of quantileTyped, which it must match.
export function interpolatedQuantile(n, p, valueAtRank) {
    const pos = (n - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    const lower = valueAtRank(base);
    const next = base + 1 < n ? valueAtRank(base + 1) : undefined;
    return next === undefined ? lower : lower + rest * (next - lower);
}

export function detectIqrOutliers(values, params = {}) {
    const src = asFloat64(values);
    // Typed sort with no comparator: TypedArray#sort is numeric by definition,
    // so this drops both the boxed intermediate array and the per-comparison
    // callback the original `.filter().sort((a,b) => a-b)` paid for.
    const finite = new Float64Array(src.length);
    let m = 0;
    for (let i = 0; i < src.length; i++) {
        const value = src[i];
        if (Number.isFinite(value)) finite[m++] = value;
    }
    if (m < 4) throw new DataToolError('outlierNotEnoughData');
    const sorted = finite.subarray(0, m);
    sorted.sort();

    const { low, high } = iqrFences(quantileTyped(sorted, 0.25, m), quantileTyped(sorted, 0.75, m), params);

    const indexes = [];
    for (let i = 0; i < src.length; i++) {
        const value = src[i];
        if (Number.isFinite(value) && (value < low || value > high)) indexes.push(i);
    }
    return indexes;
}

// ─── Picked by hand ───────────────────────────────────────────────────────
//
// The manual method keeps what the person did on the plot, in order: a
// rectangle that adds the points inside it to the selection, one that takes
// them out, a click that flips one point. A row is selected when the last of
// those that touches it says so. The coordinates are the DATA's — the time of
// the row as the kernels read it (the time axis, or the row's position when
// the file has none: `manualRowX`) and the value of the source variable — not
// the plot's, so the selection means the same rows whatever the plot does to
// its axes, and a lazy file (read a chunk at a time) flags exactly the rows
// the same file flags in memory: each row is judged alone.
//
//   { op: 'add' | 'remove', t0, t1, v0, v1 }   a rectangle, bounds included
//   { op: 'toggle', t, v }                     one point (a click)

export const MANUAL_OUTLIER_OPS = new Set(['add', 'remove', 'toggle']);
// A click names a point by its two numbers. They come from the same file, but
// a time read back from DuckDB and one parsed in memory may differ in the last
// bit, so a point matches within a few units of the last place.
const MANUAL_POINT_TOLERANCE = 1e-9;

function manualNumber(value) {
    if (value === null || value === undefined || value === '') return NaN;
    return Number(value);
}

/**
 * The operations of a manual selection, cleaned: unknown ones and ones with
 * numbers missing are dropped, the bounds of a rectangle are put in order.
 * An open side (±Infinity) is allowed. Returns a new array of plain objects.
 */
export function normalizeManualOps(ops) {
    if (!Array.isArray(ops)) return [];
    const out = [];
    for (const raw of ops) {
        const op = raw?.op;
        if (!MANUAL_OUTLIER_OPS.has(op)) continue;
        if (op === 'toggle') {
            const t = manualNumber(raw.t);
            const v = manualNumber(raw.v);
            if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
            out.push({ op, t, v });
            continue;
        }
        let t0 = manualNumber(raw.t0);
        let t1 = manualNumber(raw.t1);
        let v0 = manualNumber(raw.v0);
        let v1 = manualNumber(raw.v1);
        if ([t0, t1, v0, v1].some(n => Number.isNaN(n))) continue;
        if (t0 > t1) [t0, t1] = [t1, t0];
        if (v0 > v1) [v0, v1] = [v1, v0];
        out.push({ op, t0, t1, v0, v1 });
    }
    return out;
}

function near(a, b) {
    return Math.abs(a - b) <= MANUAL_POINT_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Whether one operation touches the point (x, value). */
export function manualOpTouches(op, x, value) {
    if (!Number.isFinite(value) || !Number.isFinite(x)) return false;
    if (op.op === 'toggle') return near(op.t, x) && near(op.v, value);
    return x >= op.t0 && x <= op.t1 && value >= op.v0 && value <= op.v1;
}

/** Whether the operations, in order, leave the point (x, value) selected. */
export function manualPointSelected(ops, x, value) {
    let selected = false;
    for (let k = 0; k < ops.length; k++) {
        const op = ops[k];
        if (!manualOpTouches(op, x, value)) continue;
        selected = op.op === 'add' ? true : op.op === 'remove' ? false : !selected;
    }
    return selected;
}

/** The x of row `index` as the manual method reads it: its time, or its position. */
export function manualRowX(timeValues, index) {
    return timeValues ? Number(timeValues[index]) : index;
}

/**
 * A byte per row of a run of rows, 1 where the selection holds it. `xs` is
 * the x of each row (manualRowX) or null, and then the rows are numbered from
 * `firstRow`. Each row is judged alone, so a chunk gives what the whole series
 * gives for its rows.
 */
export function manualOutlierFlags(values, xs, firstRow, ops) {
    const src = asFloat64(values);
    const list = normalizeManualOps(ops);
    const flags = new Uint8Array(src.length);
    if (!list.length) return flags;
    // A row is only worth judging inside the span the operations cover.
    let lo = Infinity;
    let hi = -Infinity;
    for (const op of list) {
        const a = op.op === 'toggle' ? op.t - Math.abs(op.t) * MANUAL_POINT_TOLERANCE - MANUAL_POINT_TOLERANCE : op.t0;
        const b = op.op === 'toggle' ? op.t + Math.abs(op.t) * MANUAL_POINT_TOLERANCE + MANUAL_POINT_TOLERANCE : op.t1;
        if (a < lo) lo = a;
        if (b > hi) hi = b;
    }
    for (let i = 0; i < src.length; i++) {
        const x = xs ? Number(xs[i]) : firstRow + i;
        if (!(x >= lo && x <= hi)) continue;
        if (manualPointSelected(list, x, src[i])) flags[i] = 1;
    }
    return flags;
}

export function detectManualOutliers(values, params = {}, time = null) {
    const timeValues = time?.values && time.values.length === values.length && time.kind !== 'index' ? time.values : null;
    const flags = manualOutlierFlags(values, timeValues, 0, params.ops);
    const indexes = [];
    for (let i = 0; i < flags.length; i++) if (flags[i]) indexes.push(i);
    return indexes;
}

export function detectOutlierIndexes(values, method, params = {}, time = null) {
    if (method === 'bounds') return detectBoundsOutliers(values, params);
    if (method === 'iqr') return detectIqrOutliers(values, params);
    if (method === 'manual') return detectManualOutliers(values, params, time);
    return detectSpikeOutliers(values, params);
}

// ─── Run filtering ────────────────────────────────────────────────────────
// Unchanged logic: these only ever run over the (few) detected candidates, not
// over the whole signal, so they were never the bottleneck.

function finiteValuesInRange(values, start, end) {
    const out = [];
    for (let i = start; i <= end; i++) {
        const value = Number(values?.[i]);
        if (Number.isFinite(value)) out.push(value);
    }
    return out;
}

function median(values) {
    return quantileSorted(values.slice().sort((a, b) => a - b), 0.5);
}

function outlierRunReturns(run, values, halfWindow, threshold, maxRun) {
    const start = run[0];
    const end = run[run.length - 1];
    const left = finiteValuesInRange(values, Math.max(0, start - halfWindow), start - 1);
    const right = finiteValuesInRange(values, end + 1, Math.min((values?.length || 0) - 1, end + halfWindow));
    if (!left.length || !right.length) return false;

    const leftMedian = median(left);
    const rightMedian = median(right);
    const surroundings = left.concat(right).sort((a, b) => a - b);
    const surroundingMedian = quantileSorted(surroundings, 0.5);
    const deviations = surroundings.map(v => Math.abs(v - surroundingMedian)).sort((a, b) => a - b);
    const mad = quantileSorted(deviations, 0.5);
    const scale = mad > 0 ? 1.4826 * mad : zeroMadTolerance(surroundingMedian);
    if (Math.abs(leftMedian - rightMedian) > threshold * scale) return false;

    const runValues = run
        .map(index => Number(values[index]))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
    if (!runValues.length) return false;
    const runMedian = quantileSorted(runValues, 0.5);
    const runTolerance = Math.max(threshold * scale, zeroMadTolerance(runMedian));
    let expandedStart = start;
    while (expandedStart > 0) {
        const value = Number(values[expandedStart - 1]);
        if (!Number.isFinite(value) || Math.abs(value - runMedian) > runTolerance) break;
        expandedStart--;
    }
    let expandedEnd = end;
    while (expandedEnd + 1 < (values?.length || 0)) {
        const value = Number(values[expandedEnd + 1]);
        if (!Number.isFinite(value) || Math.abs(value - runMedian) > runTolerance) break;
        expandedEnd++;
    }
    if (expandedEnd - expandedStart + 1 > maxRun) return false;
    return Math.abs(runMedian - surroundingMedian) > threshold * scale;
}

export function keepReturningOutlierRuns(indexes, values, maxRun, halfWindow, threshold) {
    if (!indexes.length) return indexes;
    const kept = [];
    let run = [indexes[0]];
    const flush = () => {
        if (run.length <= maxRun && outlierRunReturns(run, values, halfWindow, threshold, maxRun)) kept.push(...run);
    };
    for (let i = 1; i < indexes.length; i++) {
        if (indexes[i] === indexes[i - 1] + 1) {
            run.push(indexes[i]);
        } else {
            flush();
            run = [indexes[i]];
        }
    }
    flush();
    return kept;
}

// ─── Replacement ──────────────────────────────────────────────────────────

export function replaceOutliersWithNaN(values, outlierIndexes) {
    const cleaned = copyFloat64(values);
    for (let i = 0; i < outlierIndexes.length; i++) cleaned[outlierIndexes[i]] = NaN;
    return cleaned;
}

export function interpolateOutliers(values, outlierIndexes) {
    const src = asFloat64(values);
    const n = src.length;
    const cleaned = copyFloat64(src);
    if (!n || !outlierIndexes?.length) return cleaned;

    // O(n): two passes precompute the nearest VALID (non-outlier, finite)
    // neighbour on each side. Uint8Array/Int32Array instead of boxed arrays and
    // a flag array instead of a Set — at 7.5M rows the Set alone was hundreds
    // of megabytes.
    const invalid = new Uint8Array(n);
    for (let i = 0; i < outlierIndexes.length; i++) invalid[outlierIndexes[i]] = 1;

    const prevValid = new Int32Array(n);
    let last = -1;
    for (let i = 0; i < n; i++) {
        if (!invalid[i] && Number.isFinite(src[i])) last = i;
        prevValid[i] = last;
    }
    const nextValid = new Int32Array(n);
    let next = -1;
    for (let i = n - 1; i >= 0; i--) {
        if (!invalid[i] && Number.isFinite(src[i])) next = i;
        nextValid[i] = next;
    }

    for (let k = 0; k < outlierIndexes.length; k++) {
        const index = outlierIndexes[k];
        const left = prevValid[index];
        const right = nextValid[index];
        if (left >= 0 && right >= 0) {
            const l = src[left];
            const r = src[right];
            cleaned[index] = l + ((index - left) / (right - left)) * (r - l);
        } else {
            cleaned[index] = NaN;
        }
    }
    return cleaned;
}

// ─── A chunk at a time ────────────────────────────────────────────────────
// What the spike detector reads around a row: the window of the median and
// the MAD (`half` each side), and for a run of candidates the surroundings the
// run filter judges it by — `half` rows past the run, which may be `maxRun`
// long and be expanded by up to `maxRun` more. With this many rows kept before
// and read after a core, detectSpikeOutliers over the core and its surroundings
// gives, for every row of the core, what it gives over the whole series: the
// window of a row is a multiset, and runs longer than maxRun are dropped either
// way (src/compute/kernels/windowed.js, createOverlapKernel).
export function spikeOverlapRows(params = {}) {
    const spike = spikeParamsFromSensitivity(params.sensitivity);
    return Math.floor(spike.window / 2) + 2 * spike.maxRun + 2;
}

/**
 * The spike detector over a view (windowed.js): the core's values with its
 * outliers replaced by NaN, and a byte per row of the core flagging them. Pure,
 * so it runs in the compute worker.
 */
export function detectSpikeWindow({ values, coreStart, coreEnd }, params = {}) {
    const src = asFloat64(values);
    const indexes = detectSpikeOutliers(src, params);
    const rows = coreEnd - coreStart;
    const out = src.slice(coreStart, coreEnd);
    const flags = new Uint8Array(rows);
    for (let k = 0; k < indexes.length; k++) {
        const index = indexes[k];
        if (index < coreStart || index >= coreEnd) continue;
        out[index - coreStart] = NaN;
        flags[index - coreStart] = 1;
    }
    return { values: out, aux: flags };
}

/**
 * interpolateOutliers a chunk at a time: the compute of a lookahead kernel
 * (windowed.js) over values whose outliers are already NaN, with `aux`
 * flagging them. A flagged row takes the line between the nearest finite
 * samples on each side — the same arithmetic as interpolateOutliers, on
 * positions — and waits for the one ahead when it is not in view yet; NaN
 * when there is none (the series ends, or the cap cut the view: a hole longer
 * than the cap is not bridged).
 */
export function interpolateFlaggedWindow(view) {
    const { values, aux, coreStart, coreEnd, eof, truncatedEnd } = view;
    const n = values.length;
    const out = values.slice(coreStart, coreEnd);
    let settledEnd = coreEnd;
    let lastFinite = -1;
    for (let j = coreStart - 1; j >= 0; j--) {
        if (Number.isFinite(values[j])) { lastFinite = j; break; }
    }
    for (let i = coreStart; i < coreEnd; i++) {
        if (Number.isFinite(values[i])) { lastFinite = i; continue; }
        if (!aux?.[i]) continue;
        let right = -1;
        for (let j = i + 1; j < n; j++) {
            if (Number.isFinite(values[j])) { right = j; break; }
        }
        if (right < 0 && !eof && !truncatedEnd) { settledEnd = i; break; }
        if (lastFinite >= 0 && right >= 0) {
            const l = values[lastFinite];
            const r = values[right];
            out[i - coreStart] = l + ((i - lastFinite) / (right - lastFinite)) * (r - l);
        } else {
            out[i - coreStart] = NaN;
        }
    }
    // Keep from the last finite sample before the settled rows: the one the
    // next flagged row is bridged from.
    let keepFrom = settledEnd;
    for (let j = settledEnd - 1; j >= 0; j--) {
        if (Number.isFinite(values[j])) { keepFrom = j; break; }
        if (j === 0) keepFrom = 0;
    }
    return { values: out.subarray(0, settledEnd - coreStart), settled: settledEnd - coreStart, keepFrom };
}
