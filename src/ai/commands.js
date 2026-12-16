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
    PYTHON_OUTPUT_CHARS, PYTHON_DEFAULT_TIMEOUT_S, SCHEMA_DEFS,
} from './command-catalog.js';
import { validate, describeErrors } from './validate.js';
import { axisValueIn, capText, fftSpectrumSummary, histogramSummary } from './result-summary.js';
import {
    activePanelId, analysisSummary, buildStateSummary, panelElement, panelIds,
    plotKey, plotTimeFile, plotType, timeKindOf,
} from './state-summary.js';

const MAX_FIGURES = 4;
const MAX_FIGURE_BYTES = 2 * 1024 * 1024;
const MAX_PYTHON_VARIABLES = 50;
const ADD_SIGNAL_MODES = new Set(['timeseries', 'dashboard']);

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

// Names close to one that is not there: the same name in other case, then
// those that hold it, then those it holds. At most five.
function closeNames(name, names) {
    const lower = String(name).toLowerCase();
    const out = [];
    const push = (n) => { if (!out.includes(n) && out.length < 5) out.push(n); };
    for (const n of names) if (n.toLowerCase() === lower) push(n);
    for (const n of names) if (n.toLowerCase().includes(lower)) push(n);
    for (const n of names) if (lower.includes(n.toLowerCase()) && n.length > 2) push(n);
    return out;
}

/**
 * @param {object} app the OpenModelicaViewer
 * @param {object} hooks what the app around the commands provides
 * @param {() => string} hooks.privacyLevel
 * @param {() => boolean} [hooks.isPaused]
 * @param {(request: { command: string, client: string, title: string, message: string,
 *   confirmText: string, signal?: AbortSignal }) => Promise<boolean>} hooks.confirm
 * @param {(entry: object) => void} [hooks.onActivity]
 * @param {(key: string, values?: object) => string} [hooks.text] the user's language
 */
