// Least-squares fit of a damped sine with a bias, for both Curve Fit analyses
// (the 2D pair fit and the time-series fit):
//
//   damped-sine   y = A·e^(−δ·x)·sin(ω·x − φ) + B
//
// a damped oscillator's free response (a pendulum, an RLC circuit, a
// second-order system below critical damping) about its rest value B.
//
// The model is linear in three numbers once the rate δ and the angular
// frequency ω are fixed: with e = e^(−δx), y = c₁·e·sin(ωx) + c₂·e·cos(ωx) + B,
// solved in closed form from a handful of sums. So, as the exponential family
// does (src/utils/exp-fit.js), the search is over (δ, ω) only, and nothing has
// to be guessed by the user:
//
//   1. ω is first estimated from how often the signal crosses its mean (with
//      a hysteresis, so noise near the mean does not count);
//   2. a grid of ω around that estimate and of δ, on an evenly strided subset
//      of the rows (dense enough to follow every period), picks the basin;
//   3. Brent's search on ω and Levenberg–Marquardt on all five numbers settle
//      it on the subset;
//   4. Levenberg–Marquardt again on every row, one pass per step, from the
//      subset's answer. Its last accepted step's pass gives the exact SSE.
//
// All of it is written as passes (dampedSineFitSteps, a generator; see
// src/utils/fit-passes.js): in memory every pass runs over the arrays, over a
// lazy file each streams the rows from DuckDB — the same sums in the same
// order, so the same numbers, bit for bit.
//
// The search is in a scaled coordinate u = (x − x₀)/s, x₀ = min x and s the
// span of x, so the same grids fit an oscillation measured in microseconds or
// in days; the display coefficients are converted back at the end.

import { runPassesOnArrays } from './fit-passes.js';

export const DAMPED_SINE_MODEL = 'damped-sine';

// Five coefficients: at least one row more.
export const DAMPED_SINE_MIN_N = 6;

// Above this many rows (or above 40 per period seen, whichever is more) the
// search runs on an evenly strided subset first.
const SUBSET_ROWS = 20000;
const SUBSET_PER_CYCLE = 40;
// The grid's own, smaller subset: some 16 rows a period are enough to rank.
const GRID_ROWS = 4000;
const GRID_PER_CYCLE = 16;
// Never more rows in memory for the search than this, however many periods.
const MAX_SEARCH_ROWS = 200000;
// Rates per span (δ·s): 0 a steady sine, 4.6 one that decays to 1 % across
// the range, 25 one that is gone within its first fifth. A little growth too.
const RATE_GRID = [-2, -0.5, 0, 0.5, 1, 2, 3.5, 6, 10, 16, 25];
const RATE_PROBE = [0, 2, 8];
const W_GRID_POINTS = 41;
// A mean crossing counts once the signal goes past the mean on the other side
// by a band: three times its noise, but no less than 0.15 and no more than 0.8
// of its standard deviation. The crossings are counted on the means of blocks
// of 1, 4, 16, … rows at once, so noise that would cross the band sample by
// sample is averaged out at some block size while the oscillation is not.
const BAND_MIN = 0.15;
const BAND_MAX = 0.8;
const BAND_NOISE = 3;
const BLOCKS = [1, 4, 16, 64, 256, 1024, 4096];
const LM_MAX_STEPS = 30;
const LM_SUBSET_STEPS = 60;
// A step that reads no rows: the kernel yields it between pieces of its own
// work, every so many row evaluations, so a stream's driver can let the page
// take a click (runPassesOnChunks waits a tick on it; on arrays it is skipped).
const IDLE = Object.freeze({ idle: true, chunk() {} });
const IDLE_WORK = 1500000;

const GOLDEN_C = (3 - Math.sqrt(5)) / 2;

// Block means of the rows as they come, per block size. `onBlock(k, mean, u)`
// gets the k-th size's block mean and the u of its last row.
function createBlocks(onBlock) {
    const sums = new Float64Array(BLOCKS.length);
    const counts = new Int32Array(BLOCKS.length);
    return (value, u) => {
        for (let k = 0; k < BLOCKS.length; k++) {
            sums[k] += value;
            if (++counts[k] === BLOCKS[k]) {
                onBlock(k, sums[k] / BLOCKS[k], u);
                sums[k] = 0;
                counts[k] = 0;
            }
        }
    };
}

