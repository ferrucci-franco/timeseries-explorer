// The discrete Fourier transform of a real record, of any length.
//
// A radix-2 FFT only takes powers of two, so a record of any other length had
// to be padded with zeros first; the frequency grid was then no longer the
// record's own (fs / N) and a sine of a whole number of periods fell between
// two bins. Here the length is the one asked for:
//
//  · a length whose prime factors are all small (13 or less) goes through a
//    mixed-radix FFT (Stockham, radices 4, 2, 3, 5, 7, 11, 13);
//  · any other length, a large prime included, goes through Bluestein's
//    algorithm: the transform written as a convolution with a chirp, done with
//    mixed-radix FFTs of a convenient longer length. Still N·log N, and exact
//    to rounding: nothing is interpolated.
//
// A real record of even length is packed into a complex one of half of it.
//
// Pure: no DOM, runs the same on the page and in the workers.

const TWO_PI = Math.PI * 2;
const SIN_60 = Math.sqrt(3) / 2;
const COS_72 = Math.cos(TWO_PI / 5);
const COS_144 = Math.cos(2 * TWO_PI / 5);
const SIN_72 = Math.sin(TWO_PI / 5);
const SIN_144 = Math.sin(2 * TWO_PI / 5);
const RADICES = [4, 2, 3, 5, 7, 11, 13];

function isSmooth(length) {
    let rest = length;
    for (const prime of [2, 3, 5, 7, 11, 13]) while (rest % prime === 0) rest /= prime;
    return rest === 1;
}

// The smallest 2^a · 3^b · 5^c not under `length`.
function smoothLengthFrom(length) {
    let best = Infinity;
    for (let fives = 1; fives < best; fives *= 5) {
        for (let threes = fives; threes < best; threes *= 3) {
            let candidate = threes;
            while (candidate < length) candidate *= 2;
            if (candidate < best) best = candidate;
        }
    }
    return best;
}

// exp(-2πi·index/length) from two short tables, each entry computed on its
// own: a running product would lose digits along millions of points, and one
// table of `length` entries would double the memory.
function twiddleTables(length) {
    const bits = Math.max(1, Math.ceil(Math.log2(length) / 2));
    const lowCount = 2 ** bits;
    const highCount = Math.floor((length - 1) / lowCount) + 1;
    const lowCos = new Float64Array(lowCount);
    const lowSin = new Float64Array(lowCount);
    const highCos = new Float64Array(highCount);
    const highSin = new Float64Array(highCount);
    for (let i = 0; i < lowCount; i++) {
        const angle = -TWO_PI * i / length;
        lowCos[i] = Math.cos(angle);
        lowSin[i] = Math.sin(angle);
    }
    for (let i = 0; i < highCount; i++) {
        const angle = -TWO_PI * (i * lowCount) / length;
        highCos[i] = Math.cos(angle);
        highSin[i] = Math.sin(angle);
    }
    return { bits, mask: lowCount - 1, lowCos, lowSin, highCos, highSin };
}

/**
 * Complex forward FFT of a length whose prime factors are all 13 or less.
 * The two arrays given are used as working space: read the result from the
 * ones returned, which may or may not be the same.
 */
