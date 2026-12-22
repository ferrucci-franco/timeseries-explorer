// Pure summary statistics for one series: no DOM, no Plotly, no DuckDB.
//
// Panel statistics used to compute these inline and return null whenever a
// variable had no finite sample, which quietly dropped the variable from the
// table. That was exactly backwards for the reader who opened the panel to ask
// why a signal looks empty: the answer — every sample is missing — was the one
// answer the table refused to give. So the count of missing samples travels
// with the statistics, and a series with nothing finite in it still produces a
// row, with the numeric fields left as NaN for the caller to print as a gap.
//
// What counts as missing: anything that is not a finite number and is not an
// infinity. NaN is how every reader in this app marks a hole, an out-of-range
// index reads back as undefined, and both mean "no value here". ±Infinity is a
// value the file really contains, so it is not called missing — it is still
// left out of min/max/mean/RMS, which it would otherwise swallow whole.

/**
 * The same statistics, fed a piece at a time: `add(values)` for each chunk of
 * the series in order, then `result()`. A file in memory-saving mode is read
 * in chunks and never held whole; fed its chunks in order, this runs the very
 * sums seriesStats runs over the whole array, so the two agree bit for bit.
 */
export function createSeriesStatsAccumulator() {
    let total = 0;
    let n = 0;
    let missing = 0;
    let sum = 0;
    let sumSq = 0;
    let min = Infinity;
    let max = -Infinity;
    // The same sums in units of 2^k, k the exponent of the largest |value|
    // seen: what the mean and the RMS come from when the plain sums leave
    // the range of a double although the answer is inside it — squares of
    // 1e160 overflow, squares of 1e-180 underflow, and the RMS read Infinity
    // or 0 (Codex re-audit A3). Powers of two scale without rounding, so the
    // plain sums keep their bits wherever they hold.
    let k = -Infinity;
    let unit = 1;   // 2^-k
    let scaledSum = 0;
    let scaledSq = 0;
    // The standard deviation by Welford's running mean and sum of squared
    // deviations: rms² − mean² cancels to noise when the mean is large
    // beside the spread (a temperature in kelvin, a timestamp).
    let runningMean = 0;
    let deviations = 0;
    // The first and last finite values, in the order the chunks come: the
    // initial and final value of a step response, read without a script.
    let first = NaN;
    let last = NaN;
    // Where the extremes first occur, on the x values given beside the
    // chunk (NaN when none are): a cursor put there shows the peak that the
    // max reports.
    let minAt = NaN;
    let maxAt = NaN;
    return {
        /** `x`, optional: each value's x, the same length as `values`. */
        add(values, x = null) {
            if (!values) return;
            total += values.length;
            for (let i = 0; i < values.length; i++) {
                const value = values[i];
                if (!Number.isFinite(value)) {
                    if (value !== Infinity && value !== -Infinity) missing++;
                    continue;
                }
                n++;
                if (n === 1) first = value;
                last = value;
                const delta = value - runningMean;
                runningMean += delta / n;
                deviations += delta * (value - runningMean);
                sum += value;
                sumSq += value * value;
                if (value < min) {
                    min = value;
                    minAt = x ? Number(x[i]) : NaN;
                }
                if (value > max) {
                    max = value;
                    maxAt = x ? Number(x[i]) : NaN;
                }
                const magnitude = value < 0 ? -value : value;
                if (magnitude !== 0 && (k === -Infinity || magnitude * unit >= 2)) {
                    const next = Math.min(1023, Math.max(-1022, Math.floor(Math.log2(magnitude))));
                    if (next > k) {
                        if (k !== -Infinity) {
                            const shift = k - next;
                            scaledSum *= 2 ** shift;
                            scaledSq *= 2 ** shift * 2 ** shift;
                        }
                        k = next;
                        unit = 2 ** -k;
                    }
                }
                const scaled = value * unit;
                scaledSum += scaled;
                scaledSq += scaled * scaled;
            }
        },
        /** null only when there was nothing at all to describe. */
        result() {
            if (!total) return null;
            if (!n) return { min: NaN, max: NaN, mean: NaN, rms: NaN, std: NaN, first: NaN, last: NaN, minAt: NaN, maxAt: NaN, missing, total };
            const std = Number.isFinite(deviations) ? Math.sqrt(deviations / n) : NaN;
            return { min, max, mean: seriesMean(sum, scaledSum, k, n), rms: seriesRms(sumSq, scaledSq, k, n, min, max), std, first, last, minAt, maxAt, missing, total };
        },
    };
}

// The smallest positive normal double: a sum of squares below it has lost
// its digits (or all of them, at 0 for values that are not all zero).
const MIN_NORMAL_DOUBLE = 2.2250738585072014e-308;
// 2^k without overflowing on the way: k is at most 1023.
const pow2 = (k) => (k > 1000 ? 2 ** (k - 1000) * 2 ** 1000 : 2 ** k);

function seriesMean(sum, scaledSum, k, n) {
    if (Number.isFinite(sum) || k === -Infinity) return sum / n;
    return (scaledSum / n) * pow2(k);
}

function seriesRms(sumSq, scaledSq, k, n, min, max) {
    const allZero = min === 0 && max === 0;
    if (Number.isFinite(sumSq) && (sumSq >= MIN_NORMAL_DOUBLE * n || allZero)) return Math.sqrt(sumSq / n);
    if (k === -Infinity) return Math.sqrt(sumSq / n);
    return Math.sqrt(scaledSq / n) * pow2(k);
}

/**
 * @param {ArrayLike<number>|null|undefined} values
 * @param {ArrayLike<number>|null} [x] each value's x: gives minAt and maxAt
 * @returns {{min:number,max:number,mean:number,rms:number,std:number,first:number,last:number,minAt:number,maxAt:number,missing:number,total:number}|null}
 *          null only when there is nothing at all to describe.
 */
export function seriesStats(values, x = null) {
    if (!values || !values.length) return null;
    const stats = createSeriesStatsAccumulator();
    stats.add(values, x);
    return stats.result();
}

/**
 * The missing count as the statistics table shows it: a bare "0", or a count
 * with the share it represents. The share is what turns a number into a
 * judgement — 12 missing samples mean one thing in a 10-sample record and
 * another in a million-sample one — and it is rounded so that a non-zero count
 * never reads as "0%".
 */
export function formatMissingCount(missing, total) {
    if (!missing) return '0';
    if (!total) return String(missing);
    const percent = (missing / total) * 100;
    const shown = percent >= 10 ? percent.toFixed(0)
        : percent >= 0.1 ? percent.toFixed(1)
        : '<0.1';
    return `${missing} (${shown}%)`;
}