const toFinite = (v) => {
    if (v == null) return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
};

function emptyResult(extra = {}) {
    return {
        model: DAMPED_SINE_MODEL,
        n: 0,
        nExcluded: 0,
        minX: NaN,
        maxX: NaN,
        A: NaN, delta: NaN, omega: NaN, phi: NaN, B: NaN,
        frequency: NaN, period: NaN,
        timeConstant: NaN,
        r2: NaN, rmse: NaN, sse: NaN, sst: NaN,
        status: 'undefined',
        warning: null,
        ...extra,
    };
}

// ── The linear part, for one (D, W) ──
// Σ of s = e·sin, c = e·cos, 1 against y (already centred), over (u, y).
function linearSums(D, W, us, ys, count) {
    let Ss = 0, Sc = 0, Sss = 0, Scc = 0, Ssc = 0, Ssy = 0, Scy = 0;
    for (let i = 0; i < count; i++) {
        const u = us[i];
        const e = Math.exp(-D * u);
        const s = e * Math.sin(W * u);
        const c = e * Math.cos(W * u);
        const y = ys[i];
        Ss += s; Sc += c;
        Sss += s * s; Scc += c * c; Ssc += s * c;
        Ssy += s * y; Scy += c * y;
    }
    return { Ss, Sc, Sss, Scc, Ssc, Ssy, Scy };
}

// c₁, c₂, C and the SSE from those sums; null when singular.
function solveLinear(sums, n, Sy, Syy) {
    const { Ss, Sc, Sss, Scc, Ssc, Ssy, Scy } = sums;
    // Eliminate the constant: centred sums.
    const a11 = Sss - Ss * Ss / n;
    const a12 = Ssc - Ss * Sc / n;
    const a22 = Scc - Sc * Sc / n;
    const b1 = Ssy - Ss * Sy / n;
    const b2 = Scy - Sc * Sy / n;
    const det = a11 * a22 - a12 * a12;
    if (!Number.isFinite(det) || !(det > 1e-13 * Math.max(a11 * a22, 1e-300))) return null;
    const c1 = (b1 * a22 - b2 * a12) / det;
    const c2 = (a11 * b2 - a12 * b1) / det;
    const C = (Sy - c1 * Ss - c2 * Sc) / n;
    const sst = Syy - Sy * Sy / n;
    const sse = sst - (c1 * b1 + c2 * b2);
    if (!Number.isFinite(sse)) return null;
    return { c1, c2, C, sse };
}

function sseAt(D, W, us, ys, count, Sy, Syy) {
    const sol = solveLinear(linearSums(D, W, us, ys, count), count, Sy, Syy);
    return sol ? Math.max(0, sol.sse) : Infinity;
}

// Brent's minimiser (golden section with parabolic steps), as a generator
// that yields each point it wants evaluated and is sent back the value.
function* brentSteps(ax, bx, tol = 1e-10, maxIter = 60) {
    let a = Math.min(ax, bx);
    let b = Math.max(ax, bx);
    let x = a + GOLDEN_C * (b - a);
    let w = x, v = x;
    let fx = yield x;
    let fw = fx, fv = fx;
    let d = 0, e = 0;
    for (let iter = 0; iter < maxIter; iter++) {
        const xm = 0.5 * (a + b);
        const tol1 = tol * Math.abs(x) + 1e-14;
        const tol2 = 2 * tol1;
        if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) break;
        let useGolden = true;
        if (Math.abs(e) > tol1) {
            const r = (x - w) * (fx - fv);
            let q = (x - v) * (fx - fw);
            let p = (x - v) * q - (x - w) * r;
            q = 2 * (q - r);
            if (q > 0) p = -p;
            q = Math.abs(q);
            const etemp = e;
            e = d;
            if (Number.isFinite(p) && Number.isFinite(q) && Math.abs(p) < Math.abs(0.5 * q * etemp)
                && p > q * (a - x) && p < q * (b - x)) {
                d = p / q;
                const u = x + d;
                if (u - a < tol2 || b - u < tol2) d = xm >= x ? tol1 : -tol1;
                useGolden = false;
            }
        }
        if (useGolden) {
            e = x >= xm ? a - x : b - x;
            d = GOLDEN_C * e;
        }
        const u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
        const fu = yield u;
        if (fu <= fx) {
            if (u >= x) a = x; else b = x;
            v = w; fv = fw;
            w = x; fw = fx;
            x = u; fx = fu;
        } else {
            if (u < x) a = u; else b = u;
            if (fu <= fw || w === x) {
                v = w; fv = fw;
                w = u; fw = fu;
            } else if (fu <= fv || v === x || v === w) {
                v = u; fv = fu;
            }
        }
    }
    return x;
}

