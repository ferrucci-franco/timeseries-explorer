// OLS fitting kernel for the 2D-mode fitting feature (TODO 10).
//
// Pure and dependency-free (only the shared pairwise-moments kernel from
// correlation.js): callers pass already-transformed numeric arrays (gain/yOffset
// are applied upstream by the data layer, so eager and lazy paths share the same
// inputs). The kernel never interpolates, resamples, sorts, or fills gaps — it
// applies pairwise-finite deletion over aligned rows and solves a numerically
// stable OLS system. It fits Y on X (vertical residuals); swapping X/Y changes
// the model. It never extrapolates: fit curves span only [minX, maxX] of the
// rows actually fitted.
//
// Each fit is also written as the passes it makes over its rows (fitSteps,
// src/utils/fit-passes.js): the in-memory functions below run those passes
// over their arrays, and a lazy file streams its rows through the very same
// passes, so it gets the same numbers whatever its size.

import { createPairwiseMoments, momentsInRange, correlationFromMoments } from './correlation.js';
import { EXP_FAMILY_MODELS, expFamilyFitSteps, predictExpFamily } from './exp-fit.js';
import { DAMPED_SINE_MODEL, dampedSineFitSteps, predictDampedSine, dampedSineCurvePoints } from './damped-sine-fit.js';
import { runPassesOnArrays } from './fit-passes.js';

export { EXP_FAMILY_MODELS, expFamilyFit, expFamilyFitSteps, expFamilyMinN } from './exp-fit.js';
export { DAMPED_SINE_MODEL, dampedSineFit, dampedSineFitSteps } from './damped-sine-fit.js';

// The models no SQL aggregate holds (they are not linear in their
// coefficients): a lazy file streams its rows through their passes instead.
export const ROW_FIT_MODELS = new Set([...EXP_FAMILY_MODELS, DAMPED_SINE_MODEL]);

export const FIT_CURVE_POINTS = 200;

// Rows below these counts cannot define the corresponding model.
export const LINEAR_MIN_N = 2;
export const QUADRATIC_MIN_N = 3;
export const POWER_MIN_N = 2;

// Derived goodness-of-fit metrics from the residual sum of squares (SSE) and the
// total sum of squares (SST = Σ(y − meanY)²). SST = 0 ⇒ Y is constant, so R² is
// undefined (never invented as 1) and RMSE still reports the residual scale.
export function regressionMetrics(sse, sst, n) {
    const cleanSse = sse > 0 ? sse : 0; // absorb tiny negative roundoff
    return {
        sse: cleanSse,
        sst,
        r2: sst > 0 ? 1 - cleanSse / sst : NaN,
        rmse: n > 0 ? Math.sqrt(cleanSse / n) : NaN,
    };
}

// y = b0 + b1·x by ordinary least squares, reusing the stable pairwise moments
// (no naive Σx·Σy formula). Returns coefficients, Pearson r/R², RMSE, the fitted
// row count, the excluded-row count, and the observed X span. status is 'ok'
// when the slope is defined (≥2 rows and X has variance) and 'undefined'
// otherwise; a warning code is attached for the degenerate cases.
export function linearFit(x, y) {
    return runPassesOnArrays(linearFitSteps(), x, y);
}

export function* linearFitSteps() {
    const moments = createPairwiseMoments();
    yield moments;
    return linearFromMoments(moments.result());
}

