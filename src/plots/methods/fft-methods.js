import i18n from '../../i18n/index.js';
import { HOVER_READOUT_TOKEN } from '../../utils/hover-readout.js';
import { createAnalysisSide } from '../analysis-side.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import {
    amplitudeExtentInRange,
    applyAmplitudeScale,
    computeAmplitudeSpectrum,
    windowSpectrumForDisplay,
    fftWindowCoefficients,
    nextPowerOfTwo,
    normalizeFftScale,
    normalizeFftWindow,
    normalizeZeroPaddingFactor,
    selectFftRange,
    selectFftRangeFromParts,
    estimateFftDurationMs,
    FFT_AUTO_SLOW_MS,
    FFT_AUTO_TARGET_POINTS,
    FFT_LIVE_MAX_POINTS,
    FFT_MAX_POINTS_DESKTOP,
    FFT_MAX_POINTS_WEB,
    FFT_WORKER_THRESHOLD_POINTS,
} from '../../utils/fft.js';
import { buildFftExportColumns } from '../../utils/fft-export.js';
import {
    convertFftAxisLimits,
    invertAxisValue,
    invertAxisWindow,
    normalizeFftXAxisMode,
    axisSliderPosition,
    axisSliderValue,
    periodSeriesFromSpectrum,
} from '../../utils/fft-period-axis.js';
import {
    PERIOD_UNIT_DEFAULT,
    normalizePeriodUnitMode,
    periodTickText,
    periodTickValues,
} from '../../utils/period-units.js';
import { largestClearInterval } from '../../utils/largest-clear-interval.js';
import { detectNaNRuns, detectSamplingGaps } from '../../utils/sampling-gaps.js';
import Plotly from '../../vendor/plotly.js';
import { canUseWorkers, spawnWorker } from '../../core/worker-pool.js';

const FFT_LAYOUTS = new Set(['horizontal', 'vertical']);
const FFT_AXIS_LIMIT_KEYS = new Set(['fMin', 'fMax', 'yMin', 'yMax']);

// Computed spectra are kept per panel, keyed by everything the transform
// actually depends on: the trace, the analyzed span, and the window / mean /
// zero-padding settings. Anything else the panel can do — hiding a curve,
// removing one, switching the amplitude scale to dB — leaves the remaining
// transforms bit-for-bit identical, so they are reused instead of recomputed.
// Two budgets bound what is held: one on the number of entries, one on the
// total bins, since a zero-padded spectrum can be tens of millions of samples.
const FFT_SPECTRUM_CACHE_MAX_ENTRIES = 8;
const FFT_SPECTRUM_CACHE_MAX_BINS = 2 ** 23;

// Rows of a lazy file read and transformed per turn of the event loop
// (_fftLazySeries). A chunk takes a few milliseconds to convert.
const FFT_LAZY_CHUNK_ROWS = 131072;

// Identity of a file's transform cache, as a comparable number. Every path that
// can change the numbers behind a trace (new data, live append, a transform, a
// sign inversion, a data-tool edit) drops that cache object, so a fresh object
// is exactly the signal "recompute, the data moved".
const fftDataTokens = new WeakMap();
let fftDataTokenSeq = 0;

export function installPlotFftMethods(TargetClass) {
    const proto = TargetClass.prototype;

proto._defaultFftState = function() {
    return {
        layout: 'vertical',
        split: 0.5,
        timeSeriesHidden: false,
        optionsVisible: true,
        rangeFull: true,
        autoRangeLimited: false,
        x1: null,
        x2: null,
        windowType: 'none',
        showWindowed: false,
        removeMean: true,
        zeroPaddingFactor: 1,
        amplitudeScale: 'normal',
        xAxisMode: 'frequency',
        // Frequency read on a log axis (decades, as in a Bode plot). The
        // period reading is always logarithmic, so this only matters there.
        freqLog: false,
        periodUnit: PERIOD_UNIT_DEFAULT,
        fMin: null,
        fMax: null,
        yMin: null,
        yMax: null,
        warnings: [],
    };
};

proto._normalizeFftState = function(raw = {}) {
    const defaults = this._defaultFftState();
    const finiteOrNull = (value) => {
        if (value === '' || value === null || value === undefined) return null;
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    };
    const layout = FFT_LAYOUTS.has(raw.layout) ? raw.layout : defaults.layout;
    const split = Number(raw.split);
    // Sessions saved before the range-mode split was removed carry
    // rangeMode + xMin/xMax; honor whichever pair was active back then.
    const preferNumeric = raw.rangeMode === 'numeric';
    const rawX1 = preferNumeric ? (raw.xMin ?? raw.x1) : (raw.x1 ?? raw.xMin);
    const rawX2 = preferNumeric ? (raw.xMax ?? raw.x2) : (raw.x2 ?? raw.xMax);
    const state = {
        ...defaults,
        ...raw,
        layout,
        split: Number.isFinite(split) ? Math.max(0.2, Math.min(0.8, split)) : defaults.split,
        timeSeriesHidden: raw.timeSeriesHidden === true,
        optionsVisible: raw.optionsVisible !== false,
        // Sessions predating rangeFull carry an explicit window: keep it.
        rangeFull: raw.rangeFull !== undefined
            ? !!raw.rangeFull
            : !(hasFiniteFftValue(rawX1) || hasFiniteFftValue(rawX2)),
        autoRangeLimited: raw.autoRangeLimited === true,
        x1: finiteOrNull(rawX1),
        x2: finiteOrNull(rawX2),
        windowType: normalizeFftWindow(raw.windowType),
        showWindowed: !!raw.showWindowed,
        removeMean: raw.removeMean !== false,
        zeroPaddingFactor: normalizeZeroPaddingFactor(raw.zeroPaddingFactor),
        amplitudeScale: normalizeFftScale(raw.amplitudeScale),
        xAxisMode: normalizeFftXAxisMode(raw.xAxisMode),
        freqLog: raw.freqLog === true,
        periodUnit: normalizePeriodUnitMode(raw.periodUnit),
        fMin: finiteOrNull(raw.fMin),
        fMax: finiteOrNull(raw.fMax),
        yMin: finiteOrNull(raw.yMin),
        yMax: finiteOrNull(raw.yMax),
        warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 10) : [],
    };
    delete state.rangeMode;
    delete state.cursors;
    delete state.xMin;
    delete state.xMax;
    return state;
};

proto._ensureFftState = function(plot) {
    if (!plot) return this._defaultFftState();
    if (!plot.fft) {
        plot.fft = this._normalizeFftState({});
        return plot.fft;
    }
    Object.assign(plot.fft, this._normalizeFftState(plot.fft));
    return plot.fft;
};

proto._addFftTrace = function(panelId, varName, panelEl, plot) {
    if (plot.traces.find(t => t.varName === varName && t.fileId === this.activeFileId)) return;
    if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
    plot.traces.push({
        varName,
        color: this._nextTraceColor(plot.traces),
        fileId: this.activeFileId,
        axis: 'y',
    });
    this._ensureFftState(plot);
    this._ensureFftRange(plot);

    if (!plot.div) {
        this._createFftChart(panelId, panelEl);
    } else {
        this._refreshFftTimePlot(panelId, plot, { preserveView: true, preserveY: false });
        this._scheduleFftRecompute(panelId, { immediate: true });
    }
};

proto._createFftChart = function(panelId, panelEl) {
    const plot = this.plots.get(panelId);
    if (!this._hasContent(plot)) return;
    const state = this._ensureFftState(plot);
    this._ensureFftRange(plot);
    const restoreView = plot._pendingViewRestore || null;
    delete plot._pendingViewRestore;
    if (restoreView?.fftSpectrum) plot._fftPendingSpectrumView = restoreView.fftSpectrum;

    const placeholder = panelEl.querySelector('.layout-panel-placeholder');
    if (placeholder) placeholder.style.display = 'none';
    panelEl.querySelector('.fft-container')?.remove();

    const container = document.createElement('div');
    container.className = `fft-container fft-layout-${state.layout}${state.timeSeriesHidden ? ' fft-time-series-hidden' : ''}`;
    container.style.setProperty('--fft-split', `${Math.round(state.split * 1000) / 10}%`);

    const topbar = document.createElement('div');
    topbar.className = 'fft-topbar';
    const layoutGroup = document.createElement('div');
    layoutGroup.className = 'fft-topbar-group';
    const makeButton = (className, text, title, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = text;
        button.title = title;
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            onClick();
        });
        return button;
    };
    const timeSeriesBtn = makeButton(
        'fft-tool-btn fft-time-series-btn',
        i18n.t('hideTimeSeries'),
        i18n.t('hideTimeSeriesTooltip'),
        () => this._toggleFftTimeSeries(panelId),
    );
    timeSeriesBtn.classList.toggle('active', state.timeSeriesHidden);
    timeSeriesBtn.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    layoutGroup.append(
        makeButton('fft-tool-btn fft-layout-btn', 'V/H', i18n.t('fftLayoutToggle'), () => {
            const current = this._ensureFftState(plot).layout;
            this._setFftLayout(panelId, current === 'horizontal' ? 'vertical' : 'horizontal');
        }),
        timeSeriesBtn,
    );

    const actionGroup = document.createElement('div');
    actionGroup.className = 'fft-topbar-group';
    const optionsBtn = makeButton('fft-tool-btn fft-options-btn', i18n.t('fftOptionsLabel'), i18n.t('fftOptionsToggle'), () => this._toggleFftOptions(panelId));
    optionsBtn.classList.toggle('active', state.optionsVisible);
    optionsBtn.setAttribute('aria-pressed', String(state.optionsVisible));
    actionGroup.append(
        makeButton('fft-tool-btn', i18n.t('fftResetLabel'), i18n.t('fftResetView'), () => this._resetFftView(panelId)),
        optionsBtn,
    );

    const status = document.createElement('span');
    status.className = 'fft-status';
    status.setAttribute('aria-live', 'polite');

    topbar.append(layoutGroup, actionGroup, status);

    const workspace = document.createElement('div');
    workspace.className = 'fft-workspace';
    const plotArea = document.createElement('div');
    plotArea.className = 'fft-plot-area';
    const timePane = document.createElement('div');
    timePane.className = 'fft-pane fft-time-pane';
    const spectrumPane = document.createElement('div');
    spectrumPane.className = 'fft-pane fft-spectrum-pane';
    const splitter = document.createElement('div');
    splitter.className = 'fft-splitter';
    splitter.setAttribute('role', 'separator');

    const timeDiv = document.createElement('div');
    timeDiv.className = 'plotly-container plotly-mode-fft-time';
    const spectrumDiv = document.createElement('div');
    spectrumDiv.className = 'plotly-container plotly-mode-fft-spectrum';
    timePane.appendChild(timeDiv);
    spectrumPane.appendChild(spectrumDiv);
    plotArea.append(timePane, splitter, spectrumPane);

    const options = document.createElement('aside');
    options.className = 'fft-options';
    options.hidden = !state.optionsVisible;
    // The rail takes no width of its own, so the border between the plot
    // and the options keeps the one it has; the pill hangs off it.
    workspace.append(plotArea, createEdgeToggle({
        side: 'right',
        collapsed: !state.optionsVisible,
        hideKey: 'edgeHideOptions',
        showKey: 'edgeShowOptions',
        onToggle: () => this._toggleFftOptions(panelId),
    }), createAnalysisSide(topbar, options));
    container.append(workspace);
    panelEl.appendChild(container);

    plot.fftContainer = container;
    plot.fftOptionsEl = options;
    plot.fftDiv = spectrumDiv;
    plot.div = timeDiv;

    this._renderFftOptionsPanel(panelId, plot);
    this._setFftStatus(plot, i18n.t('fftCalculating'), 'loading');
    this._setFftComputing(plot, true);

    const config = this._getPlotlyConfig();
    const preparationToken = (plot._fftPreparationToken || 0) + 1;
    plot._fftPreparationToken = preparationToken;
    // Let the browser paint the shell, controls and calculating indicator
    // before any signal inspection or Plotly trace construction begins.
    setTimeout(async () => {
        await this._prepareFftAutoRange(panelId, plot, preparationToken, { initial: true });
        if (plot._fftPreparationToken !== preparationToken || plot.mode !== 'fft' || !plot.fftContainer?.isConnected) return;
        // Opening FFT shows the whole signal, or the window around the block it
        // cut for itself — never the zoom the previous mode left behind. A
        // saved session view outranks both.
        if (!this._consumeSessionViewRestore(plot)) this._ensureFftState(plot).autoRangeFocusPending = true;
        const domain = this._fftDomain(plot);
        const fullTimeRange = domain ? [domain.min, domain.max] : null;
        await Promise.all([
            // The analyzed block is a green selection over the complete signal,
            // so the pane is built showing everything rather than zoomed to the
            // block. When the block was chosen automatically that view is then
            // narrowed to a padded window around it (_applyPendingAnalysisFocus
            // below): at full zoom the automatic block is a few pixels wide and
            // its edges cannot be dragged, which costs more than the context.
            Plotly.newPlot(timeDiv, this._buildFftTimeTraces(plot), this._buildFftTimeLayout(plot, fullTimeRange), config),
            Plotly.newPlot(spectrumDiv, [], this._buildFftSpectrumLayout(plot), config),
        ]);
        if (plot._fftPreparationToken !== preparationToken || plot.mode !== 'fft') return;
        this._refreshActionBtns(panelId);
        const viewPromise = restoreView
            ? this._restorePlotView(plot, restoreView)
            : this._autoScalePlotTimeOnly(plot);
        // Eager traces already contain their cached full-series overview.
        // Lazy traces still need their viewport query after Plotly exists.
        const hasLazyTrace = (plot.traces || []).some(trace =>
            !!this.files.get(trace.fileId)?.data?._duckdb);
        Promise.resolve(viewPromise).then(() => {
            // The viewport query is only owed to lazy traces; the focus is owed
            // to every trace, so it must not sit inside that branch.
            //
            // A restored session view can be a ZOOM, and the traces just drawn
            // were built for the whole signal — the same staleness a legend
            // rebuild used to leave behind. Re-decimate when the view really is
            // a window; at full zoom the overview already is the answer and a
            // restyle would be a second draw for nothing.
            const zoomed = this._fftNormalizeBuildRange(plot, plot.div?._fullLayout?.xaxis?.range);
            if (hasLazyTrace || zoomed) this._refreshTimeseriesVisuals(panelId, plot);
            // After any restored view is applied, so the focus is not undone.
            this._applyPendingAnalysisFocus(plot, 'fft');
            // Ctrl+Z, on both panes; this opening view is the baseline.
            this._bindViewHistory(panelId, plot);
        });
        this._installFftPlotHandlers(panelId, plot);
        // Cursor handlers first: their capture listeners must run before the
        // selection ones so a cursor line inside the selection stays grabbable.
        this._installCursorHandlers(panelId, plot);
        this._installFftSelectionHandlers(panelId, plot);
        this._installFftSplitterHandlers(panelId, plot);
        // Two-finger horizontal pan on both FFT panes; vertical keeps zoom.
        this._installWheelPan(panelId, plot, plot.div, {
            finalize: (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange }),
        });
        this._installWheelPan(panelId, plot, plot.fftDiv, {
            finalize: () => { if (plot.cursorsSpectrum?.enabled) this._syncCursorDisplay(panelId, plot); },
        });
        // Right-button drag pans the same panes (Plotly's native drag ignores
        // button 2, which otherwise snaps to a zoom-box scale on release).
        this._installRightButtonPan(panelId, plot, plot.div, {
            finalize: (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange }),
        });
        this._installRightButtonPan(panelId, plot, plot.fftDiv, {
            finalize: () => { if (plot.cursorsSpectrum?.enabled) this._syncCursorDisplay(panelId, plot); },
        });
        this._syncCursorDisplay(panelId, plot);
        this._scheduleFftRecompute(panelId, {
            immediate: true,
            preserveSpectrumX: !!restoreView,
            preserveSpectrumY: !!restoreView,
        });
        let timer;
        const ro = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                // The panel may have been built again meanwhile (its data
                // changed, the analysis left): Plotly rejects a div it no
                // longer draws.
                this._resizePlotlyDiv(timeDiv);
                this._resizePlotlyDiv(spectrumDiv);
            }, 50);
        });
        ro.observe(panelEl);
        plot.resizeObserver = ro;
    }, 0);
};

proto._installFftPlotHandlers = function(panelId, plot) {
    if (!plot?.div || !plot?.fftDiv) return;
    // Keyed on the two divs rather than a boolean, like the temporal profile:
    // a layout re-render hands the panel new panes, and a latch that only a
    // teardown clears would leave them with no handlers at all — no relayout
    // recompute, no legend clicks — and nothing would report it.
    if (plot._fftHandlerTimeDiv === plot.div
        && plot._fftHandlerSpectrumDiv === plot.fftDiv) return;
    plot._fftHandlerTimeDiv = plot.div;
    plot._fftHandlerSpectrumDiv = plot.fftDiv;
    const bindLegend = (div) => {
        let lastMouseDownHadShift = false;
        div.addEventListener('mousedown', event => {
            lastMouseDownHadShift = !!event.shiftKey;
        }, { capture: true });
        div.addEventListener('contextmenu', event => {
            if (this._handleFftLegendContextMenu(panelId, plot, div, event)) return;
            event.preventDefault();
        });
        div.on('plotly_legendclick', (ed) => {
            if (ed.event?.button !== undefined && ed.event.button !== 0) {
                lastMouseDownHadShift = false;
                return false;
            }
            const clickedName = ed.data?.[ed.curveNumber]?.name;
            const shiftClick = !!(ed.event?.shiftKey || lastMouseDownHadShift);
            lastMouseDownHadShift = false;
            this._handleFftLegendClick(panelId, plot, clickedName, shiftClick);
            return false;
        });
        div.on('plotly_legenddoubleclick', () => false);
        div.on('plotly_afterplot', () => {
            this._installLegendHoverHint(div);
            // Y-only pans/zooms produce no x-axis relayout update, so the
            // cursor overlays (line/dot pixels) must follow the redraw here,
            // like the timeseries chart does via _refreshPanelDomOverlays.
            this._refreshPanelDomOverlays(plot);
        });
    };
    bindLegend(plot.div);
    bindLegend(plot.fftDiv);
    plot.div.on('plotly_relayout', ed => this._onRelayout(panelId, ed));
    // Plotly can begin native autoscale on the second click, before dblclick is
    // dispatched. Capture that click first, paint Loading detail, then run ours.
    plot.div.addEventListener('click', event => {
        if (event.button !== 0 || event.detail !== 2) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        this._runWithEagerDetailLoading(panelId, () => this._autoScalePlotTimeOnly(plot));
    }, { capture: true });
    plot.div.addEventListener('dblclick', event => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
    }, { capture: true });
    plot.fftDiv.on('plotly_doubleclick', () => {
        this._scheduleFftAxisLimitReset(plot);
        return false;
    });
    // Keep the spectrum-pane cursors glued to their frequencies when the user
    // zooms or pans the spectrum, and re-window the drawn points to the new
    // frequency range so zooming reveals the fine zero-padded detail.
    plot.fftDiv.on('plotly_relayout', (ed) => {
        if (plot.cursorsSpectrum?.enabled) this._syncCursorDisplay(panelId, plot);
        const touchesX = ed && (
            ed['xaxis.autorange'] !== undefined
            || ed['xaxis.range'] !== undefined
            || ed['xaxis.range[0]'] !== undefined
            || ed['xaxis.range[1]'] !== undefined
        );
        if (!touchesX) return;
        // Durations are chosen for the window on screen, so a zoom picks new
        // ones. This relayout names no range, so it does not come back here.
        const ticks = this._fftPeriodTickPatch(plot);
        const signature = JSON.stringify(ticks['xaxis.ticktext']);
        if (signature !== plot._fftPeriodTickSignature) {
            plot._fftPeriodTickSignature = signature;
            if (ticks['xaxis.tickvals'] || plot.fftDiv?._fullLayout?.xaxis?.tickvals) {
                Plotly.relayout(plot.fftDiv, ticks).catch(() => {});
            }
        }
        const doWindow = () => {
            this._refreshFftSpectrumWindow(panelId, plot, this._fftVisibleXRange(plot));
        };
        clearTimeout(plot._fftSpectrumWindowTimer);
        plot._fftSpectrumWindowTimer = 0;
        // Honour the Pan/zoom refresh setting on the spectrum pane too:
        // Responsive re-windows during the drag (coalesced to one frame so the
        // restyle never runs re-entrantly inside the relayout event); Auto /
        // After-pan defer until panning settles.
        if ((this.relayoutRefreshMode || 'auto') === 'responsive') {
            if (!plot._fftSpectrumWindowFrame) {
                const scheduleFrame = typeof requestAnimationFrame === 'function'
                    ? requestAnimationFrame
                    : (callback) => setTimeout(callback, 16);
                plot._fftSpectrumWindowFrame = scheduleFrame(() => {
                    plot._fftSpectrumWindowFrame = 0;
                    doWindow();
                });
            }
        } else {
            plot._fftSpectrumWindowTimer = setTimeout(doWindow, 120);
        }
    });
    this._installLegendHoverHint(plot.div);
    this._installLegendHoverHint(plot.fftDiv);
};