export function smoothFft(real, imag) {
    const n = real.length;
    const radices = [];
    let rest = n;
    for (const radix of RADICES) while (rest % radix === 0) { radices.push(radix); rest /= radix; }
    if (!n || rest !== 1) throw new Error('smoothFft takes lengths of small prime factors only.');
    const { bits, mask, lowCos, lowSin, highCos, highSin } = twiddleTables(n);
    let xr = real;
    let xi = imag;
    let yr = new Float64Array(n);
    let yi = new Float64Array(n);
    const wr = new Float64Array(13);
    const wi = new Float64Array(13);
    const ar = new Float64Array(13);
    const ai = new Float64Array(13);
    let length = n;
    let stride = 1;
    for (const radix of radices) {
        const m = length / radix;
        const step = stride * m;
        const rootCos = new Float64Array(radix);
        const rootSin = new Float64Array(radix);
        for (let j = 0; j < radix; j++) {
            rootCos[j] = Math.cos(-TWO_PI * j / radix);
            rootSin[j] = Math.sin(-TWO_PI * j / radix);
        }
        for (let p = 0; p < m; p++) {
            for (let k = 1; k < radix; k++) {
                const index = p * k * stride; // under n: never wraps
                const high = index >> bits;
                const low = index & mask;
                wr[k] = highCos[high] * lowCos[low] - highSin[high] * lowSin[low];
                wi[k] = highCos[high] * lowSin[low] + highSin[high] * lowCos[low];
            }
            const from = stride * p;
            const to = stride * radix * p;
            if (radix === 4) {
                const w1r = wr[1], w1i = wi[1], w2r = wr[2], w2i = wi[2], w3r = wr[3], w3i = wi[3];
                for (let q = 0; q < stride; q++) {
                    const a = from + q, b = a + step, c = b + step, d = c + step;
                    const sumAcR = xr[a] + xr[c], sumAcI = xi[a] + xi[c];
                    const difAcR = xr[a] - xr[c], difAcI = xi[a] - xi[c];
                    const sumBdR = xr[b] + xr[d], sumBdI = xi[b] + xi[d];
                    // -i·(b - d)
                    const difBdR = xi[b] - xi[d], difBdI = xr[d] - xr[b];
                    const o = to + q;
                    yr[o] = sumAcR + sumBdR;
                    yi[o] = sumAcI + sumBdI;
                    let re = difAcR + difBdR, im = difAcI + difBdI;
                    yr[o + stride] = re * w1r - im * w1i;
                    yi[o + stride] = re * w1i + im * w1r;
                    re = sumAcR - sumBdR; im = sumAcI - sumBdI;
                    yr[o + 2 * stride] = re * w2r - im * w2i;
                    yi[o + 2 * stride] = re * w2i + im * w2r;
                    re = difAcR - difBdR; im = difAcI - difBdI;
                    yr[o + 3 * stride] = re * w3r - im * w3i;
                    yi[o + 3 * stride] = re * w3i + im * w3r;
                }
            } else if (radix === 2) {
                const w1r = wr[1], w1i = wi[1];
                for (let q = 0; q < stride; q++) {
                    const a = from + q, b = a + step, o = to + q;
                    const re = xr[a] - xr[b], im = xi[a] - xi[b];
                    yr[o] = xr[a] + xr[b];
                    yi[o] = xi[a] + xi[b];
                    yr[o + stride] = re * w1r - im * w1i;
                    yi[o + stride] = re * w1i + im * w1r;
                }
            } else if (radix === 3) {
                const w1r = wr[1], w1i = wi[1], w2r = wr[2], w2i = wi[2];
                for (let q = 0; q < stride; q++) {
                    const a = from + q, b = a + step, c = b + step, o = to + q;
                    const sumR = xr[b] + xr[c], sumI = xi[b] + xi[c];
                    // -i·sin(60°)·(b - c)
                    const turnR = SIN_60 * (xi[b] - xi[c]), turnI = SIN_60 * (xr[c] - xr[b]);
                    const midR = xr[a] - 0.5 * sumR, midI = xi[a] - 0.5 * sumI;
                    yr[o] = xr[a] + sumR;
                    yi[o] = xi[a] + sumI;
                    let re = midR + turnR, im = midI + turnI;
                    yr[o + stride] = re * w1r - im * w1i;
                    yi[o + stride] = re * w1i + im * w1r;
                    re = midR - turnR; im = midI - turnI;
                    yr[o + 2 * stride] = re * w2r - im * w2i;
                    yi[o + 2 * stride] = re * w2i + im * w2r;
                }
            } else if (radix === 5) {
                const w1r = wr[1], w1i = wi[1], w2r = wr[2], w2i = wi[2];
                const w3r = wr[3], w3i = wi[3], w4r = wr[4], w4i = wi[4];
                for (let q = 0; q < stride; q++) {
                    const a = from + q, b = a + step, c = b + step, d = c + step, e = d + step, o = to + q;
                    const x0r = xr[a], x0i = xi[a];
                    const s1r = xr[b] + xr[e], s1i = xi[b] + xi[e], d1r = xr[b] - xr[e], d1i = xi[b] - xi[e];
                    const s2r = xr[c] + xr[d], s2i = xi[c] + xi[d], d2r = xr[c] - xr[d], d2i = xi[c] - xi[d];
                    yr[o] = x0r + s1r + s2r;
                    yi[o] = x0i + s1i + s2i;
                    const m1r = x0r + COS_72 * s1r + COS_144 * s2r, m1i = x0i + COS_72 * s1i + COS_144 * s2i;
                    const m2r = x0r + COS_144 * s1r + COS_72 * s2r, m2i = x0i + COS_144 * s1i + COS_72 * s2i;
                    // -i·(sin72·d1 + sin144·d2) and -i·(sin144·d1 - sin72·d2)
                    const n1r = SIN_72 * d1i + SIN_144 * d2i, n1i = -SIN_72 * d1r - SIN_144 * d2r;
                    const n2r = SIN_144 * d1i - SIN_72 * d2i, n2i = SIN_72 * d2r - SIN_144 * d1r;
                    let re = m1r + n1r, im = m1i + n1i;
                    yr[o + stride] = re * w1r - im * w1i;
                    yi[o + stride] = re * w1i + im * w1r;
                    re = m2r + n2r; im = m2i + n2i;
                    yr[o + 2 * stride] = re * w2r - im * w2i;
                    yi[o + 2 * stride] = re * w2i + im * w2r;
                    re = m2r - n2r; im = m2i - n2i;
                    yr[o + 3 * stride] = re * w3r - im * w3i;
                    yi[o + 3 * stride] = re * w3i + im * w3r;
                    re = m1r - n1r; im = m1i - n1i;
                    yr[o + 4 * stride] = re * w4r - im * w4i;
                    yi[o + 4 * stride] = re * w4i + im * w4r;
                }
            } else {
                for (let q = 0; q < stride; q++) {
                    for (let j = 0; j < radix; j++) {
                        ar[j] = xr[from + q + j * step];
                        ai[j] = xi[from + q + j * step];
                    }
                    for (let k = 0; k < radix; k++) {
                        let re = ar[0], im = ai[0];
                        for (let j = 1, e = k; j < radix; j++, e += k) {
                            if (e >= radix) e -= radix;
                            re += ar[j] * rootCos[e] - ai[j] * rootSin[e];
                            im += ar[j] * rootSin[e] + ai[j] * rootCos[e];
                        }
                        const o = to + q + k * stride;
                        yr[o] = k ? re * wr[k] - im * wi[k] : re;
                        yi[o] = k ? re * wi[k] + im * wr[k] : im;
                    }
                }
            }
        }
        [xr, yr] = [yr, xr];
        [xi, yi] = [yi, xi];
        length = m;
        stride *= radix;
    }
    return { real: xr, imag: xi };
}

