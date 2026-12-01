// The data generator: the time axis, the signal cards and their formulas, and
// a generated dataset's whole life — created, added to, saved in a view as a
// recipe and made again to the same doubles.
//
//   node scripts/test-generator.mjs
import assert from 'node:assert/strict';
import Modal from '../src/ui/modal.js';
import { installDerivedMethods } from '../src/app/methods/derived-methods.js';
import { installResampleMethods } from '../src/app/methods/resample-methods.js';
import { installDerivedDatasetMethods } from '../src/app/methods/derived-dataset-methods.js';
import { installGeneratedDatasetMethods, normalizeGeneratedRecipe, GENERATED_FAMILIES } from '../src/app/methods/generated-dataset-methods.js';
import { installSessionMethods } from '../src/app/methods/session-methods.js';
import { axisIsElapsed, axisLength, axisRate, axisStepSeconds, buildAxis, buildElapsed, normalizeAxis, sameAxis } from '../src/generator/axis.js';
import {
    DURATION_UNITS_BY_KIND, RHYTHM_BY_KIND, TIME_UNITS, UNIT_LABELS, amountSeconds, cyclesExpression, flipPair, hzAsAmount, normalizePair, pairHz,
    pairSeconds, pairTwin, secondsAsAmount, sinceExpression, timeProduct,
} from '../src/generator/rhythm.js';
import { envelopeOf, generateSignals } from '../src/generator/generate.js';
import { GENERATED_LIMITS, GENERATE_INLINE_SAMPLES, datasetValues, generatedLimits } from '../src/generator/limits.js';
import {
    SIGNAL_CARDS, aliasedFrequencies, cardArtPath, completeValues, defaultValues, formulaNumber, paramRange,
    periodsInWindow, phaseDelay, presetValues, presetsFor, seriesPath, signalCard, signalFormula, signalNotices, signalRhythms,
    uniqueSignalName, zoomSamples,
} from '../src/generator/signals.js';
import { compileFormula } from '../src/expr/compile.js';
import { noiseSeries } from '../src/expr/noise.js';
import translations from '../src/i18n/translations.js';
import { hasHiddenTimeOperand } from '../src/expr/parse.js';

