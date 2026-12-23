// The transform behind the FFT panel (utils/real-dft.js) at every kind of
// length — a power of two, a product of small primes, twice a prime, a large
// prime — against the DFT written out from its definition, and what the panel
// promises with it: at x1 NFFT is exactly N, so a sine of a whole number of
// periods reads its amplitude at its frequency.
//
// The comparison with NumPy is in test-numerical-reference.mjs.
import assert from 'node:assert/strict';
import { realDft, smoothFft } from '../src/utils/real-dft.js';
import { computeAmplitudeSpectrum, fftLength } from '../src/utils/fft.js';
import { buildAxis, normalizeAxis } from '../src/generator/axis.js';
import { generateSignals } from '../src/generator/generate.js';
import { defaultValues, signalCard, signalFormula } from '../src/generator/signals.js';

const signal = n => Float64Array.from({ length: n }, (_, i) => Math.sin(i * 1.3) + ((i * 7919) % 101) / 101);

function directDft(values, nfft) {
    const bins = Math.floor(nfft / 2) + 1;
    const real = new Float64Array(bins);
    const imag = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
        for (let i = 0; i < values.length; i++) {
            const angle = 2 * Math.PI * ((k * i) % nfft) / nfft;
            real[k] += values[i] * Math.cos(angle);
            imag[k] -= values[i] * Math.sin(angle);
        }
    }
    return { real, imag };
}

for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 15, 16, 17, 34, 97, 100, 101, 143, 210, 256, 509, 1001, 1009, 1018]) {
    for (const factor of [1, 2, 4, 16]) {
        const values = signal(n);
        const got = realDft(values, n * factor);
        const want = directDft(values, n * factor);
        assert.equal(got.real.length, want.real.length, `N = ${n} x${factor}: bins`);
        let error = 0;
        let largest = 0;
        for (let k = 0; k < want.real.length; k++) {
            error = Math.max(error, Math.hypot(got.real[k] - want.real[k], got.imag[k] - want.imag[k]));
            largest = Math.max(largest, Math.hypot(want.real[k], want.imag[k]));
        }
        assert.ok(error <= 1e-13 * largest, `N = ${n} x${factor}: error ${error / largest}`);
        assert.deepEqual(values, signal(n), `N = ${n} x${factor}: the record given is not changed`);
    }
}
assert.throws(() => realDft(signal(10), 9), /at least as long/);
assert.throws(() => smoothFft(new Float64Array(17), new Float64Array(17)), /small prime factors/);

// ── The length ──────────────────────────────────────────────────────────────
assert.equal(fftLength(1000), 1000, 'x1 is the record itself');
assert.equal(fftLength(1009, 16), 16144, 'and x16 exactly 16 times it');

const peakOf = (spectrum) => {
    let index = 0;
    for (let k = 1; k < spectrum.rawAmplitudes.length; k++) if (spectrum.rawAmplitudes[k] > spectrum.rawAmplitudes[index]) index = k;
    return { frequency: spectrum.frequencies[index], amplitude: spectrum.rawAmplitudes[index] };
};
const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);

// Create data > the sine it opens on: 50 Hz, amplitude 1, one second at 1 kHz.
// It read 0.940 at 49.80 Hz.
{
    const axis = normalizeAxis();
    const formula = signalFormula('sine', defaultValues(signalCard('sine'), axis), axis);
    const values = generateSignals({ axis, signals: [{ formula }] }).signals[0].values;
    const spectrum = computeAmplitudeSpectrum({ times: buildAxis(axis), values, windowType: 'none', zeroPaddingFactor: 1 });
    assert.equal(spectrum.n, 1000);
    assert.equal(spectrum.nfft, 1000);
    const peak = peakOf(spectrum);
    near(peak.frequency, 50, 1e-9, 'the default sine: frequency');
    near(peak.amplitude, 1, 1e-12, 'the default sine: amplitude');
}

