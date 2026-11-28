// The time axis of a generated dataset.
//
// A dataset the app creates has no file to read its time from: the axis is a
// rule, and the rule is what is saved (docs/data-generator.md).
//
//   { kind: 'seconds',  start, duration, rate }     elapsed seconds
//       sample i is at  start + i / rate,  for i = 0 … round(duration·rate) − 1
//   { kind: 'calendar', start, duration, step }     dates and times
//       sample i is at  start + i·step  (start: epoch milliseconds, UTC; step
//       and duration in seconds), for i = 0 … round(duration / step) − 1
//
// The end is excluded, the way a sampled period is: one second at 1000 Hz is
// 1000 samples, and a tone with a whole number of periods in the duration
// falls exactly on a bin of its spectrum. `i / rate` rather than `i · (1/rate)`
// so that sample 1000 of a 1000 Hz axis is exactly 1.

export const AXIS_KINDS = ['seconds', 'calendar'];

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/** A complete axis from whatever was given: every field present and sane. */
export function normalizeAxis(axis = {}) {
    if (axis?.kind === 'calendar') {
        const step = Math.max(1e-3, finite(axis.step, 3600));
        return {
            kind: 'calendar',
            start: Math.round(finite(axis.start, Date.UTC(2025, 0, 1))),
            duration: Math.max(step, finite(axis.duration, 86400)),
            step,
        };
    }
    const rate = Math.max(1e-9, finite(axis?.rate, 1000));
    return {
        kind: 'seconds',
        start: finite(axis?.start, 0),
        duration: Math.max(1 / rate, finite(axis?.duration, 1)),
        rate,
    };
}

/** How many samples the axis has (at least 2). */
export function axisLength(axis) {
    const a = normalizeAxis(axis);
    const count = a.kind === 'calendar' ? a.duration / a.step : a.duration * a.rate;
    return Math.max(2, Math.round(count));
}

/** The step between samples, in seconds. */
export function axisStepSeconds(axis) {
    const a = normalizeAxis(axis);
    return a.kind === 'calendar' ? a.step : 1 / a.rate;
}

/**
 * The samples of the axis: seconds for an elapsed axis, epoch milliseconds for
 * a calendar one (what the app's date axes hold).
 * @param {object} axis
 * @param {{ offset?: number, length?: number }} [part] a run of the samples
 */
export function buildAxis(axis, part = {}) {
    const a = normalizeAxis(axis);
    const total = axisLength(a);
    const offset = Math.max(0, Math.min(total, Math.round(Number(part.offset) || 0)));
    const length = Math.max(0, Math.min(total - offset, part.length == null ? total : Math.round(Number(part.length))));
    const out = new Float64Array(length);
    if (a.kind === 'calendar') {
        const stepMs = a.step * 1000;
        for (let i = 0; i < length; i++) out[i] = a.start + (offset + i) * stepMs;
    } else if (a.start === 0) {
        for (let i = 0; i < length; i++) out[i] = (offset + i) / a.rate;
    } else {
        for (let i = 0; i < length; i++) out[i] = a.start + (offset + i) / a.rate;
    }
    return out;
}

/** Two axes that give the same samples: signals on them can share a dataset. */
export function sameAxis(a, b) {
    const x = normalizeAxis(a);
    const y = normalizeAxis(b);
    return x.kind === y.kind && x.start === y.start && x.duration === y.duration
        && (x.kind === 'calendar' ? x.step === y.step : x.rate === y.rate);
}
