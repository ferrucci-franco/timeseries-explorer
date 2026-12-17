// The commands an AI assistant can call (src/ai/command-catalog.js), the
// validator of their arguments (src/ai/validate.js) and the summaries their
// answers carry (src/ai/result-summary.js): pure modules, checked in Node.
// Also that the catalog offers only what the app's own code accepts: each
// choice of a setting is one the app's normalizer keeps as it is.
// docs/ai-control-design.md, section 12.
import assert from 'node:assert/strict';
import {
    COMMANDS, COMMAND_NAMES, SCHEMA_DEFS, PRIVACY_LEVELS, DEFAULT_PRIVACY_LEVEL, privacyAllows,
    FFT_WINDOWS, FFT_ZERO_PADDING, FFT_AMPLITUDE_SCALES, FFT_X_AXIS,
    HISTOGRAM_BIN_MODE, HISTOGRAM_VALUE_RANGE, HISTOGRAM_NORMALIZATION, HISTOGRAM_BAR_MODE, HISTOGRAM_MAX_BINS,
    commandByName, inputSchemaOf, toolList, PLOT_TYPE_KEYS,
} from '../src/ai/command-catalog.js';
import { PLOT_TYPES } from '../src/plots/plot-type-gallery.js';
import { validate, describeErrors } from '../src/ai/validate.js';
import {
    spectrumPeaks, fftSpectrumSummary, histogramSummary, axisValueIn, axisValueOut, capText, fingerprint,
} from '../src/ai/result-summary.js';
import { normalizeFftWindow, normalizeFftScale, normalizeZeroPaddingFactor } from '../src/utils/fft.js';
import { normalizeFftXAxisMode, FFT_X_AXIS_MODES } from '../src/utils/fft-period-axis.js';
import {
    HISTOGRAM_BIN_MODES, HISTOGRAM_VALUE_RANGE_MODES, HISTOGRAM_NORMALIZATIONS, HISTOGRAM_BAR_MODES,
    HISTOGRAM_MANUAL_MAX_BINS,
} from '../src/utils/histogram.js';

let failures = 0;
function test(name, fn) {
    try {
        fn();
        console.log(`ok   ${name}`);
    } catch (error) {
        failures += 1;
        console.error(`FAIL ${name}\n     ${error?.stack || error}`);
    }
}

const check = (name, args) => validate(inputSchemaOf(commandByName(name)), args);
const ok = (name, args) => {
    const result = check(name, args);
    assert.ok(result.ok, `${name} ${JSON.stringify(args)} should pass: ${describeErrors(result.errors)}`);
};
const bad = (name, args, pattern) => {
    const result = check(name, args);
    assert.ok(!result.ok, `${name} ${JSON.stringify(args)} should fail`);
    if (pattern) assert.match(describeErrors(result.errors), pattern);
};

// ─── The catalog ────────────────────────────────────────────────────────────

test('the commands, each named, described and with an object schema', () => {
    assert.deepEqual(COMMAND_NAMES, [
        'get_state', 'capture_plot', 'add_signal', 'remove_signal', 'set_x_range', 'undo_view', 'set_plot_options', 'set_plot_type', 'create_plot', 'clear_plot',
        'remove_plot', 'set_analysis', 'get_analysis_result', 'cancel_analysis', 'run_python', 'plot_python_variable', 'close_file',
    ]);
    for (const command of COMMANDS) {
        assert.match(command.name, /^[a-z_]+$/);
        assert.ok(command.description.length > 40, command.name);
        assert.equal(command.inputSchema.type, 'object');
        assert.equal(command.inputSchema.additionalProperties, false);
        assert.ok(['never', 'once', 'if-needed', 'always'].includes(command.confirm));
        assert.ok(PRIVACY_LEVELS.includes(command.privacy));
        for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
            assert.equal(typeof command.annotations[hint], 'boolean', `${command.name}.${hint}`);
        }
    }
});

test('what destroys asks first; what only reads never does', () => {
    for (const command of COMMANDS) {
        if (command.annotations.destructiveHint) assert.equal(command.confirm, 'always', command.name);
        if (command.annotations.readOnlyHint) assert.equal(command.confirm, 'never', command.name);
    }
    assert.equal(commandByName('close_file').confirm, 'always');
    assert.equal(commandByName('run_python').confirm, 'once');
    assert.equal(commandByName('run_python').privacy, 'python');
});