Modal.alert = async () => {};
Modal.confirm = async () => true;

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const equal = (a, b, message) => { assert.equal(a, b, message); checks++; };
const bitwise = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: row ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
    checks++;
};
const close = (actual, expected, tolerance, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!(Math.abs(actual[i] - expected[i]) <= tolerance)) assert.fail(`${label}: row ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
    checks++;
};

// ── The axis ────────────────────────────────────────────────────────────────
{
    const axis = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
    equal(axisLength(axis), 1000, 'one second at 1000 Hz is 1000 samples: the end is excluded');
    const time = buildAxis(axis);
    equal(time[0], 0); equal(time[999], 0.999); equal(time[500], 0.5);
    equal(axisStepSeconds(axis), 0.001); equal(axisRate(axis), 1000);
    bitwise(buildAxis(axis, { offset: 300, length: 50 }), time.slice(300, 350), 'a part of the axis is that part of the whole');
    bitwise(buildElapsed(axis), time, 't is the axis itself where the axis starts at zero and counts seconds');
    ok(axisIsElapsed(axis) && !axisIsElapsed({ ...axis, start: 5 }) && axisIsElapsed({ ...axis, kind: 'duration' }), 'when the axis is t');
    const shifted = buildAxis({ ...axis, start: 5 });
    equal(shifted[0], 5); equal(shifted[10], 5 + 10 / 1000);
    bitwise(buildElapsed({ ...axis, start: 5 }), time, 't counts from the start, wherever the axis starts');
    equal(axisLength({ kind: 'seconds', duration: 0.0001, rate: 10 }), 2, 'never fewer than two samples');
    ok(sameAxis(axis, { duration: 1, rate: 1000 }) && !sameAxis(axis, { ...axis, rate: 500 }) && !sameAxis(axis, { ...axis, start: 1 }), 'same axis');
    const defaults = normalizeAxis();
    ok(defaults.kind === 'seconds' && defaults.duration === 1 && defaults.rate === 1000 && defaults.start === 0 && defaults.step === undefined, 'the default axis');
    // A sampling given as a period: every sample a whole multiple of it.
    const slow = { kind: 'duration', start: 0, duration: 3 * 3600, step: 1800 };
    equal(axisLength(slow), 6, 'three hours every 30 min');
    assert.deepEqual(Array.from(buildAxis(slow)), [0, 1800, 3600, 5400, 7200, 9000]);
    equal(axisRate(slow), 1 / 1800); equal(axisStepSeconds(slow), 1800);
    ok(normalizeAxis(slow).rate === undefined && normalizeAxis({ ...slow, rate: 5 }).step === 1800, 'a period, when given, is what is kept');
    ok(!sameAxis(slow, { ...slow, kind: 'seconds' }), 'the kind is part of the axis: it is how time is shown');
    equal(axisLength({ kind: 'duration', duration: 5 * 365 * 86400, step: 60 }), 2628000, 'five years at one minute');
    equal(axisLength({ kind: 'seconds', duration: 2e-3, step: 1e-6 }), 2000, 'two milliseconds every microsecond');
    // A calendar axis: epoch milliseconds, UTC; t in seconds all the same.
    const calendar = { kind: 'calendar', start: Date.UTC(2025, 0, 1), step: 3600, duration: 2 * 86400 };
    equal(axisLength(calendar), 48, 'two days of hours');
    const hours = buildAxis(calendar);
    equal(hours[0], Date.UTC(2025, 0, 1)); equal(hours[47], Date.UTC(2025, 0, 2, 23));
    equal(buildElapsed(calendar)[47], 47 * 3600, 't of a calendar axis is in seconds');
    equal(axisStepSeconds(calendar), 3600);
    ok(!sameAxis(calendar, axis) && sameAxis(calendar, { ...calendar }), 'a calendar axis is not a seconds axis');
    equal(axisLength({ kind: 'calendar', start: 0, step: 60, duration: 5 * 365 * 86400 }), 2628000, 'five years of minutes');
    // Version 1 (PR #450) axes give the samples they gave.
    bitwise(buildAxis({ kind: 'seconds', start: 2, duration: 1, rate: 3 }), Float64Array.from([2, 2 + 1 / 3, 2 + 2 / 3]), 'a version-1 seconds axis');
    equal(buildAxis({ kind: 'calendar', start: 1000, step: 600, duration: 86400 })[7], 1000 + 7 * 600000, 'a version-1 calendar axis');
}

// ── Period and frequency: the pair ──────────────────────────────────────────
{
    const hz = (value, unit = 'Hz') => ({ mode: 'frequency', value, unit });
    const every = (value, unit) => ({ mode: 'period', value, unit });
    equal(pairHz(hz(50)), 50); equal(pairSeconds(hz(50)), 0.02); equal(pairHz(hz(2, 'kHz')), 2000);
    equal(pairSeconds(every(30, 'min')), 1800); equal(pairHz(every(1, 'day')), 1 / 86400); equal(pairSeconds(every(1, 'us')), 1e-6);
    equal(amountSeconds({ value: 2, unit: 'week' }), 1209600); equal(TIME_UNITS.year, 365 * 86400);
    // The read-only side, in a unit that reads well.
    assert.deepEqual(pairTwin(hz(50)), { value: 20, unit: 'ms' }, 'the period of 50 Hz');
    assert.deepEqual(pairTwin(hz(1, 'kHz')), { value: 1, unit: 'ms' });
    assert.deepEqual(pairTwin(hz(1, 'MHz')), { value: 1, unit: 'us' });
    assert.deepEqual(pairTwin(every(1, 'day')), { value: 11.5741, unit: 'uHz' }, 'the frequency of a day');
    assert.deepEqual(pairTwin(every(10, 'min')), { value: 1.66667, unit: 'mHz' });
    assert.deepEqual(pairTwin(every(20, 'ms')), { value: 50, unit: 'Hz' });
    assert.deepEqual(secondsAsAmount(21600), { value: 6, unit: 'h' }); assert.deepEqual(secondsAsAmount(90), { value: 1.5, unit: 'min' });
    assert.deepEqual(secondsAsAmount(86400 * 7), { value: 1, unit: 'week' }); assert.deepEqual(secondsAsAmount(1800, ['s', 'h']), { value: 1800, unit: 's' });
    assert.deepEqual(hzAsAmount(44100), { value: 44.1, unit: 'kHz' });
    // Switching side keeps the rhythm, in a unit the axis kind offers.
    assert.deepEqual(normalizePair(flipPair(hz(50), 'seconds')), every(20, 'ms'));
    assert.deepEqual(normalizePair(flipPair(every(1, 'day'), 'calendar')), { mode: 'frequency', value: 11.5741, unit: 'uHz' });
    assert.deepEqual(normalizePair(flipPair(every(1, 'min'), 'duration')), { mode: 'frequency', value: 16.6667, unit: 'mHz' });
    // A look at the other side and back is exactly where one started…
    assert.deepEqual(flipPair(flipPair(every(1, 'h'), 'calendar'), 'calendar'), every(1, 'h'), 'there and back: the same pair, not a rounded one');
    assert.deepEqual(flipPair(flipPair(hz(3), 'seconds'), 'seconds'), hz(3));
    // …unless the other side was edited: then that is what was typed.
    const edited = { ...flipPair(every(1, 'h'), 'calendar'), value: 300 };
    assert.deepEqual(normalizePair(flipPair(edited, 'calendar')), every(55.5556, 'min'));
    assert.deepEqual(secondsAsAmount(3599.99), { value: 0.999997, unit: 'h' }, 'a hair under an hour is read in hours');
    // In a formula: the way it was typed.
    equal(cyclesExpression(hz(50)), '50*t'); equal(cyclesExpression(hz(2, 'kHz')), '2000*t'); equal(cyclesExpression(hz(1, 'MHz')), '1000000*t');
    equal(cyclesExpression(every(1, 'day')), 't/(24*3600)'); equal(cyclesExpression(every(30, 'min')), 't/(30*60)');
    equal(cyclesExpression(every(1, 'week')), 't/(7*24*3600)'); equal(cyclesExpression(every(2, 'h')), 't/(2*3600)');
    equal(cyclesExpression(every(1, 'h')), 't/3600'); equal(cyclesExpression(every(1, 'min')), 't/60'); equal(cyclesExpression(every(1, 'year')), 't/(365*24*3600)');
    equal(cyclesExpression(every(20, 'ms')), 't/0.02'); equal(cyclesExpression(every(5, 's')), 't/5'); equal(cyclesExpression(every(1, 'us')), 't/1e-6');
    equal(timeProduct({ value: 1.5, unit: 'day' }), '1.5*24*3600');
    equal(sinceExpression({ value: 6, unit: 'h' }), 't - 6*3600'); equal(sinceExpression({ value: 0, unit: 's' }), 't'); equal(sinceExpression({ value: 0.2, unit: 's' }), 't - 0.2');
    // The products are the numbers they say.
    for (const pair of [every(1, 'day'), every(30, 'min'), every(1, 'week'), every(2.5, 'h'), every(1, 'year'), every(20, 'ms'), hz(50), hz(2, 'kHz')]) {
        const t = Float64Array.from([0, 1, 1234.5, 86400]);
        const got = compileFormula(cyclesExpression(pair), { t: { data: t } }, () => 'series').run({ t }, {}, t.length);
        close(got, t.map(value => value * pairHz(pair)), 1e-9 * Math.max(1, pairHz(pair) * 86400), `${cyclesExpression(pair)} counts the periods`);
    }
    // The defaults by axis kind: only the side typed and the units change.
    assert.deepEqual(RHYTHM_BY_KIND.seconds, { mode: 'frequency', period: ['us', 'ms', 's', 'min', 'h', 'day'], frequency: ['Hz', 'kHz', 'MHz'] });
    equal(RHYTHM_BY_KIND.duration.mode, 'period'); assert.deepEqual(RHYTHM_BY_KIND.duration.period, ['ms', 's', 'min', 'h', 'day']);
    equal(RHYTHM_BY_KIND.calendar.mode, 'period'); assert.deepEqual(RHYTHM_BY_KIND.calendar.period, ['s', 'min', 'h', 'day', 'week', 'year']);
    // A slow process may be wanted on a plain seconds axis: every kind reaches days.
    assert.deepEqual(DURATION_UNITS_BY_KIND, { seconds: ['ms', 's', 'min', 'h', 'day'], duration: ['s', 'min', 'h', 'day', 'week'], calendar: ['min', 'h', 'day', 'week', 'year'] });
    for (const kind of Object.keys(RHYTHM_BY_KIND)) for (const unit of [...RHYTHM_BY_KIND[kind].period, ...DURATION_UNITS_BY_KIND[kind]]) ok(TIME_UNITS[unit] > 0 && UNIT_LABELS[unit], `${kind}: ${unit} is a unit of time with a label`);
    assert.deepEqual(normalizePair({ mode: 'period', value: -1, unit: 'Hz' }, every(1, 'day')), every(1, 'day'), 'a pair that makes no sense is the fallback');
    checks += 24;
}

// ── Formula numbers ─────────────────────────────────────────────────────────
for (const [value, text] of [[1, '1'], [0.1, '0.1'], [50, '50'], [0.30000000000000004, '0.3'], [1 / 3, '0.333333'], [1000, '1000'],
    [44100, '44100'], [-2.5, '-2.5'], [0, '0'], [-0, '0'], [1e-7, '1e-7'], [1.65344e-6, '1.65344e-6'], [123456789, '123457000'], [47.5, '47.5'], [0.00015, '0.00015']]) {
    equal(formulaNumber(value), text, `formulaNumber(${value})`);
}

// ── The cards ───────────────────────────────────────────────────────────────
const AXIS = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
const WEEK = { kind: 'calendar', start: Date.UTC(2025, 0, 1), duration: 7 * 86400, step: 600 };
const HOUR = { kind: 'duration', start: 0, duration: 3600, step: 1 };
const TIME = buildAxis(AXIS);
const hz = (value, unit = 'Hz') => ({ mode: 'frequency', value, unit });
const every = (value, unit) => ({ mode: 'period', value, unit });
const evaluate = (formula, seed = 1, axis = AXIS) => generateSignals({ axis, signals: [{ formula, seed }] }).signals[0].values;
const formulaOf = (id, values, axis = AXIS) => signalFormula(id, values, axis);

// The formulas, as the page shows them: over t, written the way the value was given.
for (const [id, values, text, axis] of [
    ['sine', {}, 'sin(2*pi*50*t)'],
    ['sine', { amplitude: 1.5, frequency: hz(50), noise: 0.2 }, '1.5 * sin(2*pi*50*t) + 0.2 * randn()'],
    ['sine', { amplitude: 2, frequency: hz(5), phase: 30, offset: -1 }, '2 * sin(2*pi*5*t + 30*pi/180) - 1'],
    ['sine', { phase: -90 }, 'sin(2*pi*50*t - 90*pi/180)'],
    ['sine', { frequency: every(20, 'ms') }, 'sin(2*pi*t/0.02)'],
    ['sine', { frequency: hz(2, 'kHz') }, 'sin(2*pi*2000*t)'],
    ['sine', {}, 'sin(2*pi*t/(24*3600))', WEEK],
    ['sine', { frequency: every(12, 'h'), phase: 90, noise: 0.1 }, 'sin(2*pi*t/(12*3600) + 90*pi/180) + 0.1 * randn()', WEEK],
    ['sine', {}, 'sin(2*pi*t/60)', HOUR],
    ['tones', {}, 'sin(2*pi*50*t) + 0.5 * sin(2*pi*120*t)'],
    ['tones', { a1: 0, a2: 0, a3: 0 }, '0 * t'],
    ['tones', { a3: 0.2, noise: 0.5 }, 'sin(2*pi*50*t) + 0.5 * sin(2*pi*120*t) + 0.2 * sin(2*pi*300*t) + 0.5 * randn()'],
    ['tones', {}, 'sin(2*pi*t/(24*3600)) + 0.5 * sin(2*pi*t/(12*3600))', WEEK],
    ['square', {}, '2 * (floor(50*t) - floor(50*t - 0.5)) - 1'],
    ['square', { amplitude: 3, duty: 25 }, '3 * (2 * (floor(50*t) - floor(50*t - 0.25)) - 1)'],
    ['square', { duty: 33 }, '2 * (floor(t/(24*3600)) - floor(t/(24*3600) - 0.33)) - 1', WEEK],
    ['triangle', {}, '1 - 4 * abs(mod(50*t + 0.25, 1) - 0.5)'],
    ['triangle', { amplitude: 2, frequency: hz(5) }, '2 * (1 - 4 * abs(mod(5*t + 0.25, 1) - 0.5))'],
    ['sawtooth', {}, '2 * mod(50*t, 1) - 1'],
    ['sawtooth', {}, '2 * mod(t/60, 1) - 1', HOUR],
    ['step', {}, 'step(t - 0.2)'],
    ['step', { amplitude: -2, at: { value: 0, unit: 's' }, offset: 2 }, '-2 * step(t) + 2'],
    ['step', {}, 'step(t - 1.4*24*3600)', WEEK],
    ['step', { at: { value: 6, unit: 'h' } }, 'step(t - 6*3600)', WEEK],
    ['ramp', {}, 't'],
    ['ramp', { amplitude: 2, at: { value: 0.3, unit: 's' }, offset: 1 }, '2 * max(t - 0.3, 0) + 1'],
    ['ramp', { amplitude: 2, rise: { value: 0.5, unit: 's' } }, '2 * t/0.5'],
    ['ramp', {}, 't/(7*24*3600)', WEEK],
    ['ramp', { at: { value: 2, unit: 'day' }, rise: { value: 12, unit: 'h' } }, 'max(t - 2*24*3600, 0)/(12*3600)', WEEK],
    ['chirp', {}, 'sin(2*pi*(5*t + 47.5*t^2))'],
    ['chirp', { f0: hz(100), f1: hz(5) }, 'sin(2*pi*(100*t - 47.5*t^2))'],
    ['chirp', { f0: hz(20), f1: hz(20), amplitude: 2 }, '2 * sin(2*pi*(20*t))'],
    ['noise', {}, 'randn()'],
    ['noise', { level: 0.5, offset: 1 }, '0.5 * randn() + 1'],
    ['noise', { kind: 'uniform' }, '2*rand() - 1'],
    ['noise', { kind: 'uniform', level: 3, offset: -1 }, '3 * (2*rand() - 1) - 1'],
    ['noise', { kind: 'uniform', level: 1, offset: 2 }, '(2*rand() - 1) + 2'],
    ['walk', {}, 'cumsum(randn())'],
    ['walk', { stepSize: 0.1 }, '0.1 * cumsum(randn())'],
    ['walk', { stepSize: 2, drift: 0.1 }, 'cumsum(2 * randn() + 0.1)'],
    ['custom', {}, 'sin(2*pi*5*t) * sin(2*pi*50*t)'],
    ['custom', {}, 'sin(2*pi*t/(24*3600)) * (1 + 0.5*sin(2*pi*t/(7*24*3600)))', WEEK],
]) {
    equal(formulaOf(id, values, axis || AXIS), text, `${id} ${JSON.stringify(values)}`);
}
// The same formula on an axis that starts elsewhere: t counts from the start.
equal(signalFormula('sine', {}, { ...AXIS, start: 5 }), 'sin(2*pi*50*t)', 'the formula does not depend on where the axis starts');
bitwise(evaluate('sin(2*pi*50*t)', 1, { ...AXIS, start: 5 }), evaluate('sin(2*pi*50*t)'), 'nor do its values');
// `time` is still the axis as the file holds it: a version-1 formula means what it meant.
bitwise(evaluate('time', 1, { ...AXIS, start: 5 }), buildAxis({ ...AXIS, start: 5 }), 'time is the axis');
equal(evaluate('time', 1, WEEK)[1], Date.UTC(2025, 0, 1) + 600000, 'in milliseconds on a calendar axis, as on any date file');
equal(evaluate('t', 1, WEEK)[1], 600, 'while t is in seconds');
// The same formula means the same in the three kinds.
bitwise(evaluate('sin(2*pi*t/60) + 0.1*randn()', 4, HOUR), evaluate('sin(2*pi*t/60) + 0.1*randn()', 4, { ...HOUR, kind: 'calendar', start: Date.UTC(2030, 5, 1) }), 'one formula, one signal, in every kind');
// The chirp's sweep rate follows the duration.
equal(signalFormula('chirp', {}, { ...AXIS, duration: 10 }), 'sin(2*pi*(5*t + 4.75*t^2))', 'a chirp over ten seconds');
// The ramp's default slope reaches 1 at the end of the window.
ok(Math.abs(evaluate(signalFormula('ramp', {}, WEEK), 1, WEEK).at(-1) - 1) < 2e-3, 'a ramp reaches its height at the end of the window');

// The values, against the definition of each shape written independently.
{
    const frac = x => x - Math.floor(x);
    close(evaluate(formulaOf('sine', { amplitude: 2, frequency: hz(5), phase: 30, offset: -1 })),
        TIME.map(t => 2 * Math.sin(2 * Math.PI * 5 * t + Math.PI / 6) - 1), 1e-12, 'sine');
    close(evaluate(formulaOf('sine', { frequency: every(20, 'ms') })), TIME.map(t => Math.sin(2 * Math.PI * 50 * t)), 1e-9, 'a sine given by its period');
    {
        // A day's cycle over a week, sampled every ten minutes: zero at each midnight.
        const daily = evaluate(formulaOf('sine', {}, WEEK), 1, WEEK);
        equal(daily.length, 1008);
        ok(Math.abs(daily[144]) < 1e-9 && Math.abs(daily[36] - 1) < 1e-12 && Math.abs(daily[108] + 1) < 1e-12, 'the daily sine: up at 06:00, down at 18:00, zero at midnight');
    }
    close(evaluate(formulaOf('tones', { a3: 0.2 })),
        TIME.map(t => Math.sin(2 * Math.PI * 50 * t) + 0.5 * Math.sin(2 * Math.PI * 120 * t) + 0.2 * Math.sin(2 * Math.PI * 300 * t)), 1e-12, 'tones');
    for (const duty of [50, 25, 10, 90]) {
        const square = evaluate(formulaOf('square', { frequency: hz(5), duty }));
        ok(square.every(v => v === 1 || v === -1), `square, ${duty} %: strictly ±1`);
        const high = square.filter(v => v === 1).length / square.length;
        ok(Math.abs(high - duty / 100) <= 0.011, `square, ${duty} %: high ${high} of the time`);
        ok(square[0] === 1 && square[Math.round(duty * 2) - 3] === 1 && square[Math.round(duty * 2) + 2] === -1 && square[199] === -1, `square, ${duty} %: high first, then low`);
    }
    close(evaluate(formulaOf('triangle', { amplitude: 2, frequency: hz(5) })),
        TIME.map(t => 2 * (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * 5 * t))), 1e-9, 'triangle: rises from zero like a sine');
    {
        const saw = evaluate(formulaOf('sawtooth', { frequency: hz(4) }));
        close(saw, TIME.map(t => 2 * frac(4 * t) - 1), 1e-12, 'sawtooth');
        ok(saw[0] === -1 && saw[249] > 0.99 && saw[250] === -1, 'sawtooth: from −1 up to 1, then back');
    }
    bitwise(evaluate(formulaOf('step', { amplitude: 3, at: { value: 0.2, unit: 's' }, offset: 1 })), TIME.map(t => (t - 0.2 >= 0 ? 4 : 1)), 'step');
    close(evaluate(formulaOf('ramp', { amplitude: 2, at: { value: 0.3, unit: 's' }, rise: { value: 0.5, unit: 's' }, offset: 1 })), TIME.map(t => 2 * Math.max(t - 0.3, 0) / 0.5 + 1), 1e-12, 'ramp');
    close(evaluate(formulaOf('chirp', { f0: hz(5), f1: hz(100) })), TIME.map(t => Math.sin(2 * Math.PI * (5 * t + 47.5 * t * t))), 1e-9, 'chirp');
    bitwise(evaluate(formulaOf('noise', { level: 0.5, offset: 1 }), 7), noiseSeries('randn', 7, 0, 1000).map(v => 0.5 * v + 1), 'gaussian noise');
    bitwise(evaluate(formulaOf('noise', { kind: 'uniform', level: 3 }), 7), noiseSeries('rand', 7, 0, 1000).map(v => 3 * (2 * v - 1)), 'uniform noise');
    {
        const walk = evaluate(formulaOf('walk', { stepSize: 0.1 }), 7);
        const z = noiseSeries('randn', 7, 0, 1000);
        let acc = 0;
        bitwise(walk, z.map(v => 0.1 * (acc += v)), 'random walk');
    }
    // floor(), mod() and exp(), the three the shapes are written with.
    const probe = Float64Array.from([-2.5, -1, -0.5, 0, 0.25, 1, 1.75, 7.5]);
    const run = formula => compileFormula(formula, { x: { data: probe } }, () => 'series').run({ x: probe }, {}, probe.length);
    bitwise(run('floor(x)'), Float64Array.from([-3, -1, -1, 0, 0, 1, 1, 7]), 'floor');
    bitwise(run('mod(x, 1)'), Float64Array.from([0.5, 0, 0.5, 0, 0.25, 0, 0.75, 0.5]), 'mod(x, 1) is the position in the period');
    bitwise(run('mod(x, 2)'), Float64Array.from([1.5, 1, 1.5, 0, 0.25, 1, 1.75, 1.5]), 'mod takes the sign of the step');
    bitwise(run('mod(x, -2)'), Float64Array.from([-0.5, -1, -0.5, 0, -1.75, -1, -0.25, -0.5]), 'a negative step');
    ok(run('mod(x, 0)').every(Number.isNaN), 'mod(x, 0) is NaN');
    bitwise(run('exp(x)'), probe.map(Math.exp), 'exp');
    close(run('exp(x) - e^x'), new Float64Array(probe.length), 1e-12, 'exp(x) is e^x');
}

// Every card and every preset, on the three kinds of axis: labels in every
// language, a formula the engine takes, finite values, sliders in range.
{
    const languages = Object.keys(translations);
    equal(languages.join(','), 'en,fr,es,it,zh', 'the five languages');
    const translated = (key) => {
        for (const language of languages) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
    };
    for (const unit of Object.values(UNIT_LABELS)) if (unit.key) translated(unit.key);
    const ids = new Set();
    for (const card of SIGNAL_CARDS) {
        ok(!ids.has(card.id), `card id ${card.id} is unique`);
        ids.add(card.id);
        translated(card.label);
        ok(/^[a-z]+$/.test(card.name), `${card.id}: a default name a formula can write bare`);
        equal(signalCard(card.id), card);
        for (const axis of [AXIS, HOUR, WEEK]) {
            const kind = axis.kind;
            const values = defaultValues(card, axis);
            for (const param of card.params) {
                translated(param.label);
                if (param.type === 'choice') {
                    param.choices.forEach(choice => translated(choice.label));
                    ok(param.choices.some(choice => choice.value === values[param.id]), `${card.id}.${param.id}: the default is one of the choices`);
                } else if (param.type === 'pair') {
                    translated(param.labelPeriod);
                    const pair = values[param.id];
                    equal(pair.mode, RHYTHM_BY_KIND[kind].mode, `${card.id}.${param.id} on a ${kind} axis: the side typed by default`);
                    ok(RHYTHM_BY_KIND[kind][pair.mode].includes(pair.unit), `${card.id}.${param.id} on a ${kind} axis: ${pair.unit} is a unit this kind offers`);
                    const periods = periodsInWindow(pair, axis);
                    ok(periods >= 1 && pairHz(pair) <= axisRate(axis) / 2, `${card.id}.${param.id} on a ${kind} axis: ${periods} periods in the window, under Nyquist`);
                    if (param.link) ok(card.params.some(other => other.id === param.link && other.link === param.id), `${card.id}.${param.id}: linked both ways`);
                } else if (param.type === 'time') {
                    const seconds = amountSeconds(values[param.id]);
                    ok(seconds >= 0 && seconds <= axis.duration, `${card.id}.${param.id} on a ${kind} axis: inside the window`);
                } else {
                    const range = paramRange(param, axis);
                    ok(range.min < range.max && range.step > 0, `${card.id}.${param.id}: a range`);
                    ok(values[param.id] >= range.min && values[param.id] <= range.max, `${card.id}.${param.id} on a ${kind} axis: the default ${values[param.id]} is in [${range.min}, ${range.max}]`);
                }
            }
            const cases = [['defaults', values, axis, null], ...presetsFor(card, kind).map((preset) => {
                const presetAxis = { ...axis, ...(preset.axis ? { step: undefined, rate: undefined, ...preset.axis } : {}) };
                return [preset.label, presetValues(card, preset, presetAxis), presetAxis, preset];
            })];
            for (const [label, caseValues, caseAxis, preset] of cases) {
                if (preset) translated(preset.label);
                const formula = preset?.formula || signalFormula(card.id, caseValues, caseAxis);
                ok(!/\btime\b/.test(formula) && (card.id === 'noise' || card.id === 'walk' || /\bt\b/.test(formula)), `${card.id}, ${label}, ${kind}: written over t (${formula})`);
                const result = generateSignals({ axis: caseAxis, signals: [{ formula, seed: 3 }] });
                equal(result.length, axisLength(caseAxis));
                const { stats } = result.signals[0];
                ok(stats.finite === result.length && Number.isFinite(stats.min), `${card.id}, ${label}, ${kind}: ${formula} gives finite values`);
                ok(stats.max > stats.min, `${card.id}, ${label}, ${kind}: not a flat line`);
                equal(aliasedFrequencies(card.id, caseValues, caseAxis).length, 0, `${card.id}, ${label}, ${kind}: no frequency above Nyquist`);
                const zoom = zoomSamples(card.id, caseValues, caseAxis);
                ok(zoom >= 2 && zoom <= result.length, `${card.id}, ${label}, ${kind}: a close-up of ${zoom} samples`);
                // What the page keeps of a signal reads back to the same formula.
                if (!preset?.formula && !card.custom) {
                    equal(signalFormula(card.id, completeValues(card, JSON.parse(JSON.stringify(caseValues)), caseAxis), caseAxis), formula, `${card.id}, ${label}, ${kind}: the values survive a view`);
                }
            }
        }
        const sliders = card.params.filter(param => !param.shared).length;
        ok(card.custom ? sliders === 0 : sliders >= 2 && sliders <= 6, `${card.id}: ${sliders} controls of its own`);
        ok(presetsFor(card, 'seconds').length >= 2, `${card.id}: presets`);
    }
    equal(SIGNAL_CARDS.map(card => card.id).join(','), 'sine,tones,square,triangle,sawtooth,step,ramp,chirp,spwm,noise,walk,custom', 'the signals family');
    ok(presetsFor(signalCard('sine'), 'calendar').length >= 2 && presetsFor(signalCard('sine'), 'duration').length >= 2, 'a sine has quick starts on every kind of axis');
    // The two read-only aids, and the Nyquist notice.
    deepEqualNumbers(aliasedFrequencies('sine', { frequency: hz(600) }, AXIS), [600], 'a tone above half the sampling frequency is reported');
    equal(aliasedFrequencies('sine', { frequency: hz(500) }, AXIS).length, 0, 'at Nyquist exactly, not yet');
    equal(aliasedFrequencies('tones', { f1: hz(50), a1: 1, f2: hz(900), a2: 0, f3: hz(700), a3: 1 }, AXIS).join(','), '700', 'a tone of amplitude zero is not');
    equal(aliasedFrequencies('sine', { frequency: every(15, 'min') }, WEEK).length, 1, 'a period shorter than two samples');
    equal(periodsInWindow(hz(50), AXIS), 50); equal(periodsInWindow(every(1, 'day'), WEEK), 7); equal(periodsInWindow(hz(12.5), AXIS), 12.5);
    equal(phaseDelay(90, every(1, 'day')), 21600, '90° of a day is six hours'); equal(phaseDelay(-180, hz(50)), -0.01);
    equal(signalRhythms('tones', {}, AXIS).length, 2, 'the rhythms that are in the signal');
    equal(zoomSamples('sine', { frequency: hz(50) }, AXIS), 80, 'four periods of 50 Hz at 1 kHz');
    equal(zoomSamples('noise', {}, AXIS), 400);
    equal(zoomSamples('sine', { frequency: hz(0.1) }, AXIS), 1000, 'never more than the signal');
    equal(zoomSamples('sine', {}, WEEK), 576, 'four days of a daily cycle');
    equal(uniqueSignalName('sine', []), 'sine'); equal(uniqueSignalName('sine', ['sine']), 'sine_2'); equal(uniqueSignalName('sine', ['sine', 'sine_2']), 'sine_3');
    ok(cardArtPath('sine').startsWith('M') && seriesPath([NaN, NaN]) === '' && seriesPath([1, 1, 1]).includes('L'), 'the drawings');
}
function deepEqualNumbers(a, b, message) { assert.deepEqual(Array.from(a), b, message); checks++; }

// ── generateSignals: the drawing and the spectrum ───────────────────────────
{
    const job = { axis: AXIS, signals: [{ name: 'a', formula: 'sin(2*pi*50*t)' }, { name: 'b', formula: 'a + 0.5 * randn()', seed: 9 }], envelope: 100, zoom: { samples: 80 }, spectrum: { maxSamples: 4096 } };
    const result = generateSignals(job);
    close(result.signals[0].values, TIME.map(t => Math.sin(2 * Math.PI * 50 * t)), 1e-12, 'the first signal');
    bitwise(result.signals[1].values, result.signals[0].values.map((v, i) => v + 0.5 * noiseSeries('randn', 9, 0, 1000)[i]), 'a signal may read the ones before it');
    ok(result.signals[0].usesSeed === false && result.signals[1].usesSeed === true, 'which signals draw from a seed');
    const envelope = result.signals[0].envelope;
    ok(envelope.reduced && envelope.x.length === 200, 'a drawing in 100 columns');
    ok(Math.max(...envelope.y) > 0.999 && Math.min(...envelope.y) < -0.999, 'the envelope keeps the peaks');
    ok(envelope.x.every((x, i) => i === 0 || x >= envelope.x[i - 1]), 'in time order');
    equal(result.signals[0].zoom.x.length, 80);
    const spectrum = result.signals[0].spectrum;
    let peak = 0;
    for (let i = 1; i < spectrum.amplitudes.length; i++) if (spectrum.amplitudes[i] > spectrum.amplitudes[peak]) peak = i;
    ok(Math.abs(spectrum.frequencies[peak] - 50) < 1 && Math.abs(spectrum.amplitudes[peak] - 1) < 0.05, `the spectrum of a 50 Hz sine peaks at ${spectrum.frequencies[peak]} Hz, amplitude ${spectrum.amplitudes[peak]}`);
    ok(Math.abs(spectrum.nyquist - 500) < 1e-6, 'half the sampling frequency');
    const short = envelopeOf(TIME.slice(0, 50), result.signals[0].values.slice(0, 50), 100);
    ok(!short.reduced && short.x.length === 50, 'a short signal is drawn as it is');
    const only = generateSignals({ ...job, keepValues: false, detail: 1 });
    ok(only.time === undefined && only.signals[0].values === undefined && only.signals[0].envelope, 'a preview needs no values back');
    ok(!only.signals[0].zoom && !only.signals[0].spectrum && only.signals[1].zoom && only.signals[1].spectrum, 'the close-up and the spectrum of the one signal asked for');
    // The drawings are over t, in seconds, on a calendar axis too.
    const week = generateSignals({ axis: WEEK, signals: [{ formula: 'sin(2*pi*t/(24*3600))' }], envelope: 2000, spectrum: {} });
    equal(week.signals[0].envelope.x[1], 600, 'a calendar signal is drawn over seconds');
    {
        const s = week.signals[0].spectrum;
        let top = 1;
        for (let i = 1; i < s.amplitudes.length; i++) if (s.amplitudes[i] > s.amplitudes[top]) top = i;
        ok(Math.abs(s.frequencies[top] - 1 / 86400) < 2e-6, `and its spectrum peaks at one cycle a day (${s.frequencies[top]} Hz)`);
    }
    assert.throws(() => generateSignals({ axis: AXIS, signals: [{ formula: 'sin(2*pi*nope)' }] }), /Unknown variable "nope"/);
    // Tolerant: a wrong signal does not stop the others, and what reads it fails with it.
    const mixed = generateSignals({ axis: AXIS, tolerant: true, signals: [{ name: 'x', formula: 'sin(2*pi*5*t)' }, { name: 'bad', formula: 'sin(' }, { name: 'y', formula: 'x + bad' }, { name: 'z', formula: '2 * x' }] });
    ok(mixed.signals[0].values && /Unexpected end/.test(mixed.signals[1].error) && /Unknown variable "bad"/.test(mixed.signals[2].error) && mixed.signals[3].values, 'a wrong formula is its own signal\'s error');
    ok(/Unknown variable "later"/.test(generateSignals({ axis: AXIS, tolerant: true, signals: [{ name: 'a', formula: 'later' }, { name: 'later', formula: 't' }] }).signals[0].error), 'a signal reads only the ones above it');
    checks++;
}

// ── The preview's axes ─────────────────────────────────────────────────────
{
    const { niceTicks, formatTick, paddedRange } = await import('../src/ui/mini-plot.js');
    assert.deepEqual(niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
    assert.deepEqual(niceTicks(-1.1, 1.1, 5), [-1, -0.5, 0, 0.5, 1]);
    assert.deepEqual([0, 0.25, 0.5, 0.75, 1, 1.25].map(v => formatTick(v, 0.25)), ['0', '0.25', '0.5', '0.75', '1', '1.25'], 'a step of 0.25 prints two decimals');
    assert.deepEqual(niceTicks(0, 1.3, 6), [0, 0.25, 0.5, 0.75, 1, 1.25]);
    assert.deepEqual(niceTicks(0, 500, 4).map(v => formatTick(v, 200)), ['0', '200', '400']);
    equal(formatTick(0.30000000000000004, 0.1), '0.3'); equal(formatTick(-0, 1), '0'); equal(formatTick(2500000, 500000), '2.5e6');
    ok(niceTicks(0, 1e-9, 5).length <= 7 && niceTicks(5, 5).length === 1 && niceTicks(NaN, 1).length === 0, 'degenerate ranges');
    assert.deepEqual(paddedRange(-1, 1), [-1.16, 1.16]); assert.deepEqual(paddedRange(2, 2), [1, 3]); assert.deepEqual(paddedRange(0, 0), [-1, 1]);
    assert.deepEqual(paddedRange(0.2, 1, { includeZero: true }), [0, 1.08]);
    checks += 7;
}

// ── Limits: the values of the dataset, points × signals ────────────────────
ok(GENERATED_LIMITS.full.warn < GENERATED_LIMITS.full.max && GENERATED_LIMITS.compact.warn < GENERATED_LIMITS.compact.max, 'a warning comes before the limit');
ok(GENERATED_LIMITS.compact.max <= GENERATED_LIMITS.full.max && generatedLimits(true) === GENERATED_LIMITS.compact && generatedLimits() === GENERATED_LIMITS.full, 'the phone layout has the lower limits');
equal(datasetValues(2628000, 4), 10512000); equal(datasetValues(1000, 0), 1000);
ok(datasetValues(2628000, 1) <= GENERATED_LIMITS.full.warn, 'five years of minutes, one signal: no warning on a desktop');
ok(datasetValues(2628000, 5) <= GENERATED_LIMITS.full.max, 'five such signals — a scenario — can be created on a desktop');
ok(datasetValues(2628000, 2) <= GENERATED_LIMITS.compact.max && datasetValues(2628000, 3) > GENERATED_LIMITS.compact.max, 'two of them on a phone');
ok(GENERATE_INLINE_SAMPLES <= 200000, 'a large dataset is not computed on the main thread');

// ── The page's own arithmetic: the axis as typed, the names ────────────────
{
    const { axisFromInput, inputFromAxis, signalNameProblem } = await import('../src/app/methods/create-data-methods.js');
    assert.deepEqual(axisFromInput({ kind: 'seconds', start: 0, sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } }),
        { kind: 'seconds', start: 0, duration: 1, rate: 1000 }, 'a frequency typed is a rate');
    assert.deepEqual(axisFromInput({ kind: 'calendar', start: 86400000, sampling: { mode: 'period', value: 30, unit: 'min' }, duration: { value: 2, unit: 'day' } }),
        { kind: 'calendar', start: 86400000, duration: 172800, step: 1800 }, 'a period typed is a step');
    assert.deepEqual(axisFromInput({ kind: 'duration', start: 0, sampling: { mode: 'period', value: 1, unit: 'us' }, duration: { value: 2, unit: 'ms' } }),
        { kind: 'duration', start: 0, duration: 0.002, step: 1e-6 });
    // And back: what a recipe without the page's memory opens as.
    assert.deepEqual(inputFromAxis({ kind: 'seconds', start: 0, duration: 1, rate: 1000 }),
        { kind: 'seconds', start: 0, sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } }, 'a version-1 seconds axis, as it would be typed');
    assert.deepEqual(inputFromAxis({ kind: 'calendar', start: 5, duration: 604800, step: 600 }),
        { kind: 'calendar', start: 5, sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 1, unit: 'week' } });
    // What was typed is kept while it says the same axis: 7 days stay 7 days.
    const typed = { sampling: { mode: 'period', value: 600, unit: 's' }, duration: { value: 7, unit: 'day' } };
    assert.deepEqual(inputFromAxis({ kind: 'calendar', start: 5, duration: 604800, step: 600 }, typed), { kind: 'calendar', start: 5, ...typed });
    assert.deepEqual(inputFromAxis({ kind: 'calendar', start: 5, duration: 86400, step: 600 }, typed).duration, { value: 1, unit: 'day' }, 'and dropped when it no longer does');
    for (const axis of [AXIS, WEEK, HOUR, { kind: 'seconds', start: 2, duration: 0.1, rate: 44100 }]) {
        ok(sameAxis(axisFromInput(inputFromAxis(axis)), axis), `${JSON.stringify(axis)}: typed and read back, the same axis`);
    }
    for (const [name, others, problem] of [['x', [], ''], ['y_2', ['x'], ''], ['_a1', [], ''], ['', [], 'createDataNameEmpty'], ['2x', [], 'createDataNameInvalid'],
        ['my signal', [], 'createDataNameInvalid'], ['a.b', [], 'createDataNameInvalid'], ['t', [], 'createDataNameReserved'], ['time', [], 'createDataNameReserved'],
        ['pi', [], 'createDataNameReserved'], ['E', [], 'createDataNameReserved'], ['step', [], ''], ['noise', [], ''], ['square', [], ''],
        ['x', ['x'], 'createDataNameTaken']]) {
        equal(signalNameProblem(name, others), problem, `the name "${name}"`);
    }
    checks += 8;
}

// ── A generated dataset ─────────────────────────────────────────────────────
class Harness {
    constructor() {
        this.files = new Map();
        this._nextFileId = 1;
        this.plotManager = {
            files: new Map(),
            plots: new Map(),
            activeFileId: null,
            transforms: new Map(),
            addFile(id, name, data, transform) { this.files.set(id, { name, data, transform, invertedVariables: new Set() }); this.activeFileId = id; },
            updateFileData(id, data) { this.files.get(id).data = data; return []; },
            setActiveFile(id) { if (this.files.has(id)) this.activeFileId = id; },
            setFileTransform(id, transform) { this.transforms.set(id, transform); },
            hasAnyTraces: () => false,
        };
        this.parser = {
            _detectDataType: () => 'real',
            _isConstantValues: () => false,
            _buildTree: variables => ({ _type: 'root', _children: {}, _variables: { ...variables } }),
        };
        this.derivedByFile = new Map();
        this.dataToolVariablesByFile = new Map();
        this._expandedFileTransforms = new Set();
        this.layoutManager = { root: { type: 'panel', id: 'p1' } };
    }
    get activeFileId() { return this.plotManager.activeFileId; }
    _defaultFileTransform() { return { numericTimeDisplay: null, gain: 1 }; }
    _normalizeFileTransform(t) { return { numericTimeDisplay: null, gain: 1, ...(t || {}) }; }
    _cloneSerializable(v) { return JSON.parse(JSON.stringify(v)); }
    _fileDisplayName(e) { return `${e.name}${e.extension || ''}`; }
    _renderFilesList() {}
    _renderFilteredTree() {}
    renderVariablesTree() {}
    _rebuildPlotsUsingVariable() {}
    _updateTopBar() {}
    _updateActionButtons() {}
    _clearVariableSelection() {}
    _captureSessionSettings() { return {}; }
    _capturePlotSessions() { return []; }
    setActiveFile(id) { this.plotManager.setActiveFile(id); }
}
installDerivedMethods(Harness);
installResampleMethods(Harness);
installDerivedDatasetMethods(Harness);
installGeneratedDatasetMethods(Harness);
installSessionMethods(Harness);

ok(GENERATED_FAMILIES.signals && typeof GENERATED_FAMILIES.signals.variables === 'function', 'the signals family');
{
    const recipe = normalizeGeneratedRecipe({ axis: { duration: 2, rate: 500 } });
    ok(recipe.version === 2 && recipe.family === 'signals' && recipe.axis.kind === 'seconds' && recipe.axis.start === 0, 'a recipe is complete');
    ok(!('cards' in recipe) && !('input' in recipe) && !('display' in recipe), 'with no page memory it has none');
    equal(normalizeGeneratedRecipe({ family: 'nope', axis: {} }).family, 'signals', 'an unknown family is the signals family');
    const full = normalizeGeneratedRecipe({
        version: 2, axis: { kind: 'duration', duration: 60, step: 1 }, input: { sampling: { mode: 'period', value: 1, unit: 's' }, duration: { value: 1, unit: 'min' } },
        cards: [{ name: 'x', card: 'sine', values: { amplitude: 2 } }, { nope: 1 }], display: [{ name: 'x', stairs: true }, { name: 'y' }],
    });
    assert.deepEqual(full.cards, [{ name: 'x', card: 'sine', values: { amplitude: 2 } }], 'the page\'s controls, per signal');
    assert.deepEqual(full.display, [{ name: 'x', stairs: true }], 'how a signal is drawn, when it is not a plain line');
    equal(full.axis.kind, 'duration');
    checks += 2;
}

const h = new Harness();
const recipe = { family: 'signals', axis: { kind: 'seconds', start: 0, duration: 2, rate: 500 } };
equal(h._nextGeneratedName(), 'Generated 1');
const fileId = h._registerGeneratedDataset(recipe, h._nextGeneratedName(), { deferUi: true });
equal(h._nextGeneratedName(), 'Generated 2', 'the next name');
const entry = h.files.get(fileId);
ok(entry.generated && entry.file === null && entry.extension === '' && typeof entry.syntheticBytes === 'function', 'a file entry with its recipe and no file');
equal(entry.generated.version, 2);
ok(h._generatedRecipe(fileId) && h._generatedRecipe(entry) && !h._generatedRecipe('nope'), 'the recipe is found from the id or the entry');
const data = h.plotManager.files.get(fileId).data;
equal(data.metadata.timeName, 'time'); equal(data.metadata.numTimesteps, 1000); equal(data.variables.time.kind, 'abscissa');
equal(data.variables.time.description, '[s]', 'elapsed seconds');
bitwise(data.variables.time.data, buildAxis(recipe.axis), 'the time axis');

// `t`: an operand of the dataset's formulas, in no list of its variables.
ok(hasHiddenTimeOperand(data.variables) && data.variables.t && !Object.keys(data.variables).includes('t') && !('t' in { ...data.variables }), 't is found by name and listed nowhere');
ok(data.variables.t.data === data.variables.time.data, 'where the axis is t, they are one array');
ok(!JSON.stringify(Object.keys(data.variables)).includes('"t"') && data.tree._variables.t === undefined, 'not in the tree');

// Signals: formula variables, with their seeds.
const sineFormula = signalFormula('sine', { amplitude: 1.5, frequency: hz(50), noise: 0.2 }, recipe.axis);
equal(sineFormula, '1.5 * sin(2*pi*50*t) + 0.2 * randn()');
const first = h._addGeneratedSignal(fileId, { name: 'x', formula: sineFormula, seed: 12345 }, { deferUi: true });
ok(first.name === 'x' && first.seed === 12345, 'the seed given is kept');
// A signal written from the one above it: the correlation exercise.
const second = h._addGeneratedSignal(fileId, { name: 'y', formula: '0.8*x + 0.3*randn()' }, { deferUi: true });
ok(Number.isInteger(second.seed), 'a signal with noise and no seed is given one');
const third = h._addGeneratedSignal(fileId, { name: 'clean', formula: 'sin(2*pi*50*t)' }, { deferUi: true });
equal(third.seed, undefined, 'a signal without noise has no seed');
const direct = generateSignals({ axis: recipe.axis, signals: [{ name: 'x', formula: sineFormula, seed: 12345 }, { name: 'y', formula: '0.8*x + 0.3*randn()', seed: second.seed }] });
bitwise(data.variables.x.data, direct.signals[0].values, 'the dataset holds what generateSignals computes');
bitwise(data.variables.y.data, direct.signals[1].values, 'for a signal built on another too');
ok(data.variables.x.derived && data.variables.x.formula === sineFormula, 'a signal is a formula variable: it stays editable');
{
    // y = 0.8·x + 0.3·noise, with x of variance 1.5²/2 + 0.2²: the correlation is known.
    const corr = (a, b) => {
        const n = a.length; let ma = 0; let mb = 0;
        for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
        ma /= n; mb /= n;
        let ab = 0; let aa = 0; let bb = 0;
        for (let i = 0; i < n; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; }
        return ab / Math.sqrt(aa * bb);
    };
    const varX = 1.5 ** 2 / 2 + 0.2 ** 2;
    const expected = 0.8 * Math.sqrt(varX) / Math.sqrt(0.64 * varX + 0.09);
    const r = corr(data.variables.x.data, data.variables.y.data);
    ok(Math.abs(r - expected) < 0.02, `the correlation of x and y is ${r.toFixed(4)}, expected ${expected.toFixed(4)}`);
}
// The sidebar's editor knows t: references are read, and t is not one of them.
assert.deepEqual(h._derivedFormulaReferences('0.8*x + sin(2*pi*t) + time', Object.keys(data.variables)), ['x', 'time'], 'a formula over t has its references read');
ok(h._evaluateDerivedFormula('t * 2', data).values[10] === 2 * data.variables.time.data[10], 'and evaluated');
{
    // The variable map rebuilt by other code loses a hidden operand: it is put back.
    data.variables = { ...data.variables };
    ok(!hasHiddenTimeOperand(data.variables));
    ok(h._evaluateDerivedFormula('2 * t', data).values[3] === 2 * 3 / 500 && hasHiddenTimeOperand(data.variables), 't is put back when the variable map was rebuilt');
    // A rename elsewhere in a formula keeps formulas over t working.
    const { renameFormulaReference } = await import('../src/app/methods/derived-methods.js');
    equal(renameFormulaReference('0.8*x + sin(2*pi*t)', data.variables, 'x', 'u'), '0.8*u + sin(2*pi*t)', 'renaming a signal rewrites the formulas over t that read it');
}
// Values computed already (a long signal, in a worker) are taken as they are.
{
    const values = generateSignals({ axis: recipe.axis, signals: [{ formula: '2 * randn()', seed: 5 }] }).signals[0].values;
    h._addGeneratedSignal(fileId, { name: 'given', formula: '2 * randn()', seed: 5, values }, { deferUi: true });
    ok(data.variables.given.data === values, 'given values are not computed again');
    h.derivedByFile.get(fileId).delete('given');
    delete data.variables.given;
}
// The record in the metadata follows the dataset.
assert.deepEqual(JSON.parse(JSON.stringify(data.metadata.generated)), {
    version: 2, family: 'signals', axis: recipe.axis,
    signals: [{ name: 'x', formula: sineFormula, seed: 12345 }, { name: 'y', formula: '0.8*x + 0.3*randn()', seed: second.seed }, { name: 'clean', formula: 'sin(2*pi*50*t)' }],
});
checks++;
ok(h._generatedTooltip(fileId).includes('2 s, sampled at 500 Hz, 1,000 points') && h._generatedTooltip(fileId).includes(`x = ${sineFormula}  (seed 12345)`), `the badge says what the dataset is made of (${h._generatedTooltip(fileId)})`);
// Written out, it is a CSV of its signals — and of nothing called t.
{
    const text = new TextDecoder().decode(entry.syntheticBytes());
    const lines = text.trim().split('\n');
    equal(lines[0], 'time [s],x,y,clean'); equal(lines.length, 1001);
    equal(lines[2].split(',')[0], '0.002');
    equal(Number(lines[5].split(',')[1]), data.variables.x.data[4], 'the CSV holds the values to the last digit');
}

// Reload: the same data, to the bit.
{
    const before = Object.fromEntries(['x', 'y', 'clean'].map(name => [name, Float64Array.from(data.variables[name].data)]));
    ok(h._regenerateGeneratedDataset(fileId));
    const again = h.plotManager.files.get(fileId).data;
    ok(again !== data, 'a new data object');
    for (const name of Object.keys(before)) bitwise(again.variables[name].data, before[name], `regenerated ${name}`);
    equal(again.metadata.generated.signals.length, 3);
}

// A view: the recipe and the formulas, no rows — and the same doubles back.
{
    const current = h.plotManager.files.get(fileId).data;
    const view = JSON.parse(JSON.stringify(h._createSessionSnapshot({ includeData: false })));
    const meta = view.files[0];
    assert.deepEqual(meta.generated, { version: 2, family: 'signals', axis: recipe.axis });
    equal(meta.archivePath, null);
    assert.deepEqual(meta.derived, [
        { name: 'x', formula: sineFormula, seed: 12345 },
        { name: 'y', formula: '0.8*x + 0.3*randn()', seed: second.seed },
        { name: 'clean', formula: 'sin(2*pi*50*t)' },
    ]);
    ok(!meta.variableNames.includes('t'), 't is not one of the file\'s variables');
    checks += 2;
    ok(!JSON.stringify(view).includes(String(current.variables.x.data[7])), 'no values in the view');
    const project = h._createSessionSnapshot({ includeData: true });
    ok(project.files[0].generated && project.files[0].archivePath === null, 'a project keeps the recipe too, and no bytes');

    const restore = (app, session = view) => {
        const fileMap = app._matchSessionFiles(session);
        const created = app._restoreGeneratedFiles(session, fileMap);
        app._applySessionDerivedVariables(session, fileMap, { defer: true });
        app._reapplySessionGeneratedVariables(session, fileMap);
        return { fileMap, created };
    };
    // In an app with nothing open: made again.
    const fresh = new Harness();
    const { fileMap, created } = restore(fresh);
    equal(created.length, 1, 'the dataset is created from the view');
    const restoredId = fileMap.get(meta.id);
    equal(fresh.files.get(restoredId).name, 'Generated 1');
    const restored = fresh.plotManager.files.get(restoredId).data;
    bitwise(restored.variables.time.data, current.variables.time.data, 'restored time');
    for (const name of ['x', 'y', 'clean']) bitwise(restored.variables[name].data, current.variables[name].data, `restored ${name}`);
    equal(fresh.derivedByFile.get(restoredId).get('y').seed, second.seed, 'the seed comes back with the definition');
    equal(fresh._missingSessionFiles(view, fileMap).length, 0, 'no file is missing');
    // In the app that still has it open: reused, not doubled.
    const reuse = restore(h);
    equal(reuse.created.length, 0, 'an open dataset with the same recipe is reused');
    equal(reuse.fileMap.get(meta.id), fileId);
    equal(h.files.size, 1);
    // A file that merely has the right variable names is not the dataset.
    const other = new Harness();
    other.files.set('f9', { name: 'run', extension: '.csv', transform: {} });
    other.plotManager.addFile('f9', 'run', { metadata: { timeName: 'time' }, variables: { time: { data: [0, 1], kind: 'abscissa' }, x: { data: [0, 1] }, y: { data: [0, 1] }, clean: { data: [0, 1] } } }, {});
    other._nextFileId = 10;
    const mixed = restore(other);
    ok(mixed.created.length === 1 && mixed.fileMap.get(meta.id) !== 'f9', 'a loaded file is never taken for a generated dataset');
    other._discardGeneratedFile(mixed.created[0]);
    ok(other.files.size === 1 && !other.derivedByFile.has(mixed.created[0]), 'a dataset made for a view that is not applied is dropped');

    // ── A view saved by version 1 (PR #450) still loads, to the same doubles ──
    // Its recipe has `version: 1`, a `seconds` axis with a rate, formulas over
    // `time` (and `(time - start)` where the dataset did not start at zero).
    const v1 = {
        files: [{
            id: 'f1', name: 'Generated 1', extension: '', displayName: 'Generated 1', contentHash: '', archivePath: null,
            generated: { version: 1, family: 'signals', axis: { kind: 'seconds', start: 5, duration: 1, rate: 1000 } },
            variableNames: ['time', 'sine', 'chirp'],
            derived: [
                { name: 'sine', formula: 'sin(2*pi*50*(time - 5)) + 0.2 * randn()', seed: 42 },
                { name: 'chirp', formula: 'sin(2*pi*(5*(time - 5) + 47.5*(time - 5)^2))' },
            ],
            dataTools: [],
        }],
        plots: [{ traces: [{ fileId: 'f1', varName: 'sine' }] }],
    };
    const old = new Harness();
    const olden = restore(old, v1);
    equal(olden.created.length, 1, 'a version-1 view makes its dataset');
    const oldId = olden.fileMap.get('f1');
    equal(old.files.get(oldId).generated.version, 2, 'its recipe is read as version 2');
    assert.deepEqual(old.files.get(oldId).generated.axis, { kind: 'seconds', start: 5, duration: 1, rate: 1000 }, 'with the axis it had');
    const oldData = old.plotManager.files.get(oldId).data;
    const oldTime = Float64Array.from({ length: 1000 }, (_, i) => 5 + i / 1000);
    bitwise(oldData.variables.time.data, oldTime, 'version 1: the time axis');
    const noise = noiseSeries('randn', 42, 0, 1000);
    // The very arithmetic version 1 ran: the formula over `time`, compiled as it was.
    const asV1 = compileFormula('sin(2*pi*50*(time - 5)) + 0.2 * randn()', { time: { data: oldTime } }, () => 'series').run({ time: oldTime }, {}, 1000, { seed: 42 });
    bitwise(oldData.variables.sine.data, asV1, 'version 1: a formula over time gives the doubles it gave');
    close(oldData.variables.sine.data, oldTime.map((time, i) => Math.sin(2 * Math.PI * 50 * (time - 5)) + 0.2 * noise[i]), 1e-12, 'version 1: which are the signal it wrote');
    ok(oldData.variables.chirp.data.every(Number.isFinite), 'version 1: every signal comes back');
    // And a version-1 calendar axis.
    const cal = new Harness();
    const calId = cal._registerGeneratedDataset({ version: 1, family: 'signals', axis: { kind: 'calendar', start: Date.UTC(2025, 5, 1), step: 600, duration: 86400 } }, 'Days', { deferUi: true });
    cal._addGeneratedSignal(calId, { name: 'daily', formula: 'sin(2*pi*time/86400000)' }, { deferUi: true });
    const calData = cal.plotManager.files.get(calId).data;
    ok(Math.abs(calData.variables.daily.data[36] - Math.sin(2 * Math.PI * (calData.variables.time.data[36] / 86400000))) < 1e-9, 'version 1: time on a calendar axis is in milliseconds, as it was');
}

// ── The three kinds of axis as files ────────────────────────────────────────
{
    const c = new Harness();
    const id = c._registerGeneratedDataset({ family: 'signals', axis: { kind: 'calendar', start: Date.UTC(2025, 5, 1), step: 600, duration: 86400 } }, 'Days', { deferUi: true });
    const calendar = c.plotManager.files.get(id).data;
    ok(calendar.variables.time.timeKind === 'datetime' && calendar.metadata.timeKind === 'datetime' && calendar.metadata.numTimesteps === 144, 'a calendar axis is a date axis');
    equal(calendar.variables.time.data[1] - calendar.variables.time.data[0], 600000, 'in epoch milliseconds');
    c._addGeneratedSignal(id, { name: 'daily', formula: 'sin(2*pi*t/(24*3600))' }, { deferUi: true });
    ok(Math.abs(calendar.variables.daily.data[36] - 1) < 1e-12, 'its formulas read t, in seconds: a daily sine peaks at 06:00');
    ok(calendar.variables.t.data !== calendar.variables.time.data && calendar.variables.t.data[6] === 3600, 't of a calendar dataset is its own array, in seconds');
    ok(c._generatedTooltip(id).includes('from 2025-06-01 00:00 UTC, 1 days, one sample every 10 min, 144 points'), `the badge says when it starts (${c._generatedTooltip(id)})`);
    equal(c.files.get(id).transform.numericTimeDisplay, null);
    // Duration: a numeric axis the file shows as elapsed time.
    const d = c._registerGeneratedDataset({ family: 'signals', axis: { kind: 'duration', start: 0, step: 1, duration: 3600 } }, 'Hour', { deferUi: true });
    equal(c.files.get(d).transform.numericTimeDisplay, 'duration', 'a Duration dataset is shown as elapsed time');
    equal(c.plotManager.files.get(d).data.metadata.timeKind, 'numeric');
    equal(c.plotManager.files.get(d).data.variables.time.data[90], 90);
    equal(c.files.get(c._registerGeneratedDataset({ family: 'signals', axis: { kind: 'seconds', duration: 1, rate: 10 } }, 'S', { deferUi: true })).transform.numericTimeDisplay, null);
}

// ── The dataset opened again in the page, and rewritten in place ────────────
{
    const u = new Harness();
    const axis = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
    const cards = [{ name: 'x', card: 'sine', values: { amplitude: 1, frequency: hz(50), phase: 0, offset: 0, noise: 0.2 } }];
    const id = u._registerGeneratedDataset({ family: 'signals', axis, cards, display: [{ name: 'x', stairs: true, points: true }] }, 'Generated 1', { deferUi: true });
    u._addGeneratedSignal(id, { name: 'x', formula: 'sin(2*pi*50*t) + 0.2 * randn()', seed: 7 }, { deferUi: true });
    u._addGeneratedSignal(id, { name: 'y', formula: '0.8*x + 0.3*randn()', seed: 8 }, { deferUi: true });
    assert.deepEqual(u._generatedCardFor(id, 'x'), cards[0], 'the controls of a signal are kept with the recipe');
    equal(u._generatedCardFor(id, 'y'), null);
    equal(signalFormula('sine', u._generatedCardFor(id, 'x').values, axis), 'sin(2*pi*50*t) + 0.2 * randn()', 'and still write its formula');
    const xBefore = Float64Array.from(u.plotManager.files.get(id).data.variables.x.data);
    // Another axis kind, a signal renamed, one added, one gone.
    const next = { family: 'signals', axis: { kind: 'duration', start: 0, duration: 2, step: 0.001 }, cards };
    u._updateGeneratedDataset(id, next, [
        { name: 'x', formula: 'sin(2*pi*50*t) + 0.2 * randn()', seed: 7 },
        { name: 'z', formula: 'x * 2' },
    ]);
    const after = u.plotManager.files.get(id).data;
    equal(after.metadata.numTimesteps, 2000);
    assert.deepEqual([...u.derivedByFile.get(id).keys()], ['x', 'z'], 'the signals are the page\'s list');
    ok(!after.variables.y, 'a signal that is gone is gone');
    // (i · 0.001 and i / 1000 differ in the last place, so the sine does too.)
    close(after.variables.x.data.slice(0, 1000), xBefore, 1e-9, 'a signal kept, with its seed, is the same noise');
    bitwise(after.variables.z.data, after.variables.x.data.map(v => v * 2), 'a new signal built on it');
    equal(u.files.get(id).transform.numericTimeDisplay, 'duration', 'the new kind is how the file shows its time');
    equal(u.files.get(id).generated.axis.kind, 'duration');
    // A formula that fails leaves the dataset exactly as it was.
    assert.throws(() => u._updateGeneratedDataset(id, { family: 'signals', axis }, [{ name: 'x', formula: 'sin(' }]), /Unexpected end/);
    assert.deepEqual([...u.derivedByFile.get(id).keys()], ['x', 'z'], 'a failed update changes nothing');
    equal(u.files.get(id).generated.axis.kind, 'duration');
    equal(u.plotManager.files.get(id).data, after);
    checks += 2;
}

// ── Past the limit: the nearest round step that fits ───────────────────────
{
    const { fittingStep } = await import('../src/generator/rhythm.js');
    const YEAR = 31536000;
    // A solar site (three signals) over five years of minutes on a phone.
    assert.deepEqual(fittingStep('calendar', 5 * YEAR, 3, GENERATED_LIMITS.compact.max), { value: 2, unit: 'min', seconds: 120 });
    assert.deepEqual(fittingStep('calendar', 50 * YEAR, 5, GENERATED_LIMITS.compact.max), { value: 30, unit: 'min', seconds: 1800 });
    assert.deepEqual(fittingStep('seconds', 9000, 2, GENERATED_LIMITS.full.max), { value: 2, unit: 'ms', seconds: 0.002 });
    assert.deepEqual(fittingStep('duration', 400 * 86400, 1, 6e6), { value: 6, unit: 's', seconds: 6 });
    checks += 4;
    for (const [kind, duration, signals, max] of [['calendar', 5 * YEAR, 3, 6e6], ['calendar', 20 * YEAR, 5, 16e6], ['seconds', 3600, 4, 6e6], ['duration', 30 * 86400, 2, 16e6]]) {
        const fit = fittingStep(kind, duration, signals, max);
        ok(Math.round(duration / fit.seconds) * signals <= max, `${kind}: at ${fit.value} ${fit.unit} the dataset fits`);
        ok(Math.round(duration / (fit.seconds / 2)) * signals > max * 0.5, `${kind}: and it is the nearest round step, not a far one`);
    }
}

// ── Sine PWM ─────────────────────────────────────────────────────────────
// Pulses whose duty cycle follows D + ΔD·sin(2π·fm·t): each switching period
// is high for the duty of its start, so the mean of a period is that duty.
{
    const fast = { kind: 'seconds', start: 0, duration: 0.1, rate: 50000 };
    const values = { amplitude: 2, bias: -1, carrier: hz(1, 'kHz'), duty: 50, modulation: hz(50), depth: 40, noise: 0 };
    const formula = signalFormula('spwm', values, fast);
    const y = evaluate(formula, 1, fast);
    ok(y.every(v => v === -1 || v === 1), 'sine PWM: the bias and the bias plus the height, −1 and 1');
    // A sample is high while the carrier's phase is below the duty of that
    // instant (natural sampling).
    let wrong = 0;
    for (let i = 0; i < y.length; i++) {
        const t = i / 50000;
        const phase = (1000 * t) % 1;
        const duty = 0.5 + 0.4 * Math.sin(2 * Math.PI * 50 * t);
        if (Math.abs(phase - duty) > 1e-9 && y[i] !== (phase < duty ? 1 : -1)) wrong++;
    }
    ok(wrong === 0, `sine PWM: high while the carrier's phase is below the duty (${wrong} samples otherwise)`);
    // Its mean over one switching period follows the sine: what a low-pass
    // filter would give back.
    let worst = 0;
    for (let start = 0; start + 50 <= y.length; start += 50) {
        let high = 0;
        for (let i = start; i < start + 50; i++) high += (y[i] + 1) / 2;
        const duty = 0.5 + 0.4 * Math.sin(2 * Math.PI * 50 * ((start + 25) / 50000));
        worst = Math.max(worst, Math.abs(high / 50 - duty));
    }
    ok(worst < 0.05, `sine PWM: the mean of a switching period is the duty at its middle, within 5 % (${worst.toFixed(3)})`);
    ok(signalNotices('spwm', values, fast).length === 0, 'sine PWM: 50 samples a period, a slow modulation, no overmodulation: nothing to say');

    const few = signalNotices('spwm', values, AXIS);
    ok(few.length === 1 && few[0].key === 'createDataPwmFewSamples' && few[0].samples === 1 && few[0].suggestHz === 20000, 'sampled at 1 kHz, a 1 kHz carrier: too few samples, and 20 kHz suggested');
    const quick = signalNotices('spwm', { ...values, modulation: hz(200) }, fast);
    ok(quick.some(notice => notice.key === 'createDataPwmModulationFast'), 'a modulation not ten times below the carrier is said');
    const over = signalNotices('spwm', { ...values, duty: 70, depth: 40 }, fast);
    ok(over.some(notice => notice.key === 'createDataPwmClipped'), 'a duty past 100 % is said');
    const clipped = signalFormula('spwm', { ...values, duty: 70, depth: 40 }, fast);
    ok(/min\(/.test(clipped) && !/max\(/.test(clipped), 'and held at 100 % in the formula');
    const peak = evaluate(clipped, 1, fast);
    ok(peak.every(v => v === -1 || v === 1), 'still pulses');
    ok(signalFormula('spwm', { ...values, depth: 0 }, fast).indexOf('sin(') < 0, 'no deviation: a plain PWM');
    const unipolar = evaluate(signalFormula('spwm', { ...values, amplitude: 1, bias: 0 }, fast), 1, fast);
    ok(unipolar.every(v => v === 0 || v === 1), 'a height of 1 and no bias: 0 and 1');
    ok(defaultValues(signalCard('spwm'), AXIS).bias === -1 && defaultValues(signalCard('spwm'), AXIS).amplitude === 2, 'by default from −1 to 1');
    ok(presetsFor(signalCard('spwm'), 'seconds').every(preset => !preset.values.noise), 'no quick start with noise: the control is there for it');
    ok(signalNotices('spwm', defaultValues(signalCard('spwm'), AXIS), AXIS).length === 0, 'the defaults on the default axis say nothing');
}

console.log(`generator: ${checks} checks passed`);
