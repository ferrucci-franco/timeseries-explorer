// The signals the "Create data" page offers: each card is a small form that
// writes a formula.
//
// A card is data — its controls, their ranges, its presets — and one function,
// `formula(values, context)`, which gives the formula the controls stand for.
// The formula is an ordinary formula of the engine over the dataset's time
// axis (`time`, elapsed seconds), so what a card makes is a derived variable
// like any other: visible, editable, saved with the view.
//
// No DOM here and no translations: labels are i18n keys, resolved by the page
// (src/app/methods/create-data-methods.js). `scripts/test-generator.mjs` runs
// every card and every preset through the engine.

import { GENERATED_TIME_NAME, generateSignals } from './generate.js';
import { normalizeAxis } from './axis.js';

/** A number as a formula writes it: at most 6 significant digits, no noise. */
export function formulaNumber(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return '0';
    if (v === 0) return '0';
    const rounded = Number(v.toPrecision(6));
    const abs = Math.abs(rounded);
    if (abs >= 1e-4 && abs < 1e9) {
        // Plain digits, never an exponent, for the sizes people type.
        let text = rounded.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
        if (text === '-0') text = '0';
        return text;
    }
    return String(rounded).replace('e+', 'e');
}
const n = formulaNumber;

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

// The time since the start of the dataset: `time`, or `(time - start)`.
function elapsed(axis) {
    const start = normalizeAxis(axis).start;
    if (!start) return GENERATED_TIME_NAME;
    return start > 0 ? `(${GENERATED_TIME_NAME} - ${n(start)})` : `(${GENERATED_TIME_NAME} + ${n(-start)})`;
}

// The "Add noise" every deterministic card shares.
function withNoise(expression, values) {
    const sigma = Number(values.noise) || 0;
    return sigma > 0 ? `${expression} + ${n(sigma)} * randn()` : expression;
}

const FREQUENCY = { unit: 'Hz', min: 0.1, max: 20000, scale: 'log', digits: 3 };
const AMPLITUDE = { unit: '', min: 0, max: 10, step: 0.1, digits: 3 };
const NOISE = { id: 'noise', label: 'createDataAddNoise', unit: 'σ', min: 0, max: 2, step: 0.05, digits: 3, default: 0, shared: true };
const durationOf = (axis) => normalizeAxis(axis).duration;