// More padding keeps every bin of x1 and only adds bins between: a peak that
// x1 reads whole is read whole by all.
{
    const n = 1009;
    const times = Float64Array.from({ length: n }, (_, i) => i / 100);
    const values = signal(n);
    const x1 = computeAmplitudeSpectrum({ times, values });
    for (const factor of [2, 4, 8, 16]) {
        const padded = computeAmplitudeSpectrum({ times, values, zeroPaddingFactor: factor });
        assert.equal(padded.nfft, n * factor);
        for (let k = 0; k < x1.rawAmplitudes.length; k++) {
            near(padded.frequencies[k * factor], x1.frequencies[k], 1e-12, `x${factor}, bin ${k}: frequency`);
            near(padded.rawAmplitudes[k * factor], x1.rawAmplitudes[k], 1e-13, `x${factor}, bin ${k}: amplitude`);
        }
    }
}

// Even: the last bin is fs/2, which has no mirror image and is not doubled.
// Odd: there is no such bin, and the last one is doubled as the others.
{
    const spectrumOf = (n, f) => computeAmplitudeSpectrum({
        times: Float64Array.from({ length: n }, (_, i) => i), timeKind: 'index', removeMean: false,
        values: Float64Array.from({ length: n }, (_, i) => Math.cos(2 * Math.PI * f * i)),
    });
    near(spectrumOf(20, 0.5).rawAmplitudes.at(-1), 1, 1e-12, 'fs/2 of an even length');
    near(spectrumOf(21, 10 / 21).rawAmplitudes.at(-1), 1, 1e-12, 'the last bin of an odd length');
}

// ── Five million samples ────────────────────────────────────────────────────
// 5,000,000 read 0.909. 4,999,999 is prime: the slowest kind of length. The
// limits are far above what they take here (0.3 and 1.7 s), for a busy runner,
// and far below what a transform without a fast algorithm would.
for (const [n, limitMs] of [[5_000_000, 15000], [4_999_999, 30000]]) {
    const rate = 1000;
    const frequency = 50 * 5_000_000 / n; // a whole number of periods in either
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) values[i] = Math.sin(2 * Math.PI * ((250_000 * i) % n) / n);
    const started = performance.now();
    const { real, imag } = realDft(values);
    const elapsed = performance.now() - started;
    near(Math.hypot(real[250_000], imag[250_000]) * 2 / n, 1, 1e-10, `${n} samples: the ${frequency.toFixed(2)} Hz peak`);
    near(250_000 * rate / n, frequency, 1e-9, `${n} samples: its frequency`);
    assert.ok(elapsed < limitMs, `${n} samples in ${Math.round(elapsed)} ms`);
}
// The whole computation of the panel over the same sine.
{
    const n = 5_000_000;
    const times = Float64Array.from({ length: n }, (_, i) => i / 1000);
    const values = Float64Array.from(times, t => Math.sin(2 * Math.PI * 50 * t));
    const spectrum = computeAmplitudeSpectrum({ times, values });
    const peak = peakOf(spectrum);
    assert.equal(spectrum.nfft, n);
    near(peak.frequency, 50, 1e-6, '5 M samples: frequency');
    near(peak.amplitude, 1, 1e-6, '5 M samples: amplitude');
}

// Out of memory is "too large", which the panel explains, not a failure.
{
    const Original = globalThis.Float64Array;
    const n = 1009;
    const times = Original.from({ length: n }, (_, i) => i);
    const values = signal(n);
    globalThis.Float64Array = new Proxy(Original, {
        construct(target, args) {
            if (args[0] > n && typeof args[0] === 'number') throw new RangeError('Array buffer allocation failed');
            return Reflect.construct(target, args);
        },
    });
    try {
        const spectrum = computeAmplitudeSpectrum({ times, values });
        assert.equal(spectrum.ok, false);
        assert.equal(spectrum.reason, 'tooManyPoints');
        assert.equal(spectrum.nfft, n);
    } finally {
        globalThis.Float64Array = Original;
    }
}
console.log('real DFT: PASS');
