// The "computing" pill every analysis shows while it recalculates, and the
// Cancel button on it.
//
// While an analysis recomputes, the result already on screen stays: the pill
// floats over it with pointer-events off, so the previous spectrum, histogram
// or fit can still be panned, zoomed and read. Only the Cancel button on the
// pill takes the pointer. Pressing it stops the work in flight — the DuckDB
// queries and streams of a lazy file (through the panel's analysis signal),
// the FFT worker, the streamed curve fits, a run still waiting for its paint
// frame — and drops whatever that work would have drawn. The previous result
// stays, and so do its settings: each time a result settles on screen its
// settings are noted (_rememberAnalysisSettings), and Cancel puts them back in
// the options panel and the range selection, so what the panel says is what
// it shows.
//
// An in-memory kernel that runs on the compute worker (src/core/analysis-pool.js)
// is stopped by terminating its worker: the run's signal does it. One that
// still runs synchronously on the main thread cannot be interrupted; the pill
// shows before it starts, and a run cancelled then never starts. Once it has
// started, the page cannot take the click until it ends.
//
// Every analysis goes through here (_setAnalysisComputing while it computes,
// _analysisSignal for the queries it makes), so a new analysis gets the pill
// and its Cancel by doing the same — see CLAUDE.md.

import i18n from '../../i18n/index.js';
import { ANALYSIS_INLINE_ROWS, getAnalysisPool } from '../../core/analysis-pool.js';

const PILL_CLASS = 'analysis-computing-indicator';

// Where each analysis keeps its settings on the plot.
const STATE_KEY = {
    fft: 'fft',
    histogram: 'histogram',
    heatmap: 'heatmap',
    'temporal-profile': 'temporalProfile',
    integral: 'integral',
    'curve-fit': 'curveFit',
    trend: 'trend',
    correlation: 'correlation',
    phase2d: 'phase2d',
};
// Settings that are the panel's layout, not what a result is computed from:
// Cancel leaves them as the user set them.
const LAYOUT_KEYS = new Set(['layout', 'split', 'optionsVisible', 'timeSeriesHidden', 'residualsHidden',
    // The Trend analysis: which pane is shown and which curves are drawn.
    'tableHidden', 'curves', 'bandSigma',
    'dirty', 'warnings']);

const cloneSettings = (value) => {
    try {
        return structuredClone(value);
    } catch (_) {
        return JSON.parse(JSON.stringify(value));
    }
};
// A comparable text of settings (NaN and ±Infinity kept apart from null).
const settingsText = (value) => JSON.stringify(value, (key, v) => (typeof v === 'number' && !Number.isFinite(v) ? `#${v}` : v));
const HOST_CLASS = 'analysis-computing-host';

// What holds a recompute that has been asked for and has not yet run: its
// slot waiting for a paint frame (_dropAnalysisRuns clears the same ones), or
// its debounce timer — only where the run clears the timer when it fires
// (the FFT's and the histogram's); another analysis' timer keeps its id after
// it has fired, and the status written by its run is what is waited for.
// Each analysis' debounce timer is set to null when it fires (or is
// cleared), so a timer still set is a recompute still waiting.
const BUSY_SLOTS = [
    '_fftRecomputeTimer', '_histRecomputeTimer', '_calendarHeatmapRecomputeTimer',
    '_temporalProfileRecomputeTimer', '_integralRecomputeTimer', '_correlationRecomputeTimer',
    '_phase2dFitRecomputeTimer', '_curveFitRecomputeTimer', '_trendRecomputeTimer',
    '_histRecomputeRun', '_calendarHeatmapRecomputeRun', '_temporalProfileRecomputeRun',
    '_integralRecomputeRun', '_correlationRecomputeRun', '_phase2dFitRecomputeRun',
    '_curveFitRecomputeRun', '_trendRecomputeRun',
];

// What each analysis draws its result into, for "is there a previous result
// still on screen".
const RESULT_DIV = {
    fft: 'fftDiv',
    histogram: 'histogramDiv',
    heatmap: 'heatmapDiv',
    'temporal-profile': 'temporalProfileDiv',
    integral: 'integralDiv',
    correlation: 'correlationDiv',
};