export const SIGNAL_CARDS = [
    {
        id: 'sine',
        label: 'createDataCardSine',
        name: 'sine',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            { id: 'frequency', label: 'createDataFrequency', ...FREQUENCY, default: 50 },
            { id: 'phase', label: 'createDataPhase', unit: '°', min: -180, max: 180, step: 5, digits: 4, default: 0 },
            { id: 'offset', label: 'createDataOffset', unit: '', min: -10, max: 10, step: 0.1, digits: 3, default: 0 },
            NOISE,
        ],
        zoomPeriods: v => v.frequency,
        formula(v, { axis }) {
            const phase = v.phase ? (v.phase > 0 ? ` + ${n(v.phase)}*pi/180` : ` - ${n(-v.phase)}*pi/180`) : '';
            return withNoise(plus(scaled(v.amplitude, `sin(2*pi*${n(v.frequency)}*${elapsed(axis)}${phase})`), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetSine50', values: { amplitude: 1, frequency: 50 } },
            { label: 'createDataPresetSine50Noise', values: { amplitude: 1, frequency: 50, noise: 0.2 } },
            { label: 'createDataPresetSine1k', values: { amplitude: 1, frequency: 1000 }, axis: { duration: 0.1, rate: 44100 } },
            { label: 'createDataPresetSineOffset', values: { amplitude: 2, frequency: 5, offset: 3 } },
        ],
    },
    {
        id: 'tones',
        label: 'createDataCardTones',
        name: 'tones',
        params: [
            { id: 'f1', label: 'createDataTone1Frequency', ...FREQUENCY, default: 50, group: 0 },
            { id: 'a1', label: 'createDataTone1Amplitude', ...AMPLITUDE, default: 1, group: 0 },
            { id: 'f2', label: 'createDataTone2Frequency', ...FREQUENCY, default: 120, group: 1 },
            { id: 'a2', label: 'createDataTone2Amplitude', ...AMPLITUDE, default: 0.5, group: 1 },
            { id: 'f3', label: 'createDataTone3Frequency', ...FREQUENCY, default: 300, group: 2 },
            { id: 'a3', label: 'createDataTone3Amplitude', ...AMPLITUDE, default: 0, group: 2 },
            NOISE,
        ],
        zoomPeriods: v => Math.min(...[[v.f1, v.a1], [v.f2, v.a2], [v.f3, v.a3]].filter(([, a]) => a > 0).map(([f]) => f)),
        formula(v, { axis }) {
            const t = elapsed(axis);
            const terms = [[v.f1, v.a1], [v.f2, v.a2], [v.f3, v.a3]]
                .filter(([, amplitude]) => amplitude > 0)
                .map(([frequency, amplitude]) => scaled(amplitude, `sin(2*pi*${n(frequency)}*${t})`));
            return withNoise(terms.length ? terms.join(' + ') : `0 * ${t}`, v);
        },
        presets: [
            { label: 'createDataPresetTonesTwo', values: { f1: 50, a1: 1, f2: 120, a2: 0.5, a3: 0 } },
            { label: 'createDataPresetTonesHarmonics', values: { f1: 50, a1: 1, f2: 150, a2: 0.33, f3: 250, a3: 0.2 } },
            { label: 'createDataPresetTonesBeat', values: { f1: 440, a1: 1, f2: 444, a2: 1, a3: 0 }, axis: { duration: 1, rate: 8000 } },
            { label: 'createDataPresetTonesNoise', values: { f1: 50, a1: 1, f2: 120, a2: 0.5, a3: 0, noise: 0.5 } },
        ],
    },
    {
        id: 'square',
        label: 'createDataCardSquare',
        name: 'square',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            { id: 'frequency', label: 'createDataFrequency', ...FREQUENCY, default: 50 },
            { id: 'duty', label: 'createDataDuty', unit: '%', min: 1, max: 99, step: 1, digits: 3, default: 50 },
            NOISE,
        ],
        zoomPeriods: v => v.frequency,
        formula(v, { axis }) {
            const wave = `2 * step(${n(v.duty / 100)} - mod(${n(v.frequency)}*${elapsed(axis)}, 1)) - 1`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetSquare50', values: { amplitude: 1, frequency: 50, duty: 50 } },
            { label: 'createDataPresetSquareDuty25', values: { amplitude: 1, frequency: 50, duty: 25 } },
            { label: 'createDataPresetSquare5Noise', values: { amplitude: 1, frequency: 5, duty: 50, noise: 0.1 } },
        ],
    },
    {
        id: 'triangle',
        label: 'createDataCardTriangle',
        name: 'triangle',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            { id: 'frequency', label: 'createDataFrequency', ...FREQUENCY, default: 50 },
            NOISE,
        ],
        zoomPeriods: v => v.frequency,
        formula(v, { axis }) {
            const wave = `1 - 4 * abs(mod(${n(v.frequency)}*${elapsed(axis)} + 0.25, 1) - 0.5)`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetTriangle50', values: { amplitude: 1, frequency: 50 } },
            { label: 'createDataPresetTriangle5', values: { amplitude: 2, frequency: 5 } },
            { label: 'createDataPresetTriangleNoise', values: { amplitude: 1, frequency: 10, noise: 0.1 } },
        ],
    },
    {
        id: 'sawtooth',
        label: 'createDataCardSawtooth',
        name: 'sawtooth',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            { id: 'frequency', label: 'createDataFrequency', ...FREQUENCY, default: 50 },
            NOISE,
        ],
        zoomPeriods: v => v.frequency,
        formula(v, { axis }) {
            const wave = `2 * mod(${n(v.frequency)}*${elapsed(axis)}, 1) - 1`;
            return withNoise(v.amplitude === 1 ? wave : scaled(v.amplitude, wave, { atomic: false }), v);
        },
        presets: [
            { label: 'createDataPresetSawtooth50', values: { amplitude: 1, frequency: 50 } },
            { label: 'createDataPresetSawtooth10', values: { amplitude: 1, frequency: 10 } },
        ],
    },
    {
        id: 'step',
        label: 'createDataCardStep',
        name: 'step',
        params: [
            { id: 'amplitude', label: 'createDataStepHeight', unit: '', min: -10, max: 10, step: 0.1, digits: 3, default: 1 },
            { id: 'at', label: 'createDataStepTime', unit: 's', min: 0, max: durationOf, steps: 200, digits: 3, default: axis => Number((durationOf(axis) * 0.2).toPrecision(3)) },
            { id: 'offset', label: 'createDataOffset', unit: '', min: -10, max: 10, step: 0.1, digits: 3, default: 0 },
            NOISE,
        ],
        formula(v, { axis }) {
            const t = elapsed(axis);
            const edge = v.at ? `step(${t} - ${n(v.at)})` : `step(${t})`;
            return withNoise(plus(scaled(v.amplitude, edge), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetStepUnit', values: { amplitude: 1, offset: 0 } },
            { label: 'createDataPresetStepNoise', values: { amplitude: 1, offset: 0, noise: 0.1 } },
            { label: 'createDataPresetStepDown', values: { amplitude: -2, offset: 2 } },
        ],
    },
    {
        id: 'ramp',
        label: 'createDataCardRamp',
        name: 'ramp',
        params: [
            { id: 'slope', label: 'createDataSlope', unit: '/s', min: -10, max: 10, step: 0.1, digits: 3, default: 1 },
            { id: 'at', label: 'createDataRampStart', unit: 's', min: 0, max: durationOf, steps: 200, digits: 3, default: 0 },
            { id: 'offset', label: 'createDataOffset', unit: '', min: -10, max: 10, step: 0.1, digits: 3, default: 0 },
            NOISE,
        ],
        formula(v, { axis }) {
            const t = elapsed(axis);
            const rising = v.at ? `max(${t} - ${n(v.at)}, 0)` : t;
            return withNoise(plus(scaled(v.slope, rising), v.offset), v);
        },
        presets: [
            { label: 'createDataPresetRamp', values: { slope: 1, at: 0, offset: 0 } },
            { label: 'createDataPresetRampDelayed', values: { slope: 2, at: axis => Number((durationOf(axis) * 0.3).toPrecision(3)), offset: 0 } },
            { label: 'createDataPresetRampNoise', values: { slope: 1, at: 0, offset: 0, noise: 0.05 } },
        ],
    },
    {
        id: 'chirp',
        label: 'createDataCardChirp',
        name: 'chirp',
        params: [
            { id: 'amplitude', label: 'createDataAmplitude', ...AMPLITUDE, default: 1 },
            { id: 'f0', label: 'createDataStartFrequency', ...FREQUENCY, default: 5 },
            { id: 'f1', label: 'createDataEndFrequency', ...FREQUENCY, default: 100 },
            NOISE,
        ],
        // The frequency goes from f0 to f1 over the dataset's duration, so the
        // phase is 2π·(f0·t + (f1 − f0)/(2T)·t²): the formula depends on the
        // duration, and is written again when the duration changes.
        formula(v, { axis }) {
            const t = elapsed(axis);
            const rate = (v.f1 - v.f0) / (2 * durationOf(axis));
            const sweep = rate ? (rate > 0 ? ` + ${n(rate)}*${t}^2` : ` - ${n(-rate)}*${t}^2`) : '';
            return withNoise(scaled(v.amplitude, `sin(2*pi*(${n(v.f0)}*${t}${sweep}))`), v);
        },
        presets: [
            { label: 'createDataPresetChirpUp', values: { amplitude: 1, f0: 5, f1: 100 } },
            { label: 'createDataPresetChirpDown', values: { amplitude: 1, f0: 100, f1: 5 } },
            { label: 'createDataPresetChirpAudio', values: { amplitude: 1, f0: 100, f1: 4000 }, axis: { duration: 1, rate: 16000 } },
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
            { id: 'level', label: 'createDataNoiseLevel', unit: '', min: 0, max: 10, step: 0.1, digits: 3, default: 1 },
            { id: 'offset', label: 'createDataOffset', unit: '', min: -10, max: 10, step: 0.1, digits: 3, default: 0 },
        ],
        formula(v) {
            const noise = v.kind === 'uniform'
                ? scaled(v.level, '2*rand() - 1', { atomic: false })
                : scaled(v.level, 'randn()');
            return plus(v.kind === 'uniform' && v.level === 1 && v.offset ? `(${noise})` : noise, v.offset);
        },
        presets: [
            { label: 'createDataPresetNoiseGaussian', values: { kind: 'gaussian', level: 1, offset: 0 } },
            { label: 'createDataPresetNoiseUniform', values: { kind: 'uniform', level: 1, offset: 0 } },
            { label: 'createDataPresetNoiseSmall', values: { kind: 'gaussian', level: 0.1, offset: 0 } },
        ],
    },
    {
        id: 'walk',
        label: 'createDataCardWalk',
        name: 'walk',
        params: [
            { id: 'stepSize', label: 'createDataWalkStep', unit: '', min: 0, max: 5, step: 0.05, digits: 3, default: 1 },
            { id: 'drift', label: 'createDataWalkDrift', unit: '', min: -1, max: 1, step: 0.01, digits: 3, default: 0 },
        ],
        formula(v) {
            const stepText = v.drift
                ? `cumsum(${plus(scaled(v.stepSize, 'randn()'), v.drift)})`
                : scaled(v.stepSize, 'cumsum(randn())');
            return stepText;
        },
        presets: [
            { label: 'createDataPresetWalk', values: { stepSize: 1, drift: 0 } },
            { label: 'createDataPresetWalkSmall', values: { stepSize: 0.1, drift: 0 } },
            { label: 'createDataPresetWalkDrift', values: { stepSize: 1, drift: 0.1 } },
        ],
    },
    {
        // No controls: the formula line is the form.
        id: 'custom',
        label: 'createDataCardCustom',
        name: 'signal',
        params: [],
        custom: true,
        formula: () => 'sin(2*pi*5*time) * sin(2*pi*50*time)',
        presets: [
            { label: 'createDataPresetCustomAm', formula: 'sin(2*pi*5*time) * sin(2*pi*50*time)' },
            { label: 'createDataPresetCustomDamped', formula: 'e^(-4*time) * sin(2*pi*20*time)' },
            { label: 'createDataPresetCustomRectified', formula: 'abs(sin(2*pi*50*time))' },
            { label: 'createDataPresetCustomClipped', formula: 'min(max(1.5 * sin(2*pi*50*time), -1), 1)' },
        ],
    },
];

export const SIGNAL_CARD_IDS = SIGNAL_CARDS.map(card => card.id);

export function signalCard(id) {
    return SIGNAL_CARDS.find(card => card.id === id) || null;
}

const resolve = (value, axis) => (typeof value === 'function' ? value(axis) : value);

/** A parameter's range for this axis, as numbers. */
export function paramRange(param, axis) {
    const min = resolve(param.min, axis);
    const max = resolve(param.max, axis);
    const step = param.steps ? (max - min) / param.steps : param.step;
    return { min, max, step };
}

/** The values a card opens with. */
export function defaultValues(card, axis) {
    const values = {};
    for (const param of card?.params || []) values[param.id] = resolve(param.default, axis);
    return values;
}

/** A preset's values over the card's defaults, for this axis. */
export function presetValues(card, preset, axis) {
    const values = defaultValues(card, axis);
    for (const [id, value] of Object.entries(preset?.values || {})) values[id] = resolve(value, axis);
    return values;
}

/** The formula a card's controls stand for. */
export function signalFormula(cardId, values, axis) {
    const card = signalCard(cardId);
    if (!card) throw new Error(`Unknown signal "${cardId}".`);
    return card.formula({ ...defaultValues(card, axis), ...(values || {}) }, { axis: normalizeAxis(axis) });
}

/**
 * How long a close-up of the signal should be, in samples: four periods of
 * its slowest frequency where it has one, else the first few hundred samples.
 */
export function zoomSamples(cardId, values, axis) {
    const a = normalizeAxis(axis);
    const total = Math.max(2, Math.round(a.duration * a.rate));
    const card = signalCard(cardId);
    const frequency = card?.zoomPeriods ? Number(card.zoomPeriods({ ...defaultValues(card, a), ...(values || {}) })) : NaN;
    let samples = Number.isFinite(frequency) && frequency > 0 ? Math.round((4 / frequency) * a.rate) : 400;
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

/** A frequency above half the sample rate folds back: the card says so. */
export function aliasedFrequencies(cardId, values, axis) {
    const card = signalCard(cardId);
    const nyquist = normalizeAxis(axis).rate / 2;
    const out = [];
    for (const param of card?.params || []) {
        if (param.unit !== 'Hz') continue;
        // A tone of amplitude zero is not in the signal.
        const amplitudeId = param.id.replace(/^f/, 'a');
        if (card.id === 'tones' && !(Number(values?.[amplitudeId]) > 0)) continue;
        const f = Number(values?.[param.id]);
        if (f > nyquist) out.push(f);
    }
    return out;
}

// ─── The drawing on each card ───────────────────────────────────────────────
// Not a picture of the shape: the shape, computed by the engine from the
// card's own formula over one second, at settings chosen to read well small.

const CARD_ART = {
    sine: { values: { frequency: 2 } },
    tones: { values: { f1: 2, a1: 1, f2: 7, a2: 0.5, a3: 0 } },
    square: { values: { frequency: 3 } },
    triangle: { values: { frequency: 3 } },
    sawtooth: { values: { frequency: 3 } },
    step: { values: { at: 0.4 } },
    ramp: { values: { at: 0.25 } },
    chirp: { values: { f0: 1, f1: 12 } },
    noise: { values: {}, rate: 60 },
    walk: { values: {}, rate: 90 },
    custom: { formula: 'sin(2*pi*1*time) * sin(2*pi*9*time)' },
};

/**
 * The path of a card's drawing in a `width` × `height` box.
 * @returns {string} the `d` of an SVG path
 */
export function cardArtPath(cardId, width = 96, height = 56, pad = 7) {
    const art = CARD_ART[cardId] || {};
    const axis = { kind: 'seconds', start: 0, duration: 1, rate: art.rate || 160 };
    const formula = art.formula || signalFormula(cardId, art.values, axis);
    const { values, stats } = generateSignals({ axis, signals: [{ formula, seed: 11 }] }).signals[0];
    const span = stats.max - stats.min || 1;
    let d = '';
    for (let i = 0; i < values.length; i++) {
        const x = pad + (i / (values.length - 1)) * (width - 2 * pad);
        const y = pad + (1 - (values[i] - stats.min) / span) * (height - 2 * pad);
        d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
}