export function createCommandRunner(app, hooks) {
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
            const ids = [...pm().files.keys()];
            if (ids.length === 1) return ids[0];
            if (!ids.length) fail('no_file_open', 'No file is open: the user opens one in the app.');
            fail('file_required', `Several files are open: give "file" (${ids.join(', ')}).`);
        }
        if (!pm().files.has(ref)) {
            fail('file_not_found', `No file "${ref}". Open files: ${[...pm().files.keys()].join(', ') || 'none'}.`);
        }
        return ref;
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

    function getState(args) {
        return { result: buildStateSummary(app, { detail: args.detail || 'brief' }) };
    }

    async function addSignal(args) {
        const { id, key, plot } = resolvePlot(args.plot);
        const signals = args.signals.map(resolveSignal);
        const { type } = plotType(app, plot);
        if (!ADD_SIGNAL_MODES.has(type)) {
            fail('not_available_in_mode', `add_signal works on a time-series plot or a dashboard; plot ${id} is "${type}".`);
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
        const axis = args.axis === 'y2' && plot.timeseriesY2Enabled ? 'y2' : 'y';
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
        if (args.axis === 'y2' && axis !== 'y2') result.note = 'The plot has no right axis turned on: the signals went on the left one.';
        result.signals = (now?.traces || []).map(t => ({ file: t.fileId, name: t.varName }));
        return { result };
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
        if (type !== 'timeseries') {
            fail('not_available_in_mode', `set_analysis works on a time-series plot; plot ${id} is "${type}".`);
        }
        const target = args.analysis === 'none' ? 'timeseries' : args.analysis;
        if (target !== 'timeseries' && !(plot.traces || []).length) {
            fail('plot_empty', `Plot ${id} shows no signal: add one with add_signal first.`);
        }
        const range = args.range ? rangeIn(plot, args.range) : null;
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
        const params = args.params || {};
        if (target === 'fft') {
            if (Object.keys(params).length) pm()._setFftOptions(key, params);
            if (range) pm()._setFftRange(key, range);
        } else {
            if (Object.keys(params).length) pm()._setHistogramOptions(key, params);
            if (range) pm()._setHistogramRange(key, range);
        }
        const waitS = args.wait_s ?? DEFAULT_WAIT_S;
        const settled = await pm().whenAnalysisSettled(key, { signal, timeoutMs: waitS * 1000 });
        if (settled.outcome === 'aborted') fail('cancelled_by_client', 'The call was cancelled.');
        const after = pm().plots.get(key);
        const result = { plot: id, analysis: args.analysis };
        if (settled.outcome === 'gone') {
            fail('analysis_gone', `The analysis of plot ${id} was changed or closed in the app meanwhile.`);
        }
        Object.assign(result, analysisSummary(app, id, after));
        if (settled.outcome === 'cancelled') {
            result.status = 'cancelled_by_user';
            result.note = 'The user pressed Cancel: the previous result and its settings are back (shown above).';
        } else if (settled.outcome === 'timeout') {
            result.status = 'computing';
            result.note = `Not done after ${waitS} s; it goes on in the app. Call get_state later.`;
        } else if (settled.outcome === 'error') {
            result.status = 'error';
        } else {
            result.status = 'done';
            result.result = analysisResult(after);
        }
        return { result };
    }

    async function runPython(args, { signal, client, connection }) {
        if (!app._pythonIsOffered?.()) {
            fail('python_unavailable', 'Python is not offered in this window of the app.');
        }
        if (!pythonAllowed.has(connection)) {
            const yes = await hooks.confirm({
                command: 'run_python', client, signal,
                title: text('aiConfirmPythonTitle'),
                message: text('aiConfirmPythonBody', { client }),
                confirmText: text('aiConfirmPythonAllow'),
            });
            if (signal?.aborted) fail('cancelled_by_client', 'The call was cancelled.');
            if (!yes) fail('denied_by_user', 'The user did not allow Python for this session.');
            pythonAllowed.add(connection);
        }
        app.openPythonPanel?.();
        const engine = app._pythonEngine();
        app._pythonAppend?.('ran', `${text('aiPythonRanBy', { client })}\n`, { force: true });
        app._pythonAppend?.('echo', args.code, { force: true });
        let out = '';
        let err = '';
        const figures = [];
        let figuresLeft = 0;
        const tap = (chunk) => {
            if (chunk.stream === 'stdout') out += chunk.text;
            else if (chunk.stream === 'stderr') err += chunk.text;
            else if (chunk.stream === 'figure') {
                if (args.figures === 'none') return;
                if (figures.length < MAX_FIGURES && chunk.png?.length <= MAX_FIGURE_BYTES) {
                    figures.push(chunk.png);
                } else figuresLeft += 1;
            }
            // Keep at most twice the cap while it runs; cut at the end.
            if (out.length > 2 * PYTHON_OUTPUT_CHARS) out = out.slice(0, 2 * PYTHON_OUTPUT_CHARS);
            if (err.length > 2 * PYTHON_OUTPUT_CHARS) err = err.slice(-2 * PYTHON_OUTPUT_CHARS);
        };
        const timeoutS = args.timeout_s ?? PYTHON_DEFAULT_TIMEOUT_S;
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
            answer = await app._pythonRunCode(args.code, { filename: '<assistant>', tap, answer: true });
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
            ok: !!answer?.ok,
            stdout: stdout.text,
            stderr: stderr.text,
        };
        if (stdout.cut || stderr.cut) result.output_cut = true;
        if (answer?.ok) result.value = answer.value === null || answer.value === undefined ? null : capText(answer.value, 4000).text;
        else result.error = { type: answer?.error?.type || '', message: capText(answer?.error?.message || '', 8000).text };
        result.variables = (engine.variables || []).slice(0, MAX_PYTHON_VARIABLES)
            .map(({ name, type, size }) => ({ name, type, ...(size ? { size } : {}) }));
        if ((engine.variables || []).length > MAX_PYTHON_VARIABLES) result.variables_more = engine.variables.length - MAX_PYTHON_VARIABLES;
        result.figures = figures.length;
        if (figuresLeft) result.figures_not_sent = figuresLeft;
        return { result, images: figures.map(png => ({ mimeType: 'image/png', data: base64(png) })) };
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
        get_state: getState,
        add_signal: addSignal,
        set_analysis: setAnalysis,
        run_python: runPython,
        close_file: closeFile,
    };

    // ─── One call ──────────────────────────────────────────────────────

    async function execute(name, args, context) {
        const command = commandByName(name);
        if (!command || !RUN[name]) fail('unknown_command', `No command "${name}".`);
        const checked = validate({ ...command.inputSchema, $defs: SCHEMA_DEFS }, args ?? {});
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
        const work = async () => {
            try {
                const { result, images } = await execute(name, args, ctx);
                return images?.length ? { ok: true, result, images } : { ok: true, result };
            } catch (error) {
                if (error instanceof CommandError) {
                    return { ok: false, error: { code: error.code, message: error.message, ...error.details } };
                }
                console.error(`[ai] ${name} failed:`, error);
                return { ok: false, error: { code: 'internal_error', message: String(error?.message || error) } };
            }
        };
        const run = name === 'get_state' ? work() : (queue = queue.then(work, work));
        return run.then((answer) => {
            try {
                hooks.onActivity?.({
                    command: name, client: ctx.client, ms: Date.now() - started,
                    ok: answer.ok, code: answer.ok ? '' : answer.error.code,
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
