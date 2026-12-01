// Shared primitives for the Data Tools kernels.
//
// Everything in src/compute/ is pure: no DOM, no i18n, no `this`. That is what
// lets the same code run on the main thread and inside compute-worker.js.
// Errors carry a stable `code` instead of a translated string; the UI layer
// (data-tools-methods.js) maps the code back to i18n.t(). Adding a message here
// would drag the whole translation table into the worker bundle.

export class DataToolError extends Error {
    constructor(code, message = code) {
        super(message);
        this.name = 'DataToolError';
        this.code = code;
    }
}

// Read-only view as Float64Array. An existing Float64Array is returned as-is
// (no copy) because every kernel below only reads its source. Anything else is
// converted; the Float64Array constructor applies ToNumber per element, which
// matches the `Array.from(values, Number)` the kernels used to open with.
//
// The win is not mainly memory — V8 already stores an all-numeric JSArray as
// unboxed doubles — it is the per-element cost: the conversion pass itself, the
// map check and hole check on every JSArray load, and the full extra copy that
// was allocated on entry even when the caller already held a Float64Array.
// A copy of a kernel's state that shares nothing with the kernel: a typed
// array is copied (only the part a view covers, not the buffer behind it),
// arrays and plain objects are copied through, the rest is taken as it is.
// What save() and load() of the incremental kernels pass around, so that a
// state saved once can be loaded any number of times (a file that grows by
// live update continues from the same state at each append; see
// src/data/chunk-executor.js).
export function cloneKernelState(value) {
    if (ArrayBuffer.isView(value)) return value.slice();
    if (Array.isArray(value)) return value.map(cloneKernelState);
    if (value && typeof value === 'object') {
        const out = {};
        for (const [key, item] of Object.entries(value)) out[key] = cloneKernelState(item);
        return out;
    }
    return value;
}

export function asFloat64(values) {
    if (values instanceof Float64Array) return values;
    if (!values) return new Float64Array(0);
    return new Float64Array(values);
}

// Writable copy, always a distinct buffer.
export function copyFloat64(values) {
    const src = asFloat64(values);
    const out = new Float64Array(src.length);
    out.set(src);
    return out;
}

// Linearly interpolated quantile over an ascending array. Kept expression-level
// identical to the original `_quantileSorted` (including the `undefined` branch
// and the `+ rest * (next - base)` form) so results stay bit-for-bit equal.
export function quantileSorted(sorted, p, length = sorted.length) {
    if (!length) return NaN;
    const pos = (length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = base + 1 < length ? sorted[base + 1] : undefined;
    return next === undefined ? sorted[base] : sorted[base] + rest * (next - sorted[base]);
}

export function zeroMadTolerance(median) {
    return Math.max(Number.EPSILON * 32 * Math.max(1, Math.abs(Number(median) || 0)), 1e-12);
}

export function positiveNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Ten levels at first; 11 to 20 were added for signals the moving median of
// 51 samples cannot see a glitch on — a swing whose local spread is wider than
// the glitch (a pendulum read every 20 ms). Levels 1–10 are unchanged, so a
// definition saved with one of them gives the same rows.
export const SENSITIVITY_MAX = 20;

export function normalizeSensitivity(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(1, Math.min(SENSITIVITY_MAX, Math.round(n))) : 6;
}

export function normalizeMovingAverageWindow(value, maxLength = Infinity) {
    let n = Math.round(Number(value));
    if (!Number.isFinite(n)) n = 21;
    const max = Number.isFinite(maxLength) ? Math.max(2, Math.round(maxLength)) : Number.MAX_SAFE_INTEGER;
    return Math.max(2, Math.min(max, n));
}

export function spikeParamsFromSensitivity(sensitivity) {
    const level = normalizeSensitivity(sensitivity);
    const maxRuns = [1, 2, 3, 4, 5, 6, 8, 10, 13, 16];
    if (level <= 10) {
        return {
            window: 51,
            threshold: Math.max(4, 12 - level),
            maxRun: maxRuns[level - 1],
        };
    }
    // Past 10 the window narrows and the threshold falls: a narrower window
    // follows a fast signal, so its median stays on the curve and its spread
    // stays small next to a glitch. The run a window can judge (it needs
    // samples on both sides) shrinks with it.
    const [window, threshold] = HIGH_SENSITIVITY_LEVELS[level - 11];
    return { window, threshold, maxRun: Math.min(16, Math.max(1, Math.floor(Math.floor(window / 2) / 2))) };
}

// [window, threshold] for sensitivities 11 to 20.
const HIGH_SENSITIVITY_LEVELS = [
    [41, 4], [31, 3.5], [25, 3.5], [21, 3], [17, 3],
    [15, 2.5], [13, 2.5], [11, 2], [9, 2], [9, 1.5],
];

export const DERIVATIVE_METHODS = new Set(['centered', 'forward', 'backward', 'difference']);
export const INTEGRAL_METHODS = new Set(['trapezoidal', 'rectangular']);
// The cumulative Data Tools integral also offers 'sum': a plain running sum Σy
// with no ×Δt, the counterpart of the derivative's 'difference'. It is kept out
// of INTEGRAL_METHODS on purpose — the definite integral (an energy, an area)
// has no meaning for a sum that ignores time.
export const CUMULATIVE_INTEGRAL_METHODS = new Set([...INTEGRAL_METHODS, 'sum']);

// What the integral does with a hole — a run of non-finite values, or a stretch
// of time the file has no rows for. Each policy states a different CLAIM about
// the missing span, and the arithmetic follows from the claim:
//
//   zero        "the signal was absent, it contributed nothing" — the segment
//               adds 0, so the cumulative curve plateaus (visible) and every
//               later value is short by the true area.
//   interpolate "the signal varied linearly across the hole" — values are
//               bridged and integrated normally. The only policy with no
//               visual tell, which is how the original behaviour hid.
//   propagate   "unknown" — and if the increment is unknown then so is every
//               cumulative value after it, so the output is NaN from the hole
//               to the end. Marking only the hole would claim ignorance for the
//               span and knowledge for the offset, which is not consistent.
export const INTEGRAL_GAP_POLICIES = new Set(['zero', 'interpolate', 'propagate']);

// Time context as the kernels want it: a Float64Array (or null) plus the kind
// flag that decides whether a delta is seconds, milliseconds or a step count.
export function normalizeTimeContext(time) {
    if (!time) return { values: null, kind: 'index' };
    return {
        values: time.values ? asFloat64(time.values) : null,
        kind: time.kind === 'datetime' ? 'datetime' : (time.kind === 'index' ? 'index' : 'numeric'),
    };
}

export function timeDelta(time, a, b) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return NaN;
    if (time.kind === 'index' || !time.values) return b - a;
    const t0 = time.values[a];
    const t1 = time.values[b];
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) return NaN;
    const delta = t1 - t0;
    return time.kind === 'datetime' ? delta / 1000 : delta;
}