// Same linear OLS result, built from already-accumulated pairwise moments.
// Shared by the eager kernel and the lazy DuckDB path (which maps DuckDB's
// regr_sxx/regr_syy/regr_sxy/avg to m2x/m2y/cMoment/means), so both produce
// identical coefficients and metrics.
export function linearFromMoments(m) {
    const { n, nExcluded, meanX, meanY, m2x, m2y, cMoment, minX, maxX } = m;

    const base = {
        model: 'linear',
        n,
        nExcluded,
        minX,
        maxX,
        b0: NaN,
        b1: NaN,
        r: NaN,
        r2: NaN,
        rmse: NaN,
        sse: NaN,
        sst: m2y,
    };

    if (n < LINEAR_MIN_N) {
        return { ...base, status: 'undefined', warning: 'insufficient-n' };
    }
    if (!momentsInRange(m2x, m2y, cMoment, m)) {
        // Values beyond about 1e±150: their squares leave the double range,
        // and any r or R² from them would be invented (0, 1 or NaN).
        return { ...base, sst: NaN, status: 'undefined', warning: 'out-of-range' };
    }
    if (!(m2x > 0)) {
        // X constant → slope undefined; a vertical relation is not an OLS Y|X fit.
        return { ...base, status: 'undefined', warning: 'x-constant' };
    }

    const b1 = cMoment / m2x;
    const b0 = meanY - b1 * meanX;
    // b0 + b1·x subtracts two large terms when X sits far from zero (a
    // timestamp in seconds): the line is drawn through its centroid instead,
    // ŷ = ȳ + b1·(x − x̄), where x − x̄ is small and exact (predict).
    // About the moments' origin when they carry it: x̄ itself is the origin
    // plus a mean rounded to the base's spacing, which shifted the line by up
    // to half a step of X times the slope.
    const about = Number.isFinite(m.originX) && Number.isFinite(m.meanXAbout) && Number.isFinite(m.meanYAbout);
    const xAnchor = about ? m.originX : meanX;
    const yAnchor = about ? m.originY + (m.meanYAbout - b1 * m.meanXAbout) : meanY;
    // SSE = SST − explained; algebraically Σ(y−ŷ)² = m2y − cMoment²/m2x,
    // written cMoment·b1 so that no moment is squared: cMoment² overflowed
    // for values past about 1e77 and R² came out 1 (Codex audit M2).
    const sseRaw = m2y - cMoment * b1;
    const { sse, sst, r2, rmse } = regressionMetrics(sseRaw, m2y, n);

    let r = NaN;
    let warning = null;
    if (m2y > 0) {
        r = correlationFromMoments(m2x, m2y, cMoment);
    } else {
        // Y constant: horizontal line is a valid fit but r/R² are N/A.
        warning = 'y-constant';
    }

    return {
        ...base,
        b0,
        b1,
        xAnchor,
        yAnchor,
        r,
        r2: m2y > 0 ? r2 : NaN,
        rmse,
        sse,
        sst,
        status: 'ok',
        warning,
    };
}

// Solve a symmetric 3×3 system A·z = rhs with partial pivoting. Returns
// { solution, singular } where singular is true when a pivot collapses to ~0
// relative to the matrix scale (rank-deficient / ill-conditioned design).
function solve3x3(A, rhs) {
    // Work on an augmented copy so the caller's arrays are untouched.
    const M = [
        [A[0][0], A[0][1], A[0][2], rhs[0]],
        [A[1][0], A[1][1], A[1][2], rhs[1]],
        [A[2][0], A[2][1], A[2][2], rhs[2]],
    ];
    let scale = 0;
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) scale = Math.max(scale, Math.abs(A[i][j]));
    }
    const eps = scale > 0 ? scale * 1e-12 : 1e-12;

    for (let col = 0; col < 3; col++) {
        // Partial pivot: swap in the row with the largest magnitude in this col.
        let piv = col;
        for (let r = col + 1; r < 3; r++) {
            if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
        }
        if (Math.abs(M[piv][col]) <= eps) return { solution: null, singular: true };
        if (piv !== col) { const t = M[piv]; M[piv] = M[col]; M[col] = t; }

        for (let r = 0; r < 3; r++) {
            if (r === col) continue;
            const f = M[r][col] / M[col][col];
            for (let c = col; c < 4; c++) M[r][c] -= f * M[col][c];
        }
    }
    return {
        solution: [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]],
        singular: false,
    };
}

// y = a·x² + b·x + c by OLS, solved in the centered/scaled coordinate
// u = (x − centerX)/scaleX (centerX = meanX, scaleX = sample stddev) so the
// normal equations stay well conditioned even when X is huge or spans a narrow
// range. The 3×3 system in u is solved with partial pivoting; on a singular /
// rank-deficient design the pair is not fitted. Coefficients A/B/C in u are
// converted to display a/b/c only at the end. SSE comes from the sufficient
// statistics, not per-row residuals, so it matches the lazy DuckDB path.
export function quadraticFitCentered(x, y) {
    return runPassesOnArrays(quadraticFitSteps(), x, y);
}

