import i18n from '../../i18n/index.js';
import { createAnalysisSide } from '../analysis-side.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import { appendCopyButton } from '../../ui/copy-button.js';
import { blockText } from '../../utils/clipboard.js';
import Plotly from '../../vendor/plotly.js';
import { formatReadout } from '../../utils/readout-format.js';
import {
    HISTOGRAM_AUTO_MAX_BINS,
    HISTOGRAM_MANUAL_MAX_BINS,
    HISTOGRAM_DEFAULT_MANUAL_BINS,
    HISTOGRAM_DEFAULT_OPACITY,
    HISTOGRAM_RECOMPUTE_DEBOUNCE_MS,
    HISTOGRAM_NORMALIZATIONS,
    HISTOGRAM_BAR_MODES,
    HISTOGRAM_BIN_MODES,
    HISTOGRAM_VALUE_RANGE_MODES,
    HISTOGRAM_EXACT_QUANTILE_MAX_N,
    resolveHistogramEdges,
    normalizeHistogramCounts,
    histogramBinGeometry,
} from '../../utils/histogram.js';
import { buildHistogramExportColumns } from '../../utils/histogram-export.js';
import { histogramCountsOf, histogramStatsOf } from '../../compute/analysis/histogram.js';

const HIST_LAYOUTS = new Set(['horizontal', 'vertical']);

const finiteOrNull = (value) => {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};
const hasFinite = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

// A lazy (DuckDB-backed) trace is histogrammed over every row of its file
// (histogram-lazy-methods.js), never over its ~10k-row overview, which would
// misrepresent modes, tails and percentages. One whose values exist only on
// the overview (no SQL of their own) is refused with a warning.
function isLazyTrace(app, trace) {
    return !!app.files.get(trace.fileId)?.data?._duckdb;
}

export function installPlotHistogramMethods(TargetClass) {
    const proto = TargetClass.prototype;

proto._defaultHistogramState = function() {
    return {
        layout: 'vertical',
        split: 0.5,
        timeSeriesHidden: false,
        optionsVisible: true,
        rangeFull: true,
        autoRangeLimited: false,
        x1: null,
        x2: null,
        binMode: 'auto',
        binCount: HISTOGRAM_DEFAULT_MANUAL_BINS,
        binWidth: null,
        valueRangeMode: 'auto',
        valueMin: null,
        valueMax: null,
        normalization: 'count',
        barMode: 'overlay',
        yScale: 'linear',
        cumulative: false,
        warnings: [],
        dirty: false,
    };
};

proto._normalizeHistogramState = function(raw = {}) {
    const defaults = this._defaultHistogramState();
    const split = Number(raw.split);
    const binCount = Number(raw.binCount);
    const state = {
        ...defaults,
        ...raw,
        layout: HIST_LAYOUTS.has(raw.layout) ? raw.layout : defaults.layout,
        split: Number.isFinite(split) ? Math.max(0.2, Math.min(0.8, split)) : defaults.split,
        timeSeriesHidden: raw.timeSeriesHidden === true,
        optionsVisible: raw.optionsVisible !== false,
        rangeFull: raw.rangeFull !== undefined
            ? !!raw.rangeFull
            : !(hasFinite(raw.x1) || hasFinite(raw.x2)),
        autoRangeLimited: raw.autoRangeLimited === true,
        x1: finiteOrNull(raw.x1),
        x2: finiteOrNull(raw.x2),
        binMode: HISTOGRAM_BIN_MODES.has(raw.binMode) ? raw.binMode : defaults.binMode,
        binCount: Number.isInteger(binCount) && binCount >= 1 ? binCount : defaults.binCount,
        binWidth: finiteOrNull(raw.binWidth),
        valueRangeMode: HISTOGRAM_VALUE_RANGE_MODES.has(raw.valueRangeMode) ? raw.valueRangeMode : defaults.valueRangeMode,
        valueMin: finiteOrNull(raw.valueMin),
        valueMax: finiteOrNull(raw.valueMax),
        normalization: HISTOGRAM_NORMALIZATIONS.has(raw.normalization) ? raw.normalization : defaults.normalization,
        barMode: HISTOGRAM_BAR_MODES.has(raw.barMode) ? raw.barMode : defaults.barMode,
        yScale: raw.yScale === 'log' ? 'log' : 'linear',
        cumulative: raw.cumulative === true,
        warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 10) : [],
        dirty: false,
    };
    // Transient/derived data never persists.
    delete state.edges;
    delete state.counts;
    return state;
};

proto._ensureHistogramState = function(plot) {
    if (!plot) return this._defaultHistogramState();
    if (!plot.histogram) {
        plot.histogram = this._normalizeHistogramState({});
        return plot.histogram;
    }
    Object.assign(plot.histogram, this._normalizeHistogramState(plot.histogram));
    return plot.histogram;
};

// ─── Trace management ──────────────────────────────────────────────

proto._addHistogramTrace = function(panelId, varName, panelEl, plot) {
    if (plot.traces.find(t => t.varName === varName && t.fileId === this.activeFileId)) return;
    if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
    plot.traces.push({
        varName,
        color: this._nextTraceColor(plot.traces),
        fileId: this.activeFileId,
        axis: 'y',
    });
    this._ensureHistogramState(plot);

    if (!plot.div) {
        this._createHistogramChart(panelId, panelEl);
    } else {
        this._refreshHistogramTimePlot(panelId, plot, { preserveView: true, preserveY: false });
        // Re-render the drawer so trace-count-dependent controls (e.g. the
        // "Total" toggle, enabled only with 2+ signals) reflect the new trace.
        this._renderHistogramOptionsPanel(panelId, plot);
        this._scheduleHistogramRecompute(panelId, { immediate: true });
    }
};

// ─── Chart creation ────────────────────────────────────────────────

