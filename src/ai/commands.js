// Runs the commands of src/ai/command-catalog.js in the page: validates the
// arguments, checks the privacy level, asks the user where the catalog says
// so, and calls the very code the GUI calls (docs/ai-control-design.md,
// sections 6 to 8). So a command on a lazy file reads every row, its
// computation shows the pill with Cancel, and Cancel works as for the user.
//
// The answer of a call is plain data, the same for any backend:
//   { ok: true, result, images? }       images: [{ mimeType, data (base64) }]
//   { ok: false, error: { code, message, ...details } }
// The MCP server (electron/ai-mcp-server.cjs) turns it into a tool result.

import {
    commandByName, privacyAllows, DEFAULT_WAIT_S,
    PYTHON_OUTPUT_CHARS, PYTHON_DEFAULT_TIMEOUT_S, validationSchemaOf, HELP_TOPIC_SECTIONS, IN_APP_REMOVALS,
} from './command-catalog.js';
import { validate, describeErrors } from './validate.js';
import Modal from '../ui/modal.js';
import { variableNameProblem } from '../app/methods/derived-methods.js';
import {
    axisValueIn, axisValueOut, capText, correlationSummary, curveFitSummary, fftSpectrumSummary, heatmapSummary, histogramSummary, integralSummary,
    tableSummary, temporalProfileSummary,
} from './result-summary.js';
import { pythonPlottable } from '../app/methods/python-plot-methods.js';
import {
    activePanelId, analysisSummary, appOptionsSummary, plotOptionsSummary, plotSignals, buildStateSummary, CORNER_CODES, fileTimeSummary, layoutSummary, lazyTimeExtents, panelElement, panelIds,
    animationState, plotKey, plotTimeFile, plotType, plotXRange, tabsSummary, timeKindOf, variableRows,
} from './state-summary.js';
import { seriesStats } from '../utils/series-stats.js';
import { compactAnalysisFor } from '../app/methods/compact-analyses.js';
import { PLOT_TYPES } from '../plots/plot-type-gallery.js';
import { EXAMPLES } from '../app/constants.js';
import { axisLength, normalizeAxis } from '../generator/axis.js';
import { datasetValues, generatedLimits } from '../generator/limits.js';
import { blockSignals, scenario as scenarioById, scenarioValues } from '../generator/energy/scenarios.js';
import { newNoiseSeed } from '../expr/noise.js';
import { aliasedFrequencies, completeValues, signalCard, signalFormula, signalNotices } from '../generator/signals.js';
import { DURATION_UNITS_BY_KIND, FREQUENCY_UNITS, TIME_UNITS, pairHz, rhythmFor } from '../generator/rhythm.js';

const MAX_FIGURES = 4;
const DESCRIPTION_CHARS = 300;
// run_data_tool's params as the Data tools panel's fields (their ids): the
// panel's own code reads them (_runDataToolFromFields). A field left out takes
// the panel's default, as its input in index.html has it.
const listText = values => values.join(', ');
const DATA_TOOL_FIELDS = {
    removeOutliers: p => ({
        'outlier-method': p.method ?? 'spike',
        'outlier-spike-sensitivity': p.sensitivity ?? 6,
        'outlier-lower-bound': p.lower,
        'outlier-upper-bound': p.upper,
        'outlier-iqr-factor': p.factor ?? 1.5,
        'outlier-replacement': p.replacement ?? 'nan',
    }),
    interpolate: p => ({
        'interpolate-method': p.method ?? 'linear',
        'interpolate-max-gap': p.maxGap ?? 0,
        'interpolate-edges': p.edges ?? 'leave',
        'interpolate-window': p.window ?? 21,
    }),
    derivative: p => ({ 'derivative-method': p.method ?? 'centered' }),
    integrate: p => ({
        'integral-method': p.method ?? 'trapezoidal',
        'integral-gap-policy': p.gapPolicy ?? 'zero',
        'integral-initial': p.initial ?? 0,
    }),
    movingAverage: p => ({ 'moving-average-window': p.window ?? 21 }),
    detrend: p => ({
        'detrend-method': p.method ?? 'linear',
        'detrend-order': p.order ?? 2,
        'detrend-window': p.window ?? 101,
    }),
    filter: (p) => {
        const fields = {
            'filter-mode': p.mode ?? 'forward',
            'filter-causality': p.anchors && (p.anchors.da || p.anchors.db) ? 'nonCausal' : 'causal',
            'filter-init': p.init ?? 'steady',
            'filter-restart-gap': p.restart_gap ?? 0,
        };
        if (p.anchors) Object.assign(fields, { 'filter-advance-a': p.anchors.da, 'filter-advance-b': p.anchors.db });
        if (p.level !== undefined) fields['filter-init-level'] = String(p.level);
        if (p.past) Object.assign(fields, { 'filter-init-x': listText(p.past.x), 'filter-init-y': listText(p.past.y) });
        if (p.manual) {
            Object.assign(fields, { 'filter-source': 'manual', 'filter-b': listText(p.manual.b), 'filter-a': listText(p.manual.a) });
        } else {
            const d = p.design;
            Object.assign(fields, {
                'filter-source': 'design',
                'filter-design-family': d.family,
                'filter-design-response': d.response,
                'filter-design-order': d.order ?? 4,
                'filter-design-cutoff': d.cutoff,
                'filter-design-cutoff-high': d.cutoff_high,
                'filter-design-ripple': d.ripple_db ?? 1,
                'filter-design-attenuation': d.attenuation_db ?? 40,
            });
        }
        return fields;
    },
    resample: p => ({
        'resample-grid-mode': p.gridMode ?? 'step',
        // A calendar period is reduced, never read at an instant: its default
        // is the mean (a point method there is refused).
        'resample-method': p.method ?? (p.gridMode === 'calendar' ? 'mean' : 'linear'),
        'resample-step': p.step,
        'resample-factor': p.factor ?? 1,
        'resample-count': p.count,
        'resample-period': p.period ?? 'month',
        'resample-gap-policy': p.gapPolicy ?? 'leave',
    }),
    xcorr: (p, sourceName) => ({
        'xcorr-second': p.second ?? sourceName,
        'xcorr-max-lag': p.maxLag,
        'xcorr-normalization': p.normalization ?? 'coeff',
        'xcorr-remove-mean': p.removeMean ?? true,
    }),
    collapse: p => ({ 'collapse-aggregate': p.aggregate ?? 'mean' }),
    interarrival: p => ({
        'interarrival-edge': p.edge ?? 'both',
        'interarrival-deadband': p.deadband ?? 0,
        'interarrival-output': p.output ?? 'interval',
        'interarrival-placement': p.placement ?? 'edge',
        'interarrival-rate-unit': p.rateUnit ?? 's',
    }),
};
// What set_file_transform's time_display names, as the file panel's Format.
const TIME_DISPLAYS = new Set(['calendar', 'elapsedDateTime', 'elapsedSeconds']);
const DATASET_TOOL_SET = new Set(['resample', 'xcorr', 'collapse']);
// A reading, to the digits the cursor box can tell apart.
const round = (value, digits = 10) => (Number.isFinite(value) ? Number(value.toPrecision(digits)) : null);
const MAX_FIGURE_BYTES = 2 * 1024 * 1024;
const MAX_PYTHON_VARIABLES = 50;
const ADD_SIGNAL_MODES = new Set(['timeseries', 'dashboard']);
// The plots that show x/y (x/y/z) pairs: add_signal fills them with "pairs".
const PAIR_PLOT_MODES = new Set(['phase2d', 'phase2dt', 'phase3d', 'correlation']);

// A topic of the Help, whole: the longest (AI, in French) is some 11 200 characters.
const HELP_TEXT_LIMIT = 14000;

export class CommandError extends Error {
    constructor(code, message, details = {}) {
        super(message);
        this.code = code;
        this.details = details;
    }
}

const fail = (code, message, details) => { throw new CommandError(code, message, details); };

const nextFrame = () => new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
});

async function waitFor(test, { timeoutMs = 3000, signal = null } = {}) {
    const started = Date.now();
    while (!test()) {
        if (signal?.aborted) return false;
        if (Date.now() - started > timeoutMs) return false;
        await nextFrame();
    }
    return true;
}

function base64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

// The edits (insert, delete, change a character) from one text to another,
// or `limit + 1` once it is past `limit`.
function editDistance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        let best = i;
        for (let j = 1; j <= b.length; j++) {
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (current[j] < best) best = current[j];
        }
        if (best > limit) return limit + 1;
        previous = current;
    }
    return previous[b.length];
}

// Names close to one that is not there: the same name in other case, then
// those that hold it, then those it holds; when none of those, the names a
// typo away (one edit in four characters; names of three characters or more,
// where one edit is not most of the name). At most five.
function closeNames(name, names) {
    const lower = String(name).toLowerCase();
    const out = [];
    const push = (n) => { if (!out.includes(n) && out.length < 5) out.push(n); };
    for (const n of names) if (n.toLowerCase() === lower) push(n);
    for (const n of names) if (n.toLowerCase().includes(lower)) push(n);
    for (const n of names) if (lower.includes(n.toLowerCase()) && n.length > 2) push(n);
    if (!out.length && lower.length >= 3) {
        const limit = Math.max(1, Math.floor(lower.length / 4));
        for (const n of names) if (n.length >= 3 && editDistance(lower, n.toLowerCase(), limit) <= limit) push(n);
    }
    return out;
}

/**
 * @param {object} app the OpenModelicaViewer
 * @param {object} appHooks what the app around the commands provides (below as hooks.*)
 * @param {() => string} hooks.privacyLevel
 * @param {() => boolean} [hooks.isPaused]
 * @param {(request: { command: string, client: string, title: string, message: string,
 *   confirmText: string, signal?: AbortSignal }) => Promise<boolean>} hooks.confirm
 * @param {(entry: { command: string, client: string, ms: number, ok: boolean, code: string,
 *   args: object, asked: { title: string, answer: 'yes'|'no' }[], answer: object }) => void} [hooks.onActivity]
 *   each call once answered: what came in, what the user was asked, what went back
 * @param {(key: string, values?: object) => string} [hooks.text] the user's language
 * @param {() => boolean} [hooks.removalsAllowed] the user allowed IN_APP_REMOVALS in advance
 */