// Two passes: the pairwise moments (centre and scale of X), then the
// sufficient statistics in u.
export function* quadraticFitSteps() {
    const accumulator = createPairwiseMoments();
    yield accumulator;
    const moments = accumulator.result();
    const { n, nExcluded, meanX, m2x, m2y, minX, maxX } = moments;

    const base = {
        model: 'quadratic',
        n,
        nExcluded,
        minX,
        maxX,
        a: NaN,
        b: NaN,
        c: NaN,
        A: NaN,
        B: NaN,
        C: NaN,
        centerX: NaN,
        scaleX: NaN,
        r2: NaN,
        rmse: NaN,
        sse: NaN,
        sst: m2y,
    };

    if (n < QUADRATIC_MIN_N) {
        return { ...base, status: 'undefined', warning: 'insufficient-n' };
    }
    if (!(m2x > 0)) {
        return { ...base, status: 'undefined', warning: 'x-constant' };
    }

    const centerX = meanX;
    // Sample stddev as a finite, positive scale. Guaranteed > 0 here (m2x > 0).
    const scaleX = Math.sqrt(m2x / (n - 1));
    if (!(scaleX > 0) || !Number.isFinite(scaleX)) {
        return { ...base, status: 'undefined', warning: 'x-constant' };
    }

    // Second pass: sufficient statistics in u. S_k = Σ u^k, T_k = Σ u^k·y.
    let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0;
    let T0 = 0, T1 = 0, T2 = 0, YY = 0;
    yield {
        chunk(x, y) {
            const len = Math.min(x?.length || 0, y?.length || 0);
            let s0 = S0, s1 = S1, s2 = S2, s3 = S3, s4 = S4, t0 = T0, t1 = T1, t2 = T2, yy = YY;
            for (let i = 0; i < len; i++) {
                const xi = Number(x[i]);
                const yi = Number(y[i]);
                if (!Number.isFinite(xi) || !Number.isFinite(yi)) continue;
                const u = (xi - centerX) / scaleX;
                const u2 = u * u;
                s0 += 1; s1 += u; s2 += u2; s3 += u2 * u; s4 += u2 * u2;
                t0 += yi; t1 += u * yi; t2 += u2 * yi;
                yy += yi * yi;
            }
            S0 = s0; S1 = s1; S2 = s2; S3 = s3; S4 = s4; T0 = t0; T1 = t1; T2 = t2; YY = yy;
        },
    };

    return quadraticFromMoments({
        n, nExcluded, centerX, scaleX,
        S0, S1, S2, S3, S4, T0, T1, T2, YY, minX, maxX,
    });
}

// Solve the centered quadratic from its sufficient statistics (S_k = Σu^k,
// T_k = Σu^k·y, YY = Σy², u = (x−centerX)/scaleX). Shared by the eager kernel
// and the lazy DuckDB path so both produce identical a/b/c and metrics. Expects
// n ≥ 3 rows already aggregated; returns the same result shape as
// quadraticFitCentered.
export function quadraticFromMoments(stats) {
    const { n, nExcluded, centerX, scaleX, S0, S1, S2, S3, S4, T0, T1, T2, YY, minX, maxX } = stats;
    const sstRaw = S0 > 0 ? YY - (T0 * T0) / S0 : NaN;
    const base = {
        model: 'quadratic', n, nExcluded, minX, maxX,
        a: NaN, b: NaN, c: NaN, A: NaN, B: NaN, C: NaN,
        centerX, scaleX, r2: NaN, rmse: NaN, sse: NaN, sst: sstRaw,
    };
    if (!(n >= QUADRATIC_MIN_N)) return { ...base, status: 'undefined', warning: 'insufficient-n' };
    if (!(scaleX > 0) || !Number.isFinite(scaleX)) return { ...base, status: 'undefined', warning: 'x-constant' };

    // [S0 S1 S2][C]   [T0]
    // [S1 S2 S3][B] = [T1]
    // [S2 S3 S4][A]   [T2]
    const { solution, singular } = solve3x3(
        [[S0, S1, S2], [S1, S2, S3], [S2, S3, S4]],
        [T0, T1, T2],
    );
    if (singular || !solution) return { ...base, status: 'undefined', warning: 'singular' };
    const [C, B, A] = solution;

    // SSE = Σy² − (C·T0 + B·T1 + A·T2) from the sufficient statistics.
    const sseRaw = YY - (C * T0 + B * T1 + A * T2);
    const { sse, sst, r2, rmse } = regressionMetrics(sseRaw, sstRaw, n);

    // Convert centered coefficients back to y = a·x² + b·x + c.
    const s2 = scaleX * scaleX;
    const a = A / s2;
    const b = B / scaleX - (2 * A * centerX) / s2;
    const c = C - (B * centerX) / scaleX + (A * centerX * centerX) / s2;

    return {
        ...base, a, b, c, A, B, C, centerX, scaleX,
        r2, rmse, sse, sst, status: 'ok', warning: sst > 0 ? null : 'y-constant',
    };
}

// y = a·x^b, fitted as a straight line in log-log: log10 y = log10 a + b·log10 x.
// That is the fit a log-log plot shows as a line, and the one read off such a
// plot by hand (b is the slope in decades per decade). Only rows with x > 0 and
// y > 0 have a logarithm; the rest are excluded like non-finite rows and
// counted in nExcluded. R², Pearson r and RMSE are those of the log-log line
// (RMSE in decades), not of y itself — the fit minimises relative, not
// absolute, error.
export function powerFit(x, y) {
    return runPassesOnArrays(powerFitSteps(), x, y);
}

export function* powerFitSteps() {
    const moments = createPairwiseMoments();
    yield {
        chunk(x, y) {
            const len = Math.min(x?.length || 0, y?.length || 0);
            const lx = new Float64Array(len);
            const ly = new Float64Array(len);
            for (let i = 0; i < len; i++) {
                const xi = Number(x[i]);
                const yi = Number(y[i]);
                lx[i] = xi > 0 ? Math.log10(xi) : NaN;
                ly[i] = yi > 0 ? Math.log10(yi) : NaN;
            }
            moments.chunk(lx, ly);
        },
    };
    return powerFromMoments(moments.result());
}

