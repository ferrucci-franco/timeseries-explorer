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
import { axisLength, axisStepSeconds, buildAxis, normalizeAxis, sameAxis } from '../src/generator/axis.js';
import { envelopeOf, generateSignals } from '../src/generator/generate.js';
import { GENERATED_LIMITS, GENERATE_INLINE_SAMPLES, generatedLimits } from '../src/generator/limits.js';
import {
    SIGNAL_CARDS, aliasedFrequencies, defaultValues, formulaNumber, paramRange, presetValues, signalCard,
    signalFormula, uniqueSignalName, zoomSamples,
} from '../src/generator/signals.js';
import { compileFormula } from '../src/expr/compile.js';
import { noiseSeries } from '../src/expr/noise.js';
import translations from '../src/i18n/translations.js';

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
    equal(axisStepSeconds(axis), 0.001);
    bitwise(buildAxis(axis, { offset: 300, length: 50 }), time.slice(300, 350), 'a part of the axis is that part of the whole');
    const shifted = buildAxis({ ...axis, start: 5 });
    equal(shifted[0], 5); equal(shifted[10], 5 + 10 / 1000);
    equal(axisLength({ kind: 'seconds', duration: 5 * 365 * 86400, rate: 1 / 60 }), 2628000, 'five years at one minute');
    equal(axisLength({ kind: 'seconds', duration: 0.0001, rate: 10 }), 2, 'never fewer than two samples');
    ok(sameAxis(axis, { duration: 1, rate: 1000 }) && !sameAxis(axis, { ...axis, rate: 500 }) && !sameAxis(axis, { ...axis, start: 1 }), 'same axis');
    const defaults = normalizeAxis();
    ok(defaults.kind === 'seconds' && defaults.duration === 1 && defaults.rate === 1000 && defaults.start === 0, 'the default axis');
    // A calendar axis, for the scenarios to come: epoch milliseconds, UTC.
    const calendar = { kind: 'calendar', start: Date.UTC(2025, 0, 1), step: 3600, duration: 2 * 86400 };
    equal(axisLength(calendar), 48, 'two days of hours');
    const hours = buildAxis(calendar);
    equal(hours[0], Date.UTC(2025, 0, 1)); equal(hours[47], Date.UTC(2025, 0, 2, 23));
    equal(axisStepSeconds(calendar), 3600);
    ok(!sameAxis(calendar, axis) && sameAxis(calendar, { ...calendar }), 'a calendar axis is not a seconds axis');
    equal(axisLength({ kind: 'calendar', start: 0, step: 60, duration: 5 * 365 * 86400 }), 2628000, 'five years of minutes');
}

// ── Formula numbers ─────────────────────────────────────────────────────────
for (const [value, text] of [[1, '1'], [0.1, '0.1'], [50, '50'], [0.30000000000000004, '0.3'], [1 / 3, '0.333333'], [1000, '1000'],
    [44100, '44100'], [-2.5, '-2.5'], [0, '0'], [-0, '0'], [1e-7, '1e-7'], [123456789, '123457000'], [47.5, '47.5'], [0.00015, '0.00015']]) {
    equal(formulaNumber(value), text, `formulaNumber(${value})`);
}

// ── The cards ───────────────────────────────────────────────────────────────
const AXIS = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
const TIME = buildAxis(AXIS);
const evaluate = (formula, seed = 1, axis = AXIS) => {
    const time = buildAxis(axis);
    return compileFormula(formula, { time: { data: time } }, () => 'series').run({ time }, {}, time.length, { seed });
};
const formulaOf = (id, values, axis = AXIS) => signalFormula(id, values, axis);

