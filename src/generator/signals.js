// The signals the "Create data" page offers: each card is a small form that
// writes a formula.
//
// A card is data — its controls, their ranges, its presets — and one function,
// `formula(values, context)`, which gives the formula the controls stand for.
// The formula is an ordinary formula of the engine over `t`, the seconds since
// the start of the dataset (src/generator/axis.js), so what a card makes is a
// derived variable like any other: visible, editable, saved with the view.
//
// A control is one of:
//   · a number with a slider                       (the default)
//   · `type: 'choice'`                             a few named options
//   · `type: 'pair'`                               a rhythm: period | frequency
//     (src/generator/rhythm.js); its value is `{ mode, value, unit }`
//   · `type: 'time'`                               a length of time,
//     `{ value, unit }`
// A default may depend on the axis (a function of it), and a rhythm's default
// is given per axis kind: 50 Hz means something on a second of samples, one
// day on a week of them.
//
// No DOM here and no translations: labels are i18n keys, resolved by the page
// (src/app/methods/create-data-methods.js). `scripts/test-generator.mjs` runs
// every card and every preset through the engine, on the three axis kinds.

import { generateSignals } from './generate.js';
import { axisRate, normalizeAxis } from './axis.js';
import { formulaNumber } from './numbers.js';
import {
    DURATION_UNITS_BY_KIND, amountSeconds, cyclesExpression, normalizePair, pairHz, rhythmFor, secondsAsAmount,
    sinceExpression, timeProduct,
} from './rhythm.js';

export { formulaNumber };
const n = formulaNumber;
const T = 't';

// `amp * body`, without a factor of one. `body` is a call or is bracketed.
function scaled(amplitude, body, { atomic = true } = {}) {
    if (amplitude === 1) return body;
    if (amplitude === -1) return `-${atomic ? body : `(${body})`}`;
    return `${n(amplitude)} * ${atomic ? body : `(${body})`}`;
}

function plus(expression, value) {
    if (!value) return expression;
    return value > 0 ? `${expression} + ${n(value)}` : `${expression} - ${n(-value)}`;
}

// The "Add noise" every deterministic card shares.
function withNoise(expression, values) {
    const sigma = Number(values.noise) || 0;
    return sigma > 0 ? `${expression} + ${n(sigma)} * randn()` : expression;
}

const hz = (value, unit = 'Hz') => ({ mode: 'frequency', value, unit });
const every = (value, unit) => ({ mode: 'period', value, unit });
// A rhythm's default on each kind of axis.
const rhythm = (seconds, duration, calendar) => ({ seconds, duration, calendar });

const AMPLITUDE = { unit: '', min: 0, max: 10, step: 0.1 };
const NOISE = { id: 'noise', label: 'createDataAddNoise', unit: 'σ', min: 0, max: 2, step: 0.05, default: 0, shared: true };
const OFFSET = { id: 'offset', label: 'createDataOffset', unit: '', min: -10, max: 10, step: 0.1, default: 0 };
// A rhythm is labelled by the side that is typed: `labelPeriod` while it is
// a period.
const FREQUENCY = { id: 'frequency', label: 'createDataFrequency', labelPeriod: 'createDataPeriod', type: 'pair', default: rhythm(hz(50), every(1, 'min'), every(1, 'day')) };
const durationOf = axis => normalizeAxis(axis).duration;
// A fifth of the window, in a unit the axis kind reads in.
const windowShare = share => (axis) => {
    const a = normalizeAxis(axis);
    const amount = secondsAsAmount(a.duration * share, DURATION_UNITS_BY_KIND[a.kind]);
    return { value: Number(amount.value.toPrecision(3)), unit: amount.unit };
};

const ALL_KINDS = ['seconds', 'duration', 'calendar'];
// A PWM period is read from its samples: below this many a period, the duty
// is resolved in steps of more than 5 % and the pulses look uneven.
export const PWM_SAMPLES_PER_PERIOD = 20;
const SLOW_KINDS = ['duration', 'calendar'];