// The power fit from pairwise moments of (log10 x, log10 y). Shared by the eager
// kernel and the lazy DuckDB path, which aggregates the same logarithms in SQL.
export function powerFromMoments(m) {
    const line = linearFromMoments(m);
    const minX = Number.isFinite(m.minX) ? 10 ** m.minX : NaN;
    const maxX = Number.isFinite(m.maxX) ? 10 ** m.maxX : NaN;
    return {
        model: 'power',
        n: line.n,
        nExcluded: line.nExcluded,
        minX,
        maxX,
        a: Number.isFinite(line.b0) ? 10 ** line.b0 : NaN,
        b: line.b1,
        logA: line.b0,
        r: line.r,
        r2: line.r2,
        rmse: line.rmse,
        sse: line.sse,
        sst: line.sst,
        status: line.n < POWER_MIN_N ? 'undefined' : line.status,
        warning: line.warning,
    };
}

// Predict ŷ at a single x for a fit result. Quadratic is evaluated in the
// centered coordinate (matching how it was solved) for numerical stability.
export function predict(fit, x) {
    if (!fit) return NaN;
    if (fit.model === 'linear') {
        return Number.isFinite(fit.xAnchor) && Number.isFinite(fit.yAnchor)
            ? fit.yAnchor + fit.b1 * (x - fit.xAnchor)
            : fit.b0 + fit.b1 * x;
    }
    if (fit.model === 'quadratic') {
        const u = (x - fit.centerX) / fit.scaleX;
        return fit.A * u * u + fit.B * u + fit.C;
    }
    if (fit.model === 'power') return x > 0 ? fit.a * x ** fit.b : NaN;
    if (EXP_FAMILY_MODELS.has(fit.model)) return predictExpFamily(fit, x);
    if (fit.model === DAMPED_SINE_MODEL) return predictDampedSine(fit, x);
    return NaN;
}

// Sampled fit curve over the observed X range only (no extrapolation). Returns
// { x, y } arrays of `count` points from minX to maxX inclusive. A degenerate
// or unfitted result yields empty arrays.
//
// The samples are evenly spaced in log10 x for a power fit, and for any fit
// drawn on a log X axis (options.logX) when its span is positive: evenly
// spaced in x, the first decade of a log axis would get a couple of points and
// the curve would show as a broken line there.
export function buildFitCurve(fit, count = FIT_CURVE_POINTS, options = {}) {
    if (!fit || fit.status !== 'ok' || !Number.isFinite(fit.minX) || !Number.isFinite(fit.maxX)) {
        return { x: [], y: [] };
    }
    const { minX, maxX } = fit;
    // An oscillation gets some 40 points a period, however many periods.
    const n = Math.max(2, Math.floor(count), fit.model === DAMPED_SINE_MODEL ? dampedSineCurvePoints(fit, minX, maxX) : 0);
    if (minX === maxX) {
        return { x: [minX], y: [predict(fit, minX)] };
    }
    const xs = new Array(n);
    const ys = new Array(n);
    const logSpaced = (fit.model === 'power' || options.logX) && minX > 0 && maxX > 0;
    const lo = logSpaced ? Math.log10(minX) : minX;
    const hi = logSpaced ? Math.log10(maxX) : maxX;
    const step = (hi - lo) / (n - 1);
    for (let i = 0; i < n; i++) {
        const t = lo + step * i;
        const xi = i === 0 ? minX : (i === n - 1 ? maxX : (logSpaced ? 10 ** t : t));
        xs[i] = xi;
        ys[i] = predict(fit, xi);
    }
    return { x: xs, y: ys };
}

// The passes of the requested model (null for an unknown one): run them with
// runPassesOnArrays or runPassesOnChunks (src/utils/fit-passes.js).
//
// `keepRows` tells a kernel the rows are in memory anyway: the exponential
// family then keeps its scaled copy of them after one pass instead of asking
// for them again on every evaluation. Same numbers either way.
export function fitSteps(model, { keepRows = false } = {}) {
    if (model === 'linear') return linearFitSteps();
    if (model === 'quadratic') return quadraticFitSteps();
    if (model === 'power') return powerFitSteps();
    if (EXP_FAMILY_MODELS.has(model)) return expFamilyFitSteps(model, { keepRows });
    if (model === DAMPED_SINE_MODEL) return dampedSineFitSteps({ keepRows });
    return null;
}

// Dispatch helper: run the requested model over aligned arrays.
export function fitPair(model, x, y) {
    const steps = fitSteps(model, { keepRows: true });
    return steps ? runPassesOnArrays(steps, x, y) : null;
}