// The formulas, as the page shows them.
for (const [id, values, text] of [
    ['sine', {}, 'sin(2*pi*50*time)'],
    ['sine', { amplitude: 1.5, frequency: 50, noise: 0.2 }, '1.5 * sin(2*pi*50*time) + 0.2 * randn()'],
    ['sine', { amplitude: 2, frequency: 5, phase: 30, offset: -1 }, '2 * sin(2*pi*5*time + 30*pi/180) - 1'],
    ['sine', { phase: -90 }, 'sin(2*pi*50*time - 90*pi/180)'],
    ['tones', {}, 'sin(2*pi*50*time) + 0.5 * sin(2*pi*120*time)'],
    ['tones', { a1: 0, a2: 0, a3: 0 }, '0 * time'],
    ['tones', { a3: 0.2, noise: 0.5 }, 'sin(2*pi*50*time) + 0.5 * sin(2*pi*120*time) + 0.2 * sin(2*pi*300*time) + 0.5 * randn()'],
    ['square', {}, '2 * step(0.5 - mod(50*time, 1)) - 1'],
    ['square', { amplitude: 3, duty: 25 }, '3 * (2 * step(0.25 - mod(50*time, 1)) - 1)'],
    ['triangle', {}, '1 - 4 * abs(mod(50*time + 0.25, 1) - 0.5)'],
    ['triangle', { amplitude: 2, frequency: 5 }, '2 * (1 - 4 * abs(mod(5*time + 0.25, 1) - 0.5))'],
    ['sawtooth', {}, '2 * mod(50*time, 1) - 1'],
    ['step', {}, 'step(time - 0.2)'],
    ['step', { amplitude: -2, at: 0, offset: 2 }, '-2 * step(time) + 2'],
    ['ramp', {}, 'time'],
    ['ramp', { slope: 2, at: 0.3, offset: 1 }, '2 * max(time - 0.3, 0) + 1'],
    ['chirp', {}, 'sin(2*pi*(5*time + 47.5*time^2))'],
    ['chirp', { f0: 100, f1: 5 }, 'sin(2*pi*(100*time - 47.5*time^2))'],
    ['chirp', { f0: 20, f1: 20, amplitude: 2 }, '2 * sin(2*pi*(20*time))'],
    ['noise', {}, 'randn()'],
    ['noise', { level: 0.5, offset: 1 }, '0.5 * randn() + 1'],
    ['noise', { kind: 'uniform' }, '2*rand() - 1'],
    ['noise', { kind: 'uniform', level: 3, offset: -1 }, '3 * (2*rand() - 1) - 1'],
    ['noise', { kind: 'uniform', level: 1, offset: 2 }, '(2*rand() - 1) + 2'],
    ['walk', {}, 'cumsum(randn())'],
    ['walk', { stepSize: 0.1 }, '0.1 * cumsum(randn())'],
    ['walk', { stepSize: 2, drift: 0.1 }, 'cumsum(2 * randn() + 0.1)'],
    ['custom', {}, 'sin(2*pi*5*time) * sin(2*pi*50*time)'],
]) {
    equal(formulaOf(id, values), text, `${id} ${JSON.stringify(values)}`);
}
// A dataset that does not start at zero: the signal starts where it does.
equal(signalFormula('sine', {}, { ...AXIS, start: 5 }), 'sin(2*pi*50*(time - 5))', 'the time since the start');
equal(signalFormula('ramp', { at: 0.2 }, { ...AXIS, start: -1 }), 'max((time + 1) - 0.2, 0)');
// The chirp's sweep rate follows the duration.
equal(signalFormula('chirp', {}, { ...AXIS, duration: 10 }), 'sin(2*pi*(5*time + 4.75*time^2))', 'a chirp over ten seconds');