// The first `bins` bins of the DFT of length `n` of a complex record (real
// when `imag` is null), zeros after its end, for any n.
function bluestein(real, imag, n, bins) {
    const count = real.length;
    const size = smoothLengthFrom(count + bins - 1);
    // exp(-πi·k²/n). The phase is kept as the integer k² mod 2n: k² itself
    // leaves the exact integers past 94 million points, and its cosine loses
    // digits long before.
    const chirpCount = Math.max(count, bins);
    const chirpCos = new Float64Array(chirpCount);
    const chirpSin = new Float64Array(chirpCount);
    for (let k = 0, phase = 0; k < chirpCount; k++) {
        const angle = -Math.PI * phase / n;
        chirpCos[k] = Math.cos(angle);
        chirpSin[k] = Math.sin(angle);
        phase = (phase + 2 * k + 1) % (2 * n);
    }

    let filterR = new Float64Array(size);
    let filterI = new Float64Array(size);
    for (let k = 0; k < bins; k++) {
        filterR[k] = chirpCos[k];
        filterI[k] = -chirpSin[k];
    }
    for (let k = 1; k < count; k++) {
        filterR[size - k] = chirpCos[k];
        filterI[size - k] = -chirpSin[k];
    }
    ({ real: filterR, imag: filterI } = smoothFft(filterR, filterI));

    let workR = new Float64Array(size);
    let workI = new Float64Array(size);
    for (let i = 0; i < count; i++) {
        const re = real[i];
        const im = imag ? imag[i] : 0;
        workR[i] = re * chirpCos[i] - im * chirpSin[i];
        workI[i] = re * chirpSin[i] + im * chirpCos[i];
    }
    ({ real: workR, imag: workI } = smoothFft(workR, workI));
    // The inverse transform as a forward one of the conjugate.
    for (let i = 0; i < size; i++) {
        const re = workR[i] * filterR[i] - workI[i] * filterI[i];
        const im = workR[i] * filterI[i] + workI[i] * filterR[i];
        workR[i] = re / size;
        workI[i] = -im / size;
    }
    filterR = null;
    filterI = null;
    ({ real: workR, imag: workI } = smoothFft(workR, workI));

    const outR = new Float64Array(bins);
    const outI = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
        const re = workR[k];
        const im = -workI[k];
        outR[k] = re * chirpCos[k] - im * chirpSin[k];
        outI[k] = re * chirpSin[k] + im * chirpCos[k];
    }
    return { real: outR, imag: outI };
}