proto._createHistogramChart = function(panelId, panelEl) {
    const plot = this.plots.get(panelId);
    if (!this._hasContent(plot)) return;
    const state = this._ensureHistogramState(plot);
    this._autoLimitAnalysisRange(plot, state, 'histogram', { initial: true });
    const restoreView = plot._pendingViewRestore || null;
    delete plot._pendingViewRestore;
    // Opening an analysis shows the whole signal, or the window around the
    // range it cut for itself — never whatever zoom the previous mode happened
    // to be sitting at. A saved session view outranks both.
    if (!this._consumeSessionViewRestore(plot)) state.autoRangeFocusPending = true;
    if (restoreView?.histogramBars) plot._histogramPendingBarView = restoreView.histogramBars;

    const placeholder = panelEl.querySelector('.layout-panel-placeholder');
    if (placeholder) placeholder.style.display = 'none';
    panelEl.querySelector('.hist-container')?.remove();

    const container = document.createElement('div');
    container.className = `hist-container hist-layout-${state.layout}${state.timeSeriesHidden ? ' hist-time-series-hidden' : ''}`;
    container.style.setProperty('--hist-split', `${Math.round(state.split * 1000) / 10}%`);

    // Topbar: H/V, Reset, Show options, status.
    const topbar = document.createElement('div');
    topbar.className = 'hist-topbar';
    const makeButton = (className, text, title, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = text;
        button.title = title;
        button.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
        return button;
    };
    const layoutGroup = document.createElement('div');
    layoutGroup.className = 'hist-topbar-group';
    const timeSeriesBtn = makeButton(
        'hist-tool-btn hist-time-series-btn',
        i18n.t('hideTimeSeries'),
        i18n.t('hideTimeSeriesTooltip'),
        () => this._toggleHistogramTimeSeries(panelId),
    );
    timeSeriesBtn.classList.toggle('active', state.timeSeriesHidden);
    timeSeriesBtn.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    layoutGroup.append(
        makeButton('hist-tool-btn', 'V/H', i18n.t('fftLayoutToggle'), () => {
            const current = this._ensureHistogramState(plot).layout;
            this._setHistogramLayout(panelId, current === 'horizontal' ? 'vertical' : 'horizontal');
        }),
        timeSeriesBtn,
    );
    const actionGroup = document.createElement('div');
    actionGroup.className = 'hist-topbar-group';
    const optionsBtn = makeButton('hist-tool-btn hist-options-btn', i18n.t('fftOptionsLabel'), i18n.t('fftOptionsToggle'), () => this._toggleHistogramOptions(panelId));
    optionsBtn.classList.toggle('active', state.optionsVisible);
    optionsBtn.setAttribute('aria-pressed', String(state.optionsVisible));
    actionGroup.append(
        makeButton('hist-tool-btn', i18n.t('fftResetLabel'), i18n.t('fftResetView'), () => this._resetHistogramView(panelId)),
        optionsBtn,
    );
    const status = document.createElement('span');
    status.className = 'hist-status';
    status.setAttribute('aria-live', 'polite');
    topbar.append(layoutGroup, actionGroup, status);

    // Workspace: plot area (time + splitter + histogram) and options drawer.
    const workspace = document.createElement('div');
    workspace.className = 'hist-workspace';
    const plotArea = document.createElement('div');
    plotArea.className = 'hist-plot-area';
    const timePane = document.createElement('div');
    timePane.className = 'hist-pane hist-time-pane';
    const histPane = document.createElement('div');
    histPane.className = 'hist-pane hist-hist-pane';
    const splitter = document.createElement('div');
    splitter.className = 'hist-splitter';
    splitter.setAttribute('role', 'separator');

    const timeDiv = document.createElement('div');
    timeDiv.className = 'plotly-container plotly-mode-hist-time';
    const histDiv = document.createElement('div');
    histDiv.className = 'plotly-container plotly-mode-hist-bars';
    timePane.appendChild(timeDiv);
    histPane.appendChild(histDiv);
    plotArea.append(timePane, splitter, histPane);

    const options = document.createElement('aside');
    options.className = 'hist-options fft-options';
    options.hidden = !state.optionsVisible;
    // The rail takes no width of its own, so the border between the plot
    // and the options keeps the one it has; the pill hangs off it.
    workspace.append(plotArea, createEdgeToggle({
        side: 'right',
        collapsed: !state.optionsVisible,
        hideKey: 'edgeHideOptions',
        showKey: 'edgeShowOptions',
        onToggle: () => this._toggleHistogramOptions(panelId),
    }), createAnalysisSide(topbar, options));
    container.append(workspace);
    panelEl.appendChild(container);

    plot.histogramContainer = container;
    plot.histogramDiv = histDiv;
    // Kept by reference: the phone layout lends this panel to its Analyze
    // sheet, where a lookup inside the container would no longer find it.
    plot.histogramOptionsEl = options;
    plot.div = timeDiv;

    this._renderHistogramOptionsPanel(panelId, plot);

    const config = this._getPlotlyConfig();
    Promise.all([
        Plotly.newPlot(timeDiv, this._buildHistogramTimeTraces(plot), this._buildHistogramTimeLayout(plot), config),
        Plotly.newPlot(histDiv, [], this._buildHistogramBarLayout(plot), config),
    ]).then(() => {
        this._refreshActionBtns(panelId);
        const viewPromise = restoreView ? this._restorePlotView(plot, restoreView) : Promise.resolve();
        Promise.resolve(viewPromise).then(() => {
            this._refreshTimeseriesVisuals(panelId, plot);
            // After any restored view is applied, so the focus is not undone.
            this._applyPendingAnalysisFocus(plot);
            // Ctrl+Z, on both panes; this opening view is the baseline.
            this._bindViewHistory(panelId, plot);
        });
        this._installHistogramPlotHandlers(panelId, plot);
        // Cursor capture handlers before selection handlers, so an enabled
        // cursor over a selection boundary keeps the pointer (as in Heatmap).
        this._installCursorHandlers?.(panelId, plot);
        this._installHistogramSelectionHandlers(panelId, plot);
        this._installHistogramSplitterHandlers(panelId, plot);
        this._installWheelPan(panelId, plot, plot.div, {
            finalize: (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange }),
        });
        this._installWheelPan(panelId, plot, plot.histogramDiv);
        // Right-button drag pans the same panes (Plotly's native drag ignores
        // button 2, which otherwise snaps to a zoom-box scale on release).
        this._installRightButtonPan(panelId, plot, plot.div, {
            finalize: (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange }),
        });
        this._installRightButtonPan(panelId, plot, plot.histogramDiv);
        this._syncCursorDisplay?.(panelId, plot);
        this._scheduleHistogramRecompute(panelId, { immediate: true });
        let timer;
        const ro = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                // The chart may have been rebuilt meanwhile (a signal taken
                // off), or a pane hidden: Plotly rejects a div not on screen.
                for (const div of [timeDiv, histDiv]) {
                    this._resizePlotlyDiv(div);
                }
            }, 50);
        });
        ro.observe(panelEl);
        plot.resizeObserver = ro;
    });
};

proto._installHistogramPlotHandlers = function(panelId, plot) {
    if (!plot?.div || !plot?.histogramDiv) return;
    // Keyed on the divs, not a boolean — see _installFftPlotHandlers.
    if (plot._histHandlerTimeDiv === plot.div
        && plot._histHandlerAnalysisDiv === plot.histogramDiv) return;
    plot._histHandlerTimeDiv = plot.div;
    plot._histHandlerAnalysisDiv = plot.histogramDiv;
    const bindLegend = (div, isBars) => {
        let lastShift = false;
        div.addEventListener('mousedown', event => { lastShift = !!event.shiftKey; }, { capture: true });
        div.addEventListener('contextmenu', event => {
            if (this._handleHistogramLegendContextMenu(panelId, plot, div, event)) return;
            event.preventDefault();
        });
        div.on('plotly_legendclick', (ed) => {
            if (ed.event?.button !== undefined && ed.event.button !== 0) {
                lastShift = false;
                return false;
            }
            const clickedName = ed.data?.[ed.curveNumber]?.name;
            const shiftClick = !!(ed.event?.shiftKey || lastShift);
            lastShift = false;
            this._handleHistogramLegendClick(panelId, plot, clickedName, shiftClick);
            return false;
        });
        div.on('plotly_legenddoubleclick', () => false);
        div.on('plotly_afterplot', () => {
            this._installLegendHoverHint(div);
            if (!isBars) this._refreshPanelDomOverlays(plot);
        });
    };
    bindLegend(plot.div, false);
    bindLegend(plot.histogramDiv, true);
    plot.div.on('plotly_relayout', ed => this._onRelayout(panelId, ed));
    plot.div.on('plotly_doubleclick', () => { this._autoScalePlotTimeOnly(plot); return false; });
    plot.histogramDiv.on('plotly_doubleclick', () => {
        Plotly.relayout(plot.histogramDiv, { 'xaxis.autorange': true, 'yaxis.autorange': true });
        return false;
    });
    this._installLegendHoverHint(plot.div);
    this._installLegendHoverHint(plot.histogramDiv);
};

proto._handleHistogramLegendContextMenu = function(panelId, plot, div, event) {
    const fullTrace = this._legendFullTraceFromContextEvent?.(div, event);
    const clickedName = fullTrace?.name;
    const trace = (plot.traces || []).find(t => this._traceName(t.varName, t.fileId) === clickedName);
    if (!trace) return false;
    event.preventDefault();
    event.stopPropagation();
    this._showLegendTraceMenu(event, trace, {
        onShow: () => this._setHistogramLegendSelection(panelId, plot, trace, 'show'),
        onHide: () => this._setHistogramLegendSelection(panelId, plot, trace, 'hide'),
        onOnly: () => this._setHistogramLegendSelection(panelId, plot, trace, 'only'),
        onRemove: () => this._removeHistogramTraceFromLegend(panelId, plot, trace),
    });
    return true;
};

