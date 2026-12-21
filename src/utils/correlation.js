// Pearson correlation kernel for the Correlation analysis mode (TODO 9).
//
// Pure and dependency-free: callers pass already-transformed numeric arrays
// (gain/yOffset are applied upstream by the data layer, so eager and lazy paths
// share the same inputs and "negative gain flips the sign" falls out for free).
// The kernel never interpolates, resamples, sorts, or fills gaps — it just does
// pairwise-finite deletion over aligned rows and a numerically stable one-pass
// covariance.

// Pair-count guardrails shared with the pair UI/state (Phase 2+).
export const CORRELATION_MANY_PAIRS_WARNING = 12;
export const CORRELATION_MAX_PAIRS = 64;

const toFinite = (v) => {
    // Treat null/undefined/NaN/±Infinity uniformly as "missing". Guard null and
    // undefined explicitly: Number(null) === 0 would otherwise slip through.
    if (v == null) return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
};

// Numerically stable pairwise moments over the aligned rows of x and y.
//
// This is the shared kernel for Pearson correlation (TODO 9) and OLS linear
// fitting (TODO 10): both need the same streaming Welford/Chan means, the
// central second moments m2x/m2y and the co-moment cMoment, and both apply the
// exact same pairwise-finite deletion. Keeping one accumulator avoids the
// catastrophic cancellation of naive Σx·Σy / Σx² sums when values are large
// with a small spread (e.g. ~1e9 ± 1).
//
// Returns { n, nRowsSeen, nExcluded, meanX, meanY, m2x, m2y, cMoment,
// minX, maxX, minY, maxY }. A row participates only when BOTH x[i] and y[i] are finite.
export function pairwiseMoments(x, y) {
    return createPairwiseMoments().chunk(x, y).result();
}

// The same moments, fed a chunk at a time: rows pushed in order, chunk after
// chunk, give exactly the numbers pairwiseMoments gives for the concatenated
// arrays (the running sums simply carry on). This is what lets a fit read a
// lazy file of any size in pieces and still match the in-memory result bit
// for bit (src/utils/fit-passes.js).
//
// The moments are taken about an origin: the first finite pair. Values with a
// small spread on a large base (X = 1.7e9 + Y·2⁻²², steps of one unit in the
// last place) left the running mean behind — each step dx/n was below the
// spacing of doubles near the base and rounded away — and r came out 0.58
// for an exact line (Codex re-audit A2). About the first pair the same
// values are small and exact (x − x₀ has no rounding when x and x₀ are
// close), so the line stays a line. The origin is the first finite pair of
// the whole range, chunk or no chunk, so a lazy read gives the same bits.
export function createPairwiseMoments() {
    let n = 0;
    let originX = 0;
    let originY = 0;
    let len = 0;
    let meanX = 0;
    let meanY = 0;
    let m2x = 0;
    let m2y = 0;
    let cMoment = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const acc = {
        chunk(x, y) {
            const count = Math.min(x?.length || 0, y?.length || 0);
            len += count;
            // The running state in locals for the loop (a closure's variables
            // are slower to reach), written back after: the same operations
            // in the same order.
            let cn = n, cMeanX = meanX, cMeanY = meanY, cM2x = m2x, cM2y = m2y, cC = cMoment, cMin = minX, cMax = maxX;
            let cMinY = minY, cMaxY = maxY;
            let ox = originX, oy = originY;
            for (let i = 0; i < count; i++) {
                const rawX = toFinite(x[i]);
                const rawY = toFinite(y[i]);
                if (rawX === null || rawY === null) continue;
                if (cn === 0) { ox = rawX; oy = rawY; }
                if (rawX < cMin) cMin = rawX;
                if (rawX > cMax) cMax = rawX;
                if (rawY < cMinY) cMinY = rawY;
                if (rawY > cMaxY) cMaxY = rawY;
                const xi = rawX - ox;
                const yi = rawY - oy;

                cn++;
                const dx = xi - cMeanX;
                cMeanX += dx / cn;
                const dy = yi - cMeanY;
                cMeanY += dy / cn;
                // C accumulates dx * (yi - meanY_new); M2 terms use the "new mean" form.
                cC += dx * (yi - cMeanY);
                cM2x += dx * (xi - cMeanX);
                cM2y += dy * (yi - cMeanY);
            }
            originX = ox; originY = oy;
            n = cn; meanX = cMeanX; meanY = cMeanY; m2x = cM2x; m2y = cM2y; cMoment = cC; minX = cMin; maxX = cMax;
            minY = cMinY; maxY = cMaxY;
            return acc;
        },
        result() {
            return {
                n,
                nRowsSeen: len,
                // nExcluded is only meaningful relative to the rows actually seen; rows
                // beyond the shorter array are a length mismatch, not an exclusion.
                nExcluded: len - n,
                meanX: n ? originX + meanX : NaN,
                meanY: n ? originY + meanY : NaN,
                // The origin and the means about it, which keep the digits
                // the sums above round away (the fitted line uses them).
                originX: n ? originX : NaN,
                originY: n ? originY : NaN,
                meanXAbout: n ? meanX : NaN,
                meanYAbout: n ? meanY : NaN,
                m2x,
                m2y,
                cMoment,
                minX: n ? minX : NaN,
                maxX: n ? maxX : NaN,
                minY: n ? minY : NaN,
                maxY: n ? maxY : NaN,
            };
        },
    };
    return acc;
}