// The values, against the definition of each shape written independently.
{
    const frac = x => x - Math.floor(x);
    close(evaluate(formulaOf('sine', { amplitude: 2, frequency: 5, phase: 30, offset: -1 })),
        TIME.map(t => 2 * Math.sin(2 * Math.PI * 5 * t + Math.PI / 6) - 1), 1e-12, 'sine');
    close(evaluate(formulaOf('tones', { a3: 0.2 })),
        TIME.map(t => Math.sin(2 * Math.PI * 50 * t) + 0.5 * Math.sin(2 * Math.PI * 120 * t) + 0.2 * Math.sin(2 * Math.PI * 300 * t)), 1e-12, 'tones');
    for (const duty of [50, 25, 10, 90]) {
        const square = evaluate(formulaOf('square', { frequency: 5, duty }));
        ok(square.every(v => v === 1 || v === -1), `square, ${duty} %: strictly ±1`);
        const high = square.filter(v => v === 1).length / square.length;
        ok(Math.abs(high - duty / 100) <= 0.011, `square, ${duty} %: high ${high} of the time`);
        ok(square[0] === 1 && square[Math.round(duty * 2) - 3] === 1 && square[Math.round(duty * 2) + 2] === -1 && square[199] === -1, `square, ${duty} %: high first, then low`);
    }
    close(evaluate(formulaOf('triangle', { amplitude: 2, frequency: 5 })),
        TIME.map(t => 2 * (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * 5 * t))), 1e-9, 'triangle: rises from zero like a sine');
    {
        const saw = evaluate(formulaOf('sawtooth', { frequency: 4 }));
        close(saw, TIME.map(t => 2 * frac(4 * t) - 1), 1e-12, 'sawtooth');
        ok(saw[0] === -1 && saw[249] > 0.99 && saw[250] === -1, 'sawtooth: from −1 up to 1, then back');
    }
    bitwise(evaluate(formulaOf('step', { amplitude: 3, at: 0.2, offset: 1 })), TIME.map(t => (t - 0.2 >= 0 ? 4 : 1)), 'step');
    close(evaluate(formulaOf('ramp', { slope: 2, at: 0.3, offset: 1 })), TIME.map(t => 2 * Math.max(t - 0.3, 0) + 1), 1e-12, 'ramp');
    close(evaluate(formulaOf('chirp', { f0: 5, f1: 100 })), TIME.map(t => Math.sin(2 * Math.PI * (5 * t + 47.5 * t * t))), 1e-9, 'chirp');
    bitwise(evaluate(formulaOf('noise', { level: 0.5, offset: 1 }), 7), noiseSeries('randn', 7, 0, 1000).map(v => 0.5 * v + 1), 'gaussian noise');
    bitwise(evaluate(formulaOf('noise', { kind: 'uniform', level: 3 }), 7), noiseSeries('rand', 7, 0, 1000).map(v => 3 * (2 * v - 1)), 'uniform noise');
    {
        const walk = evaluate(formulaOf('walk', { stepSize: 0.1 }), 7);
        const z = noiseSeries('randn', 7, 0, 1000);
        let acc = 0;
        bitwise(walk, z.map(v => 0.1 * (acc += v)), 'random walk');
    }
    // floor() and mod(), the two the shapes are written with.
    const probe = Float64Array.from([-2.5, -1, -0.5, 0, 0.25, 1, 1.75, 7.5]);
    const run = formula => compileFormula(formula, { x: { data: probe } }, () => 'series').run({ x: probe }, {}, probe.length);
    bitwise(run('floor(x)'), Float64Array.from([-3, -1, -1, 0, 0, 1, 1, 7]), 'floor');
    bitwise(run('mod(x, 1)'), Float64Array.from([0.5, 0, 0.5, 0, 0.25, 0, 0.75, 0.5]), 'mod(x, 1) is the position in the period');
    bitwise(run('mod(x, 2)'), Float64Array.from([1.5, 1, 1.5, 0, 0.25, 1, 1.75, 1.5]), 'mod takes the sign of the step');
    bitwise(run('mod(x, -2)'), Float64Array.from([-0.5, -1, -0.5, 0, -1.75, -1, -0.25, -0.5]), 'a negative step');
    ok(run('mod(x, 0)').every(Number.isNaN), 'mod(x, 0) is NaN');
}