export function createCommandRunner(app, appHooks) {
    // Each question a call asks the user goes to the activity log with the
    // answer. Only a queued call asks (the unqueued ones read), and the queued
    // ones run one at a time: the questions of the call running.
    let questions = null;
    const hooks = {
        ...appHooks,
        confirm: appHooks.confirm && (async (request) => {
            // Allowed in advance by the user: no question, and the log says so.
            if (IN_APP_REMOVALS.has(request.command) && appHooks.removalsAllowed?.()) {
                questions?.push({ title: request.title, answer: 'yes', in_advance: true });
                return true;
            }
            const yes = await appHooks.confirm(request);
            questions?.push({ title: request.title, answer: yes ? 'yes' : 'no' });
            return yes;
        }),
    };
    const text = hooks.text || ((key) => key);
    const pm = () => app.plotManager;
    // run_python asks once per connection: the connections that said yes.
    const pythonAllowed = new Set();
    // One command at a time changes the app; get_state reads at any moment.
    let queue = Promise.resolve();

    app._aiState = app._aiState || { lastPanelId: null };

    // ─── References ────────────────────────────────────────────────────

    function resolvePlot(ref) {
        const ids = panelIds(app);
        let id = null;
        if (ref === 'active') id = activePanelId(app);
        else if (typeof ref === 'string') id = ids.includes(ref) ? ref : null;
        else if (ref && Number.isInteger(ref.index)) id = ids[ref.index - 1] || null;
        if (!id) {
            fail('plot_not_found', `No such plot: ${JSON.stringify(ref)}. The plots are ${JSON.stringify(ids)} (call get_state).`);
        }
        const key = plotKey(app, id);
        if (!pm().plots.has(key)) pm().plots.set(key, pm()._makeState());
        return { id, key, plot: pm().plots.get(key) };
    }

    function resolveFile(ref) {
        if (ref === undefined) {
            // The file the user opened: a dataset the app made of Python
            // variables does not make "file" needed.
            const ids = [...pm().files.keys()];
            const own = ids.filter(id => !app.files?.get(id)?.python);
            if (own.length === 1) return own[0];
            if (!ids.length) fail('no_file_open', 'No file is open: the user opens one in the app.');
            if (!own.length && ids.length === 1) return ids[0];
            fail('file_required', `Several files are open: give "file" (${ids.join(', ')}).`);
        }
        if (!pm().files.has(ref)) {
            fail('file_not_found', `No file "${ref}". Open files: ${[...pm().files.keys()].join(', ') || 'none'}.`);
        }
        return ref;
    }

    // A signal the plot shows: with no "file", the one file whose signal of that
    // name the plot shows, even when other files are open (issue #582). Several
    // such files, or none, fall back to resolveSignal and its answer.
    function resolvePlotSignal(ref, plot) {
        if (ref.file === undefined) {
            const files = [...new Set((plot.traces || []).filter(t => t.varName === ref.name).map(t => t.fileId))];
            if (files.length === 1) return resolveSignal({ ...ref, file: files[0] });
            if (files.length > 1) {
                fail('file_required', `Several files have a "${ref.name}" on this plot: give "file" (${files.join(', ')}).`);
            }
        }
        return resolveSignal(ref);
    }

    function resolveSignal(ref) {
        const fileId = resolveFile(ref.file);
        const variables = pm().files.get(fileId)?.data?.variables || {};
        const variable = variables[ref.name];
        if (!variable) {
            const names = Object.keys(variables).filter(n => variables[n]?.kind !== 'abscissa');
            fail('signal_not_found', `File ${fileId} has no signal "${ref.name}".`, {
                file: fileId, did_you_mean: closeNames(ref.name, names),
            });
        }
        if (variable.kind === 'abscissa') {
            fail('signal_is_time_axis', `"${ref.name}" is the time axis of ${fileId}, not a signal.`);
        }
        return { fileId, name: ref.name, variable };
    }

    // ─── The commands ──────────────────────────────────────────────────

    async function getState(args, { signal } = {}) {
        const lazyExtents = await lazyTimeExtents(app, { signal });
        return { result: buildStateSummary(app, { detail: args.detail || 'brief', lazyExtents }) };
    }

    // axis "y2" asks for the right axis: a time-series plot without one gets it
    // turned on, as the user would with its button (issue #583). A stacked plot
    // has no right axis: the signals go on the left one, and the note says why.
    async function rightAxisFor(args, key, plot) {
        if (args.axis !== 'y2' || plot.timeseriesY2Enabled) return { axis: args.axis === 'y2' ? 'y2' : 'y', note: '' };
        if (plot.mode !== 'timeseries' || plot.timeseriesStacked) {
            return { axis: 'y', note: plot.timeseriesStacked
                ? 'A stacked plot has no right axis: the signals went on the left one (turn "stacked" off with set_plot_options for a right axis).'
                : 'This plot has no right axis: the signals went on the left one.' };
        }
        pm()._toggleTimeseriesY2(key);
        await nextFrame();
        return { axis: plot.timeseriesY2Enabled ? 'y2' : 'y', note: plot.timeseriesY2Enabled ? 'The right axis was turned on.' : 'The right axis could not be turned on: the signals went on the left one.' };
    }

    async function addSignal(args) {
        const { id, key, plot } = resolvePlot(args.plot);
        const { type } = plotType(app, plot);
        if (PAIR_PLOT_MODES.has(plot.mode)) {
            if (!args.pairs) fail('invalid_arguments', `Plot ${id} is "${type}": it shows pairs. Give "pairs" ({x, y${plot.mode === 'phase3d' ? ', z' : ''}}), not "signals".`);
            return addPairs(id, key, plot, args.pairs);
        }
        if (args.pairs) {
            fail('not_available_in_mode', `Plot ${id} is "${type}": "pairs" go on a 2D, 2D+t or 3D plot (set_plot_type). Give "signals".`);
        }
        const signals = args.signals.map(resolveSignal);
        if (plot.mode === 'state-anim') return addStateVariables(id, key, plot, signals);
        if (!ADD_SIGNAL_MODES.has(type)) {
            fail('not_available_in_mode', `add_signal works on a time-series plot, a dashboard or a plot of pairs; plot ${id} is "${type}".`);
        }
        const byFile = new Map();
        for (const signal of signals) {
            if (!byFile.has(signal.fileId)) byFile.set(signal.fileId, []);
            const names = byFile.get(signal.fileId);
            if (!names.includes(signal.name)) names.push(signal.name);
        }
        for (const fileId of byFile.keys()) {
            // The check addTrace makes, asked first and silently: the model is
            // told, the user gets no alert for it.
            if (!pm()._canAddTraceWithFileTime(plot, fileId, { silent: true })) {
                fail('incompatible_time_axis', `The x axis of ${fileId} cannot share plot ${id}: its time is of another kind. Use another plot.`);
            }
        }
        const has = (fileId, name) => (plot.traces || []).some(t => t.fileId === fileId && t.varName === name);
        const already = signals.filter(s => has(s.fileId, s.name)).map(s => ({ file: s.fileId, name: s.name }));
        const { axis, note: axisNote } = await rightAxisFor(args, key, plot);
        const panelEl = panelElement(id);
        for (const [fileId, names] of byFile) {
            await pm()._handleVariableDrop(key, names, panelEl, { axis, fileId });
        }
        await nextFrame();
        const now = pm().plots.get(key);
        const added = [];
        const skipped = [];
        for (const s of signals) {
            if (already.some(a => a.file === s.fileId && a.name === s.name)) continue;
            if ((now?.traces || []).some(t => t.fileId === s.fileId && t.varName === s.name)) added.push({ file: s.fileId, name: s.name });
            else skipped.push({ file: s.fileId, name: s.name, reason: s.variable.dataType === 'string' ? 'text signal' : 'not plottable here' });
        }
        app._aiState.lastPanelId = id;
        const result = { plot: id, added, already_there: already, skipped };
        if (axisNote) result.note = axisNote;
        result.signals = (now?.traces || []).map(t => ({ file: t.fileId, name: t.varName }));
        const flat = flattenedOnLeftAxis(now);
        if (flat.length) {
            result.flattened = flat;
            result.flattened_note = 'These span under 5% of the left axis, next to a signal far larger: they look flat. Put one on the right axis (set_trace "axis": "y2") or in a plot of its own (create_plot), unless the user wants them on one scale.';
        }
        // "Plot y" with two runs open, each with a y: the user cannot tell
        // which one was drawn unless the reply says so.
        const shown = new Set(result.signals.map(sig => `${sig.file}\u0000${sig.name}`));
        const twins = [];
        for (const sig of signals) {
            for (const [fileId, entry] of pm().files) {
                if (fileId === sig.fileId || shown.has(`${fileId}\u0000${sig.name}`)) continue;
                const other = entry?.data?.variables?.[sig.name];
                if (other && other.kind !== 'abscissa') twins.push(`"${sig.name}" of ${app._fileDisplayName?.(entry) || fileId} (${fileId})`);
            }
        }
        if (twins.length) {
            result.same_name = [...new Set(twins)];
            result.same_name_note = 'Other open files have a signal of the same name, not drawn: say which file\'s you drew, and offer the others (unless the user named the file).';
        }
        return { result };
    }

    // The signals a time series draws on its left axis that a far larger one
    // flattens (each spans under 5% of the axis), as drawn. None when stacked:
    // each has its own lane there.
    function flattenedOnLeftAxis(plot) {
        if (!plot?.div?.data || plot.mode !== 'timeseries' || plot.timeseriesStacked) return [];
        const drawn = [];
        for (const trace of plot.div.data) {
            if (String(trace.name || '').startsWith('__') || (trace.yaxis || 'y') !== 'y') continue;
            if (trace.visible === false || trace.visible === 'legendonly' || !trace.y?.length) continue;
            let min = Infinity, max = -Infinity;
            for (const v of trace.y) {
                const n = typeof v === 'number' ? v : Number(v);
                if (!Number.isFinite(n)) continue;
                if (n < min) min = n;
                if (n > max) max = n;
            }
            if (min <= max) drawn.push({ name: trace.name, min, max });
        }
        if (drawn.length < 2) return [];
        const span = Math.max(...drawn.map(d => d.max)) - Math.min(...drawn.map(d => d.min));
        if (!(span > 0)) return [];
        return drawn.filter(d => d.max - d.min < 0.05 * span).map(d => d.name);
    }

    // Pairs on a 2D, 2D+t or 3D plot (or its Correlation), as dropping their
    // signals one after another does: X, then Y (then Z) make a pair.
    async function addPairs(id, key, plot, refs) {
        const dim = plot.mode === 'phase3d' ? 3 : 2;
        const pairs = refs.map((ref, index) => {
            if (dim === 3 && !ref.z) fail('invalid_arguments', `Pair ${index + 1}: a 3D plot needs "z" as well.`);
            if (dim === 2 && ref.z) fail('invalid_arguments', `Pair ${index + 1}: plot ${id} is not 3D: leave "z" out.`);
            const axes = [ref.x, ref.y, ...(ref.z ? [ref.z] : [])].map(resolveSignal);
            if (axes.some(axis => axis.fileId !== axes[0].fileId)) {
                fail('invalid_arguments', `Pair ${index + 1}: its signals come from one file (the samples are matched by time).`);
            }
            for (const axis of axes) {
                if (axis.variable.dataType === 'string' || axis.variable.plottable === false) {
                    fail('not_plottable', `"${axis.name}" of ${axis.fileId} is not a number signal: it cannot be one axis of a pair.`);
                }
            }
            return { fileId: axes[0].fileId, x: axes[0].name, y: axes[1].name, z: axes[2]?.name || null };
        });
        for (const fileId of new Set(pairs.map(pair => pair.fileId))) {
            if (!pm()._canAddTraceWithFileTime(plot, fileId, { silent: true })) {
                fail('incompatible_time_axis', `The x axis of ${fileId} cannot share plot ${id}: its time is of another kind. Use another plot.`);
            }
        }
        const same = (a, b) => a.fileId === b.fileId && a.x === b.x && a.y === b.y && (a.z || null) === (b.z || null);
        const already = pairs.filter(pair => (plot.phaseTraces || []).some(t => same(t, pair)));
        const notes = [];
        // A half-built pair the user dropped would take our X as its Y.
        const pending = plot.phasePending;
        if (pending?.x) {
            notes.push(`The pair the user had started (X = "${pending.x}") was set aside.`);
            pm().cancelPhasePending(key);
        }
        const panelEl = panelElement(id);
        const todo = pairs.filter(pair => !already.includes(pair)
            && !pairs.slice(0, pairs.indexOf(pair)).some(earlier => same(earlier, pair)));
        for (const pair of todo) {
            for (const name of [pair.x, pair.y, ...(pair.z ? [pair.z] : [])]) {
                await pm()._handleVariableDrop(key, [name], panelEl, { fileId: pair.fileId });
            }
        }
        await nextFrame();
        const now = pm().plots.get(key);
        const shown = now?.phaseTraces || [];
        const out = pair => ({ file: pair.fileId, x: pair.x, y: pair.y, ...(pair.z ? { z: pair.z } : {}) });
        const added = todo.filter(pair => shown.some(t => same(t, pair))).map(out);
        const skipped = todo.filter(pair => !shown.some(t => same(t, pair))).map(pair => ({ ...out(pair), reason: 'not plottable here' }));
        app._aiState.lastPanelId = id;
        const result = { plot: id, added, already_there: already.map(out), skipped, pairs: shown.map(out) };
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    // A state animation's state variables: dropped together, as the user
    // drops a selection of them (they replace the ones it had).
    async function addStateVariables(id, key, plot, signals) {
        const dim = plot.stateAnimDim || 2;
        if (signals.length !== dim) {
            fail('invalid_arguments', `Plot ${id} animates ${dim} state variables: give ${dim} signals (x₁, x₂${dim === 3 ? ', x₃' : ''}), in order.`);
        }
        if (signals.some(signal => signal.fileId !== signals[0].fileId)) {
            fail('invalid_arguments', 'The state variables come from one file (the samples are matched by time).');
        }
        for (const signal of signals) {
            if (signal.variable.dataType === 'string' || signal.variable.plottable === false || signal.variable.kind === 'parameter') {
                fail('not_plottable', `"${signal.name}" of ${signal.fileId} is not a signal of numbers: it cannot be a state variable.`);
            }
        }
        const names = signals.map(signal => signal.name);
        await pm()._handleVariableDrop(key, names, panelElement(id), { fileId: signals[0].fileId });
        await waitFor(() => !!pm().plots.get(key)?.div, { timeoutMs: 8000 });
        // The derivative no signal names is looked for among the file's
        // signals: the answer says what was found.
        await derivativesSettled(pm().plots.get(key));
        app._aiState.lastPanelId = id;
        return { result: animationOut(id, pm().plots.get(key)) };
    }

    // ─── A state animation ─────────────────────────────────────────────

    const ANIM_SHOW = {
        full_trajectory: ['showFullTrace', '.sa-chk-full'],
        trace: ['showTrace', '.sa-chk-trace'],
        arrow_x: ['showArrowX', '.sa-chk-arrow'],
        arrow_dx: ['showArrowDx', '.sa-chk-dx'],
        normalize_dx: ['normalizeDx', '.sa-chk-norm'],
        zoom_on_x: ['dynamicZoom', '.sa-chk-dzoom'],
    };

    function animationTimes(plot) {
        const slots = plot?.stateSlots;
        if (!slots?.fileId || !slots.x?.length) return null;
        // The instants it plays: the file's rows, or the trajectory read from a
        // file in memory-saving mode (plots/methods/state-trajectory-methods.js).
        return pm()._stateTimes(plot);
    }

    // Which rows the animation plays, in words an assistant can act on.
    function animationRows(plot) {
        const info = pm()._stateAnimationRows?.(plot);
        if (!info || info.source === 'memory') return null;
        const out = { source: info.source, frames: info.frames };
        if (info.rows !== null) out.file_rows = info.rows;
        if (info.source === 'file') {
            out.step = info.step;
            out.note = info.step > 1
                ? `The file is in memory-saving mode: the animation plays its first row, its last and one of every ${info.step} (${info.frames} of ${info.rows} rows). Values and dx/dt are the file's at those rows.`
                : 'The file is in memory-saving mode: the animation plays every row, read from the file.';
            if (info.reading) out.reading = true;
            return out;
        }
        out.reading = info.why === 'reading';
        out.note = ({
            reading: 'The rows are still being read from the file: until then the animation plays the overview in memory (a part of the rows, not evenly spaced).',
            cancelled: 'The read of the file was cancelled: the animation plays the overview in memory (a part of the rows, not evenly spaced). set_animation {"read_file": true} reads the file.',
            order: 'The rows of the file are not in time order, so its trajectory cannot be read: the animation plays the overview in memory (a part of the rows, not evenly spaced).',
            signal: 'A state variable is not a column of the file, so its trajectory cannot be read: the animation plays the overview in memory (a part of the rows, not evenly spaced).',
            error: 'The rows could not be read from the file: the animation plays the overview in memory (a part of the rows, not evenly spaced). set_animation {"read_file": true} tries again.',
        })[info.why] || 'The animation plays the overview in memory (a part of the rows, not evenly spaced).';
        return out;
    }

    function animationOut(id, plot) {
        const slots = plot.stateSlots || { x: [], dx: [] };
        const dim = plot.stateAnimDim || 2;
        const out = { plot: id, dimensions: dim };
        if (!plot.div || (slots.x || []).length < dim) {
            out.state = (slots.x || []).map(name => ({ file: slots.fileId, name }));
            out.note = `Give it its ${dim} state variables with add_signal.`;
            return out;
        }
        const kind = timeKindOf(app, slots.fileId);
        const times = animationTimes(plot);
        const frame = plot.animFrame || 0;
        // Where dx/dt reads each component (plots/methods/state-derivative-methods.js).
        out.state = animationState(plot);
        out.playing = !!plot.animPlaying;
        out.speed = plot.animSpeed || 1;
        out.frame = frame;
        out.frames = times?.length || 0;
        if (times?.length) out.time = axisValueOut(Number(times[Math.min(frame, times.length - 1)]), kind);
        const cfg = plot.stateConfig || {};
        out.show = Object.fromEntries(Object.entries(ANIM_SHOW)
            .filter(([name]) => !(dim === 3 && name === 'zoom_on_x'))
            .map(([name, [flag]]) => [name, !!cfg[flag]]));
        const rows = animationRows(plot);
        if (rows) out.rows = rows;
        const searching = out.state.filter(v => pm()._stateDerivativeFound?.(slots.fileId, v.name)?.status === 'pending').map(v => v.name);
        const none = out.state.filter(v => v.derivative_from === 'none').map(v => v.name);
        if (searching.length) out.note = `Still looking among the file's signals for the derivative of ${searching.join(', ')}.`;
        else if (none.length) out.note = `${none.join(', ')} has no derivative (chosen): the arrow of dx/dt is not drawn. set_animation "derivatives" gives it one.`;
        return out;
    }

    // The frame shown: its time and the state (and dx/dt) there.
    // What an answer about a state animation waits for: the search for the
    // signal that is a derivative, and a computed derivative being read (a
    // file in memory-saving mode, or many rows). A cancelled one is not waited.
    async function derivativesSettled(plot) {
        const slots = plot?.stateSlots;
        if (!slots?.x?.length) return;
        // Asked for as the arrow asks: a computed derivative starts being read.
        slots.x.forEach((_, i) => pm()._stateDerivativeSeries?.(plot, i));
        await waitFor(() => {
            const now = plot.stateSlots;
            if (!now?.x?.length) return true;
            if ((plot._stateDerivativeWork || 0) > 0) return false;
            // (the trajectory of a file in memory-saving mode, and its derivatives)
            if (pm()._stateTrajectoryReading?.(plot)) return false;
            return !now.x.some(name => pm()._stateDerivativeFound?.(now.fileId, name)?.status === 'pending');
        }, { timeoutMs: 30000 }).catch(() => null);
        await nextFrame();
    }

    function animationReading(id, plot) {
        const out = animationOut(id, plot);
        if (!plot.div) return out;
        const slots = plot.stateSlots;
        const frame = out.frame;
        const read = values => (values?.length ? round(Number(values[Math.min(frame, values.length - 1)])) : null);
        const at = name => read(pm()._stateSeries(plot, name));
        // The derivative as the arrow reads it: a signal of the file, or the
        // one computed from the state variable.
        out.values = out.state.map((v, i) => {
            const series = pm()._stateDerivativeSeries?.(plot, i);
            const derivative = read(series);
            return { name: v.name, value: at(v.name), ...(derivative !== null ? { derivative } : {}) };
        });
        return out;
    }

    async function setAnimation(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        if (plot.mode !== 'state-anim') fail('not_available_in_mode', `Plot ${id} is "${plotType(app, plot).type}", not a state animation (set_plot_type state-anim-2 or state-anim-3).`);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) fail('invalid_arguments', 'Give what to do: play, time, speed, show, derivatives or read_file.');
        if (!plot.div) fail('plot_empty', `Plot ${id} has no state variables yet: add_signal gives them.`);
        if (args.play && args.time !== undefined) fail('invalid_arguments', '"time" pauses on a frame: leave "play" out, or play from there in a second call.');
        const dim = plot.stateAnimDim || 2;
        if (dim === 3 && args.show?.zoom_on_x !== undefined) fail('not_available_in_mode', '"zoom_on_x" is a 2D animation\'s.');
        const panel = panelElement(id);
        const control = selector => panel?.querySelector(`.state-anim-controls ${selector}`);
        if (args.derivatives !== undefined) {
            // Checked whole before any is applied.
            const slots = plot.stateSlots;
            const variables = pm().files.get(slots.fileId)?.data?.variables || {};
            const choices = args.derivatives.map((item) => {
                if (!slots.x.slice(0, dim).includes(item.variable)) {
                    fail('signal_not_found', `"${item.variable}" is not a state variable of plot ${id}.`, { state: slots.x.slice(0, dim) });
                }
                if (item.source !== 'signal') {
                    if (item.signal !== undefined) fail('invalid_arguments', `"signal" goes with source "signal", not "${item.source}".`);
                    return [item.variable, { source: item.source }];
                }
                if (!item.signal) fail('invalid_arguments', 'source "signal" needs "signal": the name of the signal that is the derivative.');
                const variable = variables[item.signal];
                if (!variable) fail('signal_not_found', `File ${slots.fileId} has no signal "${item.signal}".`);
                if (item.signal === item.variable || variable.dataType === 'string' || variable.plottable === false
                    || variable.kind === 'parameter' || variable.kind === 'abscissa') {
                    fail('not_plottable', `"${item.signal}" cannot be the derivative of "${item.variable}": it takes another signal of numbers of the file.`);
                }
                return [item.variable, { source: 'signal', name: item.signal }];
            });
            for (const [variable, choice] of choices) pm()._setStateDerivativeChoice(key, variable, choice);
            // "auto" may look among the file's signals: its answer is waited for.
            await derivativesSettled(plot);
        }
        if (args.read_file) {
            // As the bar's "Read the file" does after a Cancel; nothing to do
            // for a file in memory, or one whose rows are already played.
            pm()._ensureStateTrajectory(key, plot, { retry: true });
            pm()._renderStateSlotBar(key, plot);
        }
        // An answer says which rows are played: a read under way is waited for.
        if (args.derivatives === undefined) await derivativesSettled(plot);
        if (args.speed !== undefined) {
            const select = control('.sa-speed');
            if (select) {
                select.value = String(args.speed);
                select.dispatchEvent(new Event('change', { bubbles: true }));
            } else plot.animSpeed = args.speed;
        }
        for (const [name, value] of Object.entries(args.show || {})) {
            const box = control(ANIM_SHOW[name][1]);
            if (!box || box.checked === value) continue;
            box.checked = value;
            box.dispatchEvent(new Event('change', { bubbles: true }));
            await nextFrame();
        }
        if (args.time !== undefined) {
            const parsed = axisValueIn(args.time, timeKindOf(app, plot.stateSlots.fileId));
            if (parsed.error) fail('invalid_arguments', `time: ${parsed.error}`);
            const times = animationTimes(plot) || [];
            const frame = Math.min(Math.max(0, pm()._lowerBound(times, parsed.value)), Math.max(0, times.length - 1));
            // The scrubber's own input: it pauses, then draws that frame.
            const scrubber = control('.sa-scrubber');
            if (scrubber) {
                scrubber.value = String(frame);
                scrubber.dispatchEvent(new Event('input', { bubbles: true }));
            } else {
                pm()._stopAnim(plot);
                pm()._stateAnimUpdateFrame(plot, frame);
            }
        }
        if (args.play !== undefined && !!plot.animPlaying !== args.play) {
            pm()._stateAnimTogglePlay(key);
        }
        await nextFrame();
        await nextFrame();
        app._aiState.lastPanelId = id;
        return { result: animationOut(id, pm().plots.get(key)) };
    }

    // ─── The audio strip ───────────────────────────────────────────────

    // What the strip shows, read as it shows it. A plot's audio is its
    // selected signal over the plot's range (the whole record or the visible
    // window in a time series, the analysis' selection otherwise).
    function audioOut(id, plot) {
        const state = pm()._ensureAudioState(plot);
        const out = { plot: id, open: !!state.open };
        const sources = pm()._audioSources(plot);
        out.sources = sources.map(source => ({
            file: source.fileId,
            name: source.varName,
            playable: !!source.status.ok,
            ...(source.status.ok ? (Number.isFinite(source.status.sampleRate) ? { sample_rate: round(source.status.sampleRate, 8) } : {})
                : { reason: pm()._audioReasonText(source.status) }),
        }));
        if (!pm()._audioPanelPlayable(plot)) {
            out.playable = false;
            out.reason = pm()._audioButtonTitle(plot);
            return out;
        }
        out.playable = true;
        const selected = pm()._audioSelectedSource(plot);
        out.signal = selected ? { file: selected.fileId, name: selected.varName } : null;
        out.playing = pm()._audioPanelIsPlaying(plot);
        if (state.loading) {
            out.loading = { rows: state.loading.rows || 0, ...(Number.isFinite(state.loading.expected) ? { of: state.loading.expected } : {}) };
        }
        if (pm()._audioHeldBack(plot)) out.held_back = true;
        out.loop = !!state.loop;
        if (plot.mode === 'timeseries') out.window = pm()._audioWindowMode(plot);
        out.remove_dc = !!state.removeDC;
        out.volume = Math.round((Number(state.volume) || 0) * 100);
        out.muted = !!state.muted;
        if (selected?.status?.ok) {
            pm()._audioSettleIdleRange(plot);
            const range = pm()._audioRange(plot, selected);
            if (range) {
                const start = Number.isFinite(state.buffer?.startTime) ? state.buffer.startTime : range[0];
                const duration = state.buffer?.duration || Math.max(0, range[1] - range[0]);
                out.range = [round(range[0]), round(range[1])];
                out.duration = round(duration, 8);
                out.time = round(start + pm()._audioPosition(plot), 10);
            }
        }
        const note = panelElement(id)?.querySelector('.audio-strip-note')?.textContent?.trim();
        if (note) out.note = note;
        return out;
    }

    async function setAudio(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) return { result: audioOut(id, plot) };
        const listening = given.filter(name => name !== 'open');
        if (args.open === false && listening.length) {
            fail('invalid_arguments', `"open": false closes the strip: leave out ${listening.map(name => `"${name}"`).join(', ')}.`);
        }
        if (args.action === 'stop' && args.time !== undefined) fail('invalid_arguments', '"stop" goes back to the start: leave "time" out, or pause there.');
        if (args.window !== undefined && plot.mode !== 'timeseries') {
            fail('not_available_in_mode', 'All | Visible window is a time series\'; in an analysis its own selection is what sounds (set_analysis range).');
        }
        const state = pm()._ensureAudioState(plot);
        const button = () => panelElement(id)?.querySelector('.panel-audio-btn');
        if (args.open === false) {
            if (state.open) pm()._toggleAudioStrip(key);
            await nextFrame();
            return { result: audioOut(id, plot) };
        }
        if (!pm()._audioPanelPlayable(plot)) fail('not_available', pm()._audioButtonTitle(plot), { audio: audioOut(id, plot) });
        // The 🔊 button: anything asked of the strip opens it, as the user
        // would before reaching its controls.
        if (!state.open) {
            if (button()) button().click();
            else pm()._toggleAudioStrip(key);
            await nextFrame();
        }
        const strip = () => panelElement(id)?.querySelector('.audio-strip');
        const control = selector => strip()?.querySelector(selector);
        if (args.signal !== undefined) {
            const { fileId, name } = resolveSignal(args.signal);
            const source = pm()._audioSources(plot).find(entry => entry.fileId === fileId && entry.varName === name);
            if (!source) fail('signal_not_in_plot', `"${name}" is not drawn in plot ${id}.`, { sources: audioOut(id, plot).sources });
            if (!source.status.ok) fail('not_available', `"${name}" cannot be played: ${pm()._audioReasonText(source.status)}`);
            const select = control('.audio-source');
            if (select.value !== source.key) {
                select.value = source.key;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (args.remove_dc !== undefined && !!state.removeDC !== args.remove_dc) {
            const box = control('.audio-dc-input');
            box.checked = args.remove_dc;
            box.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (args.window !== undefined) control(`.audio-window-btn[data-window="${args.window}"]`).click();
        if (args.loop !== undefined && !!state.loop !== args.loop) control('.audio-loop').click();
        if (args.volume !== undefined) {
            // The slider's own input, which also unmutes, as moving it does.
            const slider = control('.audio-volume');
            slider.value = String(args.volume);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (args.muted !== undefined && !!state.muted !== args.muted) control('.audio-mute').click();
        if (args.time !== undefined) pm()._audioSeekToDataTime(key, args.time);
        const playing = () => pm()._audioPanelIsPlaying(plot) || !!state.loading?.startsTake;
        if (args.action === 'play' && !playing()) control('.audio-play').click();
        else if (args.action === 'pause' && playing()) control('.audio-play').click();
        else if (args.action === 'stop') control('.audio-stop').click();
        // A file in memory-saving mode reads the range before it sounds: wait
        // for it, up to a point, and say how far it got otherwise.
        const until = Date.now() + 30000;
        while (state.loading?.startsTake && Date.now() < until) {
            if (signal?.aborted) {
                pm()._audioCancelLoad(key, { quiet: true });
                fail('cancelled_by_client', 'The call was cancelled; the read of the range was stopped.');
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        await nextFrame();
        app._aiState.lastPanelId = id;
        return { result: audioOut(id, plot) };
    }

    // ─── A dashboard ───────────────────────────────────────────────────

    function dashboardItemsOut(plot) {
        let card = 0;
        let separator = 0;
        return pm()._dashboardItems(plot).map(item => {
            if (item.type === 'separator') {
                return { separator: ++separator, title: item.sep.title, background: item.sep.bg || 'none' };
            }
            const settings = pm()._dashboardCard(item.trace);
            return {
                card: ++card,
                signal: { file: item.trace.fileId, name: item.trace.varName },
                title: settings.title,
                ...(settings.description ? { description: settings.description } : {}),
                background: settings.bg || 'none',
                decimals: settings.decimals,
                span: settings.span,
            };
        });
    }

    function dashboardOut(id, plot) {
        const state = pm()._ensureDashboardState(plot);
        const fileId = plot.traces?.[0]?.fileId;
        const kind = fileId ? timeKindOf(app, fileId) : 'seconds';
        const out = { plot: id, size: state.size, follow: !!state.follow };
        if (!state.follow && Number.isFinite(state.time)) out.time = axisValueOut(state.time, kind);
        out.items = dashboardItemsOut(plot);
        return out;
    }

    function dashboardReadings(id, plot) {
        const state = pm()._ensureDashboardState(plot);
        const time = state.follow || state.time === null ? null : state.time;
        const cards = (plot.traces || []).map((trace, index) => {
            const reading = pm()._dashboardReading(trace, time);
            const kind = timeKindOf(app, trace.fileId);
            const value = reading.value;
            return {
                card: index + 1,
                signal: { file: trace.fileId, name: trace.varName },
                value: typeof value === 'number' ? round(value) : (value ?? null),
                unit: pm()._varUnit?.(trace.varName, trace.fileId) || '',
                ...(Number.isFinite(reading.time) ? { time: axisValueOut(reading.time, kind) } : {}),
            };
        });
        return { plot: id, analysis: 'dashboard', follow: !!state.follow, cards };
    }

    async function setDashboard(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        if (plot.mode !== 'dashboard') fail('not_available_in_mode', `Plot ${id} is "${plotType(app, plot).type}", not a dashboard (set_plot_type dashboard).`);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) fail('invalid_arguments', 'Give what to change: size, follow, time, cards or separators.');
        if (args.follow && args.time !== undefined) fail('invalid_arguments', '"time" shows one instant: it cannot follow the last value too.');
        if (!(plot.traces || []).length && (args.cards || args.time !== undefined)) fail('plot_empty', `Plot ${id} has no cards: add_signal adds them.`);
        const cardOf = ref => {
            const { fileId, name } = resolveSignal(ref);
            const trace = plot.traces.find(t => t.fileId === fileId && t.varName === name);
            if (!trace) fail('signal_not_in_plot', `Plot ${id} has no card for "${name}" of ${fileId}.`, { signals: signalsOf(plot) });
            return trace;
        };
        // Everything is checked before anything changes.
        const cardEdits = (args.cards || []).map(edit => ({ edit, trace: cardOf(edit.signal) }));
        const separatorCount = pm()._ensureDashboardState(plot).separators.length;
        for (const sep of args.separators || []) {
            if (sep.action !== 'add' && !(sep.separator >= 1 && sep.separator <= separatorCount)) {
                fail('invalid_arguments', `separators: ${sep.action} needs "separator", a number from 1 to ${separatorCount} (there are ${separatorCount}).`);
            }
            if (sep.before) cardOf(sep.before);
        }
        let time;
        if (args.time !== undefined) {
            const parsed = axisValueIn(args.time, timeKindOf(app, plot.traces[0].fileId));
            if (parsed.error) fail('invalid_arguments', `time: ${parsed.error}`);
            time = parsed.value;
        }
        if (args.size) pm()._setDashboardSize(key, args.size);
        if (args.follow !== undefined) {
            if (args.follow) pm()._setDashboardFollow(key, true);
            else if (time === undefined) {
                // Stops on the instant it shows now.
                const now = pm()._dashboardRange(plot);
                if (now) pm()._setDashboardTime(key, now[1]);
            }
        }
        if (time !== undefined) pm()._setDashboardTime(key, time);
        const background = value => (value === 'none' ? '' : value.toLowerCase());
        let rendered = false;
        for (const { edit, trace } of cardEdits) {
            const settings = pm()._dashboardCard(trace);
            if (edit.title !== undefined) settings.title = edit.title;
            if (edit.description !== undefined) settings.description = edit.description;
            if (edit.background !== undefined) settings.bg = background(edit.background);
            if (edit.decimals !== undefined) settings.decimals = String(edit.decimals);
            if (edit.span !== undefined) settings.span = edit.span;
            pm()._dashboardCard(trace);
            rendered = true;
        }
        if (rendered) pm()._renderDashboardCards(key);
        const separatorsInOrder = () => pm()._dashboardItems(plot).filter(item => item.type === 'separator').map(item => item.sep);
        const targets = (args.separators || []).map(sep => (sep.action === 'add' ? null : separatorsInOrder()[sep.separator - 1]));
        (args.separators || []).forEach((sep, index) => {
            if (sep.action === 'add') {
                const items = pm()._dashboardItems(plot);
                const before = sep.before ? cardOf(sep.before) : null;
                const gap = before ? items.findIndex(item => item.trace === before) : items.length;
                pm()._addDashboardSeparator(key, gap, { title: sep.title || '', bg: sep.background ? background(sep.background) : '' });
            } else if (sep.action === 'remove') {
                pm()._removeDashboardSeparator(key, targets[index].id);
            } else {
                if (sep.title !== undefined) targets[index].title = sep.title;
                if (sep.background !== undefined) targets[index].bg = background(sep.background);
                pm()._renderDashboardCards(key);
            }
        });
        for (const { edit, trace } of cardEdits) {
            if (edit.position === undefined) continue;
            const items = pm()._dashboardItems(plot);
            const from = items.findIndex(item => item.trace === trace);
            const to = Math.min(edit.position, items.length) - 1;
            if (to === from) continue;
            pm()._moveDashboardItem(key, from, to > from ? to + 1 : to);
        }
        await nextFrame();
        app._aiState.lastPanelId = id;
        return { result: dashboardOut(id, pm().plots.get(key)) };
    }

    // ─── An analysis' panes (its bar, its splitter, its drawer) ─────────

    // Per analysis: its state, the bar's layout setter and toggles, Reset,
    // the legend's show/hide/only, and the "Update" of a live file.
    const ANALYSIS_VIEW = {
        fft: { state: '_ensureFftState', layout: '_setFftLayout', timeSeries: '_toggleFftTimeSeries', options: '_toggleFftOptions', reset: '_resetFftView', legend: '_setFftLegendSelection' },
        histogram: { state: '_ensureHistogramState', layout: '_setHistogramLayout', timeSeries: '_toggleHistogramTimeSeries', options: '_toggleHistogramOptions', reset: '_resetHistogramView', legend: '_setHistogramLegendSelection' },
        heatmap: { state: '_ensureCalendarHeatmapState', layout: '_setCalendarHeatmapLayout', timeSeries: '_toggleCalendarHeatmapTimeSeries', options: '_toggleCalendarHeatmapOptions', reset: '_resetCalendarHeatmapView', legend: '_setCalendarHeatmapLegendSelection', update: '_refreshDirtyCalendarHeatmap' },
        'temporal-profile': { state: '_ensureTemporalProfileState', layout: '_setTemporalProfileLayout', timeSeries: '_toggleTemporalProfileTimeSeries', options: '_toggleTemporalProfileOptions', reset: '_resetTemporalProfileView', legend: '_setTemporalProfileLegendSelection' },
        integral: { state: '_ensureIntegralState', layout: '_setIntegralLayout', timeSeries: '_toggleIntegralTimeSeries', options: '_toggleIntegralOptions', reset: '_resetIntegralView', legend: '_setIntegralLegendSelection' },
        'curve-fit': { state: '_ensureCurveFitState', layout: '_setCurveFitLayout', options: '_toggleCurveFitOptions', reset: '_resetCurveFitView', legend: '_setCurveFitLegendSelection' },
        trend: { state: '_ensureTrendState', layout: '_setTrendLayout', options: '_toggleTrendOptions', reset: '_resetTrendView', legend: '_setTrendLegendSelection' },
        correlation: { state: '_ensureCorrelationState', layout: '_setCorrelationLayout', timeSeries: '_toggleCorrelationTimeSeries', options: '_toggleCorrelationOptions', reset: '_resetCorrelationView', legend: '_setCorrelationLegendSelection', update: '_refreshDirtyCorrelation' },
        'phase2d-fit': { state: '_ensurePhase2dState', layout: '_setPhase2dFitLayout', timeSeries: '_togglePhase2dFitTimeSeries', options: '_togglePhase2dOptions', reset: '_resetPhase2dFitView', update: '_refreshDirtyPhase2dFit' },
    };

    // The analysis' own pane (the 2D fit's is its time pane), and the
    // chart it is drawn in.
    function analysisPaneDiv(plot, analysis) {
        if (analysis === 'phase2d-fit') return plot.phase2dFitTimeDiv || null;
        const name = compactAnalysisFor(plot)?.pane?.div;
        return name ? plot[name] || null : null;
    }

    function analysisViewOut(id, key, plot, analysis) {
        const spec = ANALYSIS_VIEW[analysis];
        const state = pm()[spec.state](plot);
        const view = {
            layout: state.layout === 'horizontal' ? 'side_by_side' : 'stacked',
            options_panel: state.optionsVisible !== false,
        };
        if (spec.timeSeries) view.time_series = !state.timeSeriesHidden;
        if (Number.isFinite(state.split)) view.split = round(state.split, 3);
        if (analysis === 'curve-fit') {
            view.residuals = !state.residualsHidden;
            view.active = (state.activeFit ?? 0) + 1;
        }
        if (analysis === 'trend') {
            view.table = !state.tableHidden;
            view.active = state.activeSegment === -1 ? 0 : (state.activeSegment ?? 0) + 1;
            if (Number.isFinite(state.bandSigma)) view.band_sigma = state.bandSigma;
        }
        if (analysis === 'phase2d-fit') view.active = (state.activePairIndex ?? 0) + 1;
        if (analysis === 'integral' && plot._integralPieVisible) view.pie_split = round(state.pieSplit, 3);
        if (analysis === 'fft') {
            const range = (lo, hi) => (Number.isFinite(state[lo]) && Number.isFinite(state[hi]) ? { min: round(state[lo]), max: round(state[hi]) } : 'auto');
            view.fft = { log_frequency: !!state.freqLog, period_unit: state.periodUnit || 'seconds', frequency_range: range('fMin', 'fMax'), amplitude_range: range('yMin', 'yMax') };
        }
        const div = analysisPaneDiv(plot, analysis);
        if (div?._fullLayout) {
            for (const axis of ['x', 'y']) {
                const range = pm()._plotAxisRange({ div }, axis);
                if (range) view[`pane_${axis}_range`] = { min: round(range[0]), max: round(range[1]) };
            }
        }
        return { plot: id, analysis, view, ...analysisSummary(app, id, plot) };
    }

    async function setAnalysisView(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const { analysis } = plotType(app, plot);
        const spec = ANALYSIS_VIEW[analysis];
        if (!spec) fail('no_analysis', `Plot ${id} shows no analysis: set_analysis turns one on.`);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) fail('invalid_arguments', 'Give what to change (the answer of get_analysis_result says how the panes are now).');
        const only = (name, ...analyses) => {
            if (args[name] !== undefined && !analyses.includes(analysis)) fail('not_available_in_mode', `"${name}" is ${analyses.join(' or ')}'s; plot ${id} shows ${analysis}.`);
        };
        only('residuals', 'curve-fit');
        only('table', 'trend');
        only('zoom_active', 'trend');
        only('band_sigma', 'trend');
        only('swap_pair', 'correlation');
        only('fft', 'fft');
        only('pie_split', 'integral');
        only('active', 'curve-fit', 'trend', 'phase2d-fit');
        if (args.time_series !== undefined && !spec.timeSeries) fail('not_available_in_mode', `${analysis} has no time pane to fold: "residuals" or "table" folds its second pane.`);
        if (args.update && !spec.update) fail('not_available_in_mode', `${analysis} recomputes by itself when a live file grows: it has no Update.`);
        const state = () => pm()[spec.state](pm().plots.get(key));
        if (args.active !== undefined) {
            const count = analysis === 'curve-fit' ? (state().fits || []).length
                : analysis === 'trend' ? (state().segments || []).length
                    : (pm().plots.get(key).phaseTraces || []).length;
            if (args.active === 0 && analysis !== 'trend') fail('invalid_arguments', '"active" 0 (none) is a trend\'s: give a number from 1.');
            if (args.active > count) fail('invalid_arguments', `"active": there are ${count}.`);
        }
        if (args.swap_pair !== undefined && args.swap_pair > (plot.phaseTraces || []).length) {
            fail('invalid_arguments', `"swap_pair": plot ${id} has ${(plot.phaseTraces || []).length} pair(s).`);
        }
        for (const name of ['pane_x_range', 'pane_y_range']) {
            if (args[name] && !(args[name].min < args[name].max)) fail('invalid_arguments', `${name}: "min" must be below "max".`);
        }
        const notes = [];
        const settle = () => settlePlot(key, signal);
        if (args.layout) {
            const layout = args.layout === 'side_by_side' ? 'horizontal' : 'vertical';
            if (state().layout !== layout) { pm()[spec.layout](key, layout); await settle(); }
        }
        if (args.time_series !== undefined && !state().timeSeriesHidden !== args.time_series) {
            pm()[spec.timeSeries](key); await settle();
        }
        if (args.options_panel !== undefined && (state().optionsVisible !== false) !== args.options_panel) {
            pm()[spec.options](key); await settle();
        }
        if (args.residuals !== undefined && !state().residualsHidden !== args.residuals) {
            pm()._toggleCurveFitResiduals(key); await settle();
        }
        if (args.table !== undefined && !state().tableHidden !== args.table) {
            pm()._toggleTrendTable(key); await settle();
        }
        if (args.split !== undefined) {
            if (pm()._setAnalysisSplit(key, args.split) === null) notes.push('No split to set while one pane is folded.');
            await settle();
        }
        if (args.pie_split !== undefined) {
            if (pm()._setIntegralPieSplit(key, args.pie_split) === null) notes.push('The pie is not shown (set_analysis showPie): its share is kept for when it is.');
            await settle();
        }
        if (args.active !== undefined) {
            if (analysis === 'curve-fit') pm()._setCurveFitActive(key, args.active - 1);
            else if (analysis === 'trend') pm()._setTrendActive(key, args.active === 0 ? -1 : args.active - 1);
            else {
                state().activePairIndex = args.active - 1;
                pm()._renderPhase2dFitDrawer(key, pm().plots.get(key), { results: pm().plots.get(key)._phase2dFits || [] });
            }
            await settle();
        }
        if (args.reset) {
            pm()[spec.reset](key);
            await settle();
        }
        if (args.update) {
            pm()[spec.update](key);
            await settle();
        }
        if (args.swap_pair !== undefined) {
            pm()._invertCorrelationPair(key, args.swap_pair - 1);
            await settle();
        }
        if (args.fft) {
            const fft = args.fft;
            const now = pm().plots.get(key);
            const fs = state();
            if (fft.log_frequency !== undefined && !!fs.freqLog !== fft.log_frequency) {
                await pm()._toggleFftFrequencyLog(key);
                await settle();
            }
            if (fft.period_unit !== undefined) {
                if (fs.xAxisMode !== 'period') notes.push('"period_unit" applies when the spectrum reads periods (set_analysis xAxisMode "period").');
                fs.periodUnit = fft.period_unit;
                pm()._applyFftPeriodUnit(now);
                pm()._syncFftOptionsPanel(now);
            }
            let limits = false;
            for (const [name, lo, hi] of [['frequency_range', 'fMin', 'fMax'], ['amplitude_range', 'yMin', 'yMax']]) {
                const value = fft[name];
                if (value === undefined) continue;
                if (value !== 'auto' && !(value.min < value.max)) fail('invalid_arguments', `fft.${name}: "min" must be below "max".`);
                fs[lo] = value === 'auto' ? null : value.min;
                fs[hi] = value === 'auto' ? null : value.max;
                limits = true;
            }
            if (limits) {
                await pm()._applyFftAxisLimits(now);
                pm()._syncFftOptionsPanel(now);
                await settle();
            }
        }
        if (args.zoom_active) {
            if (state().activeSegment === -1) notes.push('No segment is active: give "active" first.');
            else await pm()._zoomTrendSegment(key);
            await settle();
        }
        if (args.band_sigma !== undefined) {
            state().bandSigma = args.band_sigma;
            pm()._seedTrendBandFromResult(key);
            await settle();
        }
        if (args.fit_pane) {
            const now = pm().plots.get(key);
            const div = analysisPaneDiv(now, analysis);
            if (!div?._fullLayout) notes.push('The analysis pane is not drawn.');
            else if (!pm()._analysisFitPlan?.(now)?.toolbarOwnsMain) {
                // One pane left: the toolbar's buttons are the pane's.
                await pm()._runWithEagerDetailLoading(key, () => (args.fit_pane === 'all' ? pm()._autoScalePlot(key, now) : pm()._autoScalePlotAxis(key, now, args.fit_pane)));
            } else {
                await pm()._runWithEagerDetailLoading(key, () => pm()._fitAnalysisPane(key, now, args.fit_pane));
            }
            await settle();
        }
        for (const [name, axis] of [['pane_x_range', 'x'], ['pane_y_range', 'y']]) {
            if (!args[name]) continue;
            const div = analysisPaneDiv(pm().plots.get(key), analysis);
            const done = div ? await pm()._setPlotAxisRange(key, axis, [args[name].min, args[name].max], { div }) : 'no_axis';
            if (done === 'log_needs_positive') notes.push(`${name}: that axis is logarithmic, so both ends must be above 0.`);
            else if (done === 'category') notes.push(`${name}: that axis is of categories.`);
            else if (done !== true) notes.push(`${name}: the analysis pane is not drawn.`);
            await settle();
        }
        app._aiState.lastPanelId = id;
        const result = analysisViewOut(id, key, pm().plots.get(key), analysis);
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    async function saveFitAsSignal(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        if (plot.mode !== 'curve-fit') fail('not_available_in_mode', `Plot ${id} shows no curve fit: set_analysis "curve-fit" first.`);
        if (pm()._analysisBusy(plot)) await pm().whenAnalysisSettled(key, { signal, timeoutMs: DEFAULT_WAIT_S * 1000 });
        const saved = pm()._saveCurveFitSignal(key, args.kind || 'fit');
        if (!saved) {
            const message = pm().plots.get(key)?._curveFitSignalMessage?.text;
            fail('not_available', message || 'The active fit has no result to save: get_analysis_result says why.');
        }
        await nextFrame();
        app._aiState.lastPanelId = id;
        const fileId = plot.traces?.[0]?.fileId;
        const entry = pm()._curveFitActiveEntry?.(plot);
        const r = (plot._curveFitResults || []).find(c => c.entry === entry);
        return { result: { plot: id, created: { file: r?.trace?.fileId || fileId, name: saved.name }, formula: saved.formula } };
    }

    // The code each analysis' options panel and range section call.
    const ANALYSIS_SETTERS = {
        fft: { options: '_setFftOptions', range: '_setFftRange', panel: '_renderFftOptionsPanel' },
        histogram: { options: '_setHistogramOptions', range: '_setHistogramRange', panel: '_renderHistogramOptionsPanel' },
        heatmap: { options: '_setCalendarHeatmapOptions', range: '_setCalendarHeatmapRange', panel: '_renderCalendarHeatmapOptionsPanel' },
        'temporal-profile': { options: '_setTemporalProfileOptions', range: '_setTemporalProfileRange', panel: '_renderTemporalProfileOptionsPanel' },
        integral: { options: '_setIntegralOptions', range: '_setIntegralRange', panel: '_renderIntegralOptionsPanel' },
        // A list of fits (segments), each with its own signal and range.
        'curve-fit': { options: '_setCurveFits' },
        trend: { options: '_setTrends' },
        // Of a 2D plot's pairs.
        correlation: { range: '_setCorrelationRange' },
        'phase2d-fit': { options: '_setPhase2dFitOptions', range: '_setPhase2dFitRange' },
    };
    const PAIR_ANALYSES = new Set(['correlation', 'phase2d-fit']);

    // A signal of a list analysis: one the plot shows.
    function plotTrace(id, plot, ref) {
        const { fileId, name } = resolveSignal(ref);
        if (!(plot.traces || []).some(t => t.fileId === fileId && t.varName === name)) {
            fail('signal_not_in_plot', `Plot ${id} does not show "${name}" of ${fileId}: add it with add_signal first.`, { signals: signalsOf(plot) });
        }
        return { fileId, varName: name };
    }
    // A fit's or segment's range, in the app's terms (a selection without
    // bounds when left out: the panel seeds it from the view, as Add does).
    function itemRange(plot, range) {
        if (!range) return { rangeFull: false };
        const r = rangeIn(plot, range);
        return r.full ? { rangeFull: true } : { rangeFull: false, x1: Math.min(r.x1, r.x2), x2: Math.max(r.x1, r.x2) };
    }
    // The command's params of a list analysis, in its setter's terms.
    const LIST_PARAMS = {
        'curve-fit': (id, plot, params) => ({
            ...params,
            ...(params.fits ? {
                fits: params.fits.map(fit => ({ ...plotTrace(id, plot, fit.signal), model: fit.model, ...itemRange(plot, fit.range) })),
            } : {}),
        }),
        trend: (id, plot, params) => ({
            ...params,
            ...(params.segments ? {
                segments: params.segments.map(segment => ({
                    ...plotTrace(id, plot, segment.signal),
                    ...itemRange(plot, segment.range),
                    band: segment.band || null,
                    expModel: segment.expModel || 'none',
                })),
            } : {}),
        }),
    };
    const CALENDAR_ONLY = new Set(['heatmap', 'temporal-profile']);
    function calendarReady(plot, analysis) {
        if (analysis === 'heatmap') return (plot.traces || []).some(trace => pm()._calendarHeatmapTraceEligibility(trace)?.ok);
        return pm()._temporalProfileHasCalendarTrace(plot);
    }

    function analysisResult(plot) {
        if (plot.mode === 'fft') {
            const scale = plot.fft?.amplitudeScale || 'normal';
            return {
                amplitude_scale: scale,
                spectra: (plot._fftSpectraFull || [])
                    .filter(entry => entry.visible !== false && entry.visible !== 'legendonly')
                    .map(entry => fftSpectrumSummary(entry)),
            };
        }
        if (plot.mode === 'histogram') {
            return histogramSummary(plot._histSpec, plot._histSummary || []);
        }
        const visible = model => pm()._isVisible(model.trace);
        if (plot.mode === 'heatmap') {
            const state = plot.heatmap || {};
            const models = (plot._calendarHeatmapModels || []).filter(visible);
            return heatmapSummary({
                calendarMode: state.calendarMode,
                aggregation: state.aggregation,
                rowStepMs: pm()._calendarHeatmapGridRowStepMs(plot, state),
            }, models.map(model => ({
                fileId: model.trace.fileId,
                varName: model.trace.varName,
                x: model.grid?.x || [],
                z: pm()._calendarHeatmapZ(model.grid, state.aggregation),
            })));
        }
        if (plot.mode === 'temporal-profile') {
            const state = plot.temporalProfile || {};
            const models = (plot._temporalProfileModels || []).filter(visible);
            return temporalProfileSummary(models.map(model => ({
                fileId: model.trace.fileId, varName: model.trace.varName, unit: model.unit, result: model.result,
            })), { enabled: id => pm()._temporalProfileCategoryEnabled(state, id) });
        }
        if (plot.mode === 'integral') {
            return integralSummary(pm()._integralExportTable(plot));
        }
        if (plot.mode === 'curve-fit') return curveFitSummary(pm()._curveFitSummaryCsv(plot));
        if (plot.mode === 'trend') return tableSummary(pm()._trendSummaryCsv(plot), 'segments');
        if (plot.mode === 'correlation') return correlationSummary(plot._correlationResults || []);
        if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled) return tableSummary(pm()._phase2dFitSummaryCsv(plot), 'fits');
        return null;
    }

    function rangeIn(plot, range) {
        if (!range || range.full) return { full: true };
        const fileId = plotTimeFile(app, plot);
        const kind = fileId ? timeKindOf(app, fileId) : 'seconds';
        const start = axisValueIn(range.start, kind);
        const end = axisValueIn(range.end, kind);
        if (start.error || end.error) fail('invalid_range', start.error || end.error);
        if (start.value === end.value) fail('invalid_range', 'start and end are the same point.');
        return { full: false, x1: start.value, x2: end.value };
    }

    async function setAnalysis(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const { type } = plotType(app, plot);
        if (type === 'phase2d') return setPairAnalysis(id, key, plot, args, signal);
        if (type !== 'timeseries') {
            fail('not_available_in_mode', `set_analysis works on a time-series or a 2D plot; plot ${id} is "${type}".`);
        }
        if (PAIR_ANALYSES.has(args.analysis)) {
            fail('not_available_in_mode', `${args.analysis} works on pairs: on a 2D plot (set_plot_type "phase2d", then add_signal with "pairs"); plot ${id} is a time series.`);
        }
        const target = args.analysis === 'none' ? 'timeseries' : args.analysis;
        if (target !== 'timeseries' && !(plot.traces || []).length) {
            fail('plot_empty', `Plot ${id} shows no signal: add one with add_signal first.`);
        }
        if (CALENDAR_ONLY.has(target) && !calendarReady(plot, target)) {
            fail('not_available_in_mode', `${args.analysis} needs signals on a calendar time axis (dates, shown as dates); plot ${id} has none.`);
        }
        const range = args.range ? rangeIn(plot, args.range) : null;
        // Everything that can refuse is checked before the plot changes: a
        // refused call leaves the analysis on screen as it was.
        const setters = target === 'timeseries' ? null : ANALYSIS_SETTERS[target];
        if (range && setters && !setters.range) {
            fail('invalid_arguments', `${args.analysis} has a range per ${target === 'trend' ? 'segment' : 'fit'}: give it there, not as "range".`);
        }
        const params = target === 'timeseries' ? {}
            : LIST_PARAMS[target] ? LIST_PARAMS[target](id, plot, args.params || {}) : (args.params || {});
        app._aiState.lastPanelId = id;
        if (plot.mode !== target) {
            pm()._requestModeChange(key, target);
            await waitFor(() => {
                const now = pm().plots.get(key);
                return now?.mode === target && !!now.div;
            }, { signal });
        }
        const now = pm().plots.get(key);
        if (target === 'timeseries') {
            return { result: { plot: id, analysis: 'none', signals: (now.traces || []).map(t => ({ file: t.fileId, name: t.varName })) } };
        }
        if (Object.keys(params).length) {
            pm()[setters.options](key, params);
            // The panel as the user would have left it (a typed field is not
            // rebuilt under the user's hand, but a command types nowhere).
            const shown = pm().plots.get(key);
            if (shown) pm()[setters.panel]?.(key, shown);
        }
        if (range) pm()[setters.range](key, range);
        const waitS = args.wait_s ?? DEFAULT_WAIT_S;
        const settled = await pm().whenAnalysisSettled(key, { signal, timeoutMs: waitS * 1000 });
        return { result: settledAnswer(id, key, args.analysis, settled, waitS) };
    }

    // An analysis of a 2D plot's pairs, turned on as the Analysis menu does
    // (_pickAnalysis): None is the plain 2D plot.
    async function setPairAnalysis(id, key, plot, args, signal) {
        if (args.analysis !== 'none' && !PAIR_ANALYSES.has(args.analysis)) {
            fail('not_available_in_mode', `${args.analysis} works on a time series; plot ${id} is a 2D plot of pairs. On it: ${[...PAIR_ANALYSES].join(', ')}.`);
        }
        if (args.analysis !== 'none' && !(plot.phaseTraces || []).length) {
            fail('plot_empty', `Plot ${id} shows no pair: add one with add_signal ("pairs") first.`);
        }
        const range = args.range ? rangeIn(plot, args.range) : null;
        app._aiState.lastPanelId = id;
        const target = args.analysis === 'none' ? 'phase2d' : args.analysis;
        pm()._pickAnalysis(key, target);
        const mode = target === 'correlation' ? 'correlation' : 'phase2d';
        await waitFor(() => {
            const now = pm().plots.get(key);
            if (now?.mode !== mode || !now.div) return false;
            if (target === 'correlation') return !!now.correlationDiv;
            if (target === 'phase2d-fit') return !!now.phase2d?.fitEnabled && !!now.phase2dFitContainer?.isConnected;
            return !now.phase2d?.fitEnabled;
        }, { signal });
        const now = pm().plots.get(key);
        if (target === 'phase2d') return { result: { plot: id, analysis: 'none', signals: signalsOf(now) } };
        const setters = ANALYSIS_SETTERS[target];
        const params = args.params || {};
        const pairs = (now.phaseTraces || []).length;
        if (params.models && params.models.length > pairs) {
            fail('invalid_arguments', `"models" has ${params.models.length} entries; plot ${id} shows ${pairs} pair${pairs === 1 ? '' : 's'} (one model each, in their order).`);
        }
        if (Object.keys(params).length) {
            pm()[setters.options](key, params);
            const shown = pm().plots.get(key);
            if (shown) pm()[setters.panel]?.(key, shown);
        }
        if (range) pm()[setters.range](key, range);
        const waitS = args.wait_s ?? DEFAULT_WAIT_S;
        const settled = await pm().whenAnalysisSettled(key, { signal, timeoutMs: waitS * 1000 });
        return { result: settledAnswer(id, key, args.analysis, settled, waitS) };
    }

    // An analysis as the model reads it once it settled (or did not in time):
    // its settings, range and status, and, when done, a bounded summary of its
    // result.
    function settledAnswer(id, key, analysis, settled, waitS) {
        if (settled.outcome === 'aborted') fail('cancelled_by_client', 'The call was cancelled.');
        if (settled.outcome === 'gone') {
            fail('analysis_gone', `The analysis of plot ${id} was changed or closed in the app meanwhile.`);
        }
        const after = pm().plots.get(key);
        const result = { plot: id, analysis };
        Object.assign(result, analysisSummary(app, id, after));
        // Where things are, in words: told "left" and "right" of a stacked
        // FFT, the user looked for panes that were above and below.
        const spec = ANALYSIS_VIEW[analysis];
        if (spec && after) {
            const state = pm()[spec.state](after);
            const sideBySide = state.layout === 'horizontal';
            const where = [];
            if (spec.timeSeries) {
                where.push(state.timeSeriesHidden ? 'the result alone (time series hidden)'
                    : sideBySide ? 'the time series on the left, the result on the right'
                        : 'the time series above, the result below');
            }
            if (state.optionsVisible !== false) where.push('its settings in a panel at the plot\'s right');
            if (where.length) result.on_screen = where.join('; ');
        }
        if (settled.outcome === 'cancelled') {
            result.status = 'cancelled_by_user';
            result.note = 'Cancel was pressed (in the app, or by cancel_analysis): the previous result and its settings are back (shown above).';
        } else if (settled.outcome === 'timeout') {
            result.status = 'computing';
            result.note = `Not done after ${waitS} s; it goes on in the app. Call get_analysis_result later.`;
        } else if (settled.outcome === 'error') {
            result.status = 'error';
        } else {
            result.status = 'done';
            const summary = analysisResult(after);
            if (summary) result.result = summary;
            else result.note = 'No summary of this analysis\' result yet: capture_plot shows it.';
        }
        return result;
    }

    async function getAnalysisResult(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const { analysis } = plotType(app, plot);
        if (plot.mode === 'dashboard') return { result: dashboardReadings(id, plot) };
        if (plot.mode === 'state-anim') {
            // A computed derivative that is still being read is waited for.
            if (plot.div) await derivativesSettled(plot);
            return { result: animationReading(id, plot) };
        }
        if (analysis === 'none') fail('no_analysis', `Plot ${id} shows no analysis: set_analysis turns one on.`);
        const waitS = args.wait_s ?? DEFAULT_WAIT_S;
        // Nothing computing: the result on screen, at once.
        const settled = pm()._analysisBusy(plot)
            ? await pm().whenAnalysisSettled(key, { signal, timeoutMs: waitS * 1000 })
            : { outcome: plot._analysisLastStatus === 'error' ? 'error' : 'done' };
        return { result: settledAnswer(id, key, analysis, settled, waitS) };
    }

    async function cancelAnalysis(args) {
        const { id, key, plot } = resolvePlot(args.plot);
        const { analysis } = plotType(app, plot);
        if (analysis === 'none') fail('no_analysis', `Plot ${id} shows no analysis.`);
        if (!pm()._analysisBusy(plot)) {
            return { result: { plot: id, analysis, cancelled: false, note: 'Nothing was being computed.', ...analysisSummary(app, id, plot) } };
        }
        // The pill's Cancel button: the work stops, the result on screen and
        // its settings stay.
        pm()._cancelAnalysisComputation(key, plot);
        await nextFrame();
        const after = pm().plots.get(key);
        return { result: { plot: id, analysis, cancelled: true, ...analysisSummary(app, id, after) } };
    }

    // Why a signal of a file cannot be loaded (_seenColumnsInfo's `reason`).
    const NOT_LOADABLE = {
        text: 'a text signal',
        'own-index': 'it has its own index, not the file\'s time',
        'no-source': 'it cannot be read from the file in memory-saving mode',
    };

    // The "load" of run_python: the signals into Python by the code of the
    // panel's Signals… button (python-load-methods.js), so what Python is
    // given is what the user would load: every row, as the file is shown.
    async function loadIntoPython(load, { signal }) {
        const fileId = resolveFile(load.file);
        const seen = pm()._seenColumnsInfo(fileId);
        if (!seen) fail('file_not_found', `File ${fileId} has no data to load.`);
        const byName = new Map(seen.variables.map(variable => [variable.name, variable]));
        const asked = load.signals === 'all' ? seen.variables.map(variable => variable.name) : [...new Set(load.signals)];
        const notLoaded = [];
        const names = [];
        for (const name of asked) {
            const variable = byName.get(name);
            if (!variable) {
                if (name === seen.timeName) {
                    notLoaded.push({ name, reason: 'it is the time axis: it comes as t (numpy) or the index of df (pandas)' });
                    continue;
                }
                fail('signal_not_found', `File ${fileId} has no signal "${name}".`, {
                    file: fileId, did_you_mean: closeNames(name, [...byName.keys()]),
                });
            }
            if (variable.reason) notLoaded.push({ name, reason: NOT_LOADABLE[variable.reason] || variable.reason });
            else names.push(name);
        }
        if (!names.length) {
            fail('nothing_to_load', `None of the signals asked for can be loaded into Python.`, { not_loaded: notLoaded });
        }
        if (app._pythonPanel?.load) {
            fail('python_busy', 'The app is loading signals into Python already; try again when it is done.');
        }
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        const form = load.form === 'pandas' ? 'pandas' : 'numpy';
        // The load sets the panel's `load` before its first await, so a
        // cancel of the call can stop it as the panel's Stop button does.
        const onAbort = () => app._pythonPanel?.load?.controller?.abort();
        signal?.addEventListener?.('abort', onAbort, { once: true });
        let answer;
        try {
            answer = await app._pythonLoadFile(fileId, names, form);
        } finally {
            signal?.removeEventListener?.('abort', onAbort);
        }
        if (!answer?.ok) {
            const reason = answer?.reason;
            if (reason === 'cancelled') {
                if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled; the load was stopped. Python and its variables stay.');
                fail('cancelled_by_user', 'The user stopped the load in the app. Python and its variables stay; the code was not run.');
            }
            if (reason === 'too-large') {
                fail('too_large', `The signals are over what Python can be handed: ${app._pythonLoadLimit?.()} numbers (rows × (signals + the time)). Load fewer signals.`);
            }
            if (reason === 'busy') fail('python_busy', 'The app is loading signals into Python already; try again when it is done.');
            if (reason === 'no-file') fail('file_not_found', `File ${fileId} is no longer open.`);
            fail('python_failed', 'The signals could not be loaded into Python; the Python panel says why.');
        }
        const info = answer.info || {};
        const loaded = { file: fileId, form, signals: names, rows: info.rows ?? null };
        if (form === 'numpy') {
            loaded.variables = { sig: 'dict: signal name → read-only numpy array', t: 'numpy array of the time in seconds', fs: 'sample rate in Hz, or None' };
            if (seen.timeKind === 'calendar') loaded.variables.t = 'numpy array: seconds from the first row (the axis is a calendar)';
            if (seen.timeKind === 'index') loaded.variables.t = 'numpy array: row numbers (the file has no time)';
            loaded.fs = Number.isFinite(info.fs) ? info.fs : null;
            if (loaded.fs === null && Number.isFinite(info.stepMin) && Number.isFinite(info.stepMax)) {
                loaded.time_step = { min: info.stepMin, max: info.stepMax };
            }
        } else {
            loaded.variables = { df: `pandas DataFrame: one column per signal, the time ("${seen.timeName}") as index` };
        }
        if (notLoaded.length) loaded.not_loaded = notLoaded;
        return loaded;
    }

    function pythonVariables(engine) {
        const all = engine.variables || [];
        const out = {
            variables: all.slice(0, MAX_PYTHON_VARIABLES)
                .map(({ name, type, size }) => ({ name, type, ...(size ? { size } : {}) })),
        };
        if (all.length > MAX_PYTHON_VARIABLES) out.variables_more = all.length - MAX_PYTHON_VARIABLES;
        return out;
    }

    // The scripts the assistant left in the editor, by the name it asked
    // for: their tab and the text it last put there. Only these tabs are
    // ever written; a tab whose text is no longer that text was edited.
    const assistantScripts = new Map();

    // The tab a script goes to: the assistant's own of that name (written
    // again, after asking when the user changed it since), or a new one,
    // with the next free name when a tab of the user has it.
    async function putScript(name, code, { client, signal }) {
        const mine = assistantScripts.get(name);
        const before = mine ? app._pythonTabText(mine.tab) : null;
        if (before !== null) {
            if (before !== mine.text && before !== code) {
                const tabName = app._pythonTabs().find(tab => tab.id === mine.tab)?.name || name;
                const yes = await hooks.confirm({
                    command: 'run_python', client, signal,
                    title: text('aiConfirmScriptTitle', { name: tabName }),
                    message: text('aiConfirmScriptBody', { client, name: tabName }),
                    confirmText: text('aiConfirmScriptReplace'),
                });
                if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
                if (!yes) {
                    fail('denied_by_user', `The user kept their changes to ${tabName}: nothing was run. Give another script name, or ask them.`);
                }
            }
            if (app._pythonReplaceTabText(mine.tab, code)) {
                assistantScripts.set(name, { tab: mine.tab, text: code });
                return { tab: mine.tab, replaced: true };
            }
        }
        const tab = app._pythonOpenTab({ name, text: code, saved: false, activate: true, focus: false });
        assistantScripts.set(name, { tab, text: code });
        return { tab, replaced: false };
    }

    function scriptOut(asked, script) {
        const name = app._pythonTabs().find(tab => tab.id === script.tab)?.name || asked;
        const out = { name, tab: script.replaced ? 'replaced' : 'new' };
        if (!script.replaced && name !== asked) out.note = `A tab of the user is called ${asked}, so the script is in ${name}.`;
        return out;
    }

    // Python for this connection: the user says yes once.
    async function allowPython(command, { client, connection, signal }) {
        if (pythonAllowed.has(connection)) return;
        const yes = await hooks.confirm({
            command, client, signal,
            title: text('aiConfirmPythonTitle'),
            message: text('aiConfirmPythonBody', { client }),
            confirmText: text('aiConfirmPythonAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', 'The user did not allow Python for this session.');
        pythonAllowed.add(connection);
    }

    async function runPython(args, { signal, client, connection }) {
        if (!app._pythonIsOffered?.()) {
            fail('python_unavailable', 'Python is not offered in this window of the app.');
        }
        if (args.code === undefined && args.load === undefined) {
            fail('invalid_arguments', 'Give "code", "load" or both.');
        }
        if (args.script !== undefined && args.code === undefined) {
            fail('invalid_arguments', '"script" names the tab the code goes to: give "code" too.');
        }
        // Wrong names are said before the user is asked anything.
        if (args.load) {
            const fileId = resolveFile(args.load.file);
            const seen = pm()._seenColumnsInfo(fileId);
            const known = new Set([...(seen?.variables || []).map(v => v.name), seen?.timeName]);
            const unknown = args.load.signals === 'all' ? [] : args.load.signals.filter(name => !known.has(name));
            if (unknown.length) {
                fail('signal_not_found', `File ${fileId} has no signal "${unknown[0]}".`, {
                    file: fileId, did_you_mean: closeNames(unknown[0], [...known].filter(Boolean)),
                });
            }
        }
        await allowPython('run_python', { client, connection, signal });
        app.openPythonPanel?.();
        const engine = app._pythonEngine();
        app._pythonAppend?.('ran', `${text('aiPythonRanBy', { client })}\n`, { force: true });
        const loaded = args.load ? await loadIntoPython(args.load, { signal }) : null;
        if (args.code === undefined) {
            return { result: { loaded, ...pythonVariables(engine) } };
        }
        // A script goes to the assistant's own tab and runs as Run runs it;
        // other code is typed in the console, where the user sees it.
        const script = args.script !== undefined ? await putScript(args.script, args.code, { client, signal }) : null;
        if (!script) app._pythonAppend?.('echo', args.code, { force: true });
        return collectRun(engine, (tap) => (script
            ? app._pythonRunTab(script.tab, { tap, answer: true })
            : app._pythonRunCode(args.code, { filename: '<assistant>', tap, answer: true })), {
            timeoutS: args.timeout_s ?? PYTHON_DEFAULT_TIMEOUT_S,
            figures: args.figures,
            signal,
            head: {
                ...(loaded ? { loaded } : {}),
                ...(script ? { script: scriptOut(args.script, script) } : {}),
            },
        });
    }

    // Runs Python through `run(tap)` and answers what it wrote, how it ended,
    // the variables and the figures; stopped past `timeoutS` or when the
    // call is cancelled.
    async function collectRun(engine, run, { timeoutS, figures: figureMode, signal, head = {} }) {
        let out = '';
        let err = '';
        const figures = [];
        let figuresLeft = 0;
        const tap = (chunk) => {
            // A value shown on the way (an expression alone on its line) is
            // part of what the run wrote, as the console shows it.
            if (chunk.stream === 'stdout' || chunk.stream === 'value') out += chunk.text;
            else if (chunk.stream === 'stderr') err += chunk.text;
            else if (chunk.stream === 'figure') {
                if (figureMode === 'none') return;
                if (figures.length < MAX_FIGURES && chunk.png?.length <= MAX_FIGURE_BYTES) {
                    figures.push(chunk.png);
                } else figuresLeft += 1;
            }
            // Keep at most twice the cap while it runs; cut at the end.
            if (out.length > 2 * PYTHON_OUTPUT_CHARS) out = out.slice(0, 2 * PYTHON_OUTPUT_CHARS);
            if (err.length > 2 * PYTHON_OUTPUT_CHARS) err = err.slice(-2 * PYTHON_OUTPUT_CHARS);
        };
        let stoppedBy = null;
        const stop = (why) => {
            if (stoppedBy) return;
            stoppedBy = why;
            engine.stop();
        };
        const timer = setTimeout(() => stop('timeout'), timeoutS * 1000);
        const onAbort = () => stop('client');
        signal?.addEventListener?.('abort', onAbort, { once: true });
        let answer;
        try {
            answer = await run(tap);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', onAbort);
        }
        if (answer?.engineError) {
            const code = answer.engineError.code;
            if (stoppedBy === 'timeout') fail('timeout', `Python was stopped after ${timeoutS} s; its variables are lost.`);
            if (stoppedBy === 'client') fail('cancelled_by_client', 'The call was cancelled; Python was stopped and its variables are lost.');
            if (code === 'PYTHON_NO_WORKERS' || code === 'PYTHON_NOT_IN_BUILD') fail('python_unavailable', 'This build of the app has no Python.');
            if (code === 'PYTHON_STOPPED') fail('python_stopped', 'Python was stopped in the app (the user pressed Stop); its variables are lost.');
            fail('python_failed', `Python could not run: ${answer.engineError.message || code}`);
        }
        const stdout = capText(out, PYTHON_OUTPUT_CHARS);
        const stderr = capText(err, Math.max(2000, PYTHON_OUTPUT_CHARS - stdout.text.length));
        const result = {
            ...head,
            ok: !!answer?.ok,
            stdout: stdout.text,
            stderr: stderr.text,
        };
        if (stdout.cut || stderr.cut) result.output_cut = true;
        if (answer?.ok) result.value = answer.value === null || answer.value === undefined ? null : capText(answer.value, 4000).text;
        else result.error = { type: answer?.error?.type || '', message: capText(answer?.error?.message || '', 8000).text };
        Object.assign(result, pythonVariables(engine));
        result.figures = figures.length;
        if (figuresLeft) result.figures_not_sent = figuresLeft;
        return { result, images: figures.map(png => ({ mimeType: 'image/png', data: base64(png) })) };
    }

    // ─── create_dataset ───────────────────────────────────────────────

    // A dataset made in the app, as the Create data page makes it: a time
    // axis and signals written as formulas of t (seconds since its start),
    // and the energy scenarios. The same path as its Create.
    async function createDataset(args, { signal }) {
        const given = args.axis;
        if (!args.signals?.length && !args.scenarios?.length) fail('invalid_arguments', 'Give "signals", "scenarios" or both.');
        if ((given.step_s === undefined) === (given.rate_hz === undefined)) fail('invalid_arguments', 'The axis takes "step_s" or "rate_hz", one of them.');
        const calendar = given.kind === 'calendar';
        if (given.start_date !== undefined && !calendar) fail('invalid_arguments', '"start_date" is a calendar axis\': other kinds start at "start" seconds.');
        if (given.start !== undefined && calendar) fail('invalid_arguments', 'A calendar axis starts at "start_date" (ISO 8601).');
        let start = given.start;
        if (calendar && given.start_date !== undefined) {
            start = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(given.start_date) ? given.start_date : `${given.start_date}Z`);
            if (!Number.isFinite(start)) fail('invalid_arguments', `start_date: "${given.start_date}" is not a date (ISO 8601, e.g. 2025-01-01T00:00).`);
        }
        const axis = normalizeAxis({
            kind: given.kind, ...(start !== undefined ? { start } : {}), duration: given.duration_s,
            ...(given.step_s !== undefined ? { step: given.step_s } : { rate: given.rate_hz }),
        });
        const blocks = (args.scenarios || []).map(entry => {
            const item = scenarioById(entry.id);
            const params = item.params || [];
            for (const [key, value] of Object.entries(entry.values || {})) {
                const param = params.find(p => p.id === key);
                const describe = () => params.map(p => (p.type === 'choice'
                    ? { id: p.id, choices: p.choices.map(c => c.value), default: p.default }
                    : { id: p.id, min: p.min, max: p.max, ...(p.unit ? { unit: p.unit } : {}), ...(p.rule ? {} : { default: p.default }) }));
                if (!param) fail('invalid_arguments', `The ${entry.id} scenario has no "${key}".`, { params: describe() });
                if (param.type === 'choice' ? !param.choices.some(c => c.value === value) : !(typeof value === 'number' && value >= param.min && value <= param.max)) {
                    fail('invalid_arguments', `${entry.id}.${key}: ${param.type === 'choice' ? `one of ${param.choices.map(c => c.value).join(', ')}` : `a number from ${param.min} to ${param.max}`}.`, { params: describe() });
                }
            }
            return { id: entry.id, values: scenarioValues(item, entry.values || {}), seed: newNoiseSeed() };
        });
        const scenarioNames = blocks.flatMap((block, index) => blockSignals(blocks, index).map(s => s.name));
        // A signal by its formula, or by one of the page's shapes and its
        // controls: the card writes the formula, and the dataset remembers the
        // card, so Edit opens the signal on its controls.
        const cards = [];
        const display = [];
        const shapeNotes = [];
        const signals = (args.signals || []).map(entry => {
            const name = entry.name.trim();
            let formula = entry.formula?.trim();
            if (entry.shape) {
                const shaped = shapeSignal(entry, axis);
                formula = shaped.formula;
                cards.push({ name, card: entry.shape, values: shaped.values });
                shapeNotes.push(...shaped.notes.map(note => `${name}: ${note}`));
            }
            if (entry.stairs) display.push({ name, stairs: true });
            return { name, formula, ...(Number.isInteger(entry.noise_seed) ? { seed: entry.noise_seed } : {}) };
        });
        const names = [...scenarioNames, ...signals.map(s => s.name)];
        for (const entry of signals) {
            const problem = variableNameProblem(entry.name);
            if (problem) fail('invalid_arguments', `"${entry.name}" cannot name a signal: ${problem}.`);
        }
        const twice = names.find((name, index) => names.indexOf(name) !== index);
        if (twice) fail('name_taken', `Two signals would be called "${twice}".`, { names });
        const points = axisLength(axis);
        const limits = generatedLimits(!!app._compactIsActive?.());
        if (datasetValues(points, names.length) > limits.max) {
            fail('too_large', `${points} points × ${names.length} signals is more than the ${limits.max} values a dataset made in the app may hold: a longer step, a shorter duration or fewer signals.`);
        }
        const recipe = {
            family: 'signals', axis,
            ...(cards.length ? { cards } : {}),
            ...(display.length ? { display } : {}),
            ...(blocks.length ? { scenarios: blocks } : {}),
        };
        let fileId;
        try {
            fileId = await app._createSharedDataset({ recipe, signals, ...(args.name ? { name: args.name } : {}) }, { signal });
        } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) fail('cancelled_by_client', 'The call was cancelled; nothing was made.');
            fail('formula_error', `The dataset was not made: ${err?.message || err}`);
        }
        await nextFrame();
        await nextFrame();
        const out = {
            file: fileId,
            name: app.files.get(fileId)?.name,
            points,
            axis: { kind: axis.kind, ...(axis.step ? { step_s: axis.step } : { rate_hz: axis.rate }), duration_s: axis.duration, ...(calendar ? { start_date: new Date(axis.start).toISOString() } : { start: axis.start }) },
            signals: names,
        };
        // Where its signals are drawn, by plot id, and whether that plot is the
        // active one: "active" may be another plot (issue #579).
        const drawnIn = panelIds(app).filter(id => (pm().plots.get(plotKey(app, id))?.traces || []).some(trace => trace.fileId === fileId));
        out.plotted = drawnIn.length;
        out.plotted_in = drawnIn;
        if (drawnIn.length && !drawnIn.includes(activePanelId(app))) {
            out.note_plot = `Its signals are drawn in ${drawnIn.join(', ')}, not in the active plot (${activePanelId(app) || 'none'}): give that id as "plot".`;
        }
        if (cards.length) out.formulas = Object.fromEntries(cards.map(card => [card.name, signals.find(s => s.name === card.name).formula]));
        if (shapeNotes.length) out.notes = shapeNotes;
        if (datasetValues(points, names.length) > limits.warn) out.note = `A large dataset (${datasetValues(points, names.length)} values): the app may be slow.`;
        return { result: out };
    }

    // A value in the unit of `units` that reads best, kept exact: 100000 Hz is
    // 100 kHz, 7200 s is 2 h.
    function inUnit(amount, table, units) {
        let unit = units[0];
        for (const candidate of units) if (Math.abs(amount) >= table[candidate] * (1 - 1e-9)) unit = candidate;
        return { value: Number((amount / table[unit]).toPrecision(12)), unit };
    }

    // What a shape's controls are, as the answer to a wrong value lists them.
    function shapeParams(card, axis) {
        const defaults = completeValues(card, {}, axis);
        return card.params.map(param => {
            if (param.type === 'pair') {
                const pair = defaults[param.id];
                return { id: param.id, kind: 'rhythm: {"frequency_hz": f} or {"period_s": T}', default: pair.mode === 'frequency' ? { frequency_hz: pairHz(pair) } : { period_s: 1 / pairHz(pair) } };
            }
            if (param.type === 'time') return { id: param.id, kind: 'seconds since the start', default: defaults[param.id].value * TIME_UNITS[defaults[param.id].unit] };
            if (param.type === 'choice') return { id: param.id, choices: param.choices.map(choice => choice.value), default: defaults[param.id] };
            return { id: param.id, ...(param.unit ? { unit: param.unit } : {}), min: param.min, max: param.max, default: defaults[param.id] };
        });
    }

    // One of the Create data page's shapes, from the assistant's values: the
    // card's values (a rhythm as a pair in a unit that reads well, a time as
    // an amount), the formula the card writes, and what the page would say
    // about them on this axis.
    function shapeSignal(entry, axis) {
        const card = signalCard(entry.shape);
        if (!card || card.custom) fail('invalid_arguments', `There is no shape "${entry.shape}".`);
        const wrong = (message) => fail('invalid_arguments', `${entry.name}: ${message}`, { shape: card.id, params: shapeParams(card, axis) });
        const values = {};
        for (const [key, given] of Object.entries(entry.values || {})) {
            const param = card.params.find(p => p.id === key);
            if (!param) wrong(`the ${card.id} shape has no "${key}".`);
            if (param.type === 'pair') {
                const hz = typeof given === 'number' ? given
                    : (given && typeof given === 'object' && Object.keys(given).length === 1
                        ? (given.frequency_hz !== undefined ? Number(given.frequency_hz) : (given.period_s !== undefined ? 1 / Number(given.period_s) : NaN))
                        : NaN);
                if (!(Number.isFinite(hz) && hz > 0)) wrong(`${key}: a rhythm, {"frequency_hz": f} or {"period_s": T}, positive.`);
                const units = rhythmFor(axis.kind);
                values[key] = given?.period_s !== undefined
                    ? { mode: 'period', ...inUnit(Number(given.period_s), TIME_UNITS, units.period) }
                    : { mode: 'frequency', ...inUnit(hz, FREQUENCY_UNITS, units.frequency) };
            } else if (param.type === 'time') {
                if (!(typeof given === 'number' && given >= 0)) wrong(`${key}: seconds since the start, zero or more.`);
                values[key] = inUnit(given, TIME_UNITS, DURATION_UNITS_BY_KIND[axis.kind]);
            } else if (param.type === 'choice') {
                if (!param.choices.some(choice => choice.value === given)) wrong(`${key}: one of ${param.choices.map(choice => choice.value).join(', ')}.`);
                values[key] = given;
            } else {
                // As the page's number box: any number, not below zero where the
                // slider starts at zero; a percentage or an angle stays in its range.
                const bounded = param.unit === '%' || param.unit === '°';
                if (typeof given !== 'number' || !Number.isFinite(given)
                    || (param.min >= 0 && given < 0) || (bounded && (given < param.min || given > param.max))) {
                    wrong(`${key}: a number${bounded ? ` from ${param.min} to ${param.max}` : (param.min >= 0 ? ', zero or more' : '')}.`);
                }
                values[key] = given;
            }
        }
        const complete = completeValues(card, values, axis);
        const formula = signalFormula(card.id, complete, axis);
        const hz = value => `${Number(value.toPrecision(4))} Hz`;
        const notes = signalNotices(card.id, complete, axis).map(notice => {
            if (notice.key === 'createDataPwmFewSamples') return `only ${Number(notice.samples.toPrecision(3))} samples per switching period: the duty cycle moves in steps of ${Number(notice.resolution.toPrecision(3))} % and the pulses look uneven; sample at ${hz(notice.suggestHz)} or more.`;
            if (notice.key === 'createDataPwmModulationFast') return `the modulation (${hz(notice.modulation)}) is not well below the switching frequency (${hz(notice.carrier)}): keep it at least ten times lower.`;
            if (notice.key === 'createDataPwmClipped') return 'the mean duty cycle ± the deviation goes past 0–100 %: the duty cycle is clipped there (overmodulation).';
            return notice.key;
        });
        for (const frequency of aliasedFrequencies(card.id, complete, axis)) notes.push(`${hz(frequency)} is above half the sampling frequency: it will alias.`);
        return { formula, values: complete, notes };
    }

    // ─── The map of a gridded file (NetCDF, GRIB) ─────────────────────

    const griddedState = () => app._griddedState?.() || { views: new Map(), visibleFileId: null };

    function mapFileOf(ref) {
        const state = griddedState();
        if (ref === undefined) {
            if (state.visibleFileId) return state.visibleFileId;
            const gridded = [...pm().files.keys()].filter(id => app.files?.get(id)?.gridded && state.views.has(id));
            if (gridded.length === 1) return gridded[0];
            if (!gridded.length) fail('not_available', 'No open file is a gridded dataset (NetCDF, GRIB): there is no map.');
            fail('file_required', `Several gridded files are open: give "file" (${gridded.join(', ')}).`);
        }
        const fileId = resolveFile(ref);
        if (!app.files?.get(fileId)?.gridded || !state.views.has(fileId)) {
            fail('not_available', `File ${fileId} is not a gridded dataset (NetCDF, GRIB): it has no map.`);
        }
        return fileId;
    }

    /**
     * A command that puts something on a plot, run where the user sees it. The
     * map on screen covers the plots of its tab, and a signal added to one of
     * them was answered as done with nothing to see (its own plot is empty,
     * under the map). So the app goes to the tab of plots first, as it does
     * when the user picks another file (_griddedLeaveMap), and the plot the
     * call named, which stayed under the map, becomes one there: an empty one,
     * else the active one. A map over a tab's own plots comes down instead,
     * and the plot is the one named. The answer says so either way.
     */
    const onVisiblePlots = (run) => async (args, context) => {
        if (!griddedState().visibleFileId) return run(args, context);
        // What is wrong with the call is said before anything moves.
        if (args.plot !== undefined && args.plot !== 'new') resolvePlot(args.plot);
        args.signals?.forEach(resolveSignal);
        args.pairs?.forEach(pair => Object.values(pair).forEach(resolveSignal));
        const ownTab = app._griddedMapHoldsTab();
        await app._griddedLeaveMap();
        await nextFrame();
        let onPlot = args;
        let note = 'The map covered the plots: it was closed to show them.';
        if (ownTab) {
            app._aiState.lastPanelId = null;
            if (args.plot !== undefined && args.plot !== 'new') {
                const empty = panelIds(app).find(id => !pm()._hasContent(resolvePlot(id).plot));
                onPlot = { ...args, plot: empty || 'active' };
            }
            const tab = tabsSummary(app).find(item => item.current);
            note = `The map covers its own tab, so this went to the tab of plots, now on screen: tab ${tab.tab}${tab.name ? ` ("${tab.name}")` : ''}. `
                + 'Its plots are not the ones listed before: call get_state. The map is still open on its tab.';
        }
        try {
            const answer = await run(onPlot, context);
            answer.result.note = [note, answer.result.note].filter(Boolean).join(' ');
            return answer;
        } catch (error) {
            if (error instanceof CommandError) error.message += ` ${note}`;
            throw error;
        }
    };

    const mapEl = (selector) => document.querySelector(`#gridded-view ${selector}`);
    const mapStatus = () => {
        const element = mapEl('[data-role="status"]');
        const textContent = element?.textContent?.trim() || '';
        return textContent ? { text: cut(textContent, 400), error: element.classList.contains('error') } : null;
    };
    const coordinate = (value) => round(value, 7);
    const cut = (value, limit) => capText(value, limit).text;

    // The map read and drawn, its colour scale fitted, no extraction running.
    async function mapSettled(view, signal, timeoutMs = 60000) {
        await nextFrame();
        await waitFor(() => !view.mapInFlight && !view.job && !!view.map
            && (view.scale.follow || !!view.scale.range || !!mapStatus()?.error), { timeoutMs, signal });
        if (view.mapInFlight) await view.mapInFlight;
        await nextFrame();
    }

    function axisOf(view, name) {
        return view.model.axes[name] || null;
    }

    // A level (or any other dimension's position) named by its label: "850",
    // "850 hPa", or the label's number.
    function labelIndex(axis, wanted, what) {
        const asked = String(wanted).trim();
        const bare = asked.replace(new RegExp(`\\s*${(axis.units || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '').trim();
        let index = axis.labels.findIndex(label => String(label) === asked || String(label) === bare);
        if (index < 0 && Number.isFinite(Number(bare)) && bare !== '') index = axis.labels.findIndex(label => Number(label) === Number(bare));
        if (index < 0) {
            fail('invalid_arguments', `No ${what} "${asked}".`, {
                [what === 'level' ? 'levels' : 'values']: axis.labels.slice(0, 60).map(String),
            });
        }
        return index;
    }

    // The step whose time is nearest to the one asked (an ISO date), or the
    // step with that label.
    function timeIndex(axis, wanted) {
        const exact = axis.labels.findIndex(label => String(label) === wanted);
        if (exact >= 0) return exact;
        if (axis.kind === 'datetime' && axis.values?.length) {
            // A date without a zone is UTC, as the map's labels are.
            const stamp = String(wanted).trim().replace(' ', 'T');
            const zoned = /([zZ]|[+-]\d\d:?\d\d)$/.test(stamp);
            const ms = Date.parse(stamp.includes('T') ? (zoned ? stamp : `${stamp}Z`) : `${stamp}T00:00:00Z`);
            if (Number.isFinite(ms)) {
                let best = 0;
                for (let i = 1; i < axis.values.length; i++) if (Math.abs(axis.values[i] - ms) < Math.abs(axis.values[best] - ms)) best = i;
                return best;
            }
        }
        fail('invalid_arguments', `No time step "${wanted}" on the map: give a date (ISO) or "step".`, {
            first: String(axis.labels[0]), last: String(axis.labels[axis.labels.length - 1]),
        });
        return 0;
    }

    function variableOf(view, wanted) {
        const mapable = view.model.variables.filter(variable => variable.mapable);
        const found = mapable.find(variable => variable.key === wanted)
            || mapable.find(variable => variable.name === wanted)
            || mapable.find(variable => variable.key === `/${wanted}`)
            || mapable.find(variable => (variable.longName || '').toLowerCase() === String(wanted).toLowerCase());
        if (!found) fail('invalid_arguments', `The map has no variable "${wanted}".`, { variables: mapable.map(variable => variable.name) });
        return found;
    }

    function placeOf(view, tag) {
        const group = (view.groups || []).find(item => item.tag.toLowerCase() === String(tag).trim().toLowerCase());
        if (!group) fail('place_not_found', `The map has no place "${tag}".`, { places: (view.groups || []).map(item => item.tag) });
        return group;
    }

    // A series of a place, named by its label ("t · 850 hPa"), its short
    // name, or a name of its signals.
    function setOf(group, wanted) {
        const lower = String(wanted).trim().toLowerCase();
        const set = group.sets.find(item => item.label.toLowerCase() === lower || item.short.toLowerCase() === lower
            || item.names.some(name => name.toLowerCase() === lower));
        if (!set) fail('series_not_found', `${group.tag} has no series "${wanted}".`, { series: group.sets.map(item => item.short) });
        return set;
    }

    function mapOut(fileId, extra = {}) {
        const state = griddedState();
        const view = state.views.get(fileId);
        const variable = view ? app._griddedVariable(view) : null;
        const out = { file: fileId, name: app.files.get(fileId)?.name, open: state.visibleFileId === fileId };
        if (!view) return { ...out, ...extra };
        out.variables = view.model.variables.filter(item => item.mapable).map(item => ({
            name: item.name,
            ...(item.longName && item.longName !== item.name ? { long_name: cut(item.longName, 80) } : {}),
            ...(item.units ? { units: item.units } : {}),
            ...(item.timeDim && item.timeDim === view.model.primaryTimeDim ? {} : { no_series: true }),
        }));
        if (variable) {
            out.variable = variable.name;
            const dims = {};
            variable.dimNames.forEach((name, index) => {
                const role = variable.roles[index];
                if (role === 'y' || role === 'x' || role === 't') return;
                const axis = axisOf(view, name);
                if (!axis || axis.size < 2) return;
                const position = Number(view.selection[name]) || 0;
                if (role === 'z') {
                    out.level = { value: String(axis.labels[position]), ...(axis.units ? { units: axis.units } : {}), of: axis.labels.slice(0, 60).map(String) };
                } else {
                    dims[name] = { value: String(axis.labels[position]), of: axis.labels.slice(0, 60).map(String) };
                }
            });
            if (Object.keys(dims).length) out.dims = dims;
            const timeDim = variable.timeDim;
            if (timeDim) {
                const axis = axisOf(view, timeDim);
                const index = Number(view.selection[timeDim]) || 0;
                out.time = {
                    step: index + 1, steps: axis.size, label: String(axis.labels[index] ?? index),
                    first: String(axis.labels[0]), last: String(axis.labels[axis.size - 1]),
                };
            }
            const level = app._griddedLevelAxis(view, variable);
            if (level) {
                out.extract_levels = (view.extractLevels || []).length
                    ? app._griddedExtractionLevels(view, variable).map(index => String(level.axis.labels[index]))
                    : 'map';
            }
        }
        out.playing = !!view.playing;
        out.speed = view.speed;
        out.stride = view.stride;
        out.palette = view.palette;
        const range = view.map || view.scale.range ? app._griddedCurrentRange(view) : null;
        out.scale = {
            ...(range ? { min: round(range[0], 6), max: round(range[1], 6) } : {}),
            source: view.scale.follow ? 'follow' : view.scale.source,
            robust: !!view.scale.robust, symmetric: !!view.scale.symmetric,
        };
        if (view.map) {
            const lat = Array.from(view.map.lat);
            const lon = Array.from(view.map.lon);
            out.grid = {
                lat: [coordinate(Math.min(...lat)), coordinate(Math.max(...lat))], lon: [coordinate(Math.min(...lon)), coordinate(Math.max(...lon))],
                rows: view.map.ny, columns: view.map.nx,
            };
        }
        out.zoom = view.zoom
            ? { west: coordinate(view.zoom.x[0]), east: coordinate(view.zoom.x[1]), south: coordinate(view.zoom.y[0]), north: coordinate(view.zoom.y[1]) }
            : 'whole';
        out.point_method = view.pointMethod;
        const root = document.getElementById('gridded-view');
        if (root && out.open) {
            out.panel = !root.classList.contains('is-panel-hidden');
            out.results_list = view.resultsHidden ? 'hidden' : 'shown';
        }
        if (view.inspect) {
            const reading = app._griddedInspectorText(view);
            out.inspect = { at: reading.at, cell: reading.cell, value: reading.value, when: reading.when, pinned: !!view.pinned };
        }
        out.places = (view.groups || []).map(group => ({
            tag: group.tag,
            kind: group.kind,
            where: group.where,
            ...(group.kind === 'point' ? { method: group.method || 'nearest' } : {}),
            ...(group.note ? { note: cut(group.note, 160) } : {}),
            series: group.sets.map(set => ({ label: set.short, checked: !!set.checked, signals: set.names })),
        }));
        if (view.job) out.busy = true;
        const status = out.open ? mapStatus() : null;
        if (status) out.status = status;
        return { ...out, ...extra };
    }

    async function setMap(args, { signal }) {
        const fileId = mapFileOf(args.file);
        const state = griddedState();
        const view = state.views.get(fileId);
        const keys = Object.keys(args).filter(key => key !== 'file');
        if (args.open === false) {
            if (keys.length > 1) fail('invalid_arguments', '"open": false closes the map; give nothing else with it.');
            if (state.visibleFileId === fileId) {
                await app._griddedCloseMap({ pointAtButton: false });
                await nextFrame();
            }
            return { result: mapOut(fileId) };
        }
        if (!keys.length) return { result: mapOut(fileId) };
        if (args.step !== undefined && (args.time !== undefined || args.go !== undefined)
            || args.time !== undefined && args.go !== undefined) {
            fail('invalid_arguments', 'Give one of "step", "time" and "go".');
        }
        if (args.scale?.fit !== undefined && (args.scale.min !== undefined || args.scale.max !== undefined)) {
            fail('invalid_arguments', '"fit" fits the scale; "min" and "max" set it by hand: give one or the other.');
        }
        if ((args.scale?.min === undefined) !== (args.scale?.max === undefined)) fail('invalid_arguments', 'Give both "min" and "max".');
        if (args.scale?.min !== undefined && !(args.scale.max > args.scale.min)) fail('invalid_arguments', '"max" must be above "min".');
        if (args.extract && !!args.extract.point === !!args.extract.region) fail('invalid_arguments', '"extract" takes "point" or "region".');
        if (args.extract && args.add_to !== undefined) fail('invalid_arguments', 'Give "extract" (a new place) or "add_to" (a place that is there), not both.');
        if (args.inspect && args.unpin) fail('invalid_arguments', 'Give "inspect" or "unpin", not both.');
        const box = args.extract?.region;
        if (box && !(box.north > box.south)) fail('invalid_arguments', '"north" must be above "south".');
        if (box && box.west === box.east) fail('invalid_arguments', '"west" and "east" must differ (west above east crosses the antimeridian).');
        if (args.zoom) {
            const zoom = args.zoom;
            const sides = ['north', 'south', 'west', 'east'].filter(side => zoom[side] !== undefined);
            if (zoom.whole && sides.length) fail('invalid_arguments', '"whole" frames the whole map; give it alone.');
            if (!zoom.whole && sides.length !== 4) fail('invalid_arguments', 'A zoom takes "north", "south", "west" and "east" (or "whole": true).');
            if (!zoom.whole && !(zoom.north > zoom.south && zoom.east > zoom.west)) fail('invalid_arguments', '"north" above "south", "east" beyond "west".');
        }

        // Anything asked of the map opens it, as its globe button does.
        if (state.visibleFileId !== fileId) {
            await app._openGriddedMap(fileId);
            await waitFor(() => state.visibleFileId === fileId, { timeoutMs: 10000, signal });
            if (state.visibleFileId !== fileId) fail('not_available', 'The map did not open.');
        }
        await mapSettled(view, signal);
        const change = async (element, value, type = 'change') => {
            element.value = String(value);
            element.dispatchEvent(new Event(type, { bubbles: true }));
            await nextFrame();
        };
        const select = role => mapEl(`[data-role="${role}"]`);

        if (args.variable !== undefined) {
            const variable = variableOf(view, args.variable);
            if (variable.key !== view.variableKey) await change(select('variable'), variable.key);
        }
        const variable = app._griddedVariable(view);
        if (!variable) fail('not_available', 'The map shows no variable.');
        if (args.level !== undefined) {
            const level = app._griddedLevelAxis(view, variable);
            if (!level) fail('not_available', `${variable.name} has one level, or none.`);
            const index = labelIndex(level.axis, args.level, 'level');
            const element = mapEl(`select[data-dim="${CSS.escape(level.name)}"]`);
            if (element && index !== (Number(view.selection[level.name]) || 0)) await change(element, index);
        }
        for (const [name, wanted] of Object.entries(args.dims || {})) {
            const at = variable.dimNames.indexOf(name);
            const role = at >= 0 ? variable.roles[at] : null;
            const element = mapEl(`select[data-dim="${CSS.escape(name)}"]`);
            if (!element || role === 'z' || role === 't') {
                fail('invalid_arguments', `"${name}" is not a dimension to choose for ${variable.name}${role === 'z' ? ' (its level: "level")' : role === 't' ? ' (its time: "step", "time" or "go")' : ''}.`, {
                    dims: [...document.querySelectorAll('#gridded-view select[data-dim]')].map(el => el.dataset.dim),
                });
            }
            const index = labelIndex(axisOf(view, name), wanted, name);
            if (index !== (Number(view.selection[name]) || 0)) await change(element, index);
        }
        if (args.extract_levels !== undefined) {
            const level = app._griddedLevelAxis(view, variable);
            if (!level) fail('not_available', `${variable.name} has one level, or none: there are no levels to choose.`);
            const all = args.extract_levels.length === 1 && String(args.extract_levels[0]).toLowerCase() === 'all';
            const indices = all ? Array.from({ length: level.axis.size }, (_, index) => index)
                : args.extract_levels.map(wanted => labelIndex(level.axis, wanted, 'level'));
            // As the levels menu sets them (its "map level only" when none).
            view.extractLevels = indices.length ? [...new Set(indices)].sort((a, b) => a - b) : null;
            app._griddedSyncScope(view);
            app._griddedRenderResults(view);
        }
        if (args.point_method !== undefined) await change(select('point-method'), args.point_method);

        const timeDim = app._griddedTimeDim(view);
        const timeAsked = args.step !== undefined || args.time !== undefined || args.go !== undefined || args.play !== undefined
            || args.stride !== undefined || args.speed !== undefined;
        if (timeAsked && !timeDim) fail('not_available', `${variable.name} has no time axis on the map.`);
        if (args.stride !== undefined) {
            const options = [...(select('stride')?.options || [])].map(option => option.value);
            if (!options.includes(args.stride)) fail('invalid_arguments', `This time axis has no stride "${args.stride}".`, { strides: options });
            await change(select('stride'), args.stride);
        }
        if (args.speed !== undefined) await change(select('speed'), args.speed);
        if (args.step !== undefined || args.time !== undefined) {
            const axis = axisOf(view, timeDim);
            const index = args.step !== undefined ? args.step - 1 : timeIndex(axis, args.time);
            if (index < 0 || index >= axis.size) fail('invalid_arguments', `"step" is from 1 to ${axis.size}.`);
            if (view.playing) app._griddedStep('play');
            if (index !== (Number(view.selection[timeDim]) || 0)) await change(select('time'), index, 'input');
        } else if (args.go !== undefined) {
            if (view.playing) app._griddedStep('play');
            app._griddedStep(args.go);
        }
        if (args.palette !== undefined) await change(select('palette'), args.palette);

        await mapSettled(view, signal);
        const scale = args.scale || {};
        for (const option of ['robust', 'symmetric']) {
            if (scale[option] === undefined || !!view.scale[option] === scale[option]) continue;
            const input = mapEl(`[data-scale-option="${option}"]`);
            input.checked = scale[option];
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await nextFrame();
        }
        if (scale.fit === 'follow') {
            if (!view.scale.follow) {
                const input = mapEl('[data-scale-option="follow"]');
                input.checked = true;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
        } else if (scale.fit !== undefined) {
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
            const abort = () => mapEl('[data-action="cancel"]')?.click();
            signal?.addEventListener('abort', abort, { once: true });
            try {
                await app._griddedAutofit(view, scale.fit);
            } finally {
                signal?.removeEventListener('abort', abort);
            }
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled: the colour scale is as it was.');
        } else if (scale.min !== undefined) {
            mapEl('[data-role="range-min"]').value = String(scale.min);
            await change(mapEl('[data-role="range-max"]'), scale.max);
        }
        if (args.zoom) {
            await app._griddedZoomTo(view, args.zoom.whole ? null : args.zoom);
        }
        if (args.panel !== undefined) {
            const shown = !document.getElementById('gridded-view')?.classList.contains('is-panel-hidden');
            if (shown !== args.panel) mapEl('[data-action="toggle-panel"]')?.click();
        }
        if (args.results_list !== undefined && (args.results_list === 'hide') !== !!view.resultsHidden) {
            app._griddedToggleResults(view);
        }

        await mapSettled(view, signal);
        if (args.unpin) app._griddedUnpin(view);
        let inspected;
        if (args.inspect) {
            const at = args.inspect;
            const cell = app._griddedPinAt(view, { lat: at.lat, lon: at.lon }, { toggle: false });
            inspected = !!cell;
        }
        for (const entry of args.series || []) {
            const group = placeOf(view, entry.place);
            const sets = entry.series === undefined ? group.sets : [setOf(group, entry.series)];
            for (const set of sets) set.checked = entry.checked;
        }
        if ((args.series || []).length) {
            app._griddedRenderResults(view);
            app._griddedDrawPreview(view);
        }

        // A new place, or another variable at one that is there: read from
        // the file, the place's series answered.
        let extracted = null;
        const extractWith = async (run) => {
            const before = new Map((view.groups || []).map(group => [group.id, group.sets.length]));
            const abort = () => mapEl('[data-action="cancel"]')?.click();
            signal?.addEventListener('abort', abort, { once: true });
            try {
                await run();
            } finally {
                signal?.removeEventListener('abort', abort);
            }
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled: nothing was extracted.');
            const group = (view.groups || []).find(item => !before.has(item.id) || before.get(item.id) !== item.sets.length);
            const status = mapStatus();
            if (!group) {
                const there = /already/i.test(status?.text || '') || (status && !status.error);
                if (status?.error || !there) fail('not_extracted', status?.text || 'Nothing was extracted.');
                return { added: false, note: status.text };
            }
            const newSets = group.sets.slice(before.get(group.id) || 0);
            return {
                added: true, place: group.tag, kind: group.kind, where: group.where,
                series: newSets.map(set => ({ label: set.short, signals: set.names })),
                ...(status ? { note: status.text } : {}),
            };
        };
        if (args.extract || args.add_to !== undefined) {
            if (view.job) fail('busy', 'The map is reading the file for another extraction: wait, or cancel_analysis is not it — ask again in a moment.');
            if (!variable.timeDim || variable.timeDim !== view.model.primaryTimeDim) {
                fail('not_available', `${variable.name} has no series over the file's time: it cannot be extracted.`);
            }
        }
        if (args.add_to !== undefined) {
            const group = placeOf(view, args.add_to);
            if (app._griddedGroupHasVariable(view, group, variable)) {
                extracted = { added: false, place: group.tag, note: `${group.tag} already has ${variable.name} at these levels.` };
            } else {
                extracted = await extractWith(async () => {
                    if (group.kind === 'point') {
                        view.pointMethod = group.method === 'bilinear' ? 'bilinear' : 'nearest';
                        await app._griddedExtractPoint(view, { ...group.geometry });
                    } else {
                        await app._griddedExtractRegion(view, { ...group.geometry });
                    }
                });
            }
        } else if (args.extract?.point) {
            const { lat, lon } = args.extract.point;
            extracted = await extractWith(() => app._griddedExtractPoint(view, { lat, lon }));
        } else if (box) {
            extracted = await extractWith(() => app._griddedExtractRegion(view, {
                latMax: box.north, latMin: box.south, lonMin: box.west, lonMax: box.east,
            }));
        }

        if (args.play !== undefined && args.play !== !!view.playing) app._griddedStep('play');
        let plotted = null;
        if (args.plot) {
            const names = app._griddedCheckedSeries(view).map(item => item.variable.name);
            if (!names.length) fail('nothing_checked', 'No series of the map is checked: check some with "series", or extract one.');
            const before = pm().plots ? new Set(pm().plots.keys()) : new Set();
            await app._griddedPlotChecked(view);
            await nextFrame();
            await waitFor(() => names.every(name => [...pm().plots.values()].some(plot => (plot.traces || []).some(trace => trace.fileId === fileId && trace.varName === name))), { timeoutMs: 15000, signal });
            const panels = [...pm().plots.entries()].filter(([, plot]) => (plot.traces || []).some(trace => trace.fileId === fileId && names.includes(trace.varName)));
            const ids = panelIds(app);
            plotted = {
                signals: names,
                plots: panels.map(([key]) => ids.find(id => String(plotKey(app, id)) === String(key))).filter(Boolean),
                new_plots: panels.filter(([key]) => !before.has(key)).length,
                ...(app.tabs?.items?.length ? { tab: app.tabs.activeIndex + 1 } : {}),
                note: 'The series are plotted; the map stays on its own tab (set_map opens it again).',
            };
        }
        let copied;
        if (args.copy_inspector) {
            if (!view.inspect) fail('not_available', 'The inspector reads no cell: "inspect" one first.');
            await app._griddedCopyInspector(view);
            copied = !mapStatus()?.error;
        }
        if (!args.plot) await mapSettled(view, signal);
        return {
            result: mapOut(fileId, {
                ...(inspected === false ? { inspect_note: 'That point is outside the grid: there is no cell to read.' } : {}),
                ...(extracted ? { extracted } : {}),
                ...(plotted ? { plotted } : {}),
                ...(copied !== undefined ? { copied_to_clipboard: copied } : {}),
            }),
        };
    }

    async function removeMapPlaces(args, { signal, client }) {
        const fileId = mapFileOf(args.file);
        const view = griddedState().views.get(fileId);
        const given = ['places', 'series', 'all'].filter(key => args[key] !== undefined && args[key] !== false);
        if (given.length !== 1) fail('invalid_arguments', 'Give one of "places", "series" and "all": true.');
        if (!(view.groups || []).length) fail('not_available', 'The map has no places: nothing to remove.');
        const groups = args.all ? [...view.groups] : (args.places || []).map(tag => placeOf(view, tag));
        const sets = (args.series || []).map(entry => {
            const group = placeOf(view, entry.place);
            return { group, set: setOf(group, entry.series) };
        });
        const names = [...groups.flatMap(group => group.sets.flatMap(set => set.names)), ...sets.flatMap(item => item.set.names)];
        const what = args.all ? view.groups.map(group => group.tag).join(', ')
            : [...groups.map(group => group.tag), ...sets.map(item => `${item.group.tag} · ${item.set.short}`)].join(', ');
        const yes = await hooks.confirm({
            command: 'remove_map_places', client, signal,
            title: text('aiConfirmMapRemoveTitle'),
            message: text('aiConfirmMapRemoveBody', { client, what, file: app.files.get(fileId)?.name || fileId }),
            confirmText: text('aiConfirmMapRemoveAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', 'The user kept them.');
        // As each ✕ of the list removes its place or its series.
        for (const group of groups) app._griddedRemoveGroup(view, group.id);
        for (const { group, set } of sets) app._griddedRemoveSet(view, group.id, set.id);
        await nextFrame();
        return { result: mapOut(fileId, { removed: names }) };
    }

    async function exportMap(args, { signal, client }) {
        const fileId = mapFileOf(args.file);
        const state = griddedState();
        const view = state.views.get(fileId);
        const what = args.what || 'map';
        if (what === 'series' && !(view.groups || []).length) fail('not_available', 'The map has no places: there are no series to save.');
        if (state.visibleFileId !== fileId) {
            await app._openGriddedMap(fileId);
            await waitFor(() => state.visibleFileId === fileId, { timeoutMs: 10000, signal });
        }
        await mapSettled(view, signal);
        if (what === 'map' && !view.map) fail('not_available', 'The map is not drawn yet.');
        if (what === 'series' && args.format !== 'csv' && !app._griddedSeriesChartDrawn()) {
            fail('not_available', 'The series\' preview is not drawn (check a series, and show the results list), so there is no picture to save; "csv" saves the numbers.');
        }
        const base = args.file_name ? args.file_name.replace(new RegExp(`\\.${args.format}$`, 'i'), '') : app._griddedExportBaseName(view, what);
        const fileName = withExtension(base, args.format);
        const yes = await hooks.confirm({
            command: 'export_map', client, signal,
            title: text('aiConfirmExportTitle'),
            message: text('aiConfirmExportMapBody', {
                client, name: fileName, format: args.format.toUpperCase(), file: app.files.get(fileId)?.name || fileId,
                what: text(what === 'map' ? 'aiMapWhatMap' : 'aiMapWhatSeries'),
            }),
            confirmText: text('aiConfirmExportAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not save ${fileName}.`);
        const choice = {
            format: args.format, fileName, scale: args.scale ?? 2,
            theme: !args.theme || args.theme === 'current' ? 'current' : args.theme,
        };
        const saved = what === 'map' ? await app._griddedExportMap(view, choice) : await app._griddedExportSeries(view, choice);
        if (!saved) fail('export_failed', 'The app could not save it (it said why).');
        return {
            result: {
                file: fileId, what, format: args.format, file_name: fileName,
                ...(what === 'series' && args.format === 'csv' ? { columns: app._griddedCheckedSeries(view).length ? 'checked series' : 'every series' } : {}),
                note: 'Handed to the app\'s download: where it lands is the user\'s choice (the desktop may ask them).',
            },
        };
    }

    // ─── python_panel ─────────────────────────────────────────────────

    function pythonPanelOut(extra = {}) {
        const engine = app._python || null;
        const out = {
            open: !!app._pythonPanel?.open,
            state: engine?.state || 'off',
            ...(Number.isFinite(app._pythonPanel?.textSize) ? { text_size_px: app._pythonPanel.textSize } : {}),
            tabs: app._pythonTabs().map(tab => ({
                name: tab.name,
                ...(tab.active ? { active: true } : {}),
                ...(tab.dirty ? { unsaved: true } : {}),
                characters: tab.length,
            })),
        };
        const stale = app._pythonPanel?.staleNotice;
        if (stale && !stale.hidden) out.stale = stale.textContent.trim() || true;
        return { ...out, ...extra };
    }

    async function pythonPanel(args, { signal, client, connection }) {
        if (!app._pythonIsOffered?.()) fail('python_unavailable', 'Python is not offered in this window of the app.');
        const action = args.action || 'list';
        if (args.code !== undefined && action !== 'write') fail('invalid_arguments', '"code" is for "write".');
        if (action === 'write' && args.code === undefined) fail('invalid_arguments', '"write" needs "code".');
        if (args.tab !== undefined && ['list', 'stop', 'restart', 'clear_console', 'clear_variables', 'refresh_plots', 'reload_and_run'].includes(action)) {
            fail('invalid_arguments', `"${action}" is the panel's, not a tab's: leave "tab" out.`);
        }
        if (action === 'list' && args.text_size === undefined) return { result: pythonPanelOut() };
        // What reads or runs the user's code needs Python allowed, as run_python does.
        if (['read', 'write', 'run'].includes(action)) await allowPython('python_panel', { client, connection, signal });
        app.openPythonPanel?.();
        await nextFrame();
        const findTab = () => {
            if (args.tab === undefined) return app._pythonTabs().find(tab => tab.active) || null;
            const tab = app._pythonTabs().find(entry => entry.name === args.tab);
            if (!tab) fail('tab_not_found', `The Python editor has no tab "${args.tab}".`, { tabs: app._pythonTabs().map(entry => entry.name) });
            return tab;
        };
        const extra = {};
        if (args.text_size !== undefined) {
            app._pythonStepTextSize(args.text_size === 'larger' ? 1 : args.text_size === 'smaller' ? -1 : 0);
        }
        const ask = async (key, allowKey, name = '') => {
            const yes = await hooks.confirm({
                command: 'python_panel', client, signal,
                title: text(`${key}Title`, { name }),
                message: text(`${key}Body`, { client, name }),
                confirmText: text(allowKey),
            });
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
            if (!yes) fail('denied_by_user', 'The user said no: nothing was changed.');
        };
        switch (action) {
            case 'list': break;
            case 'show': app._pythonActivateTab(findTab().id, { focus: false }); break;
            case 'new_tab': {
                if (args.tab !== undefined && !/^[^/\\:]+\.py$/.test(args.tab)) fail('invalid_arguments', 'A tab\'s name ends in ".py" and has no "/", "\\" or ":".');
                const id = app._pythonOpenTab({ ...(args.tab ? { name: args.tab } : {}), activate: true, focus: false });
                extra.tab = app._pythonTabs().find(tab => tab.id === id)?.name;
                break;
            }
            case 'close_tab': {
                // A tab with unsaved changes: the app asks the user, as its × does.
                const tab = findTab();
                if (!tab) fail('tab_not_found', 'No tab is open.');
                if (!await app._pythonCloseTab(tab.id)) fail('denied_by_user', `The user kept ${tab.name}: it has changes that are not saved.`);
                break;
            }
            case 'read': {
                const tab = findTab();
                const code = app._pythonTabText(tab.id) || '';
                const capped = capText(code, PYTHON_OUTPUT_CHARS);
                extra.read = { tab: tab.name, code: capped.text, ...(capped.cut ? { cut: true } : {}) };
                break;
            }
            case 'write': {
                // The user's text replaced: they say yes, every time; Ctrl+Z
                // in the editor undoes it.
                const tab = findTab();
                if (app._pythonTabText(tab.id) !== args.code) {
                    await ask('aiConfirmPyWrite', 'aiConfirmScriptReplace', tab.name);
                    app._pythonReplaceTabText(tab.id, args.code);
                }
                extra.tab = tab.name;
                break;
            }
            case 'run': {
                const tab = findTab();
                if (!(app._pythonTabText(tab.id) || '').trim()) fail('invalid_arguments', `${tab.name} is empty: nothing to run.`);
                const ran = await collectRun(app._pythonEngine(), (tap) => app._pythonRunTab(tab.id, { tap, answer: true }), {
                    timeoutS: args.timeout_s ?? PYTHON_DEFAULT_TIMEOUT_S, figures: args.figures, signal, head: { ran: tab.name },
                });
                return { result: { ...ran.result, panel: pythonPanelOut() }, images: ran.images };
            }
            case 'stop': app._pythonStop(); break;
            case 'restart':
                await ask('aiConfirmPyRestart', 'aiConfirmPyRestartAllow');
                app._pythonRestart();
                break;
            case 'clear_console': app._pythonClearConsole({ focus: false }); break;
            case 'clear_variables':
                if ((app._python?.state || 'off') !== 'ready') fail('not_available', 'Python is not running, or it is busy: there are no variables to clear now.');
                await ask('aiConfirmPyClear', 'aiConfirmPyClearAllow');
                await app._pythonClearVariables();
                break;
            case 'refresh_plots': {
                const outcome = await app._pythonRefreshPlots();
                extra.refreshed = outcome?.refreshed ?? 0;
                break;
            }
            case 'reload_and_run': await app._pythonReloadAndRun(); break;
            case 'save': {
                // As its Save button: the script is downloaded under its name.
                const tab = findTab();
                if (!tab.active) app._pythonActivateTab(tab.id, { focus: false });
                app._pythonSaveScript();
                extra.saved = tab.name;
                break;
            }
            default: fail('invalid_arguments', `Unknown action "${action}".`);
        }
        await nextFrame();
        if (app._python) Object.assign(extra, pythonVariables(app._python));
        return { result: pythonPanelOut(extra) };
    }

    // ─── plot_python_variable ─────────────────────────────────────────

    const NOT_A_SIGNAL = {
        missing: 'there is no such variable',
        complex: 'its values are complex numbers',
        dates: 'its values are dates: draw them as the X axis of another variable',
        shape: 'it is not one-dimensional',
        text: 'its values are not numbers',
        'not-a-signal': 'it is not an array, a Series or a column',
    };

    // A panel below the active one, as the panel's ▼ button splits it.
    function openNewPlot() {
        const layout = app.layoutManager;
        if (!layout?.splitPanel || !layout._collectPanelIds) {
            fail('not_available_in_mode', 'A new plot cannot be opened in this layout: give an existing plot.');
        }
        const before = layout._collectPanelIds(layout.root);
        const anchor = activePanelId(app) || before[before.length - 1];
        layout.splitPanel(anchor, 'h');
        const id = layout._collectPanelIds(layout.root).find(panelId => !before.includes(panelId));
        if (!id) fail('internal_error', 'The new plot could not be opened.');
        return id;
    }

    // What an option of the X axes is called for the model.
    function xChoice(option) {
        if (option.loadedTime) return 'loaded-time';
        if (option.id === 'index' || option.id === 'rows') return option.id;
        if (option.fileId) return option.fileId;
        return option.recipe?.name || option.id;
    }

    function resolvePythonX(item, source, args) {
        const expression = source.column != null ? `${source.name}[${JSON.stringify(source.column)}]` : source.name;
        const choice = app._pythonAxisOptions(item, source);
        if (choice.error === 'index-text') {
            fail('invalid_x', `The index of ${expression} is text, so it cannot be an X axis: give it a numeric or date index in Python.`);
        }
        if (choice.fixed) {
            const note = args.x !== undefined && !['loaded-time', 'index'].includes(args.x)
                ? `${expression} is drawn over its own index (or the loaded time); "x" was not used.` : '';
            return { spec: choice.fixed, note };
        }
        const options = choice.options;
        const byX = (x) => {
            if (x === 'loaded-time') return options.find(option => option.loadedTime);
            if (x === 'index' || x === 'rows') return options.find(option => option.id === x);
            return options.find(option => option.id === `variable:${x}`) || options.find(option => option.fileId === x);
        };
        const option = args.x === undefined ? options.find(option => option.id === choice.preselected) : byX(args.x);
        if (!option) {
            fail('invalid_x', `"${args.x}" is not an X axis ${expression} (${item.length ?? '?'} values) can be drawn over: `
                + 'take one of x_choices (a variable or a file with as many values, "loaded-time", the rows).', {
                x_choices: options.map(xChoice),
            });
        }
        if (args.x_seconds && !option.canBeSeconds) {
            return { spec: app._pythonAxisSpecOf(option, false), note: 'x_seconds applies to a Python array or an index of numbers only; it was not used.' };
        }
        return { spec: app._pythonAxisSpecOf(option, !!args.x_seconds), note: '' };
    }

    function finiteRange(values) {
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (v < min) min = v;
            if (v > max) max = v;
        }
        return Number.isFinite(min) ? { min, max } : null;
    }

    async function plotPythonVariable(args) {
        if (!app._pythonIsOffered?.()) fail('python_unavailable', 'Python is not offered in this window of the app.');
        const engine = app._python || null;
        if (!engine || engine.state === 'off') {
            fail('python_not_running', 'Python is not running, so it has no variables: compute one with run_python first.');
        }
        if (engine.state !== 'ready' || app._pythonPanel?.load) {
            fail('python_busy', 'Python is busy (running code or loading signals): try again when it is done.');
        }
        const list = engine.variables || [];
        const item = list.find(entry => entry.name === args.name);
        if (!item) {
            fail('python_variable_not_found', `Python has no variable "${args.name}".`, {
                did_you_mean: closeNames(args.name, list.map(entry => entry.name)),
            });
        }
        const source = { name: args.name, column: args.column ?? null };
        if (source.column != null) {
            const columns = (item.columns || []).map(entry => entry.name);
            if (!columns.includes(source.column)) {
                fail('python_variable_not_found', `${args.name} has no column "${source.column}".`, {
                    did_you_mean: closeNames(source.column, columns),
                });
            }
        }
        if (!pythonPlottable(item, source.column)) {
            const why = app._pythonWhyNotASignal(item, source);
            fail('not_plottable', `${args.name}${source.column != null ? `["${source.column}"]` : ''} cannot be drawn as a signal: ${NOT_A_SIGNAL[why.reason] || why.reason}.`);
        }
        const { spec, note } = resolvePythonX(item, source, args);

        const created = args.plot === 'new';
        const id = created ? openNewPlot() : resolvePlot(args.plot).id;
        const { key, plot } = resolvePlot(id);
        const { type } = plotType(app, plot);
        if (!ADD_SIGNAL_MODES.has(type)) {
            fail('not_available_in_mode', `plot_python_variable draws in a time-series plot or a dashboard; plot ${id} is "${type}". Use plot "new".`);
        }
        const { axis, note: axisNote } = await rightAxisFor(args, key, plot);
        app._aiState.lastPanelId = id;
        let answer;
        try {
            answer = await app._pythonPlotVariable(id, panelElement(id), source, { axis, axisSpec: spec });
        } catch (err) {
            if (created) app.layoutManager.closePanel(id);
            throw err;
        }
        if (!answer?.ok) {
            if (created) app.layoutManager.closePanel(id);
            const reason = answer?.reason || 'failed';
            if (reason === 'busy') fail('python_busy', 'Python is busy: try again when it is done.');
            fail('plot_failed', `The variable could not be drawn (${reason}); the Python panel says why.`, { reason });
        }
        await nextFrame();
        const dataset = pm().files.get(answer.fileId)?.data;
        const meta = dataset?.metadata || {};
        const time = dataset?.variables?.[meta.timeName]?.data || [];
        const values = dataset?.variables?.[answer.name]?.data || [];
        const xKind = meta.timeKind === 'datetime' ? 'calendar' : meta.timeKind === 'index' ? 'index'
            : meta.independentAxis ? 'other' : 'seconds';
        const now = pm().plots.get(key);
        const drawn = (now?.traces || []).some(trace => trace.fileId === answer.fileId && trace.varName === answer.name);
        const result = {
            plot: id,
            created_plot: created,
            signal: { file: answer.fileId, name: answer.name },
            dataset: app._fileDisplayName?.(app.files?.get(answer.fileId)) || answer.fileId,
            points: values.length,
            x: {
                kind: xKind,
                name: meta.timeName || '',
                start: axisValueOut(time[0], xKind),
                end: axisValueOut(time[time.length - 1], xKind),
            },
            in_plot: drawn,
        };
        if (privacyAllows(hooks.privacyLevel(), 'results')) {
            const range = finiteRange(values);
            result.y = range ? { min: axisValueOut(range.min, 'seconds'), max: axisValueOut(range.max, 'seconds') } : null;
        }
        const notes = [];
        if (note) notes.push(note);
        if (axisNote) notes.push(axisNote);
        if (!drawn) notes.push('The values are in the app (dataset above), but the plot did not take them: its X axis is of another kind. Use plot "new".');
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    // ─── Plots and their view ──────────────────────────────────────────

    const signalsOf = plot => [
        ...(plot?.traces || []).map(t => ({ file: t.fileId, name: t.varName })),
        ...(plot?.phaseTraces || []).map(t => ({ file: t.fileId, x: t.x, y: t.y, ...(t.z ? { z: t.z } : {}) })),
    ];

    // The signals of a plot as the user reads them in a question: names, at most six.
    function signalNames(plot) {
        const names = signalsOf(plot).map(s => s.name ?? [s.x, s.y, s.z].filter(Boolean).join(' ↔ '));
        return names.length > 6 ? `${names.slice(0, 6).join(', ')}, …` : names.join(', ');
    }

    async function ask(command, { client, signal }, keys, values) {
        const yes = await hooks.confirm({
            command, client, signal,
            title: text(keys.title, values),
            message: text(keys.body, { client, ...values }),
            confirmText: text(keys.allow, values),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        return yes;
    }

    async function createPlot(args, context) {
        const layout = app.layoutManager;
        if (!layout?.splitPanel) fail('not_available_in_mode', 'Plots cannot be opened in this layout.');
        if (args.grid) {
            if (args.plot !== undefined || args.direction !== undefined) {
                fail('invalid_arguments', 'Give "grid", or "plot" and "direction": not both.');
            }
            const { rows, cols } = args.grid;
            const withSignals = panelIds(app).filter(id => signalsOf(pm().plots.get(plotKey(app, id))).length);
            if (withSignals.length) {
                const yes = await ask('create_plot', context,
                    { title: 'aiConfirmGridTitle', body: 'aiConfirmGridBody', allow: 'aiConfirmGridAllow' },
                    { rows, cols, plots: withSignals.length });
                if (!yes) fail('denied_by_user', 'The user kept the plots as they are.');
            }
            layout.resetToGrid(rows, cols);
            await nextFrame();
            const ids = panelIds(app);
            app._aiState.lastPanelId = ids[0] || null;
            return { result: { created: ids, plots: ids, cleared: withSignals } };
        }
        const { id, plot: beside } = resolvePlot(args.plot ?? 'active');
        const direction = args.direction || 'below';
        const before = panelIds(app);
        // An empty plot beside the new one is left on screen with nothing in
        // it: said, so the model fills it or closes it (a month exported from
        // a new plot left the first one empty above it).
        const besideEmpty = !pm()._hasContent(beside);
        // ▶ ◀ side by side, ▼ ▲ stacked; ◀ ▲ put the new plot first.
        layout.splitPanel(id, direction === 'right' || direction === 'left' ? 'v' : 'h',
            direction === 'left' || direction === 'above');
        await nextFrame();
        const created = panelIds(app).find(panelId => !before.includes(panelId));
        if (!created) fail('internal_error', 'The new plot could not be opened.');
        app._aiState.lastPanelId = created;
        const result = { created: [created], next_to: id, direction, plots: panelIds(app) };
        if (besideEmpty) result.note = `Plot ${id}, beside it, is empty too: put signals in it, or close it (remove_plot) unless the user asked for empty plots.`;
        return { result };
    }

    // The window's layout, as dragging its edges and pressing its layout
    // buttons sets it (set_layout). Each part goes through the code of its own
    // control; what cannot apply is said in "notes", not failed.
    async function setLayout(args, context) {
        const layout = app.layoutManager;
        if (!layout) fail('not_available_in_mode', 'The window has no plot layout here.');
        const parts = ['reset', 'scrollable', 'plots', 'sidebar', 'top_bar', 'python_panel', 'assistant_panel'];
        if (!parts.some(part => args[part] !== undefined)) {
            fail('invalid_arguments', `Give at least one of: ${parts.join(', ')}.`);
        }
        const notes = [];
        const done = [];
        if (args.reset) {
            const withSignals = panelIds(app).filter(id => signalsOf(pm().plots.get(plotKey(app, id))).length);
            if (withSignals.length) {
                const yes = await ask('set_layout', context,
                    { title: 'aiConfirmResetLayoutTitle', body: 'aiConfirmResetLayoutBody', allow: 'aiConfirmResetLayoutAllow' },
                    { plots: withSignals.length });
                if (!yes) fail('denied_by_user', 'The user kept the layout as it is.');
            }
            layout.reset();
            await nextFrame();
            app._aiState.lastPanelId = panelIds(app)[0] || null;
            done.push('reset');
        }
        // Every plot named is found before anything else changes.
        const plotEntries = (args.plots || []).map(entry => ({ ...entry, id: resolvePlot(entry.plot).id }));
        if (args.scrollable !== undefined && !!args.scrollable !== !!app.scrollablePlotArea) {
            // Turned off when the plots would be squeezed, the app asks the
            // user, as the switch of the Options does.
            const wheelZoom = !!app.mouseWheelZoom;
            const ok = await app._setScrollablePlotArea(args.scrollable);
            if (ok === false) notes.push('The user kept the plot area scrolling: the plots would be too small to fit the window.');
            else {
                done.push('scrollable');
                // The wheel goes with it, as when the user presses the button.
                if (wheelZoom && !app.mouseWheelZoom) notes.push('Mouse wheel zoom was turned off with it, so the wheel scrolls from one plot to the next (set_app_options {"mouse_wheel_zoom": true} turns it back on).');
                else if (!wheelZoom && app.mouseWheelZoom) notes.push('Mouse wheel zoom, turned off when the plot area was made to scroll, is back on.');
            }
        }
        if (args.sidebar) {
            const sidebar = document.getElementById('sidebar');
            if (!sidebar) notes.push('The window has no sidebar.');
            else {
                if (args.sidebar.visible !== undefined && args.sidebar.visible === sidebar.classList.contains('hidden')) app.toggleSidebar();
                if (args.sidebar.width_px !== undefined) app.setSidebarWidth(args.sidebar.width_px);
                done.push('sidebar');
            }
        }
        if (args.top_bar?.visible !== undefined) {
            const topBar = document.querySelector('.top-bar');
            if (!topBar) notes.push('The window has no top bar.');
            else {
                if (args.top_bar.visible === topBar.classList.contains('hidden')) app.toggleTopBar();
                done.push('top_bar');
            }
        }
        if (args.python_panel) {
            if (!app._pythonIsOffered?.()) fail('python_unavailable', 'Python is not offered in this window of the app.');
            const { height_px: height, ...rest } = args.python_panel;
            app._pythonSetDock({ ...rest, height });
            done.push('python_panel');
        }
        for (const entry of plotEntries) {
            const { id } = entry;
            if (entry.width !== undefined && layout.setPanelShare(id, 'v', entry.width) === null) {
                notes.push(`Plot ${id} has no plot beside it: it takes the whole width already.`);
            }
            if (entry.height !== undefined) {
                if (layout.scrollablePlotArea) notes.push(`The plot area scrolls: give plot ${id} a "height_px" instead of a share.`);
                else if (layout.setPanelShare(id, 'h', entry.height) === null) {
                    notes.push(`Plot ${id} has no plot above or below it: it takes the whole height already.`);
                }
            }
            if (entry.height_px !== undefined) {
                if (layout.setPanelScrollHeight(id, entry.height_px) === null) {
                    notes.push(`The plot area fits the window: give plot ${id} a "height" share, or "scrollable": true first.`);
                }
            }
            done.push(id);
        }
        if (args.assistant_panel) {
            if (!app._aiChatOffered?.()) notes.push('The Assistant panel is not offered in this window.');
            else {
                const { open, minimized, docked, x_px: x, y_px: y, width_px: width, height_px: height } = args.assistant_panel;
                if (docked && app._aiChatIsSheet?.()) notes.push('On a phone layout the Assistant panel is a sheet over the screen: it is not docked.');
                app._aiChatSetGeometry({ open, minimized, docked, x, y, width, height });
                done.push('assistant_panel');
            }
        }
        // The sidebar and the top bar slide (0.3 s): the sizes are read once
        // they are where they go, and the plots redrawn to them.
        if (done.includes('sidebar') || done.includes('top_bar')) await new Promise(resolve => setTimeout(resolve, 360));
        await nextFrame();
        await nextFrame();
        pm().resizeAll?.();
        await nextFrame();
        const out = { changed: done, layout: layoutSummary(app) };
        if (notes.length) out.notes = notes;
        return { result: out };
    }

    // The app's options, through the controls the user sets them with: a
    // switch of the sidebar's Options is set and its change event fired, so
    // its own handler runs; a corner is its button pressed; the Display
    // settings go through _setDisplaySettings, as the dialog's do.
    async function setAppOptions(args) {
        if (!Object.keys(args).length) fail('invalid_arguments', 'Give at least one option to set (get_state with detail "full" lists them).');
        const changed = [];
        const notes = [];
        // One change at a time, each once the plots it redrew are drawn: a
        // person's clicks are that far apart, and Plotly drops a plot that is
        // drawn again while it is being drawn.
        const settle = async () => {
            await nextFrame();
            await nextFrame();
            await new Promise(resolve => setTimeout(resolve, 150));
        };
        const toggle = async (id, value, name) => {
            if (value === undefined) return;
            const box = document.getElementById(id);
            if (!box) { notes.push(`"${name}" is not offered in this window.`); return; }
            if (box.checked !== !!value) {
                box.checked = !!value;
                box.dispatchEvent(new Event('change', { bubbles: true }));
                await settle();
            }
            changed.push(name);
        };
        const press = async (selector, name) => {
            const button = document.querySelector(selector);
            if (!button) { notes.push(`"${name}" is not offered in this window.`); return; }
            button.click();
            await settle();
            changed.push(name);
        };
        if (args.theme) {
            if (args.theme !== app.theme) {
                app.toggleTheme();
                await settle();
            }
            changed.push('theme');
        }
        if (args.language) {
            if (args.language !== app.language) {
                app.chooseLanguage(args.language);
                await settle();
            }
            changed.push('language');
        }
        await toggle('link-time-axes', args.link_time_axes, 'link_time_axes');
        await toggle('hover-proximity', args.hover_proximity, 'hover_proximity');
        await toggle('hover-run-parameters', args.hover_run_parameters, 'hover_run_parameters');
        await toggle('sync-hover', args.sync_hover, 'sync_hover');
        if (args.sync_hover_corner) await press(`.hover-corner-btn[data-corner="${CORNER_CODES[args.sync_hover_corner]}"]`, 'sync_hover_corner');
        await toggle('mouse-wheel-zoom', args.mouse_wheel_zoom, 'mouse_wheel_zoom');
        await toggle('slider-wheel', args.slider_wheel, 'slider_wheel');
        if (args.legend) {
            const { position, corner, units } = args.legend;
            if (position) {
                const radio = document.querySelector(`input[name="legend-pos"][value="${position}"]`);
                if (!radio) notes.push('The legend position is not offered in this window.');
                else {
                    if (!radio.checked) {
                        radio.checked = true;
                        radio.dispatchEvent(new Event('change', { bubbles: true }));
                        await settle();
                    }
                    changed.push('legend.position');
                }
            }
            if (corner) await press(`#legend-corner-picker .legend-corner-btn[data-corner="${CORNER_CODES[corner]}"]`, 'legend.corner');
            await toggle('legend-units', units, 'legend.units');
        }
        if (args.display) {
            const d = args.display;
            const points = value => (value === 'all' ? null : value);
            const decimal = d.decimal_separator ?? app.advancedSettings?.decimalSeparator;
            const thousands = d.thousands_separator ?? app.advancedSettings?.thousandsSeparator;
            if ((d.decimal_separator || d.thousands_separator) && decimal !== 'auto' && decimal === thousands) {
                fail('invalid_arguments', `The decimal and the thousands separator cannot both be "${decimal}".`);
            }
            const changes = {};
            if (d.reset) changes.reset = true;
            if (d.time_points !== undefined) changes.timeDetail = points(d.time_points);
            if (d.trajectory_points !== undefined) changes.trajectoryDetail = points(d.trajectory_points);
            if (d.pan_zoom_refresh) changes.panZoomRefreshMode = d.pan_zoom_refresh;
            if (d.decimal_separator) changes.decimalSeparator = d.decimal_separator;
            if (d.thousands_separator) changes.thousandsSeparator = d.thousands_separator;
            const limits = { csv: 'csvFullLoadMb', parquet: 'parquetFullLoadMb', matlab: 'matlabFullLoadMb', excel: 'excelFullLoadMb', pickle: 'pickleFullLoadMb', pypsa_netcdf: 'pypsaNetcdfFullLoadMb', audio: 'audioFullLoadMb' };
            for (const [name, key] of Object.entries(limits)) if (d.full_load_mb?.[name] !== undefined) changes[key] = d.full_load_mb[name];
            if (d.lazy_results_mb !== undefined) changes.lazyResultsMb = d.lazy_results_mb;
            if (d.lazy_results_storage) changes.lazyResultsStorage = d.lazy_results_storage;
            if (d.compact_hint_mb !== undefined) changes.csvCompactHintMb = d.compact_hint_mb;
            app._setDisplaySettings(changes);
            await settle();
            changed.push('display');
        }
        if (args.variable_list) {
            // The buttons above the variable list, pressed as the user does.
            const list = args.variable_list;
            const click = async (id, on, now, name) => {
                if (on === undefined) return;
                const button = document.getElementById(id);
                if (!button) { notes.push(`"variable_list.${name}" is not offered in this window.`); return; }
                if (now !== on) { button.click(); await nextFrame(); }
                changed.push(`variable_list.${name}`);
            };
            await click('toggle-descriptions', list.descriptions, !!app.showDescriptions, 'descriptions');
            await click('toggle-point-counts', list.point_counts, !!app.showPointCounts, 'point_counts');
            await click('toggle-numeric-only', list.numeric_only, !!app.numericVariablesOnly, 'numeric_only');
            await click('toggle-sort', list.alphabetical, !!app.sortAlphabetical, 'alphabetical');
            if (list.filter !== undefined) {
                const input = document.getElementById('variable-filter');
                if (!input) notes.push('"variable_list.filter" is not offered in this window.');
                else {
                    input.value = list.filter;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    changed.push('variable_list.filter');
                }
            }
            if (list.expand === 'all') { app.expandAllTree(); changed.push('variable_list.expand'); }
            if (list.expand === 'none') { app.collapseAllTree(); changed.push('variable_list.expand'); }
        }
        if (args.fullscreen !== undefined) {
            const screen = app._appFullscreen;
            if (!screen?.available) notes.push('Full screen is not offered in this window.');
            else if (screen.isFullscreen() !== args.fullscreen) {
                screen.toggle();
                await new Promise(resolve => setTimeout(resolve, 400));
                if (screen.isFullscreen() !== args.fullscreen) {
                    notes.push('The browser did not change full screen: it allows that only on a click or a key of the user (the ⛶ button of the top bar, or F11).');
                } else changed.push('fullscreen');
            } else changed.push('fullscreen');
        }
        if (args.window_zoom) {
            // The zoom row of the top bar's menu (− 100% +), in the desktop app.
            const desktop = globalThis.omvDesktop;
            if (!app.capabilities?.isDesktop || !desktop?.setZoom) {
                notes.push('The window zoom is a setting of the desktop app; in a browser its own zoom (Ctrl + and Ctrl −) does it.');
            } else {
                const factor = await desktop.setZoom(args.window_zoom);
                app._desktopZoom = { ...app._desktopZoom, factor: Number(factor) || 1 };
                app._updateZoomReadout?.();
                await settle();
                changed.push('window_zoom');
            }
        }
        if (args.phone_layout !== undefined) {
            if (!app._setCompactLayoutOverride) notes.push('The phone layout is not offered in this window.');
            else if (!!app._compactIsActive?.() !== args.phone_layout) {
                if (args.phone_layout) app._setCompactLayoutOverride('compact');
                else {
                    // Back to what the screen calls for; on a small screen that
                    // is still the phone layout, so the desktop one is forced,
                    // as the Layout choice of its More sheet does.
                    app._setCompactLayoutOverride('auto');
                    if (app._compactIsActive?.()) {
                        app._setCompactLayoutOverride('full');
                        notes.push('This screen is small: the desktop layout was not drawn for it.');
                    }
                }
                await settle();
                changed.push('phone_layout');
            } else changed.push('phone_layout');
        }
        if (args.clear_kept_results) {
            const source = app._duckdbSource;
            if (source?.storage?.kind !== 'opfs') notes.push('No results of data tools are kept on disk in this window.');
            else {
                const before = await source.keptResultsSize();
                await source.clearKeptResults();
                changed.push('clear_kept_results');
                notes.push(`Cleared ${before.count} kept result(s) (${Math.round(before.bytes / 1048576)} MB).`);
            }
        }
        await nextFrame();
        await nextFrame();
        const out = { changed, options: appOptionsSummary(app) };
        if (notes.length) out.notes = notes;
        return { result: out };
    }

    // The tabs of the top bar, through the tab strip's own methods.
    async function setTab(args, context) {
        if (!app._tabsEnabled?.() || typeof app.switchTab !== 'function') fail('not_available_in_mode', 'This window has no tabs.');
        const tabs = app._ensureTabsState();
        const count = tabs.items.length;
        const index = args.tab === undefined ? tabs.activeIndex : args.tab - 1;
        if (!tabs.items[index]) fail('tab_not_found', `There is no tab ${args.tab}: there are ${count}.`);
        const name = app._tabDisplayName(tabs.items[index]);
        const after = async () => {
            await nextFrame();
            await nextFrame();
            app._aiState.lastPanelId = null;
            return { result: { tabs: tabsSummary(app), plots: panelIds(app) } };
        };
        switch (args.action) {
        case 'switch':
            if (index !== tabs.activeIndex) await app.switchTab(index);
            return after();
        case 'add':
            if (args.tab !== undefined && index !== tabs.activeIndex) await app.switchTab(index);
            await app.addTab();
            return after();
        case 'duplicate':
            await app.duplicateTab(index);
            return after();
        case 'close': {
            if (count < 2) fail('last_tab', 'This is the only tab and cannot be closed: close_all leaves one empty tab, or set_layout reset empties it.');
            if (app._tabHasContent(index)) {
                const yes = await ask('set_tab', context,
                    { title: 'aiConfirmCloseTabTitle', body: 'aiConfirmCloseTabBody', allow: 'aiConfirmCloseTabAllow' },
                    { name });
                if (!yes) fail('denied_by_user', `The user kept the tab "${name}".`);
            }
            const live = app._ensureTabsState().items.findIndex(item => item === tabs.items[index]);
            if (live < 0) return after();
            await app.closeTab(live, { force: true });
            return after();
        }
        case 'close_all': {
            const yes = await ask('set_tab', context,
                { title: 'aiConfirmCloseAllTabsTitle', body: 'aiConfirmCloseAllTabsBody', allow: 'aiConfirmCloseAllTabsAllow' },
                { count });
            if (!yes) fail('denied_by_user', 'The user kept the tabs.');
            await app.closeAllTabs({ force: true });
            return after();
        }
        case 'rename':
            if (args.name === undefined) fail('invalid_arguments', 'Give "name" for rename.');
            app.renameTab(index, args.name);
            return after();
        case 'move': {
            if (args.to === undefined) fail('invalid_arguments', 'Give "to" for move.');
            if (args.to > count) fail('tab_not_found', `There are ${count} tabs: "to" is at most ${count}.`);
            app.moveTab(index, args.to - 1);
            return after();
        }
        default:
            return fail('invalid_arguments', `Unknown action ${args.action}.`);
        }
    }

    async function clearPlot(args, context) {
        const { id, key, plot } = resolvePlot(args.plot);
        const shown = signalsOf(plot);
        if (!shown.length) return { result: { plot: id, cleared: false, note: 'The plot shows no signal already.' } };
        const yes = await ask('clear_plot', context,
            { title: 'aiConfirmClearTitle', body: 'aiConfirmClearBody', allow: 'aiConfirmClearAllow' },
            { index: panelIds(app).indexOf(id) + 1, signals: signalNames(plot) });
        if (!yes) fail('denied_by_user', `The user kept plot ${id} as it is.`);
        if (!panelIds(app).includes(id)) fail('plot_not_found', `Plot ${id} was closed meanwhile.`);
        pm()._clearPanel(key);
        await nextFrame();
        app._aiState.lastPanelId = id;
        return { result: { plot: id, cleared: true, removed: shown } };
    }

    async function removePlot(args, context) {
        const { id, plot } = resolvePlot(args.plot);
        const ids = panelIds(app);
        if (ids.length < 2) fail('last_plot', `Plot ${id} is the only one and cannot be closed: clear_plot empties it.`);
        const yes = await ask('remove_plot', context,
            { title: 'aiConfirmRemovePlotTitle', body: signalsOf(plot).length ? 'aiConfirmRemovePlotBody' : 'aiConfirmRemovePlotEmptyBody', allow: 'aiConfirmRemovePlotAllow' },
            { index: ids.indexOf(id) + 1, signals: signalNames(plot) });
        if (!yes) fail('denied_by_user', `The user kept plot ${id}.`);
        if (!panelIds(app).includes(id)) return { result: { removed: id, note: 'It was closed already.', plots: panelIds(app) } };
        app.layoutManager.closePanel(id);
        await nextFrame();
        if (app._aiState.lastPanelId === id) app._aiState.lastPanelId = null;
        return { result: { removed: id, plots: panelIds(app) } };
    }

    // The modes whose signals go with a switch between them (_requestModeChange):
    // a time series, its analyses and the dashboard; a 2D plot and Correlation.
    const TIME_TRACE_MODES = new Set(['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'dashboard']);
    const PAIR_MODES = new Set(['phase2d', 'correlation']);

    async function setPlotType(args, context) {
        const { id, key, plot } = resolvePlot(args.plot);
        const target = PLOT_TYPES.find(type => type.key === args.type);
        const previous = plotType(app, plot).type;
        if (previous === target.key) return { result: { plot: id, type: target.key, changed: false } };
        const keeps = (TIME_TRACE_MODES.has(plot.mode) && TIME_TRACE_MODES.has(target.mode))
            || (PAIR_MODES.has(plot.mode) && PAIR_MODES.has(target.mode));
        const shown = signalsOf(plot);
        const clears = !keeps && pm()._hasContent(plot);
        if (clears) {
            // A plot whose content is not a list of signals (an animation's
            // states) is said as its content, not as "signals ()".
            const names = signalNames(plot);
            const yes = await ask('set_plot_type', context,
                { title: 'aiConfirmPlotTypeTitle', body: names ? 'aiConfirmPlotTypeBody' : 'aiConfirmPlotTypeBodyContent', allow: 'aiConfirmPlotTypeAllow' },
                { index: panelIds(app).indexOf(id) + 1, type: text(target.labelKey), signals: names });
            if (!yes) fail('denied_by_user', `The user kept plot ${id} as "${previous}".`);
            if (!panelIds(app).includes(id)) fail('plot_not_found', `Plot ${id} was closed meanwhile.`);
        }
        const dim = target.dim || null;
        if (keeps) pm()._requestModeChange(key, target.mode, dim);
        else pm()._setMode(key, target.mode, dim);
        await waitFor(() => {
            const now = pm().plots.get(key);
            return now?.mode === target.mode && (!dim || now.stateAnimDim === dim) && !!now.div;
        }, { signal: context.signal });
        app._aiState.lastPanelId = id;
        const result = { plot: id, type: target.key, previous, changed: true, signals: signalsOf(pm().plots.get(key)) };
        if (clears) result.removed = shown;
        if (target.mode === 'state-anim') {
            result.note = `add_signal gives it its ${dim === 3 ? 'three' : 'two'} state variables ("signals"), and set_animation plays it.`;
        } else if (!TIME_TRACE_MODES.has(target.mode)) {
            result.note = `add_signal fills it with "pairs" ({x, y${target.mode === 'phase3d' ? ', z' : ''}}).`;
        }
        return { result };
    }

    async function removeSignal(args) {
        const { id, key, plot } = resolvePlot(args.plot);
        if (PAIR_PLOT_MODES.has(plot.mode)) {
            if (!args.pair) fail('invalid_arguments', `Plot ${id} shows pairs: give "pair", its number in the legend from 1.`);
            const pair = (plot.phaseTraces || [])[args.pair - 1];
            if (!pair) fail('signal_not_in_plot', `Plot ${id} has ${(plot.phaseTraces || []).length} pair(s): no pair ${args.pair}.`, { signals: plotSignals(app, plot) });
            if (plot.mode === 'correlation') pm()._removeCorrelationPair(key, args.pair - 1);
            else await pm()._removePhaseTraceFromLegend(key, plot, pair);
            await waitFor(() => !(pm().plots.get(key)?.phaseTraces || []).includes(pair));
            await nextFrame();
            app._aiState.lastPanelId = id;
            const out = { file: pair.fileId, x: pair.x, y: pair.y, ...(pair.z ? { z: pair.z } : {}) };
            return { result: { plot: id, removed: out, signals: plotSignals(app, pm().plots.get(key)) } };
        }
        if (!args.signal) fail('invalid_arguments', 'Name the signal to take off ("signal").');
        const { fileId, name } = resolvePlotSignal(args.signal, plot);
        const trace = (plot.traces || []).find(t => t.fileId === fileId && t.varName === name);
        if (!trace) {
            fail('signal_not_in_plot', `Plot ${id} does not show "${name}" of ${fileId}.`, { signals: signalsOf(plot) });
        }
        if (plot.mode === 'dashboard') {
            pm()._removeDashboardCard(key, plot.traces.indexOf(trace));
        } else {
            const entry = compactAnalysisFor(plot);
            if (!entry?.removeTrace || !plot.div) {
                fail('not_available_in_mode', `remove_signal works on a time series, a dashboard, a plot of pairs and the analyses that list signals; plot ${id} is "${plotType(app, plot).type}".`);
            }
            await entry.removeTrace({ pm: pm(), panelId: key, plot }, trace);
        }
        await waitFor(() => !(pm().plots.get(key)?.traces || []).includes(trace));
        app._aiState.lastPanelId = id;
        return { result: { plot: id, removed: { file: fileId, name }, signals: signalsOf(pm().plots.get(key)) } };
    }

    // set_plot_options: each option, its flag on the plot and the toggle its
    // View-menu entry or marks button calls. y2 before stacked: turning one on
    // turns the other off, as in the menu.
    const PLOT_OPTIONS = [
        ['y2', 'timeseriesY2Enabled', (key) => pm()._toggleTimeseriesY2(key)],
        ['stacked', 'timeseriesStacked', (key) => pm()._toggleTimeseriesStack(key)],
        ['log_y', 'timeseriesYLog', (key) => pm()._toggleTimeseriesLogAxis(key, 'y')],
        ['log_y2', 'timeseriesY2Log', (key) => pm()._toggleTimeseriesLogAxis(key, 'y2')],
        ['show_nan', 'showNaN', (key) => pm()._toggleNaN(key)],
        ['show_gaps', 'showGaps', (key) => pm()._toggleGaps(key)],
        ['show_samples', 'showSamples', (key) => pm()._toggleSamples(key)],
        ['show_repeated', 'showRepeated', (key) => pm()._toggleRepeated(key)],
    ];

    const plotOptions = plot => plotOptionsSummary(app, plot) || {};

    // One change at a time, each once the plot it redrew is drawn: Plotly
    // drops a plot that is drawn again while it is being drawn.
    async function settlePlot(key, signal) {
        await nextFrame();
        await nextFrame();
        await waitFor(() => !!pm().plots.get(key)?.div, { signal });
        await new Promise(resolve => setTimeout(resolve, 150));
    }

    // Which options a plot of each mode takes (the rest are refused, said).
    const TIME_OPTION_KEYS = [...PLOT_OPTIONS.map(([name]) => name), 'line_shape', 'apply_to_all'];
    const PAIR_DISPLAY_KEYS = ['display', 'marker_size', 'marker_opacity'];
    function optionKeysFor(plot) {
        if (plot.mode === 'timeseries') return TIME_OPTION_KEYS;
        if (plot.mode === 'phase2d') return [...PAIR_DISPLAY_KEYS, 'equal_aspect', 'log_x', 'log_y'];
        if (plot.mode === 'phase2dt' || plot.mode === 'phase3d') return [...PAIR_DISPLAY_KEYS, 'projection'];
        if (plot.mode === 'state-anim') return pm()._isStateAnim3D?.(plot) ? ['projection'] : ['equal_aspect'];
        return [];
    }
    const DISPLAY_IN = { lines: 'lines', points: 'markers', lines_points: 'lines+markers' };
    const MARKS_FOR_ALL = new Set(['show_nan', 'show_gaps', 'show_samples', 'show_repeated']);

    async function setPlotOptions(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) fail('invalid_arguments', 'Give at least one option to set (get_state with detail "full" lists a plot\'s options).');
        const { type } = plotType(app, plot);
        if (!plot.div) {
            if (!(plot.traces || []).length && !(plot.phaseTraces || []).length) fail('plot_empty', `Plot ${id} shows no signal: add one first.`);
        }
        const allowed = optionKeysFor(plot);
        if (!allowed.length) {
            fail('not_available_in_mode', `Plot ${id} is "${type}": its display options are the analysis' own (set_analysis).`);
        }
        const refused = given.filter(name => !allowed.includes(name));
        if (refused.length) {
            fail('not_available_in_mode', `${refused.join(', ')}: not an option of a "${type}" plot. Its options: ${allowed.join(', ')}.`);
        }
        const notes = [];
        if (plot.mode === 'timeseries') {
            if (args.stacked && args.y2) fail('invalid_arguments', '"stacked" and "y2" cannot both be on.');
            const y2After = args.y2 ?? (args.stacked ? false : !!plot.timeseriesY2Enabled);
            if (args.log_y2 && !y2After) fail('invalid_arguments', '"log_y2" needs the right axis: give "y2": true too.');
            if (args.apply_to_all && !given.some(name => MARKS_FOR_ALL.has(name) || name === 'line_shape')) {
                fail('invalid_arguments', '"apply_to_all" gives every time plot the marks (show_nan, show_gaps, show_samples, show_repeated) or the line_shape set here: give one.');
            }
            for (const [name, flag, toggle] of PLOT_OPTIONS) {
                if (args[name] === undefined) continue;
                if (args.apply_to_all && MARKS_FOR_ALL.has(name)) {
                    // As Shift+click does: every time plot of this tab that
                    // differs, then the other tabs (an app hook).
                    for (const [otherKey, other] of [...pm().plots]) {
                        if (other.mode !== 'timeseries' || !!other[flag] === args[name]) continue;
                        if (name === 'show_samples' && other.timeseriesStacked) continue;
                        if (name === 'show_gaps') other._gapsPanelShown = true;
                        toggle(otherKey);
                        await settlePlot(otherKey, signal);
                    }
                    pm().onApplyToAllPlots?.({ key: flag, value: args[name] });
                    continue;
                }
                if (!!pm().plots.get(key)?.[flag] === args[name]) continue;
                toggle(key);
                await settlePlot(key, signal);
                if (!!pm().plots.get(key)?.[flag] !== args[name]) notes.push(`${name} could not be set here.`);
            }
            if (args.line_shape !== undefined) {
                const shape = args.line_shape === 'stairs' ? 'hv' : args.line_shape;
                if (args.apply_to_all) pm()._setLineShapeOnAllPlots(shape);
                else pm()._setPanelLineShape(key, shape);
                await settlePlot(key, signal);
            }
        } else {
            if (args.display !== undefined) {
                pm()._setPhase2dDisplayMode(key, DISPLAY_IN[args.display]);
                await settlePlot(key, signal);
            }
            if (args.marker_size !== undefined || args.marker_opacity !== undefined) {
                if (args.marker_size !== undefined) pm()._setPhase2dMarkerSetting(key, 'markerSize', args.marker_size);
                if (args.marker_opacity !== undefined) pm()._setPhase2dMarkerSetting(key, 'markerOpacity', args.marker_opacity);
                await settlePlot(key, signal);
                if (pm()._pairDisplayState(pm().plots.get(key)).displayMode === 'lines') {
                    notes.push('The points are not drawn while "display" is lines: their size and opacity apply once they are.');
                }
            }
            for (const [name, flag, axis] of [['log_x', 'phase2dXLog', 'x'], ['log_y', 'phase2dYLog', 'y']]) {
                if (args[name] === undefined || !!pm().plots.get(key)?.[flag] === args[name]) continue;
                pm()._togglePhase2dLogAxis(key, axis);
                await settlePlot(key, signal);
            }
            if (args.equal_aspect !== undefined && !!pm().plots.get(key)?.equalAspect2D !== args.equal_aspect) {
                const now = pm().plots.get(key);
                if (args.equal_aspect && !pm()._equalAspectAllowed(now)) {
                    notes.push('equal_aspect (1:1) needs both axes linear or both log.');
                } else {
                    pm()._toggleEqualAspect2D(key);
                    await settlePlot(key, signal);
                }
            }
            if (args.projection !== undefined) {
                const now = pm().plots.get(key);
                if ((now.projection === 'perspective' ? 'perspective' : 'orthographic') !== args.projection) {
                    pm()._toggleProjection(key);
                    await settlePlot(key, signal);
                }
            }
        }
        app._aiState.lastPanelId = id;
        // A log axis drops what is ≤ 0: the plot says so in a pill, and the
        // user who asked for the log axis should hear it too.
        const logNotice = pm().plots.get(key)?._logAxisNotice;
        if ((args.log_x || args.log_y || args.log_y2) && logNotice?.hidden) {
            notes.push(`${logNotice.approximate ? 'About ' : ''}${logNotice.hidden} value(s) ≤ 0 are not drawn on the log axis (the plot says so): tell the user.`);
        }
        const result = { plot: id, options: plotOptions(pm().plots.get(key)) };
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    // ─── One signal of a plot (its legend's menu) ──────────────────────

    async function setTrace(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const changes = ['visible', 'only', 'color', 'axis', 'line', 'move'].filter(name => args[name] !== undefined);
        if (!changes.length) fail('invalid_arguments', 'Give what to change: visible, only, color, axis, line or move.');
        if (args.visible !== undefined && args.only !== undefined) fail('invalid_arguments', '"visible" and "only" cannot both be given.');
        const isTime = plot.mode === 'timeseries';
        const isPair = ['phase2d', 'phase2dt', 'phase3d'].includes(plot.mode);
        const legend = ANALYSIS_VIEW[plot.mode]?.legend;
        if (legend) return setAnalysisTrace(args, { id, key, plot, legend, signal });
        if (!isTime && !isPair) {
            fail('not_available_in_mode', `set_trace works on a time series and on a 2D, 2D+t or 3D plot; plot ${id} is "${plotType(app, plot).type}".`);
        }
        if (!plot.div) fail('plot_empty', `Plot ${id} shows no signal: add one first.`);
        let trace;
        if (isTime) {
            if (!args.signal) fail('invalid_arguments', `Plot ${id} is a time series: name the signal ("signal").`);
            const { fileId, name } = resolvePlotSignal(args.signal, plot);
            trace = (plot.traces || []).find(t => t.fileId === fileId && t.varName === name);
            if (!trace) fail('signal_not_in_plot', `Plot ${id} does not show "${name}" of ${fileId}.`, { signals: signalsOf(plot) });
        } else {
            if (!args.pair) fail('invalid_arguments', `Plot ${id} shows pairs: give "pair", its number in the legend from 1.`);
            trace = (plot.phaseTraces || [])[args.pair - 1];
            if (!trace) fail('signal_not_in_plot', `Plot ${id} has ${(plot.phaseTraces || []).length} pair(s): no pair ${args.pair}.`, { signals: plotSignals(app, plot) });
            if (args.axis !== undefined || args.line !== undefined) {
                fail('not_available_in_mode', '"axis" and "line" are a time series\' signal\'s: a pair has neither.');
            }
        }
        const notes = [];
        const current = () => pm().plots.get(key);
        if (args.visible !== undefined || args.only !== undefined) {
            const action = args.only ? 'only' : (args.visible === false || args.only === false ? 'hide' : 'show');
            if (isTime) await pm()._setTimeseriesLegendSelection(key, current(), trace, action);
            else await pm()._setPhaseLegendSelection(key, current(), trace, action);
            await settlePlot(key, signal);
        }
        if (args.axis !== undefined) {
            if (current().timeseriesStacked) notes.push('A stacked plot (a stacked area) has no right axis: turn "stacked" off first (set_plot_options).');
            else {
                await pm()._moveTimeseriesTraceToAxis(key, current(), trace, args.axis);
                await settlePlot(key, signal);
            }
        }
        if (args.line !== undefined) {
            pm()._setTimeseriesTraceLineShape(key, current(), trace, args.line === 'stairs' ? 'hv' : 'linear');
            await settlePlot(key, signal);
        }
        if (args.color !== undefined) {
            const owner = pm()._traceStyleOwner?.(trace);
            if (owner && !pm()._traceStyleCanColor(owner, trace)) notes.push('A state band is drawn in its own palette: it has no colour to change.');
            else pm()._setTraceStyleColor(trace, args.color);
            await settlePlot(key, signal);
        }
        if (args.move !== undefined) {
            if (!pm()._moveTraceStyle(trace, args.move)) notes.push(`It is already ${args.move === 'up' || args.move === 'first' ? 'first' : 'last'}.`);
            await settlePlot(key, signal);
        }
        app._aiState.lastPanelId = id;
        const result = { plot: id, signals: plotSignals(app, current(), { detail: 'full' }) };
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    // An analysis' legend: show, hide, only this one (the rest of a signal's
    // style is the time series' own).
    async function setAnalysisTrace(args, { id, key, plot, legend, signal }) {
        const extra = ['color', 'axis', 'line', 'move'].filter(name => args[name] !== undefined);
        if (extra.length) fail('not_available_in_mode', `${extra.join(', ')}: a time series' (set_analysis "none" first); an analysis' legend shows, hides or isolates a signal.`);
        if (args.visible === undefined && args.only === undefined) fail('invalid_arguments', 'Give "visible" or "only".');
        let trace;
        if (plot.mode === 'correlation') {
            if (!args.pair) fail('invalid_arguments', `Plot ${id} shows pairs: give "pair", its number from 1.`);
            trace = (plot.phaseTraces || [])[args.pair - 1];
            if (!trace) fail('signal_not_in_plot', `Plot ${id} has ${(plot.phaseTraces || []).length} pair(s): no pair ${args.pair}.`);
        } else {
            if (!args.signal) fail('invalid_arguments', `Name the signal ("signal").`);
            const { fileId, name } = resolvePlotSignal(args.signal, plot);
            trace = (plot.traces || []).find(t => t.fileId === fileId && t.varName === name);
            if (!trace) fail('signal_not_in_plot', `Plot ${id} does not show "${name}" of ${fileId}.`, { signals: signalsOf(plot) });
        }
        const action = args.only ? 'only' : (args.visible === false || args.only === false ? 'hide' : 'show');
        await pm()[legend](key, plot, trace, action);
        await settlePlot(key, signal);
        app._aiState.lastPanelId = id;
        return { result: { plot: id, signals: plotSignals(app, pm().plots.get(key)) } };
    }

    // ─── Framing a plot ────────────────────────────────────────────────

    function viewOut(id, plot) {
        const out = { plot: id };
        if (plot.mode === 'timeseries') {
            const x = plotXRange(app, plot);
            if (x) out.x_range = x;
            if (!plot.timeseriesStacked) {
                const y = pm()._plotAxisRange(plot, 'y');
                if (y) out.y_range = { min: round(y[0]), max: round(y[1]) };
                if (plot.timeseriesY2Enabled) {
                    const y2 = pm()._plotAxisRange(plot, 'y2');
                    if (y2) out.y2_range = { min: round(y2[0]), max: round(y2[1]) };
                }
            }
        } else if (plot.mode === 'phase2d') {
            for (const axis of ['x', 'y']) {
                const range = pm()._plotAxisRange(plot, axis);
                if (range) out[`${axis}_range`] = { min: round(range[0]), max: round(range[1]) };
            }
        }
        const camera = plot.div?._fullLayout?.scene?.camera;
        if (camera?.eye) {
            out.camera = { eye: Object.fromEntries(['x', 'y', 'z'].map(c => [c, round(camera.eye[c])])) };
        }
        return out;
    }

    async function setView(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const given = Object.keys(args).filter(name => name !== 'plot');
        if (!given.length) fail('invalid_arguments', 'Give what to do: autoscale, fit, a range, camera, rotate or legend.');
        if (!plot.div) fail('plot_empty', `Plot ${id} shows nothing to frame: add a signal first.`);
        const type = plotType(app, plot).type;
        const is3d = pm()._is3D(plot.mode) || !!pm()._isStateAnim3D?.(plot);
        const notes = [];
        const ranges = ['x_range', 'y_range', 'y2_range'].filter(name => args[name] !== undefined);
        if (ranges.length) {
            const ok = plot.mode === 'timeseries' ? ['y_range', 'y2_range'] : plot.mode === 'phase2d' ? ['x_range', 'y_range'] : [];
            const bad = ranges.filter(name => !ok.includes(name));
            if (bad.length) {
                const why = plot.mode === 'timeseries' && bad.includes('x_range') ? ' A time series\' x range is set_x_range\'s.' : '';
                fail('not_available_in_mode', `${bad.join(', ')}: not on a "${type}" plot.${why}`);
            }
            if (plot.mode === 'timeseries' && plot.timeseriesStacked) fail('not_available_in_mode', 'A stacked plot has one y axis per lane: turn "stacked" off to set a y range (set_plot_options).');
            if (args.y2_range && !plot.timeseriesY2Enabled) fail('invalid_arguments', '"y2_range" needs the right axis: set_plot_options y2 true first.');
            for (const name of ranges) {
                if (!(args[name].min < args[name].max)) fail('invalid_arguments', `${name}: "min" must be below "max".`);
            }
        }
        if ((args.camera || args.rotate) && !is3d) fail('not_available_in_mode', `"camera" and "rotate" are a 2D+t or 3D plot's; plot ${id} is "${type}".`);
        if (args.fit && is3d) fail('not_available_in_mode', '"fit" is a flat plot\'s: a 3D one has "camera" and "autoscale".');
        if (args.autoscale) {
            await pm()._runWithEagerDetailLoading(key, () => pm()._autoScalePlot(key, pm().plots.get(key)));
            await settlePlot(key, signal);
        }
        if (args.fit) {
            await pm()._runWithEagerDetailLoading(key, () => pm()._autoScalePlotAxis(key, pm().plots.get(key), args.fit));
            await settlePlot(key, signal);
        }
        const axisOf = { x_range: 'x', y_range: 'y', y2_range: 'y2' };
        for (const name of ranges) {
            const done = await pm()._setPlotAxisRange(key, axisOf[name], [args[name].min, args[name].max]);
            if (done === 'log_needs_positive') notes.push(`${name}: that axis is logarithmic, so both ends must be above 0.`);
            else if (done !== true) notes.push(`${name}: the plot has no such axis now.`);
            await settlePlot(key, signal);
        }
        if (args.camera) {
            pm()._setCamera(key, args.camera === 'side' ? 'yz' : args.camera);
            await settlePlot(key, signal);
        }
        if (args.rotate && args.rotate.quarter_turns) {
            const turns = args.rotate.quarter_turns;
            for (let i = 0; i < Math.abs(turns); i++) {
                pm()._animateRotation(key, args.rotate.axis, Math.sign(turns) * Math.PI / 2, 400);
                await new Promise(resolve => setTimeout(resolve, 460));
            }
            await settlePlot(key, signal);
        }
        let legend;
        if (args.legend) {
            // The button at the corner of each overlay legend of the panel (an
            // analysis has one per pane), pressed where it says otherwise.
            const panel = panelElement(id, plot);
            const buttons = [...(panel?.querySelectorAll('.legend-toggle-btn') || [])];
            if (!buttons.length) {
                notes.push('This plot shows no overlay legend to hide or show: where the legend sits (or that it is hidden for every plot) is set_app_options legend.position.');
            } else {
                const want = args.legend === 'shown';
                for (const button of buttons) {
                    if ((button.getAttribute('aria-expanded') === 'true') !== want) button.click();
                }
                await nextFrame();
                legend = buttons.every(button => button.getAttribute('aria-expanded') === 'true') ? 'shown'
                    : buttons.every(button => button.getAttribute('aria-expanded') === 'false') ? 'hidden' : 'mixed';
            }
        }
        await viewSettled(signal);
        app._aiState.lastPanelId = id;
        const result = viewOut(id, pm().plots.get(key));
        if (legend) result.legend = legend;
        if (notes.length) result.note = notes.join(' ');
        return { result };
    }

    /** The panel of a plot on screen: its frame, toolbar and side boxes. */
    function panelElement(id, plot) {
        return plot?.div?.closest?.('.layout-panel')
            || document.querySelector(`.layout-panel[data-id="${globalThis.CSS?.escape ? CSS.escape(id) : id}"]`);
    }

    async function copyToClipboard(args, { signal }) {
        const { id, plot } = resolvePlot(args.plot);
        const panel = panelElement(id, plot);
        const selector = args.what === 'cursors' ? '.cursor-copy-btn' : '.copy-results-btn';
        const button = [...(panel?.querySelectorAll(selector) || [])].find(b => b.offsetParent !== null)
            || panel?.querySelector(selector);
        if (!button) {
            fail('not_available', args.what === 'cursors'
                ? `Plot ${id} shows no cursor readout: place the cursors first (set_cursors).`
                : `Plot ${id} shows no analysis result with a copy button (a curve fit, trend, 2D fit, integral, histogram or temporal profile).`);
        }
        button.classList.remove('copied', 'copy-failed');
        button.click();
        // The button turns into a check mark (or a red outline) once the
        // clipboard answered.
        const answered = await waitFor(() => button.classList.contains('copied') || button.classList.contains('copy-failed'), { timeoutMs: 3000, signal });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!answered) {
            return { result: { plot: id, what: args.what, copied: false, note: 'The button did not answer: there may be nothing to copy yet.' } };
        }
        const copied = button.classList.contains('copied');
        const result = { plot: id, what: args.what, copied };
        if (!copied) result.note = 'The clipboard refused the text (a browser lets a page write to it only while the page has the focus).';
        return { result };
    }

    async function showHelp(args) {
        const notes = [];
        const closeAll = async () => {
            const closers = [
                '.help-backdrop .help-modal-close',
                '.guide-x',
                '.feedback-close',
                '.modal-dialog-supported-formats .modal-btn-confirm',
            ];
            let closed = 0;
            for (const selector of closers) {
                for (const button of document.querySelectorAll(selector)) {
                    if (button.offsetParent === null && !button.closest('.help-backdrop')) continue;
                    button.click();
                    closed += 1;
                }
            }
            if (closed) { await nextFrame(); await nextFrame(); }
            return closed;
        };
        if (args.what === 'close') {
            const closed = await closeAll();
            return { result: { closed: closed > 0, ...(closed ? {} : { note: 'Nothing of the Help was open.' }) } };
        }
        if (args.topic && args.what !== 'help') fail('invalid_arguments', '"topic" goes with what "help".');
        if (args.chapter && args.what !== 'guide') fail('invalid_arguments', '"chapter" goes with what "guide".');
        if (args.what === 'help') {
            app.showHelp();
            await nextFrame();
            const section = HELP_TOPIC_SECTIONS[args.topic || 'overview'];
            document.getElementById(`help-topic-${section}`)?.click();
            await nextFrame();
            const result = { shown: 'help', topic: args.topic || 'overview', title: text(`helpSec${section}Title`) };
            const body = document.getElementById(`help-section-${section}`)?.querySelector('.help-section-content');
            const words = (body?.innerText || body?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
            const { text: shown, cut: wasCut } = capText(words, HELP_TEXT_LIMIT);
            result.text = shown;
            if (wasCut) result.text_cut = true;
            result.topics = Object.keys(HELP_TOPIC_SECTIONS);
            return { result };
        }
        if (args.what === 'guide') {
            if (!app._guideIsOffered?.()) fail('not_available', 'The animated guide is not offered here (not on the phone layout, nor in this build).');
            let chapters = [];
            try {
                ({ GUIDE_CHAPTERS: chapters } = await import('../ui/guide-chapters.js'));
            } catch (_) { chapters = []; }
            const ids = chapters.map(chapter => chapter.id);
            if (args.chapter && ids.length && !ids.includes(args.chapter)) {
                fail('invalid_arguments', `No demo "${args.chapter}". Demos: ${ids.join(', ')}.`);
            }
            await closeAll();
            app.openGuide(args.chapter);
            await nextFrame();
            return { result: { shown: 'guide', chapter: args.chapter || null, chapters: ids } };
        }
        if (args.what === 'formats') {
            // A notice of its own, for the user to read: not one to hand back.
            const sink = Modal.alertSink;
            Modal.alertSink = null;
            try { app.showSupportedFormats(); } finally { Modal.alertSink = sink; }
            await nextFrame();
            const box = document.querySelector('.modal-dialog-supported-formats');
            const words = (box?.innerText || box?.textContent || '').trim();
            const { text: shown } = capText(words, 4000);
            return { result: { shown: 'formats', text: shown } };
        }
        // Feedback.
        app.showFeedbackForm();
        await nextFrame();
        if (app.capabilities?.isDesktop) notes.push('The desktop app opened the form in the browser.');
        return { result: { shown: 'feedback', ...(notes.length ? { note: notes.join(' ') } : {}) } };
    }

    async function compareAcrossFiles(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const type = plotType(app, plot).type;
        if (!pm()._hasContent(plot)) fail('plot_empty', `Plot ${id} shows no signal: add one first.`);
        if (['state-anim', 'fft', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'correlation', 'dashboard'].includes(plot.mode)) {
            fail('not_available_in_mode', `Plot ${id} is "${type}": it cannot be compared across files.`);
        }
        if (pm().files.size < 2) fail('invalid_arguments', 'Only one file is open: open another run to compare with (open_file).');
        const before = signalsOf(plot).length;
        pm()._compareAcrossFiles(key);
        await settlePlot(key, signal);
        await viewSettled(signal);
        app._aiState.lastPanelId = id;
        const now = pm().plots.get(key);
        const result = { plot: id, added: signalsOf(now).length - before, signals: plotSignals(app, now) };
        if (!result.added) result.note = 'No other open file has these signals, or they are already drawn.';
        return { result };
    }

    // A pane the plot has not: say which it has, and where a scatter is drawn
    // (a 2D plot with no analysis; the correlation shows r, issue #584).
    function chartNotFound(id, plot, wanted, charts) {
        const ids = charts.map(entry => entry.id);
        const scatter = wanted === 'scatter' && plot.mode !== 'phase2d'
            ? ' A scatter is a 2D plot with no analysis: show the pairs on one (create_plot, set_plot_type "phase2d", add_signal "pairs").'
            : '';
        fail('chart_not_found', `Plot ${id} has no "${wanted}" pane; it has ${ids.map(name => `"${name}"`).join(', ')}.${scatter}`, { charts: ids });
    }

    async function capturePlot(args) {
        const { id, key, plot } = resolvePlot(args.plot);
        const charts = pm()._exportableCharts(plot);
        if (!charts.length) fail('plot_empty', `Plot ${id} has nothing drawn yet.`);
        const chart = args.chart
            ? charts.find(entry => entry.id === args.chart)
            : charts.find(entry => entry.id === pm()._defaultExportChartId(plot, charts)) || charts[0];
        if (!chart) chartNotFound(id, plot, args.chart, charts);
        const width = args.width ?? 900;
        const height = Math.max(150, Math.min(1600, Math.round(chart.height * width / Math.max(1, chart.width))));
        let dataUrl;
        try {
            dataUrl = await pm()._plotImageDataUrl(key, plot, chart, { format: 'png', width, height });
        } catch (error) {
            fail('capture_failed', `The plot could not be drawn as an image: ${error?.message || error}`);
        }
        const data = String(dataUrl).slice(String(dataUrl).indexOf(',') + 1);
        if (data.length * 0.75 > MAX_FIGURE_BYTES) fail('capture_failed', 'The image is too large: ask for a smaller width.');
        const result = { plot: id, chart: chart.id, charts: charts.map(entry => entry.id), width, height };
        // The cursors are drawn over the plot, not in it: an image has none,
        // and a model that looks for them concludes they are off.
        let cursorsOn = false;
        try { cursorsOn = ['time', 'spectrum'].some(view => pm()._cursorReadout(key, view)?.enabled); } catch (_) { cursorsOn = false; }
        if (cursorsOn) result.note = 'The A|B cursors are on in the app, but an image draws neither them nor their box: get_cursors reads them. They are on the user\'s screen.';
        return { result, images: [{ mimeType: 'image/png', data }] };
    }

    // The view steps settle a moment after the last relayout
    // (view-history-methods.js): wait for that, so undo_view finds the step.
    const viewSettled = (signal) => waitFor(() => !pm()._viewHistoryTimer && !pm()._viewHistoryRestoring, { timeoutMs: 3000, signal });

    async function setXRange(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        if (plot.mode !== 'timeseries' || !plot.div) {
            if (!(plot.traces || []).length && !(plot.phaseTraces || []).length) fail('plot_empty', `Plot ${id} shows no signal.`);
            fail('not_available_in_mode', `set_x_range works on a time-series plot; plot ${id} is "${plot.mode}".`);
        }
        const range = rangeIn(plot, args.range);
        await pm()._setTimeseriesXRange(key, range.full ? null : [range.x1, range.x2]);
        await nextFrame();
        await viewSettled(signal);
        app._aiState.lastPanelId = id;
        return { result: { plot: id, x_range: plotXRange(app, pm().plots.get(key)) } };
    }

    async function undoView(args, { signal }) {
        const { id, key } = resolvePlot(args.plot);
        await viewSettled(signal);
        if (!pm().undoView(key)) {
            return { result: { plot: id, undone: false, note: 'This plot has no earlier view to go back to.' } };
        }
        await nextFrame();
        await viewSettled(signal);
        app._aiState.lastPanelId = id;
        return { result: { plot: id, undone: true, x_range: plotXRange(app, pm().plots.get(key)) } };
    }

    // ─── Files on this computer: export, save, open ──────────────────

    const withExtension = (name, ext) => (new RegExp(`\\.${ext}$`, 'i').test(name) ? name : `${name}.${ext}`);

    // A CSV of part of the time: the file's crop narrowed to the range while
    // the table is written, then put back as it was. The crop is on the
    // file's own axis, before its shift; one the user set already narrows it.
    function exportCropPlan(plot, range) {
        const fileIds = [...new Set((plot.traces || []).map(trace => trace.fileId))];
        return fileIds.map((fileId) => {
            const raw = app.files.get(fileId)?.transform || {};
            const t = app._normalizeFileTransform(raw);
            const timeVar = pm()._getTimeVar?.(fileId);
            if (timeVar?.timeKind === 'index' || t.timeDisplayMode === 'index' || pm()._isHighResolutionGeneratedCalendarTime?.(fileId)) {
                fail('not_available', `"range" cannot cut ${app.files.get(fileId)?.name || fileId} (its axis is a row index): crop it with set_file_transform, export, then uncrop.`);
            }
            const shift = pm()._parseTimeShift(fileId, t.timeShift) || 0;
            let lo = Math.min(range.x1, range.x2) - shift;
            let hi = Math.max(range.x1, range.x2) - shift;
            const cropLo = pm()._parseTimeBoundary(fileId, raw.cropStart);
            const cropHi = pm()._parseTimeBoundary(fileId, raw.cropEnd);
            if (cropLo !== null) lo = Math.max(lo, cropLo);
            if (cropHi !== null) hi = Math.min(hi, cropHi);
            if (!(lo < hi)) fail('invalid_range', `The range is outside ${app.files.get(fileId)?.name || fileId} (or its crop): nothing to export.`);
            const out = value => (pm()._isCalendarTime?.(fileId) ? new Date(value).toISOString() : value);
            return {
                fileId,
                before: { cropStart: raw.cropStart ?? null, cropEnd: raw.cropEnd ?? null },
                during: { cropStart: out(lo), cropEnd: out(hi) },
            };
        });
    }

    async function exportPlot(args, { signal, client }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const charts = pm()._exportableCharts(plot);
        let result;
        let cropPlan = null;
        if (args.range !== undefined && args.format !== 'csv') fail('invalid_arguments', '"range" goes with format "csv".');
        if (args.format === 'csv') {
            const blocked = pm()._csvExportBlockedReason(plot);
            if (!(plot.traces || []).length && !(plot.phaseTraces || []).length) fail('plot_empty', `Plot ${id} shows no signal.`);
            if (blocked) fail('not_available_in_mode', blocked);
            if (args.range !== undefined && !args.range.full) {
                if (plot.mode !== 'timeseries') fail('not_available_in_mode', `"range" cuts a time series' CSV; plot ${id} is "${plotType(app, plot).type}".`);
                cropPlan = exportCropPlan(plot, rangeIn(plot, args.range));
            }
            const base = args.file_name ? args.file_name.replace(/\.csv$/i, '') : pm()._defaultExportBaseName(plot, 'csv', null, charts.length);
            result = { format: 'csv', baseName: base, fileName: withExtension(base, 'csv'), timeLayout: args.csv_time_layout === 'per-trace' ? 'per-trace' : 'shared' };
            // Where one file ends and the next begins, in one time column.
            if (args.csv_boundary !== undefined || args.csv_source_column !== undefined) {
                const plan = result.timeLayout !== 'per-trace' ? pm()._timeseriesConcatPlan?.(plot) : null;
                if (!plan?.available) {
                    fail('not_available', `"csv_boundary" and "csv_source_column" are for a time series over several files joined in one time column${plan?.reason ? `: ${plan.reason}` : ''}.`);
                }
                result.boundaryMode = args.csv_boundary || 'keep';
                result.sourceColumn = !!args.csv_source_column;
            }
            const fit2d = plot.mode === 'phase2d' && plot.phase2d?.fitEnabled;
            if (args.csv_table !== undefined) {
                if (plot.mode !== 'curve-fit' && !fit2d) fail('not_available_in_mode', '"csv_table" is a curve fit\'s or a 2D fit\'s: other plots have one table.');
                if (args.csv_table === 'displayed' && !fit2d) fail('invalid_arguments', '"displayed" is a 2D fit\'s table: a curve fit has summary and curve.');
            }
            if (plot.mode === 'curve-fit' || fit2d) result.table = args.csv_table || 'summary';
            if (fit2d && pm()._ensurePhase2dState(plot).dirty) {
                fail('not_available', 'The 2D fit is out of date (the file grew): set_analysis_view "update" first, then export.');
            }
        } else if (args.format === 'wav') {
            const plan = pm()._wavExportPlan(plot);
            if (plan.blockedReason) fail('not_available_in_mode', plan.blockedReason);
            const wav = args.wav || {};
            const stereo = wav.channels === 'stereo';
            const keyOf = (ref, fallback) => {
                if (!ref) return fallback;
                const { fileId, name } = resolveSignal(ref);
                const playable = pm()._audioSources(plot).filter(entry => entry.status.ok);
                const source = playable.find(entry => entry.fileId === fileId && entry.varName === name);
                if (!source) fail('signal_not_in_plot', `"${name}" is not a signal the audio strip can play in plot ${id}.`, { playable: playable.map(entry => ({ file: entry.fileId, name: entry.varName })) });
                return source.key;
            };
            if (!stereo && (wav.left || wav.right)) fail('invalid_arguments', '"left" and "right" are for stereo ("channels": "stereo").');
            if (stereo && wav.signal) fail('invalid_arguments', 'Stereo takes "left" and "right", not "signal".');
            const choice = {
                channels: stereo ? 'stereo' : 'mono',
                source: keyOf(wav.signal, plan.source),
                left: keyOf(wav.left, plan.left),
                right: keyOf(wav.right, plan.right),
                encoding: wav.encoding === 'float32' ? 'float32' : 'pcm16',
            };
            const estimate = pm()._wavEstimate(plot, choice);
            if (estimate.blockedReason) fail('not_available', estimate.blockedReason);
            const base = args.file_name ? args.file_name.replace(/\.wav$/i, '') : pm()._wavBaseName(plot, choice);
            result = { format: 'wav', wav: choice, fileName: withExtension(base, 'wav') };
        } else {
            if (!charts.length) fail('plot_empty', `Plot ${id} has nothing drawn yet.`);
            const chart = args.chart
                ? charts.find(entry => entry.id === args.chart)
                : charts.find(entry => entry.id === pm()._defaultExportChartId(plot, charts)) || charts[0];
            if (!chart) chartNotFound(id, plot, args.chart, charts);
            const base = args.file_name ? args.file_name.replace(new RegExp(`\\.${args.format}$`, 'i'), '') : pm()._defaultExportBaseName(plot, args.format, chart, charts.length);
            result = {
                format: args.format,
                chartId: chart.id,
                scale: args.scale ?? 2,
                theme: !args.theme || args.theme === 'current' ? '' : args.theme,
                fileName: withExtension(base, args.format),
            };
        }
        const yes = await hooks.confirm({
            command: 'export', client, signal,
            title: text('aiConfirmExportTitle'),
            message: text('aiConfirmExportBody', { client, plot: panelIds(app).indexOf(id) + 1, name: result.fileName, format: args.format.toUpperCase() }),
            confirmText: text('aiConfirmExportAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not save ${result.fileName}.`);
        pm()._exportDelivery = 'download';
        try {
            for (const step of cropPlan || []) app._updateFileTransform(step.fileId, step.during, { rerender: true, autoscaleX: false });
            if (cropPlan) await nextFrame();
            await pm()._runExport(key, pm().plots.get(key), charts, result);
        } finally {
            pm()._exportDelivery = null;
            for (const step of cropPlan || []) app._updateFileTransform(step.fileId, step.before, { rerender: true, autoscaleX: false });
        }
        return {
            result: {
                plot: id, format: args.format, file_name: result.fileName,
                ...(result.chartId ? { chart: result.chartId } : {}),
                ...(result.table ? { csv_table: result.table } : {}),
                note: 'Handed to the app\'s download: where it lands is the user\'s choice (the desktop may ask them).',
                // The zoom is a view: the table holds every row, and a model
                // that zoomed to a month told the user the CSV held that month.
                ...(cropPlan ? { range: { start: args.range.start, end: args.range.end } } : {}),
                ...(args.format === 'csv' && plot.mode === 'timeseries'
                    ? { content: cropPlan
                        ? 'Every row of each signal in the range (and its file\'s crop); the files are as they were.'
                        : 'Every row of each signal over its file\'s crop, whatever the zoom: "range" exports part of the time.' }
                    : {}),
                ...(args.format === 'png' || args.format === 'svg'
                    ? { content: 'The plot as drawn: no annotation, text or cursor of yours is in it (the app has none to add). If marks were asked for, tell the user they are not in the image.' }
                    : {}),
            },
        };
    }

    async function saveView(args, { signal, client }) {
        if (args.kind === 'file') return saveMadeFile(args, { signal, client });
        if (args.file) fail('invalid_arguments', '"file" goes with kind "file".');
        if (!app.files?.size) fail('no_file_open', 'No file is open: there is no workspace to save.');
        if (args.kind === 'project') {
            // A project copies every file into its .zip, and one in memory-saving
            // mode is not copied: the app's own dialog then offers a view, and the
            // call waited on that dialog, unexplained, for as long as nobody
            // answered it. Said here, before the user is asked anything.
            const lazy = app._projectLazyFileNames?.() || [];
            if (lazy.length) {
                fail('not_available_in_mode', `${lazy.join(', ')} ${lazy.length === 1 ? 'is' : 'are'} in memory-saving mode: a project would copy ${lazy.length === 1 ? 'it' : 'them'} whole into the .zip, so the app does not save one. Nothing was saved. A view (save_view kind "view", which asks the user again) keeps the whole workspace without the data; kept next to the file${lazy.length === 1 ? '' : 's'}, it brings everything back.`);
            }
        }
        const ext = args.kind === 'project' ? 'zip' : 'json';
        const fileName = withExtension(args.file_name ? args.file_name.replace(/\.(json|zip)$/i, '') : app._defaultSessionFileName(args.kind, ext).replace(new RegExp(`\\.${ext}$`), ''), ext);
        const yes = await hooks.confirm({
            command: 'save_view', client, signal,
            title: text('aiConfirmSaveViewTitle'),
            message: text('aiConfirmSaveViewBody', {
                client, name: fileName,
                kind: text(args.kind === 'project' ? 'aiConfirmSaveViewKindProject' : 'aiConfirmSaveViewKindView'),
            }),
            confirmText: text('aiConfirmExportAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not save ${fileName}.`);
        if (args.kind === 'project') {
            const saved = await app.saveProjectSession({ fileName });
            if (!saved) {
                return { result: { kind: 'project', saved: false, note: 'The project was not written (a file in memory-saving mode, or a file that could not be read): the app said why, and may have offered a view instead.' } };
            }
            return { result: { kind: 'project', saved: true, file_name: fileName } };
        }
        const saved = await app.saveViewSession({ fileName });
        return { result: { kind: 'view', saved: !!saved, file_name: fileName } };
    }

    async function saveMadeFile(args, { signal, client }) {
        if (!args.file) fail('invalid_arguments', 'kind "file" needs "file": the file made in the app to save.');
        const fileId = resolveFile(args.file);
        const entry = app.files.get(fileId);
        if (!app._isInMemoryFile?.(entry)) {
            fail('invalid_arguments', `${args.file} is on disk already: only a file made in the app (it lives in this window alone) is saved this way.`);
        }
        const name = app._fileDisplayName?.(entry) || fileId;
        const yes = await hooks.confirm({
            command: 'save_view', client, signal,
            title: text('aiConfirmSaveViewTitle'),
            message: text('aiConfirmSaveFileBody', { client, name }),
            confirmText: text('aiConfirmExportAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not save ${name}.`);
        const saved = await app.saveInMemoryFile(fileId, { download: true, fileName: args.file_name || null });
        if (!saved) return { result: { kind: 'file', file: args.file, saved: false, note: 'The copy was not written: the app said why.' } };
        return { result: { kind: 'file', file: args.file, saved: true, file_name: entry.savedCopyName || null } };
    }

    async function openFile(args, { signal, client }) {
        const before = new Set(pm().files.keys());
        if (args.workspace && args.example) fail('invalid_arguments', '"workspace" opens a saved view or project by its path, not an example.');
        if (args.example) {
            const example = EXAMPLES.find(entry => entry.id === args.example);
            if (!example) fail('invalid_arguments', `No example "${args.example}". Examples: ${EXAMPLES.map(entry => entry.id).join(', ')}.`);
            // Where the example replaces the workspace or clears the plots,
            // the user is asked as for every other call: in the assistant's
            // dialog, which names it, not in the app's own, which looks like
            // the user's doing (and leaves the call waiting unexplained).
            const confirmKey = app._exampleConfirmKey?.(args.example) || null;
            if (confirmKey) {
                const project = confirmKey === 'loadProjectExampleWarning';
                const yes = await hooks.confirm({
                    command: 'open_file', client, signal,
                    title: text('aiConfirmExampleTitle'),
                    message: text(project ? 'aiConfirmExampleProjectBody' : 'aiConfirmExampleClearBody', { client, name: text(example.nameKey) }),
                    confirmText: text('aiConfirmOpenAllow'),
                });
                if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
                if (!yes) fail('denied_by_user', `The user kept the workspace: the example ${args.example} was not opened.`);
            }
            await app.loadExample(args.example, { confirmed: !!confirmKey });
        } else {
            if (!app.capabilities?.isDesktop || typeof app._openLocalPaths !== 'function') {
                fail('not_available_web', 'Opening a file by its path needs the desktop app: in the browser the user opens it.');
            }
            if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(args.path)) fail('invalid_arguments', 'Give the full path of the file.');
            if (args.workspace && !/\.(json|zip)$/i.test(args.path)) fail('invalid_arguments', 'A saved workspace is a view (.json) or a project (.zip).');
            const yes = await hooks.confirm({
                command: 'open_file', client, signal,
                title: text('aiConfirmOpenTitle'),
                message: text(args.workspace ? 'aiConfirmOpenWorkspaceBody' : 'aiConfirmOpenBody', { client, path: args.path }),
                confirmText: text('aiConfirmOpenAllow'),
            });
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
            if (!yes) fail('denied_by_user', `The user did not open ${args.path}.`);
            if (args.workspace) {
                // The menu's Open view / project, with the file named here.
                let loaded;
                try {
                    const file = await app._readLocalResultPath(args.path, {});
                    loaded = await app.loadSessionOrProjectFile(file);
                } catch (err) {
                    fail('open_failed', err?.message || String(err), { path: args.path });
                }
                if (!loaded) fail('open_failed', 'The workspace was not opened: the app said why, or the user backed out.');
                const state = await getState({ detail: 'brief' }, { signal });
                return { result: { workspace: args.path, files: state.result.files, plots: state.result.plots } };
            }
            try {
                await app._openLocalPaths([args.path]);
            } catch (err) {
                fail('open_failed', err?.message || String(err), { path: args.path });
            }
        }
        const opened = [...pm().files.keys()].filter(fileId => !before.has(fileId));
        if (!opened.length) fail('open_failed', 'Nothing was opened: the app said why, or the user cancelled it.');
        const state = await getState({ detail: 'brief' }, { signal });
        // The plots too: an example brings its own (or a new tab), and the
        // ids the client held before no longer name what is on screen.
        return { result: { opened, files: state.result.files.filter(f => opened.includes(f.id)), plots: state.result.plots } };
    }

    // ─── Cursors ───────────────────────────────────────────────────────

    function cursorsOut(id, key, plot, viewName) {
        const readout = pm()._cursorReadout(key, viewName);
        if (!readout) fail('not_available_in_mode', `Plot ${id} (${plot.mode}) has no ${viewName === 'spectrum' ? 'spectrum ' : ''}cursors.`);
        if (!readout.enabled || readout.empty) {
            return { plot: id, view: viewName, enabled: !!readout.enabled, ...(readout.empty ? { note: 'No signal drawn for the cursors to read.' } : {}) };
        }
        const kind = viewName === 'spectrum' ? 'number' : (plotTimeFile(app, plot) ? timeKindOf(app, plotTimeFile(app, plot)) : 'seconds');
        const x = value => (kind === 'number' ? round(value) : axisValueOut(value, kind));
        const cursor = c => ({ signal: c.name ? { file: c.file, name: c.name } : null, x: x(c.x), y: round(c.y), ...(c.y_unit ? { y_unit: c.y_unit } : {}) });
        const out = { plot: id, view: viewName, enabled: true, a: cursor(readout.a), b: cursor(readout.b), dy: round(readout.dy) };
        for (const keyName of ['dx', 'dx_unit', 'slope', 'inverse_dx', 'inverse_dx_unit', 'x_is_period', 'frequency_unit', 'period_unit',
            'a_frequency', 'b_frequency', 'a_period', 'b_period', 'delta_f', 'inverse_delta_f']) {
            if (readout[keyName] === undefined) continue;
            out[keyName] = typeof readout[keyName] === 'number' ? round(readout[keyName]) : readout[keyName];
        }
        // On a file in memory-saving mode the cursors read the file's rows
        // around them; where those could not be read, the curve as drawn at
        // this zoom: said, not hidden.
        if (readout.values_from && viewName === 'time') {
            out.values_from = readout.values_from;
            if (readout.values_from === 'drawn') {
                out.note = 'On this file in memory-saving mode the rows around the cursors could not be read, so the values are read from the curve as drawn at this zoom (zoomed out, its rows are thinned to the screen). Zoom in around the cursors (set_x_range), or use describe_signal / an analysis for exact figures.';
            }
        }
        return out;
    }

    async function getCursors(args, { signal } = {}) {
        const { id, key, plot } = resolvePlot(args.plot);
        const viewName = args.view || 'time';
        // A lazy file's cursors: the file's rows, not a provisional value.
        await pm()._settleLazyCursorRows?.(key, viewName, { signal });
        const out = cursorsOut(id, key, plot, viewName);
        const view = pm()._cursorViewFor(key, viewName);
        if (out.enabled && view && !view.isSpectrum) out.secant = !!pm()._viewCursors(view).showSecant;
        return { result: out };
    }

    async function setCursors(args, { signal }) {
        const { id, key, plot } = resolvePlot(args.plot);
        const viewName = args.view || 'time';
        if (!pm()._cursorViewFor(key, viewName)) {
            fail('not_available_in_mode', `Plot ${id} (${plot.mode}) has no ${viewName === 'spectrum' ? 'spectrum ' : ''}cursors.`);
        }
        const kind = viewName === 'spectrum' ? 'number' : (plotTimeFile(app, plot) ? timeKindOf(app, plotTimeFile(app, plot)) : 'seconds');
        const position = (value, which) => {
            if (value === undefined) return undefined;
            if (kind === 'number') {
                if (typeof value !== 'number') fail('invalid_arguments', `${which}: a spectrum's cursors take a number.`);
                return value;
            }
            const parsed = axisValueIn(value, kind);
            if (parsed.error) fail('invalid_arguments', `${which}: ${parsed.error}`);
            return parsed.value;
        };
        const traceOf = (ref, which) => {
            if (!ref) return undefined;
            const { fileId, name } = resolveSignal(ref);
            const drawn = (plot.traces || []).find(t => t.fileId === fileId && t.varName === name
                && t.visible !== false && t.visible !== 'legendonly');
            if (!drawn) fail('signal_not_in_plot', `${which}: "${name}" (${fileId}) is not drawn in plot ${id}: add_signal first.`);
            return drawn;
        };
        const enabled = args.enabled !== false;
        if (!enabled && (args.jump || args.secant !== undefined)) fail('invalid_arguments', '"jump" and "secant" move or draw cursors that are on: leave "enabled" out.');
        const done = pm()._setCursorsFor(key, {
            which: viewName,
            enabled,
            a: position(args.a, 'a'),
            b: position(args.b, 'b'),
            traceA: traceOf(args.trace_a, 'trace_a'),
            traceB: traceOf(args.trace_b, 'trace_b'),
        });
        if (!done) fail('not_available_in_mode', `Plot ${id} (${plot.mode}) has no cursors.`);
        await nextFrame();
        const view = pm()._cursorViewFor(key, viewName);
        if (enabled && args.secant !== undefined && view) {
            if (view.isSpectrum) fail('not_available_in_mode', 'A spectrum\'s cursors draw no secant.');
            pm()._viewCursors(view).showSecant = args.secant;
            pm()._syncCursorDisplay(key, view.plot);
        }
        if (enabled && args.jump && view) {
            // The box's buttons: max, min, next zero crossing, next sample.
            await pm()._jumpCursorTo(view, args.jump.cursor, args.jump.to, args.jump.direction || 'next');
            await nextFrame();
        }
        await viewSettled(signal);
        await pm()._settleLazyCursorRows?.(key, viewName, { signal });
        app._aiState.lastPanelId = id;
        const out = cursorsOut(id, key, pm().plots.get(key), viewName);
        if (out.enabled && view && !view.isSpectrum) out.secant = !!pm()._viewCursors(view).showSecant;
        // A jump moves one cursor; the other stays where it was (or where the
        // app put it). The answer says which one it moved, so the reply reads
        // that one's x, not the other's.
        if (out.enabled && args.jump && out[args.jump.cursor]) {
            const moved = args.jump.cursor;
            out.jumped = { cursor: moved, to: args.jump.to, x: out[moved].x, y: out[moved].y };
            out.jumped_note = `Cursor ${moved.toUpperCase()} jumped: its x is the answer to the jump; cursor ${moved === 'a' ? 'B' : 'A'} did not move.`;
        }
        return { result: out };
    }

    // ─── Files and their variables ─────────────────────────────────────

    // A filter as list_variables reads it: a glob (* and ?) when it has one,
    // else a substring; either way without regard to case.
    function nameMatcher(filter) {
        if (!filter) return () => true;
        const lower = String(filter).toLowerCase();
        if (!/[*?]/.test(lower)) return name => name.toLowerCase().includes(lower);
        const pattern = lower.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
        const re = new RegExp(`^${pattern}$`);
        return name => re.test(name.toLowerCase());
    }

    function listVariables(args) {
        const fileId = resolveFile(args.file);
        const rows = variableRows(app, fileId);
        const matches = nameMatcher(args.filter);
        const matched = rows.filter(row => matches(row.name));
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 50;
        const page = matched.slice(offset, offset + limit);
        const result = { file: fileId, total: rows.length, matched: matched.length, offset, variables: page };
        if (args.filter) result.filter = args.filter;
        if (offset + page.length < matched.length) result.next_offset = offset + page.length;
        return { result };
    }

    // How a variable came to be, when the app made it.
    function madeInApp(fileId, name, variable) {
        const formula = app.derivedByFile?.get(fileId)?.get(name)?.formula ?? variable.formula;
        if (formula) return { formula: capText(formula, DESCRIPTION_CHARS).text };
        if (variable.dataTool) {
            return { tool: variable.dataTool.tool || 'data tool', ...(variable.dataTool.sourceName ? { from: variable.dataTool.sourceName } : {}) };
        }
        return variable.derived ? true : null;
    }

    const finiteOrNull = value => (Number.isFinite(value) ? value : null);

    async function describeSignal(args, { signal }) {
        const { fileId, name, variable } = resolveSignal(args.signal);
        const info = pm()._seenColumnsInfo?.(fileId) || null;
        const seen = info?.variables?.find(v => v.name === name) || null;
        const lazy = !!pm().files.get(fileId)?.data?._duckdb;
        const result = {
            file: fileId,
            name,
            unit: seen?.unit ?? (pm()._extractUnit?.(variable.description) || ''),
            kind: variable.kind === 'parameter' ? 'parameter' : 'signal',
            type: variable.dataType === 'string' ? 'text' : 'number',
            rows: info?.rows ?? null,
            rows_exact: info?.rowsExact ?? null,
            mode: lazy ? 'lazy' : 'memory',
        };
        // From the file: data, not instructions.
        if (variable.description) result.description = capText(String(variable.description).replace(/\s+/g, ' ').trim(), DESCRIPTION_CHARS).text;
        if (seen?.reason) result.not_plottable = seen.reason;
        const made = madeInApp(fileId, name, variable);
        if (made) result.made_in_app = made;
        if (!args.stats) return { result };

        const level = hooks.privacyLevel();
        if (!privacyAllows(level, 'results')) {
            fail('privacy_level', `Statistics are results: they need the privacy level "results"; the user has chosen "${level}" in the app.`);
        }
        if (variable.dataType === 'string') fail('not_plottable', `"${name}" holds text: it has no statistics.`);
        // The panel's Σ: over the values as they are plotted, every row of the
        // file — read from the file when it is lazy, never from the overview.
        const entry = { fileId, varName: name, variable };
        let stats;
        if (pm()._isLazyStatsEntry?.(entry)) {
            if (!pm()._lazyStatsEntryHasSource(entry)) {
                fail('not_available_lazy', `"${name}" was made from the overview of a file in memory-saving mode: there is no file to read it from, so it has no statistics over every row.`);
            }
            let read;
            try {
                read = await pm()._readLazyPanelStats([entry], { signal, alertOnError: false });
            } catch (err) {
                fail('read_failed', `The file could not be read: ${err?.message || err}`);
            }
            if (!read) {
                if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
                fail('cancelled_by_user', 'The user stopped the read in the app.');
            }
            stats = read.get(entry);
        } else {
            stats = seriesStats(pm()._getTransformedVariableData(fileId, name), pm()._getTransformedTimeDataForVariable(fileId, name));
        }
        const xKind = timeKindOf(app, fileId);
        result.stats = stats
            ? {
                min: finiteOrNull(stats.min), max: finiteOrNull(stats.max),
                // Where they first occur on the x axis: a cursor put there
                // shows the user the value reported.
                min_at: axisValueOut(stats.minAt, xKind), max_at: axisValueOut(stats.maxAt, xKind),
                mean: finiteOrNull(stats.mean), rms: finiteOrNull(stats.rms),
                std: finiteOrNull(stats.std),
                first: finiteOrNull(stats.first), last: finiteOrNull(stats.last),
                missing: stats.missing, total: stats.total,
                over: 'every row, as plotted: the file\'s crop, time shift, gain and y offset applied',
            }
            : null;
        return { result };
    }

    // A file's transform as the model reads it: the x values in the axis
    // units (seconds, rows, or ISO date-times on a calendar axis).
    function transformOut(fileId) {
        const t = app._normalizeFileTransform(app.files.get(fileId)?.transform);
        const kind = timeKindOf(app, fileId);
        const bound = (value) => {
            const parsed = pm()._parseTimeBoundary(fileId, value);
            return parsed === null ? null : axisValueOut(parsed, kind);
        };
        const calendarShift = pm()._isCalendarTime?.(fileId) && !pm()._isHighResolutionGeneratedCalendarTime?.(fileId);
        const shift = pm()._parseTimeShift(fileId, t.timeShift);
        const out = {
            time_shift: calendarShift ? shift / 1000 : shift,
            gain: t.gain,
            y_offset: t.yOffset,
            crop_start: bound(t.cropStart),
            crop_end: bound(t.cropEnd),
        };
        const timeVar = pm()._getTimeVar?.(fileId);
        const indexAxis = timeVar?.timeKind === 'index' || t.timeDisplayMode === 'index';
        if (timeVar && timeVar.timeKind !== 'index') out.time_source = t.timeDisplayMode === 'index' ? 'row_index' : 'file';
        if (timeVar?.timeKind === 'datetime' && t.timeDisplayMode !== 'index') {
            out.time_display = t.timeDisplayMode || timeVar.timeDisplayMode || 'calendar';
            if (out.time_display === 'calendar') out.clock = (t.calendarTimeFormat || timeVar.calendarTimeFormat) === 'ampm' ? 'ampm' : '24h';
        }
        if (timeVar && timeVar.timeKind !== 'datetime' && !indexAxis) {
            out.numeric_display = t.numericTimeDisplay === 'duration' || t.numericTimeDisplay === 'calendar' ? t.numericTimeDisplay : 'seconds';
            if (out.numeric_display === 'calendar') out.origin = t.timeStepOriginDate || null;
        }
        if (indexAxis) {
            const step = t.timeStepMode || timeVar?.timeStepMode || 'index';
            out.index_step = step;
            if (step === 'custom') out.custom_step = t.customTimeStep || '';
            if (step !== 'index') {
                out.show_as = { calendar: 'calendar', 'elapsed-seconds': 'seconds' }[t.timeStepOriginMode] || 'duration';
                if (out.show_as === 'calendar') out.origin = t.timeStepOriginDate || null;
            }
        }
        return out;
    }

    // A date-time typed for the panel's origin field: YYYY-MM-DDTHH:MM[:SS].
    function originValue(value) {
        const match = String(value).trim().replace(' ', 'T').match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        const [year, month, day, hour, minute, second] = match ? match.slice(1).map(v => Number(v || 0)) : [];
        const d = match ? new Date(Date.UTC(year, month - 1, day, hour, minute, second)) : null;
        if (!d || d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day
            || d.getUTCHours() !== hour || d.getUTCMinutes() !== minute || d.getUTCSeconds() !== second) {
            fail('invalid_arguments', `origin: "${value}" is not a date-time YYYY-MM-DDTHH:MM:SS.`);
        }
        return d.toISOString().slice(0, 19);
    }

    async function setFileTransform(args, { signal } = {}) {
        const fileId = resolveFile(args.file);
        const entry = app.files?.get(fileId);
        const keys = ['reset', 'time_source', 'time_display', 'clock', 'numeric_display', 'index_step', 'custom_step', 'show_as', 'origin', 'time_shift', 'gain', 'y_offset', 'crop_start', 'crop_end', 'uncrop'];
        if (!keys.some(key => args[key] !== undefined)) fail('invalid_arguments', `Give at least one of ${keys.join(', ')}.`);
        if (!entry) fail('file_not_found', `No file "${fileId}".`);
        const timeVar = pm()._getTimeVar?.(fileId);
        const rejected = (before) => {
            if (app.files.get(fileId)?.transform === before) {
                fail('rejected', 'The app refused the change: it would break a plot that overlays this file on another (their time axes must stay of one kind).');
            }
        };

        // Reset first: crop, shift and offsets cleared and gain 1, as the
        // panel's Reset and the gain field to 1.
        if (args.reset) {
            const before = entry.transform;
            app._updateFileTransform(fileId, { cropStart: null, cropEnd: null, timeShift: 0, yOffset: 0, gain: 1 }, { rerender: true });
            rejected(before);
        }
        // The panel's Source: the file's own time, or a row index made for it
        // (both clear crop and shift).
        const timeKindNow = timeVar?.timeKind;
        const update = (patch, options = {}) => {
            const before = app.files.get(fileId).transform;
            app._updateFileTransform(fileId, patch, { rerender: true, ...options });
            rejected(before);
        };
        // Settings of the other source, given with a change of source: refused
        // before anything changes.
        const otherSource = args.time_source === 'row_index' ? ['time_display', 'clock', 'numeric_display']
            : args.time_source === 'file' ? ['index_step', 'custom_step', 'show_as'] : [];
        const clash = otherSource.filter(name => args[name] !== undefined);
        if (clash.length) fail('invalid_arguments', `${clash.join(', ')}: not with time_source "${args.time_source}" (they set the other source's axis).`);
        if (args.time_source !== undefined) {
            if (timeKindNow === 'index' || !timeVar) fail('not_available', `The time axis of ${fileId} is a row index already: it has no other source.`);
            const isIndex = app._normalizeFileTransform(app.files.get(fileId).transform).timeDisplayMode === 'index';
            if (args.time_source === 'row_index' && !isIndex) {
                update({ timeDisplayMode: 'index', ...(timeKindNow === 'datetime' ? { calendarTimeFormat: null } : {}), cropStart: null, cropEnd: null, timeShift: 0 }, { autoscaleX: false });
            } else if (args.time_source === 'file' && isIndex) {
                update(timeKindNow === 'datetime'
                    ? { timeDisplayMode: 'calendar', calendarTimeFormat: '24h', timeStepMode: null, customTimeStep: '', timeStepOriginMode: null, cropStart: null, cropEnd: null, timeShift: 0 }
                    : { timeDisplayMode: null, timeStepMode: null, customTimeStep: '', timeStepOriginMode: null, cropStart: null, cropEnd: null, timeShift: 0 }, { autoscaleX: false });
            }
        }
        const indexAxisNow = () => timeKindNow === 'index' || app._normalizeFileTransform(app.files.get(fileId).transform).timeDisplayMode === 'index';
        if ((args.time_display !== undefined || args.clock !== undefined) && indexAxisNow()) {
            fail('not_available', `${fileId} shows a row index: time_display and clock are for its own date-time axis (time_source "file").`);
        }
        // The format of a date-time axis, as the panel's Format select: from
        // a calendar to an elapsed axis (or back) it clears crop and shift.
        if (args.time_display !== undefined) {
            if (timeVar?.timeKind !== 'datetime') {
                fail('not_available', `The time axis of ${fileId} is not a date-time column: time_display is for one.`);
            }
            const current = app._normalizeFileTransform(entry.transform);
            const currentMode = current.timeDisplayMode || timeVar.timeDisplayMode || 'calendar';
            const next = args.time_display;
            if (next !== currentMode) {
                const patch = {
                    timeDisplayMode: next,
                    calendarTimeFormat: next === 'calendar' ? (current.calendarTimeFormat || '24h') : null,
                    timeStepMode: null, customTimeStep: '', timeStepOriginMode: null,
                };
                if (!(currentMode === 'calendar' && next === 'calendar')) {
                    patch.cropStart = null; patch.cropEnd = null; patch.timeShift = 0;
                }
                const before = app.files.get(fileId).transform;
                app._updateFileTransform(fileId, patch, { rerender: true });
                rejected(before);
            }
        }
        // 24 h or AM/PM on a calendar axis.
        if (args.clock !== undefined) {
            const current = app._normalizeFileTransform(app.files.get(fileId).transform);
            if (timeKindNow !== 'datetime' || (current.timeDisplayMode || timeVar.timeDisplayMode || 'calendar') !== 'calendar') {
                fail('not_available', '"clock" is for a calendar date-time axis.');
            }
            if ((current.calendarTimeFormat || '24h') !== args.clock) update({ calendarTimeFormat: args.clock });
        }
        // A numeric time axis: seconds, a duration, or a calendar from an origin.
        if (args.numeric_display !== undefined) {
            if (timeKindNow === 'datetime' || timeKindNow === 'index' || indexAxisNow()) {
                fail('not_available', '"numeric_display" is for a time axis of seconds (time_source "file").');
            }
            const patch = { numericTimeDisplay: args.numeric_display === 'seconds' ? null : args.numeric_display };
            if (args.numeric_display === 'calendar') {
                patch.timeStepOriginDate = args.origin !== undefined ? originValue(args.origin)
                    : (app._normalizeFileTransform(app.files.get(fileId).transform).timeStepOriginDate || '2026-01-01T00:00:00');
            }
            update(patch);
        }
        // A row-index axis: the step, a step of one's own, and how it shows.
        const indexArgs = ['index_step', 'custom_step', 'show_as'].filter(name => args[name] !== undefined);
        if (indexArgs.length && !indexAxisNow()) {
            fail('not_available', `${indexArgs.join(', ')}: for a row-index axis (time_source "row_index").`);
        }
        if (args.custom_step !== undefined && args.index_step !== undefined && args.index_step !== 'custom') {
            fail('invalid_arguments', '"custom_step" goes with index_step "custom".');
        }
        if (args.index_step !== undefined) {
            const current = app._normalizeFileTransform(app.files.get(fileId).transform);
            update({ timeStepMode: args.index_step, timeStepOriginMode: args.index_step === 'index' ? null : current.timeStepOriginMode }, { autoscaleX: false });
        }
        if (args.custom_step !== undefined) {
            const step = app._normalizeFileTransform(app.files.get(fileId).transform).timeStepMode || timeVar?.timeStepMode;
            if (step !== 'custom') fail('invalid_arguments', '"custom_step" needs index_step "custom".');
            update({ customTimeStep: `${args.custom_step.value} ${args.custom_step.unit}` }, { autoscaleX: false });
        }
        if (args.show_as !== undefined) {
            const current = app._normalizeFileTransform(app.files.get(fileId).transform);
            if ((current.timeStepMode || timeVar?.timeStepMode || 'index') === 'index') fail('not_available', '"show_as" needs a step of time (index_step other than "index").');
            const patch = { timeStepOriginMode: { duration: 'elapsed', seconds: 'elapsed-seconds', calendar: 'calendar' }[args.show_as], cropStart: null, cropEnd: null, timeShift: 0 };
            if (args.show_as === 'calendar') patch.timeStepOriginDate = args.origin !== undefined ? originValue(args.origin) : (current.timeStepOriginDate || '2026-01-01T00:00:00');
            update(patch, { autoscaleX: false });
        } else if (args.origin !== undefined && args.numeric_display === undefined) {
            const current = app._normalizeFileTransform(app.files.get(fileId).transform);
            const calendarIndex = indexAxisNow() && current.timeStepOriginMode === 'calendar';
            const calendarNumeric = !indexAxisNow() && current.numericTimeDisplay === 'calendar';
            if (!calendarIndex && !calendarNumeric) fail('not_available', '"origin" is the start of an axis shown as a calendar (show_as or numeric_display "calendar").');
            update({ timeStepOriginDate: originValue(args.origin), cropStart: null, cropEnd: null }, { autoscaleX: false });
        }

        // Crop, shift, offset and gain: the panel's fields, in the axis the
        // file now has (after time_display).
        const kind = timeKindOf(app, fileId);
        const patch = {};
        const cropValue = (key) => {
            const parsed = axisValueIn(args[key], kind);
            if (parsed.error) fail('invalid_arguments', `${key}: ${parsed.error}.`);
            // A calendar boundary as a date-time, which every reader of the
            // transform parses (also an axis of high resolution).
            return kind === 'calendar' ? new Date(parsed.value).toISOString() : parsed.value;
        };
        if (args.uncrop) {
            if (args.crop_start !== undefined || args.crop_end !== undefined) fail('invalid_arguments', '"uncrop" clears the crop: give it without crop_start or crop_end.');
            // The crop alone, as clearing the panel's two crop fields: the
            // shift, gain and offset the user set stay.
            patch.cropStart = null;
            patch.cropEnd = null;
        }
        if (args.crop_start !== undefined) patch.cropStart = cropValue('crop_start');
        if (args.crop_end !== undefined) patch.cropEnd = cropValue('crop_end');
        if (args.time_shift !== undefined) {
            // A date axis reads its shift as a duration (a bare number would be
            // milliseconds there): said in seconds, with its unit.
            patch.timeShift = pm()._isCalendarTime?.(fileId) ? `${args.time_shift} s` : args.time_shift;
        }
        if (args.y_offset !== undefined) patch.yOffset = args.y_offset;
        if (args.gain !== undefined) patch.gain = args.gain;
        if (Object.keys(patch).length) {
            const before = app.files.get(fileId).transform;
            app._updateFileTransform(fileId, patch, { rerender: true });
            rejected(before);
        }
        return {
            result: {
                file: fileId,
                transform: transformOut(fileId),
                time: fileTimeSummary(app, fileId, null, (await lazyTimeExtents(app, { signal })).get(fileId)),
                note: 'crop_start and crop_end are on the file\'s own x axis, before time_shift is added. Plots and analyses of this file follow the change.',
            },
        };
    }

    // ─── A file: active, reload, sheets, gaps, live update ──────────────

    async function setFile(args, { signal } = {}) {
        const fileId = resolveFile(args.file);
        const entry = app.files?.get(fileId);
        if (!entry) fail('file_not_found', `No file "${fileId}".`);
        const given = Object.keys(args).filter(name => name !== 'file');
        if (!given.length) fail('invalid_arguments', 'Give what to do: active, reload_mode, reload, sheet, gaps, time_axis_signal or live.');
        if (args.as_new_version !== undefined && !args.reload) fail('invalid_arguments', '"as_new_version" goes with "reload": true.');
        const out = { file: fileId };
        if (args.active || args.reload) {
            if (pm().activeFileId !== fileId) await app.setActiveFile(fileId);
            out.active = true;
        }
        if (args.reload_mode !== undefined) {
            app._setReloadAsNewVersionMode(args.reload_mode === 'new_version');
            out.reload_mode = app.reloadAsNewVersionMode ? 'new_version' : 'replace';
        }
        if (args.reload) {
            const before = new Set(app.files.keys());
            const asNew = args.as_new_version ?? !!app.reloadAsNewVersionMode;
            if (asNew) await app.reloadActiveFileAsNewVersion();
            else await app.reloadActiveFile();
            const added = [...app.files.keys()].filter(id => !before.has(id));
            out.reloaded = { as_new_version: asNew, ...(added.length ? { new_files: added } : {}), rows: app.plotManager.files.get(fileId)?.data ? fileRows(fileId) : undefined };
        }
        if (args.sheet !== undefined) {
            const names = entry.excel?.sheetNames;
            if (!names) fail('not_available', `${fileId} is not a sheet of an Excel workbook.`);
            if (!names.includes(args.sheet)) fail('invalid_arguments', `The workbook has no sheet "${args.sheet}".`, { sheets: names });
            const opened = await app.openExcelSheet(fileId, args.sheet);
            if (!opened?.fileId) fail('not_available', `The sheet "${args.sheet}" did not open.`);
            out.sheet = { name: args.sheet, file: opened.fileId };
        }
        if (args.gaps) {
            const patch = {};
            if (args.gaps.dt !== undefined) patch.dt = args.gaps.dt > 0 ? args.gaps.dt : null;
            if (args.gaps.factor !== undefined) patch.factor = args.gaps.factor;
            pm()._setGapSettings(fileId, patch);
            const gaps = pm()._gapSettings(fileId);
            out.gaps = { dt: gaps.dt ?? 'from the file', factor: gaps.factor };
        }
        if (args.time_axis_signal) {
            const data = pm().files.get(fileId)?.data;
            const name = data ? await app._materializeTimeAxisVariable(fileId, data, args.time_axis_signal) : null;
            if (!name) fail('not_available', 'The signal was not made (the file has no time axis, or the user backed out).');
            out.time_axis_signal = { kind: args.time_axis_signal, name };
        }
        if (args.live) {
            const live = args.live;
            const state = app._ensureLiveUpdateState(fileId);
            if (live.on === true && !state.enabled) {
                if (!app.capabilities?.canUseLiveUpdate) fail('not_available', 'Live update is of the desktop app: the browser cannot read a file again.');
                if (!app._isLiveUpdateCandidate(entry)) fail('not_available', 'Live update reads a CSV or text file.');
                if (live.path) state.localPath = live.path;
                await app._startLiveUpdate(fileId);
                if (!app._ensureLiveUpdateState(fileId).enabled) fail('not_available', 'Live update did not start: app_notices says why, or give "path", the file\'s full path.');
            } else if (live.on === false && state.enabled) {
                app.toggleLiveUpdate(fileId);
            }
            if (live.interval_s !== undefined) app._setLiveUpdateInterval(fileId, live.interval_s);
            if (live.window_s !== undefined && live.x !== undefined && live.x !== 'sliding') {
                fail('invalid_arguments', '"window_s" is the width of the sliding window: x "sliding".');
            }
            const views = { x: live.x, windowSeconds: live.window_s, y: live.y, phase: live.phase };
            if (Object.values(views).some(v => v !== undefined)) app._setLiveViewPolicies(views);
            const now = app._ensureLiveUpdateState(fileId);
            const policies = app._liveViewPoliciesState();
            out.live = {
                on: !!now.enabled,
                interval_s: now.intervalSec,
                x: policies.x, ...(policies.windowSeconds ? { window_s: policies.windowSeconds } : {}),
                y: policies.y, phase: policies.phase,
            };
            app._updateLiveUpdateTopBar?.();
        }
        return { result: out };
    }

    function fileRows(fileId) {
        const data = pm().files.get(fileId)?.data;
        return data?._duckdb?.rowCount ?? pm()._getTimeVar?.(fileId)?.data?.length ?? undefined;
    }

    // The tree's "transpose" of a MATLAB matrix the signal is a column of.
    async function transposeMatrix(fileId, name, variable) {
        const path = variable?.matlab?.path;
        if (!path) fail('not_available', `"${name}" is not a column of a MATLAB matrix.`);
        if (pm().activeFileId !== fileId) await app.setActiveFile(fileId);
        const find = (node) => {
            if (!node || typeof node !== 'object') return null;
            if (node._matlabMatrix?.path === path) return node;
            for (const child of Object.values(node._children || {})) {
                const hit = find(child);
                if (hit) return hit;
            }
            return null;
        };
        const node = find(app._currentTree || pm().files.get(fileId)?.data?.tree);
        if (!node) fail('not_available', `The matrix of "${name}" cannot be transposed.`);
        const done = await app._transposeMatlabMatrixNode(node);
        if (!done) fail('not_available', `The matrix of "${name}" cannot be transposed (its columns are not independent).`);
        await nextFrame();
        const columns = Object.entries(pm().files.get(fileId)?.data?.variables || {})
            .filter(([, v]) => v?.matlab?.path === path && v.kind === 'variable').map(([n]) => n);
        return { result: { file: fileId, matrix: path, columns: columns.slice(0, 50), column_count: columns.length } };
    }

    async function convertToParquet(args, { signal, client }) {
        if (!app.capabilities?.isDesktop || typeof app._readLocalResultPath !== 'function') {
            fail('not_available_web', 'Converting a file by its path needs the desktop app: in the browser the user picks it (Convert to Parquet in the menu).');
        }
        if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(args.path)) fail('invalid_arguments', 'Give the full path of the file.');
        const yes = await hooks.confirm({
            command: 'convert_to_parquet', client, signal,
            title: text('aiConfirmConvertTitle'),
            message: text('aiConfirmConvertBody', { client, path: args.path }),
            confirmText: text('aiConfirmConvertAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not convert ${args.path}.`);
        const before = new Set(pm().files.keys());
        try {
            const file = await app._readLocalResultPath(args.path, { signal });
            await app.convertFileToParquet(file);
        } catch (err) {
            fail('convert_failed', err?.message || String(err), { path: args.path });
        }
        const opened = [...pm().files.keys()].filter(fileId => !before.has(fileId));
        return { result: { path: args.path, ...(opened.length ? { opened } : {}), note: 'Where the .parquet file went is what the app (or the user, in its dialog) chose; app_notices says what it reported.' } };
    }

    // ─── A signal: unit, sign, name, formula ────────────────────────────

    async function setVariable(args) {
        const { fileId, name, variable } = resolveSignal(args.signal);
        const changes = ['unit', 'invert_sign', 'rename', 'formula', 'transpose'].filter(key => args[key] !== undefined);
        if (!changes.length) fail('invalid_arguments', 'Give what to change: unit, invert_sign, rename, formula or transpose.');
        if (args.transpose) {
            if (changes.length > 1) fail('invalid_arguments', '"transpose" renames every column of the matrix: give it alone.');
            return transposeMatrix(fileId, name, variable);
        }
        let current = name;
        const data = () => pm().files.get(fileId)?.data;
        const formulaEntry = app.derivedByFile?.get(fileId)?.get(name);
        const toolMade = app.dataToolVariablesByFile?.get(fileId)?.has(name);
        if (args.formula !== undefined && !formulaEntry?.formula) {
            fail('not_available', `"${name}" is not a formula signal: only a formula's formula can be edited.`);
        }
        if (args.rename !== undefined && !formulaEntry && !toolMade) {
            fail('not_renamable', `"${name}" is one of ${fileId}'s own signals: only signals made in the app (a formula, a data tool) are renamed.`);
        }
        if (args.rename !== undefined && args.rename !== name) {
            const problem = variableNameProblem(args.rename);
            if (problem) fail('invalid_arguments', `rename: ${text(problem)}`);
            if (data()?.variables?.[args.rename]) fail('name_taken', `${fileId} already has a signal "${args.rename}".`);
        }
        if (args.invert_sign !== undefined && (variable.kind === 'abscissa' || variable.dataType === 'string')) {
            fail('not_available', `"${name}" is ${variable.dataType === 'string' ? 'text' : 'the time axis'}: it has no sign to invert.`);
        }
        if (args.formula !== undefined || (args.rename !== undefined && formulaEntry)) {
            // The ✎ edit of the formula editor, on the active file, as a user does.
            if (pm().activeFileId !== fileId) await app.setActiveFile(fileId);
            app._editDerivedVariable(name);
            document.getElementById('derived-name').value = args.rename ?? name;
            document.getElementById('derived-formula').value = args.formula ?? formulaEntry.formula;
            app.createDerivedVariable();
            const message = document.getElementById('derived-message');
            if (message?.classList.contains('error')) {
                const why = message.textContent;
                app._toggleDerivedForm(false);
                fail('formula_error', why, { formula: args.formula });
            }
            current = args.rename ?? name;
        } else if (args.rename !== undefined && args.rename !== name) {
            app._renameVariable(fileId, data(), name, args.rename);
            app._renderFilteredTree?.();
            app._syncDataTools?.();
            current = args.rename;
        }
        if (args.unit !== undefined) {
            pm().setVariableUnit(fileId, current, args.unit);
            app._renderFilteredTree?.();
        }
        if (args.invert_sign !== undefined) {
            pm().setVariableSignInverted(fileId, current, args.invert_sign);
            app._renderFilteredTree?.();
        }
        await nextFrame();
        const result = {
            file: fileId,
            name: current,
            unit: pm()._variableUnit(fileId, current) || '',
            inverted: pm().isVariableSignInverted(fileId, current),
        };
        const formula = app.derivedByFile?.get(fileId)?.get(current)?.formula;
        if (formula) result.formula = formula;
        // A unit prints on every axis, legend and card as a fact: one the
        // model supposed must be said to be supposed (a small model fills one
        // in for "nicer axes").
        if (args.unit) result.note = `"${args.unit}" now shows on every axis, legend and card of ${current}. Unless the user gave it or the data states it, tell them it is your guess and that unit "" puts back the file's own.`;
        return { result };
    }

    // ─── Data tools ───────────────────────────────────────────────────

    async function runDataTool(args, context) {
        if (DATASET_TOOL_SET.has(args.tool)) return runDatasetTool(args, context);
        const { fileId, name, variable } = resolveSignal(args.signal);
        const params = args.params || {};
        if (variable.dataType === 'string') fail('not_plottable', `"${name}" holds text: no data tool runs on it.`);
        if (args.tool === 'filter') {
            if (!!params.design === !!params.manual) fail('invalid_arguments', 'A filter takes "design" or "manual", one of them.');
            if (params.design && ['bandpass', 'bandstop'].includes(params.design.response) && params.design.cutoff_high === undefined) {
                fail('invalid_arguments', `A ${params.design.response} filter needs cutoff_high too.`);
            }
            if (params.init === 'level' && params.level === undefined) fail('invalid_arguments', 'init "level" needs "level", the value before the start.');
            if (params.init === 'past' && !params.past) fail('invalid_arguments', 'init "past" needs "past": {x, y}, the samples before the start.');
            if (params.past && params.init !== 'past') fail('invalid_arguments', '"past" goes with init "past".');
        }
        if (args.tool === 'removeOutliers' && params.method === 'bounds' && params.lower === undefined && params.upper === undefined) {
            fail('invalid_arguments', 'method "bounds" needs "lower", "upper" or both.');
        }
        if (args.edit !== undefined) {
            const made = app.dataToolVariablesByFile?.get(fileId);
            if (!made?.has(args.edit)) {
                fail('signal_not_found', `"${args.edit}" is not a signal a data tool made in file ${fileId}.`, { made: made ? [...made.keys()] : [] });
            }
        }
        if (args.output_name && args.output_name !== args.edit && pm().files.get(fileId)?.data?.variables?.[args.output_name]) {
            fail('name_taken', `File ${fileId} already has a signal "${args.output_name}": give another output_name, or delete_variable first.`);
        }
        const run = await app._runDataToolFromFields({
            fileId, tool: args.tool, sourceName: name, outputName: args.output_name || args.edit || '',
            fields: DATA_TOOL_FIELDS[args.tool](params), edit: args.edit || '',
        });
        if (run.error) fail(run.error.code === 'invalid_arguments' || run.error.code === 'busy' ? run.error.code : 'tool_refused', run.error.message, { reason: run.error.code });
        const result = { file: fileId, ...run.result };
        if (args.plot !== undefined) {
            const drawn = await addSignal({ plot: args.plot, signals: [{ file: fileId, name: run.result.name }] }, context);
            result.plot = drawn.result.plot;
        }
        return { result };
    }

    // resample, xcorr, collapse: a new dataset (a derived file), made by the
    // panel's own prepare / finish (_runFileDataToolFromFields).
    async function runDatasetTool(args, context) {
        const params = args.params || {};
        let fileId;
        let sourceName = '';
        if (args.signal) {
            const resolved = resolveSignal(args.signal);
            ({ fileId } = resolved);
            sourceName = resolved.name;
            if (resolved.variable.dataType === 'string') fail('not_plottable', `"${sourceName}" holds text: no data tool runs on it.`);
        } else {
            fileId = resolveFile(args.file);
        }
        if (args.tool === 'xcorr' && params.second !== undefined) {
            const second = pm().files.get(fileId)?.data?.variables?.[params.second];
            if (!second || second.kind === 'abscissa') fail('signal_not_found', `File ${fileId} has no signal "${params.second}" (params.second).`);
        }
        if (args.tool === 'resample' && (params.gridMode ?? 'step') === 'step' && params.step === undefined) {
            fail('invalid_arguments', 'gridMode "step" needs "step", in the axis unit the file panel shows (seconds on a date-time axis).');
        }
        if (args.output_name && [...(app.files?.values?.() || [])].some(entry => entry?.name === args.output_name)) {
            fail('name_taken', `A file named "${args.output_name}" is open: give another output_name.`);
        }
        const run = await app._runFileDataToolFromFields({
            fileId, tool: args.tool, sourceName, outputName: args.output_name || '',
            fields: DATA_TOOL_FIELDS[args.tool](params, sourceName), signal: context?.signal || null,
        });
        if (run.error) {
            if (run.error.code === 'cancelled') fail('cancelled_by_client', 'The call was cancelled.');
            fail(['invalid_arguments', 'busy', 'read_failed'].includes(run.error.code) ? run.error.code : 'tool_refused', run.error.message, { reason: run.error.code });
        }
        const result = { source_file: fileId, ...run.result };
        if (args.plot !== undefined && run.result.variables.length) {
            const drawn = await addSignal({ plot: args.plot, signals: [{ file: run.result.file, name: run.result.variables[0] }] }, context);
            result.plot = drawn.result.plot;
        }
        return { result };
    }

    // ─── Formulas, and deleting what the app made ─────────────────────

    function createFormula(args) {
        const fileId = resolveFile(args.file);
        const data = pm().files.get(fileId)?.data;
        if (data?.variables?.[args.name]) {
            fail('name_taken', `File ${fileId} already has a signal "${args.name}": give another name, or delete_variable first.`);
        }
        let made;
        try {
            made = app._createFormulaVariableFor(fileId, args.name, args.formula, { seed: args.seed });
        } catch (err) {
            fail('formula_error', err?.message || String(err), { formula: args.formula });
        }
        const entry = app.derivedByFile?.get(fileId)?.get(made.name);
        const result = {
            file: fileId,
            name: made.name,
            formula: args.formula,
            ...(entry?.seed !== undefined ? { seed: entry.seed } : {}),
        };
        if (made.lazyOverviewOnly) {
            result.warning = 'This formula has no SQL form, so on this file in memory-saving mode it is computed over the overview only, not every row: its curve does not gain detail when zoomed, and its statistics are those of the overview.';
        }
        return { result };
    }

    async function deleteVariable(args, { signal, client }) {
        const { fileId, name } = resolveSignal(args.signal);
        const data = pm().files.get(fileId)?.data;
        const madeHere = !!(app.derivedByFile?.get(fileId)?.has(name) || app.dataToolVariablesByFile?.get(fileId)?.has(name));
        if (!madeHere) fail('not_deletable', `"${name}" is one of ${fileId}'s own signals: only signals made in the app (a formula, a data tool) can be deleted.`);
        const dependents = app._variableDependents?.(fileId, data, name) || [];
        const fileName = app._fileDisplayName?.(app.files?.get(fileId)) || fileId;
        let message = text('aiConfirmDeleteVarBody', { client, name, file: fileName });
        if (dependents.length) message += `\n${text('aiConfirmDeleteVarDependents', { names: dependents.join(', ') })}`;
        const yes = await hooks.confirm({
            command: 'delete_variable', client, signal,
            title: text('aiConfirmDeleteVarTitle'),
            message,
            confirmText: text('aiConfirmDeleteVarAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not delete "${name}".`);
        if (!pm().files.get(fileId)?.data?.variables?.[name]) return { result: { deleted: name, file: fileId, note: 'It was already gone.' } };
        await app._removeDerivedVariable(name, { fileId, confirmed: true });
        return { result: { deleted: name, file: fileId, also_deleted: dependents } };
    }

    async function closeFile(args, { signal, client }) {
        const fileId = resolveFile(args.file);
        const entry = app.files?.get(fileId);
        const name = app._fileDisplayName?.(entry) || fileId;
        const derived = (app._derivedDatasetsUnder?.(fileId) || []).map(([id, e]) => ({ id, name: app._fileDisplayName?.(e) || id }));
        const plotsWith = panelIds(app).filter((id) => {
            const plot = pm().plots.get(plotKey(app, id));
            return [...(plot?.traces || []), ...(plot?.phaseTraces || [])].some(t => t.fileId === fileId
                || derived.some(d => d.id === t.fileId));
        }).length;
        let message = text('aiConfirmCloseBody', { client, name, plots: plotsWith });
        if (derived.length) message += `\n${text('aiConfirmCloseDerived', { names: derived.map(d => d.name).join(', ') })}`;
        const yes = await hooks.confirm({
            command: 'close_file', client, signal,
            title: text('aiConfirmCloseTitle'),
            message,
            confirmText: text('aiConfirmCloseAllow'),
        });
        if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
        if (!yes) fail('denied_by_user', `The user did not close ${fileId}.`);
        if (!pm().files.has(fileId)) return { result: { closed: fileId, note: 'It was already closed.' } };
        await app.removeFile(fileId, { confirmed: true, derivedConfirmed: true });
        return {
            result: {
                closed: fileId,
                also_closed: derived.map(d => d.id),
                files_left: [...pm().files.keys()],
            },
        };
    }

    const RUN = {
        set_analysis_view: setAnalysisView,
        save_fit_as_signal: saveFitAsSignal,
        set_animation: setAnimation,
        set_audio: setAudio,
        python_panel: pythonPanel,
        create_dataset: createDataset,
        set_map: setMap,
        remove_map_places: removeMapPlaces,
        export_map: exportMap,
        set_dashboard: setDashboard,
        set_trace: setTrace,
        set_view: setView,
        compare_across_files: compareAcrossFiles,
        get_state: getState,
        add_signal: onVisiblePlots(addSignal),
        set_analysis: setAnalysis,
        run_python: runPython,
        plot_python_variable: onVisiblePlots(plotPythonVariable),
        close_file: closeFile,
        get_cursors: getCursors,
        export: exportPlot,
        save_view: saveView,
        open_file: openFile,
        set_cursors: setCursors,
        create_formula: createFormula,
        set_file: setFile,
        convert_to_parquet: convertToParquet,
        set_variable: setVariable,
        delete_variable: deleteVariable,
        create_plot: onVisiblePlots(createPlot),
        set_layout: setLayout,
        set_app_options: setAppOptions,
        set_tab: setTab,
        copy_to_clipboard: copyToClipboard,
        show_help: showHelp,
        clear_plot: clearPlot,
        remove_plot: removePlot,
        remove_signal: removeSignal,
        set_x_range: setXRange,
        undo_view: undoView,
        set_plot_options: setPlotOptions,
        capture_plot: capturePlot,
        set_plot_type: setPlotType,
        get_analysis_result: getAnalysisResult,
        cancel_analysis: cancelAnalysis,
        list_variables: listVariables,
        describe_signal: describeSignal,
        set_file_transform: setFileTransform,
        run_data_tool: runDataTool,
    };

    // Read-only, or there to stop what another call waits on: these run at
    // once, not behind the call that changes the app.
    const UNQUEUED = new Set(['get_state', 'get_analysis_result', 'cancel_analysis', 'list_variables', 'describe_signal', 'get_cursors']);

    // ─── One call ──────────────────────────────────────────────────────

    // A redundancy models keep writing: run_data_tool with "signal" and also
    // the same "file" at the top. It names one thing, so it runs as the signal
    // form instead of failing; a "file" that differs is still refused.
    function withoutRedundantFile(name, args) {
        if (name !== 'run_data_tool' || !args || typeof args !== 'object') return args;
        const { file, signal } = args;
        if (file === undefined || !signal || typeof signal !== 'object') return args;
        if (signal.file !== undefined && JSON.stringify(signal.file) !== JSON.stringify(file)) return args;
        const { file: _dropped, ...rest } = args;
        return { ...rest, signal: { ...signal, file } };
    }

    async function execute(name, rawArgs, context) {
        const command = commandByName(name);
        if (!command || !RUN[name]) fail('unknown_command', `No command "${name}".`);
        const args = withoutRedundantFile(name, rawArgs);
        const checked = validate(validationSchemaOf(command), args ?? {});
        if (!checked.ok) {
            fail('invalid_arguments', describeErrors(checked.errors), { errors: checked.errors.slice(0, 10) });
        }
        if (hooks.isPaused?.()) fail('paused', 'The user has paused the assistants in the app.');
        const level = hooks.privacyLevel();
        if (!privacyAllows(level, command.privacy)) {
            fail('privacy_level', `This command needs the privacy level "${command.privacy}"; the user has chosen "${level}" in the app.`);
        }
        if (command.confirm === 'always' && !hooks.confirm) fail('no_confirmation', 'This app cannot ask the user.');
        return RUN[name](args ?? {}, context);
    }

    /**
     * @param {string} name
     * @param {object} args
     * @param {{ signal?: AbortSignal, client?: string, connection?: string }} [context]
     */
    function call(name, args, context = {}) {
        const ctx = { signal: context.signal || null, client: context.client || 'AI assistant', connection: context.connection || 'default' };
        const started = Date.now();
        const asked = [];
        const queued = !UNQUEUED.has(name);
        const work = async () => {
            if (queued) questions = asked;
            // The app's notices during the command (a reload's outcome, a
            // failure) come back in the answer, not in a dialog to close.
            const notices = [];
            const sink = (notice) => notices.push(notice);
            if (queued) Modal.alertSink = sink;
            const withNotices = (body) => (notices.length && body && typeof body === 'object' ? { ...body, app_notices: notices } : body);
            try {
                const { result, images } = await execute(name, args, ctx);
                return images?.length ? { ok: true, result: withNotices(result), images } : { ok: true, result: withNotices(result) };
            } catch (error) {
                if (error instanceof CommandError) {
                    // A "no" in the dialog, said as what it was: asked why a
                    // plot stayed, the model told the user it had received no
                    // confirmation and sent them to close it by hand.
                    const message = error.code === 'denied_by_user'
                        ? `${error.message} The user declined in the app's dialog ("Don't allow", or closed it): their decision, not a failure. Say so; do not retry or send them to do it by hand.`
                        : error.message;
                    return { ok: false, error: withNotices({ code: error.code, message, ...error.details }) };
                }
                console.error(`[ai] ${name} failed:`, error);
                return { ok: false, error: withNotices({ code: 'internal_error', message: String(error?.message || error) }) };
            } finally {
                if (questions === asked) questions = null;
                if (Modal.alertSink === sink) Modal.alertSink = null;
            }
        };
        const run = queued ? (queue = queue.then(work, work)) : work();
        return run.then((answer) => {
            try {
                // The log shows what came in and, exactly, what went back.
                hooks.onActivity?.({
                    command: name, client: ctx.client, ms: Date.now() - started,
                    ok: answer.ok, code: answer.ok ? '' : answer.error.code,
                    args: args ?? {}, asked, answer,
                });
            } catch (_) { /* the log's own problem */ }
            return answer;
        });
    }

    return {
        call,
        /** A connection ended: its yes to Python goes with it. */
        forgetConnection(connection) { pythonAllowed.delete(connection); },
        forgetAll() { pythonAllowed.clear(); },
    };
}