// ── Levenberg–Marquardt on p = [c₁, c₂, C, D, W] ──
// f(u) = e^(−D·u)·(c₁·sin(W·u) + c₂·cos(W·u)) + C, against the centred y.
// One pass gathers, at one p, the SSE, JᵀJ (its 15 distinct entries) and Jᵀr.
// `raw` passes read the rows as they come (x, y), scaling and centring them;
// the others read rows already scaled and centred.
function lmPass(p, raw, x0, scale, shiftY) {
    const [c1, c2, C, D, W] = p;
    const acc = new Float64Array(21); // 0: sse, 1..15: JᵀJ upper, 16..20: Jᵀr
    return {
        acc,
        chunk(x, y) {
            const count = Math.min(x?.length || 0, y?.length || 0);
            let sse = acc[0];
            let j11 = acc[1], j12 = acc[2], j13 = acc[3], j14 = acc[4], j15 = acc[5];
            let j22 = acc[6], j23 = acc[7], j24 = acc[8], j25 = acc[9];
            let j33 = acc[10], j34 = acc[11], j35 = acc[12];
            let j44 = acc[13], j45 = acc[14];
            let j55 = acc[15];
            let r1 = acc[16], r2 = acc[17], r3 = acc[18], r4 = acc[19], r5 = acc[20];
            for (let i = 0; i < count; i++) {
                let u;
                let yc;
                if (raw) {
                    const xi = toFinite(x[i]);
                    const yi = toFinite(y[i]);
                    if (xi === null || yi === null) continue;
                    u = (xi - x0) / scale;
                    yc = yi - shiftY;
                } else {
                    u = x[i];
                    yc = y[i];
                }
                const e = Math.exp(-D * u);
                const sn = Math.sin(W * u);
                const cs = Math.cos(W * u);
                const g1 = e * sn;
                const g2 = e * cs;
                const osc = c1 * g1 + c2 * g2;
                const r = yc - (osc + C);
                const g4 = -u * osc;
                const g5 = u * (c1 * g2 - c2 * g1);
                sse += r * r;
                j11 += g1 * g1; j12 += g1 * g2; j13 += g1; j14 += g1 * g4; j15 += g1 * g5;
                j22 += g2 * g2; j23 += g2; j24 += g2 * g4; j25 += g2 * g5;
                j33 += 1; j34 += g4; j35 += g5;
                j44 += g4 * g4; j45 += g4 * g5;
                j55 += g5 * g5;
                r1 += g1 * r; r2 += g2 * r; r3 += r; r4 += g4 * r; r5 += g5 * r;
            }
            acc[0] = sse;
            acc[1] = j11; acc[2] = j12; acc[3] = j13; acc[4] = j14; acc[5] = j15;
            acc[6] = j22; acc[7] = j23; acc[8] = j24; acc[9] = j25;
            acc[10] = j33; acc[11] = j34; acc[12] = j35;
            acc[13] = j44; acc[14] = j45;
            acc[15] = j55;
            acc[16] = r1; acc[17] = r2; acc[18] = r3; acc[19] = r4; acc[20] = r5;
        },
    };
}

const UPPER = [[1, 2, 3, 4, 5], [2, 6, 7, 8, 9], [3, 7, 10, 11, 12], [4, 8, 11, 13, 14], [5, 9, 12, 14, 15]];

