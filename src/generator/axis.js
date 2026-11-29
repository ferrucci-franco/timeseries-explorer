// The time axis of a generated dataset.
//
// A dataset the app creates has no file to read its time from: the axis is a
// rule, and the rule is what is saved (docs/data-generator.md).
//
//   kind       how time is shown            what the samples hold
//   seconds    a number of seconds          start + t   (seconds)
//   duration   elapsed time (00:00:30)      start + t   (seconds)
//   calendar   dates and times              start + t·1000   (epoch ms, UTC)
//
// where t, the time since the start of the dataset in seconds, is the same
// rule in the three kinds:
//
//   t(i) = i / rate      when the sampling was given as a frequency (Hz)
//   t(i) = i · step      when it was given as a period (seconds)
//
// for i = 0 … N − 1, N = round(duration · rate) or round(duration / step).
// One of `rate` and `step` is kept, the one that was typed: 1000 Hz is
// i / 1000 (sample 1000 is exactly 1), a period of 30 min is i · 1800 (every
// sample a whole number of seconds). The end is excluded, the way a sampled
// period is: one second at 1000 Hz is 1000 samples, and a tone with a whole
// number of periods in the duration falls exactly on a bin of its spectrum.
//
// `t` is also what formulas of a generated dataset read (src/expr/parse.js,
// HIDDEN_TIME_OPERAND): the same formula means the same in the three kinds.

export const AXIS_KINDS = ['seconds', 'duration', 'calendar'];

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const positive = (value, fallback) => (Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : fallback);

/** A complete axis from whatever was given: every field present and sane. */
export function normalizeAxis(axis = {}) {
    const kind = AXIS_KINDS.includes(axis?.kind) ? axis.kind : 'seconds';
    const calendar = kind === 'calendar';
    // The sampling: a period when one was given, else a frequency.
    const step = positive(axis?.step, 0);
    const rate = step ? 0 : positive(axis?.rate, 0);
    const sampling = step ? { step } : { rate: rate || (calendar ? 0 : 1000) };
    if (!sampling.step && !sampling.rate) sampling.step = 3600;
    const dt = sampling.step || 1 / sampling.rate;
    return {
        kind,
        start: calendar ? Math.round(finite(axis?.start, Date.UTC(2025, 0, 1))) : finite(axis?.start, 0),
        duration: Math.max(dt, positive(axis?.duration, calendar ? 86400 : 1)),
        ...sampling,
    };
}

/** How many samples the axis has (at least 2). */
export function axisLength(axis) {
    const a = normalizeAxis(axis);
    return Math.max(2, Math.round(a.step ? a.duration / a.step : a.duration * a.rate));
}

/** The step between samples, in seconds. */
export function axisStepSeconds(axis) {
    const a = normalizeAxis(axis);
    return a.step || 1 / a.rate;
}

/** The sampling frequency, in Hz. */
export function axisRate(axis) {
    const a = normalizeAxis(axis);
    return a.rate || 1 / a.step;
}

function part(total, range) {
    const offset = Math.max(0, Math.min(total, Math.round(Number(range.offset) || 0)));
    const length = Math.max(0, Math.min(total - offset, range.length == null ? total : Math.round(Number(range.length))));
    return { offset, length };
}

/**
 * t: the seconds since the start of the dataset, for each sample.
 * @param {object} axis
 * @param {{ offset?: number, length?: number }} [range] a run of the samples
 */
export function buildElapsed(axis, range = {}) {
    const a = normalizeAxis(axis);
    const { offset, length } = part(axisLength(a), range);
    const out = new Float64Array(length);
    if (a.step) for (let i = 0; i < length; i++) out[i] = (offset + i) * a.step;
    else for (let i = 0; i < length; i++) out[i] = (offset + i) / a.rate;
    return out;
}

/**
 * The samples of the axis: seconds for the seconds and duration kinds, epoch
 * milliseconds for a calendar one (what the app's date axes hold).
 */
export function buildAxis(axis, range = {}) {
    const a = normalizeAxis(axis);
    const out = buildElapsed(a, range);
    if (a.kind === 'calendar') {
        for (let i = 0; i < out.length; i++) out[i] = a.start + out[i] * 1000;
    } else if (a.start !== 0) {
        for (let i = 0; i < out.length; i++) out[i] = a.start + out[i];
    }
    return out;
}

/** Whether the axis' samples are t itself (so the two can be one array). */
export function axisIsElapsed(axis) {
    const a = normalizeAxis(axis);
    return a.kind !== 'calendar' && a.start === 0;
}

/** Two axes that give the same samples, shown the same way. */
export function sameAxis(a, b) {
    const x = normalizeAxis(a);
    const y = normalizeAxis(b);
    return x.kind === y.kind && x.start === y.start && x.duration === y.duration
        && (x.step || 0) === (y.step || 0) && (x.rate || 0) === (y.rate || 0);
}
