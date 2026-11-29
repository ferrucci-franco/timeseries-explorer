// Weather with memory, as a function of time.
//
// The clouds of a day and the wind of a week are not white noise: what
// happens now resembles what happened ten minutes ago. The usual way to say
// so is an AR(1) recursion, x[i] = φ·x[i−1] + ε[i] — which walks from sample
// to sample, so its values depend on the sampling step and on where the
// computation started.
//
// Here the same memory comes from a FIELD: independent standard normals at
// knots τ seconds apart (each a function of the seed and the knot's number
// only — src/expr/noise.js), joined between two knots with the weights
// cos(πu/2) and sin(πu/2), u the position between them. The squares of the
// two weights add up to one, so the value is a standard normal at every
// instant, exactly; it is continuous; and its correlation falls from 1 to 0
// over one τ. Several such fields with different τ, added with weights whose
// squares add up to one, give a process that is still standard normal with
// memory at every scale from minutes to days.
//
// A sample depends on (seed, stream, its time) and on nothing else: computed
// whole, in parts, in a worker, or at another sampling step — the dataset at
// a 1 h step is every sixtieth sample of the one at 1 min, the same weather.

import { noiseKeys, randAt, randnAt, rowHash } from '../../expr/noise.js';

const HALF_PI = Math.PI / 2;

/**
 * A field of correlation time `tau` seconds, evaluated at the times `t`
 * (seconds, ascending, not negative).
 * @returns {Float64Array} standard normal at every instant
 */
export function fieldAt(t, tau, seed, stream, out = new Float64Array(t.length)) {
    const keys = noiseKeys('randn', seed, stream);
    let knot = -1;
    let a = 0;
    let b = 0;
    for (let i = 0; i < t.length; i++) {
        const position = t[i] / tau;
        const k = Math.floor(position);
        if (k !== knot) {
            // Moving on by one knot reuses the far end of the last stretch.
            a = k === knot + 1 && knot >= 0 ? b : randnAt(rowHash(k), keys[0], keys[1], keys[2]);
            b = randnAt(rowHash(k + 1), keys[0], keys[1], keys[2]);
            knot = k;
        }
        const u = (position - k) * HALF_PI;
        out[i] = Math.cos(u) * a + Math.sin(u) * b;
    }
    return out;
}

/**
 * Several fields added: `octaves` is a list of `[tau, weight]`. The weights
 * are scaled so their squares add up to one: the sum is standard normal.
 */
export function mixedFieldAt(t, octaves, seed, stream) {
    const norm = Math.sqrt(octaves.reduce((sum, [, weight]) => sum + weight * weight, 0)) || 1;
    const out = new Float64Array(t.length);
    const part = new Float64Array(t.length);
    octaves.forEach(([tau, weight], index) => {
        fieldAt(t, tau, seed, stream * 16 + index, part);
        const w = weight / norm;
        for (let i = 0; i < out.length; i++) out[i] += w * part[i];
    });
    return out;
}

/** One uniform number in [0, 1) per whole number `index` (a day, say). */
export function uniformAt(index, seed, stream) {
    const keys = noiseKeys('rand', seed, stream);
    return randAt(rowHash(index), keys[0], keys[1]);
}

/**
 * Φ, the standard normal distribution function, to about 1e-7
 * (Abramowitz & Stegun, Handbook of Mathematical Functions, 26.2.17).
 */
export function normalCdf(z) {
    const x = Math.abs(z);
    const k = 1 / (1 + 0.2316419 * x);
    const tail = 0.3989422804014327 * Math.exp(-0.5 * x * x)
        * k * (0.319381530 + k * (-0.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
    return z >= 0 ? 1 - tail : tail;
}

/** Γ(x) for x > 0 (Lanczos, g = 7): the mean of a Weibull needs it. */
export function gamma(x) {
    if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
    const g = 7;
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
        -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    const y = x - 1;
    let a = c[0];
    const t = y + g + 0.5;
    for (let i = 1; i < g + 2; i++) a += c[i] / (y + i);
    return Math.sqrt(2 * Math.PI) * t ** (y + 0.5) * Math.exp(-t) * a;
}