// (JᵀJ + λ·diag(JᵀJ))·Δ = Jᵀr, by Gaussian elimination with partial pivoting.
function lmStep(acc, lambda) {
    const M = UPPER.map(row => row.map(k => acc[k]));
    const b = [acc[16], acc[17], acc[18], acc[19], acc[20]];
    for (let i = 0; i < 5; i++) M[i][i] += lambda * (M[i][i] || 1e-300);
    for (let col = 0; col < 5; col++) {
        let piv = col;
        for (let r = col + 1; r < 5; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
        if (!(Math.abs(M[piv][col]) > 0)) return null;
        if (piv !== col) {
            [M[piv], M[col]] = [M[col], M[piv]];
            [b[piv], b[col]] = [b[col], b[piv]];
        }
        for (let r = col + 1; r < 5; r++) {
            const f = M[r][col] / M[col][col];
            if (!f) continue;
            for (let k = col; k < 5; k++) M[r][k] -= f * M[col][k];
            b[r] -= f * b[col];
        }
    }
    const d = new Array(5);
    for (let i = 4; i >= 0; i--) {
        let s = b[i];
        for (let k = i + 1; k < 5; k++) s -= M[i][k] * d[k];
        d[i] = s / M[i][i];
    }
    return d.every(Number.isFinite) ? d : null;
}

/**
 * Levenberg–Marquardt as passes: yields one lmPass per evaluation and returns
 * { p, sse } at the best point it accepted. `start` is [c₁, c₂, C, D, W].
 */
function* lmSteps(start, maxSteps, raw, x0, scale, shiftY) {
    let p = start.slice();
    let pass = lmPass(p, raw, x0, scale, shiftY);
    yield pass;
    let acc = pass.acc;
    let sse = acc[0];
    if (!Number.isFinite(sse)) return { p, sse: Infinity };
    let lambda = 1e-3;
    for (let step = 0; step < maxSteps; step++) {
        const d = lmStep(acc, lambda);
        if (!d) break;
        const trial = p.map((v, i) => v + d[i]);
        const tryPass = lmPass(trial, raw, x0, scale, shiftY);
        yield tryPass;
        const sseTrial = tryPass.acc[0];
        if (Number.isFinite(sseTrial) && sseTrial < sse) {
            const gain = sse - sseTrial;
            p = trial;
            acc = tryPass.acc;
            sse = sseTrial;
            lambda = Math.max(lambda / 10, 1e-12);
            if (gain <= 1e-13 * sse) break;
        } else {
            lambda *= 10;
            if (lambda > 1e8) break;
        }
    }
    return { p, sse };
}

// The two searches over rows in memory, with an idle step every IDLE_WORK
// row evaluations. `count` rows are read per evaluation.
function* brentLocal(f, a, b, tol, count) {
    const steps = brentSteps(a, b, tol);
    let step = steps.next();
    let work = 0;
    while (!step.done) {
        const value = f(step.value);
        work += count;
        if (work > IDLE_WORK) { work = 0; yield IDLE; }
        step = steps.next(value);
    }
    return step.value;
}

function* lmLocal(start, maxSteps, us, ys, count) {
    const steps = lmSteps(start, maxSteps, false, 0, 1, 0);
    let step = steps.next();
    let work = 0;
    while (!step.done) {
        step.value.chunk(us, ys);
        work += count;
        if (work > IDLE_WORK) { work = 0; yield IDLE; }
        step = steps.next();
    }
    return step.value;
}

// Every stride-th of the first `count` rows of (us, ys).
function strided(us, ys, count, stride) {
    if (stride <= 1) return { su: us, sy: ys, m: count };
    const m = Math.ceil(count / stride);
    const su = new Float64Array(m);
    const sy = new Float64Array(m);
    for (let i = 0, k = 0; i < count; i += stride, k++) { su[k] = us[i]; sy[k] = ys[i]; }
    return { su, sy, m };
}

/**
 * Fit a damped sine with a bias to aligned x/y arrays. Rows where x or y is
 * not finite are skipped and counted in nExcluded.
 */
export function dampedSineFit(x, y) {
    return runPassesOnArrays(dampedSineFitSteps({ keepRows: true }), x, y);
}

/**
 * The same fit, as the passes it makes over the rows (see the header).
 *
 *   1. statistics: count, span of x, mean and spread of y;
 *   2. the mean crossings (the first estimate of ω) — and, where `keepRows`
 *      allows, a scaled copy of every row, which the later passes then run
 *      over instead of asking for the rows again;
 *   3. without that copy, the strided subset the search runs on;
 *   4. Levenberg–Marquardt on every row, one pass per step.
 *
 * `keepRows`: `true` for rows already in memory; a number for a stream, which
 * keeps them when there are no more than that many. Same numbers either way.
 */
export function* dampedSineFitSteps({ keepRows = false } = {}) {
    // ── Pass 1: statistics ──
    let len = 0;
    let n = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let meanY = 0;
    let m2y = 0;
    // The noise of each block size's means, from their successive differences.
    const prevMean = new Float64Array(BLOCKS.length).fill(NaN);
    const diff2 = new Float64Array(BLOCKS.length);
    const diffs = new Float64Array(BLOCKS.length);
    const noiseBlocks = createBlocks((k, mean) => {
        if (!Number.isNaN(prevMean[k])) {
            const d = mean - prevMean[k];
            diff2[k] += d * d;
            diffs[k]++;
        }
        prevMean[k] = mean;
    });
    yield {
        chunk(x, y) {
            const count = Math.min(x?.length || 0, y?.length || 0);
            len += count;
            let cn = n, cMin = minX, cMax = maxX, cMean = meanY, cM2 = m2y;
            for (let i = 0; i < count; i++) {
                const xi = toFinite(x[i]);
                const yi = toFinite(y[i]);
                if (xi === null || yi === null) continue;
                noiseBlocks(yi, 0);
                cn++;
                const dy = yi - cMean;
                cMean += dy / cn;
                cM2 += dy * (yi - cMean);
                if (xi < cMin) cMin = xi;
                if (xi > cMax) cMax = xi;
            }
            n = cn; minX = cMin; maxX = cMax; meanY = cMean; m2y = cM2;
        },
    };
    const nExcluded = len - n;
    const base = { n, nExcluded, minX: n ? minX : NaN, maxX: n ? maxX : NaN, sst: n ? m2y : NaN };
    if (n < DAMPED_SINE_MIN_N) return emptyResult({ ...base, warning: 'insufficient-n' });
    if (!(maxX > minX)) return emptyResult({ ...base, warning: 'x-constant' });
    if (!(m2y > 0)) return emptyResult({ ...base, warning: 'y-constant' });
    const x0 = minX;
    const scale = maxX - minX;
    if (!(scale > 0) || !Number.isFinite(scale)) return emptyResult({ ...base, warning: 'x-constant' });
    const shiftY = meanY;
    const sd = Math.sqrt(m2y / n);
    // Two bands a block size: the noise's (which a signal with few rows a
    // period inflates, being far from flat sample to sample) and the floor.
    const bands = [];
    BLOCKS.forEach((_, k) => {
        const noise = diffs[k] > 0 ? Math.sqrt(diff2[k] / (2 * diffs[k])) : Infinity;
        bands.push(Math.min(BAND_MAX * sd, Math.max(BAND_MIN * sd, BAND_NOISE * noise)), BAND_MIN * sd);
    });

    // ── Pass 2: mean crossings, and the rows kept where allowed ──
    const keep = keepRows === true || (typeof keepRows === 'number' && n <= keepRows) || n <= SUBSET_ROWS;
    const fu = keep ? new Float64Array(n) : null;
    const fy = keep ? new Float64Array(n) : null;
    let f = 0;
    const sides = new Int8Array(bands.length);
    const crossingsOf = new Float64Array(bands.length);
    const firstOf = new Float64Array(bands.length).fill(NaN);
    const lastOf = new Float64Array(bands.length).fill(NaN);
    const crossBlocks = createBlocks((k, mean, u) => {
        for (let j = 2 * k; j < 2 * k + 2; j++) {
            const now = mean > bands[j] ? 1 : (mean < -bands[j] ? -1 : 0);
            if (now && now !== sides[j]) {
                if (sides[j]) {
                    crossingsOf[j]++;
                    if (crossingsOf[j] === 1) firstOf[j] = u;
                    lastOf[j] = u;
                }
                sides[j] = now;
            }
        }
    });
    yield {
        chunk(x, y) {
            const count = Math.min(x?.length || 0, y?.length || 0);
            for (let i = 0; i < count; i++) {
                const xi = toFinite(x[i]);
                const yi = toFinite(y[i]);
                if (xi === null || yi === null) continue;
                const u = (xi - x0) / scale;
                const yc = yi - shiftY;
                if (keep) { fu[f] = u; fy[f] = yc; f++; }
                crossBlocks(yc, u);
            }
        },
    };

    // The first estimates of ω (per unit of u): one per block size and band
    // whose crossings say anything, told apart further on by how well each
    // fits. Noise inflates the counts of the small blocks, blocks of half a
    // period or more lose the oscillation, a wide band misses the late,
    // decayed periods — but one of them is near the truth. None at all (not
    // one period seen): a wide sweep.
    const candidates = [];
    for (let j = 0; j < bands.length; j++) {
        if (!(crossingsOf[j] >= 3 && lastOf[j] > firstOf[j])) continue;
        const W = Math.PI * (crossingsOf[j] - 1) / (lastOf[j] - firstOf[j]);
        const periods = W / (2 * Math.PI);
        // Fewer than five rows a period cannot be told from noise.
        if (!(periods > 0) || periods > n / 5) continue;
        if (candidates.some(c => Math.abs(c - W) <= 0.03 * c)) continue;
        candidates.push(W);
    }
    candidates.sort((a, b) => a - b);
    const cycles = candidates.length ? candidates[candidates.length - 1] / (2 * Math.PI) : 4;

    // ── Pass 3: the subset the search runs on ──
    const mWanted = Math.min(n, MAX_SEARCH_ROWS, Math.max(SUBSET_ROWS, Math.ceil(SUBSET_PER_CYCLE * cycles)));
    const stride = Math.max(1, Math.ceil(n / mWanted));
    let su;
    let sy;
    let m;
    if (keep) {
        ({ su, sy, m } = strided(fu, fy, n, stride));
    } else {
        m = Math.ceil(n / stride);
        su = new Float64Array(m);
        sy = new Float64Array(m);
        let seen = 0;
        let k = 0;
        yield {
            chunk(x, y) {
                const count = Math.min(x?.length || 0, y?.length || 0);
                for (let i = 0; i < count; i++) {
                    const xi = toFinite(x[i]);
                    const yi = toFinite(y[i]);
                    if (xi === null || yi === null) continue;
                    if (seen++ % stride !== 0) continue;
                    su[k] = (xi - x0) / scale;
                    sy[k] = yi - shiftY;
                    k++;
                }
            },
        };
        m = k;
    }
    let sY = 0;
    let sYY = 0;
    for (let i = 0; i < m; i++) { sY += sy[i]; sYY += sy[i] * sy[i]; }

    // ── The grids: around each estimate, on a subset as dense as it needs ──
    // Each is ranked by the share of its subset's variance it leaves, so
    // estimates searched on different subsets compare. Between pieces of
    // work the kernel yields an idle step, so a stream's driver can let the
    // page breathe (src/utils/fit-passes.js).
    let best = null;
    let work = 0;
    const grids = candidates.length ? candidates.map(W0 => ({ W0, periods: W0 / (2 * Math.PI) })) : [{ W0: NaN, periods: 4 }];
    for (const { W0, periods } of grids) {
        const gWanted = Math.min(m, Math.max(GRID_ROWS, Math.ceil(GRID_PER_CYCLE * periods)));
        const g = strided(su, sy, m, Math.max(1, Math.ceil(m / gWanted)));
        let gY = 0;
        let gYY = 0;
        for (let i = 0; i < g.m; i++) { gY += g.sy[i]; gYY += g.sy[i] * g.sy[i]; }
        const gSst = gYY - gY * gY / g.m;
        if (!(gSst > 0)) continue;
        const share = (D, W) => sseAt(D, W, g.su, g.sy, g.m, gY, gYY) / gSst;
        // ω within ±6 periods' worth over the range of the estimate (the
        // crossings are rarely off by more), at most a factor of 2; or, with
        // no estimate, from a quarter period to four periods over the range.
        let wGrid;
        if (Number.isFinite(W0)) {
            const half = Math.min(Math.log(2), 6 / Math.max(periods, 1));
            wGrid = Array.from({ length: W_GRID_POINTS }, (_, i) => W0 * Math.exp(-half + 2 * half * i / (W_GRID_POINTS - 1)));
        } else {
            const lo = Math.log(0.5);
            const hi = Math.log(8 * Math.PI);
            wGrid = Array.from({ length: W_GRID_POINTS }, (_, i) => Math.exp(lo + (hi - lo) * i / (W_GRID_POINTS - 1)));
        }
        for (let wi = 0; wi < wGrid.length; wi++) {
            for (const D of RATE_PROBE) {
                const sse = share(D, wGrid[wi]);
                if (!best || sse < best.sse) best = { sse, D, W: wGrid[wi], wi, wGrid };
            }
            work += RATE_PROBE.length * g.m;
            if (work > IDLE_WORK) { work = 0; yield IDLE; }
        }
    }
    if (!best || !Number.isFinite(best.sse)) return emptyResult({ ...base, warning: 'singular' });
    const { wGrid } = best;
    const subSse = (D, W) => sseAt(D, W, su, sy, m, sY, sYY);
    let bestSub = subSse(best.D, best.W);
    for (const D of RATE_GRID) {
        const sse = subSse(D, best.W);
        if (sse < bestSub) { bestSub = sse; best = { ...best, D }; }
        work += m;
        if (work > IDLE_WORK) { work = 0; yield IDLE; }
    }

    // ── Refined on the subset: ω by Brent at that δ, then all five by LM ──
    const wLo = wGrid[Math.max(0, best.wi - 1)];
    const wHi = wGrid[Math.min(wGrid.length - 1, best.wi + 1)];
    let W = yield* brentLocal(w => subSse(best.D, w), wLo, wHi, 1e-9, m);
    if (!(subSse(best.D, W) <= subSse(best.D, best.W))) W = best.W;
    let D = best.D;
    const startSol = solveLinear(linearSums(D, W, su, sy, m), m, sY, sYY);
    if (!startSol) return emptyResult({ ...base, warning: 'singular' });
    let p = [startSol.c1, startSol.c2, startSol.C, D, W];
    const onSubset = yield* lmLocal(p, LM_SUBSET_STEPS, su, sy, m);
    if (onSubset.p.every(Number.isFinite)) p = onSubset.p;

    // ── Pass 4: LM on every row ──
    let polished;
    if (keep) {
        polished = yield* lmLocal(p, LM_MAX_STEPS, fu, fy, n);
    } else {
        polished = yield* lmSteps(p, LM_MAX_STEPS, true, x0, scale, shiftY);
    }
    if (!polished || !polished.p.every(Number.isFinite) || !Number.isFinite(polished.sse)) {
        return emptyResult({ ...base, warning: 'singular' });
    }
    let [c1, c2, C] = polished.p;
    D = polished.p[3];
    W = polished.p[4];
    // A negative frequency is the same curve with sin's sign turned.
    if (W < 0) { W = -W; c1 = -c1; }
    if (!(W > 0)) return emptyResult({ ...base, warning: 'singular' });

    const internal = { x0, scale, c1, c2, C: C + meanY, D, W };
    const sse = polished.sse;
    const sst = m2y;
    // c₁·sin(Wu) + c₂·cos(Wu) = R·sin(Wu + ψ); with u = (x − x₀)/s:
    // ω = W/s, δ = D/s, φ = ω·x₀ − ψ, A = R·e^(δ·x₀).
    const R = Math.hypot(c1, c2);
    const psi = Math.atan2(c2, c1);
    const omega = W / scale;
    const delta = D / scale;
    let phi = omega * x0 - psi;
    phi = Math.atan2(Math.sin(phi), Math.cos(phi));
    const A = R * Math.exp(delta * x0);
    const out = {
        model: DAMPED_SINE_MODEL,
        ...base,
        internal,
        A,
        delta,
        omega,
        phi,
        B: C + meanY,
        frequency: omega / (2 * Math.PI),
        period: 2 * Math.PI / omega,
        timeConstant: delta > 0 ? 1 / delta : NaN,
        sse,
        sst,
        r2: sst > 0 ? 1 - sse / sst : NaN,
        rmse: Math.sqrt(sse / n),
        status: 'ok',
        warning: null,
    };
    if (!Number.isFinite(A)) out.warning = 'coefficient-overflow';
    return out;
}

// ŷ at x, from the scaled solution (never from the display coefficients, which
// can over- or underflow far from the data).
export function predictDampedSine(fit, x) {
    const s = fit?.internal;
    if (!s) return NaN;
    const u = (x - s.x0) / s.scale;
    const e = Math.exp(-s.D * u);
    return e * (s.c1 * Math.sin(s.W * u) + s.c2 * Math.cos(s.W * u)) + s.C;
}

// How many points draw the curve over [a, b] without cutting its periods:
// some 40 a period.
export function dampedSineCurvePoints(fit, a = fit?.minX, b = fit?.maxX) {
    const omega = fit?.omega;
    if (!(omega > 0) || !(b > a)) return 0;
    return Math.min(20000, Math.ceil(40 * omega * (b - a) / (2 * Math.PI)) + 1);
}