// The smallest positive normal double. A second moment below it has lost
// its precision (subnormal), and one above Number.MAX_VALUE is Infinity.
export const MIN_NORMAL_DOUBLE = 2.2250738585072014e-308;

// Whether second moments can still give r and R²: finite, and each variance
// either zero or a normal number. Values beyond about 1e±150 square past the
// range of a double; reading r from such moments gave 0 or 1 in place of 0.8,
// with nothing to say so (Codex audit M1/M2, 2026-12). Such a pair is
// reported 'undefined' with the reason, not given a made-up number.
//
// A variance of exactly zero over values that differ (minX < maxX) has
// underflowed too: values below about 1e-162 square to zero.
export function momentsInRange(m2x, m2y, cMoment, m = null) {
    if (!Number.isFinite(m2x) || !Number.isFinite(m2y) || !Number.isFinite(cMoment)) return false;
    if (m2x === 0 && m && m.minX < m.maxX) return false;
    if (m2y === 0 && m && m.minY < m.maxY) return false;
    if (m2x > 0 && m2x < MIN_NORMAL_DOUBLE) return false;
    if (m2y > 0 && m2y < MIN_NORMAL_DOUBLE) return false;
    return true;
}

// r from the moments, each variance rooted on its own: the product m2x·m2y
// overflows (or underflows) for values beyond about 1e±77 although either
// moment alone is far within range.
export function correlationFromMoments(m2x, m2y, cMoment) {
    let r = cMoment / Math.sqrt(m2x) / Math.sqrt(m2y);
    // Absorb floating-point drift just outside the mathematical range.
    if (r > 1) r = 1;
    else if (r < -1) r = -1;
    return r;
}

// Pearson r over the aligned rows of x and y.
//
// Returns { r, r2, n, nExcluded, meanX, meanY, stdX, stdY, status } where
// status is 'ok' or 'undefined'. A row participates only when BOTH x[i] and
// y[i] are finite; any non-finite value on either side excludes the row
// (pairwise deletion) and is counted in nExcluded. status is 'undefined' when
// fewer than two valid rows remain or when either variable has zero variance;
// undefined is never coerced to 0.
export function pearsonCorrelation(x, y) {
    return correlationFromPairMoments(pairwiseMoments(x, y));
}

// The same result from moments already accumulated: the eager kernel above
// and the lazy DuckDB path (pass 1 of pair-regression-sql.js) both end here,
// so a pair out of the double's range is refused alike on both (Codex
// re-audit M3: SQL's corr() gave 0.8 where the kernel said out of range).
export function correlationFromPairMoments(moments) {
    const { n, nExcluded, meanX, meanY, m2x, m2y, cMoment } = moments;

    const base = {
        n,
        nExcluded,
        meanX,
        meanY,
        // Sample standard deviation for display; needs n >= 2. Irrelevant to r.
        stdX: n >= 2 ? Math.sqrt(m2x / (n - 1)) : NaN,
        stdY: n >= 2 ? Math.sqrt(m2y / (n - 1)) : NaN,
    };

    if (n >= 2 && !momentsInRange(m2x, m2y, cMoment, moments)) {
        return { ...base, r: NaN, r2: NaN, status: 'undefined', reason: 'out-of-range' };
    }
    if (n < 2 || m2x === 0 || m2y === 0) {
        return { ...base, r: NaN, r2: NaN, status: 'undefined' };
    }

    const r = correlationFromMoments(m2x, m2y, cMoment);
    return { ...base, r, r2: r * r, status: 'ok' };
}

// Multi-drop pairing: consume dropped variables two-by-two into (X, Y) pairs.
//
// [a,b,c,d] -> pairs (a,b),(c,d). An odd count leaves the final variable as the
// pending X. A pre-existing pendingX is completed first by the next drop.
// Returns { pairs: [[x, y], ...], pendingX } and never mutates its inputs.
export function groupDropIntoPairs(varNames, pendingX = null) {
    const queue = [];
    if (pendingX != null) queue.push(pendingX);
    for (const name of varNames || []) {
        if (name != null) queue.push(name);
    }

    const pairs = [];
    let i = 0;
    for (; i + 1 < queue.length; i += 2) {
        pairs.push([queue[i], queue[i + 1]]);
    }
    const leftover = i < queue.length ? queue[i] : null;
    return { pairs, pendingX: leftover };
}