/**
 * Bins 0 … floor(nfft / 2) of the DFT of `values` (real), zeros after its end
 * up to `nfft` points: numpy.fft.rfft(values, nfft), for any nfft not under
 * the number of values. The other bins of a real record are the conjugates of
 * these. `values` is left as it is.
 */
export function realDft(values, nfft = values.length) {
    const count = values.length;
    const n = Math.trunc(nfft);
    if (!count || !(n >= count)) throw new Error('The transform must be at least as long as the record.');
    const bins = Math.floor(n / 2) + 1;
    if (n % 2) {
        if (!isSmooth(n)) return bluestein(values, null, n, bins);
        const real = new Float64Array(n);
        real.set(values);
        const full = smoothFft(real, new Float64Array(n));
        return { real: full.real.slice(0, bins), imag: full.imag.slice(0, bins) };
    }

    // Even: the even samples as real parts and the odd ones as imaginary, one
    // complex transform of half the length, and the two pulled apart again.
    const half = n / 2;
    const smooth = isSmooth(half);
    const packed = smooth ? half : Math.ceil(count / 2);
    const evens = new Float64Array(packed);
    const odds = new Float64Array(packed);
    for (let i = 0; i < count; i++) {
        if (i % 2) odds[(i - 1) / 2] = values[i];
        else evens[i / 2] = values[i];
    }
    const { real: zr, imag: zi } = smooth ? smoothFft(evens, odds) : bluestein(evens, odds, half, half);
    const real = new Float64Array(bins);
    const imag = new Float64Array(bins);
    for (let k = 0; k <= half; k++) {
        const i = k === half ? 0 : k;
        const j = k === 0 ? 0 : half - k;
        const evenR = (zr[i] + zr[j]) / 2;
        const evenI = (zi[i] - zi[j]) / 2;
        const oddR = (zi[i] + zi[j]) / 2;
        const oddI = (zr[j] - zr[i]) / 2;
        const angle = -TWO_PI * k / n;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        real[k] = evenR + oddR * c - oddI * s;
        imag[k] = evenI + oddR * s + oddI * c;
    }
    return { real, imag };
}