proto._handleHistogramLegendClick = function(panelId, plot, clickedName, shiftClick = false) {
    if (!clickedName) return;
    const trace = (plot.traces || []).find(t => this._traceName(t.varName, t.fileId) === clickedName);
    if (!trace) return;
    if (shiftClick) {
        this._removeHistogramTraceFromLegend(panelId, plot, trace);
        return;
    }
    trace.visible = trace.visible === 'legendonly' ? true : 'legendonly';
    this._refreshHistogramTimePlot(panelId, plot, { preserveView: true });
    // Visible-trace count changed: refresh the drawer so the "Total" toggle
    // enables/disables correctly.
    this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

proto._setHistogramLegendSelection = function(panelId, plot, selectedTrace, action) {
    for (const trace of plot.traces || []) {
        let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
        if (action === 'show' && trace === selectedTrace) visible = true;
        if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
        if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
        trace.visible = visible;
    }
    this._refreshHistogramTimePlot(panelId, plot, { preserveView: true });
    this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

proto._removeHistogramTraceFromLegend = function(panelId, plot, trace) {
    const index = (plot.traces || []).indexOf(trace);
    if (index >= 0) plot.traces.splice(index, 1);
    if (!plot.traces.length) {
        this._clearPanel(panelId);
        return;
    }
    // Updated in place, as adding one is: a rebuild re-opened the analysis,
    // which shows the whole signal, so the zoom the user had was lost. The time
    // pane keeps its X and refits Y to the signals left; the drawer is rendered
    // again (its controls depend on how many signals there are).
    this._refreshHistogramTimePlot(panelId, plot, { preserveView: true, preserveY: false });
    this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

// ─── Time plot (top/left pane) ─────────────────────────────────────

proto._buildHistogramTimeTraces = function(plot) {
    const state = this._ensureHistogramState(plot);
    const visualRange = state.autoRangeWarning ? this._activeHistogramRange(plot) : null;
    return plot.traces
        .map((t, idx) => this._buildTimeTrace(t, visualRange, plot, idx))
        .filter(Boolean);
};

proto._buildHistogramTimeLayout = function(plot) {
    const layout = this._buildTimeLayout(plot);
    layout.shapes = this._histogramSelectionShapes(plot);
    layout.margin = { ...(layout.margin || {}), t: 8 };
    layout.hovermode = false;
    return layout;
};

proto._refreshHistogramTimePlot = function(panelId, plot = this.plots.get(panelId), options = {}) {
    if (!plot?.div || plot.mode !== 'histogram') return Promise.resolve();
    const xRange = options.preserveView ? plot.div._fullLayout?.xaxis?.range : null;
    // preserveY === false leaves Y on autorange so it takes in a signal added or
    // dropped; X keeps the zoom.
    const yRange = options.preserveView && options.preserveY !== false ? plot.div._fullLayout?.yaxis?.range : null;
    const layout = this._buildHistogramTimeLayout(plot);
    if (Array.isArray(xRange)) layout.xaxis = { ...(layout.xaxis || {}), range: xRange, autorange: false };
    if (Array.isArray(yRange)) layout.yaxis = { ...(layout.yaxis || {}), range: yRange, autorange: false };
    return Plotly.react(plot.div, this._buildHistogramTimeTraces(plot), layout, this._getPlotlyConfig())
        .then(() => {
            this._installLegendHoverHint(plot.div);
            this._installHistogramSelectionHandlers(panelId, plot);
            this._refreshTimeseriesVisuals(panelId, plot);
        });
};

// ─── Histogram bar plot (bottom/right pane) ────────────────────────

// Reuses the shared, FFT-independent time-kind detector so the start/end
// controls show a datetime-local picker (not raw epoch ms) on calendar axes.
proto._histogramUsesCalendarTime = function(plot) {
    const trace = (plot?.traces || []).find(t => this._isVisible(t)) || plot?.traces?.[0];
    return trace ? this._fftTimeKind(trace.fileId) === 'datetime' : false;
};

proto._histogramValueUnit = function(plot) {
    const units = new Set();
    for (const trace of plot?.traces || []) {
        if (!this._isVisible(trace)) continue;
        const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
        const unit = variable ? this._extractUnit(variable.description) : '';
        if (unit) units.add(unit);
    }
    if (units.size === 1) return { unit: [...units][0], mixed: false };
    if (units.size > 1) return { unit: '', mixed: true };
    return { unit: '', mixed: false };
};

// The panel's data table: the bars as they are drawn. No columns, no bars.
proto._histogramExportTable = function(plot) {
    return buildHistogramExportColumns(plot?.histogramDiv?.data, {
        unit: this._histogramValueUnit(plot).unit,
        nameFor: bar => this._traceName(bar.meta.varName, bar.meta.fileId, { units: false }),
    });
};

proto._buildHistogramBarLayout = function(plot) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const state = this._ensureHistogramState(plot);
    const { unit, mixed } = this._histogramValueUnit(plot);
    const xTitle = mixed
        ? i18n.t('histogramValueMixed')
        : (unit ? `${i18n.t('histogramValue')} [${unit}]` : i18n.t('histogramValue'));
    let yTitle = i18n.t('histogramCount');
    if (state.normalization === 'percent') yTitle = i18n.t('histogramPercent');
    else if (state.normalization === 'density') yTitle = (unit && !mixed) ? `${i18n.t('histogramDensity')} [1/${unit}]` : i18n.t('histogramDensity');
    return {
        paper_bgcolor: bg,
        plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: this.legendPosition !== 'hidden',
        legend: this._legendConfig(legendBg, gridColor),
        barmode: state.barMode === 'stacked' ? 'stack' : 'overlay',
        bargap: 0,
        xaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false, title: { text: xTitle, font: { size: 10 } } },
        yaxis: {
            gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false,
            // Log counts (View menu) bring the tails of a distribution into view.
            ...(state.yScale === 'log' ? { type: 'log' } : { type: 'linear', rangemode: 'tozero' }),
            title: { text: yTitle, font: { size: 10 } },
        },
        margin: { l: 58, r: 16, t: 8, b: 46 },
        autosize: true,
        hovermode: 'closest',
    };
};

proto._buildHistogramBarLayoutForReact = function(plot) {
    const layout = this._buildHistogramBarLayout(plot);
    const pending = plot?._histogramPendingBarView || null;
    plot._histogramPendingBarView = null;
    if (Array.isArray(pending?.xRange)) {
        layout.xaxis = { ...layout.xaxis, range: pending.xRange.slice(), autorange: false };
    }
    if (Array.isArray(pending?.yRange)) {
        layout.yaxis = { ...layout.yaxis, range: pending.yRange.slice(), autorange: false };
    }
    return layout;
};

proto._scheduleHistogramRecompute = function(panelId, options = {}) {
    const plot = this.plots.get(panelId);
    if (!plot?.histogramDiv || plot.mode !== 'histogram') return;
    clearTimeout(plot._histRecomputeTimer);
    plot._histRecomputeTimer = null;
    const run = () => {
        // Run: no longer waiting (_analysisBusy reads the timer).
        plot._histRecomputeTimer = null;
        const state = this._ensureHistogramState(plot);
        const adjusted = this._autoLimitAnalysisRange(plot, state, 'histogram');
        if (adjusted) this._updateHistogramSelectionShapes(panelId, plot);
        this._setHistogramStatus(plot, i18n.t('integralCalculating'), 'loading');
        // Give the status and any adjusted green range one frame to paint
        // before the bounded synchronous histogram passes begin.
        this._runAnalysisAfterPaint(
            plot,
            '_histRecomputeRun',
            () => plot.mode === 'histogram' && !!plot.histogramDiv,
            () => this._recomputeHistogram(panelId, plot),
        );
    };
    if (options.immediate) run();
    else plot._histRecomputeTimer = setTimeout(run, HISTOGRAM_RECOMPUTE_DEBOUNCE_MS);
};

// Collect the finite-and-invalid value samples of one trace within the active
// temporal range (eager transformed data: crop/gain/offset/data-tools applied).
proto._histogramSamplesForTrace = function(trace, range) {
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    if (!values || !values.length) return [];
    if (!range) return values;
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    if (!times || times.length !== values.length) return values;
    let [lo, hi] = range;
    if (lo > hi) [lo, hi] = [hi, lo];
    const start = Math.max(0, Math.min(values.length, this._lowerBound(times, lo)));
    const end = Math.max(start, Math.min(values.length, this._upperBound(times, hi)));
    // The selected count was already preflighted. Slice only those samples:
    // scanning the complete 160M-point source here defeated the range cap.
    return values.slice(start, end);
};

// Where those samples are, without copying them: the trace's values and the
// index range of the active temporal range.
proto._histogramSpanForTrace = function(trace, range) {
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    if (!values || !values.length) return { values: [], start: 0, end: 0 };
    const whole = { values, start: 0, end: values.length };
    if (!range) return whole;
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    if (!times || times.length !== values.length) return whole;
    let [lo, hi] = range;
    if (lo > hi) [lo, hi] = [hi, lo];
    const start = Math.max(0, Math.min(values.length, this._lowerBound(times, lo)));
    const end = Math.max(start, Math.min(values.length, this._upperBound(times, hi)));
    return { values, start, end };
};

// The samples and finite stats of one in-memory trace. Many samples: a copy
// of them made a block at a time, and the stats on the compute worker (the
// copy comes back with them, to be counted next) — `owned` says the samples
// are that copy, free to hand to another job. Few: where they are.
proto._histogramEagerStats = async function(trace, range, { computeQuartiles, signal }) {
    const span = this._histogramSpanForTrace(trace, range);
    if (this._analysisUsesWorker?.(span.end - span.start)) {
        const [copy] = await this._analysisRowsForWorker([span.values], span.start, span.end, signal);
        const done = await this._histogramStatsJob(copy, { computeQuartiles, signal });
        return { samples: done.values, stat: done.stat, owned: true };
    }
    const samples = this._histogramSamplesForTrace(trace, range);
    return { samples, stat: histogramStatsOf({ values: samples, computeQuartiles }), owned: false };
};

proto._recomputeHistogram = async function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.histogramDiv || plot.mode !== 'histogram') return;
    const token = (plot._histToken || 0) + 1;
    plot._histToken = token;
    // A recompute supersedes the one still reading a lazy file.
    plot._histAbort?.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    plot._histAbort = controller;
    try {
        // A lazy file whose axis is the row number must be counted before its
        // domain can be told; counted once, then this pass runs again.
        const uncounted = [...new Set((plot.traces || []).filter(trace => isLazyTrace(this, trace)).map(trace => trace.fileId))]
            .filter(fileId => this._needsLazyRowCount(fileId));
        if (uncounted.length) {
            await Promise.all(uncounted.map(fileId => this._ensureLazyRowCount(fileId)));
            if (plot._histToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'histogram') return;
            return this._recomputeHistogram(panelId, plot);
        }
        await this._recomputeHistogramNow(panelId, plot, token, controller?.signal || null);
    } catch (err) {
        if (err?.name === 'AbortError' || plot._histToken !== token) return;
        console.warn('Histogram: could not compute', err);
        this._setHistogramStatus(plot, '', 'warning', [`${i18n.t('histogramLazyFailed')}: ${err?.message || err}`]);
    } finally {
        if (plot._histAbort === controller) plot._histAbort = null;
    }
};