export const SIGNAL_CARDS = [
    {
        id: 'sine',
        label: 'createDataCardSine',
        name: 'sine',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            FREQUENCY,
            { id: 'phase', label: 'createDataPhase', unit: '°', min: -180, max: 180, step: 5, default: 0, delayOf: 'frequency' },
            OFFSET,
            NOISE,
        ],
        formula(v) {
            const phase = v.phase ? (v.phase > 0 ? ` + ${n(v.phase)}*pi/180` : ` - ${n(-v.phase)}*pi/180`) : '';
            return withNoise(plus(scaled(v.amplitude, `sin(2*pi*${cyclesExpression(v.frequency)}${phase})`), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetSine50', values: { amplitude: 1, frequency: hz(50) } },
            { label: 'createDataPresetSine50Noise', values: { amplitude: 1, frequency: hz(50), noise: 0.2 } },
            { label: 'createDataPresetSine1k', values: { amplitude: 1, frequency: hz(1, 'kHz') }, axis: { duration: 0.1, rate: 44100 } },
            { label: 'createDataPresetSineOffset', values: { amplitude: 2, frequency: hz(5), offset: 3 } },
            { label: 'createDataPresetDaily', kinds: ['calendar'], values: { amplitude: 1, frequency: every(1, 'day') } },
            { label: 'createDataPresetDailyNoise', kinds: ['calendar'], values: { amplitude: 1, frequency: every(1, 'day'), noise: 0.2 } },
            { label: 'createDataPresetWeekly', kinds: ['calendar'], values: { amplitude: 1, frequency: every(1, 'week') }, axis: { duration: 28 * 86400, step: 3600 } },
            { label: 'createDataPresetMinute', kinds: ['duration'], values: { amplitude: 1, frequency: every(1, 'min') } },
            { label: 'createDataPresetMinuteNoise', kinds: ['duration'], values: { amplitude: 1, frequency: every(1, 'min'), noise: 0.2 } },
        ],
    },
    {
        id: 'tones',
        label: 'createDataCardTones',
        name: 'tones',
        params: [
            { id: 'f1', label: 'createDataTone1Frequency', labelPeriod: 'createDataTone1Period', type: 'pair', default: rhythm(hz(50), every(1, 'min'), every(1, 'day')), amplitude: 'a1' },
            { id: 'a1', label: 'createDataTone1Amplitude', ...AMPLITUDE, default: 1 },
            { id: 'f2', label: 'createDataTone2Frequency', labelPeriod: 'createDataTone2Period', type: 'pair', default: rhythm(hz(120), every(20, 's'), every(12, 'h')), amplitude: 'a2' },
            { id: 'a2', label: 'createDataTone2Amplitude', ...AMPLITUDE, default: 0.5 },
            { id: 'f3', label: 'createDataTone3Frequency', labelPeriod: 'createDataTone3Period', type: 'pair', default: rhythm(hz(300), every(5, 'min'), every(1, 'week')), amplitude: 'a3' },
            { id: 'a3', label: 'createDataTone3Amplitude', ...AMPLITUDE, default: 0 },
            NOISE,
        ],
        formula(v) {
            const terms = [[v.f1, v.a1], [v.f2, v.a2], [v.f3, v.a3]]
                .filter(([, amplitude]) => amplitude > 0)
                .map(([frequency, amplitude]) => scaled(amplitude, `sin(2*pi*${cyclesExpression(frequency)})`));
            return withNoise(terms.length ? terms.join(' + ') : `0 * ${T}`, v);
        },
        presets: [
            { label: 'createDataPresetTonesTwo', values: { f1: hz(50), a1: 1, f2: hz(120), a2: 0.5, a3: 0 } },
            { label: 'createDataPresetTonesHarmonics', values: { f1: hz(50), a1: 1, f2: hz(150), a2: 0.33, f3: hz(250), a3: 0.2 } },
            { label: 'createDataPresetTonesBeat', values: { f1: hz(440), a1: 1, f2: hz(444), a2: 1, a3: 0 }, axis: { duration: 1, rate: 8000 } },
            { label: 'createDataPresetTonesNoise', values: { f1: hz(50), a1: 1, f2: hz(120), a2: 0.5, a3: 0, noise: 0.5 } },
            { label: 'createDataPresetDayHalfDay', kinds: ['calendar'], values: { f1: every(1, 'day'), a1: 1, f2: every(12, 'h'), a2: 0.5, a3: 0 } },
            { label: 'createDataPresetDayWeek', kinds: ['calendar'], values: { f1: every(1, 'day'), a1: 1, f2: every(12, 'h'), a2: 0, f3: every(1, 'week'), a3: 0.6 }, axis: { duration: 28 * 86400, step: 3600 } },
        ],
    },
    {
        id: 'square',
        label: 'createDataCardSquare',
        name: 'square',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            FREQUENCY,
            { id: 'duty', label: 'createDataDuty', unit: '%', min: 1, max: 99, step: 1, default: 50 },
            NOISE,
        ],
        formula(v) {
            // The periods begun, less the periods begun a duty ago: 1 for the
            // first `duty` of each period and 0 after it. Both edges are a
            // floor() of the cycles, so both land on their sample when the
            // frequency and the sampling have a whole ratio (floor() reads a
            // product a hair short of a whole number as that number,
            // src/expr/compile.js) — a test of mod(…) against the duty would
            // not: its two sides are fractions, and the hair is the size of
            // the cycle count. The edge sample belongs to what follows it: a
            // duty of 50 % over 20 samples is 10 up and 10 down.
            const cycles = cyclesExpression(v.frequency);
            const wave = `2 * (floor(${cycles}) - floor(${cycles} - ${n(v.duty / 100)})) - 1`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetSquare50', values: { amplitude: 1, frequency: hz(50), duty: 50 } },
            { label: 'createDataPresetSquareDuty25', values: { amplitude: 1, frequency: hz(50), duty: 25 } },
            { label: 'createDataPresetSquare5Noise', values: { amplitude: 1, frequency: hz(5), duty: 50, noise: 0.1 } },
            { label: 'createDataPresetDayNight', kinds: ['calendar'], values: { amplitude: 1, frequency: every(1, 'day'), duty: 50 } },
            { label: 'createDataPresetWorkingHours', kinds: ['calendar'], values: { amplitude: 1, frequency: every(1, 'day'), duty: 33 } },
        ],
    },
    {
        id: 'triangle',
        label: 'createDataCardTriangle',
        name: 'triangle',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            FREQUENCY,
            NOISE,
        ],
        formula(v) {
            const wave = `1 - 4 * abs(mod(${cyclesExpression(v.frequency)} + 0.25, 1) - 0.5)`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetTriangle50', values: { amplitude: 1, frequency: hz(50) } },
            { label: 'createDataPresetTriangle5', values: { amplitude: 2, frequency: hz(5) } },
            { label: 'createDataPresetTriangleNoise', values: { amplitude: 1, frequency: hz(10), noise: 0.1 } },
        ],
    },
    {
        id: 'sawtooth',
        label: 'createDataCardSawtooth',
        name: 'sawtooth',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            FREQUENCY,
            NOISE,
        ],
        formula(v) {
            const wave = `2 * mod(${cyclesExpression(v.frequency)}, 1) - 1`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetSawtooth50', values: { amplitude: 1, frequency: hz(50) } },
            { label: 'createDataPresetSawtooth10', values: { amplitude: 1, frequency: hz(10) } },
        ],
    },
    {
        id: 'step',
        label: 'createDataCardStep',
        name: 'step',
        params: [
            { id: 'amplitude', label: 'createDataStepHeight', unit: '', min: -10, max: 10, step: 0.1, default: 1 },
            { id: 'at', label: 'createDataStepTime', type: 'time', default: windowShare(0.2) },
            OFFSET,
            NOISE,
        ],
        formula(v) {
            return withNoise(plus(scaled(v.amplitude, `step(${sinceExpression(v.at)})`), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetStepUnit', kinds: ALL_KINDS, values: { amplitude: 1, offset: 0 } },
            { label: 'createDataPresetStepNoise', kinds: ALL_KINDS, values: { amplitude: 1, offset: 0, noise: 0.1 } },
            { label: 'createDataPresetStepDown', kinds: ALL_KINDS, values: { amplitude: -2, offset: 2 } },
        ],
    },
    {
        id: 'ramp',
        label: 'createDataCardRamp',
        name: 'ramp',
        params: [
            { id: 'amplitude', label: 'createDataStepHeight', unit: '', min: -10, max: 10, step: 0.1, default: 1 },
            // How long the ramp takes to reach its height: the whole window to
            // start with, so the same card reads well on a second of samples
            // and on a week of them.
            { id: 'rise', label: 'createDataRampRise', type: 'time', default: windowShare(1), positive: true },
            { id: 'at', label: 'createDataRampStart', type: 'time', default: () => ({ value: 0, unit: 's' }) },
            OFFSET,
            NOISE,
        ],
        formula(v) {
            const since = sinceExpression(v.at);
            const rising = since === T ? T : `max(${since}, 0)`;
            const seconds = amountSeconds(v.rise);
            const product = timeProduct(v.rise);
            const slope = seconds === 1 ? rising : `${rising}/${/[*/]/.test(product) ? `(${product})` : product}`;
            return withNoise(plus(scaled(v.amplitude, slope), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetRamp', kinds: ALL_KINDS, values: { offset: 0 } },
            { label: 'createDataPresetRampDelayed', kinds: ALL_KINDS, values: { amplitude: 2, at: windowShare(0.3), rise: windowShare(0.5), offset: 0 } },
            { label: 'createDataPresetRampNoise', kinds: ALL_KINDS, values: { offset: 0, noise: 0.05 } },
        ],
    },
    {
        id: 'chirp',
        label: 'createDataCardChirp',
        name: 'chirp',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            // Both ends follow one switch: a sweep is given in periods or in
            // frequencies, not one of each.
            { id: 'f0', label: 'createDataStartFrequency', labelPeriod: 'createDataStartPeriod', type: 'pair', link: 'f1', default: rhythm(hz(5), every(10, 'min'), every(2, 'day')) },
            { id: 'f1', label: 'createDataEndFrequency', labelPeriod: 'createDataEndPeriod', type: 'pair', link: 'f0', default: rhythm(hz(100), every(30, 's'), every(6, 'h')) },
            NOISE,
        ],
        // The frequency goes from f0 to f1 over the dataset's duration, so the
        // phase is 2π·(f0·t + (f1 − f0)/(2D)·t²): the formula depends on the
        // duration, and is written again when the duration changes.
        formula(v, { axis }) {
            const rate = (pairHz(v.f1) - pairHz(v.f0)) / (2 * durationOf(axis));
            const sweep = rate ? (rate > 0 ? ` + ${n(rate)}*${T}^2` : ` - ${n(-rate)}*${T}^2`) : '';
            return withNoise(scaled(v.amplitude, `sin(2*pi*(${cyclesExpression(v.f0)}${sweep}))`), v);
        },
        presets: [
            { label: 'createDataPresetChirpUp', values: { amplitude: 1, f0: hz(5), f1: hz(100) } },
            { label: 'createDataPresetChirpDown', values: { amplitude: 1, f0: hz(100), f1: hz(5) } },
            { label: 'createDataPresetChirpAudio', values: { amplitude: 1, f0: hz(100), f1: hz(4, 'kHz') }, axis: { duration: 1, rate: 16000 } },
        ],
    },
    {
        // Sine PWM (SPWM): a pulse train whose duty cycle follows a sine. The
        // carrier sets the pulses' rate, the duty their mean width, and the
        // modulation moves that width up and down by the deviation.
        id: 'spwm',
        label: 'createDataCardSpwm',
        name: 'pwm',
        // The defaults keep 20 samples a switching period on each kind's
        // default axis (50 Hz at 1 kHz); the quick starts bring their own,
        // faster sampling.
        params: [
            // Low level the bias, high level the bias plus the height: −1 and 1
            // by default, a mean of zero at a duty of 50 %.
            { id: 'amplitude', label: 'createDataPwmHigh', ...AMPLITUDE, default: 2 },
            { id: 'bias', label: 'createDataPwmBias', unit: '', min: -10, max: 10, step: 0.1, default: -1 },
            { id: 'carrier', label: 'createDataPwmCarrier', labelPeriod: 'createDataPwmCarrierPeriod', type: 'pair', default: rhythm(hz(50), every(1, 'min'), every(4, 'h')) },
            { id: 'duty', label: 'createDataPwmDuty', unit: '%', min: 0, max: 100, step: 1, default: 50 },
            { id: 'modulation', label: 'createDataPwmModulation', labelPeriod: 'createDataPwmModulationPeriod', type: 'pair', default: rhythm(hz(2), every(20, 'min'), every(2, 'day')) },
            { id: 'depth', label: 'createDataPwmDepth', unit: '%', min: 0, max: 50, step: 1, default: 40 },
            NOISE,
        ],
        formula(v) {
            // The duty d(t) = D + ΔD·sin(2π·fm·t), held inside 0…1 where the
            // two reach past it; then the square's edges, with d(t) for the
            // duty: 1 for the first d(t) of each carrier period, 0 after it.
            const base = v.duty / 100;
            const depth = v.depth / 100;
            let duty = depth > 0
                ? `${n(base)} + ${n(depth)}*sin(2*pi*${cyclesExpression(v.modulation)})`
                : n(base);
            if (base + depth > 1) duty = `min(${duty}, 1)`;
            if (base - depth < 0) duty = `max(${duty}, 0)`;
            const cycles = cyclesExpression(v.carrier);
            const pulse = `floor(${cycles}) - floor(${cycles} - (${duty}))`;
            const wave = v.amplitude === 1 ? pulse : scaled(v.amplitude, pulse, { atomic: false });
            return withNoise(plus(wave, Number(v.bias) || 0), v);
        },
        // What the sampling and the settings make of the pulses.
        notices(v, axis) {
            const out = [];
            const rate = axisRate(axis);
            const carrier = pairHz(v.carrier);
            const modulation = pairHz(v.modulation);
            const perPeriod = rate / carrier;
            if (perPeriod < PWM_SAMPLES_PER_PERIOD) {
                out.push({
                    key: 'createDataPwmFewSamples',
                    samples: perPeriod,
                    resolution: 100 / perPeriod,
                    suggestHz: carrier * PWM_SAMPLES_PER_PERIOD,
                });
            }
            if (Number(v.depth) > 0 && modulation * 10 > carrier) {
                out.push({ key: 'createDataPwmModulationFast', modulation, carrier });
            }
            if (Number(v.duty) + Number(v.depth) > 100 || Number(v.duty) - Number(v.depth) < 0) {
                out.push({ key: 'createDataPwmClipped' });
            }
            return out;
        },
        presets: [
            { label: 'createDataPresetSpwm', values: { amplitude: 2, bias: -1, carrier: hz(1, 'kHz'), duty: 50, modulation: hz(50), depth: 40 }, axis: { duration: 0.1, rate: 50000 } },
            { label: 'createDataPresetSpwmSlow', values: { amplitude: 2, bias: -1, carrier: hz(500), duty: 50, modulation: hz(5), depth: 45 }, axis: { duration: 1, rate: 20000 } },
        ],
    },
    {
        id: 'noise',
        label: 'createDataCardNoise',
        name: 'noise',
        params: [
            {
                id: 'kind', label: 'createDataNoiseKind', type: 'choice', default: 'gaussian',
                choices: [{ value: 'gaussian', label: 'createDataNoiseGaussian' }, { value: 'uniform', label: 'createDataNoiseUniform' }],
            },
            { id: 'level', label: 'createDataNoiseLevel', unit: '', min: 0, max: 10, step: 0.1, default: 1 },
            OFFSET,
        ],
        formula(v) {
            const noise = v.kind === 'uniform'
                ? scaled(v.level, '2*rand() - 1', { atomic: false })
                : scaled(v.level, 'randn()');
            return plus(v.kind === 'uniform' && v.level === 1 && v.offset ? `(${noise})` : noise, v.offset);
        },
        presets: [
            { label: 'createDataPresetNoiseGaussian', kinds: ALL_KINDS, values: { kind: 'gaussian', level: 1, offset: 0 } },
            { label: 'createDataPresetNoiseUniform', kinds: ALL_KINDS, values: { kind: 'uniform', level: 1, offset: 0 } },
            { label: 'createDataPresetNoiseSmall', kinds: ALL_KINDS, values: { kind: 'gaussian', level: 0.1, offset: 0 } },
        ],
    },
    {
        id: 'walk',
        label: 'createDataCardWalk',
        name: 'walk',
        params: [
            { id: 'stepSize', label: 'createDataWalkStep', unit: '', min: 0, max: 5, step: 0.05, default: 1 },
            { id: 'drift', label: 'createDataWalkDrift', unit: '', min: -1, max: 1, step: 0.01, default: 0 },
        ],
        formula(v) {
            return v.drift
                ? `cumsum(${plus(scaled(v.stepSize, 'randn()'), v.drift)})`
                : scaled(v.stepSize, 'cumsum(randn())');
        },
        presets: [
            { label: 'createDataPresetWalk', kinds: ALL_KINDS, values: { stepSize: 1, drift: 0 } },
            { label: 'createDataPresetWalkSmall', kinds: ALL_KINDS, values: { stepSize: 0.1, drift: 0 } },
            { label: 'createDataPresetWalkDrift', kinds: ALL_KINDS, values: { stepSize: 1, drift: 0.1 } },
        ],
    },
    {
        // No controls: the signal starts with its formula unlocked.
        id: 'custom',
        label: 'createDataCardCustom',
        name: 'signal',
        params: [],
        custom: true,
        formula: (_values, { axis } = {}) => (normalizeAxis(axis).kind === 'seconds'
            ? 'sin(2*pi*5*t) * sin(2*pi*50*t)'
            : (normalizeAxis(axis).kind === 'duration'
                ? 'sin(2*pi*t/60) * exp(-t/(20*60))'
                : 'sin(2*pi*t/(24*3600)) * (1 + 0.5*sin(2*pi*t/(7*24*3600)))')),
        presets: [
            { label: 'createDataPresetCustomAm', formula: 'sin(2*pi*5*t) * sin(2*pi*50*t)' },
            { label: 'createDataPresetCustomDamped', formula: 'exp(-4*t) * sin(2*pi*20*t)' },
            { label: 'createDataPresetCustomRectified', formula: 'abs(sin(2*pi*50*t))' },
            { label: 'createDataPresetCustomClipped', formula: 'min(max(1.5 * sin(2*pi*50*t), -1), 1)' },
            { label: 'createDataPresetCustomSeason', kinds: ['calendar'], formula: 'sin(2*pi*t/(24*3600)) * (1 + 0.5*sin(2*pi*t/(7*24*3600)))' },
            { label: 'createDataPresetCustomDamped', kinds: ['duration'], formula: 'sin(2*pi*t/60) * exp(-t/(20*60))' },
        ],
    },
];

export const SIGNAL_CARD_IDS = SIGNAL_CARDS.map(card => card.id);

export function signalCard(id) {
    return SIGNAL_CARDS.find(card => card.id === id) || null;
}

const resolve = (value, axis) => (typeof value === 'function' ? value(axis) : value);

/** A parameter's default on this axis: a rhythm's is given per axis kind. */
export function paramDefault(param, axis) {
    const a = normalizeAxis(axis);
    if (param.type === 'pair') return normalizePair(param.default?.[a.kind] || param.default?.seconds, { mode: rhythmFor(a.kind).mode, value: 1, unit: 'Hz' });
    const value = resolve(param.default, a);
    return value && typeof value === 'object' ? { ...value } : value;
}

/** A numeric parameter's range for this axis. */
export function paramRange(param, axis) {
    const min = resolve(param.min, axis);
    const max = resolve(param.max, axis);
    const step = param.steps ? (max - min) / param.steps : param.step;
    return { min, max, step };
}

/** The values a card opens with on this axis. */
export function defaultValues(card, axis) {
    const values = {};
    for (const param of card?.params || []) values[param.id] = paramDefault(param, axis);
    return values;
}

/** A preset's values over the card's defaults, for this axis. */
export function presetValues(card, preset, axis) {
    const values = defaultValues(card, axis);
    for (const [id, value] of Object.entries(preset?.values || {})) {
        const resolved = resolve(value, normalizeAxis(axis));
        values[id] = resolved && typeof resolved === 'object' ? { ...resolved } : resolved;
    }
    return values;
}

/** The presets a card offers on this kind of axis. */
export function presetsFor(card, kind) {
    return (card?.presets || []).filter(preset => (preset.kinds || ['seconds']).includes(kind));
}

/** A card's values with every one present and of the right shape. */
export function completeValues(card, values, axis) {
    const out = defaultValues(card, axis);
    for (const param of card?.params || []) {
        const given = values?.[param.id];
        if (given === undefined || given === null) continue;
        if (param.type === 'pair') out[param.id] = normalizePair(given, out[param.id]);
        else if (param.type === 'time') {
            const value = Math.max(0, Number(given.value) || 0);
            out[param.id] = param.positive && !(value > 0) ? out[param.id] : { value, unit: given.unit || out[param.id].unit };
        }
        else if (param.type === 'choice') out[param.id] = param.choices.some(choice => choice.value === given) ? given : out[param.id];
        else if (Number.isFinite(Number(given))) out[param.id] = Number(given);
    }
    return out;
}

/** The formula a card's controls stand for. */
export function signalFormula(cardId, values, axis) {
    const card = signalCard(cardId);
    if (!card) throw new Error(`Unknown signal "${cardId}".`);
    return card.formula(completeValues(card, values, axis), { axis: normalizeAxis(axis) });
}

/** The rhythms of a card that are in the signal, as [param, pair, Hz]. */
export function signalRhythms(cardId, values, axis) {
    const card = signalCard(cardId);
    const complete = completeValues(card, values, axis);
    return (card?.params || [])
        .filter(param => param.type === 'pair')
        // A tone of amplitude zero is not in the signal.
        .filter(param => !param.amplitude || Number(complete[param.amplitude]) > 0)
        .map(param => [param, complete[param.id], pairHz(complete[param.id])]);
}

/**
 * How long a close-up of the signal should be, in samples: four periods of
 * its slowest rhythm where it has one, else the first few hundred samples.
 */
export function zoomSamples(cardId, values, axis) {
    const a = normalizeAxis(axis);
    const rate = axisRate(a);
    const total = Math.max(2, Math.round(a.duration * rate));
    const slowest = Math.min(...signalRhythms(cardId, values, a).map(([, , frequency]) => frequency));
    let samples = Number.isFinite(slowest) && slowest > 0 ? Math.round((4 / slowest) * rate) : 400;
    // Never fewer than 24 samples (a tone near Nyquist would show three), never
    // more than a screen can separate, never more than there are.
    samples = Math.max(24, Math.min(4000, samples));
    return Math.min(total, samples);
}

/** `base`, or `base_2`, `base_3`… — the first name `taken` does not hold. */
export function uniqueSignalName(base, taken) {
    const names = new Set(taken || []);
    const clean = String(base || 'signal').trim() || 'signal';
    if (!names.has(clean)) return clean;
    for (let i = 2; ; i++) {
        const candidate = `${clean}_${i}`;
        if (!names.has(candidate)) return candidate;
    }
}

/** What a card says about its settings on this axis: [{ key, … }]. */
export function signalNotices(cardId, values, axis) {
    const card = signalCard(cardId);
    if (!card?.notices) return [];
    return card.notices(completeValues(card, values, axis), normalizeAxis(axis));
}

/** The frequencies of the signal above half the sampling frequency, in Hz. */
export function aliasedFrequencies(cardId, values, axis) {
    const nyquist = axisRate(axis) / 2;
    return signalRhythms(cardId, values, axis).map(([, , frequency]) => frequency).filter(frequency => frequency > nyquist * (1 + 1e-9));
}

/** How many periods of a rhythm fit in the dataset's duration. */
export function periodsInWindow(pair, axis) {
    return pairHz(pair) * normalizeAxis(axis).duration;
}

/** The delay a phase stands for, in seconds: 90° of a day is 6 h. */
export function phaseDelay(degrees, pair) {
    return (Number(degrees) / 360) / pairHz(pair);
}

/** What a signal's time control needs: the seconds an amount stands for. */
export { amountSeconds };

// ─── The drawing on each card ───────────────────────────────────────────────
// Not a picture of the shape: the shape, computed by the engine from the
// card's own formula over one second, at settings chosen to read well small.

const CARD_ART = {
    sine: { values: { frequency: hz(2) } },
    tones: { values: { f1: hz(2), a1: 1, f2: hz(7), a2: 0.5, a3: 0 } },
    square: { values: { frequency: hz(3) } },
    triangle: { values: { frequency: hz(3) } },
    sawtooth: { values: { frequency: hz(3) } },
    step: { values: { at: { value: 0.4, unit: 's' } } },
    ramp: { values: { at: { value: 0.25, unit: 's' }, rise: { value: 0.75, unit: 's' } } },
    chirp: { values: { f0: hz(1), f1: hz(12) } },
    spwm: { values: { carrier: hz(16), modulation: hz(1), depth: 40 }, rate: 400 },
    noise: { values: {}, rate: 60 },
    walk: { values: {}, rate: 90 },
    custom: { formula: 'sin(2*pi*1*t) * sin(2*pi*9*t)' },
};

/** The path of a series in a `width` × `height` box: the `d` of an SVG path. */
export function seriesPath(values, width = 96, height = 56, pad = 7) {
    let min = Infinity;
    let max = -Infinity;
    for (const v of values) {
        if (!(v === v) || v === Infinity || v === -Infinity) continue;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    if (min === Infinity) return '';
    const span = max - min || 1;
    const mid = max === min ? 0.5 : null;
    let d = '';
    let pen = false;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (!(v === v) || v === Infinity || v === -Infinity) { pen = false; continue; }
        const x = pad + (i / Math.max(1, values.length - 1)) * (width - 2 * pad);
        const y = pad + (mid ?? (1 - (v - min) / span)) * (height - 2 * pad);
        d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
        pen = true;
    }
    return d;
}

/** The path of a card's drawing. */
export function cardArtPath(cardId, width = 96, height = 56, pad = 7) {
    const art = CARD_ART[cardId] || {};
    const axis = { kind: 'seconds', start: 0, duration: 1, rate: art.rate || 160 };
    const formula = art.formula || signalFormula(cardId, art.values, axis);
    const { values } = generateSignals({ axis, signals: [{ formula, seed: 11 }] }).signals[0];
    return seriesPath(values, width, height, pad);
}
