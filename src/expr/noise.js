// rand() and randn(): the random numbers of the formula engine.
//
// Sample i of a noise depends on three things only — the seed, the stream (which
// call of the formula it is) and i, the position of the row in the file. There
// is no generator state walked from one sample to the next, so the series is
// the same whether it is computed whole, in chunks, in a worker, or by DuckDB
// over a file in memory-saving mode (noiseSql below writes the very same
// arithmetic as SQL).
//
// "The same" means the same doubles, on every browser and platform. That rules
// out Math.log, Math.cos and their SQL counterparts for the normal: engines
// carry different maths libraries and disagree in the last place. Everything
// here is integer arithmetic on 32 bits and the five operations IEEE 754 fixes
// exactly (+ − × ÷ √), written in one order, in both languages.
//
//   word(i, key) = mix(mix(i mod 2^32) xor key)          a 32-bit integer
//
// `mix` is the "lowbias32" integer hash (two multiplications and three
// xor-shifts; every input bit flips each output bit with probability within
// about 0.2 % of one half). The inner mix depends on the row only; each word a
// sample needs has its own key, derived here from (seed, stream, word number).
//
//   rand()   53 bits from two words, the way the Mersenne Twister's
//            genrand_res53 does: (hi27 · 2^26 + lo26) / 2^53, uniform in [0, 1).
//   randn()  Box–Muller, z = ±√(2E) · cos(φ), from three words:
//            · E, exponential: −ln U with U = 2^−g · m, where g is the number of
//              trailing zero bits of a word (geometric) and m, from a second
//              word, is uniform in (0.5, 1). So E = g·ln 2 − ln m, and ln m is
//              2·atanh((m − 1)/(m + 1)), a series in t² with |t| < 1/3.
//            · φ uniform in (0, π/2) from 31 bits of the third word; its last
//              bit is the sign. cos φ is its Taylor series.
//            The largest value it can give is √(2 · 33 · ln 2) ≈ 6.76: the
//            tails beyond that (one sample in 10^11) are cut.
//
// The index is taken modulo 2^32, so a noise repeats after 4.29 billion rows.

const TWO32 = 4294967296;
const LN2 = Math.LN2;
const HALF_PI = Math.PI / 2;

// −ln m = t·(L0 + t²·(L1 + t²·(L2 + …))), t = (1 − m)/(1 + m): 2/(2k + 1).
const LOG_COEFFICIENTS = Array.from({ length: 16 }, (_, k) => 2 / (2 * k + 1));
// cos φ = 1 + φ²·(C1 + φ²·(C2 + …)): (−1)^k / (2k)!.
const COS_COEFFICIENTS = (() => {
    const out = [];
    let factorial = 1;
    for (let k = 1; k <= 11; k++) {
        factorial *= (2 * k - 1) * (2 * k);
        out.push((k % 2 ? -1 : 1) / factorial);
    }
    return out;
})();

export const NOISE_FUNCTIONS = new Set(['rand', 'randn']);
// How many 32-bit words a sample of each takes.
export const NOISE_WORDS = { rand: 2, randn: 3 };

export function mix32(x) {
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
}

/** The part of a sample's hash that depends on the row only. */
export function rowHash(index) {
    return mix32(index >>> 0);
}

/**
 * The key of one word of one stream.
 * @param {number} seed a whole number from 0 to 2^53 − 1
 * @param {number} stream which noise of the formula (0, 1, 2…), or
 *   EXPLICIT_STREAM for a call that names its own seed
 * @param {number} word which of the sample's words
 */
export function noiseKey(seed, stream, word) {
    const lo = seed >>> 0;
    const hi = Math.floor(seed / TWO32) >>> 0;
    let k = mix32(lo ^ 0x9e3779b9);
    k = mix32((k ^ hi) + 0x7f4a7c15);
    k = mix32((k + Math.imul(stream + 1, 0x85ebca6b)) >>> 0);
    k = mix32((k + Math.imul(word + 1, 0xc2b2ae35)) >>> 0);
    return k >>> 0;
}

// A call that names its seed, rand(7), is the same series wherever it is
// written: its stream does not depend on its place in the formula.
export const EXPLICIT_STREAM = 0x3fffffff;

/** The keys of one call: `seed` is the variable's, or the one the call names. */
export function noiseKeys(name, seed, stream) {
    return Array.from({ length: NOISE_WORDS[name] }, (_, word) => noiseKey(seed, stream, word));
}