proto._recomputeHistogramNow = async function(panelId, plot, token, signal) {
    const state = this._ensureHistogramState(plot);
    const range = state.rangeFull ? null : this._activeHistogramRange(plot);
    const allTraces = plot.traces || [];
    const warnings = state.autoRangeWarning ? [state.autoRangeWarning] : [];
    const config = this._getPlotlyConfig();

    if (!allTraces.length) {
        this._setHistogramStatus(plot, i18n.t('fftNoVisibleTraces'), 'muted');
        Plotly.react(plot.histogramDiv, [], this._buildHistogramBarLayoutForReact(plot), config);
        return;
    }

    // A lazy trace is read over every row of its file; one with no exact
    // source (its values exist only on the overview) is refused rather than
    // histogrammed from the overview. Hidden (legendonly) traces are KEPT so
    // their legend entry stays greyed instead of vanishing when toggled.
    const usable = [];
    const lazy = [];
    for (const trace of allTraces) {
        if (isLazyTrace(this, trace)) {
            if (!this._lazyHistogramTraceHasSource(trace)) {
                if (this._isVisible(trace)) warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${i18n.t('histogramLazyUnsupported')}`);
                continue;
            }
            lazy.push(trace);
        }
        usable.push(trace);
    }
    if (!usable.length) {
        this._setHistogramStatus(plot, '', 'warning', warnings);
        state.warnings = warnings;
        Plotly.react(plot.histogramDiv, [], this._buildHistogramBarLayoutForReact(plot), config);
        return;
    }

    // Pass 1: per-trace samples + finite stats for every eager trace. This is
    // the part whose cost scales with the range, so it is what the auto-limit
    // reconsider measures.
    const byTrace = new Map();
    const eager = usable.filter(trace => !lazy.includes(trace));
    // The quartiles only choose an automatic bin count: with the bins set by
    // hand nothing reads them, and sorting the samples for them is the larger
    // half of this pass.
    const computeQuartiles = state.binMode === 'auto';
    if (eager.length) {
        const measured = await this._measureAnalysisKernelAsync(panelId, plot, async () => {
            for (const trace of eager) {
                byTrace.set(trace, await this._histogramEagerStats(trace, range, { computeQuartiles, signal }));
            }
        }, warnings);
        if (plot._histToken !== token) return;
        // The measurement widened the range and rescheduled; this pass is stale.
        if (measured.superseded) return;
    }
    // The same for the lazy traces, over every row of their files.
    const progress = (rows) => {
        if (plot._histToken !== token) return;
        this._setHistogramStatus(plot, i18n.t('histogramLazyReading').replace('{rows}', i18n.formatNumber(rows)), 'loading');
    };
    let lazyStats = null;
    if (lazy.length) {
        lazyStats = await this._lazyHistogramStats(lazy, range, { needQuartiles: state.binMode === 'auto', signal, onRows: progress });
        if (plot._histToken !== token) return;
        for (const trace of lazy) {
            const { stat, finite } = lazyStats.get(trace);
            byTrace.set(trace, { samples: null, finite, stat });
        }
    }
    const perTrace = usable.map(trace => ({ trace, ...byTrace.get(trace), visible: this._isVisible(trace), lazy: lazy.includes(trace) }));

    // Edges come from VISIBLE traces with finite data, so hiding a trace never
    // shifts the others' bins. If everything is hidden, fall back to all finite
    // traces so real (legendonly) bars still render and keep their legend entry
    // — an EMPTY bar produces no legend entry in Plotly.
    const placeholderBar = (p) => ({
        type: 'bar', x: [], y: [],
        name: this._traceName(p.trace.varName, p.trace.fileId),
        visible: p.trace.visible ?? true,
        marker: { color: p.trace.color },
    });
    let statsForEdges = perTrace.filter(p => p.visible && p.stat.nFinite > 0).map(p => p.stat);
    if (!statsForEdges.length) statsForEdges = perTrace.filter(p => p.stat.nFinite > 0).map(p => p.stat);

    if (!statsForEdges.length) {
        // No finite data in any trace at all.
        for (const p of perTrace) warnings.push(`${this._traceName(p.trace.varName, p.trace.fileId)}: ${i18n.t('histogramNoFinite')}`);
        plot._histSummary = [];
        state.warnings = warnings;
        if (plot._histToken !== token) return;
        Plotly.react(plot.histogramDiv, [], this._buildHistogramBarLayoutForReact(plot), config);
        this._setHistogramStatus(plot, '', 'warning', warnings);
        return;
    }

    // Shared edges for every trace.
    const spec = resolveHistogramEdges(statsForEdges, {
        binMode: state.binMode,
        binCount: state.binCount,
        binWidth: state.binWidth,
        valueRangeMode: state.valueRangeMode,
        valueMin: state.valueMin,
        valueMax: state.valueMax,
        autoMaxBins: HISTOGRAM_AUTO_MAX_BINS,
        manualMaxBins: HISTOGRAM_MANUAL_MAX_BINS,
    });
    if (!spec.ok) {
        this._setHistogramStatus(plot, i18n.t(`histogramErr_${spec.reason}`) || spec.reason, 'error');
        return; // keep previous bars
    }
    if (plot._histToken !== token) return;

    const { centers, widths } = histogramBinGeometry(spec.edges);
    const { unit, mixed } = this._histogramValueUnit(plot);
    if (mixed) warnings.push(i18n.t('histogramMixedUnits'));

    // Pre-pass: count every finite trace and accumulate the combined binned
    // total (needed before normalization so a Stacked view can normalize
    // against the combined population and the stack tops stay coherent). A
    // lazy trace is counted from the values its stats pass kept, or by one
    // more pass over its file past the quartile limit.
    const lazyToCount = perTrace.filter(p => p.lazy && p.stat.nFinite > 0);
    const lazyCounts = lazyToCount.length
        ? await this._lazyHistogramCounts(lazyToCount.map(p => ({ trace: p.trace, finite: p.finite })), range, spec, { signal, onRows: progress })
        : null;
    if (plot._histToken !== token) return;
    // An in-memory trace whose samples are a copy made for the worker is
    // counted there; the others where they are.
    await Promise.all(perTrace.map(async (p) => {
        if (p.stat.nFinite <= 0) p.counted = null;
        else if (p.lazy) p.counted = lazyCounts.get(p.trace);
        else if (p.owned) p.counted = await this._histogramCountsJob(p.samples, spec, { signal });
        else p.counted = histogramCountsOf({ values: p.samples, spec });
        // Counted: the samples are not read again.
        p.samples = null;
    }));
    if (plot._histToken !== token) return;
    let totalBinned = 0;
    for (const p of perTrace) {
        if (p.counted && p.visible) totalBinned += p.counted.nBinned;
    }

    // Pass 2: normalization → bars. Every trace stays in the data (hidden
    // ones as legendonly) so its legend entry persists. Stacked normalizes each
    // bar against the combined total so the stacked columns sum coherently.
    const stacked = state.barMode === 'stacked';
    const bars = [];
    const summary = [];
    const pickY = (norm) => state.normalization === 'percent' ? norm.percent
        : state.normalization === 'density' ? norm.density
        : norm.count;
    for (const { trace, counted, stat, visible } of perTrace) {
        const name = this._traceName(trace.varName, trace.fileId);
        if (!counted) {
            bars.push(placeholderBar({ trace }));
            if (visible) warnings.push(`${name}: ${i18n.t('histogramNoFinite')}`);
            continue;
        }
        const denom = stacked ? totalBinned : counted.nBinned;
        const norm = normalizeHistogramCounts(counted.counts, spec.edges, counted.nBinned, denom);
        const y = pickY(norm);
        // [lo, hi, count, percent, density, last bin?] and then the same bin as
        // the hover reads it (utils/readout-format.js): the edges with the
        // digits the bin width needs and the signal's unit, the count as a
        // count, the percentage with four digits.
        const valueUnit = this._extractUnit(this.files.get(trace.fileId)?.data?.variables?.[trace.varName]?.description || '');
        const format = i18n.numberFormat;
        const customdata = [];
        for (let i = 0; i < spec.k; i++) {
            const lo = spec.edges[i];
            const hi = spec.edges[i + 1];
            const last = i === spec.k - 1;
            const edge = value => formatReadout(value, { unit: valueUnit, resolution: Math.abs(hi - lo) || null, format });
            const interval = `[${this._escapeHTML(edge(lo))}, ${this._escapeHTML(edge(hi))}${last ? ']' : ')'}`;
            customdata.push([
                lo, hi, norm.count[i], norm.percent[i], norm.density[i], last,
                interval,
                this._escapeHTML(i18n.formatNumber(norm.count[i])),
                this._escapeHTML(formatReadout(norm.percent[i], { unit: '%', format })),
            ]);
        }
        bars.push({
            type: 'bar',
            x: Array.from(centers),
            y: Array.from(y),
            width: Array.from(widths),
            name,
            visible: trace.visible ?? true,
            // Which signal it is, for the CSV's headers.
            meta: { fileId: trace.fileId, varName: trace.varName },
            // Semi-transparent, so overlaid distributions read through each
            // other and a stack still shows its parts.
            marker: { color: trace.color, opacity: HISTOGRAM_DEFAULT_OPACITY, line: { color: trace.color, width: 1 } },
            customdata,
            hovertemplate: `<b>%{fullData.name}</b><br>%{customdata[6]}<br>${i18n.t('histogramCount')} = %{customdata[7]}<br>${i18n.t('histogramPercent')} = %{customdata[8]}<extra></extra>`,
        });
        // `fileId`, `varName` and `counts` are for a command's summary of the
        // result (src/ai/result-summary.js); the panel reads the rest.
        if (visible) summary.push({ name, fileId: trace.fileId, varName: trace.varName, nFinite: stat.nFinite, nInvalid: stat.nInvalid, nBinned: counted.nBinned, underflow: counted.underflow, overflow: counted.overflow, counts: counted.counts });
    }

    state.warnings = warnings;
    plot._histSummary = summary;
    plot._histSpec = spec;
    if (plot._histToken !== token) return;

    Plotly.react(plot.histogramDiv, bars, this._buildHistogramBarLayoutForReact(plot), config).then(() => {
        this._installLegendHoverHint(plot.histogramDiv);
        this._syncHistogramSummary(plot, spec, unit);
    });

    let methodLabel = `${i18n.t(`histogramMethod_${spec.method}`) || spec.method} · ${spec.k} ${i18n.t('histogramBinsShort')}`;
    // Past the quartile limit the bin width of Freedman-Diaconis comes from
    // quartiles of a sample (utils/histogram.js): said, as the counts are not.
    let hint = '';
    if (spec.method === 'fd' && spec.quartilesApprox) {
        const n = i18n.formatNumber(HISTOGRAM_EXACT_QUANTILE_MAX_N);
        methodLabel += ` · ${i18n.t('histogramQuartilesSampled').replaceAll('{n}', n)}`;
        hint = i18n.t('histogramQuartilesSampledHint').replaceAll('{n}', n);
    }
    this._setHistogramStatus(plot, methodLabel, warnings.length ? 'warning' : 'ready', warnings, hint);
};

// The topbar carries a short summary; warning prose — which can run to a full
// paragraph — goes to the drawer box, exactly as FFT, Heatmap, Profile and
// Integral do. The bar only points there and keeps the text as its tooltip.
proto._setHistogramStatus = function(plot, text, kind = 'muted', warnings = [], hint = '') {
    // While it loads, the shared computing pill with its Cancel button.
    this._noteAnalysisStatus?.(plot, kind, { label: text });
    const list = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
    plot._histogramWarningMessage = list.join(' | ');
    plot._histogramStatusKind = list.length ? 'warning' : kind;
    const status = plot?.histogramContainer?.querySelector('.hist-status');
    if (status) {
        const pointer = list.length ? i18n.t('histogramWarningSeePanel') : '';
        status.textContent = [text, pointer].filter(Boolean).join(' · ');
        status.className = `hist-status hist-status-${plot._histogramStatusKind}`;
        status.title = plot._histogramWarningMessage || hint || text || '';
    }
    this._syncHistogramMessage(plot);
};

proto._syncHistogramMessage = function(plot) {
    const box = this._histogramOptionsPanel(plot)?.querySelector('.hist-message');
    if (!box) return;
    const warning = plot._histogramWarningMessage || '';
    const kind = plot._histogramStatusKind || 'muted';
    const show = !!warning && kind === 'warning';
    box.hidden = !show;
    box.textContent = show ? warning : '';
    box.className = `fft-message hist-message fft-message-${kind}`;
};

// ─── Temporal selection (Todo / Selección) — mechanics mirror FFT ──

proto._histogramDomain = function(plot) {
    const arrays = [];
    for (const trace of plot?.traces || []) {
        const values = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        if (values?.length) arrays.push(values);
        // A lazy file's overview is a sample of its rows: its ends are the
        // file's, read from the metadata.
        if (isLazyTrace(this, trace)) {
            const extent = this._lazyHistogramTimeExtent?.(trace.fileId);
            if (extent?.length) arrays.push(extent);
        }
    }
    const extent = this._finiteSortedExtent(arrays);
    return extent ? { min: extent.min, max: extent.max } : null;
};

proto._activeHistogramRange = function(plot) {
    const state = this._ensureHistogramState(plot);
    const domain = this._histogramDomain(plot);
    if (state.rangeFull) {
        if (domain && Number.isFinite(domain.min) && Number.isFinite(domain.max)) return [domain.min, domain.max];
        return [0, 1];
    }
    let lo = hasFinite(state.x1) ? Number(state.x1) : NaN;
    let hi = hasFinite(state.x2) ? Number(state.x2) : NaN;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    if (lo > hi) [lo, hi] = [hi, lo];
    if (domain) { lo = Math.max(domain.min, Math.min(domain.max, lo)); hi = Math.max(domain.min, Math.min(domain.max, hi)); }
    return [lo, hi];
};

proto._histogramSelectionShapes = function(plot) {
    if (this._ensureHistogramState(plot).rangeFull) return [];
    const [lo, hi] = this._activeHistogramRange(plot);
    const firstTrace = plot.traces?.[0];
    const timeVar = firstTrace ? this._getTimeVar(firstTrace.fileId) : null;
    const x0 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, lo, timeVar) : lo;
    const x1 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, hi, timeVar) : hi;
    // Green selection so it never reads as the amber Missing/NaN wash.
    const color = '#43a047';
    return [
        { type: 'rect', xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: 'rgba(67,160,71,0.14)', line: { width: 0 }, layer: 'below' },
        { type: 'line', xref: 'x', yref: 'paper', x0, x1: x0, y0: 0, y1: 1, line: { color, width: 2 } },
        { type: 'line', xref: 'x', yref: 'paper', x0: x1, x1, y0: 0, y1: 1, line: { color, width: 2 } },
    ];
};

proto._updateHistogramSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
    // `_fullLayout` is Plotly still owning this div: a relayout on one it
    // has already torn down throws inside Plotly (#399, as in the FFT).
    if (!plot?.div?._fullLayout || plot.mode !== 'histogram') return;
    Plotly.relayout(plot.div, { shapes: this._histogramSelectionShapes(plot) });
    this._syncHistogramOptionsPanel(plot);
};

proto._installHistogramSelectionHandlers = function(panelId, plot) {
    if (!plot?.div || plot._histSelectionDiv === plot.div) return;
    plot._histSelectionDiv = plot.div;
    let dragging = null;
    const hitTest = (event) => {
        if (this._ensureHistogramState(plot).rangeFull) return null;
        if (!this._eventInsidePlotArea(plot.div, event)) return null;
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x)) return null;
        const domain = this._histogramDomain(plot);
        if (!domain) return null;
        const [lo, hi] = this._activeHistogramRange(plot);
        const xa = plot.div._fullLayout?.xaxis;
        const span = Math.abs(this._coerceAxisValue(xa?.range?.[1]) - this._coerceAxisValue(xa?.range?.[0])) || Math.abs(hi - lo) || 1;
        const tolerance = Math.max((12 / (xa?._length || 1)) * span, span * 1e-6);
        const nearLeft = Math.abs(x - lo) <= tolerance;
        const nearRight = Math.abs(x - hi) <= tolerance;
        if (nearLeft || nearRight) return nearLeft ? 'left' : 'right';
        const domainSpan = Math.abs(domain.max - domain.min) || 1;
        if (x >= lo && x <= hi && Math.abs(hi - lo) < domainSpan - tolerance) return 'move';
        return null;
    };
    const setCursorHint = (hit) => {
        plot.div.classList.toggle('fft-cursor-ew', hit === 'left' || hit === 'right');
        plot.div.classList.toggle('fft-cursor-grab', hit === 'move');
    };
    plot.div.addEventListener('mousemove', event => { if (!dragging) setCursorHint(hitTest(event)); });
    plot.div.addEventListener('mouseleave', () => { if (!dragging && plot.div) setCursorHint(null); });
    const onDown = (event) => {
        if (event.button !== 0) return;
        const hit = hitTest(event);
        if (!hit) return;
        const x = this._eventToXValue(plot.div, event);
        const [lo, hi] = this._activeHistogramRange(plot);
        dragging = { hit, startX: x, startLo: lo, startHi: hi };
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        document.body.classList.add('fft-selection-dragging');
        document.body.classList.toggle('fft-selection-moving', hit === 'move');
    };
    plot.div.addEventListener('mousedown', onDown, true);
    const onMove = event => {
        if (!dragging || !plot.div) return;
        const domain = this._histogramDomain(plot);
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x) || !domain) return;
        const state = this._ensureHistogramState(plot);
        let lo = dragging.startLo;
        let hi = dragging.startHi;
        if (dragging.hit === 'left') lo = x;
        else if (dragging.hit === 'right') hi = x;
        else {
            let delta = x - dragging.startX;
            if (dragging.startLo + delta < domain.min) delta = domain.min - dragging.startLo;
            if (dragging.startHi + delta > domain.max) delta = domain.max - dragging.startHi;
            lo = dragging.startLo + delta;
            hi = dragging.startHi + delta;
        }
        if (lo > hi) [lo, hi] = [hi, lo];
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        state.x1 = Math.max(domain.min, Math.min(domain.max, lo));
        state.x2 = Math.max(domain.min, Math.min(domain.max, hi));
        this._updateHistogramSelectionShapes(panelId, plot);
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = null;
        document.body.classList.remove('fft-selection-dragging');
        document.body.classList.remove('fft-selection-moving');
        if (plot.div) setCursorHint(null);
        this._scheduleHistogramRecompute(panelId);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._histSelectionDocListeners = { move: onMove, up: onUp };
    // A finger drags the same band: see _alsoDragWithTouch (#110).
    this._alsoDragWithTouch(plot.div, plot, '_histSelectionTouchDiv', { hitTest, onDown, onMove, onUp });
};

proto._setHistogramRangeMode = function(panelId, full) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureHistogramState(plot);
    if (state.rangeFull === full) return;
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = full;
    if (!full) {
        // Initialize the selection from the currently visible time span.
        const xa = plot.div?._fullLayout?.xaxis;
        const domain = this._histogramDomain(plot);
        let lo = this._coerceAxisValue(xa?.range?.[0]);
        let hi = this._coerceAxisValue(xa?.range?.[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
        if (domain) { lo = Math.max(domain.min, Math.min(domain.max, lo)); hi = Math.max(domain.min, Math.min(domain.max, hi)); }
        if (lo > hi) [lo, hi] = [hi, lo];
        state.x1 = lo;
        state.x2 = hi;
    }
    this._updateHistogramSelectionShapes(panelId, plot);
    this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

// ─── Layout / splitter / options toggle (mirror FFT) ───────────────

proto._setHistogramLayout = function(panelId, layout) {
    const plot = this.plots.get(panelId);
    if (!plot?.histogramContainer || !HIST_LAYOUTS.has(layout)) return;
    this._ensureHistogramState(plot).layout = layout;
    plot.histogramContainer.classList.toggle('hist-layout-horizontal', layout === 'horizontal');
    plot.histogramContainer.classList.toggle('hist-layout-vertical', layout === 'vertical');
    this._resizePlotlyDiv(plot.div);
    this._resizePlotlyDiv(plot.histogramDiv);
};

proto._toggleHistogramTimeSeries = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.histogramContainer) return;
    const state = this._ensureHistogramState(plot);
    state.timeSeriesHidden = !state.timeSeriesHidden;
    plot.histogramContainer.classList.toggle('hist-time-series-hidden', state.timeSeriesHidden);
    const button = plot.histogramContainer.querySelector('.hist-time-series-btn');
    if (button) {
        button.classList.toggle('active', state.timeSeriesHidden);
        button.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    }
    if (!state.timeSeriesHidden && plot.div) {
        this._resizePlotlyDiv(plot.div);
        this._refreshPanelDomOverlays(plot);
    }
    if (plot.histogramDiv) this._resizePlotlyDiv(plot.histogramDiv);
    // The analysis pane's floating fit buttons go when it is the only pane
    // left: the toolbar's are then its own.
    this._refreshAnalysisFitButtons(plot);
};

proto._toggleHistogramOptions = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.histogramContainer) return;
    const state = this._ensureHistogramState(plot);
    state.optionsVisible = !state.optionsVisible;
    syncEdgeToggle(plot.histogramContainer, !state.optionsVisible);
    const options = this._histogramOptionsPanel(plot);
    if (options) options.hidden = !state.optionsVisible;
    const optionsBtn = plot.histogramContainer.querySelector('.hist-options-btn');
    if (optionsBtn) {
        optionsBtn.classList.toggle('active', state.optionsVisible);
        optionsBtn.setAttribute('aria-pressed', String(state.optionsVisible));
    }
    this._resizePlotlyDiv(plot.div);
    this._resizePlotlyDiv(plot.histogramDiv);
};

proto._resetHistogramView = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;
    const state = this._ensureHistogramState(plot);
    state.rangeFull = true;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.autoRangeWarning = null;
    state.x1 = null;
    state.x2 = null;
    state.valueRangeMode = 'auto';
    state.valueMin = null;
    state.valueMax = null;
    this._updateHistogramSelectionShapes(panelId, plot);
    this._renderHistogramOptionsPanel(panelId, plot);
    this._autoScalePlotTimeOnly(plot);
    if (plot.histogramDiv) Plotly.relayout(plot.histogramDiv, { 'xaxis.autorange': true, 'yaxis.autorange': true });
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

proto._autoScaleHistogramPanel = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div) return Promise.resolve();
    const timePromise = this._autoScalePlotTimeOnly(plot);
    const histogramPromise = plot.histogramDiv
        ? Plotly.relayout(plot.histogramDiv, { 'xaxis.autorange': true, 'yaxis.autorange': true })
        : Promise.resolve();
    return Promise.all([timePromise, histogramPromise]);
};

// The settings the options panel changes, each as its control does: the
// panel calls this, and so does a command (src/ai/commands.js). A choice
// between modes (bins, value range, normalization, bars) recomputes at once
// and rebuilds the panel where it shows other fields; a typed number waits
// for the debounce. A value the control would not take is ignored, as there.
proto._setHistogramOptions = function(panelId, patch = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureHistogramState(plot);
    let changed = false;
    let immediate = false;
    let rebuild = false;
    const set = (key, value) => {
        if (state[key] === value) return;
        state[key] = value;
        changed = true;
    };
    for (const [key, value] of Object.entries(patch)) {
        if (key === 'binMode' && HISTOGRAM_BIN_MODES.has(value) && state.binMode !== value) {
            set('binMode', value);
            // Seed a sensible bin width from the last resolved edges so the
            // field is never empty (which would read as an error).
            if (value === 'width' && !(Number(state.binWidth) > 0)) {
                const w = plot._histSpec?.width;
                if (Number.isFinite(w) && w > 0) state.binWidth = w;
            }
            immediate = rebuild = true;
        } else if (key === 'binCount') {
            const n = Number(value);
            if (Number.isInteger(n) && n >= 1 && n <= HISTOGRAM_MANUAL_MAX_BINS) set('binCount', n);
        } else if (key === 'binWidth') {
            set('binWidth', finiteOrNull(value));
        } else if (key === 'valueRangeMode' && HISTOGRAM_VALUE_RANGE_MODES.has(value) && state.valueRangeMode !== value) {
            set('valueRangeMode', value);
            // Pre-fill Manual min/max with the current data range so the fields
            // are never empty (the auto spec's lo/hi are the signals' min/max).
            if (value === 'manual') {
                const spec = plot._histSpec;
                if (spec && Number.isFinite(spec.lo) && Number.isFinite(spec.hi)) {
                    if (state.valueMin == null) state.valueMin = spec.lo;
                    if (state.valueMax == null) state.valueMax = spec.hi;
                }
            }
            immediate = rebuild = true;
        } else if (key === 'valueMin' || key === 'valueMax') {
            set(key, finiteOrNull(value));
        } else if (key === 'normalization' && HISTOGRAM_NORMALIZATIONS.has(value)) {
            if (state.normalization !== value) immediate = true;
            set('normalization', value);
        } else if (key === 'barMode' && HISTOGRAM_BAR_MODES.has(value)) {
            if (state.barMode !== value) immediate = rebuild = true;
            set('barMode', value);
        } else if (key === 'yScale' && (value === 'log' || value === 'linear') && state.yScale !== value) {
            // The View menu's toggle: the axis changes, nothing is recomputed.
            this._toggleHistogramLogY(panelId);
        }
    }
    if (!changed) return;
    if (rebuild) this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, immediate ? { immediate: true } : {});
};

// The range the histogram reads, as the range section sets it: the whole
// signal, or [x1, x2] on the time axis (seconds, or milliseconds since 1970 on
// a calendar axis), kept inside the signal. The user's from here on.
proto._setHistogramRange = function(panelId, { full = true, x1 = null, x2 = null } = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    if (full) {
        this._setHistogramRangeMode(panelId, true);
        return;
    }
    const state = this._ensureHistogramState(plot);
    const domain = this._histogramDomain(plot);
    const clamp = (value) => (domain ? Math.max(domain.min, Math.min(domain.max, value)) : value);
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = false;
    state.x1 = clamp(Math.min(x1, x2));
    state.x2 = clamp(Math.max(x1, x2));
    this._updateHistogramSelectionShapes(panelId, plot);
    this._renderHistogramOptionsPanel(panelId, plot);
    this._scheduleHistogramRecompute(panelId, { immediate: true });
};

/** Toggle log counts (View menu). The Y window is refitted in the new scale. */
proto._toggleHistogramLogY = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'histogram') return;
    const state = this._ensureHistogramState(plot);
    state.yScale = state.yScale === 'log' ? 'linear' : 'log';
    if (plot.histogramDiv) {
        const log = state.yScale === 'log';
        Plotly.relayout(plot.histogramDiv, {
            'yaxis.type': log ? 'log' : 'linear',
            'yaxis.rangemode': log ? 'normal' : 'tozero',
            'yaxis.autorange': true,
        });
    }
    this._syncMarksControls?.(panelId);
};

// Per-axis auto-fit for the histogram pane (X = values, Y = counts/density).
proto._autoScaleHistogramAxis = function(plot, axis) {
    if (!plot?.histogramDiv) return Promise.resolve();
    return Plotly.relayout(plot.histogramDiv, axis === 'x'
        ? { 'xaxis.autorange': true }
        : { 'yaxis.autorange': true });
};

proto._installHistogramSplitterHandlers = function(panelId, plot) {
    const splitter = plot?.histogramContainer?.querySelector('.hist-splitter');
    if (!splitter || splitter._histBound) return;
    splitter._histBound = true;
    let dragging = false;
    const apply = (event) => {
        if (!plot.histogramContainer) return;
        const state = this._ensureHistogramState(plot);
        const area = plot.histogramContainer.querySelector('.hist-plot-area');
        const rect = area?.getBoundingClientRect();
        if (!rect?.width || !rect?.height) return;
        const fraction = state.layout === 'vertical'
            ? (event.clientY - rect.top) / rect.height
            : (event.clientX - rect.left) / rect.width;
        state.split = Math.max(0.2, Math.min(0.8, fraction));
        plot.histogramContainer.style.setProperty('--hist-split', `${Math.round(state.split * 1000) / 10}%`);
        this._resizePlotlyDiv(plot.div);
        this._resizePlotlyDiv(plot.histogramDiv);
    };
    splitter.addEventListener('mousedown', event => { dragging = true; event.preventDefault(); document.body.classList.add('fft-split-dragging'); });
    const onMove = event => { if (dragging) apply(event); };
    const onUp = () => { dragging = false; document.body.classList.remove('fft-split-dragging'); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._histSplitterDocListeners = { move: onMove, up: onUp };
    void panelId;
};

// ─── Options drawer ────────────────────────────────────────────────

proto._histogramOptionsPanel = function(plot) {
    return plot?.histogramOptionsEl || plot?.histogramContainer?.querySelector('.hist-options') || null;
};

proto._renderHistogramOptionsPanel = function(panelId, plot) {
    const state = this._ensureHistogramState(plot);
    const options = this._histogramOptionsPanel(plot);
    if (!options) return;
    options.innerHTML = '';
    const message = document.createElement('div');
    message.className = 'fft-message hist-message';
    message.hidden = true;
    options.appendChild(message);
    this._syncHistogramMessage(plot);

    const section = (titleKey) => {
        const h = document.createElement('div');
        h.className = 'fft-options-subtitle';
        h.textContent = i18n.t(titleKey);
        options.appendChild(h);
    };
    const row = (labelText, control, tooltip, className = 'fft-option-row hist-option-row') => {
        const label = document.createElement('label');
        label.className = className;
        if (tooltip) label.title = tooltip;
        const span = document.createElement('span');
        span.textContent = labelText;
        label.append(span, control);
        options.appendChild(label);
        return label;
    };
    // Segmented control that updates its own active button on click (so the
    // highlight follows the selection without a full drawer re-render).
    const segmented = (items, current, onPick, classes = {}) => {
        const { wrapperClass = 'hist-segmented', buttonClass = 'hist-seg-btn' } = classes;
        const wrap = document.createElement('div');
        wrap.className = wrapperClass;
        const btns = [];
        for (const item of items) {
            const btn = document.createElement('button');
            btn.type = 'button';
            if (buttonClass) btn.className = buttonClass;
            btn.textContent = item.label;
            if (item.title) btn.title = item.title;
            if (item.disabled) { btn.disabled = true; btn.classList.add('disabled'); }
            const active = item.value === current;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
            btn.addEventListener('click', () => {
                if (item.disabled) return;
                btns.forEach(b => { const on = b === btn; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
                onPick(item.value);
            });
            btns.push(btn);
            wrap.appendChild(btn);
        }
        return wrap;
    };
    const numberInput = (value, onChange, opts = {}) => {
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'fft-number-input';
        input.step = 'any';
        if (opts.min != null) input.min = String(opts.min);
        if (value != null && value !== '') input.value = String(value);
        if (opts.disabled) input.disabled = true;
        input.addEventListener('change', () => onChange(input.value));
        return input;
    };

    // Temporal scope — the shared range block (analysis-range-methods.js), so
    // it IS the block every other analysis has rather than a copy of it.
    const domain = this._histogramDomain(plot);
    const isCal = this._histogramUsesCalendarTime(plot);
    const clamped = (value) => {
        if (value === null) return null;
        return domain ? Math.max(domain.min, Math.min(domain.max, value)) : value;
    };
    const writeBound = (key, value) => {
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        state[key] = clamped(value);
        this._updateHistogramSelectionShapes(panelId, plot);
    };
    const [rangeLo, rangeHi] = this._activeHistogramRange(plot);
    options.appendChild(this._buildAnalysisRangeSection({
        prefix: 'hist',
        rangeFull: state.rangeFull,
        lo: rangeLo,
        hi: rangeHi,
        domain,
        calendar: isCal,
        onMode: (full) => this._setHistogramRangeMode(panelId, full),
        onType: (key, value) => {
            writeBound(key, value);
            this._scheduleHistogramRecompute(panelId);
        },
        onSlide: (key, value) => writeBound(key, value),
        onCommit: () => this._scheduleHistogramRecompute(panelId),
    }));

    // Bins.
    section('histogramBins');
    options.appendChild(segmented(
        [
            { label: i18n.t('histogramBinAuto'), value: 'auto', title: i18n.t('histogramBinAutoTip') },
            { label: i18n.t('histogramBinCount'), value: 'count', title: i18n.t('histogramBinCountTip') },
            { label: i18n.t('histogramBinWidth'), value: 'width', title: i18n.t('histogramBinWidthTip') },
        ],
        state.binMode,
        (mode) => this._setHistogramOptions(panelId, { binMode: mode }),
    ));
    if (state.binMode === 'count') {
        row(i18n.t('histogramBinCount'), numberInput(state.binCount, (v) => {
            this._setHistogramOptions(panelId, { binCount: Number(v) });
        }, { min: 1 }), i18n.t('histogramBinCountTip'));
    } else if (state.binMode === 'width') {
        row(i18n.t('histogramBinWidth'), numberInput(state.binWidth ?? '', (v) => {
            this._setHistogramOptions(panelId, { binWidth: finiteOrNull(v) });
        }, { min: 0 }), i18n.t('histogramBinWidthTip'));
    }

    // Value range.
    section('histogramValueRange');
    options.appendChild(segmented(
        [
            { label: i18n.t('histogramRangeAuto'), value: 'auto', title: i18n.t('histogramRangeAutoTip') },
            { label: i18n.t('histogramRangeManual'), value: 'manual', title: i18n.t('histogramRangeManualTip') },
        ],
        state.valueRangeMode,
        (mode) => this._setHistogramOptions(panelId, { valueRangeMode: mode }),
    ));
    if (state.valueRangeMode === 'manual') {
        row(i18n.t('histogramValueMin'), numberInput(state.valueMin == null ? '' : formatHistInputValue(state.valueMin), (v) => this._setHistogramOptions(panelId, { valueMin: finiteOrNull(v) })));
        row(i18n.t('histogramValueMax'), numberInput(state.valueMax == null ? '' : formatHistInputValue(state.valueMax), (v) => this._setHistogramOptions(panelId, { valueMax: finiteOrNull(v) })));
    }

    // Normalization + bars.
    section('histogramNormalization');
    options.appendChild(segmented(
        [
            { label: i18n.t('histogramCount'), value: 'count' },
            { label: i18n.t('histogramPercentShort'), value: 'percent' },
            { label: i18n.t('histogramDensity'), value: 'density' },
        ],
        state.normalization,
        (mode) => this._setHistogramOptions(panelId, { normalization: mode }),
    ));
    // Stacked needs at least two visible signals to mean anything.
    const visibleCount = (plot.traces || []).filter(t => this._isVisible(t)).length;
    options.appendChild(segmented(
        [
            { label: i18n.t('histogramOverlay'), value: 'overlay' },
            { label: i18n.t('histogramStacked'), value: 'stacked', title: i18n.t('histogramStackedTip'), disabled: visibleCount < 2 },
        ],
        state.barMode,
        (mode) => this._setHistogramOptions(panelId, { barMode: mode }),
    ));

    // Sample summary.
    section('histogramSummary');
    appendCopyButton(options.lastElementChild, () => blockText(summaryBox));
    const summaryBox = document.createElement('div');
    summaryBox.className = 'hist-summary';
    options.appendChild(summaryBox);
    this._syncHistogramSummary(plot);
};

proto._syncHistogramOptionsPanel = function(plot) {
    const options = this._histogramOptionsPanel(plot);
    if (!options) return;
    const state = this._ensureHistogramState(plot);
    const [lo, hi] = this._activeHistogramRange(plot);
    this._syncAnalysisRangeSection(options, {
        prefix: 'hist',
        rangeFull: state.rangeFull,
        lo,
        hi,
        domain: this._histogramDomain(plot),
        calendar: this._histogramUsesCalendarTime(plot),
    });
};

proto._syncHistogramSummary = function(plot, spec = plot?._histSpec, unit = '') {
    const box = this._histogramOptionsPanel(plot)?.querySelector('.hist-summary');
    if (!box) return;
    const summary = plot?._histSummary || [];
    if (!summary.length) { box.textContent = ''; return; }
    box.innerHTML = summary.map(s => {
        const parts = s.isTotal
            ? [`${i18n.t('histogramSummaryBinned')}: ${s.nBinned}`]
            : [
                `${i18n.t('histogramSummaryFinite')}: ${s.nFinite}`,
                `${i18n.t('histogramSummaryInvalid')}: ${s.nInvalid}`,
                `${i18n.t('histogramSummaryBinned')}: ${s.nBinned}`,
            ];
        if (s.underflow) parts.push(`↤ ${s.underflow}`);
        if (s.overflow) parts.push(`↦ ${s.overflow}`);
        // s.name is file-derived (CSV column header, MATLAB/Modelica variable
        // name, filename), so it goes through the escaper every sibling summary
        // uses — markup here is never intended.
        return `<div class="hist-summary-row"><strong>${this._escapeHTML(s.name)}</strong><br>${parts.join(' · ')}</div>`;
    }).join('');
    void spec; void unit;
};

}

// Display-only rounding for the option-panel number inputs (full precision is
// kept in state). Mirrors the FFT helpers.
function formatHistInputValue(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    if (n !== 0 && Math.abs(n) < 0.01) return n.toExponential(2);
    return String(Number(n.toFixed(2)));
}


