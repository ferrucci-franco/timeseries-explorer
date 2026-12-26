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
    commandByName, inputSchemaOf, validationSchemaOf, toolList, PLOT_TYPE_KEYS,
    ANALYSES, ANALYSIS_PARAMS, PROFILE_PERIOD, PROFILE_RENDER_MODE, INTEGRAL_METHOD, INTEGRAL_MISSING,
    INTEGRAL_GROUP_BY, INTEGRAL_SCALE, FIT_MODEL, TREND_EXP_MODEL, FIT_TIME_UNIT, FIT_MAX_ITEMS, PHASE2D_DISPLAY,
    DATA_TOOLS, DATA_TOOL_PARAMS, OUTLIER_REPLACEMENT, DERIVATIVE_METHOD, RUNNING_INTEGRAL_METHOD, INTEGRAL_GAP_POLICY,
    INTERPOLATE_METHOD, INTERPOLATE_EDGES, DETREND_METHOD, FILTER_FAMILY, FILTER_RESPONSE, FILTER_MODE, FILTER_INIT,
    INTERARRIVAL_EDGE, INTERARRIVAL_OUTPUT, INTERARRIVAL_PLACEMENT, INTERARRIVAL_RATE_UNIT,
    DATASET_TOOLS, RESAMPLE_GRID, RESAMPLE_PERIOD, RESAMPLE_METHOD, RESAMPLE_GAPS, XCORR_NORMALIZATION, COLLAPSE_AGGREGATE, HELP_TOPIC_SECTIONS, IN_APP_REMOVALS, DATASET_SHAPES,
    EXAMPLE_IDS, mcpToolList, inlineRefs,
} from '../src/ai/command-catalog.js';
import { EXAMPLES } from '../src/app/constants.js';
import { inlineSchema } from '../src/ai/providers.js';
import { RESAMPLE_GRID_MODES, RESAMPLE_METHODS, RESAMPLE_GAP_POLICIES, RESAMPLE_CALENDAR_PERIODS } from '../src/compute/kernels/regrid.js';
import { XCORR_NORMALIZATIONS, XCORR_DEFAULT_NORMALIZATION } from '../src/compute/kernels/xcorr.js';
import { COLLAPSE_AGGREGATES, COLLAPSE_DEFAULT_AGGREGATE } from '../src/compute/kernels/collapse-repeats.js';
import * as kernelShared from '../src/compute/kernels/shared.js';
import { INTERPOLATE_METHODS, INTERPOLATE_EDGE_POLICIES } from '../src/compute/kernels/interpolate.js';
import { DETREND_METHODS } from '../src/compute/kernels/detrend.js';
import { FILTER_MODES, FILTER_INIT_MODES } from '../src/compute/kernels/iir.js';
import { FILTER_DESIGN_FAMILIES, FILTER_DESIGN_RESPONSES } from '../src/compute/kernels/filter-design.js';
import { INTERARRIVAL_EDGES, INTERARRIVAL_OUTPUTS, INTERARRIVAL_PLACEMENTS, INTERARRIVAL_RATE_UNITS } from '../src/compute/kernels/interarrival.js';
import { FIT_MODELS } from '../src/utils/fit-models.js';
import { PHASE2D_DISPLAY_MODES, PHASE2D_FIT_MODELS, MARKER_SIZE_MIN, MARKER_SIZE_MAX, MARKER_OPACITY_MIN, MARKER_OPACITY_MAX } from '../src/plots/phase2d-state.js';
import { EXP_FAMILY_MODELS } from '../src/utils/exp-fit.js';
import { CURVE_FIT_MAX_FITS, CURVE_FIT_TIME_UNITS } from '../src/plots/curve-fit-state.js';
import { TREND_MAX_SEGMENTS } from '../src/plots/trend-state.js';
import { TEMPORAL_PROFILE_PERIODS } from '../src/utils/temporal-profile.js';
import { INTEGRAL_GROUPINGS, INTEGRAL_MISSING_POLICIES } from '../src/compute/kernels/definite-integral.js';
import { INTEGRAL_METHODS, INTEGRAL_SCALES, normalizeIntegralState } from '../src/utils/integral-presentation.js';
import { PLOT_TYPES } from '../src/plots/plot-type-gallery.js';
import { SIGNAL_CARDS } from '../src/generator/signals.js';
import { HELP_TOPICS } from '../src/app/help-topics.js';
import { validate, describeErrors } from '../src/ai/validate.js';
import { AI_CLIENTS, AI_SERVER_NAME, clientSnippet } from '../src/ai/clients.js';
import translations from '../src/i18n/translations.js';
import {
    spectrumPeaks, fftSpectrumSummary, histogramSummary, heatmapSummary, temporalProfileSummary, integralSummary, tableSummary, curveFitSummary, correlationSummary, axisValueIn, axisValueOut, capText, fingerprint,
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

const check = (name, args) => validate(validationSchemaOf(commandByName(name)), args);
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
        'get_state', 'list_variables', 'describe_signal', 'set_file_transform', 'get_cursors', 'set_cursors', 'capture_plot', 'add_signal', 'remove_signal', 'set_x_range', 'undo_view', 'set_plot_options', 'set_trace', 'set_view', 'set_animation', 'set_audio', 'set_dashboard', 'compare_across_files', 'set_plot_type', 'create_plot', 'set_layout', 'set_app_options', 'copy_to_clipboard', 'show_help', 'set_tab', 'clear_plot',
        'remove_plot', 'set_analysis', 'get_analysis_result', 'set_analysis_view', 'save_fit_as_signal', 'cancel_analysis', 'run_python', 'plot_python_variable', 'create_dataset', 'python_panel', 'set_map', 'remove_map_places', 'export_map', 'run_data_tool', 'create_formula', 'delete_variable', 'export', 'save_view', 'open_file', 'convert_to_parquet', 'set_file', 'set_variable', 'close_file',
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

test('no published schema has a combinator at its top (a client may refuse the tool)', () => {
    for (const tool of toolList()) {
        for (const key of ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']) {
            assert.ok(!(key in tool.inputSchema), `${tool.name}: ${key}`);
        }
        assert.equal(tool.inputSchema.type, 'object', tool.name);
    }
    // What the runner checks stays: set_analysis' per-analysis params.
    const published = toolList().find(tool => tool.name === 'set_analysis').inputSchema;
    for (const def of Object.values(ANALYSIS_PARAMS)) assert.ok(published.$defs[def], def);
    assert.ok(validationSchemaOf(commandByName('set_analysis')).allOf.length > 1);
});

test('MCP clients get every schema with its $refs written out (issue #581)', () => {
    const mcp = mcpToolList();
    assert.deepEqual(mcp.map(tool => tool.name), toolList().map(tool => tool.name));
    for (const tool of mcp) {
        const text = JSON.stringify(tool.inputSchema);
        assert.ok(!text.includes('$ref') && !text.includes('$defs'), tool.name);
        assert.equal(tool.inputSchema.type, 'object', tool.name);
    }
    // The same inlining as the chat panel's.
    for (const tool of toolList()) assert.deepEqual(inlineRefs(tool.inputSchema), inlineSchema(tool.inputSchema), tool.name);
    // set_analysis: each form of params names itself and its analysis, and shows its keys.
    const params = mcp.find(tool => tool.name === 'set_analysis').inputSchema.properties.params;
    assert.deepEqual(params.anyOf.map(form => form.title), Object.values(ANALYSIS_PARAMS));
    const histogram = params.anyOf.find(form => form.title === 'HistogramParams');
    assert.match(histogram.description, /"histogram"/);
    assert.ok(histogram.properties.binCount && histogram.properties.binMode);
    assert.match(params.description, /"histogram" takes HistogramParams/);
    // run_data_tool the same, and the calendar resample is in its description:
    // Codex showed its forms as "unknown" and found no "calendar" (#585).
    const run = mcp.find(tool => tool.name === 'run_data_tool');
    const toolParams = run.inputSchema.properties.params;
    assert.deepEqual(toolParams.anyOf.map(form => form.title), Object.values(DATA_TOOL_PARAMS));
    const resample = toolParams.anyOf.find(form => form.title === 'ResampleParams');
    assert.match(resample.description, /"resample"/);
    assert.ok(resample.properties.gridMode.enum.includes('calendar') && resample.properties.period);
    assert.match(toolParams.description, /"resample" takes ResampleParams/);
    assert.match(run.description, /gridMode "calendar", period "month"/);
});

test('export says it saves one plot, and how to get several signals in one file (issue #586)', () => {
    const text = commandByName('export').description;
    assert.match(text, /One plot a file/);
    assert.match(text, /stacked/);
});

test('open_file lists the app\'s examples (issue #578)', () => {
    assert.deepEqual(EXAMPLE_IDS, EXAMPLES.map(example => example.id));
    const example = inputSchemaOf(commandByName('open_file')).properties.example;
    assert.deepEqual(example.enum, EXAMPLE_IDS);
    for (const id of EXAMPLE_IDS) assert.ok(example.description.includes(id), id);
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

test('temporal profile and integral choices are the app\'s', () => {
    assert.deepEqual(new Set(PROFILE_PERIOD), TEMPORAL_PROFILE_PERIODS);
    assert.deepEqual(PROFILE_RENDER_MODE, ['columns', 'line', 'line-band']);
    assert.deepEqual(new Set(INTEGRAL_METHOD), INTEGRAL_METHODS);
    assert.deepEqual(new Set(INTEGRAL_MISSING), INTEGRAL_MISSING_POLICIES);
    assert.deepEqual(new Set(INTEGRAL_GROUP_BY), INTEGRAL_GROUPINGS);
    assert.deepEqual(new Set(INTEGRAL_SCALE), INTEGRAL_SCALES);
    // Every enum of IntegralParams survives the app's own reading of a state.
    for (const [key, schema] of Object.entries(SCHEMA_DEFS.IntegralParams.properties)) {
        for (const value of schema.enum || []) {
            assert.equal(normalizeIntegralState({ [key]: value }, INTEGRAL_MISSING_POLICIES, INTEGRAL_GROUPINGS)[key], value, `${key}: ${value}`);
        }
    }
});

test('curve fit and trend choices are the app\'s', () => {
    assert.deepEqual(new Set(['none', ...FIT_MODEL]), FIT_MODELS);
    assert.deepEqual(new Set(TREND_EXP_MODEL), new Set(['none', ...EXP_FAMILY_MODELS]));
    assert.deepEqual(FIT_TIME_UNIT, Object.keys(CURVE_FIT_TIME_UNITS));
    assert.equal(FIT_MAX_ITEMS, CURVE_FIT_MAX_FITS);
    assert.equal(FIT_MAX_ITEMS, TREND_MAX_SEGMENTS);
});

test('every analysis but none has its params', () => {
    assert.deepEqual(Object.keys(ANALYSIS_PARAMS), ANALYSES.filter(a => a !== 'none'));
    for (const def of Object.values(ANALYSIS_PARAMS)) assert.ok(SCHEMA_DEFS[def], def);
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

test('add_signal: "signals" or "pairs", not both, not neither', () => {
    ok('add_signal', { plot: 'active', pairs: [{ x: { name: 'u' }, y: { name: 'T' } }] });
    ok('add_signal', { plot: 'active', pairs: [{ x: { file: 'f1', name: 'u' }, y: { file: 'f1', name: 'T' }, z: { file: 'f1', name: 'v' } }] });
    bad('add_signal', { plot: 'active', signals: [{ name: 'T' }], pairs: [{ x: { name: 'u' }, y: { name: 'T' } }] });
    bad('add_signal', { plot: 'active', pairs: [] });
    bad('add_signal', { plot: 'active', pairs: [{ x: { name: 'u' } }] }, /y/);
    bad('add_signal', { plot: 'active', pairs: [{ x: { name: 'u' }, y: { name: 'T' }, w: { name: 'v' } }] }, /w/);
    bad('add_signal', { plot: 'active', pairs: Array.from({ length: 13 }, () => ({ x: { name: 'u' }, y: { name: 'T' } })) });
});

test('2D fit choices are the app\'s', () => {
    const def = SCHEMA_DEFS.Phase2dFitParams.properties;
    assert.deepEqual([...def.models.items.enum].sort(), [...PHASE2D_FIT_MODELS].sort());
    assert.deepEqual([...PHASE2D_DISPLAY].sort(), [...PHASE2D_DISPLAY_MODES].sort());
    assert.deepEqual([def.markerSize.minimum, def.markerSize.maximum], [MARKER_SIZE_MIN, MARKER_SIZE_MAX]);
    assert.deepEqual([def.markerOpacity.minimum, def.markerOpacity.maximum], [MARKER_OPACITY_MIN, MARKER_OPACITY_MAX]);
});

test('set_analysis: the 2D fit, a model per pair and the display', () => {
    ok('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { models: ['linear', 'none'] }, range: { start: 0, end: 5 } });
    ok('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { displayMode: 'markers', markerSize: 6, markerOpacity: 0.5 } });
    bad('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { models: ['cubic'] } });
    bad('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { models: [] } });
    bad('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { markerSize: 30 } });
    bad('set_analysis', { plot: 'active', analysis: 'phase2d-fit', params: { fits: [] } }, /fits/);
});

test('set_analysis: correlation takes a range and no settings', () => {
    ok('set_analysis', { plot: 'active', analysis: 'correlation' });
    ok('set_analysis', { plot: 'active', analysis: 'correlation', range: { start: 0, end: 5 } });
    ok('set_analysis', { plot: 'active', analysis: 'correlation', params: {} });
    bad('set_analysis', { plot: 'active', analysis: 'correlation', params: { method: 'spearman' } }, /method/);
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
    ok('set_analysis', { plot: 'active', analysis: 'heatmap', params: { calendarMode: 'day-hour', rowStepMode: 'fixed', rowStepMinutes: 30, aggregation: 'max' } });
    ok('set_analysis', { plot: 'active', analysis: 'temporal-profile', params: { period: 'week', resolutionMinutes: 60, dayGrouping: 'day-type' } });
    ok('set_analysis', { plot: 'active', analysis: 'integral', params: { method: 'rectangular', unitOverride: 'kW', groupBy: 'month' } });
    bad('set_analysis', { plot: 'active', analysis: 'heatmap', params: { binCount: 10 } }, /binCount/);
    bad('set_analysis', { plot: 'active', analysis: 'heatmap', params: { aggregation: 'median' } });
    bad('set_analysis', { plot: 'active', analysis: 'temporal-profile', params: { period: 'hour' } });
    bad('set_analysis', { plot: 'active', analysis: 'temporal-profile', params: { resolutionMinutes: 0 } });
    bad('set_analysis', { plot: 'active', analysis: 'integral', params: { unitOverride: 'x'.repeat(25) } });
    bad('set_analysis', { plot: 'active', analysis: 'integral', params: { groupBy: 'decade' } });
    bad('set_analysis', { plot: 'active', analysis: 'spectrogram' }, /analysis/);
    ok('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { timeUnit: 'h', extrapolate: true, fits: [
        { signal: { name: 'T' }, model: 'first-order-offset', range: { start: 10, end: 20 } },
        { signal: { file: 'f2', name: 'u' }, model: 'linear' },
    ] } });
    bad('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: [] } });
    bad('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: [{ signal: { name: 'T' } }] } }, /model/);
    bad('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: [{ signal: { name: 'T' }, model: 'none' }] } });
    bad('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: Array.from({ length: 13 }, () => ({ signal: { name: 'T' }, model: 'linear' })) } });
    ok('set_analysis', { plot: 'active', analysis: 'trend', params: { curves: { linear: true }, segments: [
        { signal: { name: 'T' }, range: { full: true }, band: { lower: 0 }, expModel: 'exponential' },
    ] } });
    bad('set_analysis', { plot: 'active', analysis: 'trend', params: { segments: [{ signal: { name: 'T' }, band: { below: 1 } }] } });
    bad('set_analysis', { plot: 'active', analysis: 'trend', params: { curves: { cubic: true } } });
    bad('set_analysis', { plot: 'active', analysis: 'trend', params: { segments: [{ signal: { name: 'T' }, expModel: 'linear' }] } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { full: false } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { start: 0 } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', range: { start: 'yesterday', end: 'today' } });
    bad('set_analysis', { plot: 'active', analysis: 'fft', wait_s: 1000 });
});

test('the plot commands', () => {
    ok('create_plot', {});
    ok('create_plot', { plot: 'active', direction: 'right' });
    ok('create_plot', { grid: { rows: 2, cols: 3 } });
    ok('create_plot', { direction: 'left' });
    ok('create_plot', { plot: { index: 1 }, direction: 'above' });
    bad('create_plot', { direction: 'diagonal' });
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
    ok('set_plot_options', { plot: 'active', line_shape: 'stairs', show_nan: true, apply_to_all: true });
    ok('set_plot_options', { plot: 'active', display: 'lines_points', marker_size: 6, marker_opacity: 0.5, log_x: true, equal_aspect: true });
    ok('set_plot_options', { plot: 'active', projection: 'perspective' });
    bad('set_plot_options', { plot: 'active', log_z: true });
    bad('set_plot_options', { plot: 'active', stacked: 'yes' });
    bad('set_plot_options', { plot: 'active', marker_size: 40 });
    bad('set_plot_options', { plot: 'active', display: 'bars' });
    ok('set_trace', { plot: 'active', signal: { name: 'u' }, visible: false, color: '#ff8800', axis: 'y2', line: 'stairs', move: 'first' });
    ok('set_trace', { plot: 'active', pair: 2, only: true });
    bad('set_trace', { plot: 'active', pair: 0 });
    bad('set_trace', { plot: 'active', signal: { name: 'u' }, color: 'red' });
    bad('set_trace', { plot: 'active', signal: { name: 'u' }, move: 'top' });
    ok('set_view', { plot: 'active', autoscale: true });
    ok('set_view', { plot: 'active', fit: 'y', y_range: { min: -1, max: 1 }, y2_range: { min: 0, max: 10 } });
    ok('set_view', { plot: 'active', camera: 'side', rotate: { axis: 'z', quarter_turns: -2 } });
    bad('set_view', { plot: 'active', y_range: { min: 0 } });
    bad('set_view', { plot: 'active', camera: 'back' });
    bad('set_view', { plot: 'active', rotate: { axis: 'z', quarter_turns: 9 } });
    ok('compare_across_files', { plot: 'active' });
    ok('set_animation', { plot: 'active', play: true, speed: 0.25, show: { trace: false, zoom_on_x: true } });
    ok('set_animation', { plot: 'active', time: 1.5 });
    bad('set_animation', { plot: 'active', speed: 3 });
    bad('set_animation', { plot: 'active', show: { arrows: true } });
    ok('set_animation', { plot: 'active', derivatives: [{ variable: 'x', source: 'signal', signal: 'v' }, { variable: 'v', source: 'computed' }] });
    ok('set_animation', { plot: 'active', derivatives: [{ variable: 'x', source: 'auto' }, { variable: 'v', source: 'none' }] });
    bad('set_animation', { plot: 'active', derivatives: [] });
    ok('set_animation', { plot: 'active', read_file: true });
    bad('set_animation', { plot: 'active', read_file: false });
    bad('set_animation', { plot: 'active', derivatives: [{ variable: 'x' }] });
    bad('set_animation', { plot: 'active', derivatives: [{ variable: 'x', source: 'guess' }] });
    bad('set_animation', { plot: 'active', derivatives: [{ variable: 'x', source: 'signal', name: 'v' }] });
    ok('set_audio', { plot: 'active' });
    ok('set_audio', { plot: 'active', action: 'play', signal: { name: 'a' }, time: 1.5, loop: true, window: 'visible', remove_dc: false, volume: 40, muted: false });
    bad('set_audio', { plot: 'active', action: 'rewind' });
    bad('set_audio', { plot: 'active', volume: 101 });
    bad('set_audio', { plot: 'active', window: 'selection' });
    ok('set_dashboard', { plot: 'active', size: 'l', follow: false, time: '2024-01-01T00:00:00Z' });
    ok('set_dashboard', { plot: 'active', cards: [{ signal: { name: 'u' }, title: 'U', background: 'none', decimals: 'auto', span: 2, position: 1 }] });
    ok('set_dashboard', { plot: 'active', cards: [{ signal: { name: 'u' }, decimals: 3, background: '#AABBCC' }] });
    ok('set_dashboard', { plot: 'active', separators: [{ action: 'add', title: 'A', before: { name: 'u' } }, { action: 'remove', separator: 1 }] });
    bad('set_dashboard', { plot: 'active', size: 'xl' });
    bad('set_dashboard', { plot: 'active', cards: [{ title: 'no signal' }] });
    bad('set_dashboard', { plot: 'active', cards: [{ signal: { name: 'u' }, decimals: 9 }] });
    bad('set_dashboard', { plot: 'active', separators: [{ action: 'move' }] });
    ok('remove_signal', { plot: 'active', pair: 2 });
    ok('set_analysis_view', { plot: 'active', layout: 'side_by_side', time_series: false, options_panel: true, split: 0.5 });
    ok('set_analysis_view', { plot: 'active', fft: { log_frequency: true, period_unit: 'calendar', frequency_range: { min: 1, max: 10 }, amplitude_range: 'auto' } });
    ok('set_analysis_view', { plot: 'active', active: 0, zoom_active: true, band_sigma: 2.5, table: false });
    ok('set_analysis_view', { plot: 'active', fit_pane: 'all', pane_x_range: { min: 0, max: 1 }, swap_pair: 1, reset: true, update: true });
    bad('set_analysis_view', { plot: 'active', split: 0.95 });
    bad('set_analysis_view', { plot: 'active', layout: 'grid' });
    bad('set_analysis_view', { plot: 'active', fft: { frequency_range: 'all' } });
    bad('set_analysis_view', { plot: 'active', active: 13 });
    ok('save_fit_as_signal', { plot: 'active' });
    ok('save_fit_as_signal', { plot: 'active', kind: 'residual' });
    bad('save_fit_as_signal', { plot: 'active', kind: 'curve' });
    bad('compare_across_files', {});
    ok('set_cursors', { plot: 'active', jump: { cursor: 'a', to: 'max' }, secant: true });
    ok('set_cursors', { plot: 'active', jump: { cursor: 'b', to: 'zero', direction: 'prev' } });
    bad('set_cursors', { plot: 'active', jump: { cursor: 'c', to: 'max' } });
    bad('set_cursors', { plot: 'active', jump: { cursor: 'a' } });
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

test('set_layout', () => {
    ok('set_layout', { reset: true });
    ok('set_layout', { plots: [{ plot: 'active', width: 0.6, height: 0.3 }, { plot: { index: 2 }, height_px: 400 }] });
    ok('set_layout', { scrollable: true, sidebar: { visible: false }, top_bar: { visible: true } });
    ok('set_layout', { sidebar: { width_px: 350 } });
    ok('set_layout', { python_panel: { open: true, height_px: 300, view: 'maximised', editor: false, layout: 'stacked', stack: [0.5, 0.5] } });
    ok('set_layout', { python_panel: { columns: [0.5, 0.3, 0.2] } });
    ok('set_layout', { assistant_panel: { open: true, x_px: 10, y_px: 20, width_px: 400, height_px: 500 } });
    ok('set_layout', {}); // refused by the runner: nothing given
    bad('set_layout', { plots: [{ plot: 'active', width: 0.95 }] });
    bad('set_layout', { plots: [{ width: 0.5 }] });
    bad('set_layout', { plots: [] });
    bad('set_layout', { plots: [{ plot: 'active', height_px: 100 }] });
    bad('set_layout', { sidebar: { width_px: 100 } });
    bad('set_layout', { python_panel: { view: 'hidden' } });
    bad('set_layout', { python_panel: { columns: [0.5, 0.5] } });
    bad('set_layout', { assistant_panel: { width_px: 100 } });
    bad('set_layout', { window: { width_px: 800 } });
    assert.equal(commandByName('set_layout').confirm, 'if-needed');
    assert.equal(commandByName('set_layout').privacy, 'structure');
});

test('set_app_options and set_tab', () => {
    ok('set_app_options', { theme: 'dark', language: 'zh', fullscreen: true });
    ok('set_app_options', { link_time_axes: false, hover_proximity: true, hover_run_parameters: false, sync_hover: true, sync_hover_corner: 'bottom_left', mouse_wheel_zoom: false, slider_wheel: true });
    ok('set_app_options', { legend: { position: 'hidden', corner: 'top_right', units: true } });
    ok('set_app_options', { display: { reset: true, time_points: 'all', trajectory_points: 10000, pan_zoom_refresh: 'responsive', decimal_separator: 'comma', thousands_separator: 'apostrophe' } });
    ok('set_app_options', { display: { full_load_mb: { csv: 0, parquet: 50, pypsa_netcdf: 2000 }, lazy_results_mb: 4096, lazy_results_storage: 'disk', compact_hint_mb: 100 } });
    bad('set_app_options', { theme: 'blue' });
    bad('set_app_options', { language: 'de' });
    bad('set_app_options', { sync_hover_corner: 'tl' });
    bad('set_app_options', { legend: { position: 'below' } });
    bad('set_app_options', { display: { time_points: 3000 } });
    bad('set_app_options', { display: { full_load_mb: { hdf5: 10 } } });
    bad('set_app_options', { display: { full_load_mb: { csv: -1 } } });
    bad('set_app_options', { display: { compact_hint_mb: 50 } });
    bad('set_app_options', { zoom: 2 });
    ok('set_app_options', { window_zoom: 'in', phone_layout: false, clear_kept_results: true });
    bad('set_app_options', { window_zoom: 1.5 });
    bad('set_app_options', { clear_kept_results: false });
    ok('set_view', { plot: 'p_1', legend: 'hidden' });
    bad('set_view', { plot: 'p_1', legend: 'off' });
    ok('copy_to_clipboard', { plot: 'p_1', what: 'cursors' });
    ok('copy_to_clipboard', { plot: 'p_1', what: 'results' });
    bad('copy_to_clipboard', { plot: 'p_1' });
    bad('copy_to_clipboard', { plot: 'p_1', what: 'data' });
    ok('show_help', { what: 'help', topic: 'measure' });
    ok('show_help', { what: 'guide', chapter: 'curve-fit' });
    ok('show_help', { what: 'close' });
    bad('show_help', { what: 'help', topic: 'cursors' });
    bad('show_help', { what: 'manual' });
    bad('show_help', { what: 'guide', chapter: 'Curve Fit' });
    assert.equal(commandByName('show_help').confirm, 'never');
    // What may be allowed in advance only changes the app: never Python, never the disk.
    for (const name of IN_APP_REMOVALS) assert.ok(commandByName(name), name);
    for (const name of ['run_python', 'python_panel', 'export', 'export_map', 'save_view', 'open_file', 'convert_to_parquet']) {
        assert.ok(!IN_APP_REMOVALS.has(name), `${name} always asks`);
    }
    assert.deepEqual(Object.values(HELP_TOPIC_SECTIONS).sort(), HELP_TOPICS.map(t => t.section).sort(), 'every topic of the Help is named');
    ok('save_view', { kind: 'file', file: 'f2' });
    bad('save_view', { kind: 'file', file: 'data.csv' });
    assert.equal(commandByName('set_app_options').confirm, 'never');
    for (const action of ['switch', 'add', 'duplicate', 'close', 'close_all', 'rename', 'move']) ok('set_tab', { action });
    ok('set_tab', { action: 'rename', tab: 2, name: 'Spectra' });
    ok('set_tab', { action: 'move', tab: 3, to: 1 });
    bad('set_tab', {});
    bad('set_tab', { action: 'open' });
    bad('set_tab', { action: 'switch', tab: 0 });
    bad('set_tab', { action: 'rename', name: 'x'.repeat(61) });
    assert.equal(commandByName('set_tab').confirm, 'if-needed');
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
    ok('python_panel', {});
    ok('create_dataset', { axis: { kind: 'seconds', duration_s: 10, rate_hz: 100 }, signals: [{ name: 'x', formula: 'sin(2*pi*5*t)' }] });
    ok('create_dataset', { name: 'Energy', axis: { kind: 'calendar', duration_s: 86400 * 7, step_s: 600, start_date: '2025-01-01T00:00' }, scenarios: [{ id: 'solar', values: { latitude: 40 } }] });
    bad('create_dataset', { signals: [{ name: 'x', formula: 't' }] });
    // An argument a schema's "not" rules out is named, so the model can drop it.
    bad('run_data_tool', { tool: 'filter', file: 'f2', signal: { file: 'f2', name: 'spwm' }, params: { design: { family: 'butterworth', response: 'lowpass', cutoff: 100 } } }, /has "file", which does not apply here: leave it out/);
    bad('run_data_tool', { tool: 'resample', file: 'f1', signal: { file: 'f1', name: 'x' }, params: { method: 'mean', gridMode: 'step', step: 60 } }, /takes "signal" or "file", not both/);
    // A signal by one of the page's shapes, or by a formula: one of the two.
    // The shapes are the page's cards, but its own formula.
    assert.deepEqual(DATASET_SHAPES, SIGNAL_CARDS.filter(card => !card.custom).map(card => card.id));
    ok('create_dataset', { axis: { kind: 'seconds', duration_s: 0.04, rate_hz: 2e6 }, signals: [{ name: 'spwm', shape: 'spwm', values: { carrier: { frequency_hz: 1e5 }, modulation: 50 }, stairs: true }] });
    ok('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x', shape: 'sine' }] });
    bad('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x' }] });
    bad('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x', shape: 'sine', formula: 't' }] });
    bad('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x', shape: 'custom' }] });
    ok('set_map', {});
    ok('set_map', { file: 'f1', variable: 't', level: '850', step: 2, scale: { fit: 'all', robust: true }, zoom: { north: 60, south: 0, west: 0, east: 90 } });
    ok('set_map', { extract: { point: { lat: 45, lon: 90 } }, point_method: 'bilinear', extract_levels: ['all'], dims: { number: '0' } });
    ok('set_map', { series: [{ place: 'P1', checked: false }], plot: true, inspect: { lat: 10, lon: 20 }, speed: 8, stride: '1d', go: 'next' });
    bad('set_map', { speed: 3 });
    bad('set_map', { step: 0 });
    bad('set_map', { add_to: 'X1' });
    bad('set_map', { inspect: { lat: 95, lon: 0 } });
    bad('set_map', { zoom: { whole: false } });
    bad('set_map', { extract: { region: { north: 10, south: 0, west: 0 } } });
    ok('remove_map_places', { places: ['P1', 'R2'] });
    ok('remove_map_places', { series: [{ place: 'P1', series: 't 850 hPa' }] });
    ok('remove_map_places', { all: true });
    bad('remove_map_places', { places: [] });
    ok('export_map', { what: 'series', format: 'csv' });
    ok('export_map', { format: 'png', scale: 3, theme: 'dark', file_name: 'map' });
    bad('export_map', { format: 'wav' });
    bad('export_map', { what: 'tree', format: 'png' });
    bad('create_dataset', { axis: { kind: 'hours', duration_s: 10, rate_hz: 1 }, signals: [{ name: 'x', formula: 't' }] });
    bad('create_dataset', { axis: { kind: 'seconds', duration_s: 0, rate_hz: 1 }, signals: [{ name: 'x', formula: 't' }] });
    ok('python_panel', { action: 'run', tab: 'analysis.py', timeout_s: 30 });
    ok('python_panel', { action: 'write', tab: 'a.py', code: 'x = 1' });
    ok('python_panel', { text_size: 'larger' });
    bad('python_panel', { action: 'format' });
    bad('python_panel', { text_size: 'huge' });
    ok('plot_python_variable', { plot: { index: 2 }, name: 'x', x: 'tsim', x_seconds: true });
    bad('plot_python_variable', { plot: 'new' });
    bad('plot_python_variable', { plot: 'old', name: 'x' });
    bad('plot_python_variable', { plot: 'new', name: 'x', x: '' });
    bad('plot_python_variable', { plot: 'new', name: 'x', color: 'red' });
    ok('close_file', { file: 'f3' });
    bad('close_file', {});
    bad('close_file', { file: 'f3', force: true });
});

test('the file commands: variables a page at a time, a signal, a transform', () => {
    ok('list_variables', { file: 'f1' });
    ok('list_variables', { file: 'f1', filter: 'pendulum.*', offset: 20, limit: 200 });
    bad('list_variables', {});
    bad('list_variables', { file: 'f1', limit: 0 });
    bad('list_variables', { file: 'f1', limit: 201 });
    bad('list_variables', { file: 'f1', offset: -1 });
    ok('describe_signal', { signal: { name: 'phi' } });
    ok('describe_signal', { signal: { file: 'f2', name: 'phi' }, stats: true });
    bad('describe_signal', { signal: 'phi' });
    bad('describe_signal', { signal: { name: 'phi' }, range: { full: true } });
    ok('set_file_transform', { file: 'f1', gain: 2, y_offset: -1 });
    ok('set_file_transform', { file: 'f1', crop_start: 1.5, crop_end: '2024-01-02T00:00:00Z', time_shift: -3600 });
    ok('set_file_transform', { file: 'f1', reset: true, time_display: 'elapsedSeconds' });
    ok('set_file_transform', { file: 'f1', time_source: 'row_index', index_step: 'custom', custom_step: { value: 0.5, unit: 'ms' }, show_as: 'calendar', origin: '2024-03-01T08:00:00' });
    ok('set_file_transform', { file: 'f1', clock: 'ampm', numeric_display: 'duration', origin: '2024-3-1 8:00' });
    bad('set_file_transform', { file: 'f1', origin: 'yesterday' });
    bad('set_file_transform', { file: 'f1', custom_step: { value: 0, unit: 's' } });
    bad('set_file_transform', { file: 'f1', index_step: 'week' });
    ok('open_file', { path: '/home/me/run.json', workspace: true });
    ok('convert_to_parquet', { path: 'D:/logs/big.csv' });
    bad('convert_to_parquet', {});
    ok('set_variable', { signal: { name: 'M_1' }, transpose: true });
    bad('set_variable', { signal: { name: 'M_1' }, transpose: false });
    ok('set_app_options', { variable_list: { descriptions: true, point_counts: false, numeric_only: true, alphabetical: true, filter: 'temp*', expand: 'all' } });
    bad('set_app_options', { variable_list: { expand: 'some' } });
    ok('set_file', { file: 'f1', active: true, reload: true, as_new_version: true, reload_mode: 'replace' });
    ok('set_file', { file: 'f1', sheet: 'Sheet2', gaps: { dt: 0, factor: 3 }, time_axis_signal: 'delta' });
    ok('set_file', { file: 'f1', live: { on: true, path: 'C:/data/log.csv', interval_s: 2, x: 'sliding', window_s: 60, y: 'keep', phase: 'autoscale' } });
    bad('set_file', { file: 'f1', active: false });
    bad('set_file', { file: 'f1', gaps: { factor: 1 } });
    bad('set_file', { file: 'f1', live: { interval_s: 0 } });
    bad('set_file', { active: true });
    ok('set_variable', { signal: { file: 'f1', name: 'v' }, unit: 'mV', invert_sign: true });
    ok('set_variable', { signal: { name: 'v2' }, rename: 'v3', formula: 'v * 2' });
    bad('set_variable', { signal: { name: 'v' }, unit: 'x'.repeat(40) });
    bad('set_variable', { unit: 'V' });
    bad('set_file_transform', { gain: 2 });
    bad('set_file_transform', { file: 'f1', time_display: 'index' });
    bad('set_file_transform', { file: 'f1', gain: '2' });
    bad('set_file_transform', { file: 'f1', crop_start: 'yesterday' });
    assert.equal(commandByName('describe_signal').privacy, 'structure', 'stats ask for "results" in the call');
    assert.ok(commandByName('list_variables').annotations.readOnlyHint);
    assert.ok(!commandByName('set_file_transform').annotations.destructiveHint);
});

test('the data tools\' choices are the app\'s', () => {
    const same = (catalog, app, what) => assert.deepEqual([...catalog].sort(), [...app].sort(), what);
    same(DERIVATIVE_METHOD, kernelShared.DERIVATIVE_METHODS, 'derivative');
    same(RUNNING_INTEGRAL_METHOD, kernelShared.CUMULATIVE_INTEGRAL_METHODS, 'running integral');
    same(INTEGRAL_GAP_POLICY, kernelShared.INTEGRAL_GAP_POLICIES, 'integral holes');
    same(INTERPOLATE_METHOD, INTERPOLATE_METHODS, 'interpolate');
    same(INTERPOLATE_EDGES, INTERPOLATE_EDGE_POLICIES, 'interpolate edges');
    same(DETREND_METHOD, DETREND_METHODS, 'detrend');
    same(FILTER_FAMILY, FILTER_DESIGN_FAMILIES, 'filter families');
    same(FILTER_RESPONSE, FILTER_DESIGN_RESPONSES, 'filter responses');
    same(FILTER_MODE, FILTER_MODES, 'filter modes');
    same(FILTER_INIT, FILTER_INIT_MODES, 'filter start');
    same(INTERARRIVAL_EDGE, INTERARRIVAL_EDGES, 'interarrival edges');
    same(INTERARRIVAL_OUTPUT, INTERARRIVAL_OUTPUTS, 'interarrival output');
    same(INTERARRIVAL_PLACEMENT, INTERARRIVAL_PLACEMENTS, 'interarrival placement');
    same(INTERARRIVAL_RATE_UNIT, Object.keys(INTERARRIVAL_RATE_UNITS), 'interarrival rate units');
    assert.deepEqual(OUTLIER_REPLACEMENT, ['nan', 'interpolate']);
    same(RESAMPLE_GRID, RESAMPLE_GRID_MODES, 'resample grids');
    same(RESAMPLE_METHOD, RESAMPLE_METHODS, 'resample methods');
    same(RESAMPLE_GAPS, RESAMPLE_GAP_POLICIES, 'resample holes');
    same(RESAMPLE_PERIOD, RESAMPLE_CALENDAR_PERIODS, 'resample calendar periods');
    // The calendar grid's periods are the integral's "Group by" periods.
    same(RESAMPLE_PERIOD, [...INTEGRAL_GROUPINGS].filter(g => g !== 'none'), 'resample periods = integral groupings');
    same(XCORR_NORMALIZATION, XCORR_NORMALIZATIONS, 'xcorr normalization');
    same(COLLAPSE_AGGREGATE, COLLAPSE_AGGREGATES, 'collapse');
    assert.equal(SCHEMA_DEFS.XcorrParams.properties.normalization.default, XCORR_DEFAULT_NORMALIZATION);
    assert.equal(SCHEMA_DEFS.CollapseParams.properties.aggregate.default, COLLAPSE_DEFAULT_AGGREGATE);
    assert.deepEqual(Object.keys(DATA_TOOL_PARAMS), [...DATA_TOOLS, ...DATASET_TOOLS]);
    for (const def of Object.values(DATA_TOOL_PARAMS)) assert.ok(SCHEMA_DEFS[def], def);
});

test('run_data_tool: a tool, its own params and no other', () => {
    ok('run_data_tool', { tool: 'derivative', signal: { name: 'x' } });
    ok('run_data_tool', { tool: 'movingAverage', signal: { file: 'f1', name: 'x' }, params: { window: 5 }, output_name: 'x smooth', plot: 'active' });
    ok('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { design: { family: 'butterworth', response: 'lowpass', cutoff: 5 }, mode: 'zeroPhase' } });
    ok('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { manual: { b: [0.5, 0.5], a: [1] }, init: 'level', level: 2 } });
    ok('run_data_tool', { tool: 'removeOutliers', signal: { name: 'x' }, params: { method: 'bounds', upper: 5, replacement: 'interpolate' } });
    ok('run_data_tool', { tool: 'resample', signal: { name: 'x' }, params: { step: 0.5, method: 'mean' } });
    ok('run_data_tool', { tool: 'resample', file: 'f1', params: { gridMode: 'factor', factor: 2 } });
    ok('run_data_tool', { tool: 'resample', file: 'f1', params: { gridMode: 'calendar', period: 'month', method: 'mean' } });
    bad('run_data_tool', { tool: 'resample', file: 'f1', params: { gridMode: 'calendar', period: 'quarter' } }, /period/);
    ok('run_data_tool', { tool: 'collapse', file: 'f1', params: { aggregate: 'last' } });
    ok('run_data_tool', { tool: 'xcorr', signal: { name: 'x' }, params: { second: 'y', maxLag: 2, removeMean: false } });
    bad('run_data_tool', { tool: 'resample', signal: { name: 'x' }, file: 'f1' });
    bad('run_data_tool', { tool: 'collapse' });
    bad('run_data_tool', { tool: 'xcorr', file: 'f1' });
    bad('run_data_tool', { tool: 'derivative', file: 'f1' });
    bad('run_data_tool', { tool: 'resample', file: 'f1', params: { gridMode: 'factor' } }, /factor/);
    bad('run_data_tool', { tool: 'resample', file: 'f1', params: { aggregate: 'mean' } });
    bad('run_data_tool', { tool: 'movingAverage', signal: { name: 'x' }, params: { step: 2 } });
    bad('run_data_tool', { tool: 'smooth', signal: { name: 'x' } });
    bad('run_data_tool', { tool: 'derivative' });
    bad('run_data_tool', { tool: 'derivative', signal: { name: 'x' }, params: { window: 5 } }, /window/);
    bad('run_data_tool', { tool: 'movingAverage', signal: { name: 'x' }, params: { window: 1 } });
    bad('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { design: { family: 'elliptic', response: 'lowpass', cutoff: 5 } } });
    ok('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { manual: { b: [1, -0.5], a: [1, -0.9] }, init: 'past', past: { x: [0.1], y: [0.2] } } });
    ok('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { manual: { b: [0.5, 0.5], a: [1] }, anchors: { da: 1, db: 0 }, restart_gap: 2 } });
    ok('run_data_tool', { tool: 'movingAverage', signal: { name: 'x' }, params: { window: 7 }, edit: 'x smooth' });
    bad('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { anchors: { da: 2000 } } });
    bad('run_data_tool', { tool: 'filter', signal: { name: 'x' }, params: { restart_gap: -1 } });
    bad('run_data_tool', { tool: 'removeOutliers', signal: { name: 'x' }, params: { method: 'manual' } });
    bad('run_data_tool', { tool: 'derivative', signal: { name: 'x' }, output_name: '' });
    const published = inputSchemaOf(commandByName('run_data_tool'));
    assert.equal(published.allOf, undefined, 'no allOf at the top of what a client reads');
    assert.ok(published.properties.params.anyOf.length === DATA_TOOLS.length + DATASET_TOOLS.length, 'the params of every tool are shown');
});

test('create_formula and delete_variable', () => {
    ok('create_formula', { name: 'p', formula: 'v * i' });
    ok('create_formula', { file: 'f1', name: 'noise', formula: 'randn()', seed: 7 });
    bad('create_formula', { name: 'p' });
    bad('create_formula', { name: '', formula: 'v' });
    bad('create_formula', { name: 'p', formula: 'v', seed: -1 });
    ok('delete_variable', { signal: { name: 'p' } });
    bad('delete_variable', { file: 'f1' });
    assert.equal(commandByName('delete_variable').confirm, 'always', 'a deletion asks the user');
    assert.equal(commandByName('delete_variable').annotations.destructiveHint, true);
    assert.equal(commandByName('create_formula').confirm, 'never');
});

test('get_cursors and set_cursors', () => {
    ok('get_cursors', { plot: 'active' });
    ok('get_cursors', { plot: 'p_1', view: 'spectrum' });
    bad('get_cursors', {});
    bad('get_cursors', { plot: 'active', view: 'phase' });
    ok('set_cursors', { plot: 'active', a: 1.5, b: '2024-01-01T00:00:10Z', trace_a: { name: 'x' } });
    ok('set_cursors', { plot: 'active', enabled: false });
    bad('set_cursors', { plot: 'active', a: true });
    bad('set_cursors', { plot: 'active', trace_a: 'x' });
    assert.equal(commandByName('get_cursors').privacy, 'results', 'a reading is a result');
    assert.equal(commandByName('set_cursors').privacy, 'results');
});

test('export, save_view and open_file', () => {
    ok('export', { plot: 'active', format: 'png' });
    ok('export', { plot: 'p_1', format: 'csv', file_name: 'run 3.csv', csv_time_layout: 'per-trace' });
    ok('export', { plot: 'active', format: 'svg', chart: 'fft', scale: 3, theme: 'light-transparent' });
    ok('export', { plot: 'active', format: 'csv', csv_table: 'displayed' });
    ok('export', { plot: 'active', format: 'wav', wav: { channels: 'stereo', left: { name: 'l' }, right: { name: 'r' }, encoding: 'float32' } });
    bad('export', { plot: 'active', format: 'wav', wav: { channels: 'quad' } });
    bad('export', { plot: 'active', format: 'csv', csv_table: 'everything' });
    bad('export', { plot: 'active' });
    bad('export', { plot: 'active', format: 'pdf' });
    bad('export', { plot: 'active', format: 'png', scale: 8 });
    bad('export', { plot: 'active', format: 'png', file_name: '../up.png' });
    ok('save_view', { kind: 'view' });
    ok('save_view', { kind: 'project', file_name: 'lab' });
    bad('save_view', {});
    bad('save_view', { kind: 'zip' });
    ok('open_file', { example: 'pendulum' });
    ok('open_file', { path: '/home/me/data.csv' });
    bad('open_file', {});
    bad('open_file', { example: 'pendulum', path: '/x.csv' });
    for (const name of ['export', 'save_view']) {
        assert.equal(commandByName(name).confirm, 'always', `${name} writes a file: the user is asked`);
        assert.equal(commandByName(name).privacy, 'structure', `${name} sends nothing to the model`);
    }
    assert.equal(commandByName('open_file').confirm, 'if-needed');
});

test('the clients set up by hand: a snippet in their own format, and where it goes', () => {
    const bridge = {
        command: 'C:\\Program Files\\TSE\\Unditas.exe',
        args: ['C:\\Program Files\\TSE\\resources\\app.asar.unpacked\\electron\\mcp-stdio-bridge.cjs', '--endpoint', 'C:\\Users\\ana\\AppData\\Roaming\\TSE\\mcp.json'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
    };
    const entry = { command: bridge.command, args: bridge.args, env: bridge.env };
    assert.deepEqual(JSON.parse(clientSnippet('mcpServers', bridge)), { mcpServers: { [AI_SERVER_NAME]: entry } });
    assert.deepEqual(JSON.parse(clientSnippet('vscode', bridge)), { servers: { [AI_SERVER_NAME]: { type: 'stdio', ...entry } } });
    assert.deepEqual(JSON.parse(clientSnippet('zed', bridge)), { context_servers: { [AI_SERVER_NAME]: entry } });
    // TOML: the table, the strings with their backslashes escaped, the env table.
    const toml = clientSnippet('codex', bridge).split('\n');
    assert.equal(toml[0], '[mcp_servers.time-series-explorer]');
    assert.equal(toml[1], 'command = "C:\\\\Program Files\\\\TSE\\\\Unditas.exe"');
    const args = JSON.parse(toml[2].replace(/^args = /, ''));
    assert.deepEqual(args, bridge.args, 'a TOML array of basic strings reads as the JSON array');
    assert.deepEqual(toml.slice(4), ['[mcp_servers.time-series-explorer.env]', 'ELECTRON_RUN_AS_NODE = "1"']);
    assert.equal(clientSnippet('mcpServers', null), '', 'no bridge known: nothing to paste');
    // Each such client has a format and a line in every language saying where it goes.
    const snippetClients = AI_CLIENTS.filter(client => client.how === 'snippet');
    assert.ok(snippetClients.length >= 4);
    for (const client of snippetClients) {
        assert.ok(clientSnippet(client.format, bridge), `${client.id}: a format the builder knows`);
        for (const lang of ['en', 'fr', 'es', 'it', 'zh']) {
            const text = translations[lang][`aiManual_${client.id.replace(/-/g, '_')}`];
            assert.ok(text && text.length > 40, `${lang}: where ${client.id}'s snippet goes`);
        }
    }
    assert.ok(AI_CLIENTS.every(client => ['button', 'snippet', 'manual', 'soon'].includes(client.how)));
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

test('heatmap summary: the shape and the cells at both ends, where they are', () => {
    const day = 86400000;
    const t0 = Date.UTC(2024, 0, 1);
    const summary = heatmapSummary({ calendarMode: 'day-hour', aggregation: 'max', rowStepMs: 3600000 }, [{
        fileId: 'f1', varName: 'p', x: [t0, t0 + day, t0 + 2 * day],
        z: [[1, 2, null], [3, 9.123456789, 0.5], ...Array.from({ length: 22 }, () => [null, null, null])],
    }]);
    assert.equal(summary.aggregation, 'max');
    const [signal] = summary.signals;
    assert.deepEqual(signal.signal, { file: 'f1', name: 'p' });
    assert.equal(signal.rows, 24);
    assert.equal(signal.columns, 3);
    assert.equal(signal.cells_with_data, 5);
    assert.deepEqual(signal.max, { value: 9.12346, column: '2024-01-02', row: '01:00' });
    assert.deepEqual(signal.min, { value: 0.5, column: '2024-01-03', row: '01:00' });
    // The typical row, not one cell: row 01:00 has the highest mean ((3 + 9.12 + 0.5) / 3).
    assert.deepEqual(signal.row_mean_max, { row: '01:00', mean: 4.20782, columns: 3 });
    assert.deepEqual(signal.row_mean_min, { row: '00:00', mean: 1.5, columns: 2 });
    assert.match(signal.row_mean_note, /When is it highest/);
    const week = heatmapSummary({ calendarMode: 'week-day' }, [{ name: 'q', x: [t0], z: [[4], [5], [1], [2], [3], [6], [0]] }]);
    assert.equal(week.signals[0].max.row, 'Saturday');
    assert.equal(week.signals[0].min.row, 'Sunday');
    assert.equal(week.signals[0].row_mean_max.row, 'Saturday');
});

test('temporal profile summary: every bin when few, the ends when many', () => {
    const bins = (n, hours) => Array.from({ length: n }, (_, i) => ({ startHours: i * hours, mean: i === 12 ? 200 : i, std: 1, nPeriods: 3 }));
    const result = (n, hours, extra = {}) => ({ period: 'day', resolutionMinutes: hours * 60, timeZone: 'UTC', categories: [{ id: 'all', bins: bins(n, hours), included: 3, total: 3, discarded: 0, partial: 0 }], ...extra });
    let summary = temporalProfileSummary([{ fileId: 'f1', varName: 'p', unit: 'kW', result: result(24, 1) }]);
    assert.equal(summary.period, 'day');
    assert.equal(summary.resolution_minutes, 60);
    assert.equal(summary.signals[0].profile.length, 24);
    assert.deepEqual(summary.signals[0].profile[12], { bin: '12:00', mean: 200, std: 1, periods: 3 });
    summary = temporalProfileSummary([{ name: 'p', result: result(96, 0.25) }]);
    assert.equal(summary.signals[0].profile, undefined);
    assert.equal(summary.signals[0].highest[0].bin, '03:00');
    assert.equal(summary.signals[0].lowest[0].mean, 0);
    const year = temporalProfileSummary([{ name: 'p', result: { ...result(12, 730), period: 'year', resolutionUnit: 'month' } }]);
    assert.equal(year.signals[0].profile[2].bin, 'March');
    const split = temporalProfileSummary([{ name: 'p', result: { ...result(2, 12), categories: [
        { id: 'workday', bins: bins(2, 12), included: 1, total: 1, discarded: 0, partial: 0 },
        { id: 'saturday', bins: bins(2, 12), included: 1, total: 1, discarded: 0, partial: 0 },
    ] } }], { enabled: id => id !== 'saturday' });
    assert.deepEqual(split.signals.map(s => s.category), ['workday']);
});

test('integral summary: the export\'s rows, picked and bounded', () => {
    const headers = ['signal', 'file', 'integral', 'integral_unit', 'per_day', 'method', 'samples'];
    const rows = Array.from({ length: 70 }, (_, i) => [`s${i}`, 'a.csv', i / 3, 'kW·h', '', 'trapezoidal', 10]);
    const summary = integralSummary({ headers, rows });
    assert.equal(summary.rows.length, 60);
    assert.equal(summary.rows_left_out, 10);
    assert.deepEqual(summary.rows[1], { signal: 's1', integral: 0.333333, integral_unit: 'kW·h', method: 'trapezoidal', samples: 10 });
});

test('integral summary: a total over hours says how it reads over seconds (W·h is not J)', () => {
    const headers = ['signal', 'integral', 'integral_unit'];
    const perHour = integralSummary({ headers, rows: [['p_W', 126.762, '[?]·h']] });
    assert.match(perHour.note, /× 3600/);
    assert.match(perHour.note, /integralUnit "second"/);
    assert.equal(integralSummary({ headers, rows: [['p_W', 456343, '[?]·s']] }).note, undefined);
});

test('curve fit summary: a poor exponential fit says why (no offset, or a range from before the step)', () => {
    const fits = curveFitSummary({
        headers: ['fit', 'model', 'r_squared', 'time_constant'],
        columns: [['F1', 'F2', 'F3', 'F4'], ['first-order', 'first-order', 'exponential', 'first-order-offset'],
            [0.894294, 0.999, 0.5, 0.6], [51.9344, 85.1, '', 1.81]],
    }).fits;
    assert.match(fits[0].note, /first-order-offset/);
    assert.match(fits[0].note, /0\.894294/);
    assert.equal(fits[1].note, undefined, 'a good fit has no note');
    assert.match(fits[2].note, /exponential-offset/);
    assert.match(fits[3].note, /range starts at the step/, 'a model with offset that fits badly: the range');
    assert.match(fits[0].note, /fit that one and report its result/);
    assert.deepEqual(curveFitSummary(null), { fits: [] });
});

test('table summary: an export\'s columns as rows, numbers as numbers', () => {
    const summary = tableSummary({
        headers: ['fit', 'signal', 'linear_slope', 'r_squared', 'warning'],
        columns: [['F1', 'F2'], ['"T, inside"', 'u'], ['0.0120000000001', ''], [1, '0.5'], ['', 'too few rows']],
    }, 'fits');
    assert.deepEqual(summary, { fits: [
        { fit: 'F1', signal: 'T, inside', linear_slope: 0.012, r_squared: 1 },
        { fit: 'F2', signal: 'u', r_squared: 0.5, warning: 'too few rows' },
    ] });
    assert.equal(tableSummary({ headers: ['a'], columns: [Array.from({ length: 70 }, (_, i) => i)] }, 'rows').left_out, 10);
    assert.deepEqual(tableSummary(null, 'fits'), { fits: [] });
});

test('Range: says both ends are read, and how to take one month alone (#630)', () => {
    const text = toolList().find(tool => tool.name === 'set_analysis').inputSchema.$defs.Range.description;
    assert.match(text, /Both ends are in/);
    assert.match(text, /end at its last sample/);
    assert.match(text, /also takes the sample of August 1/);
});

test('correlationSummary: r of each pair, the counts and moments; a pair with no r says why', () => {
    const summary = correlationSummary([
        { pair: { fileId: 'f1', x: 'u', y: 'T' }, status: 'ok', r: 0.98765432, r2: 0.97546, nPair: 100, nExcluded: 2, nScope: 102, meanX: 1, stdX: 0.5, meanY: 2, stdY: 0.25 },
        { pair: { fileId: 'f1', x: 'u', y: 'k' }, status: 'undefined', nPair: 100, nExcluded: 0, meanX: 1, stdX: 0.5, meanY: 3, stdY: 0 },
    ]);
    assert.equal(summary.method, 'pearson');
    assert.deepEqual(summary.pairs[0], {
        pair: 1, file: 'f1', x: 'u', y: 'T', status: 'ok', r: 0.987654, r_squared: 0.97546,
        n_pair: 100, n_excluded: 2, n_scope: 102, mean_x: 1, std_x: 0.5, mean_y: 2, std_y: 0.25,
    });
    assert.equal(summary.pairs[1].status, 'undefined');
    assert.ok(!('r' in summary.pairs[1]));
    assert.equal(summary.pairs[1].std_y, 0);
    assert.equal(correlationSummary(Array.from({ length: 30 }, () => ({ status: 'ok', r: 1 }))).left_out, 6);
    // A count is exact, however many digits (issue #631: 2 819 882 pairs were
    // reported as 2 819 880); a measured value keeps six significant digits.
    const big = correlationSummary([{ status: 'ok', r: 1, r2: 1, nPair: 2819882, nExcluded: 180118, nScope: 3000000, meanX: 0.000116183088510399 }]).pairs[0];
    assert.equal(big.n_pair, 2819882);
    assert.equal(big.n_pair + big.n_excluded, big.n_scope);
    assert.equal(big.mean_x, 0.000116183);
});

test('axis values: ISO dates on a calendar axis, numbers otherwise', () => {
    const ms = Date.UTC(2024, 2, 1, 12, 0, 0);
    assert.equal(axisValueOut(ms, 'calendar'), '2024-03-01T12:00:00.000Z');
    assert.deepEqual(axisValueIn('2024-03-01T12:00:00Z', 'calendar'), { value: ms });
    assert.ok(axisValueIn(5, 'calendar').error);
    // Without a zone, the axis' own clock (kept as UTC), whatever the
    // computer's time zone: 08:00 is 08:00 on the axis, not 3 h off.
    const zone = process.env.TZ;
    process.env.TZ = 'America/Argentina/Buenos_Aires';
    try {
        assert.deepEqual(axisValueIn('2024-03-01T12:00:00', 'calendar'), { value: ms });
        assert.deepEqual(axisValueIn('2024-03-01T12:00', 'calendar'), { value: ms });
        assert.deepEqual(axisValueIn('2024-03-01T09:00:00-03:00', 'calendar'), { value: ms }, 'an offset is taken as given');
    } finally {
        if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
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

test('correlation: says it draws r, not the scatter, and where the scatter is (#584)', () => {
    const text = SCHEMA_DEFS.CorrelationParams.description;
    assert.match(text, /not the scatter/);
    assert.match(text, /the 2D plot with no analysis is the scatter/);
});

if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
}
console.log('\nAI catalog tests passed.');