/** A seed a formula or a recipe may carry: a whole number in [0, 2^53). */
export function isNoiseSeed(value) {
    return Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

/** A fresh seed: 32 bits, so it is short enough to read aloud and type again. */
export function newNoiseSeed() {
    try {
        const buf = new Uint32Array(1);
        globalThis.crypto.getRandomValues(buf);
        return buf[0];
    } catch (_) {
        return Math.floor(Math.random() * TWO32) >>> 0;
    }
}

/** Uniform in [0, 1). `a` is rowHash(i). */
export function randAt(a, k0, k1) {
    const w0 = mix32(a ^ k0);
    const w1 = mix32(a ^ k1);
    return ((w0 >>> 5) * 67108864 + (w1 >>> 6)) / 9007199254740992;
}

/** Standard normal. `a` is rowHash(i). */
export function randnAt(a, k0, k1, k2) {
    const w0 = mix32(a ^ k0);
    const w1 = mix32(a ^ k1);
    const w2 = mix32(a ^ k2);
    const g = w0 === 0 ? 32 : 31 - Math.clz32(w0 & -w0);
    const m = (TWO32 + w1 + 0.5) / 8589934592;
    const t = (1 - m) / (1 + m);
    const t2 = t * t;
    let s = LOG_COEFFICIENTS[15];
    for (let k = 14; k >= 0; k--) s = LOG_COEFFICIENTS[k] + t2 * s;
    const e = g * LN2 + t * s;
    const p = (((w2 >>> 1) + 0.5) / 2147483648) * HALF_PI;
    const p2 = p * p;
    let c = COS_COEFFICIENTS[10];
    for (let k = 9; k >= 0; k--) c = COS_COEFFICIENTS[k] + p2 * c;
    c = 1 + p2 * c;
    const r = Math.sqrt(2 * e) * c;
    return (w2 & 1) ? -r : r;
}

/**
 * A whole series, for callers outside the formula engine (tests, the statistics
 * of docs/data-generator.md).
 */
export function noiseSeries(name, seed, stream, length, offset = 0) {
    const out = new Float64Array(length);
    const keys = noiseKeys(name, seed, stream);
    if (name === 'rand') {
        for (let i = 0; i < length; i++) out[i] = randAt(rowHash(i + offset), keys[0], keys[1]);
    } else {
        for (let i = 0; i < length; i++) out[i] = randnAt(rowHash(i + offset), keys[0], keys[1], keys[2]);
    }
    return out;
}

// ─── The same, as SQL ───────────────────────────────────────────────────────
//
// Integers are UBIGINT: a product of two 32-bit numbers fits in 64 bits
// unsigned, where it would overflow a BIGINT, and DuckDB raises an error on
// overflow instead of wrapping. Every constant is cast, so nothing is read as
// a DECIMAL and rounded on the way.

const U = (value) => `${value}::UBIGINT`;
const MASK = U(4294967295);
// A literal with an exponent is a DOUBLE in DuckDB (one without is a DECIMAL),
// parsed to the nearest double: the same number JavaScript holds. Shorter than
// a cast, which matters with 27 coefficients per randn().
const D = (value) => Number(value).toExponential();

function mixSql(x, asColumn) {
    // x is a UBIGINT below 2^32, cheap to write twice (a column). The middle
    // of the hash is a column too, so the text does not double at each step.
    const b = asColumn(`((xor(${x}, ${x} >> ${U(16)}) * ${U(0x7feb352d)}) & ${MASK})`);
    const c = asColumn(`((xor(${b}, ${b} >> ${U(15)}) * ${U(0x846ca68b)}) & ${MASK})`);
    return `xor(${c}, ${c} >> ${U(16)})`;
}

/**
 * The SQL of one rand() or randn() call.
 * @param {'rand'|'randn'} name
 * @param {number[]} keys from noiseKeys
 * @param {string} rowSql SQL of the row's position in the file (0, 1, 2…)
 * @param {(sql: string) => string} asColumn makes `sql` a column of the
 *   query's FROM, computed once, and returns the SQL that reads it
 * @returns {string} SQL giving a DOUBLE
 */
export function noiseSql(name, keys, rowSql, asColumn) {
    const row = asColumn(`(CAST(${rowSql} AS UBIGINT) & ${MASK})`);
    const a = asColumn(mixSql(row, asColumn));
    const word = (key) => asColumn(mixSql(asColumn(`xor(${a}, ${U(key)})`), asColumn));
    if (name === 'rand') {
        const w0 = word(keys[0]);
        const w1 = word(keys[1]);
        return `(CAST((${w0} >> ${U(5)}) * ${U(67108864)} + (${w1} >> ${U(6)}) AS DOUBLE) / ${D(9007199254740992)})`;
    }
    const w0 = word(keys[0]);
    const w1 = word(keys[1]);
    const w2 = word(keys[2]);
    // Trailing zero bits: w xor (w − 1) sets them and the bit above them.
    const g = `CAST(CASE WHEN ${w0} = ${U(0)} THEN 32 ELSE bit_count(xor(${w0}, ${w0} - ${U(1)})) - 1 END AS DOUBLE)`;
    const m = asColumn(`((${D(TWO32)} + CAST(${w1} AS DOUBLE) + ${D(0.5)}) / ${D(8589934592)})`);
    const t = asColumn(`((${D(1)} - ${m}) / (${D(1)} + ${m}))`);
    const t2 = asColumn(`(${t} * ${t})`);
    let s = D(LOG_COEFFICIENTS[15]);
    for (let k = 14; k >= 0; k--) s = `(${D(LOG_COEFFICIENTS[k])} + ${t2} * ${s})`;
    const e = `(${g} * ${D(LN2)} + ${t} * ${s})`;
    const p = asColumn(`(((CAST(${w2} >> ${U(1)} AS DOUBLE) + ${D(0.5)}) / ${D(2147483648)}) * ${D(HALF_PI)})`);
    const p2 = asColumn(`(${p} * ${p})`);
    let c = D(COS_COEFFICIENTS[10]);
    for (let k = 9; k >= 0; k--) c = `(${D(COS_COEFFICIENTS[k])} + ${p2} * ${c})`;
    c = `(${D(1)} + ${p2} * ${c})`;
    const r = asColumn(`(sqrt(${D(2)} * ${e}) * ${c})`);
    return `(CASE WHEN (${w2} & ${U(1)}) = ${U(1)} THEN -${r} ELSE ${r} END)`;
}