// Every card and every preset: labels in every language, a formula the engine
// takes, finite values, controls inside their range.
{
    const languages = Object.keys(translations);
    equal(languages.join(','), 'en,fr,es,it,zh', 'the five languages');
    const translated = (key) => {
        for (const language of languages) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
    };
    const ids = new Set();
    for (const card of SIGNAL_CARDS) {
        ok(!ids.has(card.id), `card id ${card.id} is unique`);
        ids.add(card.id);
        translated(card.label);
        ok(/^[a-z]+$/.test(card.name), `${card.id}: a default name a formula can write bare`);
        equal(signalCard(card.id), card);
        const values = defaultValues(card, AXIS);
        for (const param of card.params) {
            translated(param.label);
            if (param.type === 'choice') {
                param.choices.forEach(choice => translated(choice.label));
                ok(param.choices.some(choice => choice.value === values[param.id]), `${card.id}.${param.id}: the default is one of the choices`);
                continue;
            }
            const range = paramRange(param, AXIS);
            ok(range.min < range.max && range.step !== 0, `${card.id}.${param.id}: a range`);
            ok(values[param.id] >= range.min && values[param.id] <= range.max, `${card.id}.${param.id}: the default ${values[param.id]} is in [${range.min}, ${range.max}]`);
            if (param.scale === 'log') ok(range.min > 0, `${card.id}.${param.id}: a logarithmic slider starts above zero`);
        }
        const sliders = card.params.filter(param => !param.shared).length;
        ok(card.custom ? sliders === 0 : sliders >= 2 && sliders <= 6, `${card.id}: ${sliders} controls of its own`);
        ok(card.presets.length >= 2, `${card.id}: presets`);
        const cases = [['defaults', values, AXIS, null], ...card.presets.map(preset => [
            preset.label, presetValues(card, preset, { ...AXIS, ...(preset.axis || {}) }), { ...AXIS, ...(preset.axis || {}) }, preset])];
        for (const [label, caseValues, axis, preset] of cases) {
            if (preset) translated(preset.label);
            const formula = preset?.formula || signalFormula(card.id, caseValues, axis);
            const result = generateSignals({ axis, signals: [{ formula, seed: 3 }] });
            equal(result.length, axisLength(axis));
            const { stats } = result.signals[0];
            ok(stats.finite === result.length && Number.isFinite(stats.min) && stats.max - stats.min >= 0, `${card.id}, ${label}: ${formula} gives finite values`);
            ok(card.id === 'tones' && label === 'defaults' ? true : stats.max > stats.min, `${card.id}, ${label}: not a flat line`);
            equal(aliasedFrequencies(card.id, caseValues, axis).length, 0, `${card.id}, ${label}: no frequency above Nyquist`);
            const zoom = zoomSamples(card.id, caseValues, axis);
            ok(zoom >= 2 && zoom <= result.length, `${card.id}, ${label}: a close-up of ${zoom} samples`);
        }
    }
    equal(SIGNAL_CARDS.map(card => card.id).join(','), 'sine,tones,square,triangle,sawtooth,step,ramp,chirp,noise,walk,custom', 'the signals family');
    deepEqualNumbers(aliasedFrequencies('sine', { frequency: 600 }, AXIS), [600], 'a tone above half the sample rate is reported');
    equal(aliasedFrequencies('tones', { f1: 50, a1: 1, f2: 900, a2: 0, f3: 700, a3: 1 }, AXIS).join(','), '700', 'a tone of amplitude zero is not');
    equal(zoomSamples('sine', { frequency: 50 }, AXIS), 80, 'four periods of 50 Hz at 1 kHz');
    equal(zoomSamples('noise', {}, AXIS), 400);
    equal(zoomSamples('sine', { frequency: 0.1 }, AXIS), 1000, 'never more than the signal');
    equal(uniqueSignalName('sine', []), 'sine'); equal(uniqueSignalName('sine', ['sine']), 'sine_2'); equal(uniqueSignalName('sine', ['sine', 'sine_2']), 'sine_3');
}
function deepEqualNumbers(a, b, message) { assert.deepEqual(Array.from(a), b, message); checks++; }