export function installPlotAnalysisBusyMethods(TargetClass) {
    const proto = TargetClass.prototype;

    // The workers an in-memory analysis computes on, or null where there are
    // none (then the kernel runs on the main thread). Through the manager so
    // every analysis asks in one place — and a test can stand in for it.
    proto._analysisPool = function() {
        return getAnalysisPool();
    };

    /**
     * The rows [start, end) of in-memory arrays, copied for a worker job: one
     * new array per source, whose buffer the job then takes (transfer), so the
     * rows are copied once and never cloned. Copied a block at a time, letting
     * the page breathe between blocks: one `slice` of a 10 M-row range is a
     * task of hundreds of milliseconds on its own. Rejects with an AbortError
     * if `signal` fires meanwhile.
     */
    proto._analysisRowsForWorker = async function(arrays, start, end, signal = null) {
        const n = Math.max(0, end - start);
        const BLOCK = 1 << 19;          // rows per copy
        const BUDGET_MS = 12;           // of copying before the page gets a turn
        const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        const aborted = () => {
            if (!signal?.aborted) return;
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        };
        let since = now();
        const out = [];
        for (const source of arrays) {
            const typed = ArrayBuffer.isView(source) && !(source instanceof DataView)
                && !(typeof BigInt64Array !== 'undefined' && (source instanceof BigInt64Array || source instanceof BigUint64Array));
            const copy = typed ? new source.constructor(n) : new Float64Array(n);
            for (let at = 0; at < n; at += BLOCK) {
                const stop = Math.min(n, at + BLOCK);
                if (typed) copy.set(source.subarray(start + at, start + stop), at);
                else for (let i = at; i < stop; i++) copy[i] = Number(source[start + i]);
                if (now() - since >= BUDGET_MS) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    aborted();
                    since = now();
                }
            }
            out.push(copy);
        }
        aborted();
        return out;
    };

    /**
     * One job on the analysis workers. Resolves to its result, or to null
     * where there is no worker to run it — the caller then runs the same
     * kernel on the main thread. `transfer` hands buffers over; `signal`
     * stops the job (AbortError).
     */
    proto._analysisJob = async function(op, payload, { transfer = [], signal = null } = {}) {
        const pool = this._analysisPool?.() || null;
        if (!pool) return null;
        try {
            return await pool.run(op, payload, { transfer, signal });
        } catch (error) {
            if (error?.workerUnavailable) return null;
            throw error;
        }
    };

    // The transformed time and values of an in-memory trace, and where the
    // rows of `range` (display time, or null for all) are in them — without
    // copying anything.
    proto._analysisSpan = function(trace, range = null) {
        const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName) || [];
        const values = this._getTransformedVariableData(trace.fileId, trace.varName) || [];
        const length = Math.min(times.length || 0, values.length || 0);
        if (!length || !range) return { times, values, start: 0, end: length, whole: true };
        let [lower, upper] = range;
        if (lower > upper) [lower, upper] = [upper, lower];
        const start = Math.max(0, Math.min(length, this._lowerBound(times, lower)));
        const end = Math.max(start, Math.min(length, this._upperBound(times, upper)));
        return { times, values, start, end, whole: false };
    };

    /**
     * A kernel over the rows [start, end) of in-memory arrays: `kernel` is a
     * function of plain data and `op` the worker op that runs that same
     * function; `payload(rows)` builds what both are given from the rows (one
     * array per source, in order). Many rows: copied a block at a time and
     * computed on a worker, stopped by `signal`. Few, or no worker: computed
     * here. The result is the same either way.
     */
    proto._analysisKernelOnRows = async function({ op, kernel, sources, start, end, payload, signal = null }) {
        if (this._analysisUsesWorker(end - start)) {
            const rows = await this._analysisRowsForWorker(sources, start, end, signal);
            const done = await this._analysisJob(op, payload(rows), { transfer: rows.map(row => row.buffer), signal });
            if (done) return done;
            return kernel(payload(rows));
        }
        const rows = sources.map(source => (start === 0 && end === (source?.length || 0) ? source : source.slice(start, end)));
        return kernel(payload(rows));
    };

    // Whether `rows` values are worth handing to a worker.
    proto._analysisUsesWorker = function(rows) {
        return rows > ANALYSIS_INLINE_ROWS && !!this._analysisPool?.();
    };

    // The signal the queries of this panel's analysis carry. One controller per
    // panel; Cancel aborts it, and the next run gets a fresh one. An analysis
    // whose runs can supersede each other hands its queries a run signal tied
    // to it instead (_analysisRunSignal).
    proto._analysisSignal = function(plot) {
        if (!plot) return null;
        if (typeof AbortController !== 'function') return null;
        if (!plot._analysisAbort || plot._analysisAbort.signal.aborted) plot._analysisAbort = new AbortController();
        return plot._analysisAbort.signal;
    };

    // The signal one run of an analysis hands its queries and streams: its
    // own, tied to the panel's analysis signal so that Cancel stops it too,
    // and aborted when a newer run of the same analysis is scheduled
    // (_abortAnalysisRun), so the query it supersedes stops at once instead of
    // holding DuckDB while the new one waits behind it (#174, #384). `slot` is
    // where the plot keeps it, one per analysis. A query shared through the
    // source's cache with another panel is let go of, not killed: it runs on
    // while anyone else waits for it (DuckDbSource._sharedQuery).
    proto._analysisRunSignal = function(plot, slot) {
        this._abortAnalysisRun(plot, slot);
        const panelSignal = this._analysisSignal(plot);
        if (!plot || typeof AbortController !== 'function') return panelSignal;
        const controller = new AbortController();
        const forward = () => controller.abort();
        if (panelSignal?.aborted) controller.abort();
        else panelSignal?.addEventListener?.('abort', forward, { once: true });
        plot[slot] = {
            controller,
            release: () => panelSignal?.removeEventListener?.('abort', forward),
        };
        return controller.signal;
    };

    // Stop the run of `slot` in flight, if any.
    proto._abortAnalysisRun = function(plot, slot) {
        const run = plot?.[slot];
        if (!run) return;
        plot[slot] = null;
        run.release();
        run.controller.abort();
    };

    // A run that has finished lets go of the panel's signal.
    proto._settleAnalysisRun = function(plot, slot, signal) {
        const run = plot?.[slot];
        if (!run || run.controller.signal !== signal) return;
        plot[slot] = null;
        run.release();
    };

    // Where the pill goes: the pane that holds the analysis' result. `anchor`
    // is the pane it is centred on; `host` the element it is appended to —
    // the pane itself, except where the pane scrolls (the heatmap), which
    // would carry the pill away with its content.
    proto._analysisComputingTarget = function(plot, mode = plot?.mode) {
        const pane = (el) => el?.parentElement || null;
        let anchor = null;
        switch (mode) {
        case 'fft': anchor = pane(plot.fftDiv); break;
        case 'histogram': anchor = pane(plot.histogramDiv); break;
        case 'temporal-profile': anchor = pane(plot.temporalProfileDiv); break;
        case 'integral': anchor = pane(plot.integralDiv); break;
        case 'correlation': anchor = pane(plot.correlationDiv); break;
        case 'curve-fit': anchor = pane(plot.div); break;
        case 'trend': anchor = pane(plot.div); break;
        case 'phase2d': anchor = pane(plot.div); break;
        // The search of a state variable's derivative (state-derivative-methods.js).
        case 'state-anim': anchor = pane(plot.div); break;
        case 'heatmap': {
            anchor = pane(plot.heatmapDiv);
            return { anchor, host: anchor?.parentElement || null };
        }
        default: break;
        }
        return { anchor, host: anchor };
    };

    /**
     * Shows or hides the panel's computing pill. `label` defaults to the
     * generic "Calculating…"; `className` adds the analysis' own placement
     * class. Idempotent: a second call while shown only updates the label.
     */
    proto._setAnalysisComputing = function(plot, active, { label = '', className = '' } = {}) {
        if (!plot) return;
        const existing = plot._analysisPill;
        if (!active) {
            if (existing) existing.remove();
            plot._analysisPill = null;
            // A result has just been drawn (or dropped): the analysis pane's
            // own fit buttons are made with it the first time, and follow
            // whether the time series is beside it (analysis-fit-methods.js).
            this._refreshAnalysisFitButtons?.(plot);
            return;
        }
        const { anchor, host } = this._analysisComputingTarget(plot);
        if (!host || !anchor) return;
        let pill = existing;
        if (!pill || pill.parentElement !== host) {
            existing?.remove();
            pill = document.createElement('div');
            pill.className = `lazy-detail-indicator ${PILL_CLASS}`;
            pill.setAttribute('role', 'status');
            pill.setAttribute('aria-live', 'polite');
            const spinner = document.createElement('span');
            spinner.className = 'lazy-detail-spinner';
            spinner.setAttribute('aria-hidden', 'true');
            const text = document.createElement('span');
            text.className = 'lazy-detail-text';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'analysis-cancel-btn';
            // The pill sits over a Plotly chart: keep the press to the button.
            for (const type of ['pointerdown', 'mousedown', 'touchstart']) {
                cancel.addEventListener(type, event => event.stopPropagation(), { passive: true });
            }
            cancel.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                this._cancelAnalysisComputation(this._panelIdForPlot?.(plot), plot);
            });
            pill.append(spinner, text, cancel);
            host.classList.add(HOST_CLASS);
            host.appendChild(pill);
            plot._analysisPill = pill;
        }
        pill.className = `lazy-detail-indicator ${PILL_CLASS}${className ? ` ${className}` : ''} active`;
        const shown = label || i18n.t('analysisCalculating');
        const text = pill.querySelector('.lazy-detail-text');
        if (text && text.textContent !== shown) text.textContent = shown;
        const cancel = pill.querySelector('.analysis-cancel-btn');
        if (cancel) {
            cancel.textContent = i18n.t('analysisCancel');
            cancel.title = i18n.t('analysisCancelTitle');
        }
        pill.setAttribute('aria-label', shown);
        if (host !== anchor) {
            // Centred over the anchor pane, inside a host that does not scroll.
            pill.style.left = `${anchor.offsetLeft + anchor.offsetWidth / 2}px`;
            pill.style.top = `${anchor.offsetTop + 10}px`;
        }
    };

    // Whether the analysis has a result on screen that a cancelled run leaves.
    proto._analysisHasResult = function(plot, mode = plot?.mode) {
        const hasData = (div) => Array.isArray(div?.data) && div.data.some(trace =>
            (trace?.x?.length || 0) > 0 || (trace?.y?.length || 0) > 0 || (trace?.z?.length || 0) > 0 || (trace?.values?.length || 0) > 0);
        if (mode === 'curve-fit') return [...(plot?._curveFitCache?.values() || [])].some(entry => entry?.result?.fit?.status === 'ok');
        if (mode === 'trend') return [...(plot?._trendCache?.values() || [])].some(entry => !!entry?.result);
        if (mode === 'phase2d') return [...(plot?._phase2dLazyFits?.values() || [])].some(entry => entry?.fit?.status === 'ok') || (plot?._phase2dFits || []).some(r => r?.fit?.status === 'ok');
        return hasData(plot?.[RESULT_DIV[mode]]);
    };

    /**
     * Drops every analysis computation of the panel: runs waiting for a paint
     * frame or a debounce timer, results still to come (their tokens), and
     * the work itself where it can be stopped (the panel's analysis signal,
     * the histogram's streams, the FFT worker, the streamed fits). Shared by
     * Cancel and by _cancelPanelAnalysis (a panel or a file going away).
     */
    proto._dropAnalysisRuns = function(plot, reason = 'Analysis cancelled') {
        if (!plot) return;
        for (const key of [
            '_fftToken', '_fftPreparationToken', '_histToken', '_calendarHeatmapToken',
            '_temporalProfileToken', '_integralToken', '_correlationToken', '_phase2dLazyToken',
            '_trendToken',
        ]) {
            plot[key] = (plot[key] || 0) + 1;
        }
        for (const key of [
            '_fftRecomputeTimer', '_histRecomputeTimer', '_calendarHeatmapRecomputeTimer',
            '_temporalProfileRecomputeTimer', '_integralRecomputeTimer',
            '_correlationRecomputeTimer', '_corrVisualTimer',
            '_phase2dFitRecomputeTimer', '_phase2dFitVisualTimer', '_curveFitRecomputeTimer',
            '_trendRecomputeTimer',
        ]) {
            clearTimeout(plot[key]);
            plot[key] = null;
        }
        // Recomputes that are waiting for a paint frame are not timers: they
        // hold a token slot, and clearing it is what drops the pending run.
        for (const key of [
            '_histRecomputeRun', '_calendarHeatmapRecomputeRun', '_temporalProfileRecomputeRun',
            '_integralRecomputeRun', '_correlationRecomputeRun', '_phase2dFitRecomputeRun',
            '_curveFitRecomputeRun', '_trendRecomputeRun',
        ]) {
            plot[key] = null;
        }
        plot._analysisAbort?.abort();
        plot._analysisAbort = null;
        for (const slot of ['_fftRunAbort', '_calendarHeatmapRunAbort', '_temporalProfileRunAbort', '_correlationRunAbort', '_integralRunAbort',
            // The in-memory kernels on the compute worker.
            '_calendarHeatmapEagerAbort', '_temporalProfileEagerAbort', '_correlationEagerAbort', '_integralEagerAbort']) {
            this._abortAnalysisRun(plot, slot);
        }
        plot._histAbort?.abort();
        this._stopLazyFits?.(plot);
        this._stopLazyTrends?.(plot);
        this._abortFftWorkerJob?.(plot, reason);
    };

    // The settings a result of `mode` is computed from: the analysis' state
    // minus its layout, and for the 2D fit each pair's model (kept on the pair).
    proto._analysisSettings = function(plot, mode = plot?.mode) {
        const state = plot?.[STATE_KEY[mode]];
        if (!state || typeof state !== 'object') return null;
        const settings = {};
        for (const [key, value] of Object.entries(state)) {
            if (LAYOUT_KEYS.has(key) || typeof value === 'function') continue;
            settings[key] = value;
        }
        const pairs = mode === 'phase2d'
            ? (plot.phaseTraces || []).map(pair => ({ pair, fitModel: pair.fitModel }))
            : null;
        return { settings: cloneSettings(settings), pairs };
    };

    // Whether what the panel shows is the result of its current settings: not
    // while a lazy fit is still coming (its previous curve is on screen).
    proto._analysisSettled = function(plot, mode = plot?.mode) {
        if (mode === 'curve-fit') {
            return !(plot._curveFitResults || []).some(r => r.lazy && !r.result && r.lazyStatus === 'pending');
        }
        if (mode === 'trend') {
            return !(plot._trendResults || []).some(r => r.lazy && !r.result && r.lazyStatus === 'pending');
        }
        if (mode === 'phase2d') {
            if (plot._phase2dLazyJob) return false;
            return !(plot.phaseTraces || []).some((pair) => {
                if (pair.visible === false || this._phase2dPairModel?.(pair) === 'none' || !this._phase2dPairDeferred?.(plot, pair)) return false;
                const cached = plot._phase2dLazyFits?.get(this._phase2dPairId(pair));
                return !(cached && cached.status === 'ok' && cached.key === this._phase2dLazyFitKey(plot, pair));
            });
        }
        return true;
    };

    // Noted each time a result settles on screen (every status line that is
    // not 'loading'): the settings Cancel puts back.
    proto._rememberAnalysisSettings = function(plot) {
        if (!plot || plot._analysisCancelling) return;
        const mode = plot.mode;
        if (!STATE_KEY[mode] || !this._analysisSettled(plot, mode)) return;
        const noted = this._analysisSettings(plot, mode);
        if (noted) plot._analysisApplied = { mode, ...noted };
    };

    /**
     * What every analysis' status line calls: the computing pill while it is
     * 'loading' (`pill: false` for an analysis that drives its pill itself),
     * and, once a result is there, its settings noted for Cancel.
     */
    proto._noteAnalysisStatus = function(plot, kind, { label = '', pill = true } = {}) {
        if (!plot) return;
        if (pill) this._setAnalysisComputing(plot, kind === 'loading', { label });
        if (kind !== 'loading') this._rememberAnalysisSettings(plot);
        // For whenAnalysisSettled: a status was written, and which.
        if (kind !== 'loading') {
            plot._analysisStatusSeq = (plot._analysisStatusSeq || 0) + 1;
            plot._analysisLastStatus = kind;
        }
    };

    // Whether the panel's analysis is still working: the pill, a recompute
    // waiting for its debounce or its paint frame, a lazy result still coming,
    // or the detail of a lazy file still being read. The responsiveness
    // check's test (scripts/bench-analysis-responsiveness.mjs), and the
    // debounce timers too.
    proto._analysisBusy = function(plot) {
        if (!plot) return false;
        if (plot._analysisPill) return true;
        if (BUSY_SLOTS.some(key => plot[key])) return true;
        if (!this._analysisSettled(plot)) return true;
        const panelId = this._panelIdForPlot?.(plot);
        const panel = panelId !== undefined && panelId !== null && typeof document !== 'undefined'
            ? document.querySelector(`.layout-panel[data-id="${panelId}"]`)
            : null;
        return !!panel?.querySelector('.lazy-detail-indicator.active:not(.analysis-computing-indicator)');
    };

    /**
     * Resolves when the panel's analysis has finished what it was asked:
     * nothing is busy (_analysisBusy) for `quietMs`, and a status was written
     * since the call — or nothing ever became busy within `appearMs` (the
     * settings asked for were the ones on screen). For whoever drives the app
     * without a person watching the pill: a command (src/ai/commands.js).
     *
     * @returns {Promise<{ outcome: 'done'|'error'|'cancelled'|'timeout'|'aborted'|'gone', status: string }>}
     *   `cancelled` when Cancel was pressed meanwhile; `gone` when the panel or
     *   its analysis went away; `status` the kind of the last status written.
     */
    proto.whenAnalysisSettled = function(panelId, { signal = null, timeoutMs = 60000, quietMs = 400, appearMs = 1500, pollMs = 50 } = {}) {
        const plot = this.plots.get(panelId);
        if (!plot) return Promise.resolve({ outcome: 'gone', status: '' });
        const mode = plot.mode;
        const statusAt = plot._analysisStatusSeq || 0;
        const cancelAt = plot._analysisCancelSeq || 0;
        const started = Date.now();
        return new Promise((resolve) => {
            let idleSince = null;
            let sawBusy = false;
            let timer = null;
            const finish = (outcome) => {
                clearTimeout(timer);
                signal?.removeEventListener?.('abort', onAbort);
                resolve({ outcome, status: plot._analysisLastStatus || '' });
            };
            const onAbort = () => finish('aborted');
            if (signal?.aborted) return finish('aborted');
            signal?.addEventListener?.('abort', onAbort, { once: true });
            const check = () => {
                if (this.plots.get(panelId) !== plot || plot.mode !== mode) return finish('gone');
                if ((plot._analysisCancelSeq || 0) !== cancelAt) return finish('cancelled');
                const now = Date.now();
                if (this._analysisBusy(plot)) {
                    sawBusy = true;
                    idleSince = null;
                } else {
                    if (idleSince === null) idleSince = now;
                    const wrote = (plot._analysisStatusSeq || 0) !== statusAt;
                    if ((wrote || sawBusy) && now - idleSince >= quietMs) {
                        return finish(plot._analysisLastStatus === 'error' ? 'error' : 'done');
                    }
                    if (!sawBusy && !wrote && now - started >= appearMs) return finish('done');
                }
                if (now - started >= timeoutMs) return finish('timeout');
                timer = setTimeout(check, pollMs);
            };
            check();
        });
    };

    // Cancel: the settings of the result on screen back in the analysis' state,
    // its options panel and its range selection. False when there is nothing
    // to put back (no result yet, or the settings did not change).
    proto._restoreAnalysisSettings = function(panelId, plot) {
        const mode = plot?.mode;
        const applied = plot?._analysisApplied;
        const state = plot?.[STATE_KEY[mode]];
        if (!applied || applied.mode !== mode || !state) return false;
        const now = this._analysisSettings(plot, mode);
        const pairsChanged = (applied.pairs || []).some(({ pair, fitModel }) => pair.fitModel !== fitModel);
        if (settingsText(now?.settings) === settingsText(applied.settings) && !pairsChanged) return false;
        for (const key of Object.keys(state)) {
            if (!LAYOUT_KEYS.has(key) && !(key in applied.settings)) delete state[key];
        }
        Object.assign(state, cloneSettings(applied.settings));
        for (const { pair, fitModel } of applied.pairs || []) {
            if ((plot.phaseTraces || []).includes(pair)) pair.fitModel = fitModel;
        }
        const call = (name, ...args) => {
            try { this[name]?.(...args); } catch (error) { console.warn(`[analysis] ${name} after cancel:`, error); }
        };
        switch (mode) {
        case 'fft':
            call('_syncFftOptionsPanel', plot);
            call('_updateFftSelectionShapes', panelId, plot);
            break;
        case 'histogram':
            call('_syncHistogramOptionsPanel', plot);
            call('_updateHistogramSelectionShapes', panelId, plot);
            break;
        case 'heatmap':
            call('_syncCalendarHeatmapOptionsPanel', plot);
            call('_updateCalendarHeatmapSelectionShapes', panelId, plot);
            break;
        case 'temporal-profile':
            call('_syncTemporalProfileOptionsPanel', plot);
            call('_updateTemporalProfileSelectionShapes', panelId, plot);
            break;
        case 'integral':
            call('_syncIntegralOptionsPanel', plot);
            call('_updateIntegralSelectionShapes', panelId, plot);
            break;
        case 'curve-fit':
            // The fit on screen becomes the fit of its settings again, so no
            // refresh asks for it a second time.
            call('_rekeyCurveFitsAfterRestore', plot);
            call('_updateCurveFitSelectionShapes', plot);
            call('_paintCurveFits', panelId, plot, this._computeCurveFits?.(plot) || []);
            break;
        case 'trend':
            // The numbers on screen become the numbers of those settings
            // again, so no refresh asks for them a second time.
            call('_rekeyTrendsAfterRestore', plot);
            call('_updateTrendSelectionShapes', plot);
            call('_paintTrends', panelId, plot, this._computeTrends?.(plot) || []);
            break;
        case 'correlation':
            call('_renderCorrelationOptionsPanel', panelId, plot);
            call('_updateCorrelationSelectionShapes', panelId, plot);
            break;
        case 'phase2d':
            call('_rekeyPhase2dFitsAfterRestore', plot);
            call('_rerenderPhase2dPlot', panelId, plot);
            call('_renderPhase2dFitDrawer', panelId, plot);
            call('_updatePhase2dFitSelectionShapes', panelId, plot);
            break;
        default: break;
        }
        return true;
    };

    /**
     * The Cancel button: stop what the panel's analysis is computing, keep
     * what it shows, and say so.
     */
    proto._cancelAnalysisComputation = function(panelId, plot = this.plots?.get(panelId)) {
        if (!plot) return;
        const mode = plot.mode;
        plot._analysisCancelling = true;
        plot._analysisCancelSeq = (plot._analysisCancelSeq || 0) + 1;
        try {
            // What a cancelled lazy fit must not start again on the next refresh
            // (the panel refreshes for many reasons): its key, as cancelled.
            if (mode === 'curve-fit') this._markCurveFitsCancelled?.(plot);
            if (mode === 'trend') this._markTrendsCancelled?.(plot);
            if (mode === 'phase2d') this._markPhase2dFitsCancelled?.(plot);
            this._dropAnalysisRuns(plot, 'Analysis cancelled by the user');
            this._setAnalysisComputing(plot, false);
            const restored = this._restoreAnalysisSettings(panelId, plot);
            if (!restored) {
                // Settings unchanged (or no result yet): repaint what is known,
                // the previous curves drawn and the drawer saying "cancelled".
                if (mode === 'curve-fit' && plot.div) this._paintCurveFits?.(panelId, plot, plot._curveFitResults || []);
                if (mode === 'trend' && plot.div) this._paintTrends?.(panelId, plot, plot._trendResults || []);
                if (mode === 'phase2d') {
                    this._rerenderPhase2dPlot?.(panelId, plot);
                    this._renderPhase2dFitDrawer?.(panelId, plot, { results: plot._phase2dFits || [] });
                }
            }
            const message = i18n.t(restored
                ? 'analysisCancelledRestored'
                : (this._analysisHasResult(plot, mode) ? 'analysisCancelledKept' : 'analysisCancelled'));
            switch (mode) {
            case 'fft': this._setFftStatus?.(plot, message, 'muted'); break;
            case 'histogram': this._setHistogramStatus?.(plot, message, 'muted'); break;
            case 'heatmap':
                plot.heatmapContainer?.setAttribute('aria-busy', 'false');
                this._setCalendarHeatmapStatus?.(plot, message, 'muted');
                break;
            case 'temporal-profile':
                plot.temporalProfileContainer?.setAttribute('aria-busy', 'false');
                this._setTemporalProfileStatus?.(plot, message, 'muted');
                break;
            case 'integral': this._setIntegralStatus?.(plot, message, [], 'muted'); break;
            case 'curve-fit': this._setCurveFitStatus?.(plot, message, 'muted'); break;
            case 'trend': this._setTrendStatus?.(plot, message, 'muted'); break;
            case 'correlation': this._setCorrelationStatus?.(plot, message, 'muted'); break;
            case 'phase2d': this._setPhase2dFitStatus?.(plot, message, 'muted'); break;
            default: break;
            }
        } finally {
            plot._analysisCancelling = false;
        }
    };

    // An AbortError a run did not ask for — it shared a cached query with a
    // panel whose analysis was cancelled — means: run again.
    proto._isForeignAbort = function(error, signal) {
        return error?.name === 'AbortError' && !signal?.aborted;
    };
}