proto._handleFftLegendContextMenu = function(panelId, plot, div, event) {
    const fullTrace = this._legendFullTraceFromContextEvent?.(div, event);
    const clickedName = fullTrace?.name;
    const trace = (plot.traces || []).find(t => this._traceName(t.varName, t.fileId) === clickedName);
    if (!trace) return false;
    event.preventDefault();
    event.stopPropagation();
    this._showLegendTraceMenu(event, trace, {
        onShow: () => this._setFftLegendSelection(panelId, plot, trace, 'show'),
        onHide: () => this._setFftLegendSelection(panelId, plot, trace, 'hide'),
        onOnly: () => this._setFftLegendSelection(panelId, plot, trace, 'only'),
        onRemove: () => this._removeFftTraceFromLegend(panelId, plot, trace),
    });
    return true;
};

proto._handleFftLegendClick = function(panelId, plot, clickedName, shiftClick = false) {
    if (!clickedName) return;
    const trace = (plot.traces || []).find(t => this._traceName(t.varName, t.fileId) === clickedName);
    if (!trace) return;
    if (shiftClick) {
        this._removeFftTraceFromLegend(panelId, plot, trace);
        return;
    }
    trace.visible = trace.visible === 'legendonly' ? true : 'legendonly';
    this._refreshFftTimePlot(panelId, plot, { preserveView: true });
    this._scheduleFftRecompute(panelId, { immediate: true });
};

proto._setFftLegendSelection = function(panelId, plot, selectedTrace, action) {
    for (const trace of plot.traces || []) {
        let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
        if (action === 'show' && trace === selectedTrace) visible = true;
        if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
        if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
        trace.visible = visible;
    }
    this._refreshFftTimePlot(panelId, plot, { preserveView: true });
    this._scheduleFftRecompute(panelId, { immediate: true });
};

proto._removeFftTraceFromLegend = function(panelId, plot, trace) {
    const index = (plot.traces || []).indexOf(trace);
    if (index >= 0) plot.traces.splice(index, 1);
    if (!plot.traces.length) {
        this._clearPanel(panelId);
        return;
    }
    // Closing one curve leaves every other spectrum exactly as it was, so the
    // panel is updated in place. Rebuilding it instead tore down both panes and
    // re-ran the whole analysis — the transform included — to arrive at the same
    // picture minus one line. The removed curve may have been the one defining
    // the analyzed span, so the range is clamped first; rebuilding the time plot
    // then redraws the selection band and the windowed overlay from it.
    this._ensureFftRange(plot);
    this._refreshFftTimePlot(panelId, plot, { preserveView: true, preserveY: false });
    // Rendered, not synced: the range sliders are built from the time domain,
    // which the removed curve may have been the one to stretch.
    this._renderFftOptionsPanel(panelId, plot);
    this._refreshActionBtns(panelId);
    this._scheduleFftRecompute(panelId, { immediate: true });
};

// `visibleRange` is the window the curves are decimated for — null means the
// whole signal. It says nothing about the gap scan: a legend click on a zoomed
// pane needs the windowed resolution AND the same missing-data breaks the
// unzoomed view had, so the O(n) scan is governed by its own guard, which is
// what _fftShouldSkipGlobalGapScan exists to decide.
proto._buildFftTimeTraces = function(plot, visibleRange = null) {
    const gapInfo = this._fftShouldSkipGlobalGapScan(plot)
        ? { perFile: [] }
        : this._fftGapInfo(plot);
    const gapsByFile = new Map(gapInfo.perFile.map(f => [f.fileId, f]));
    const traces = plot.traces
        .map((t, idx) => {
            const built = this._buildTimeTrace(t, visibleRange, plot, idx, { attachSourceX: true });
            if (built) this._applyLineBreaks(built, gapsByFile.get(t.fileId)?.gaps);
            return built;
        })
        .filter(Boolean);
    if (this._ensureFftState(plot).showWindowed) {
        traces.push(...this._buildFftWindowedTimeTraces(plot, this._fftCurrentVisibleRange(plot)));
    }
    return traces;
};

// The range to build traces with, given the range the axis is showing.
//
// A window that already covers the whole time domain says nothing that `null`
// does not, and `null` is the cheaper way to say it: _buildTimeTrace then reuses
// each trace's cached full-series overview instead of rescanning the source for
// a window that happens to contain every sample. The tolerance is there because
// an autoscale lands a hair inside the domain, and that is not a zoom anybody
// performed.
//
// Shared with _refreshTimeseriesVisuals, which had this rule inline: the two
// paths reach the same view — one by rebuilding, one by relayout — and must
// build it the same way.
proto._fftNormalizeBuildRange = function(plot, range) {
    if (!Array.isArray(range) || range.length < 2) return range || null;
    const domain = this._fftDomain(plot);
    const a = this._coerceAxisValue(range[0]);
    const b = this._coerceAxisValue(range[1]);
    if (!domain || !Number.isFinite(a) || !Number.isFinite(b)) return range;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const tolerance = Math.max(Math.abs(domain.max - domain.min) * 1e-9, 1e-9);
    return (lo <= domain.min + tolerance && hi >= domain.max - tolerance) ? null : range;
};

// The current zoom window (frequency-independent x-range) of the time pane, or
// null when it is on autorange (full view). Used so the windowed overlay is
// downsampled to the same visible window as the real signals.
proto._fftCurrentVisibleRange = function(plot) {
    const xa = plot?.div?._fullLayout?.xaxis;
    return (xa && xa.autorange === false && Array.isArray(xa.range)) ? xa.range.slice() : null;
};

proto._buildFftWindowedTimeTraces = function(plot, visibleRange = null) {
    const state = this._ensureFftState(plot);
    const range = this._activeFftRange(plot);
    const out = [];
    for (const trace of plot.traces || []) {
        if (!this._isVisible(trace)) continue;
        const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        const values = this._getTransformedVariableData(trace.fileId, trace.varName);
        const length = Math.min(times?.length || 0, values?.length || 0);
        let selectedCount = length;
        if (Array.isArray(range) && range.length >= 2 && length) {
            let lo = Number(range[0]);
            let hi = Number(range[1]);
            if (lo > hi) [lo, hi] = [hi, lo];
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
                selectedCount = Math.max(
                    0,
                    Math.min(length, this._upperBound(times, hi))
                        - Math.max(0, this._lowerBound(times, lo)),
                );
            }
        }
        // The dotted overlay is decorative. Do not copy a multi-million-point
        // manual selection on the UI thread merely to decide not to draw it.
        if (selectedCount < 2 || selectedCount > 200000) continue;
        const selected = selectFftRange(times, values, range);
        const n = Math.min(selected.times?.length || 0, selected.values?.length || 0);
        if (n < 2 || n > 200000) continue;
        const window = fftWindowCoefficients(state.windowType, n);
        let mean = 0;
        if (state.removeMean) {
            for (let i = 0; i < n; i++) mean += Number(selected.values[i]);
            mean /= n;
        }
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) y[i] = (Number(selected.values[i]) - (state.removeMean ? mean : 0)) * window[i];
        // Window is applied over the full selected range, then the RESULT is
        // downsampled to the visible window with the same config (and same
        // min/max downsampler) as the real signals — so zooming shows the same
        // level of detail instead of a coarse full-range overview.
        const visual = this._buildTimeseriesVisualData(selected.times, y, visibleRange, false);
        out.push({
            x: this._plotlyTimeArray(trace.fileId, visual.x, this._getTimeVar(trace.fileId)),
            y: visual.y,
            type: 'scatter',
            mode: 'lines',
            name: `${this._traceName(trace.varName, trace.fileId)} ${i18n.t('fftWindowedSuffix')}`,
            showlegend: false,
            hoverinfo: 'skip',
            line: { color: trace.color, width: 1, dash: 'dot' },
            opacity: 0.7,
            _fftWindowed: true,
        });
    }
    return out;
};

// Re-downsample the windowed overlay to the visible window on zoom/pan, in step
// with the real signals (_refreshTimeseriesVisuals only touches plot.traces, so
// the windowed overlay — extra traces — would otherwise stay at full-range res).
proto._refreshFftWindowedVisuals = function(panelId, plot = this.plots.get(panelId), visibleRange = null) {
    if (!plot?.div || plot.mode !== 'fft' || !this._ensureFftState(plot).showWindowed) return;
    const rebuilt = this._buildFftWindowedTimeTraces(plot, visibleRange);
    if (!rebuilt.length) return;
    const byName = new Map(rebuilt.map(tr => [tr.name, tr]));
    const indices = [];
    const xs = [];
    const ys = [];
    (plot.div.data || []).forEach((tr, i) => {
        if (!tr?._fftWindowed) return;
        const next = byName.get(tr.name);
        if (!next) return;
        indices.push(i);
        xs.push(next.x);
        ys.push(next.y);
    });
    if (!indices.length) return;
    Plotly.restyle(plot.div, { x: xs, y: ys }, indices);
};

proto._buildFftTimeLayout = function(plot, visibleRange = null) {
    const layout = this._buildTimeLayout(plot, visibleRange ? { timeRange: visibleRange } : undefined);
    layout.shapes = this._fftTimePaneShapes(plot);
    layout.margin = { ...(layout.margin || {}), t: 8 };
    // No hover on the time plot: the tooltips get in the way of the
    // selection handles. The spectrum plot keeps its hover.
    layout.hovermode = false;
    return layout;
};

proto._buildFftSpectrumLayout = function(plot) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const state = this._ensureFftState(plot);
    const xRange = this._fftAxisLayoutRange(plot, this._fftResolvedAxisLimitRange(plot, 'fMin', 'fMax'));
    const yRange = this._fftResolvedAxisLimitRange(plot, 'yMin', 'yMax');
    const yTitle = state.amplitudeScale === 'dbRelative'
        ? i18n.t('fftAmplitudeDbRelative')
        : state.amplitudeScale === 'db'
            ? i18n.t('fftAmplitudeDb')
            : i18n.t('fftAmplitude');
    return {
        paper_bgcolor: bg,
        plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: true,
        legend: this._legendConfig(legendBg, gridColor),
        xaxis: {
            gridcolor: gridColor,
            linecolor: gridColor,
            tickcolor: gridColor,
            zeroline: false,
            title: { text: this._fftSpectrumXAxisTitle(plot), font: { size: 10 } },
            // Bins are evenly spaced in frequency, so on a period axis they
            // crowd into the short end: linear, everything but the slowest few
            // would sit on top of each other (#108).
            // Frequency can be read on a log axis too, from the View menu.
            ...(this._fftXAxisIsLog(plot) ? { type: 'log' } : { type: 'linear' }),
            // Labelled as durations where the reader asked for that (#108):
            // the round numbers of a calendar are not the round numbers of a
            // decade, and Plotly only knows the second kind.
            ...(this._fftPeriodTicks(plot, this._fftResolvedAxisLimitRange(plot, 'fMin', 'fMax')) || {}),
            ...(xRange ? { range: xRange, autorange: false } : {}),
        },
        yaxis: {
            gridcolor: gridColor,
            linecolor: gridColor,
            tickcolor: gridColor,
            zeroline: false,
            title: { text: yTitle, font: { size: 10 } },
            ...(yRange ? { range: yRange, autorange: false } : {}),
        },
        margin: { l: 58, r: 16, t: 8, b: 46 },
        autosize: true,
        hovermode: 'closest',
    };
};

// ─── Frequency or period: one spectrum, two readings (#108) ─────────────────

proto._fftXAxisIsPeriod = function(plot) {
    return this._ensureFftState(plot).xAxisMode === 'period';
};

/** Whether the spectrum's x axis is logarithmic: always for period, on request for frequency. */
proto._fftXAxisIsLog = function(plot) {
    const state = this._ensureFftState(plot);
    return state.xAxisMode === 'period' || !!state.freqLog;
};

/**
 * The lowest frequency a log axis can show: the first bin above DC. Nothing
 * computed yet, nothing to say.
 */
proto._fftLowestPositiveFrequency = function(plot) {
    let lowest = Infinity;
    for (const entry of plot?._fftSpectraFull || []) {
        const frequencies = entry?.frequencies;
        if (!frequencies?.length) continue;
        for (let i = 0; i < frequencies.length; i++) {
            const f = Number(frequencies[i]);
            if (f > 0) { if (f < lowest) lowest = f; break; }
        }
    }
    return Number.isFinite(lowest) ? lowest : null;
};

/** Toggle the log frequency axis (options panel). The window is refitted: a linear zoom means nothing in decades. */
proto._toggleFftFrequencyLog = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'fft') return;
    const state = this._ensureFftState(plot);
    state.freqLog = !state.freqLog;
    // The live window is in the other scale's units: do not carry it over.
    plot._fftRecomputeView = { ...(plot._fftRecomputeView || {}), preserveX: false };
    Promise.resolve(this._refreshFftSpectrumPlot(panelId, plot)).then(() => {
        this._fitFftXAxis(plot);
        // The frequency sliders change scale with the axis.
        this._renderFftOptionsPanel(panelId, plot);
    });
};

/**
 * Plotly reports and takes a LOG axis's range in log10 units, and the period
 * axis is logarithmic — the bins are evenly spaced in frequency, so they crowd
 * into the short-period end of a linear axis. Everything else in here works in
 * data units, so the two conversions live in one pair of readers.
 */
proto._fftAxisDataRange = function(plot, range) {
    if (!Array.isArray(range) || range.length < 2) return null;
    const lo = this._coerceAxisValue(range[0]);
    const hi = this._coerceAxisValue(range[1]);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    return this._fftXAxisIsLog(plot) ? [10 ** lo, 10 ** hi] : [lo, hi];
};

proto._fftAxisLayoutRange = function(plot, range) {
    if (!Array.isArray(range) || range.length < 2) return null;
    if (!this._fftXAxisIsLog(plot)) return range;
    let lo = Number(range[0]);
    const hi = Number(range[1]);
    // On a log frequency axis the spectrum starts at DC, which has no place
    // there: the window starts at the first bin above it instead.
    if (!this._fftXAxisIsPeriod(plot) && !(lo > 0) && hi > 0) {
        const lowest = this._fftLowestPositiveFrequency(plot);
        if (lowest !== null && lowest < hi) lo = lowest;
    }
    // A period is positive by construction; a limit that is not (a leftover
    // frequency bound of 0, say) has no place on a log axis.
    if (!(lo > 0) || !(hi > 0)) return null;
    return [Math.log10(lo), Math.log10(hi)];
};

/** The x window of the spectrum pane, in data units, or null. */
proto._fftVisibleXRange = function(plot) {
    return this._fftAxisDataRange(plot, plot?.fftDiv?._fullLayout?.xaxis?.range);
};

/**
 * Switch the reading. The stored x limits are re-read for the new mode so a
 * zoom survives the switch, and the spectrum is redrawn from the bins already
 * computed — nothing is transformed twice.
 */
proto._setFftXAxisMode = function(panelId, mode) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureFftState(plot);
    const next = normalizeFftXAxisMode(mode);
    if (next === state.xAxisMode) return;
    const limits = convertFftAxisLimits(state.fMin, state.fMax);
    state.xAxisMode = next;
    state.fMin = limits.min;
    state.fMax = limits.max;
    // The cursors mark bins, not numbers: a cursor at 0.5 Hz is the same bin as
    // one at 2 s, so they move with the axis rather than staying put.
    for (const key of ['a', 'b']) {
        const value = plot.cursorsSpectrum?.[key];
        if (value !== null && value !== undefined) plot.cursorsSpectrum[key] = invertAxisValue(value);
    }
    // The two readings do not share a scale, so whatever window was on screen
    // means nothing on the other axis. Fit it rather than leave the reader to
    // find the double tap (#108).
    Promise.resolve(this._refreshFftSpectrumPlot(panelId, plot)).then(() => this._fitFftXAxis(plot));
    // Rebuilt, not just re-read: the limit labels change with the reading, and
    // the period unit is a control that only one of the two readings has.
    this._renderFftOptionsPanel(panelId, plot);
};

/**
 * Changes Fourier settings as the options panel does: the panel's selects and
 * toggles call this, and so does a command (src/ai/commands.js), so both take
 * the same path. `patch` holds any of windowType, zeroPaddingFactor,
 * amplitudeScale, removeMean, showWindowed and xAxisMode; one recompute
 * follows, however many keys changed.
 */
proto._setFftOptions = function(panelId, patch = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureFftState(plot);
    let scaleChanged = false;
    let timePlot = null;
    let changed = false;
    for (const [key, raw] of Object.entries(patch)) {
        if (key === 'xAxisMode') {
            this._setFftXAxisMode(panelId, raw);
            continue;
        }
        const previous = state[key];
        let value = raw;
        if (key === 'windowType') value = normalizeFftWindow(raw);
        else if (key === 'amplitudeScale') value = normalizeFftScale(raw);
        else if (key === 'zeroPaddingFactor') value = normalizeZeroPaddingFactor(raw);
        else if (key === 'removeMean' || key === 'showWindowed') value = !!raw;
        else continue;
        if (value === previous) continue;
        state[key] = value;
        changed = true;
        if (key === 'amplitudeScale') scaleChanged = true;
        // Only the windowed overlay lives on the time plot; every other
        // option must leave the time traces (view + resolution) alone.
        if (key === 'showWindowed') timePlot = { preserveView: true, preserveY: !state.showWindowed };
        else if ((key === 'windowType' || key === 'removeMean') && state.showWindowed) {
            timePlot = { preserveView: true, ...(key === 'windowType' ? { preserveY: false } : {}) };
        }
    }
    if (!changed) return;
    if (scaleChanged) {
        state.yMin = null;
        state.yMax = null;
        this._renderFftOptionsPanel(panelId, plot);
    }
    if (timePlot) this._refreshFftTimePlot(panelId, plot, timePlot);
    // A scale change swaps the Y units (linear <-> dB): a preserved
    // Y zoom would be meaningless.
    this._scheduleFftRecompute(panelId, scaleChanged ? { preserveSpectrumY: false } : {});
};

/**
 * The range the transform reads, as the range section sets it: the whole
 * signal, or [x1, x2] on the time axis (in its own units: seconds, or
 * milliseconds since 1970 on a calendar axis). The user's from here on.
 */
proto._setFftRange = function(panelId, { full = true, x1 = null, x2 = null } = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const st = this._ensureFftState(plot);
    this._dismissFftAutoRangeWarning(plot);
    st.rangeFull = !!full;
    st.autoRangeLimited = false;
    st.rangeByUser = true;
    if (!full) {
        st.x1 = Math.min(x1, x2);
        st.x2 = Math.max(x1, x2);
        this._ensureFftRange(plot);
    }
    this._updateFftSelectionShapes(panelId, plot);
    this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
    this._scheduleFftRecompute(panelId);
    this._syncFftOptionsPanel(plot);
};

proto._fftAxisRange = function(a, b) {
    const lo = Number(a);
    const hi = Number(b);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) return null;
    return lo < hi ? [lo, hi] : [hi, lo];
};

proto._fftResolvedAxisLimitRange = function(plot, minKey, maxKey) {
    const state = this._ensureFftState(plot);
    const hasMin = hasFiniteFftValue(state[minKey]);
    const hasMax = hasFiniteFftValue(state[maxKey]);
    if (!hasMin && !hasMax) return null;
    const lo = hasMin ? Number(state[minKey]) : this._fftAxisLimitDisplayValue(plot, minKey);
    const hi = hasMax ? Number(state[maxKey]) : this._fftAxisLimitDisplayValue(plot, maxKey);
    return this._fftAxisRange(lo, hi);
};

proto._fftSpectrumExtent = function(plot, axis = 'x') {
    let min = Infinity;
    let max = -Infinity;
    for (const trace of plot?._fftSpectra || []) {
        if (trace?.visible === 'legendonly') continue;
        const ext = trace?._fftExtent;
        const lo = axis === 'y' ? Number(ext?.yMin) : Number(ext?.xMin);
        const hi = axis === 'y' ? Number(ext?.yMax) : Number(ext?.xMax);
        if (Number.isFinite(lo)) min = Math.min(min, lo);
        if (Number.isFinite(hi)) max = Math.max(max, hi);
    }
    if (Number.isFinite(min) && Number.isFinite(max)) return { min, max };

    if (axis === 'y') {
        const r0 = this._coerceAxisValue(plot?.fftDiv?._fullLayout?.yaxis?.range?.[0]);
        const r1 = this._coerceAxisValue(plot?.fftDiv?._fullLayout?.yaxis?.range?.[1]);
        if (Number.isFinite(r0) && Number.isFinite(r1)) return { min: Math.min(r0, r1), max: Math.max(r0, r1) };
    } else {
        const range = this._fftVisibleXRange(plot);
        if (range) return { min: Math.min(range[0], range[1]), max: Math.max(range[0], range[1]) };
    }
    return axis === 'y' ? { min: 0, max: 1 } : { min: 0, max: 1 };
};

proto._fftAxisLimitSliderDomain = function(plot, key) {
    const state = this._ensureFftState(plot);
    const isY = key === 'yMin' || key === 'yMax';
    const extent = this._fftSpectrumExtent(plot, isY ? 'y' : 'x');
    let min = Number(extent.min);
    let max = Number(extent.max);
    for (const candidateKey of isY ? ['yMin', 'yMax'] : ['fMin', 'fMax']) {
        if (hasFiniteFftValue(state[candidateKey])) {
            const value = Number(state[candidateKey]);
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
    }
    if (!isY) {
        if (!this._fftXAxisIsLog(plot)) min = Math.min(0, min);
        // A log frequency axis starts at the first bin above DC, and so does
        // its slider: a logarithm of 0 is nowhere.
        else if (!(min > 0) && !this._fftXAxisIsPeriod(plot)) min = this._fftLowestPositiveFrequency(plot) ?? min;
    }
    else if (state.amplitudeScale === 'normal') min = Math.min(0, min);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        min = isY ? 0 : 0;
        max = 1;
    }
    if (min === max) {
        const pad = Math.max(Math.abs(min) * 0.1, 1);
        min -= pad;
        max += pad;
    } else if (isY) {
        const pad = (max - min) * 0.05;
        min -= pad;
        max += pad;
    }
    return { min, max };
};

