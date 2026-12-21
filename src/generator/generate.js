// A generated signal, computed: the axis from its rule, the formula over it.
//
// One function of plain data, so the page, a worker (the compute worker's
// `generate:signals` op) and the tests all run the same code and get the same
// doubles. The formula is the formula engine's (src/expr/compile.js): a
// generated signal is an ordinary derived variable on the dataset's time axis,
// and this is the same evaluation the app runs when the variable is created.

import { compileFormula } from '../expr/compile.js';
import { computeAmplitudeSpectrum, downsampleSpectrumForDisplay } from '../utils/fft.js';
import { axisIsElapsed, axisLength, buildAxis, buildElapsed, normalizeAxis } from './axis.js';
import { HIDDEN_TIME_OPERAND } from '../expr/parse.js';
import { generateScenario } from './energy/scenarios.js';
import { formulaErrorInfo } from '../expr/errors.js';

export const GENERATED_TIME_NAME = 'time';

/**
 * @param {object} job
 * @param {object} job.axis the dataset's axis (src/generator/axis.js)
 * @param {Array<{ name?: string, formula: string, seed?: number }>} job.signals
 *   in order; a formula may read `t` (the seconds since the start of the
 *   dataset), `time` (the axis as the file holds it: seconds, or epoch
 *   milliseconds on a calendar axis) and the signals before it, by name.
 *   A signal whose formula fails does not stop the others: it comes back as
 *   `{ error }`, and so does every later signal that reads it
 * @param {Array<{ id, values, seed }>} [job.scenarios] the energy scenarios of
 *   the dataset (src/generator/energy/scenarios.js); a signal `{ name,
 *   scenario: index, key }` is that scenario's signal `key`, and is data: it
 *   has no formula, and the formulas may read it by name
 * @param {number} [job.envelope] when given, each signal also comes back
 *   reduced to at most this many min/max pairs, for a drawing
 * @param {number} [job.detail] the place of the one signal `zoom` and
 *   `spectrum` are wanted for (all of them when not given)
 * @param {boolean} [job.tolerant] a formula that fails gives `{ error }`
 *   for its signal instead of throwing
 * @param {boolean} [job.keepValues] false to return only the envelopes
 * @param {{ maxSamples?: number }|null} [job.spectrum] the amplitude spectrum
 *   of each signal, over its first `maxSamples` samples
 * @returns {{ length, time?, signals: Array<{ values?, usesSeed, envelope?, spectrum?, stats }> }}
 */
export function generateSignals(job) {
    const axis = normalizeAxis(job?.axis);
    const length = axisLength(axis);
    const time = buildAxis(axis);
    // t is the axis itself where the axis starts at zero and counts seconds.
    const elapsed = axisIsElapsed(axis) ? time : buildElapsed(axis);
    const columns = { [GENERATED_TIME_NAME]: time, [HIDDEN_TIME_OPERAND]: elapsed };
    const variables = { [GENERATED_TIME_NAME]: { data: time }, [HIDDEN_TIME_OPERAND]: { data: elapsed } };
    const keepValues = job?.keepValues !== false;
    const tolerant = !!job?.tolerant;
    const scenarioCache = [];
    const scenarioShared = {};
    const out = [];
    for (const signal of job?.signals || []) {
        let compiled;
        let values;
        try {
            if (signal.scenario != null) {
                // A scenario is computed once, for all of its signals — after
                // the ones before it, whose weather it may read.
                for (let k = scenarioCache.length; k <= signal.scenario; k++) {
                    scenarioCache[k] = generateScenario(job.scenarios?.[k], axis, elapsed, scenarioShared);
                }
                values = scenarioCache[signal.scenario][signal.key];
                if (!values) throw new Error(`Unknown signal "${signal.key}".`);
                compiled = { usesSeed: true, noises: 1 };
            } else {
                compiled = compileFormula(String(signal.formula || ''), variables, () => 'series');
                values = compiled.run(columns, {}, length, { seed: signal.seed });
            }
        } catch (err) {
            if (!tolerant) throw err;
            const errorInfo = formulaErrorInfo(err);
            out.push({ error: err?.message || String(err), ...(errorInfo ? { errorInfo } : {}) });
            continue;
        }
        if (signal.name) {
            columns[signal.name] = values;
            variables[signal.name] = { data: values };
        }
        const item = { usesSeed: compiled.usesSeed, noises: compiled.noises, stats: seriesStats(values) };
        // The drawings are over t, in seconds, whatever the axis shows.
        if (job?.envelope) item.envelope = envelopeOf(elapsed, values, job.envelope);
        // The close-up and the spectrum of one signal only, when one is named
        // (`detail`, its place in the list): the others are drawn whole.
        const detailed = job?.detail == null || job.detail === out.length;
        if (job?.zoom && detailed) item.zoom = zoomOf(elapsed, values, job.zoom);
        if (job?.spectrum && detailed) item.spectrum = spectrumOf(elapsed, values, job.spectrum);
        if (keepValues) item.values = values;
        out.push(item);
    }
    return { length, ...(keepValues ? { time } : {}), signals: out };
}