test('every schema stands alone: each $ref resolves inside it', () => {
    for (const tool of toolList()) {
        const refs = JSON.stringify(tool.inputSchema).match(/#\/\$defs\/\w+/g) || [];
        for (const ref of refs) {
            const name = ref.split('/').pop();
            assert.ok(tool.inputSchema.$defs?.[name], `${tool.name}: ${ref}`);
        }
        assert.equal(tool.inputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
        assert.equal(tool.annotations.title, tool.title);
    }
});

test('the privacy levels are ordered, results by default', () => {
    assert.equal(DEFAULT_PRIVACY_LEVEL, 'results');
    assert.ok(privacyAllows('python', 'structure'));
    assert.ok(privacyAllows('results', 'results'));
    assert.ok(!privacyAllows('structure', 'results'));
    assert.ok(!privacyAllows('results', 'python'));
    assert.ok(!privacyAllows('bogus', 'structure'));
});

// ─── The catalog against the app ────────────────────────────────────────────

test('Fourier choices are the ones the app keeps as they are', () => {
    for (const value of FFT_WINDOWS) assert.equal(normalizeFftWindow(value), value);
    for (const value of FFT_AMPLITUDE_SCALES) assert.equal(normalizeFftScale(value), value);
    for (const value of FFT_ZERO_PADDING) assert.equal(normalizeZeroPaddingFactor(value), value);
    for (const value of FFT_X_AXIS) assert.equal(normalizeFftXAxisMode(value), value);
    assert.deepEqual([...FFT_X_AXIS].sort(), [...FFT_X_AXIS_MODES].sort());
});

test('histogram choices are the app\'s, and so is the most bins', () => {
    assert.deepEqual(new Set(HISTOGRAM_BIN_MODE), HISTOGRAM_BIN_MODES);
    assert.deepEqual(new Set(HISTOGRAM_VALUE_RANGE), HISTOGRAM_VALUE_RANGE_MODES);
    assert.deepEqual(new Set(HISTOGRAM_NORMALIZATION), HISTOGRAM_NORMALIZATIONS);
    assert.deepEqual(new Set(HISTOGRAM_BAR_MODE), HISTOGRAM_BAR_MODES);
    assert.equal(HISTOGRAM_MAX_BINS, HISTOGRAM_MANUAL_MAX_BINS);
    assert.equal(SCHEMA_DEFS.HistogramParams.properties.binCount.maximum, HISTOGRAM_MANUAL_MAX_BINS);
});

// ─── The validator, on the commands ─────────────────────────────────────────

test('get_state', () => {
    ok('get_state', {});
    ok('get_state', { detail: 'full' });
    bad('get_state', { detail: 'everything' }, /detail/);
    bad('get_state', { extra: 1 }, /extra/);
});

test('add_signal: plots by id, "active" or index; signals by file and name', () => {
    ok('add_signal', { plot: 'active', signals: [{ name: 'T' }] });
    ok('add_signal', { plot: 'p_abc123', signals: [{ file: 'f1', name: 'T' }, { file: 'f2', name: 'u' }], axis: 'y2' });
    ok('add_signal', { plot: { index: 2 }, signals: [{ name: 'T' }] });
    bad('add_signal', { plot: 'active' }, /signals/);
    bad('add_signal', { plot: 'active', signals: [] });
    bad('add_signal', { plot: { index: 0 }, signals: [{ name: 'T' }] });
    bad('add_signal', { plot: 'plot one', signals: [{ name: 'T' }] });
    bad('add_signal', { plot: 'active', signals: [{ file: 'one', name: 'T' }] });
    bad('add_signal', { plot: 'active', signals: [{ name: '' }] });
    bad('add_signal', { plot: 'active', signals: [{ name: 'T', unit: 'K' }] });
    bad('add_signal', { plot: 'active', signals: Array.from({ length: 25 }, (_, i) => ({ name: `s${i}` })) });
});

test('set_analysis: the params of the analysis asked, and no other', () => {
    ok('set_analysis', { plot: 'active', analysis: 'fft' });
    ok('set_analysis', { plot: 'active', analysis: 'fft', params: { windowType: 'hann', zeroPaddingFactor: 4, removeMean: true } });
    ok('set_analysis', { plot: 'active', analysis: 'histogram', params: { binMode: 'count', binCount: 50, normalization: 'density' } });
    ok('set_analysis', { plot: 'active', analysis: 'fft', range: { full: true }, wait_s: 10 });
    ok('set_analysis', { plot: 'active', analysis: 'histogram', range: { start: 0, end: 10.5 } });
    ok('set_analysis', { plot: 'active', analysis: 'fft', range: { start: '2024-01-01T00:00:00Z', end: '2024-02-01T00:00:00Z' } });
    ok('set_analysis', { plot: 'active', analysis: 'none' });
    bad('set_analysis', { plot: 'active', analysis: 'fft', params: { binCount: 10 } }, /binCount/);
    bad('set_analysis', { plot: 'active', analysis: 'histogram', params: { windowType: 'hann' } }, /windowType/);
    bad('set_analysis', { plot: 'active', analysis: 'fft', params: { zeroPaddingFactor: 3 } }, /zeroPaddingFactor/);
    bad('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: HISTOGRAM_MAX_BINS + 1 } });
    bad('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 2.5 } });
    bad('set_analysis', { plot: 'active', analysis: 'histogram', params: { binWidth: 0 } });
    bad('set_analysis', { plot: 'active', analysis: 'none', params: {} });
    bad('set_analysis', { plot: 'active', analysis: 'none', range: { full: true } });
    bad('set_analysis', { plot: 'active', analysis: 'heatmap' }, /analysis/);
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { full: false } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { start: 0 } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { start: 'yesterday', end: 'today' } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', wait_s: 1000 });
});

test('the plot commands', () => {
    ok('create_plot', {});
    ok('create_plot', { plot: 'active', direction: 'right' });
    ok('create_plot', { grid: { rows: 2, cols: 3 } });
    bad('create_plot', { direction: 'left' });
    bad('create_plot', { grid: { rows: 5, cols: 1 } });
    bad('create_plot', { grid: { rows: 2 } });
    ok('remove_plot', { plot: { index: 2 } });
    bad('remove_plot', {});
    ok('clear_plot', { plot: 'p_ab1' });
    ok('remove_signal', { plot: 'active', signal: { name: 'a' } });
    bad('remove_signal', { plot: 'active', signal: 'a' });
    ok('set_x_range', { plot: 'active', range: { full: true } });
    ok('set_x_range', { plot: 'active', range: { start: 0, end: 2.5 } });
    ok('set_x_range', { plot: 'active', range: { start: '2024-01-01T00:00:00Z', end: '2024-01-02T00:00:00Z' } });
    bad('set_x_range', { plot: 'active' });
    bad('set_x_range', { plot: 'active', range: { start: 0 } });
    ok('undo_view', { plot: 'active' });
    ok('capture_plot', { plot: 'active' });
    ok('capture_plot', { plot: 'active', chart: 'spectrum', width: 400 });
    bad('capture_plot', { plot: 'active', chart: 'everything' });
    bad('capture_plot', { plot: 'active', width: 50 });
    assert.equal(commandByName('capture_plot').privacy, 'python');
    ok('set_plot_options', { plot: 'active', stacked: true, show_gaps: false });
    ok('set_plot_options', { plot: 'active' });
    bad('set_plot_options', { plot: 'active', log_x: true });
    bad('set_plot_options', { plot: 'active', stacked: 'yes' });
    ok('set_plot_type', { plot: 'active', type: 'phase2d' });
    bad('set_plot_type', { plot: 'active', type: 'fft' });
    bad('set_plot_type', { plot: 'active' });
    assert.equal(commandByName('set_plot_type').confirm, 'if-needed');
    assert.deepEqual(PLOT_TYPE_KEYS, PLOT_TYPES.map(type => type.key), 'set_plot_type offers the gallery\'s types');
    ok('get_analysis_result', { plot: 'active' });
    ok('get_analysis_result', { plot: { index: 1 }, wait_s: 30 });
    bad('get_analysis_result', { plot: 'active', wait_s: -1 });
    bad('get_analysis_result', {});
    assert.equal(commandByName('get_analysis_result').annotations.readOnlyHint, true);
    assert.equal(commandByName('get_analysis_result').privacy, 'results');
    ok('cancel_analysis', { plot: 'active' });
    bad('cancel_analysis', { plot: 'active', wait_s: 3 });
    assert.equal(commandByName('cancel_analysis').confirm, 'never');
    assert.equal(commandByName('cancel_analysis').privacy, 'structure');
    assert.equal(commandByName('remove_plot').confirm, 'always');
    assert.equal(commandByName('clear_plot').confirm, 'always');
    assert.equal(commandByName('create_plot').confirm, 'if-needed');
});

test('run_python and close_file', () => {
    ok('run_python', { code: 'print(1)' });
    ok('run_python', { code: 'x = 1', timeout_s: 30, figures: 'none' });
    bad('run_python', { code: '' });
    bad('run_python', { code: 'x', timeout_s: 0 });
    bad('run_python', { code: 'x', figures: 'svg' });
    ok('run_python', { code: 'x = 1', script: 'pendulum energy.py' });
    bad('run_python', { code: 'x = 1', script: 'notes.txt' });
    bad('run_python', { code: 'x = 1', script: 'a/b.py' });
    bad('run_python', { code: 'x = 1', script: 'C:\\b.py' });
    bad('run_python', { code: 'x = 1', script: '.py' });
    // "load": the signals of one file into Python before the code runs.
    ok('run_python', { load: { signals: 'all' } });
    ok('run_python', { load: { file: 'f2', signals: ['a', 'b'], form: 'pandas' }, code: 'df.describe()' });
    bad('run_python', { load: { signals: [] } });
    bad('run_python', { load: { signals: 'some' } });
    bad('run_python', { load: { signals: ['a'], form: 'polars' } });
    bad('run_python', { load: { file: 'data.csv', signals: ['a'] } });
    bad('run_python', { load: { names: ['a'] } });
    // plot_python_variable: a plot or "new", a variable, its X axis.
    ok('plot_python_variable', { plot: 'new', name: 'spec', x: 'f' });
    ok('plot_python_variable', { plot: 'active', name: 'sig', column: 'Etot', axis: 'y2' });
    ok('plot_python_variable', { plot: { index: 2 }, name: 'x', x: 'tsim', x_seconds: true });
    bad('plot_python_variable', { plot: 'new' });
    bad('plot_python_variable', { plot: 'old', name: 'x' });
    bad('plot_python_variable', { plot: 'new', name: 'x', x: '' });
    bad('plot_python_variable', { plot: 'new', name: 'x', color: 'red' });
    ok('close_file', { file: 'f3' });
    bad('close_file', {});
    bad('close_file', { file: 'f3', force: true });
});

test('validator: types, numbers and messages', () => {
    const schema = { type: 'object', properties: { n: { type: 'number' }, i: { type: 'integer' } } };
    assert.ok(validate(schema, { n: 1.5, i: 2 }).ok);
    assert.ok(!validate(schema, { n: Infinity }).ok);
    assert.ok(!validate(schema, { n: '1' }).ok);
    assert.ok(!validate(schema, { i: 1.5 }).ok);
    assert.ok(validate(schema, { n: 3 }).ok, 'an integer is a number');
    assert.ok(!validate(schema, []).ok, 'an array is not an object');
    assert.ok(!validate(schema, null).ok);
    const enumErrors = validate({ enum: ['a', 'b'] }, 'c').errors;
    assert.deepEqual(enumErrors[0].allowed, ['a', 'b']);
});

// ─── The summaries ──────────────────────────────────────────────────────────

test('spectral peaks: local maxima, DC left out, largest first, bounded', () => {
    const f = Float64Array.from({ length: 101 }, (_, i) => i * 0.5);
    const a = new Float64Array(101);
    a[0] = 100; // DC
    a[10] = 5; a[11] = 3;
    a[40] = 9; a[39] = 2; a[41] = 2;
    a[70] = 1;
    a[60] = NaN;
    const peaks = spectrumPeaks(f, a, { count: 2 });
    assert.deepEqual(peaks.map(p => p.bin), [40, 10]);
    assert.equal(peaks[0].frequency, 20);
    assert.equal(peaks[0].period, 0.05);
    const summary = fftSpectrumSummary({ fileId: 'f1', varName: 'x', frequencies: f, amplitudes: a });
    assert.deepEqual(summary.signal, { file: 'f1', name: 'x' });
    assert.equal(summary.bins, 101);
    assert.equal(summary.resolution_hz, 0.5);
    assert.equal(summary.max_frequency_hz, 50);
    assert.ok(summary.peaks.length <= 10);
});

test('histogram summary: the bins and the fullest of each signal', () => {
    const spec = { edges: [0, 1, 2, 3, 4], k: 4, width: 1, lo: 0, hi: 4, method: 'fd' };
    const summary = histogramSummary(spec, [{
        fileId: 'f1', varName: 'x', name: 'x', nFinite: 10, nInvalid: 1, nBinned: 9, underflow: 1, overflow: 0, counts: [1, 5, 0, 3],
    }], { top: 2 });
    assert.deepEqual(summary.bins, { count: 4, width: 1, from: 0, to: 4, method: 'fd' });
    assert.deepEqual(summary.signals[0].fullest_bins, [{ from: 1, to: 2, count: 5 }, { from: 3, to: 4, count: 3 }]);
    assert.equal(summary.signals[0].below_range, 1);
    assert.equal(summary.signals[0].not_finite, 1);
});

test('axis values: ISO dates on a calendar axis, numbers otherwise', () => {
    const ms = Date.UTC(2024, 2, 1, 12, 0, 0);
    assert.equal(axisValueOut(ms, 'calendar'), '2024-03-01T12:00:00.000Z');
    assert.deepEqual(axisValueIn('2024-03-01T12:00:00Z', 'calendar'), { value: ms });
    assert.ok(axisValueIn(5, 'calendar').error);
    assert.ok(axisValueIn('2024-03-01', 'seconds').error);
    assert.deepEqual(axisValueIn(2.5, 'seconds'), { value: 2.5 });
    assert.equal(axisValueOut(NaN, 'seconds'), null);
});

test('text caps and fingerprints', () => {
    assert.deepEqual(capText('abcdef', 3), { text: 'abc', cut: true });
    assert.deepEqual(capText('ab', 3), { text: 'ab', cut: false });
    assert.equal(fingerprint({ a: 1 }), fingerprint({ a: 1 }));
    assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 2 }));
});

if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
}
console.log('\nAI catalog tests passed.');