proto._fftAxisLimitDisplayValue = function(plot, key, domain = null) {
    const state = this._ensureFftState(plot);
    if (hasFiniteFftValue(state[key])) return Number(state[key]);
    const sliderDomain = domain || this._fftAxisLimitSliderDomain(plot, key);
    return key === 'fMin' || key === 'yMin' ? sliderDomain.min : sliderDomain.max;
};

/**
 * What the spectrum's x axis is called right now: the frequency title, or the
 * period one. Period carries the time unit the panel already uses for the
 * hover's T — seconds for a calendar or seconds-based file, samples when the
 * file has no time axis of its own.
 */
/**
 * Is this panel reading periods as durations?
 *
 * Only where the x axis is seconds. A file with no time axis of its own counts
 * in samples, and a sample has no hours in it.
 */
proto._fftPeriodShowsDurations = function(plot) {
    if (!this._fftXAxisIsPeriod(plot)) return false;
    if (this._ensureFftState(plot).periodUnit !== 'calendar') return false;
    return this._fftCursorPeriodUnit(plot) === 's';
};

/**
 * The tick positions and labels for a period axis read as durations, as a
 * relayout patch. Plotly is given the ticks explicitly because the round
 * numbers of a calendar — a quarter of an hour, six hours, a week — are not
 * the round numbers of a decade, and it only knows the second kind.
 *
 * Off the calendar reading, the patch clears them again.
 */
proto._fftPeriodTicks = function(plot, dataRange = null) {
    if (!this._fftPeriodShowsDurations(plot)) return null;
    let range = dataRange || this._fftVisibleXRange(plot);
    if (!range) {
        const extent = this._fftSpectrumExtent(plot, 'x');
        range = extent && Number.isFinite(extent.min) && Number.isFinite(extent.max)
            ? [extent.min, extent.max]
            : null;
    }
    if (!range) return null;
    const tickvals = periodTickValues(range[0], range[1]);
    if (!tickvals.length) return null;
    return { tickvals, ticktext: periodTickText(tickvals) };
};

/**
 * Say the axis in the unit that is chosen now, and change nothing else.
 *
 * The ticks and the title are the whole of it: the same spectrum, the same
 * window, the same curve — read in seconds or read as durations.
 */
proto._applyFftPeriodUnit = function(plot) {
    if (!plot?.fftDiv) return;
    // Recomputed at the next zoom rather than compared against a stale one.
    plot._fftPeriodTickSignature = null;
    Plotly.relayout(plot.fftDiv, {
        ...this._fftPeriodTickPatch(plot),
        'xaxis.title.text': this._fftSpectrumXAxisTitle(plot),
    }).catch(() => {});
};

/** The same, as a relayout patch — which also has to clear them again. */
proto._fftPeriodTickPatch = function(plot, dataRange = null) {
    const ticks = this._fftPeriodTicks(plot, dataRange);
    return {
        'xaxis.tickvals': ticks ? ticks.tickvals : null,
        'xaxis.ticktext': ticks ? ticks.ticktext : null,
    };
};

/**
 * Fit the spectrum's x axis to what there is to see.
 *
 * The drawn trace is windowed to the visible range, so Plotly's own autorange
 * would fit the slice already on screen and nothing more — the full extent has
 * to be asked for. A manual fMin/fMax still governs; fitting is what happens
 * when nobody has said otherwise.
 */
proto._fitFftXAxis = function(plot) {
    if (!plot?.fftDiv) return;
    const manual = this._fftResolvedAxisLimitRange(plot, 'fMin', 'fMax');
    const extent = this._fftSpectrumExtent(plot, 'x');
    const full = (extent && Number.isFinite(extent.min) && Number.isFinite(extent.max) && extent.min !== extent.max)
        ? [extent.min, extent.max]
        : null;
    const data = manual || full;
    const range = this._fftAxisLayoutRange(plot, data);
    const patch = range
        ? { 'xaxis.range': range, 'xaxis.autorange': false }
        : { 'xaxis.autorange': true };
    Plotly.relayout(plot.fftDiv, { ...patch, ...this._fftPeriodTickPatch(plot, data) });
};

/**
 * How far a spectrum cursor may travel: the WHOLE spectrum, in the reading the
 * axis is in now.
 *
 * Not the drawn series, which is what the cursors used to ask. That one is
 * windowed to the slice on screen and rebuilt a frame late, so a cursor was
 * clamped to whatever happened to be visible — and for the moment after a
 * switch of reading, to the OTHER axis's numbers. That is how two cursors at
 * 12.5 and 37.5 Hz both ended up on 1.07 Hz (#108).
 */
proto._fftSpectrumCursorBounds = function(plot, trace) {
    if (!plot || !trace) return null;
    const name = this._traceName(trace.varName, trace.fileId);
    const entry = (plot._fftSpectraFull || []).find(item => item.name === name);
    const frequencies = entry?.frequencies;
    if (!frequencies?.length) return null;
    if (this._fftXAxisIsPeriod(plot)) {
        const extent = periodExtentOf(frequencies);
        const start = Number(extent.xMin);
        const end = Number(extent.xMax);
        return Number.isFinite(start) && Number.isFinite(end) && start < end ? { start, end } : null;
    }
    const start = Number(frequencies[0]);
    const end = Number(frequencies[frequencies.length - 1]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return null;
    return start <= end ? { start, end } : { start: end, end: start };
};

proto._fftSpectrumXAxisTitle = function(plot) {
    if (!this._fftXAxisIsPeriod(plot)) return this._fftFrequencyAxisTitle(plot);
    // Read as durations, each tick says its own unit and a title unit would
    // contradict half of them.
    if (this._fftPeriodShowsDurations(plot)) return i18n.t('fftPeriod');
    const unit = this._fftCursorPeriodUnit(plot);
    return unit ? `${i18n.t('fftPeriod')} [${unit}]` : i18n.t('fftPeriod');
};

/** The unit of the x axis as a suffix, whichever reading is on. */
proto._fftXUnitSuffix = function(plot) {
    if (!this._fftXAxisIsPeriod(plot)) return this._fftFrequencyUnitSuffix(plot);
    const unit = this._fftCursorPeriodUnit(plot);
    return unit ? ` [${unit}]` : '';
};

proto._fftFrequencyUnitSuffix = function(plot) {
    const title = this._fftFrequencyAxisTitle(plot);
    const match = String(title || '').match(/\[[^\]]+\]/);
    return match ? ` ${match[0]}` : '';
};

proto._fftAmplitudeUnitSuffix = function(plot) {
    const scale = this._ensureFftState(plot).amplitudeScale;
    if (scale === 'dbRelative') return ' [dB rel.]';
    if (scale === 'db') return ' [dB]';
    return '';
};

/**
 * The FFT panel's data table: the spectrum.
 *
 * It used to hand back the time series, because the CSV branch read
 * `mode === 'timeseries' || mode === 'fft'` and stopped there. But the samples
 * are the file's own — a time-series panel exports them, and so does the source
 * file — while the spectrum exists nowhere but here. Same reading as the other
 * analysis modes: Integral exports its totals, Correlation its per-pair
 * results, FFT its bins.
 */
proto._appendFftExportColumns = function(plot, headers, columns) {
    const table = buildFftExportColumns(plot?._fftSpectraFull || [], {
        frequencyUnit: this._fftFrequencyUnitSuffix(plot),
        // Reading the spectrum by period puts a period column in the CSV too.
        periodUnit: this._fftXAxisIsPeriod(plot) ? this._fftXUnitSuffix(plot) : '',
        amplitudeScaleUnit: this._fftAmplitudeUnitSuffix(plot),
        nameFor: (entry) => (entry.varName
            ? this._traceName(entry.varName, entry.fileId, { units: false })
            : entry.name),
        unitFor: (entry) => (entry.varName ? this._varUnit(entry.varName, entry.fileId) : ''),
    });
    headers.push(...table.headers);
    columns.push(...table.columns);
};

proto._fftAxisLimitLabel = function(plot, key) {
    const period = this._fftXAxisIsPeriod(plot);
    if (key === 'fMin') return `${i18n.t(period ? 'fftTMin' : 'fftFMin')}${this._fftXUnitSuffix(plot)}`;
    if (key === 'fMax') return `${i18n.t(period ? 'fftTMax' : 'fftFMax')}${this._fftXUnitSuffix(plot)}`;
    if (key === 'yMin') return `${i18n.t('fftYMin')}${this._fftAmplitudeUnitSuffix(plot)}`;
    if (key === 'yMax') return `${i18n.t('fftYMax')}${this._fftAmplitudeUnitSuffix(plot)}`;
    return key;
};

/**
 * Does this slider move in ratios rather than in steps?
 *
 * Only the x pair, and only on a log axis — the period one, or frequency read
 * in decades: those span decades and are drawn logarithmically, so a slider
 * in steps would spend nearly all its travel on the last decade.
 */
proto._fftAxisLimitSliderIsLog = function(plot, key) {
    return (key === 'fMin' || key === 'fMax') && this._fftXAxisIsLog(plot);
};

proto._configureFftAxisLimitSlider = function(input, plot, key) {
    const fmt = value => Number.isFinite(Number(value)) ? String(Number(Number(value).toPrecision(12))) : '';
    const domain = this._fftAxisLimitSliderDomain(plot, key);
    const logarithmic = this._fftAxisLimitSliderIsLog(plot, key);
    // A logarithm needs something positive to take hold of; a period always is,
    // but a domain built from an empty spectrum need not be.
    const low = logarithmic && !(domain.min > 0) ? Math.max(domain.max, 1) / 1e6 : domain.min;
    input.dataset.fftLogSlider = logarithmic ? 'true' : 'false';
    input.min = fmt(axisSliderPosition(low, logarithmic));
    input.max = fmt(axisSliderPosition(domain.max, logarithmic));
    input.step = 'any';
    input.value = fmt(axisSliderPosition(this._fftAxisLimitDisplayValue(plot, key, domain), logarithmic));
    input.title = this._fftAxisLimitTooltip(key);
};

proto._refreshFftTimePlot = function(panelId, plot = this.plots.get(panelId), options = {}) {
    if (!plot?.div || plot.mode !== 'fft') return Promise.resolve();
    const xRange = options.preserveView && options.preserveX !== false ? plot.div._fullLayout?.xaxis?.range : null;
    const yRange = options.preserveView && options.preserveY !== false ? plot.div._fullLayout?.yaxis?.range : null;
    const domain = this._fftDomain(plot);
    const fullTimeRange = domain ? [domain.min, domain.max] : null;
    const layout = this._buildFftTimeLayout(plot, fullTimeRange);
    if (Array.isArray(xRange)) {
        layout.xaxis = { ...(layout.xaxis || {}), range: xRange, autorange: false };
    }
    if (Array.isArray(yRange)) {
        layout.yaxis = { ...(layout.yaxis || {}), range: yRange, autorange: false };
    }
    // Decimate for what will be on screen, not for the whole signal. The axis
    // keeps its zoom across this rebuild, so building the full-series overview
    // here drew a 24-second curve's worth of points into a 1-second window and
    // left it there until some later pan or double-click went through the
    // relayout path. Doing it here rather than restyling afterwards keeps the
    // rebuild at one draw — and on a zoomed pane it is strictly less work.
    const buildRange = this._fftNormalizeBuildRange(plot, xRange);
    return Plotly.react(plot.div, this._buildFftTimeTraces(plot, buildRange), layout, this._getPlotlyConfig())
        .then(() => {
            this._installLegendHoverHint(plot.div);
            this._installCursorHandlers(panelId, plot);
            this._installFftSelectionHandlers(panelId, plot);
            this._syncCursorDisplay(panelId, plot);
            // Eager full-series overviews are cached. Lazy files still need
            // their exact viewport query after the Plotly rebuild.
            const hasLazyTrace = (plot.traces || []).some(trace =>
                !!this.files.get(trace.fileId)?.data?._duckdb);
            if (hasLazyTrace) this._refreshTimeseriesVisuals(panelId, plot);
        });
};

proto._scheduleFftRecompute = function(panelId, options = {}) {
    const plot = this.plots.get(panelId);
    if (!plot?.fftDiv || plot.mode !== 'fft') return;
    clearTimeout(plot._fftRecomputeTimer);
    // What is being computed now answers settings the user has just changed:
    // its result would be dropped when this run starts anyway. Stop it now, so
    // its reads and its worker do not hold DuckDB and the CPU through the
    // debounce, and the new range is not queued behind it (#174). The
    // spectrum on screen stays, as Cancel leaves it.
    this._abortFftRun(plot);
    this._abortFftWorkerJob(plot);
    // Merge view-preservation flags across coalesced calls: one "don't
    // preserve" request wins over any queued "preserve" ones.
    const prev = plot._fftRecomputeView || {};
    plot._fftRecomputeView = {
        preserveX: options.preserveSpectrumX !== false && prev.preserveX !== false,
        preserveY: options.preserveSpectrumY !== false && prev.preserveY !== false,
    };
    const run = async () => {
        // Run: no longer waiting (_analysisBusy reads the timer).
        plot._fftRecomputeTimer = null;
        if (plot.mode !== 'fft' || !plot.fftDiv) return;
        // Manual ranges are never shortened automatically: changing the green
        // selection is the user's explicit opt-in to a longer calculation.
        // The O(log n) preflight remains here solely to reject an NFFT above
        // the real platform memory limit before any enormous slice/copy.
        const preparationToken = (plot._fftPreparationToken || 0) + 1;
        plot._fftPreparationToken = preparationToken;
        const adjusted = await this._prepareFftAutoRange(panelId, plot, preparationToken);
        if (plot._fftPreparationToken !== preparationToken
            || plot.mode !== 'fft'
            || !plot.fftDiv) return;
        if (plot._fftPreflightTooLarge) {
            plot._fftToken = (plot._fftToken || 0) + 1;
            this._abortFftWorkerJob(plot, 'FFT selection exceeds the platform limit');
            const trace = (plot.traces || []).find(item => this._isVisible(item));
            const state = this._ensureFftState(plot);
            const rejected = plot._fftPreflightTooLarge;
            // Refusing and stopping there leaves the previous spectrum on
            // screen under settings that did not produce it — the plot then
            // describes a range and a padding the user is no longer looking
            // at. Recompute from something valid instead, so what is drawn
            // always matches what the controls say.
            //
            // Prefer the largest range that fits over the last one that did:
            // the user asked for more data, and that answers them with as much
            // as the platform can give at the padding they chose, instead of
            // undoing their request back to whatever preceded it.
            const clamped = this._clampFftRangeToLimit(plot, state);
            if (clamped) {
                const warning = this._fftWarningText(trace, 'tooManyPointsClamped', {
                    ...rejected,
                    samples: clamped.samples,
                });
                state.warnings = [warning];
                this._setFftStatus(plot, warning, 'warning');
                this._updateFftSelectionShapes(panelId, plot);
                this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
                this._applyPendingAnalysisFocus(plot, 'fft');
                this._syncFftOptionsPanel(plot);
                this._renderFftOptionsPanel(panelId, plot);
                this._refreshFftSpectrumPlot(panelId, plot).then(() => {
                    if (plot.mode !== 'fft' || plot._fftPreflightTooLarge) return;
                    state.warnings = [warning];
                    this._setFftStatus(plot, warning, 'warning');
                });
                return;
            }
            // Already at the largest fitting range, so the padding is what does
            // not fit: put back the combination that last worked.
            if (this._revertFftToLastAccepted(panelId, plot, state)) {
                const warning = this._fftWarningText(trace, 'tooManyPointsReverted', rejected);
                state.warnings = [warning];
                this._setFftStatus(plot, warning, 'warning');
                this._updateFftSelectionShapes(panelId, plot);
                this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
                this._applyPendingAnalysisFocus(plot, 'fft');
                this._syncFftOptionsPanel(plot);
                this._renderFftOptionsPanel(panelId, plot);
                this._refreshFftSpectrumPlot(panelId, plot).then(() => {
                    // The recompute reports its own success; restate why the
                    // settings moved back, or the revert looks like a glitch.
                    if (plot.mode !== 'fft' || plot._fftPreflightTooLarge) return;
                    state.warnings = [warning];
                    this._setFftStatus(plot, warning, 'warning');
                });
                return;
            }
            // Nothing to fall back to (the very first attempt was already too
            // large): say so and leave the controls where the user put them.
            const warning = this._fftWarningText(trace, 'tooManyPoints', rejected);
            state.warnings = [warning];
            this._setFftStatus(plot, warning, 'warning');
            this._setFftComputing(plot, false);
            this._syncFftOptionsPanel(plot);
            return;
        }
        if (adjusted) {
            // Keep the UI truthful: the green band and numeric controls must
            // show the exact smaller block that will be sent to the FFT, and
            // the view must sit close enough for its edges to be draggable.
            this._updateFftSelectionShapes(panelId, plot);
            this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
            this._applyPendingAnalysisFocus(plot, 'fft');
        }
        this._refreshFftSpectrumPlot(panelId, plot);
    };
    // Even "immediate" recomputes yield one task. This makes close/clear and
    // option buttons responsive and guarantees the loading label is painted.
    plot._fftRecomputeTimer = setTimeout(run, options.immediate ? 0 : 120);
};