function seriesStats(values) {
    let min = Infinity;
    let max = -Infinity;
    let finite = 0;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v !== v || v === Infinity || v === -Infinity) continue;
        finite++;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    return { min: finite ? min : NaN, max: finite ? max : NaN, finite, length: values.length };
}

// A drawing of n samples in `buckets` columns: each column keeps its lowest
// and highest sample, so no peak is lost however long the signal is. Up to
// 2·buckets samples are returned as they are.
export function envelopeOf(time, values, buckets) {
    const n = values.length;
    const limit = Math.max(16, Math.round(buckets));
    if (n <= limit * 2) return { x: Float64Array.from(time), y: Float64Array.from(values), reduced: false };
    const x = new Float64Array(limit * 2);
    const y = new Float64Array(limit * 2);
    let at = 0;
    for (let b = 0; b < limit; b++) {
        const from = Math.floor((b * n) / limit);
        const to = Math.max(from + 1, Math.floor(((b + 1) * n) / limit));
        let lo = Infinity; let hi = -Infinity; let loAt = from; let hiAt = from;
        for (let i = from; i < to; i++) {
            const v = values[i];
            if (v !== v) continue;
            if (v < lo) { lo = v; loAt = i; }
            if (v > hi) { hi = v; hiAt = i; }
        }
        if (lo === Infinity) { lo = NaN; hi = NaN; }
        const first = loAt <= hiAt ? [loAt, lo] : [hiAt, hi];
        const second = loAt <= hiAt ? [hiAt, hi] : [loAt, lo];
        x[at] = time[first[0]]; y[at++] = first[1];
        x[at] = time[second[0]]; y[at++] = second[1];
    }
    return { x, y, reduced: true };
}

// The first samples as they are: what the shape looks like close up.
function zoomOf(time, values, zoom) {
    const count = Math.max(2, Math.min(values.length, Math.round(Number(zoom.samples) || 0)));
    return { x: time.slice(0, count), y: values.slice(0, count) };
}

function spectrumOf(time, values, options) {
    const maxSamples = Math.max(16, Math.round(Number(options.maxSamples) || values.length));
    const used = Math.min(values.length, maxSamples);
    let spectrum;
    try {
        spectrum = computeAmplitudeSpectrum({
            times: used === values.length ? time : time.subarray(0, used),
            values: used === values.length ? values : values.subarray(0, used),
            timeKind: 'numeric',
            windowType: 'hann',
        });
    } catch (_) {
        spectrum = null;
    }
    if (!spectrum?.ok) return null;
    const reduced = downsampleSpectrumForDisplay(spectrum.frequencies, spectrum.rawAmplitudes, options.points || 4000);
    return {
        frequencies: Float64Array.from(reduced.frequencies),
        amplitudes: Float64Array.from(reduced.amplitudes),
        samples: used,
        capped: used < values.length,
        nyquist: spectrum.sampleRate / 2,
    };
}