// ── generateSignals: the drawing and the spectrum ───────────────────────────
{
    const job = { axis: AXIS, signals: [{ name: 'a', formula: 'sin(2*pi*50*time)' }, { name: 'b', formula: 'a + 0.5 * randn()', seed: 9 }], envelope: 100, zoom: { samples: 80 }, spectrum: { maxSamples: 4096 } };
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
    ok(Math.abs(spectrum.nyquist - 500) < 1e-6, 'half the sample rate');
    const short = envelopeOf(TIME.slice(0, 50), result.signals[0].values.slice(0, 50), 100);
    ok(!short.reduced && short.x.length === 50, 'a short signal is drawn as it is');
    const only = generateSignals({ ...job, keepValues: false });
    ok(only.time === undefined && only.signals[0].values === undefined && only.signals[0].envelope, 'a preview needs no values back');
    assert.throws(() => generateSignals({ axis: AXIS, signals: [{ formula: 'sin(2*pi*nope)' }] }), /Unknown variable "nope"/);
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

// ── Limits ──────────────────────────────────────────────────────────────────
ok(GENERATED_LIMITS.full.warn < GENERATED_LIMITS.full.max && GENERATED_LIMITS.compact.warn < GENERATED_LIMITS.compact.max, 'a warning comes before the limit');
ok(GENERATED_LIMITS.compact.max <= GENERATED_LIMITS.full.max && generatedLimits(true) === GENERATED_LIMITS.compact && generatedLimits() === GENERATED_LIMITS.full, 'the phone layout has the lower limits');
ok(GENERATED_LIMITS.full.max >= 2628000 && GENERATED_LIMITS.compact.max >= 2628000, 'five years of minutes can be created in both layouts');
ok(GENERATE_INLINE_SAMPLES <= 200000, 'a long signal is not computed on the main thread');

// ── A generated dataset ─────────────────────────────────────────────────────
class Harness {
    constructor() {
        this.files = new Map();
        this._nextFileId = 1;
        this.plotManager = {
            files: new Map(),
            plots: new Map(),
            activeFileId: null,
            addFile(id, name, data, transform) { this.files.set(id, { name, data, transform, invertedVariables: new Set() }); this.activeFileId = id; },
            updateFileData(id, data) { this.files.get(id).data = data; },
            setActiveFile(id) { if (this.files.has(id)) this.activeFileId = id; },
            setFileTransform() {},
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
    _defaultFileTransform() { return {}; }
    _normalizeFileTransform(t) { return { ...(t || {}) }; }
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
    ok(recipe.version === 1 && recipe.family === 'signals' && recipe.axis.kind === 'seconds' && recipe.axis.start === 0, 'a recipe is complete');
    equal(normalizeGeneratedRecipe({ family: 'nope', axis: {} }).family, 'signals', 'an unknown family is the signals family');
}

const h = new Harness();
const recipe = { family: 'signals', axis: { kind: 'seconds', start: 0, duration: 2, rate: 500 } };
equal(h._nextGeneratedName(), 'Generated 1');
const fileId = h._registerGeneratedDataset(recipe, h._nextGeneratedName(), { deferUi: true });
equal(h._nextGeneratedName(), 'Generated 2', 'the next name');
const entry = h.files.get(fileId);
ok(entry.generated && entry.file === null && entry.extension === '' && typeof entry.syntheticBytes === 'function', 'a file entry with its recipe and no file');
ok(h._generatedRecipe(fileId) && h._generatedRecipe(entry) && !h._generatedRecipe('nope'), 'the recipe is found from the id or the entry');
const data = h.plotManager.files.get(fileId).data;
equal(data.metadata.timeName, 'time'); equal(data.metadata.numTimesteps, 1000); equal(data.variables.time.kind, 'abscissa');
equal(data.variables.time.description, '[s]', 'elapsed seconds');
bitwise(data.variables.time.data, buildAxis(recipe.axis), 'the time axis');

// Signals: formula variables, with their seeds.
const sineFormula = signalFormula('sine', { amplitude: 1.5, frequency: 50, noise: 0.2 }, recipe.axis);
const first = h._addGeneratedSignal(fileId, { name: 'sine', formula: sineFormula, seed: 12345 }, { deferUi: true });
ok(first.name === 'sine' && first.seed === 12345, 'the seed given is kept');
const second = h._addGeneratedSignal(fileId, { name: 'walk', formula: 'cumsum(randn())' }, { deferUi: true });
ok(Number.isInteger(second.seed), 'a signal with noise and no seed is given one');
const third = h._addGeneratedSignal(fileId, { name: 'clean', formula: 'sin(2*pi*50*time)' }, { deferUi: true });
equal(third.seed, undefined, 'a signal without noise has no seed');
const direct = generateSignals({ axis: recipe.axis, signals: [{ formula: sineFormula, seed: 12345 }, { formula: 'cumsum(randn())', seed: second.seed }] });
bitwise(data.variables.sine.data, direct.signals[0].values, 'the dataset holds what generateSignals computes');
bitwise(data.variables.walk.data, direct.signals[1].values, 'for every signal');
ok(data.variables.sine.derived && data.variables.sine.formula === sineFormula, 'a signal is a formula variable: it stays editable');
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
    version: 1, family: 'signals', axis: recipe.axis,
    signals: [{ name: 'sine', formula: sineFormula, seed: 12345 }, { name: 'walk', formula: 'cumsum(randn())', seed: second.seed }, { name: 'clean', formula: 'sin(2*pi*50*time)' }],
});
checks++;
ok(h._generatedTooltip(fileId).includes('2 s at 500 Hz') && h._generatedTooltip(fileId).includes(`sine = ${sineFormula}  (seed 12345)`), 'the badge says what the dataset is made of');
equal(h._generatedDatasetForAxis(recipe.axis), fileId, 'a signal on the same axis can join it');
equal(h._generatedDatasetForAxis({ ...recipe.axis, rate: 100 }), null, 'one on another axis cannot');
// Written out, it is a CSV of its signals.
{
    const text = new TextDecoder().decode(entry.syntheticBytes());
    const lines = text.trim().split('\n');
    equal(lines[0], 'time [s],sine,walk,clean'); equal(lines.length, 1001);
    equal(lines[2].split(',')[0], '0.002');
    equal(Number(lines[5].split(',')[1]), data.variables.sine.data[4], 'the CSV holds the values to the last digit');
}

// Reload: the same data, to the bit.
{
    const before = Object.fromEntries(['sine', 'walk', 'clean'].map(name => [name, Float64Array.from(data.variables[name].data)]));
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
    assert.deepEqual(meta.generated, { version: 1, family: 'signals', axis: recipe.axis });
    equal(meta.archivePath, null);
    assert.deepEqual(meta.derived, [
        { name: 'sine', formula: sineFormula, seed: 12345 },
        { name: 'walk', formula: 'cumsum(randn())', seed: second.seed },
        { name: 'clean', formula: 'sin(2*pi*50*time)' },
    ]);
    checks += 2;
    ok(!JSON.stringify(view).includes(String(current.variables.sine.data[7])), 'no values in the view');
    const project = h._createSessionSnapshot({ includeData: true });
    ok(project.files[0].generated && project.files[0].archivePath === null, 'a project keeps the recipe too, and no bytes');

    const restore = (app) => {
        const fileMap = app._matchSessionFiles(view);
        const created = app._restoreGeneratedFiles(view, fileMap);
        app._applySessionDerivedVariables(view, fileMap, { defer: true });
        app._reapplySessionGeneratedVariables(view, fileMap);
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
    for (const name of ['sine', 'walk', 'clean']) bitwise(restored.variables[name].data, current.variables[name].data, `restored ${name}`);
    equal(fresh.derivedByFile.get(restoredId).get('walk').seed, second.seed, 'the seed comes back with the definition');
    equal(fresh._missingSessionFiles(view, fileMap).length, 0, 'no file is missing');
    // In the app that still has it open: reused, not doubled.
    const reuse = restore(h);
    equal(reuse.created.length, 0, 'an open dataset with the same recipe is reused');
    equal(reuse.fileMap.get(meta.id), fileId);
    equal(h.files.size, 1);
    // A file that merely has the right variable names is not the dataset.
    const other = new Harness();
    other.files.set('f9', { name: 'run', extension: '.csv', transform: {} });
    other.plotManager.addFile('f9', 'run', { metadata: { timeName: 'time' }, variables: { time: { data: [0, 1], kind: 'abscissa' }, sine: { data: [0, 1] }, walk: { data: [0, 1] }, clean: { data: [0, 1] } } }, {});
    other._nextFileId = 10;
    const mixed = restore(other);
    ok(mixed.created.length === 1 && mixed.fileMap.get(meta.id) !== 'f9', 'a loaded file is never taken for a generated dataset');
    other._discardGeneratedFile(mixed.created[0]);
    ok(other.files.size === 1 && !other.derivedByFile.has(mixed.created[0]), 'a dataset made for a view that is not applied is dropped');
}

// A calendar axis registers the same way (the scenarios will use it).
{
    const c = new Harness();
    const id = c._registerGeneratedDataset({ family: 'signals', axis: { kind: 'calendar', start: Date.UTC(2025, 5, 1), step: 600, duration: 86400 } }, 'Days', { deferUi: true });
    const calendar = c.plotManager.files.get(id).data;
    ok(calendar.variables.time.timeKind === 'datetime' && calendar.metadata.timeKind === 'datetime' && calendar.metadata.numTimesteps === 144, 'a calendar axis is a date axis');
    equal(calendar.variables.time.data[1] - calendar.variables.time.data[0], 600000, 'in epoch milliseconds');
    c._addGeneratedSignal(id, { name: 'daily', formula: 'sin(2*pi*time/86400000)' }, { deferUi: true });
    ok(Math.abs(calendar.variables.daily.data[36] - Math.sin(2 * Math.PI * (calendar.variables.time.data[36] / 86400000))) < 1e-9, 'formulas read the axis');
    ok(c._generatedTooltip(id).includes('2025-06-01 00:00'), 'and the badge says when it starts');
}

console.log(`generator: ${checks} checks passed`);