proto._prepareFftAutoRange = async function(panelId, plot, token, options = {}) {
    const state = this._ensureFftState(plot);
    const trace = (plot.traces || []).find(item => this._isVisible(item));
    plot._fftPreflightTooLarge = null;
    // Same rule as the shared limiter: rebuilding the pane over a range that is
    // still the automatic preview owes it a focused view, or the selection is
    // drawn a few pixels wide and neither edge can be grabbed.
    if (options.initial === true && state.autoRangeLimited === true) state.autoRangeFocusPending = true;
    if (!trace) return false;
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    const n = Math.min(times?.length || 0, values?.length || 0);
    if (n < 2) return false;

    const lowerBound = value => {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (Number(times[mid]) < value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };
    const upperBound = value => {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (Number(times[mid]) <= value) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };

    let selectionStart = 0;
    let selectionEnd = n;
    if (!state.rangeFull) {
        const activeRange = this._activeFftRange(plot);
        if (Array.isArray(activeRange) && activeRange.length >= 2) {
            const lo = Math.min(Number(activeRange[0]), Number(activeRange[1]));
            const hi = Math.max(Number(activeRange[0]), Number(activeRange[1]));
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
                selectionStart = lowerBound(lo);
                selectionEnd = upperBound(hi);
            }
        }
    }
    const selectedCount = Math.max(0, selectionEnd - selectionStart);
    if (selectedCount < 2) return false;
    const estimatedMs = estimateFftDurationMs(selectedCount, state.zeroPaddingFactor);
    const estimatedNfft = nextPowerOfTwo(selectedCount)
        * normalizeZeroPaddingFactor(state.zeroPaddingFactor);
    // A panel built again over a range the user set — the data read again, a
    // Python dataset refreshed, the mode entered again — is not an opening:
    // the range is theirs (`rangeByUser`), and only what cannot be computed at
    // all is refused, as for any later recompute. Cutting it back to the fast
    // first block undid a Full the user had asked for.
    if (options.initial !== true || state.rangeByUser === true) {
        const effectiveMaxNfft = this._canUseFftWorker()
            ? this._fftComputationMaxNfft()
            : this._fftLiveMaxNfft();
        if (estimatedNfft > effectiveMaxNfft) {
            plot._fftPreflightTooLarge = {
                n: selectedCount,
                nfft: estimatedNfft,
                maxNfft: effectiveMaxNfft,
            };
        }
        return false;
    }
    // Keep the automatically selected transform itself around 2^18 NFFT even
    // when zero padding is enabled. The old fixed 262k source points became a
    // 4.2M-point transform at x16.
    const target = Math.min(
        selectedCount,
        Math.max(2, Math.floor(FFT_AUTO_TARGET_POINTS / state.zeroPaddingFactor)),
    );
    const needsInitialLimit = estimatedMs > FFT_AUTO_SLOW_MS;
    const needsTighterPriorLimit = state.autoRangeLimited && selectedCount > target;
    // Fast enough to transform whole — and yet a single NaN, or one hole in the
    // timestamps, refuses the entire selection, leaving a warning and no
    // spectrum at all. When time is not the problem but missing data is, pick
    // the longest stretch that has none instead of asking the user to hunt for
    // it with the green handles (#59).
    if (!needsInitialLimit && !needsTighterPriorLimit) {
        return this._selectLargestCleanFftRange(plot, state, {
            times, selectionStart, selectionEnd, lowerBound, upperBound,
        });
    }

    const blockIsClean = start => {
        const end = Math.min(selectionEnd, start + target);
        if (end - start < target) return false;
        let previousTime = NaN;
        let expectedStep = NaN;
        let stepTolerance = 0;
        for (let i = start; i < end; i++) {
            if (plot._fftPreparationToken !== token || plot.mode !== 'fft') return null;
            const time = Number(times[i]);
            const value = Number(values[i]);
            if (!Number.isFinite(time) || !Number.isFinite(value)
                || (i > start && !(time > previousTime))) return false;
            if (i > start) {
                const step = time - previousTime;
                if (i === start + 1) {
                    expectedStep = step;
                    // Same floor the sampling gate applies (see analyzeSampling
                    // in utils/fft.js): timestamps far from zero quantise their
                    // own differences, so on an absolute calendar this file's
                    // 0.0227 ms step varies by about 1% no matter how clean the
                    // recording is. Holding it to 1e-3 there rejects every
                    // block and walks the whole signal looking for one that
                    // cannot exist, which is why the panel hung on
                    // "Calculating FFT" instead of refusing outright.
                    const ulp = 2 ** (Math.floor(Math.log2(Math.max(Math.abs(time), 1))) - 52);
                    stepTolerance = Math.max(Math.abs(expectedStep) * 1e-3, 4 * ulp);
                } else if (!Number.isFinite(expectedStep)
                    || Math.abs(step - expectedStep) > stepTolerance) return false;
            }
            previousTime = time;
        }
        return true;
    };

    // Check the earliest consecutive blocks first. If the beginning contains
    // missing data, probe later blocks without linearly walking a multi-GB
    // signal. Each candidate is fully validated before it is selected.
    const candidateStarts = [];
    const candidateCount = Math.max(1, Math.ceil(selectedCount / target));
    const sequential = Math.min(candidateCount, 8);
    for (let block = 0; block < sequential; block++) {
        candidateStarts.push(selectionStart + block * target);
    }
    const probes = Math.min(24, candidateCount - sequential);
    for (let probe = 1; probe <= probes; probe++) {
        const block = sequential + Math.floor((probe * (candidateCount - sequential - 1)) / Math.max(1, probes));
        candidateStarts.push(selectionStart + block * target);
    }

    let cleanStart = -1;
    for (const start of [...new Set(candidateStarts)]) {
        const clean = blockIsClean(start);
        if (clean === null) return false;
        if (clean) {
            cleanStart = start;
            break;
        }
        // Failed candidates are uncommon, but a file with many sparse NaNs can
        // require several probes. Yield between candidates, never inside the
        // first bounded block: timer throttling under memory pressure made the
        // otherwise trivial 262k-sample validation take 10–12 seconds.
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    const foundCleanBlock = cleanStart >= 0;
    // Never fall back to the enormous range: even a pathological file with no
    // clean candidate must fail quickly and responsively with the normal
    // NaN/non-uniform warning. The generic wording does not claim this fallback
    // block was clean.
    if (!foundCleanBlock) cleanStart = selectionStart;
    state.rangeFull = false;
    state.autoRangeLimited = true;
    // Without this the automatic block is drawn a few pixels wide on the full
    // time axis and neither green edge can be grabbed. See the note on
    // ANALYSIS_FOCUS_PADDING in data-methods.js.
    state.autoRangeFocusPending = true;
    state.x1 = Number(times[cleanStart]);
    state.x2 = Number(times[cleanStart + target - 1]);
    const seconds = Math.max(5, Math.round(estimatedMs / 1000));
    state.autoRangeWarning = i18n.t(foundCleanBlock ? 'fftAutoRangeWarning' : 'analysisAutoRangeWarning')
        .replace('{seconds}', i18n.formatNumber(seconds))
        .replace('{samples}', i18n.formatNumber(target));
    this._syncFftOptionsPanel(plot);
    return true;
};

proto._refreshFftSpectrumPlot = async function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.fftDiv || plot.mode !== 'fft') return;
    const token = (plot._fftToken || 0) + 1;
    plot._fftToken = token;
    this._abortFftWorkerJob(plot);
    // This run's reads; the run it supersedes is stopped here.
    const runSignal = this._fftRunSignal(plot);
    const state = this._ensureFftState(plot);
    const range = this._activeFftRange(plot);
    const visible = (plot.traces || []).filter(trace => this._isVisible(trace));
    // Hidden traces must keep a greyed legend entry. An EMPTY legendonly trace
    // produces no legend entry in Plotly, so reuse the trace's PREVIOUS spectrum
    // data (it is hidden anyway; it refreshes when shown again).
    const prevByName = new Map((plot._fftSpectra || []).filter(s => s && s.name).map(s => [s.name, s]));
    const legendPlaceholder = (trace) => {
        const name = this._traceName(trace.varName, trace.fileId);
        const prev = prevByName.get(name);
        if (prev) return { ...prev, visible: 'legendonly' };
        return { x: [], y: [], type: 'scattergl', mode: 'lines', name, visible: 'legendonly', line: { color: trace.color, width: 1.5 } };
    };
    if (!visible.length) {
        this._setFftStatus(plot, i18n.t('fftNoVisibleTraces'), 'muted');
        this._setFftComputing(plot, false);
        await Plotly.react(plot.fftDiv, (plot.traces || []).map(legendPlaceholder), this._buildFftSpectrumLayout(plot), this._getPlotlyConfig());
        return;
    }

    // Only announce a computation that will actually happen. Hiding a curve or
    // switching to dB reuses every spectrum, and a "Computing FFT" pill there
    // described work the panel was not doing.
    const cacheKeys = visible.map(trace => this._fftSpectrumCacheKey(trace, range, state));
    const computing = cacheKeys.some(key => !this._cachedFftSpectrum(plot, key));
    if (computing) {
        this._setFftStatus(plot, i18n.t('fftCalculating'), 'loading');
        this._setFftComputing(plot, true);
    }
    const fullEntries = [];
    const warnings = state.autoRangeWarning ? [state.autoRangeWarning] : [];
    // Step of the analyzed span, as the uniformity gate measured it. Only worth
    // naming in the status when every plotted trace agrees on it; overlaid files
    // can carry different steps, and picking one of them would be a guess.
    const spanSteps = new Set();
    // How many samples each trace actually transformed. Same rule as the step
    // above: overlaid files can disagree, and naming one of them would be a
    // guess, so the count is only reported when they all match.
    const sampleCounts = new Set();
    const reasons = new Set();
    for (const [index, trace] of visible.entries()) {
        if (plot._fftToken !== token) return;
        const cacheKey = cacheKeys[index];
        let spectrum = this._cachedFftSpectrum(plot, cacheKey);
        if (!spectrum) {
            let series;
            try {
                series = await this._fftSeriesForTrace(trace, range, state, runSignal);
            } catch (err) {
                // Cancelled from the computing pill: its token is already gone.
                if (err?.name === 'AbortError') return;
                console.warn('[fft] failed to fetch series:', err);
                series = { ok: false, reason: 'fetchFailed' };
            }
            if (plot._fftToken !== token) return;
            if (!series?.ok) {
                if (series?.reason === 'nonUniform' || series?.reason === 'nonMonotonic') reasons.add('nonUniform');
                warnings.push(this._fftWarningText(trace, series?.reason || 'invalid'));
                continue;
            }
            try {
                spectrum = await this._computeFftSpectrumForSeries(plot, series, state);
            } catch (err) {
                if (plot._fftToken !== token || err?.name === 'AbortError') return;
                console.warn('[fft] failed to compute spectrum:', err);
                warnings.push(this._fftWarningText(trace, 'invalid'));
                continue;
            }
            if (plot._fftToken !== token) return;
            // A refusal is cached too: re-deciding it costs the same fetch and
            // the same uniformity scan that produced it.
            this._rememberFftSpectrum(plot, cacheKey, spectrum);
        }
        if (!spectrum.ok) {
            if (spectrum.reason === 'nonUniform' || spectrum.reason === 'nonMonotonic') reasons.add('nonUniform');
            warnings.push(this._fftWarningText(trace, spectrum.reason, spectrum));
            continue;
        }
        if (Number.isFinite(spectrum.sampling?.dt)) spanSteps.add(spectrum.sampling.dt);
        if (Number.isInteger(spectrum.n) && spectrum.n > 0) sampleCounts.add(spectrum.n);
        // The transform is scale-free; the amplitude scale is applied here, on
        // the amplitudes it produced. Its own warning (a dB-relative spectrum
        // with no peak to refer to) therefore belongs to this step, not to the
        // cached result.
        const scaled = applyAmplitudeScale(spectrum.rawAmplitudes, state.amplitudeScale);
        for (const warning of [...(spectrum.warnings || []), ...scaled.warnings]) {
            warnings.push(this._fftWarningText(trace, warning, spectrum));
        }
        // Keep the FULL spectrum (all NFFT/2 bins) so a zoom can reveal the fine
        // detail zero-padding buys. The drawn trace is a bounded, windowed
        // downsample built by _buildFftSpectrumTrace and rebuilt on zoom by
        // _refreshFftSpectrumWindow; storing the whole array here is cheap (one
        // typed array), unlike the per-bin period-label + render pass.
        fullEntries.push({
            index: fullEntries.length,
            name: this._traceName(trace.varName, trace.fileId),
            // Which signal this spectrum belongs to. The drawn trace needs only
            // the name; the CSV export needs the variable back, to head its
            // column with the signal's own unit.
            fileId: trace.fileId,
            varName: trace.varName,
            color: trace.color,
            visible: trace.visible ?? true,
            frequencies: spectrum.frequencies,
            amplitudes: scaled.amplitudes,
            // A spectrum from the worker brings the extent of its linear
            // amplitudes, found there: over the millions of bins of a large
            // transform the scan is a block of the main thread (#174).
            yExtent: scaled.amplitudes === spectrum.rawAmplitudes && spectrum.rawExtent !== undefined
                ? spectrum.rawExtent
                : this._finiteExtent([scaled.amplitudes]),
        });
    }

    state.warnings = warnings;
    plot._fftSpectraFull = fullEntries;
    if (plot._fftToken !== token) return;
    // Preserve the user's manual zoom on the spectrum across recomputes:
    // if an axis is not on autorange, keep its current range instead of
    // letting the rebuilt layout fall back to autorange / state limits.
    const view = plot._fftRecomputeView || {};
    plot._fftRecomputeView = null;
    // A panel rebuild (live update, transform change) hands the previous
    // spectrum zoom over via _fftPendingSpectrumView; otherwise fall back
    // to whatever the live spectrum axes currently show.
    const pending = plot._fftPendingSpectrumView || null;
    plot._fftPendingSpectrumView = null;

    // Window the drawn points to the frequency range the pane will actually
    // show, so a preserved zoom renders at full padded detail from the start.
    const liveXAxis = plot.fftDiv?._fullLayout?.xaxis;
    let displayRange = null;
    if (Array.isArray(pending?.xRange)) displayRange = pending.xRange;
    else if (view.preserveX !== false && liveXAxis && liveXAxis.autorange === false && Array.isArray(liveXAxis.range)) {
        // Through the converting reader: a period axis is logarithmic, so what
        // the layout reports is log10 of the window. Windowing the drawn points
        // with those numbers read as seconds left one bin of a 76-point curve
        // on screen — every recompute while zoomed, not just this one (#108).
        displayRange = this._fftAxisDataRange(plot, liveXAxis.range);
    }
    const builtByName = new Map();
    for (const entry of fullEntries) {
        builtByName.set(entry.name, this._buildFftSpectrumTrace(plot, entry, displayRange));
    }
    const spectra = this._orderedFftSpectrumTraces(plot, builtByName, legendPlaceholder);
    plot._fftSpectra = spectra;

    const layout = this._buildFftSpectrumLayout(plot);
    const keepAxis = (axisKey, preserve, pendingRange) => {
        if (preserve === false) return;
        if (Array.isArray(pendingRange)) {
            layout[axisKey] = { ...layout[axisKey], range: pendingRange.slice(), autorange: false };
            return;
        }
        const axis = plot.fftDiv?._fullLayout?.[axisKey];
        if (!axis || axis.autorange !== false || !Array.isArray(axis.range)) return;
        layout[axisKey] = { ...layout[axisKey], range: axis.range.slice(), autorange: false };
    };
    keepAxis('xaxis', view.preserveX, pending?.xRange);
    keepAxis('yaxis', view.preserveY, pending?.yRange);
    await Plotly.react(plot.fftDiv, spectra, layout, this._getPlotlyConfig());
    if (plot._fftToken !== token) return;
    this._installLegendHoverHint(plot.fftDiv);
    this._syncFftOptionsPanel(plot);
    this._installCursorHandlers(panelId, plot);
    this._syncCursorDisplay(panelId, plot);
    const bandsInRange = this._fftGapsOverlapAnalyzedRange(plot);
    if (warnings.length) {
        // No spectrum. If a band overlaps the span, that band is the actionable
        // part of the failure: another span may well work.
        const base = warnings.join(' | ');
        // Uneven spacing with no band to point at: a file in memory-saving mode
        // draws none (its axis in memory is an overview), and a step that
        // changes without leaving a hole is no gap. The same advice, without
        // the bands (#591).
        const uneven = !bandsInRange && reasons.has('nonUniform');
        const note = bandsInRange ? i18n.t('fftGapsWarning') : uneven ? i18n.t('fftUnevenSpanWarning') : '';
        this._setFftStatus(plot, note ? `${base} - ${note}` : base, 'warning');
    } else if (bandsInRange) {
        // A spectrum DID come out, so the span passed the uniformity gate and
        // nothing is missing within it. Telling the user to pick a span without
        // bands would be advice they have already followed, about a result that
        // is valid — so explain the bands instead.
        //
        // Typed as a warning for PLACEMENT, not severity: that is the type whose
        // full text goes to the side panel while the topbar points there. A
        // sentence this long does not belong in the topbar, and the panel is
        // where every other FFT explanation already lives.
        const spanDt = spanSteps.size === 1 ? [...spanSteps][0] : NaN;
        this._setFftStatus(plot, this._fftUniformSpanNote(spanDt), 'warning');
    } else if (sampleCounts.size === 1) {
        // The count answers the question the topbar leaves open on a large
        // file — how much of it this spectrum actually describes.
        this._setFftStatus(
            plot,
            i18n.t('fftReadySamples').replace('{samples}', i18n.formatNumber([...sampleCounts][0])),
            'ready',
        );
    } else {
        this._setFftStatus(plot, i18n.t('fftReady'), 'ready');
    }
    // A spectrum came out, so this range and padding are known to fit the
    // platform. That is what a later rejected combination falls back to.
    if (fullEntries.length) this._rememberAcceptedFftSettings(plot);
    // Terminal for this token (superseding runs manage their own pill on the
    // token-mismatch early returns above, so this only fires for the live run).
    this._setFftComputing(plot, false);
    this._settleFftRun(plot, runSignal);
};

// Order the spectrum pane's traces the way the panel lists its curves. Plotly
// builds the legend from the data order, so appending the hidden traces at the
// end made a curve drop to the bottom of the legend the moment it was clicked
// off — the list reshuffled under the pointer still hovering it. Each trace
// keeps its own slot here, drawn or greyed.
proto._orderedFftSpectrumTraces = function(plot, builtByName, legendPlaceholder) {
    const spectra = [];
    for (const trace of plot?.traces || []) {
        if (!this._isVisible(trace)) {
            // Hidden traces stay in the spectrum data as legendonly placeholders
            // so their legend entry persists (greyed) instead of vanishing.
            spectra.push(legendPlaceholder(trace));
            continue;
        }
        const built = builtByName.get(this._traceName(trace.varName, trace.fileId));
        // A visible trace with no spectrum failed the transform, and the warning
        // says why. It gets no legend entry — that is what tells it apart from a
        // curve the user switched off.
        if (built) spectra.push(built);
    }
    return spectra;
};

// Build one drawn spectrum trace from a full-resolution entry, windowed to the
// frequency range currently shown. `_fftExtent` always reports the FULL span so
// autoscale/axis limits cover the whole spectrum, not just the visible window.
proto._buildFftSpectrumTrace = function(plot, entry, range) {
    let lo = null;
    let hi = null;
    if (Array.isArray(range) && range.length >= 2) {
        lo = this._coerceAxisValue(range[0]);
        hi = this._coerceAxisValue(range[1]);
        if (Number.isFinite(lo) && Number.isFinite(hi) && lo > hi) { const t = lo; lo = hi; hi = t; }
    }
    const isPeriod = this._fftXAxisIsPeriod(plot);
    // The window arrives in the units of the axis on screen; the bins are
    // stored and searched by frequency, so a period window is read back.
    if (isPeriod) {
        const inverted = invertAxisWindow(lo, hi);
        lo = inverted.lo;
        hi = inverted.hi;
    }
    const windowed = windowSpectrumForDisplay(entry.frequencies, entry.amplitudes, lo, hi);
    const asPeriod = isPeriod ? periodSeriesFromSpectrum(windowed.frequencies, windowed.amplitudes) : null;
    const dispX = isPeriod ? asPeriod.periods : windowed.frequencies;
    const dispAmps = isPeriod ? asPeriod.amplitudes : windowed.amplitudes;
    const full = entry.frequencies;
    const fullExtent = isPeriod
        ? periodExtentOf(full)
        : { xMin: full.length ? Number(full[0]) : 0, xMax: full.length ? Number(full[full.length - 1]) : 1 };
    return {
        x: dispX,
        y: dispAmps,
        // WebGL keeps the windowed envelope smooth to pan/zoom and is cheap for
        // the bounded point count.
        type: 'scattergl',
        mode: 'lines',
        name: entry.name,
        visible: entry.visible,
        line: { color: entry.color, width: 1.5 },
        // The numbers are written by the readout (utils/hover-readout.js), the
        // same rule as every other hover: "627.4 µs", not "0.000627379 s".
        hovertemplate: `<b>%{fullData.name}</b><br>${HOVER_READOUT_TOKEN}<extra></extra>`,
        _hoverReadout: this._fftSpectrumHoverReadout(plot, isPeriod),
        _fftFullIndex: entry.index,
        _fftExtent: {
            ...fullExtent,
            yMin: entry.yExtent?.min,
            yMax: entry.yExtent?.max,
        },
    };
};

// What a spectrum hover reads: the axis value, the other reading of the same
// bin (frequency ↔ period), and the amplitude. The axis value keeps the digits
// that tell two neighbouring bins apart ('local'); the rest have four.
proto._fftSpectrumHoverReadout = function(plot, isPeriod) {
    const periodUnit = this._fftCursorPeriodUnit(plot);
    const bracket = text => String(text || '').trim().replace(/^\[|\]$/g, '');
    const frequencyUnit = bracket(this._fftFrequencyUnitSuffix(plot));
    const amplitudeUnit = bracket(this._fftAmplitudeUnitSuffix(plot));
    const label = key => `${this._escapeHTML(i18n.t(key))}`;
    const frequency = { label: label('fftFrequency'), unit: frequencyUnit };
    const period = {
        label: label('fftPeriod'),
        unit: periodUnit,
        // A period of a minute or more also reads as a duration, in seconds only.
        ...(periodUnit === 's' ? { suffix: 'naturalDuration' } : {}),
    };
    const amplitude = { label: label('fftAmplitudeShort'), source: 'y', unit: amplitudeUnit };
    // Only the axis reading needs the extra digits; the other one is a second
    // name for a bin the first already tells apart, and reads in four.
    const lines = isPeriod
        ? [{ ...period, source: 'x', resolution: 'local' }, { ...frequency, source: 'x', map: 'reciprocal' }, amplitude]
        : [{ ...frequency, source: 'x', resolution: 'local' }, { ...period, source: 'x', map: 'reciprocal' }, amplitude];
    const unitText = unit => (unit ? ` ${this._escapeHTML(unit)}` : '');
    const fallback = isPeriod
        ? `${period.label} = %{x:.6g}${unitText(periodUnit)}<br>${amplitude.label} = %{y:.4~g}${unitText(amplitudeUnit)}`
        : `${frequency.label} = %{x:.6g}${unitText(frequencyUnit)}<br>${amplitude.label} = %{y:.4~g}${unitText(amplitudeUnit)}`;
    return { lines, fallback };
};

// Zoom/pan on the spectrum re-windows each visible trace to the new frequency
// range, so the detail zero-padding computed appears as you zoom in. Restyle
// only touches the point arrays (not the axis range), so it can't loop against
// the relayout listener; legendonly placeholders are left untouched.
proto._refreshFftSpectrumWindow = function(panelId, plot = this.plots.get(panelId), range = null) {
    if (!plot?.fftDiv || !Array.isArray(plot._fftSpectraFull) || !plot._fftSpectraFull.length) return;
    const data = plot.fftDiv.data || [];
    const indices = [];
    const xs = [];
    const ys = [];
    data.forEach((tr, i) => {
        if (!tr || tr.visible === 'legendonly' || tr._fftFullIndex == null) return;
        const entry = plot._fftSpectraFull[tr._fftFullIndex];
        if (!entry) return;
        const built = this._buildFftSpectrumTrace(plot, entry, range);
        indices.push(i);
        xs.push(built.x);
        ys.push(built.y);
    });
    if (!indices.length) return;
    Plotly.restyle(plot.fftDiv, { x: xs, y: ys }, indices);
};

proto._fftSeriesForTrace = async function(trace, range, state, signal = null) {
    const fileData = this.files.get(trace.fileId)?.data;
    if (!fileData?.variables?.[trace.varName]) return { ok: false, reason: 'missingVariable' };
    const lazyMeta = fileData._duckdb;
    const source = lazyMeta?.source;
    if (source?.streamColumns) return this._fftLazySeries(trace, range, state, signal);
    if (source?.getRawColumnsRange) {
        const timeVar = this._getTimeVar(trace.fileId);
        const sourceRange = this._sourceRangeForDisplayRange(trace.fileId, range, timeVar);
        if (!sourceRange || !sourceRange.every(Number.isFinite)) return { ok: false, reason: 'invalidRange' };
        const maxRows = this._fftMaxRawRowsForState(state);
        const raw = await source.getRawColumnsRange(fileData, [trace.varName], sourceRange[0], sourceRange[1], maxRows, { signal });
        if (raw.truncated) return { ok: false, reason: 'tooManyPoints' };
        const transformed = this._transformFetchedPhaseTrajectory(trace.fileId, raw.x, raw.rowIndex, raw.yByVar, [trace.varName]);
        const selected = selectFftRange(transformed.time, transformed.valuesByVar.get(trace.varName), range);
        return {
            ok: true,
            times: selected.times,
            values: selected.values,
            timeKind: this._fftTimeKind(trace.fileId),
        };
    }

    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    const selected = selectFftRange(times, values, range);
    return {
        ok: true,
        times: selected.times,
        values: selected.values,
        timeKind: this._fftTimeKind(trace.fileId),
    };
};

// The rows of a lazy file in the FFT's range, every one of them, read as a
// stream rather than in one result (#174). The same rows as
// getRawColumnsRange (both are _rawRowsSql), the same transforms and the same
// cut, so the series — and the spectrum — are bit for bit the ones the single
// read gave. What changes is where the time goes:
//
//  · the rows arrive a chunk at a time and each chunk is transformed as it
//    comes, with a turn of the event loop in between, so the range controls,
//    the time series and the Cancel button keep answering while millions of
//    rows are converted. The single read converted them in one block of the
//    main thread: ~8 s for 8 M rows, during which nothing could be dragged;
//  · the stream runs on a connection of its own, so the time series' own
//    viewport queries do not wait behind it;
//  · a newer range aborts it (the run's signal, _fftRunSignal) and the query
//    stops where it is, instead of the new read queueing behind the old one;
//  · past the row limit it stops reading at once, rather than fetching the
//    limit plus one row to find out.
//
// Which rows, as the histogram reads them (_lazyHistogramPass): "Full" is
// every row of the file, not the span of the overview in memory, whose ends
// are a sample's and miss the file's first and last rows; and an axis
// generated from the row number is read whole and cut on the row's
// transformed time, each row at its position in the file — its source range
// cannot be told from the overview's ends.
proto._fftLazySeries = async function(trace, range, state, signal = null) {
    const fileData = this.files.get(trace.fileId)?.data;
    const source = fileData?._duckdb?.source;
    const timeVar = this._getTimeVar(trace.fileId);
    const full = state?.rangeFull === true;
    const byRow = this._isGeneratedIndexTime(trace.fileId, timeVar)
        || this._isGeneratedFromDetectedTime(trace.fileId, timeVar);
    const options = { signal, chunkRows: FFT_LAZY_CHUNK_ROWS };
    if (!full && !byRow) {
        const sourceRange = this._sourceRangeForDisplayRange(trace.fileId, range, timeVar);
        if (!sourceRange || !sourceRange.every(Number.isFinite)) return { ok: false, reason: 'invalidRange' };
        options.t0 = sourceRange[0];
        options.t1 = sourceRange[1];
    }
    let lo = -Infinity;
    let hi = Infinity;
    if (!full) {
        lo = Number(range?.[0]);
        hi = Number(range?.[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { ok: false, reason: 'invalidRange' };
        if (lo > hi) [lo, hi] = [hi, lo];
    }
    // On a row-number axis the whole file is read for any selection, so only
    // the rows in it count against the limit; elsewhere every row read does
    // (the read is the range).
    const cutHere = byRow && !full;
    const maxRows = this._fftMaxRawRowsForState(state);
    // getRawColumnsRange's row index: the row number for generated time (the
    // stream's t is that number), nothing for a real time column; on a
    // row-number axis, the row's position in the file.
    const generated = !!fileData._duckdb.generatedTime;
    const timeParts = [];
    const valueParts = [];
    let rows = 0;
    let kept = 0;
    for await (const chunk of source.streamColumns(fileData, [trace.varName], options)) {
        const n = chunk.x.length;
        if (!cutHere) {
            rows += n;
            // Leaving the loop closes the stream, which cancels its query.
            if (rows > maxRows) return { ok: false, reason: 'tooManyPoints' };
        }
        let rowIndex = generated ? chunk.x : null;
        if (byRow) {
            rowIndex = new Float64Array(n);
            for (let i = 0; i < n; i++) rowIndex[i] = chunk.rowStart + i;
        }
        const transformed = this._transformFetchedPhaseTrajectory(
            trace.fileId, chunk.x, rowIndex, chunk.yByVar, [trace.varName],
        );
        let time = transformed.time;
        let values = transformed.valuesByVar.get(trace.varName);
        if (cutHere) {
            // The cut selectFftRange makes on the whole series, chunk by
            // chunk: the same rows, since a row-number axis only ascends.
            ({ times: time, values } = selectFftRange(time, values, [lo, hi], { views: true }));
            rows += time.length;
            if (rows > maxRows) return { ok: false, reason: 'tooManyPoints' };
        }
        if (time.length) {
            timeParts.push(time);
            valueParts.push(values);
            kept += time.length;
        }
        // A batch DuckDB has already delivered resolves without a new task;
        // give the page one per chunk so a drag or a click is not held.
        await yieldToBrowser();
        if (signal?.aborted) throw abortError();
    }
    // Handed over as the chunks they came in, with the range: joining 8 M rows
    // and cutting the range out of them is a block of the main thread of its
    // own, so the worker does it (selectFftRangeFromParts) when it takes the
    // transform; a small read is joined here.
    return {
        ok: true,
        parts: { times: timeParts, values: valueParts, length: kept },
        // Full: every row read, nothing to cut.
        range: full ? null : range,
        timeKind: this._fftTimeKind(trace.fileId),
    };
};

// The signal a run of the FFT hands its reads: its own, tied to the panel's
// analysis signal so Cancel stops it too. A newer run aborts the one it
// supersedes (#174): the FFT's reads are this run's alone — nothing cached is
// shared with another panel or a later run — so stopping one costs nothing
// but the work it would have thrown away; leaving it running made the next
// range wait behind it on DuckDB. The shared helper (_analysisRunSignal) also
// serves the lazy SQL analyses (#384).
proto._fftRunSignal = function(plot) {
    return this._analysisRunSignal(plot, '_fftRunAbort');
};

// Stop the FFT run in flight, if any: its reads and its worker.
proto._abortFftRun = function(plot) {
    this._abortAnalysisRun(plot, '_fftRunAbort');
};

// A run that has finished lets go of the panel's signal.
proto._settleFftRun = function(plot, signal) {
    this._settleAnalysisRun(plot, '_fftRunAbort', signal);
};

// Token that changes whenever the data behind a trace could have changed.
proto._fftDataToken = function(fileId) {
    if (!this.files.has(fileId)) return null;
    const cache = this._transformCache(fileId);
    if (!cache) return null;
    let token = fftDataTokens.get(cache);
    if (token === undefined) {
        token = ++fftDataTokenSeq;
        fftDataTokens.set(cache, token);
    }
    return token;
};

// The identity of one computed spectrum. Deliberately excludes amplitudeScale
// (a pure remap of the amplitudes, see applyAmplitudeScale) and which traces are
// visible (each trace is transformed on its own).
proto._fftSpectrumCacheKey = function(trace, range, state) {
    if (!trace) return null;
    const token = this._fftDataToken(trace.fileId);
    if (token == null) return null;
    // On the whole signal each trace transforms its own full series, whatever
    // the other traces span — so the union range must not enter the key, or
    // closing a longer curve would invalidate the shorter ones for nothing.
    let span = 'full';
    if (!state.rangeFull) {
        const lo = Array.isArray(range) ? Number(range[0]) : NaN;
        const hi = Array.isArray(range) ? Number(range[1]) : NaN;
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        span = `${lo}:${hi}`;
    }
    return [
        trace.fileId,
        trace.varName,
        token,
        span,
        normalizeFftWindow(state.windowType),
        state.removeMean !== false ? 'mean' : 'raw',
        normalizeZeroPaddingFactor(state.zeroPaddingFactor),
        this._fftComputationMaxNfft(),
    ].join('\u0000');
};

proto._cachedFftSpectrum = function(plot, key) {
    if (!key) return null;
    const cache = plot?._fftSpectrumCache;
    const hit = cache?.get(key);
    if (!hit) return null;
    // Re-insert so Map iteration order stays least-recently-used first.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
};

proto._rememberFftSpectrum = function(plot, key, spectrum) {
    if (!key || !plot || !spectrum) return;
    if (!plot._fftSpectrumCache) plot._fftSpectrumCache = new Map();
    const cache = plot._fftSpectrumCache;
    cache.delete(key);
    cache.set(key, spectrum);
    let bins = 0;
    for (const entry of cache.values()) bins += entry?.rawAmplitudes?.length || 0;
    // Evict oldest-first until both budgets are met. The entry just stored is
    // last in iteration order, so the spectrum on screen is never the one freed.
    for (const oldest of cache.keys()) {
        if (cache.size <= 1) break;
        if (cache.size <= FFT_SPECTRUM_CACHE_MAX_ENTRIES && bins <= FFT_SPECTRUM_CACHE_MAX_BINS) break;
        bins -= cache.get(oldest)?.rawAmplitudes?.length || 0;
        cache.delete(oldest);
    }
};

proto._computeFftSpectrumForSeries = async function(plot, series, state) {
    // A lazy read comes as chunks (_fftLazySeries): joined and cut to the
    // range by the worker when the worker takes it, here otherwise.
    const parts = series.parts || null;
    const zeroPaddingFactor = normalizeZeroPaddingFactor(state.zeroPaddingFactor);
    // An upper bound for chunks, whose range has yet to be cut; it only
    // chooses where the transform runs.
    const n = parts
        ? Number(parts.length) || 0
        : Math.min(series.times?.length || 0, series.values?.length || 0);
    const estimatedNfft = nextPowerOfTwo(n) * zeroPaddingFactor;
    const offMainThread = estimatedNfft > this._fftWorkerThresholdNfft() && this._canUseFftWorker();
    let times = null;
    let values = null;
    if (!parts) {
        times = series.times instanceof Float64Array ? series.times : Float64Array.from(series.times || []);
        values = series.values instanceof Float64Array ? series.values : Float64Array.from(series.values || []);
    } else if (!offMainThread) {
        ({ times, values } = selectFftRangeFromParts(parts, series.range));
    }
    const input = {
        times,
        values,
        ...(parts && offMainThread ? { parts, range: series.range } : {}),
        timeKind: series.timeKind,
        removeMean: state.removeMean,
        windowType: state.windowType,
        zeroPaddingFactor,
        // Always computed linear: the panel applies dB / dB-relative to the
        // amplitudes afterwards, which is what lets a scale change reuse a
        // cached spectrum instead of running the transform again.
        amplitudeScale: 'normal',
        maxNfft: this._fftComputationMaxNfft(),
    };

    // Small transforms: synchronous is faster than spawning a worker.
    if (estimatedNfft <= this._fftWorkerThresholdNfft()) {
        return computeAmplitudeSpectrum(input);
    }
    // Larger ones go off the main thread so the tab never freezes. Without a
    // worker (e.g. file:// protocol) fall back to the synchronous path capped at
    // the main-thread limit exactly as before — unchanged for those setups.
    if (!this._canUseFftWorker()) {
        return computeAmplitudeSpectrum({ ...input, maxNfft: this._fftLiveMaxNfft() });
    }
    return this._computeFftSpectrumInWorker(plot, input);
};

proto._computeFftSpectrumInWorker = function(plot, input) {
    this._abortFftWorkerJob(plot);
    const id = `fft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let worker;
    try {
        worker = spawnWorker('fft', () => new Worker(new URL('../../workers/fft-worker.js', import.meta.url), { type: 'module' }));
    } catch (err) {
        const unavailable = new Error(err?.message || 'FFT worker unavailable');
        unavailable.name = 'WorkerUnavailableError';
        throw unavailable;
    }

    return new Promise((resolve, reject) => {
        const cleanup = () => {
            if (plot?._fftWorkerJob?.id === id) plot._fftWorkerJob = null;
            try { worker.terminate(); } catch (_) { /* ignore */ }
        };
        const rejectWith = (err) => {
            cleanup();
            reject(err);
        };
        plot._fftWorkerJob = { id, worker, reject: rejectWith };
        worker.addEventListener('message', (event) => {
            const { id: responseId, ok, spectrum, error } = event.data || {};
            if (responseId !== id) return;
            cleanup();
            if (ok) {
                resolve(spectrum);
                return;
            }
            const err = new Error(error?.message || 'FFT worker failed');
            err.name = error?.name || 'Error';
            err.stack = error?.stack || err.stack;
            reject(err);
        });
        worker.addEventListener('error', (event) => {
            const err = new Error(event?.message || 'FFT worker failed');
            rejectWith(err);
        });
        try {
            worker.postMessage({ id, input }, transferFftInputBuffers(input));
        } catch (err) {
            rejectWith(err);
        }
    });
};

proto._abortFftWorkerJob = function(plot, reason = 'FFT worker job superseded') {
    const job = plot?._fftWorkerJob;
    if (!job) return;
    plot._fftWorkerJob = null;
    try { job.worker?.terminate(); } catch (_) { /* ignore */ }
    const err = new Error(reason);
    err.name = 'AbortError';
    job.reject?.(err);
};

proto._canUseFftWorker = function() {
    return canUseWorkers('fft');
};

proto._fftComputationMaxNfft = function() {
    return this._fftHardMaxNfft();
};

proto._fftLiveMaxNfft = function() {
    return FFT_LIVE_MAX_POINTS;
};

// NFFT above which we prefer the Web Worker over a synchronous compute. Only a
// scheduling switch; when no worker is available we still fall back to the
// synchronous path up to _fftLiveMaxNfft (see _computeFftSpectrumForSeries).
proto._fftWorkerThresholdNfft = function() {
    return FFT_WORKER_THRESHOLD_POINTS;
};

proto._fftHardMaxNfft = function() {
    return globalThis.omvDesktop ? FFT_MAX_POINTS_DESKTOP : FFT_MAX_POINTS_WEB;
};

proto._fftMaxRawRowsForState = function(state = this._defaultFftState()) {
    const padding = normalizeZeroPaddingFactor(state.zeroPaddingFactor);
    return Math.max(2, Math.floor(this._fftComputationMaxNfft() / padding));
};

proto._fftTimeKind = function(fileId) {
    // Delegates to the canonical model (data-methods.js). Behavior-identical to the
    // former inline logic; see scripts/test-time-axis-readers.mjs for the proof.
    return this._canonicalFftKind(fileId);
};

proto._fftUsesCalendarTime = function(plot) {
    const trace = (plot?.traces || []).find(t => this._isVisible(t)) || plot?.traces?.[0];
    return trace ? this._fftTimeKind(trace.fileId) === 'datetime' : false;
};

proto._fftFrequencyAxisTitle = function(plot) {
    const trace = (plot?.traces || []).find(t => this._isVisible(t)) || plot?.traces?.[0];
    if (!trace) return i18n.t('fftFrequency');
    const kind = this._fftTimeKind(trace.fileId);
    if (kind === 'index') return i18n.t('fftFrequencyCycles');
    const timeVar = this._getTimeVar(trace.fileId);
    const mode = this._timeDisplayModeForVar(trace.fileId, timeVar);
    const unit = this._timeUnitLabel(trace.fileId);
    if (kind === 'datetime'
        || mode === 'elapsedDateTime'
        || mode === 'elapsedSeconds'
        || this._isGeneratedDurationTime(trace.fileId, timeVar)
        // Showing a numeric seconds axis as a duration changes how the numbers
        // are WRITTEN, not what they measure: the values are the same seconds,
        // so the spectrum is still in hertz. Without this the unit label reads
        // 'duration' instead of 's' and the axis fell back to the generic
        // 1/x-unit for a file that says Hz in every other format.
        || this._isNumericDurationAxis(trace.fileId, timeVar)
        || unit === 's'
        // A numeric time column that declares no unit at all. The app has
        // already decided what those numbers mean — _timeAxisModel calls the
        // axis 'elapsed' seconds, which is what lets it overlay a datetime
        // file — so falling back to "1/x-unit" here contradicted the app's own
        // reading of the same column (#43). The unit box in the CSV parsing
        // dialog is how a file that is NOT in seconds says so.
        || (kind === 'numeric' && !unit)) {
        return i18n.t('fftFrequencyHz');
    }
    return i18n.t('fftFrequencyGeneric');
};

proto._setFftLayout = function(panelId, layout) {
    const plot = this.plots.get(panelId);
    if (!plot?.fftContainer || !FFT_LAYOUTS.has(layout)) return;
    const state = this._ensureFftState(plot);
    state.layout = layout;
    plot.fftContainer.classList.toggle('fft-layout-horizontal', layout === 'horizontal');
    plot.fftContainer.classList.toggle('fft-layout-vertical', layout === 'vertical');
    Plotly.Plots.resize(plot.div);
    Plotly.Plots.resize(plot.fftDiv);
};

proto._toggleFftTimeSeries = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.fftContainer) return;
    const state = this._ensureFftState(plot);
    state.timeSeriesHidden = !state.timeSeriesHidden;
    plot.fftContainer.classList.toggle('fft-time-series-hidden', state.timeSeriesHidden);
    const button = plot.fftContainer.querySelector('.fft-time-series-btn');
    if (button) {
        button.classList.toggle('active', state.timeSeriesHidden);
        button.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    }
    if (!state.timeSeriesHidden && plot.div) {
        Plotly.Plots.resize(plot.div);
        this._refreshPanelDomOverlays(plot);
    }
    if (plot.fftDiv) Plotly.Plots.resize(plot.fftDiv);
    this._syncCursorDisplay(panelId, plot);
    // The analysis pane's floating fit buttons go when it is the only pane
    // left: the toolbar's are then its own.
    this._refreshAnalysisFitButtons(plot);
};

proto._toggleFftOptions = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.fftContainer) return;
    const state = this._ensureFftState(plot);
    state.optionsVisible = !state.optionsVisible;
    syncEdgeToggle(plot.fftContainer, !state.optionsVisible);
    const options = this._fftOptionsPanel(plot);
    if (options) options.hidden = !state.optionsVisible;
    const optionsBtn = plot.fftContainer.querySelector('.fft-options-btn');
    if (optionsBtn) {
        optionsBtn.classList.toggle('active', state.optionsVisible);
        optionsBtn.setAttribute('aria-pressed', String(state.optionsVisible));
    }
    Plotly.Plots.resize(plot.div);
    Plotly.Plots.resize(plot.fftDiv);
};

proto._resetFftView = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;
    const state = this._ensureFftState(plot);
    state.fMin = null;
    state.fMax = null;
    state.yMin = null;
    state.yMax = null;
    // Reset asks for the whole signal: the automatic block and its notice go,
    // and the range is the user's from here on.
    this._dismissFftAutoRangeWarning(plot);
    state.rangeFull = true;
    this._ensureFftRange(plot, { reset: true });
    this._syncFftOptionsPanel(plot);
    this._refreshFftTimePlot(panelId, plot);
    this._autoScalePlot(panelId, plot);
    this._scheduleFftRecompute(panelId, { immediate: true, preserveSpectrumX: false, preserveSpectrumY: false });
};

proto._activeFftRange = function(plot) {
    const state = this._ensureFftState(plot);
    const domain = this._fftDomain(plot);
    if (state.rangeFull) {
        // Whole signal: track the current domain so live-appended data is
        // always included.
        if (domain && Number.isFinite(domain.min) && Number.isFinite(domain.max)) {
            return [domain.min, domain.max];
        }
        return [0, 1];
    }
    let lo = hasFiniteFftValue(state.x1) ? Number(state.x1) : NaN;
    let hi = hasFiniteFftValue(state.x2) ? Number(state.x2) : NaN;
    if (!hasFiniteFftValue(lo) || !hasFiniteFftValue(hi)) {
        lo = domain?.min;
        hi = domain?.max;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    if (lo > hi) [lo, hi] = [hi, lo];
    if (domain) {
        lo = Math.max(domain.min, Math.min(domain.max, lo));
        hi = Math.max(domain.min, Math.min(domain.max, hi));
    }
    return [lo, hi];
};

// Narrow the selection to the longest stretch every visible trace has data
// for. Called only from the branch above, where the selection is small enough
// to transform whole: the search itself reads the missing-data intervals the
// time pane already computes (sampling gaps AND NaN runs — both refuse a
// transform, and the panel already draws them under one name), so on a signal
// small enough to scan it costs nothing extra.
//
// Deliberately does NOT set `autoRangeLimited`: that flag means "shortened
// because the transform would be slow" and drives the re-tightening in
// _prepareFftAutoRange. This shortening is about validity, not speed, and must
// not make the panel keep shrinking. It does use the same `autoRangeWarning`
// slot, so a range gesture dismisses it exactly like the speed one.
proto._selectLargestCleanFftRange = function(plot, state, span) {
    // The same guard the decorative bands use: on a signal too large to scan on
    // the UI thread, nothing here runs — which is also the case the issue set
    // aside ("para los casos donde el tiempo no es un problema").
    if (this._fftShouldSkipGlobalGapScan(plot)) return false;
    const { times, selectionStart, selectionEnd, lowerBound, upperBound } = span;
    const total = selectionEnd - selectionStart;
    if (total < 2) return false;
    const min = Number(times[selectionStart]);
    const max = Number(times[selectionEnd - 1]);
    if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return false;

    // Every visible trace at once: the panel has one selection, so a stretch is
    // only usable if nothing is missing from ANY of them over it. Pooling the
    // intervals and taking the complement is that intersection.
    const blocked = [];
    for (const intervals of this._missingDataInfo(plot).traceIntervals.values()) {
        for (const interval of intervals) blocked.push(interval);
    }
    const clear = largestClearInterval({ min, max }, blocked);
    // Nothing missing inside the selection: leave it exactly as the user left it.
    if (!clear.blockedCount) return false;
    // Nothing survives. Say nothing here — the transform's own NaN / non-uniform
    // warning names the real problem, and a selection of two samples would not
    // be an improvement on it.
    if (!clear.range) return false;

    const [lo, hi] = clear.range;
    const start = lowerBound(lo);
    const end = upperBound(hi);
    const samples = Math.max(0, end - start);
    if (samples < 2 || samples >= total) return false;

    state.rangeFull = false;
    state.x1 = lo;
    state.x2 = hi;
    // Without this the chosen stretch is drawn a few pixels wide on the full
    // time axis and neither green edge can be grabbed.
    state.autoRangeFocusPending = true;
    state.autoRangeWarning = i18n.t('fftMissingDataRangeWarning')
        .replace('{samples}', i18n.formatNumber(samples))
        .replace('{total}', i18n.formatNumber(total));
    this._syncFftOptionsPanel(plot);
    return true;
};

proto._ensureFftRange = function(plot, options = {}) {
    const state = this._ensureFftState(plot);
    const domain = this._fftDomain(plot);
    if (!domain) return state;
    const domainHasSpan = Number.isFinite(domain.min) && Number.isFinite(domain.max) && domain.min !== domain.max;
    const degenerate = domainHasSpan
        && hasFiniteFftValue(state.x1)
        && hasFiniteFftValue(state.x2)
        && Number(state.x1) === Number(state.x2);
    if (options.reset || !hasFiniteFftValue(state.x1) || !hasFiniteFftValue(state.x2) || degenerate) {
        state.x1 = domain.min;
        state.x2 = domain.max;
    }
    for (const key of ['x1', 'x2']) {
        if (!hasFiniteFftValue(state[key])) continue;
        state[key] = Math.max(domain.min, Math.min(domain.max, Number(state[key])));
    }
    return state;
};

proto._fftDomain = function(plot) {
    let min = Infinity;
    let max = -Infinity;
    for (const trace of plot?.traces || []) {
        const values = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        const n = values?.length || 0;
        if (!n) continue;
        // Imported time axes are ascending. Probe only the edges so opening FFT
        // never performs a full-array extent scan before its UI exists.
        const probe = Math.min(n, 1024);
        for (let i = 0; i < probe; i++) {
            const lo = Number(values[i]);
            if (Number.isFinite(lo)) { min = Math.min(min, lo); break; }
        }
        for (let i = 0; i < probe; i++) {
            const hi = Number(values[n - 1 - i]);
            if (Number.isFinite(hi)) { max = Math.max(max, hi); break; }
        }
        // A lazy file's overview is a sample of its rows: its ends are the
        // file's, read from the metadata (as the histogram's domain).
        if (this.files.get(trace.fileId)?.data?._duckdb) {
            const extent = this._lazyTimeExtent?.(trace.fileId);
            for (const value of extent || []) {
                if (!Number.isFinite(value)) continue;
                min = Math.min(min, value);
                max = Math.max(max, value);
            }
        }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
};

// Sampling gaps over the full transformed series of each visible file,
// memoized by a cheap signature so per-drag shape relayouts stay free.
proto._fftGapInfo = function(plot) {
    const visible = (plot?.traces || []).filter(t => this._isVisible(t));
    const seen = new Set();
    const files = [];
    const sigParts = [];
    for (const t of visible) {
        if (seen.has(t.fileId)) continue;
        seen.add(t.fileId);
        const times = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
        const n = times?.length || 0;
        files.push({ fileId: t.fileId, times, n });
        sigParts.push(`${t.fileId}:${n}:${n ? times[0] : ''}:${n ? times[n - 1] : ''}`);
    }
    const sig = sigParts.join('|');
    if (plot._fftGapsSig === sig && plot._fftGapsCache) return plot._fftGapsCache;

    const perFile = [];
    let count = 0;
    let totalMissing = 0;
    let largest = null;
    for (const file of files) {
        // Skip lazy overview samples — their irregular spacing isn't a real gap.
        if (!this._hasTruthfulGapSeries(file.fileId)) continue;
        const info = detectSamplingGaps(file.times);
        if (!info.gaps.length) continue;
        const timeKind = this._fftTimeKind(file.fileId);
        const timeVar = this._getTimeVar(file.fileId);
        perFile.push({ fileId: file.fileId, timeVar, timeKind, ...info });
        count += info.count;
        totalMissing += info.totalMissing;
        if (info.largest && (!largest || info.largest.dt > largest.dt)) {
            largest = { ...info.largest, timeKind };
        }
    }
    const result = { perFile, count, totalMissing, largest };
    plot._fftGapsSig = sig;
    plot._fftGapsCache = result;
    return result;
};

proto._fftShouldSkipGlobalGapScan = function(plot) {
    if (this._ensureFftState(plot).autoRangeLimited) return true;
    // Missing-data decorations are optional; selected-range validation is not.
    // On very large eager signals, keep the latter and avoid an O(n) full-file
    // pass merely to paint bands. This also keeps a manual range edit or a
    // switch back to "Full" from reviving the multi-second scan.
    return (plot?.traces || []).some(trace => {
        if (!this._isVisible(trace) || !this._hasTruthfulGapSeries(trace.fileId)) return false;
        const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        return (times?.length || 0) > FFT_LIVE_MAX_POINTS;
    });
};

// Red bands marking missing-data intervals on a time pane. Appearance keys
// off each interval's on-screen width (recomputed on zoom): wide intervals get
// a soft borderless fill that shows their extent; narrow ones — whose fill is
// sub-pixel and would otherwise vanish — get a stronger fill plus a pixel-width
// stroke so they stay visible. `items` are { fileId, timeVar, t0, t1 } in
// transformed-time units. Shared by the FFT pane and the timeseries
// "show missing data" overlay.
// Amber "highlighter" tone for missing-data bands. Deliberately not red: red
// collides with the 2nd trace colour (which is always present), making the
// bands blend into the data. Fill fades soft→strong with width; the stroke
// rescues sub-pixel bands.
proto._gapBandFill = function(alpha) {
    const a = alpha.toFixed(3);
    // Deeper amber in light theme so the faint wide/dense bands stay perceptible
    // on the white plot; bright amber in dark theme. Alpha (and the dense wash
    // cap) is unchanged, so the signal still reads through.
    return this.theme === 'dark' ? `rgba(255, 193, 7, ${a})` : `rgba(217, 119, 6, ${a})`;
};
// Stroke for narrow (sub-pixel) gaps. Theme-aware and fully opaque: the old
// semi-transparent amber all but vanished on the white light-theme plot. Light
// uses a deep amber for contrast against white; dark uses a brighter amber.
proto._gapBandStroke = function() {
    return this.theme === 'dark' ? 'rgba(255, 179, 51, 1)' : 'rgba(184, 96, 0, 1)';
};

// Merge missing-data intervals (per file, in x-order) whose present gap is
// narrower than ~1px at the current zoom. A signal with dense scattered missing
// data — e.g. 6% random NaN over millions of rows — otherwise produces hundreds
// of thousands of sub-pixel bands that pile into a solid wall; coalescing first
// yields a few honest "missing throughout" bands when zoomed out and separates
// them back into individual gaps as the user zooms in. Without axis metrics
// (pxPerUnit not finite) it merges only touching/overlapping intervals.
proto._coalesceGapItems = function(items, pxPerUnit) {
    const minGapData = Number.isFinite(pxPerUnit) && pxPerUnit > 0 ? 1 / pxPerUnit : 0;
    const byFile = new Map(); // one x-mapping per file+timeVar
    for (const it of items) {
        const key = `${it.fileId}\u0000${it.timeVar ?? ''}`;
        let group = byFile.get(key);
        if (!group) { group = []; byFile.set(key, group); }
        group.push(it);
    }
    const out = [];
    for (const group of byFile.values()) {
        group.sort((a, b) => a.t0 - b.t0);
        let cur = null;
        for (const it of group) {
            if (cur && it.t0 - cur.t1 <= minGapData) {
                if (it.t1 > cur.t1) cur.t1 = it.t1;
            } else {
                cur = { fileId: it.fileId, timeVar: it.timeVar, t0: it.t0, t1: it.t1 };
                out.push(cur);
            }
        }
    }
    return out;
};

// Whether the current view holds more missing intervals than there are pixels
// to resolve them (worse than one gap per 2px). Past that point individual
// bands merge into a wall AND per-gap line breaks shred the downsampled trace
// into invisible fragments — so callers fall back to: no bands, no breaks, just
// the clean signal envelope plus a "zoom in" hint. `items` are {t0,t1,...} in
// the transformed-time units that match the axis range.
proto._missingViewIsDense = function(plot, items) {
    if (!items?.length) return false;
    const xa = plot?.div?._fullLayout?.xaxis;
    if (!xa || !Array.isArray(xa.range) || !(xa._length > 0)) return false;
    let lo = this._coerceAxisValue(xa.range[0]);
    let hi = this._coerceAxisValue(xa.range[1]);
    if (lo > hi) { const t = lo; lo = hi; hi = t; }
    let visible = 0;
    for (const it of items) { if (it.t1 >= lo && it.t0 <= hi) visible++; }
    return visible > xa._length * 0.5;
};

// `denseOverride` lets the lazy path supply its own density verdict (derived
// from DuckDB bucket counts), since its intervals are already coalesced and
// `_missingViewIsDense` — which counts raw intervals — would misjudge them.
proto._adaptiveGapBandShapes = function(plot, items, denseOverride = null) {
    if (!items?.length) return [];
    const MAX_BANDS = 500;

    // Pixels per data unit for the current view, so an interval's screen width
    // is (t1 - t0) * pxPerUnit. NaN until the axis has laid out — treat narrow.
    // lo/hi are the VISIBLE range in the same units the items use (both are the
    // transformed-time values _plotlyTimeValue maps from; _coerceAxisValue turns
    // a date-string range into those ms).
    const xa = plot.div?._fullLayout?.xaxis;
    let pxPerUnit = NaN;
    let lo = -Infinity;
    let hi = Infinity;
    if (xa && Array.isArray(xa.range) && xa._length) {
        lo = this._coerceAxisValue(xa.range[0]);
        hi = this._coerceAxisValue(xa.range[1]);
        if (lo > hi) { const t = lo; lo = hi; hi = t; }
        const span = Math.abs(hi - lo);
        if (span > 0) pxPerUnit = xa._length / span;
    }

    // Clip to the visible range BEFORE coalescing/capping. Otherwise coalescing
    // spans off-screen gaps and the "widest N" guard is chosen globally — so a
    // gap right in front of the user (narrow, but the only one on screen) gets
    // dropped, while zoomed out the merges land on off-screen structure. Bands
    // must line up with the discontinuities actually visible in the trace.
    const clipped = [];
    for (const it of items) {
        if (it.t1 < lo || it.t0 > hi) continue;
        const t0 = it.t0 < lo ? lo : it.t0;
        const t1 = it.t1 > hi ? hi : it.t1;
        clipped.push(t0 === it.t0 && t1 === it.t1 ? it : { fileId: it.fileId, timeVar: it.timeVar, t0, t1 });
    }
    if (!clipped.length) return [];

    // Dense (see _missingViewIsDense): individual bands are meaningless — they
    // merge into a wall that buries the signal (SVG shapes sit over a WebGL
    // trace regardless of layer:'below'). The caller also skips per-gap line
    // breaks in this case, so the clean signal envelope stays visible.
    const dense = denseOverride === null ? this._missingViewIsDense(plot, items) : !!denseOverride;
    plot._missingTooDense = dense;

    // Coalesce at pixel resolution, so dense missing data never floods Plotly.
    // If it is STILL pathologically fragmented (sub-2px alternation), keep only
    // the widest merged bands as a final guard.
    const merged = this._coalesceGapItems(clipped, pxPerUnit);
    const list = merged.length > MAX_BANDS
        ? merged.slice().sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0)).slice(0, MAX_BANDS)
        : merged;

    // A dense view still gets a faint wash that reveals WHICH regions hold
    // missing data (and which are clean) — genuinely useful, e.g. region-based
    // gaps. The one exception (timeseries only): if the wash would cover almost
    // the entire view it is a uniform wall carrying no information and only
    // tinting the signal, so suppress it and let the "zoom in" pill speak. The
    // FFT pane has no pill, so it always keeps the wash.
    if (dense && plot.mode === 'timeseries') {
        const span = hi - lo;
        const covered = list.reduce((sum, it) => sum + (it.t1 - it.t0), 0);
        if (!(span > 0) || covered / span >= 0.9) return [];
    }

    const shapes = [];
    for (const it of list) {
        const widthPx = Number.isFinite(pxPerUnit) ? (it.t1 - it.t0) * pxPerUnit : 0;
        // Dense: a faint wash that keeps the signal readable (no stroke).
        // Sparse: fill fades strong(narrow)→soft(wide); narrow gaps get a stroke.
        const fillT = Math.max(0, Math.min(1, (widthPx - 3) / (30 - 3)));
        const denseAlpha = this.theme === 'dark' ? 0.14 : 0.18;
        const fillAlpha = dense ? denseAlpha : 0.8 + (0.28 - 0.8) * fillT;
        const strokeWidth = dense ? 0 : Math.max(0, 2 - widthPx / 1.5);
        shapes.push({
            type: 'rect',
            xref: 'x',
            yref: 'paper',
            x0: this._plotlyTimeValue(it.fileId, it.t0, it.timeVar),
            x1: this._plotlyTimeValue(it.fileId, it.t1, it.timeVar),
            y0: 0,
            y1: 1,
            fillcolor: this._gapBandFill(fillAlpha),
            line: strokeWidth > 0
                ? { color: this._gapBandStroke(), width: strokeWidth }
                : { width: 0 },
            layer: 'below',
        });
    }
    return shapes;
};

// The time pane draws missing-data bands beneath the Selection rectangle:
// sampling gaps (missing timestamps) AND NaN-value runs. NaN values don't
// break time uniformity, so they don't reach the "not uniform" gap warning,
// but they still block a clean FFT — the fftWarningNaN message tells the user
// to pick a NaN-free span, so the bands must show where those NaN are.
proto._fftTimePaneShapes = function(plot) {
    // _prepareFftAutoRange already verified that the automatically selected
    // span is finite, increasing and uniformly sampled. Running the decorative
    // missing-data detector here would scan (and sort deltas for) the complete
    // multi-GB source again, even though only this small span is displayed.
    // Per-trace FFT validation still reports NaN/non-uniform secondary traces.
    if (this._fftShouldSkipGlobalGapScan(plot)) {
        return this._fftSelectionShapes(plot);
    }
    // Lazy (view-mode) files can't be scanned in JS; their bands come from the
    // DuckDB bucket query cached on the plot by _refreshLazyMissingBands. Eager
    // files use the in-memory detection. Selection rectangle always on top.
    const lazy = (plot?.traces || []).some(t => this.files.get(t.fileId)?.data?._duckdb?.viewMode);
    const missing = lazy ? this._lazyMissingShapes(plot) : this._missingDataBandShapes(plot);
    return [...missing, ...this._fftSelectionShapes(plot)];
};

// (B) Break the plotted line across each missing-data interval so the pane
// never connects two points with a straight segment that pretends data exists
// in between. The break is inserted into the (possibly downsampled) trace by
// matching the numeric source x carried on __srcX against `intervals` (sorted
// ascending by t0). Used for FFT sampling gaps and timeseries gaps + NaN runs.
proto._applyLineBreaks = function(trace, intervals) {
    const srcX = trace.__srcX;
    delete trace.__srcX;
    if (!intervals?.length || !srcX?.length) return;
    const y = trace.y;
    const x = trace.x;
    const custom = Array.isArray(trace.customdata) ? trace.customdata : null;
    const nPts = Math.min(srcX.length, y.length);
    const outX = [];
    const outY = [];
    const outCustom = custom ? [] : null;
    let gi = 0;
    let broke = false;
    for (let i = 0; i < nPts; i++) {
        outX.push(x[i]);
        outY.push(y[i]);
        if (outCustom) outCustom.push(custom[i]);
        if (i + 1 >= nPts) continue;
        const a = srcX[i];
        const b = srcX[i + 1];
        while (gi < intervals.length && intervals[gi].t0 < a - 1e-6) gi++;
        if (gi < intervals.length && intervals[gi].t1 <= b + 1e-6) {
            // A NaN y-value with a duplicated x breaks the connecting segment.
            outX.push(x[i]);
            outY.push(NaN);
            if (outCustom) outCustom.push(null);
            broke = true;
        }
    }
    trace.x = outX;
    trace.y = outY;
    if (outCustom) trace.customdata = outCustom;
    // WebGL scatter does not render NaN gaps reliably; the panes are capped at
    // ~2000 plotted points, so SVG scatter is cheap and shows breaks correctly.
    if (broke && trace.type === 'scattergl') trace.type = 'scatter';
};

// ── Missing-data bands (sampling gaps + NaN runs) of the FFT time pane ──
// Always on there, with the classic detector the FFT's uniformity checks rely
// on. (The time-series NaN/Inf and Gaps tools are separate: marks-methods.js.)
// The per-trace interval map (traceIntervals) feeds the clean-range search.
// Sampling-gap and NaN-run detection read the in-memory time/value arrays. For
// a lazy file in view mode those are a RESERVOIR SAMPLE of the rows: the times
// are irregularly spaced by construction and the sampled NaNs are sparse, so
// detectSamplingGaps / detectNaNRuns would fabricate gaps and bands that don't
// exist (a clean uniform signal ends up flagged everywhere). Only trust a
// full-resolution, non-sampled series; truthful gap detection over a lazy file
// would need a dedicated DuckDB scan (future work), not the overview sample.
proto._hasTruthfulGapSeries = function(fileId) {
    return !this.files.get(fileId)?.data?._duckdb?.viewMode;
};

proto._missTraceKey = function(t) {
    return `${t.fileId}\u0000${t.varName}`;
};

// Union of time gaps (per file) and NaN runs (per visible trace), memoized by
// a cheap signature. It runs on the same in-memory arrays the time pane
// already builds: one cached O(n) pass, recomputed only when the signature
// changes.
proto._missingDataInfo = function(plot) {
    const visible = (plot?.traces || []).filter(t => this._isVisible(t));
    const sig = visible.map(t => {
        const times = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
        const n = times?.length || 0;
        return `${t.fileId}\u0000${t.varName}:${n}:${n ? times[0] : ''}:${n ? times[n - 1] : ''}`;
    }).join('|');
    if (plot._missSig === sig && plot._missCache) return plot._missCache;

    const fileGaps = new Map();       // fileId -> { timeVar, gaps: [{t0,t1}] }
    const traceIntervals = new Map(); // missTraceKey -> sorted [{t0,t1}]
    const bandItems = [];
    for (const t of visible) {
        // A reservoir-sampled overview has no truthful time spacing or NaN runs.
        if (!this._hasTruthfulGapSeries(t.fileId)) continue;
        if (!fileGaps.has(t.fileId)) {
            const times = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
            const timeVar = this._getTimeVar(t.fileId);
            const info = detectSamplingGaps(times);
            const gaps = info.gaps.map(g => ({ t0: g.t0, t1: g.t1 }));
            fileGaps.set(t.fileId, { timeVar, gaps });
            for (const g of gaps) bandItems.push({ fileId: t.fileId, timeVar, t0: g.t0, t1: g.t1 });
        }
        const entry = fileGaps.get(t.fileId);
        const times = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
        const values = this._getTransformedVariableData(t.fileId, t.varName);
        const nanRuns = detectNaNRuns(times, values);
        for (const r of nanRuns) bandItems.push({ fileId: t.fileId, timeVar: entry.timeVar, t0: r.t0, t1: r.t1 });
        const merged = [...entry.gaps, ...nanRuns.map(r => ({ t0: r.t0, t1: r.t1 }))]
            .sort((p, q) => p.t0 - q.t0);
        traceIntervals.set(this._missTraceKey(t), merged);
    }
    const result = { fileGaps, traceIntervals, bandItems };
    plot._missSig = sig;
    plot._missCache = result;
    return result;
};

proto._missingDataBandShapes = function(plot) {
    return this._adaptiveGapBandShapes(plot, this._missingDataInfo(plot).bandItems);
};

// (C) Does a band overlap the span the spectrum was built from? The gaps are
// detected over the WHOLE file, so this is what connects a band on screen to
// the range actually analyzed. What to SAY about it depends on whether the
// spectrum came out, which the caller knows and this does not.
proto._fftGapsOverlapAnalyzedRange = function(plot) {
    // The automatic span passed the strict uniformity check before it was
    // selected. Avoid a redundant full-file gap scan after the spectrum has
    // completed; on a one-hour decoded audio signal that scan dominates FFT.
    if (this._fftShouldSkipGlobalGapScan(plot)) return false;
    const info = this._fftGapInfo(plot);
    if (!info.count) return false;
    const [lo, hi] = this._activeFftRange(plot);
    for (const file of info.perFile) {
        for (const gap of file.gaps) {
            if (gap.t1 > lo && gap.t0 < hi) return true;
        }
    }
    return false;
};

// The note for a span that produced a spectrum despite carrying bands.
//
// Reaching here means the span passed the uniformity gate, and that gate is
// strict: a single dropped sample doubles one interval, which is a 100% error
// against a 0.1% tolerance, and a non-finite value is refused outright. So a
// computed spectrum is proof that nothing is missing RELATIVE TO THIS SPAN'S OWN
// step — the bands come from comparing the file against its own median, not
// from anything wrong inside the analyzed range.
//
// What the note must not do is guess why the spacing differs. A recorder
// switched to a slower rate and a recorder that lost nine of every ten samples
// produce identical data; neither this code nor anything else can separate them.
// So it states the spacing differs, and stops there.
proto._fftUniformSpanNote = function(spanSeconds) {
    return Number.isFinite(spanSeconds) && spanSeconds > 0
        ? i18n.t('fftGapsUniformSpan').replace('{dt}', formatNaturalDuration(spanSeconds))
        : i18n.t('fftGapsUniformSpanNoStep');
};

proto._fftSelectionShapes = function(plot) {
    if (this._ensureFftState(plot).rangeFull) return [];
    const [lo, hi] = this._activeFftRange(plot);
    const firstTrace = plot.traces?.[0];
    const timeVar = firstTrace ? this._getTimeVar(firstTrace.fileId) : null;
    const x0 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, lo, timeVar) : lo;
    const x1 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, hi, timeVar) : hi;
    // Green selection so it never reads as the amber Missing/NaN wash.
    const color = '#43a047';
    return [
        {
            type: 'rect',
            xref: 'x',
            yref: 'paper',
            x0,
            x1,
            y0: 0,
            y1: 1,
            fillcolor: 'rgba(67, 160, 71, 0.14)',
            line: { width: 0 },
            layer: 'below',
        },
        { type: 'line', xref: 'x', yref: 'paper', x0, x1: x0, y0: 0, y1: 1, line: { color, width: 2 } },
        { type: 'line', xref: 'x', yref: 'paper', x0: x1, x1, y0: 0, y1: 1, line: { color, width: 2 } },
    ];
};

proto._updateFftSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
    // `_fullLayout` is how Plotly says it still owns this div. A relayout on
    // one it has already torn down — the panel redrawn under a range-mode
    // click, which is what Full ⇄ Selection does — throws inside Plotly
    // ("Cannot read properties of undefined (reading '_guiEditing')").
    if (!plot?.div?._fullLayout || plot.mode !== 'fft') return;
    Plotly.relayout(plot.div, { shapes: this._fftTimePaneShapes(plot) });
    this._syncFftOptionsPanel(plot);
};

proto._dismissFftAutoRangeWarning = function(plot) {
    const state = this._ensureFftState(plot);
    // Any range gesture transfers ownership to the user. Subsequent preflights
    // may still reject a true hard-memory overflow, but must never silently
    // restore the initial fast block.
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    const warning = state.autoRangeWarning;
    if (!warning) return false;
    state.autoRangeWarning = null;
    if (Array.isArray(state.warnings)) {
        state.warnings = state.warnings.filter(message => message !== warning);
    }
    // The user has taken ownership of the range; remove the explanatory
    // warning immediately rather than leaving it visible until recompute ends.
    if (plot._fftStatusType === 'warning' && String(plot._fftStatusMessage || '').includes(warning)) {
        this._setFftStatus(plot, '', 'muted');
    } else {
        this._syncFftOptionsPanel(plot);
    }
    return true;
};

// The windowed overlay is cut to the analyzed range, so it must be rebuilt
// whenever the selection changes (drag end, inputs, sliders).
proto._refreshFftWindowedOverlayIfNeeded = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot || plot.mode !== 'fft') return;
    if (!this._ensureFftState(plot).showWindowed) return;
    this._refreshFftTimePlot(panelId, plot, { preserveView: true });
};

proto._installFftSelectionHandlers = function(panelId, plot) {
    if (!plot?.div || plot._fftSelectionDiv === plot.div) return;
    plot._fftSelectionDiv = plot.div;
    let dragging = null;
    const hitTest = (event) => {
        if (this._ensureFftState(plot).rangeFull) return null;
        if (!this._eventInsidePlotArea(plot.div, event)) return null;
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x)) return null;
        const domain = this._fftDomain(plot);
        if (!domain) return null;
        const [lo, hi] = this._activeFftRange(plot);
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
    // Plotly's drag layer pins its own cursor (crosshair), so a plain
    // style.cursor on the container never shows: toggle classes that
    // override the drag-layer cursor from CSS instead.
    const setCursorHint = (hit) => {
        plot.div.classList.toggle('fft-cursor-ew', hit === 'left' || hit === 'right');
        plot.div.classList.toggle('fft-cursor-grab', hit === 'move');
    };
    plot.div.addEventListener('mousemove', event => {
        if (dragging) return;
        setCursorHint(hitTest(event));
    });
    plot.div.addEventListener('mouseleave', () => {
        if (!dragging && plot.div) setCursorHint(null);
    });
    const onDown = (event) => {
        if (event.button !== 0) return;
        const hit = hitTest(event);
        if (!hit) return;
        const x = this._eventToXValue(plot.div, event);
        const [lo, hi] = this._activeFftRange(plot);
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
        const domain = this._fftDomain(plot);
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x) || !domain) return;
        const state = this._ensureFftState(plot);
        let lo = dragging.startLo;
        let hi = dragging.startHi;
        if (dragging.hit === 'left') lo = x;
        else if (dragging.hit === 'right') hi = x;
        else {
            const width = dragging.startHi - dragging.startLo;
            let delta = x - dragging.startX;
            if (dragging.startLo + delta < domain.min) delta = domain.min - dragging.startLo;
            if (dragging.startHi + delta > domain.max) delta = domain.max - dragging.startHi;
            lo = dragging.startLo + delta;
            hi = dragging.startHi + delta;
        }
        if (lo > hi) [lo, hi] = [hi, lo];
        this._dismissFftAutoRangeWarning(plot);
        state.x1 = Math.max(domain.min, Math.min(domain.max, lo));
        state.x2 = Math.max(domain.min, Math.min(domain.max, hi));
        this._updateFftSelectionShapes(panelId, plot);
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = null;
        document.body.classList.remove('fft-selection-dragging');
        document.body.classList.remove('fft-selection-moving');
        if (plot.div) setCursorHint(null);
        this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
        this._scheduleFftRecompute(panelId);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._fftSelectionDocListeners = { move: onMove, up: onUp };
    // A finger drags the same band: see _alsoDragWithTouch (#110).
    this._alsoDragWithTouch(plot.div, plot, '_fftSelectionTouchDiv', { hitTest, onDown, onMove, onUp });
};

proto._installFftSplitterHandlers = function(panelId, plot) {
    const splitter = plot?.fftContainer?.querySelector('.fft-splitter');
    if (!splitter || splitter._fftBound) return;
    splitter._fftBound = true;
    let dragging = false;
    const apply = (event) => {
        if (!plot.fftContainer) return;
        const state = this._ensureFftState(plot);
        const area = plot.fftContainer.querySelector('.fft-plot-area');
        const rect = area?.getBoundingClientRect();
        if (!rect?.width || !rect?.height) return;
        const fraction = state.layout === 'vertical'
            ? (event.clientY - rect.top) / rect.height
            : (event.clientX - rect.left) / rect.width;
        state.split = Math.max(0.2, Math.min(0.8, fraction));
        plot.fftContainer.style.setProperty('--fft-split', `${Math.round(state.split * 1000) / 10}%`);
        Plotly.Plots.resize(plot.div);
        Plotly.Plots.resize(plot.fftDiv);
    };
    splitter.addEventListener('mousedown', event => {
        dragging = true;
        event.preventDefault();
        document.body.classList.add('fft-split-dragging');
    });
    const onMove = event => {
        if (dragging) apply(event);
    };
    const onUp = () => {
        dragging = false;
        document.body.classList.remove('fft-split-dragging');
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._fftSplitterDocListeners = { move: onMove, up: onUp };
    void panelId;
};

// The options panel is held by reference, not looked up inside the panel: on a
// phone it is lent to the Analyze sheet, outside the panel, while it is shown.
proto._fftOptionsPanel = function(plot) {
    return plot?.fftOptionsEl || plot?.fftContainer?.querySelector('.fft-options') || null;
};

proto._renderFftOptionsPanel = function(panelId, plot) {
    const state = this._ensureFftState(plot);
    const options = this._fftOptionsPanel(plot);
    if (!options) return;
    const domain = this._fftDomain(plot);
    const makeRow = (labelText, control, tooltip = '') => {
        const label = document.createElement('label');
        label.className = 'fft-option-row';
        if (tooltip) label.title = tooltip;
        const span = document.createElement('span');
        span.textContent = labelText;
        label.append(span, control);
        return label;
    };
    const makeInput = (key, className = '') => {
        const isAxisLimit = FFT_AXIS_LIMIT_KEYS.has(key);
        // Datetime axes store x1/x2 as epoch ms: show a date-time picker
        // instead of a meaningless 13-digit number.
        const isCalendarRange = (key === 'x1' || key === 'x2') && this._fftUsesCalendarTime(plot);
        const input = document.createElement('input');
        input.type = isCalendarRange ? 'datetime-local' : 'number';
        input.step = isCalendarRange ? '1' : 'any';
        input.className = `fft-number-input ${className}`.trim();
        input.value = isCalendarRange
            ? fftMsToDatetimeInput(state[key])
            : formatFftInputValue(isAxisLimit ? this._fftAxisLimitDisplayValue(plot, key) : state[key]);
        input.dataset.fftKey = key;
        if (isAxisLimit) input.dataset.fftAxisLimit = 'true';
        if (key === 'x1' || key === 'x2') input.disabled = !!state.rangeFull;
        input.addEventListener('change', () => {
            const state = this._ensureFftState(plot);
            const n = isCalendarRange ? fftDatetimeInputToMs(input.value) : Number(input.value);
            if (key === 'x1' || key === 'x2') this._dismissFftAutoRangeWarning(plot);
            state[key] = Number.isFinite(n) ? n : null;
            if (FFT_AXIS_LIMIT_KEYS.has(key)) {
                this._applyFftAxisLimits(plot);
            } else {
                this._ensureFftRange(plot);
                this._updateFftSelectionShapes(panelId, plot);
                this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
                this._scheduleFftRecompute(panelId);
            }
            this._syncFftOptionsPanel(plot);
        });
        return input;
    };
    const makeAxisLimitRange = (key) => {
        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'fft-range-input fft-axis-limit-slider';
        input.dataset.fftKey = key;
        input.dataset.fftAxisLimit = 'true';
        this._configureFftAxisLimitSlider(input, plot, key);
        input.addEventListener('input', () => {
            const state = this._ensureFftState(plot);
            const n = axisSliderValue(Number(input.value), input.dataset.fftLogSlider === 'true');
            state[key] = Number.isFinite(n) ? n : null;
            this._applyFftAxisLimits(plot);
            this._syncFftOptionsPanel(plot);
        });
        return input;
    };
    const makeSelect = (key, optionsList) => {
        const select = document.createElement('select');
        select.className = 'fft-select';
        select.dataset.fftKey = key;
        for (const item of optionsList) {
            const option = document.createElement('option');
            option.value = item.value;
            option.textContent = item.label;
            select.appendChild(option);
        }
        select.value = state[key];
        select.addEventListener('change', () => {
            if (key === 'xAxisMode') {
                this._setFftXAxisMode(panelId, select.value);
                return;
            }
            if (key === 'periodUnit') {
                // Only the labels change. Nothing is redrawn and nothing is
                // refitted: the curve and the window it is seen through are the
                // same either way, so a reader zoomed in on a peak keeps it.
                this._ensureFftState(plot).periodUnit = normalizePeriodUnitMode(select.value);
                this._applyFftPeriodUnit(plot);
                this._syncFftOptionsPanel(plot);
                return;
            }
            this._setFftOptions(panelId, { [key]: select.value });
        });
        return select;
    };
    const makeToggle = (key) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'fft-checkbox';
        input.checked = !!state[key];
        input.dataset.fftKey = key;
        input.addEventListener('change', () => {
            this._setFftOptions(panelId, { [key]: !!input.checked });
        });
        return input;
    };

    options.innerHTML = '';
    const message = document.createElement('div');
    message.className = 'fft-message';
    message.hidden = true;
    options.appendChild(message);

    // The shared range block (analysis-range-methods.js). The FFT panel is
    // where this block was first written; it is now one piece of code that
    // every analysis builds its own from.
    const seedSelectionFromView = () => {
        const xa = plot.div?._fullLayout?.xaxis;
        let lo = this._coerceAxisValue(xa?.range?.[0]);
        let hi = this._coerceAxisValue(xa?.range?.[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
        if (lo > hi) [lo, hi] = [hi, lo];
        if (domain) {
            lo = Math.max(domain.min, Math.min(domain.max, lo));
            hi = Math.max(domain.min, Math.min(domain.max, hi));
        }
        state.x1 = lo;
        state.x2 = hi;
        this._ensureFftRange(plot);
    };
    options.appendChild(this._buildAnalysisRangeSection({
        prefix: 'fft',
        rangeFull: state.rangeFull,
        lo: state.x1,
        hi: state.x2,
        domain,
        calendar: this._fftUsesCalendarTime(plot),
        onMode: (isFull) => {
            const st = this._ensureFftState(plot);
            this._dismissFftAutoRangeWarning(plot);
            st.rangeFull = isFull;
            st.autoRangeLimited = false;
            st.rangeByUser = true;
            // The selection starts as the currently visible time span.
            if (!isFull) seedSelectionFromView();
            this._updateFftSelectionShapes(panelId, plot);
            this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
            this._scheduleFftRecompute(panelId);
            this._syncFftOptionsPanel(plot);
        },
        onType: (key, value) => {
            const st = this._ensureFftState(plot);
            this._dismissFftAutoRangeWarning(plot);
            st[key] = value;
            this._ensureFftRange(plot);
            this._updateFftSelectionShapes(panelId, plot);
            this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
            this._scheduleFftRecompute(panelId);
            this._syncFftOptionsPanel(plot);
        },
        onSlide: (key, value) => {
            const st = this._ensureFftState(plot);
            this._dismissFftAutoRangeWarning(plot);
            st[key] = value;
            this._syncFftOptionsPanel(plot, { skipRangeSliders: true });
            this._updateFftSelectionShapes(panelId, plot);
        },
        onCommit: () => {
            this._refreshFftWindowedOverlayIfNeeded(panelId, plot);
            this._scheduleFftRecompute(panelId);
        },
    }));

    options.appendChild(makeRow(i18n.t('fftWindow'), makeSelect('windowType', [
        { value: 'none', label: i18n.t('fftWindowNone') },
        { value: 'hann', label: 'Hann' },
        { value: 'hamming', label: 'Hamming' },
        { value: 'blackman', label: 'Blackman' },
        { value: 'flattop', label: 'Flat top' },
    ]), i18n.t('fftWindowTooltip')));
    options.appendChild(makeRow(i18n.t('fftShowWindowed'), makeToggle('showWindowed'), i18n.t('fftShowWindowedTooltip')));
    options.appendChild(makeRow(i18n.t('fftRemoveMean'), makeToggle('removeMean'), i18n.t('fftRemoveMeanTooltip')));

    const zeroPaddingWrap = document.createElement('div');
    zeroPaddingWrap.className = 'fft-control-help';
    const zeroPaddingHelpBtn = document.createElement('button');
    zeroPaddingHelpBtn.type = 'button';
    zeroPaddingHelpBtn.className = 'fft-help-btn';
    zeroPaddingHelpBtn.textContent = '?';
    zeroPaddingHelpBtn.title = i18n.t('fftZeroPaddingTooltip');
    zeroPaddingHelpBtn.setAttribute('aria-expanded', 'false');
    const zeroPaddingPopover = document.createElement('div');
    zeroPaddingPopover.className = 'fft-help-popover';
    zeroPaddingPopover.hidden = true;
    zeroPaddingPopover.textContent = i18n.t('fftZeroPaddingHelp');
    zeroPaddingHelpBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const show = zeroPaddingPopover.hidden;
        zeroPaddingPopover.hidden = !show;
        zeroPaddingHelpBtn.setAttribute('aria-expanded', String(show));
    });
    zeroPaddingWrap.append(makeSelect('zeroPaddingFactor', [
        { value: '1', label: 'x1' },
        { value: '2', label: 'x2' },
        { value: '4', label: 'x4' },
        { value: '8', label: 'x8' },
        { value: '16', label: 'x16' },
    ]), zeroPaddingHelpBtn);
    options.appendChild(makeRow(i18n.t('fftZeroPadding'), zeroPaddingWrap, i18n.t('fftZeroPaddingTooltip')));
    options.appendChild(zeroPaddingPopover);
    this._installFftHelpDismissHandlers(plot);

    options.appendChild(makeRow(i18n.t('fftAmplitudeScale'), makeSelect('amplitudeScale', [
        { value: 'normal', label: i18n.t('fftScaleNormal') },
        { value: 'db', label: 'dB' },
        { value: 'dbRelative', label: i18n.t('fftScaleDbRelative') },
    ]), i18n.t('fftAmplitudeScaleTooltip')));

    // The same spectrum, read from the other end (#108).
    options.appendChild(makeRow(i18n.t('fftXAxis'), makeSelect('xAxisMode', [
        { value: 'frequency', label: i18n.t('fftXAxisFrequency') },
        { value: 'period', label: i18n.t('fftXAxisPeriod') },
    ]), i18n.t('fftXAxisTooltip')));

    // Frequency in decades, as in a Bode plot. Offered on the frequency reading
    // only: the period axis is logarithmic already.
    if (!this._fftXAxisIsPeriod(plot)) {
        const logInput = document.createElement('input');
        logInput.type = 'checkbox';
        logInput.className = 'fft-checkbox';
        logInput.checked = !!state.freqLog;
        logInput.dataset.fftKey = 'freqLog';
        // Not a recompute: the same bins, read on another scale (and refitted).
        logInput.addEventListener('change', () => {
            if (!!this._ensureFftState(plot).freqLog !== logInput.checked) this._toggleFftFrequencyLog(panelId);
        });
        options.appendChild(makeRow(i18n.t('fftLogScale'), logInput, i18n.t('fftLogScaleTooltip')));
    }

    // A period of 86400 is a day, and a series that oscillates with the day is
    // exactly what a period axis is for. Offered only where the axis is in
    // seconds: a file counted in samples has no hours in it.
    if (this._fftXAxisIsPeriod(plot) && this._fftCursorPeriodUnit(plot) === 's') {
        options.appendChild(makeRow(i18n.t('fftPeriodUnit'), makeSelect('periodUnit', [
            { value: 'seconds', label: i18n.t('fftPeriodUnitSeconds') },
            { value: 'calendar', label: i18n.t('fftPeriodUnitCalendar') },
        ]), i18n.t('fftPeriodUnitTooltip')));
    }

    const axesTitle = document.createElement('div');
    axesTitle.className = 'fft-options-subtitle';
    axesTitle.textContent = i18n.t('fftAxisLimits');
    options.appendChild(axesTitle);
    const axisGrid = document.createElement('div');
    axisGrid.className = 'fft-axis-grid';
    const makeAxisBound = (key) => {
        const wrap = document.createElement('div');
        wrap.className = 'fft-axis-bound';
        const tooltip = this._fftAxisLimitTooltip(key, plot);
        wrap.append(makeRow(this._fftAxisLimitLabel(plot, key), makeInput(key), tooltip), makeAxisLimitRange(key));
        return wrap;
    };
    axisGrid.append(
        makeAxisBound('fMin'),
        makeAxisBound('fMax'),
        makeAxisBound('yMin'),
        makeAxisBound('yMax'),
    );
    options.appendChild(axisGrid);

    const autoAmplitudeBtn = document.createElement('button');
    autoAmplitudeBtn.type = 'button';
    autoAmplitudeBtn.className = 'fft-auto-amplitude-btn';
    autoAmplitudeBtn.textContent = i18n.t('fftAutoAmplitude');
    autoAmplitudeBtn.title = i18n.t('fftAutoAmplitudeTooltip');
    autoAmplitudeBtn.addEventListener('click', (event) => {
        event.preventDefault();
        const state = this._ensureFftState(plot);
        state.yMin = null;
        state.yMax = null;
        // Only the amplitude axis: leave any manual frequency zoom alone.
        if (plot.fftDiv) Plotly.relayout(plot.fftDiv, { 'yaxis.autorange': true });
        this._syncFftOptionsPanel(plot);
    });
    options.appendChild(autoAmplitudeBtn);

    const autoXRangeBtn = document.createElement('button');
    autoXRangeBtn.type = 'button';
    autoXRangeBtn.className = 'fft-auto-xrange-btn';
    const periodAxis = this._fftXAxisIsPeriod(plot);
    autoXRangeBtn.textContent = i18n.t(periodAxis ? 'fftAutoXRangePeriod' : 'fftAutoXRange');
    autoXRangeBtn.title = i18n.t(periodAxis ? 'fftAutoXRangePeriodTooltip' : 'fftAutoXRangeTooltip');
    autoXRangeBtn.addEventListener('click', (event) => {
        event.preventDefault();
        const state = this._ensureFftState(plot);
        state.fMin = null;
        state.fMax = null;
        this._fitFftXAxis(plot);
        this._syncFftOptionsPanel(plot);
    });
    options.appendChild(autoXRangeBtn);
};

proto._installFftHelpDismissHandlers = function(plot) {
    if (!plot || plot._fftHelpDocListeners) return;
    const closeHelp = () => {
        const options = this._fftOptionsPanel(plot);
        const popover = options?.querySelector('.fft-help-popover');
        if (!popover || popover.hidden) return false;
        popover.hidden = true;
        options.querySelector('.fft-help-btn')?.setAttribute('aria-expanded', 'false');
        return true;
    };
    const onClick = (event) => {
        if (event.target.closest?.('.fft-help-btn') || event.target.closest?.('.fft-help-popover')) return;
        closeHelp();
    };
    const onKey = (event) => {
        if (event.key === 'Escape') closeHelp();
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    plot._fftHelpDocListeners = { click: onClick, key: onKey };
};

proto._fftAxisLimitTooltip = function(key, plot = null) {
    const period = plot ? this._fftXAxisIsPeriod(plot) : false;
    if (key === 'fMin') return i18n.t(period ? 'fftTMinTooltip' : 'fftFMinTooltip');
    if (key === 'fMax') return i18n.t(period ? 'fftTMaxTooltip' : 'fftFMaxTooltip');
    if (key === 'yMin') return i18n.t('fftYMinTooltip');
    if (key === 'yMax') return i18n.t('fftYMaxTooltip');
    return '';
};

proto._syncFftOptionsPanel = function(plot, options = {}) {
    const state = this._ensureFftState(plot);
    const panel = this._fftOptionsPanel(plot);
    if (!panel) return;
    // The range block, as every analysis syncs it.
    this._syncAnalysisRangeSection(panel, {
        prefix: 'fft',
        rangeFull: state.rangeFull,
        lo: state.x1,
        hi: state.x2,
        domain: this._fftDomain(plot),
        calendar: this._fftUsesCalendarTime(plot),
        skipRole: options.skipRangeSliders ? 'slider' : null,
    });
    panel.querySelectorAll('[data-fft-key]').forEach(input => {
        const key = input.dataset.fftKey;
        if (!key || !(key in state)) return;
        // The two range bounds were just done, above.
        if (key === 'x1' || key === 'x2') return;
        const isAxisLimit = input.dataset.fftAxisLimit === 'true';
        if (input.type === 'checkbox') input.checked = !!state[key];
        else if (input.tagName?.toLowerCase() === 'select') input.value = String(state[key]);
        else if (input.type === 'range') {
            if (isAxisLimit) this._configureFftAxisLimitSlider(input, plot, key);
        } else if (isAxisLimit) {
            input.value = formatFftInputValue(this._fftAxisLimitDisplayValue(plot, key));
        } else if (input.type === 'datetime-local') {
            input.value = fftMsToDatetimeInput(state[key]);
        } else input.value = formatFftInputValue(state[key]);
    });
    this._syncFftMessage(plot);
};

// A prominent, non-blocking "computing" pill centered over the spectrum pane.
// Unlike the small topbar status text, it reads at a glance, and because it is
// pointer-events:none and the spectrum is only replaced at the final
// Plotly.react, the user can keep panning/zooming the spectrum already shown
// while a new range recomputes. Reuses the lazy-detail indicator styling.
proto._setFftComputing = function(plot, loading) {
    // The shared pill (analysis-busy-methods.js), with its Cancel button.
    this._setAnalysisComputing(plot, loading, { label: i18n.t('fftCalculating'), className: 'fft-computing-indicator' });
};

proto._setFftStatus = function(plot, message, type = 'muted') {
    // A result on screen: its settings noted for Cancel (the pill is driven
    // by _setFftComputing).
    this._noteAnalysisStatus?.(plot, type, { pill: false });
    const el = plot?.fftContainer?.querySelector('.fft-status');
    if (el) {
        // Warnings show in full only in the side panel; the topbar just
        // points there (the panel may be hidden). The tooltip keeps the
        // full text either way.
        el.textContent = (type === 'warning' && message)
            ? i18n.t('fftWarningSeePanel')
            : (message || '');
        el.className = `fft-status fft-status-${type}`;
        el.title = message || '';
    }
    plot._fftStatusMessage = message || '';
    plot._fftStatusType = type;
    this._syncFftMessage(plot);
};

proto._syncFftMessage = function(plot) {
    const box = this._fftOptionsPanel(plot)?.querySelector('.fft-message');
    if (!box) return;
    const message = plot._fftStatusMessage || '';
    const type = plot._fftStatusType || 'muted';
    const show = !!message && (type === 'warning' || type === 'loading');
    box.hidden = !show;
    box.textContent = show ? message : '';
    box.className = `fft-message fft-message-${type}`;
};

// The last (range, zero padding) combination the platform actually accepted.
// Recorded only after a spectrum came out, so it is always a setting known to
// fit — which is what makes it safe to fall back to.
proto._rememberAcceptedFftSettings = function(plot) {
    const state = this._ensureFftState(plot);
    plot._fftLastAccepted = {
        rangeFull: !!state.rangeFull,
        x1: state.x1,
        x2: state.x2,
        zeroPaddingFactor: normalizeZeroPaddingFactor(state.zeroPaddingFactor),
    };
};

// The largest selection the platform will actually transform at the padding
// the user has chosen, anchored where their selection starts.
//
// This is what a refused range should land on. Falling back to the last
// ACCEPTED range instead answers a different question: on a ten-minute 44.1 kHz
// recording, asking for the whole file was refused and handed back the initial
// 262,144-sample preview — 1% of the signal — while the real ceiling allows
// 16,777,216 samples, 63% of it. The message then reads "narrow the selection"
// to someone who is nowhere near the limit, and who can indeed widen it by
// hand, which is how this was found.
proto._largestFittingFftRange = function(plot, state = this._ensureFftState(plot)) {
    const trace = (plot?.traces || []).find(item => this._isVisible(item));
    if (!trace) return null;
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    const total = times?.length || 0;
    if (total < 2) return null;
    const padding = normalizeZeroPaddingFactor(state.zeroPaddingFactor);
    const maxNfft = this._canUseFftWorker()
        ? this._fftComputationMaxNfft()
        : this._fftLiveMaxNfft();
    // Both are powers of two, so this bound is itself one and survives the
    // preflight's own nextPowerOfTwo rounding without a further margin.
    const maxSamples = Math.floor(maxNfft / padding);
    if (maxSamples < 2) return null;

    let start = 0;
    if (!state.rangeFull) {
        const lo = Math.min(Number(state.x1), Number(state.x2));
        if (Number.isFinite(lo)) start = Math.max(0, Math.min(total - 2, this._lowerBound(times, lo)));
    }
    const end = Math.min(total, start + maxSamples);
    if (end - start < 2) return null;
    const x1 = Number(times[start]);
    const x2 = Number(times[end - 1]);
    if (!Number.isFinite(x1) || !Number.isFinite(x2) || x2 <= x1) return null;
    return { x1, x2, samples: end - start };
};

// Replace a refused selection with the largest one that fits. Returns false
// when the range is already that one, so the caller does not resubmit a request
// the preflight has just refused.
proto._clampFftRangeToLimit = function(plot, state = this._ensureFftState(plot)) {
    const fitting = this._largestFittingFftRange(plot, state);
    if (!fitting) return null;
    if (!state.rangeFull && state.x1 === fitting.x1 && state.x2 === fitting.x2) return null;
    state.rangeFull = false;
    state.x1 = fitting.x1;
    state.x2 = fitting.x2;
    state.autoRangeLimited = false;
    // The clamped window is a fraction of what was asked for, so the view has
    // to move onto it or its edges are undraggable.
    state.autoRangeFocusPending = true;
    plot._fftPreflightTooLarge = null;
    return fitting;
};

proto._revertFftToLastAccepted = function(panelId, plot, state = this._ensureFftState(plot)) {
    const accepted = plot._fftLastAccepted;
    if (!accepted) return false;
    const unchanged = !!state.rangeFull === accepted.rangeFull
        && state.x1 === accepted.x1
        && state.x2 === accepted.x2
        && normalizeZeroPaddingFactor(state.zeroPaddingFactor) === accepted.zeroPaddingFactor;
    // Reverting to what is already set would recompute the same rejected
    // request forever; the caller falls back to the plain refusal instead.
    if (unchanged) return false;
    state.rangeFull = accepted.rangeFull;
    state.x1 = accepted.x1;
    state.x2 = accepted.x2;
    state.zeroPaddingFactor = accepted.zeroPaddingFactor;
    // The restored range may be nothing like the one on screen, so the view has
    // to follow it back too.
    state.autoRangeFocusPending = true;
    plot._fftPreflightTooLarge = null;
    return true;
};

proto._fftWarningText = function(trace, reason, extra = {}) {
    const name = this._traceName(trace?.varName, trace?.fileId);
    const prefix = name ? `${name}: ` : '';
    if (reason === 'nan' || reason === 'invalidTime') return prefix + i18n.t('fftWarningNaN');
    if (reason === 'nonUniform' || reason === 'nonMonotonic') return prefix + i18n.t('fftWarningNonUniform');
    if (reason === 'tooFewSamples') return prefix + i18n.t('fftWarningTooFew');
    if (reason === 'tooManyPoints' || reason === 'tooManyPointsReverted' || reason === 'tooManyPointsClamped') {
        const live = i18n.formatNumber(this._fftLiveMaxNfft());
        const hard = i18n.formatNumber(this._fftHardMaxNfft());
        const key = reason === 'tooManyPointsReverted' ? 'fftWarningTooManyReverted'
            : reason === 'tooManyPointsClamped' ? 'fftWarningTooManyClamped'
            : 'fftWarningTooMany';
        return prefix + i18n.t(key)
            .replace('{live}', live)
            .replace('{hard}', hard)
            .replace('{samples}', i18n.formatNumber(Number(extra?.samples || 0)));
    }
    if (reason === 'missingVariable') return prefix + i18n.t('fftWarningMissing');
    if (reason === 'fetchFailed') return prefix + i18n.t('fftWarningFetch');
    if (reason === 'duplicateTimes') return prefix + i18n.t('fftWarningDuplicateTimes');
    if (reason === 'noSpectralContent' || extra?.warnings?.includes('noSpectralContent')) return prefix + i18n.t('fftWarningNoContent');
    return prefix + i18n.t('fftWarningInvalid');
};

// Relayout patch that fits ONE spectrum axis: honour a manual limit (fMin/fMax
// for x, yMin/yMax for y), else reset to the FULL spectrum extent. The drawn
// trace is windowed for display, so Plotly's own autorange would fit only the
// visible slice — hence the explicit full-span extent from each trace's
// _fftExtent, matching the pre-windowing "zoom all the way out" behaviour.
/**
 * The amplitude of what is on screen.
 *
 * `_fftSpectrumExtent` answers for the whole spectrum, which is right when the
 * panel is restoring its full view and wrong for the fit button: zoomed into a
 * decade of a spectrum whose peak is somewhere else entirely, "fit Y" flattened
 * the visible part against a scale set by a peak nobody could see. The time
 * pane's fit has always read its own visible window; this is the same question
 * asked of the spectrum.
 *
 * Read from the drawn traces, which is exactly what "what I am looking at"
 * means — and they are windowed to the current frequency range already, so the
 * scan is over the points on screen rather than over every bin.
 */
proto._fftVisibleSpectrumYExtent = function(plot) {
    const range = this._fftVisibleXRange(plot);
    const lo = range ? Math.min(range[0], range[1]) : -Infinity;
    const hi = range ? Math.max(range[0], range[1]) : Infinity;
    // A trace hidden from the legend is not part of "what I am looking at".
    const drawn = (plot?._fftSpectra || []).filter(trace => trace?.visible !== 'legendonly');
    return amplitudeExtentInRange(drawn, lo, hi);
};

proto._fftAxisLimitUpdate = function(plot, axis, options = {}) {
    const isX = axis === 'x';
    const axisKey = isX ? 'xaxis' : 'yaxis';
    const manualRange = isX
        ? this._fftResolvedAxisLimitRange(plot, 'fMin', 'fMax')
        : this._fftResolvedAxisLimitRange(plot, 'yMin', 'yMax');
    const update = {};
    const asLayout = (range) => (isX ? this._fftAxisLayoutRange(plot, range) : range);
    if (manualRange) {
        const layoutRange = asLayout(manualRange);
        if (layoutRange) {
            update[`${axisKey}.range`] = layoutRange;
            update[`${axisKey}.autorange`] = false;
            return update;
        }
    }
    // Only the fit button asks about the visible window. Restoring the panel's
    // full view (Home, and every recompute) must keep answering for the whole
    // spectrum, or a zoom would survive in the amplitude axis after the
    // frequency axis had gone back to everything.
    const ext = (axis === 'y' && options.visibleOnly && this._fftVisibleSpectrumYExtent(plot))
        || this._fftSpectrumExtent(plot, axis);
    const extRange = (ext && Number.isFinite(ext.min) && Number.isFinite(ext.max) && ext.min !== ext.max)
        ? asLayout([ext.min, ext.max])
        : null;
    if (extRange) {
        update[`${axisKey}.range`] = extRange;
        update[`${axisKey}.autorange`] = false;
    } else {
        update[`${axisKey}.autorange`] = true;
    }
    return update;
};

proto._applyFftAxisLimits = function(plot) {
    if (!plot?.fftDiv) return Promise.resolve();
    return Plotly.relayout(plot.fftDiv, {
        ...this._fftAxisLimitUpdate(plot, 'x'),
        ...this._fftAxisLimitUpdate(plot, 'y'),
    });
};

// Per-axis auto-fit for the spectrum pane (legend/toolbar buttons).
proto._autoScaleFftAxis = function(plot, axis) {
    if (!plot?.fftDiv) return Promise.resolve();
    const spectrum = Plotly.relayout(plot.fftDiv, this._fftAxisLimitUpdate(plot, axis, { visibleOnly: true }));
    if (axis !== 'y' || !plot.div) return spectrum;
    // Fit the time pane's amplitude in the same press. The panel shows two
    // charts and the button asks "how tall is what I am looking at": fitting
    // only the spectrum left the signal above it untouched, which meant
    // reaching for a second control that does not exist in this mode. The
    // frequency button stays on the spectrum alone — the time pane's X is the
    // analysed window, not a range to refit.
    const time = Plotly.relayout(plot.div, this._autoScaleAxisUpdate(plot, 'y', { treatAsTimeseries: true }));
    return Promise.all([spectrum, time]);
};

// Plotly performs its native double-click autorange in the same event cycle as
// `plotly_doubleclick`. Reapply the configured slider limits on the next task
// so the native reset cannot overwrite fMin/fMax (or yMin/yMax) afterwards.
proto._scheduleFftAxisLimitReset = function(plot) {
    if (!plot?.fftDiv) return;
    clearTimeout(plot._fftAxisLimitResetTimer);
    plot._fftAxisLimitResetTimer = setTimeout(() => {
        plot._fftAxisLimitResetTimer = 0;
        this._applyFftAxisLimits(plot);
    }, 0);
};

proto._autoScaleFftPanel = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div || !plot?.fftDiv) return Promise.resolve();
    const timePromise = this._autoScalePlotTimeOnly(plot);
    // Respect manual fMin/fMax/yMin/yMax: autorange only the unset axes.
    const spectrumPromise = this._applyFftAxisLimits(plot);
    return Promise.all([timePromise, spectrumPromise]);
};

proto._autoScalePlotTimeOnly = function(plot) {
    if (!plot?.div) return Promise.resolve();
    const visibleTraces = (plot.traces || []).filter(t => this._isVisible(t));
    // Nothing visible is nothing to scale to. It used to end in
    // `xaxis.autorange: true`, which the app hears as a fresh request to
    // autoscale — and answers with another one, for ever (#167).
    if (!visibleTraces.length) return Promise.resolve();
    // A large FFT time pane shows a cached full-series screen overview. Its
    // full X domain is known from the edge samples, and its Y extent is known
    // from that cached envelope. Autoscale must restore the complete signal,
    // not zoom to the green analyzed block and not rescan 160M source samples.
    const largeFftOverview = plot.mode === 'fft' && this._fftShouldSkipGlobalGapScan(plot);
    let xExtent;
    let yExtent;
    if (largeFftOverview) {
        const domain = this._fftDomain(plot);
        xExtent = domain ? { min: domain.min, max: domain.max } : null;
        const cachedY = visibleTraces
            .map(trace => trace._fullVisualCache?.visual?.y)
            .filter(Boolean);
        yExtent = this._finiteExtent(cachedY.length
            ? cachedY
            : (plot.div.data || [])
                .filter(trace => trace?.visible !== 'legendonly' && !trace?._fftWindowed)
                .map(trace => trace?.y));
    } else {
        const xArrays = [];
        const yArrays = [];
        for (const t of visibleTraces) {
            xArrays.push(this._getTransformedTimeDataForVariable(t.fileId, t.varName));
            yArrays.push(this._getTransformedVariableData(t.fileId, t.varName));
        }
        xExtent = this._finiteExtent(xArrays);
        yExtent = this._finiteExtent(yArrays);
    }
    const update = {};
    if (xExtent) {
        const fileId = visibleTraces[0]?.fileId;
        const timeVar = this._getTimeVar(fileId);
        const isCalendar = this._timeDisplayModeForVar(fileId, timeVar) === 'calendar';
        const range = this._exactRange(xExtent.min, xExtent.max);
        update['xaxis.range'] = isCalendar ? this._plotlyTimeArray(fileId, range, timeVar) : range;
        update['xaxis.autorange'] = false;
    } else update['xaxis.autorange'] = true;
    if (yExtent) update['yaxis.range'] = this._padRange(yExtent.min, yExtent.max);
    else {
        update['yaxis.range'] = [-1, 1];
        update['yaxis.autorange'] = false;
    }
    const tickRange = xExtent ? [xExtent.min, xExtent.max] : null;
    return Plotly.relayout(plot.div, update)
        .then(() => this._refreshElapsedDateTimeAxisTicks(plot, tickRange));
};

}

function transferFftInputBuffers(input) {
    const buffers = new Set();
    const add = (array) => {
        const buffer = array?.buffer;
        if (buffer instanceof ArrayBuffer && buffer.byteLength > 0) buffers.add(buffer);
    };
    add(input?.times);
    add(input?.values);
    // A lazy read's chunks: each its own buffer, moved rather than copied.
    for (const part of [...(input?.parts?.times || []), ...(input?.parts?.values || [])]) add(part);
    return [...buffers];
}

function hasFiniteFftValue(value) {
    if (value === null || value === undefined || value === '') return false;
    return Number.isFinite(Number(value));
}

// Display-only rounding for the option-panel number inputs: the state (and
// every computation) keeps full precision; only what the user reads is short.
function formatFftInputValue(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    if (n !== 0 && Math.abs(n) < 0.01) return n.toExponential(2);
    return String(Number(n.toFixed(2)));
}

// Calendar time axes store epoch ms rendered as naive UTC (see
// _plotlyTimeValue): the datetime-local inputs must use the same UTC
// convention so they match the axis tick labels.
function fftMsToDatetimeInput(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n)) return '';
    const date = new Date(n);
    if (Number.isNaN(date.getTime())) return '';
    return date.toISOString().slice(0, 19);
}

function fftDatetimeInputToMs(text) {
    if (!text) return NaN;
    const ms = Date.parse(`${text}Z`);
    return Number.isFinite(ms) ? ms : NaN;
}

// The longest and the shortest period a frequency grid can speak about: the
// slowest bin above DC, and the fastest. Empty or all-DC, there is nothing to
// show and the caller's own default stands.
function periodExtentOf(frequencies) {
    const n = frequencies?.length || 0;
    let lowest = NaN;
    let highest = NaN;
    for (let i = 0; i < n; i++) {
        const f = Number(frequencies[i]);
        if (!Number.isFinite(f) || f <= 0) continue;
        if (!Number.isFinite(lowest)) lowest = f;
        highest = f;
    }
    if (!Number.isFinite(lowest) || !Number.isFinite(highest)) return { xMin: 0, xMax: 1 };
    return { xMin: 1 / highest, xMax: 1 / lowest };
}

// One turn of the event loop, as a task: a resolved promise would not let the
// browser handle input or paint in between. A MessageChannel rather than
// setTimeout, whose nested calls are clamped to 4 ms each.
function yieldToBrowser() {
    if (typeof MessageChannel !== 'function') return new Promise(resolve => setTimeout(resolve, 0));
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
            channel.port1.close();
            resolve();
        };
        channel.port2.postMessage(null);
    });
}

function abortError() {
    const err = new Error('FFT run superseded');
    err.name = 'AbortError';
    return err;
}
