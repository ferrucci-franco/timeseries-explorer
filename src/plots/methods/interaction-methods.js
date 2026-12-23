import i18n from '../../i18n/index.js';
import { countDistinctPositions, SAMPLE_POSITION_SCAN_LIMIT } from '../../utils/sample-markers.js';
import Plotly from '../../vendor/plotly.js';
import { formatSpectrumPeriod, spectrumCursorMeasurements } from '../../utils/fft.js';
import { missingBucketsToIntervals } from '../../data/missing-buckets-sql.js';
import { visualPairForRange } from '../../compute/kernels/resample.js';
import { claimTouchGestures } from '../../ui/plot-touch-gestures.js';
import { isTouchFirst } from '../../ui/touch-drag.js';
import { sceneAspectUpdate } from '../../ui/plot-3d-gestures.js';
import { movedBeyondSlop } from '../../utils/touch-plot-gestures.js';
import { copyTextToClipboard, cursorReadoutText } from '../../utils/clipboard.js';
import { cursorHandleAt, cursorHandleLayout } from '../../utils/cursor-handles.js';
import { COPY_ICON as CURSOR_COPY_ICON, showCopyResult } from '../../ui/copy-button.js';
import { fitPopoverToViewport, popoverTopLimit } from '../../ui/popover-fit.js';

const PENDING_PAIR_MODES = new Set(['phase2d', 'phase2dt', 'phase3d', 'correlation']);

export function installPlotInteractionMethods(TargetClass) {
    const proto = TargetClass.prototype;
    const PlotManager = TargetClass;
// The emphasis lives in translations.js as **markers**, the same convention
// data-i18n-rich uses in the DOM. This used to be a per-language switch holding
// fully translated HTML for three locales, so a fifth language would have fallen
// through to the hardcoded English even with an entry in translations.js — and
// the emphasis had to be re-applied by hand in every translation.
const formatPlaceholderHint = (key) => i18n.rich(key);

proto._onRelayout = function(sourcePanelId, eventData) {
    const plot = this.plots.get(sourcePanelId);
    const update = this._xAxisUpdateFromRelayout(eventData, plot);
    if (!update) return;

    if (this._syncing && sourcePanelId !== this._syncSourcePanelId) {
        return;
    }

    if (plot?._relayoutLiveOnly) {
        this._onRelayouting(sourcePanelId, eventData);
        return;
    }
    this._clearRelayoutingRefresh(plot);

    if (plot?.mode === 'timeseries' || plot?.mode === 'fft' || plot?.mode === 'histogram' || plot?.mode === 'heatmap' || plot?.mode === 'temporal-profile' || plot?.mode === 'integral' || plot?.mode === 'curve-fit' || plot?.mode === 'trend') {
        const autorangeRequested = update['xaxis.autorange'] === true
            || eventData?.['yaxis.autorange'] === true
            || eventData?.['yaxis2.autorange'] === true;
        if (autorangeRequested && this._autorangeRequestIsAnEcho(plot)) {
            // Answered already; see below.
        } else if (autorangeRequested) {
            // FFT: the relayout comes from the time sub-plot; leave the
            // spectrum axes (and manual fMin/fMax/yMin/yMax) untouched.
            if (plot.mode === 'fft') {
                this._runWithEagerDetailLoading(
                    sourcePanelId,
                    () => this._autoScalePlotTimeOnly(plot),
                );
            } else if (plot.mode === 'histogram' || plot.mode === 'heatmap' || plot.mode === 'temporal-profile' || plot.mode === 'integral' || plot.mode === 'curve-fit' || plot.mode === 'trend') {
                this._autoScalePlotTimeOnly(plot);
            }
            else this._autoScalePlot(sourcePanelId, plot);
        } else {
            const visibleRange = Array.isArray(update['xaxis.range']) ? update['xaxis.range'] : null;
            this._refreshTimeseriesVisuals(sourcePanelId, plot, visibleRange);
        }
        if (plot.mode === 'fft') {
            // Keep the windowed overlay downsampled to the same visible window
            // as the real signals (it is an extra trace, so the restyle above
            // does not reach it).
            this._refreshFftWindowedVisuals?.(sourcePanelId, plot, this._fftCurrentVisibleRange?.(plot));
            this._updateFftSelectionShapes?.(sourcePanelId, plot);
            if (plot.cursors?.enabled) this._syncCursorDisplay(sourcePanelId, plot);
            return;
        }
        if (plot.mode === 'heatmap') {
            this._updateHeatmapSelectionShapes?.(sourcePanelId, plot);
            if (plot?.cursors?.enabled) this._renderCursorOverlay(plot);
            // The Heatmap time pane is intentionally local to its analysis;
            // neither it nor the calendar matrix participates in axis sync.
            return;
        }
        if (plot?.cursors?.enabled) this._renderCursorOverlay(plot);
    }

    // An analysis opening its time pane onto the range it analyses
    // (_applyPendingAnalysisFocus) moves this panel only: the panels linked to
    // it keep the zoom the user gave them. The next pan or zoom made here is
    // carried as always.
    if (plot?._analysisFocusRelayout) return;

    if (!this.syncAxes) return;

    if (this._syncing) {
        if (sourcePanelId === this._syncSourcePanelId) {
            this._pendingAxisSync = { sourcePanelId, update };
        }
        return;
    }

    this._syncXAxisUpdate(sourcePanelId, update);
};

proto._onRelayouting = function(sourcePanelId, eventData) {
    const plot = this.plots.get(sourcePanelId);
    if (!plot?.div) return;
    const update = this._xAxisUpdateFromRelayout(eventData, plot);
    const range = Array.isArray(update?.['xaxis.range'])
        ? update['xaxis.range']
        : plot.div._fullLayout?.xaxis?.range;

    if (plot._cursorBoxZoomActive) return;

    if (!plot._relayoutLiveOnly && (plot.mode === 'timeseries' || plot.mode === 'fft') && Array.isArray(range) && range.length >= 2) {
        const touchesYAxis = this._relayoutEventTouchesYAxis(eventData);
        if (!touchesYAxis && this._canLiveRefreshTimeseriesRelayout(plot, range)) {
            this._scheduleLiveRelayoutingRefresh(sourcePanelId, plot, range);
        } else {
            this._scheduleRelayoutingRefresh(sourcePanelId, plot, range);
        }
    }

    if (!this._plotSupportsCursors(plot) || !plot.cursors?.enabled) return;
    if (!plot._relayoutLiveOnly && this._relayoutEventTouchesYAxis(eventData)) {
        return;
    }
    if (!Array.isArray(range) || range.length < 2) return;
    this._renderCursorOverlay(plot, { range, lightweight: true });
};

proto._scheduleRelayoutingRefresh = function(panelId, plot, range) {
    if (!plot?.div || !Array.isArray(range) || range.length < 2) return;
    if (plot._cursorBoxZoomActive) return;
    this._clearLiveRelayoutingRefresh(plot);
    plot._relayoutingRefreshRange = [range[0], range[1]];
    if (plot._relayoutingRefreshTimer) clearTimeout(plot._relayoutingRefreshTimer);
    plot._relayoutingRefreshTimer = setTimeout(() => {
        plot._relayoutingRefreshTimer = 0;
        const latestRange = plot._relayoutingRefreshRange;
        plot._relayoutingRefreshRange = null;
        if (!latestRange || plot._relayoutLiveOnly || plot._cursorBoxZoomActive || this.plots.get(panelId) !== plot || !plot.div) return;
        this._onRelayout(panelId, { 'xaxis.range': latestRange });
    }, 140);
};

proto._clearRelayoutingRefresh = function(plot) {
    if (!plot) return;
    if (plot._relayoutingRefreshTimer) clearTimeout(plot._relayoutingRefreshTimer);
    plot._relayoutingRefreshTimer = 0;
    plot._relayoutingRefreshRange = null;
    this._clearLiveRelayoutingRefresh(plot);
};

proto._scheduleLiveRelayoutingRefresh = function(panelId, plot, range, options = {}) {
    if (!plot?.div || !Array.isArray(range) || range.length < 2) return;
    if (plot._relayoutingRefreshTimer) clearTimeout(plot._relayoutingRefreshTimer);
    plot._relayoutingRefreshTimer = 0;
    plot._relayoutingRefreshRange = null;
    plot._liveRelayoutingRefreshRange = [range[0], range[1]];
    if (plot._liveRelayoutingRefreshFrame) return;

    const scheduleFrame = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback) => setTimeout(callback, 16);
    plot._liveRelayoutingRefreshFrame = scheduleFrame(() => {
        plot._liveRelayoutingRefreshFrame = 0;
        const latestRange = plot._liveRelayoutingRefreshRange;
        plot._liveRelayoutingRefreshRange = null;
        if (!latestRange || plot._cursorBoxZoomActive || (!options.allowRelayoutLiveOnly && plot._relayoutLiveOnly) || this.plots.get(panelId) !== plot || !plot.div) return;
        if (!this._canLiveRefreshTimeseriesRelayout(plot, latestRange)) {
            this._scheduleRelayoutingRefresh(panelId, plot, latestRange);
            return;
        }
        this._refreshTimeseriesVisuals(panelId, plot, latestRange, { live: true });
    });
};

proto._clearLiveRelayoutingRefresh = function(plot) {
    if (!plot) return;
    const frame = plot._liveRelayoutingRefreshFrame;
    if (frame) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        else clearTimeout(frame);
    }
    plot._liveRelayoutingRefreshFrame = 0;
    plot._liveRelayoutingRefreshRange = null;
};

// Live pane re-fit during a wheel / right-button drag pan (analysis modes).
// Reuses the same per-mode visual refresh the settle path runs via _onRelayout,
// coalesced to one animation frame so a fast drag does not pile up work. The
// Pan/zoom refresh setting is read at drag time (not captured at chart
// creation), so changing it applies immediately without re-entering the mode.
proto._scheduleLivePanRefresh = function(panelId, plot, range) {
    if (!plot?.div || !Array.isArray(range) || range.length < 2) return;
    plot._livePanRange = [range[0], range[1]];
    if (plot._livePanFrame) return;
    const scheduleFrame = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback) => setTimeout(callback, 16);
    plot._livePanFrame = scheduleFrame(() => {
        plot._livePanFrame = 0;
        const latest = plot._livePanRange;
        plot._livePanRange = null;
        if (!latest || this.plots.get(panelId) !== plot || !plot.div) return;
        this._refreshTimeseriesVisuals(panelId, plot, latest, { live: true });
    });
};

proto._clearLivePanRefresh = function(plot) {
    if (!plot?._livePanFrame) return;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(plot._livePanFrame);
    else clearTimeout(plot._livePanFrame);
    plot._livePanFrame = 0;
    plot._livePanRange = null;
};

proto._liveRelayoutSuppressed = function(plot) {
    const until = Number(plot?._suppressLiveRelayoutUntil);
    if (!Number.isFinite(until)) return false;
    const now = globalThis.performance?.now?.() ?? Date.now();
    return now < until;
};

proto._suppressLiveRelayout = function(plot, ms = 240) {
    if (!plot) return;
    const now = globalThis.performance?.now?.() ?? Date.now();
    plot._suppressLiveRelayoutUntil = Math.max(Number(plot._suppressLiveRelayoutUntil) || 0, now + ms);
    this._clearLiveRelayoutingRefresh(plot);
};

proto._canLiveRefreshTimeseriesRelayout = function(plot, range) {
    if (!plot?.div || (plot.mode !== 'timeseries' && plot.mode !== 'fft')) return false;
    if (!Array.isArray(range) || range.length < 2) return false;
    if (!Array.isArray(plot.traces) || plot.traces.length === 0) return false;
    if (plot._cursorBoxZoomActive) return false;
    const refreshMode = this.relayoutRefreshMode || 'auto';
    if (refreshMode === 'smooth') return false;
    if (this._liveRelayoutSuppressed(plot)) return false;
    if (plot.traces.some(t => this.files.get(t.fileId)?.data?._duckdb)) return false;

    const autoMode = refreshMode === 'auto';
    const dataTraceCount = plot.traces.filter(trace => this.files.get(trace.fileId)?.data?.variables?.[trace.varName]?.kind !== 'parameter').length;
    if (autoMode && dataTraceCount > PlotManager.AUTO_LIVE_RELAYOUT_MAX_TRACES) return false;
    const traceScale = autoMode && dataTraceCount > PlotManager.AUTO_LIVE_RELAYOUT_TRACE_SOFT_LIMIT ? 0.5 : 1;
    const fullLimit = Math.max(1, Math.floor((PlotManager.LIVE_RELAYOUT_MAX_SOURCE_POINTS || 500000) * traceScale));
    const viewLimit = Math.max(1, Math.floor((PlotManager.LIVE_RELAYOUT_MAX_VIEW_POINTS || 100000) * traceScale));
    const [raw0, raw1] = range.map(value => this._coerceAxisValue?.(value) ?? Number(value));
    const minX = Math.min(raw0, raw1);
    const maxX = Math.max(raw0, raw1);
    const hasNumericRange = Number.isFinite(minX) && Number.isFinite(maxX);

    let totalSourcePoints = 0;
    let totalVisiblePoints = 0;
    for (const trace of plot.traces) {
        const fileData = this.files.get(trace.fileId)?.data;
        const variable = fileData?.variables?.[trace.varName];
        if (!variable) return false;
        if (variable.kind === 'parameter') continue;

        const timeData = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        const values = this._getTransformedVariableData(trace.fileId, trace.varName);
        const sourceLength = Math.min(timeData?.length || 0, values?.length || 0);
        if (refreshMode === 'responsive') continue;
        totalSourcePoints += sourceLength;
        if (totalSourcePoints <= fullLimit) continue;

        if (!hasNumericRange || !timeData?.length) return false;
        const start = Math.max(0, this._lowerBound(timeData, minX) - 1);
        const end = Math.min(sourceLength, this._upperBound(timeData, maxX) + 1);
        totalVisiblePoints += Math.max(0, end - start);
        if (totalVisiblePoints > viewLimit) return false;
    }
    return refreshMode === 'responsive' || totalSourcePoints <= fullLimit || totalVisiblePoints <= viewLimit;
};

proto._relayoutEventTouchesYAxis = function(eventData) {
    if (!eventData) return false;
    return eventData['yaxis.range'] !== undefined
        || eventData['yaxis.range[0]'] !== undefined
        || eventData['yaxis.range[1]'] !== undefined
        || eventData['yaxis.autorange'] !== undefined
        || eventData['yaxis2.range'] !== undefined
        || eventData['yaxis2.range[0]'] !== undefined
        || eventData['yaxis2.range[1]'] !== undefined
        || eventData['yaxis2.autorange'] !== undefined;
};

proto._xAxisUpdateFromRelayout = function(eventData, plot = null) {
    if (!eventData) return null;
    if (eventData['xaxis.autorange'] === true) return { 'xaxis.autorange': true };

    const range = eventData['xaxis.range'];
    if (Array.isArray(range) && range.length >= 2) {
        return { 'xaxis.range': [range[0], range[1]] };
    }

    const r0 = eventData['xaxis.range[0]'];
    const r1 = eventData['xaxis.range[1]'];
    if (r0 !== undefined && r1 !== undefined) {
        return { 'xaxis.range': [r0, r1] };
    }

    const touchedXAxis = eventData['xaxis.autorange'] === false
        || eventData['xaxis.range'] !== undefined
        || r0 !== undefined
        || r1 !== undefined;
    const currentRange = plot?.div?._fullLayout?.xaxis?.range;
    if (touchedXAxis && Array.isArray(currentRange) && currentRange.length >= 2) {
        return { 'xaxis.range': [currentRange[0], currentRange[1]] };
    }

    return null;
};

// `options.live`: a frame of a pan or zoom still in progress. Work that only
// needs doing once the view settles (the Repeated marks, which ride along with
// the axis by themselves) is left for the settling call.
proto._refreshTimeseriesVisuals = function(panelId, plot = this.plots.get(panelId), visibleRange = null, options = {}) {
    if (!plot?.div || !['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode)) return;
    const range = visibleRange
        || plot.div._fullLayout?.xaxis?.range
        || plot.div.layout?.xaxis?.range
        || null;

    // Detect whether any trace's file is DuckDB-backed (lazy mode). If so,
    // route through the async path so high-resolution viewport data is
    // fetched on demand from the underlying file rather than from the
    // in-memory overview.
    const hasLazy = plot.traces.some(t => this.files.get(t.fileId)?.data?._duckdb);
    if (hasLazy && range) {
        this._refreshTimeseriesVisualsLazy(panelId, plot, range, options);
        return;
    }

    // Batched restyle: collect every trace's new x/y/customdata into one
    // Plotly.restyle call instead of N serial calls. With "overlay traces
    // from all loaded files" the same panel can easily host 20–30 traces,
    // and per-trace restyles each run their own Plotly update cycle —
    // measurably slow at that count.
    const xs = [];
    const ys = [];
    const cds = [];
    const modes = [];
    const markers = [];
    const texts = [];
    const hovers = [];
    const indices = [];
    let anyCustomdata = false;
    // Samples toggle: whether a trace has dots depends on the zoom, so `mode`
    // travels with the data. Off, the restyle stays exactly what it was.
    const samplesEnabled = this._timeseriesSamplesEnabled(plot);
    // Line breaks must be re-applied here: this restyle is the authoritative
    // data path (runs after create and on every zoom), so it would otherwise
    // overwrite them. A time-series trace always breaks across its own NaN runs,
    // and across its file's gaps while Gaps is on (_traceBreakIntervals, which
    // also drops a kind too dense to draw usefully). The FFT pane always breaks
    // across sampling gaps.
    const tsMode = plot.mode === 'timeseries';
    const [viewLo, viewHi] = (range || []).map(v => this._coerceAxisValue(v));
    const fftMode = plot.mode === 'fft';
    // Autoscale restores the complete FFT time domain, and a range covering every
    // sample must reuse the cached overview rather than rescan the source. The
    // rule lives in _fftNormalizeBuildRange so the rebuild path agrees with it.
    const traceBuildRange = fftMode ? this._fftNormalizeBuildRange(plot, range) : range;
    // An auto-limited FFT span was already checked for finite, uniform samples.
    // Do not rediscover line-break decorations by scanning the complete source:
    // for decoded multi-GB audio this used to allocate/sort hundreds of millions
    // of deltas after the small FFT itself was ready.
    const fftSkipGlobalGaps = fftMode && this._fftShouldSkipGlobalGapScan(plot);
    const fftGapInfo = fftMode && !fftSkipGlobalGaps ? this._fftGapInfo(plot) : null;
    const fftGapsByFile = fftGapInfo ? new Map(fftGapInfo.perFile.map(f => [f.fileId, f])) : null;
    let drawn = null;
    plot.traces.forEach((t, idx) => {
        // State bands are bars, restyled on their own below.
        if (tsMode && this._isStateBandTrace?.(t)) return;
        const breaks = tsMode ? this._traceBreakIntervals(plot, t, viewLo, viewHi) : null;
        const attachSourceX = !!breaks || fftMode;
        const built = this._buildTimeTrace(t, traceBuildRange, plot, idx, attachSourceX ? { attachSourceX: true } : {});
        if (!built) return;
        if (breaks) this._applyLineBreaks(built, breaks);
        else if (fftMode && fftGapsByFile) this._applyLineBreaks(built, fftGapsByFile.get(t.fileId)?.gaps);
        xs.push(built.x);
        ys.push(built.y);
        cds.push(built.customdata ?? null);
        if (built.customdata) anyCustomdata = true;
        modes.push(built.mode || 'lines');
        markers.push(built.marker || this._timeseriesSampleMarker(t));
        texts.push(built.text ?? null);
        hovers.push(built.hovertemplate);
        indices.push(idx);
    });
    if (indices.length) {
        const update = { x: xs, y: ys };
        if (anyCustomdata) update.customdata = cds;
        if (samplesEnabled) {
            update.mode = modes;
            update.marker = markers;
            // Rings of the Repeated toggle carry their own hover line.
            if (plot.showRepeated) {
                update.text = texts;
                update.hovertemplate = hovers;
            }
        }
        // A Live Update poll moves the view in the same call (see
        // _liveAppendUpdateInPlace): one redraw instead of two.
        drawn = options.layoutUpdate
            ? Plotly.update(plot.div, update, options.layoutUpdate, indices)
            : Plotly.restyle(plot.div, update, indices);
    } else if (options.layoutUpdate) {
        drawn = Plotly.update(plot.div, {}, options.layoutUpdate);
    }
    if (tsMode) {
        const bands = this._refreshStateBands?.(plot, range);
        if (bands) drawn = Promise.all([drawn, bands]).then(([first]) => first);
    }
    if (plot.mode === 'timeseries') this._refreshSamplesNotice(plot);
    // Keep the overlays in step with the zoom: gap bands (adaptive width),
    // the NaN/Inf strip (per-column density) and the Repeated bars all live in
    // layout.shapes, so they go in one relayout. A shapes-only relayout is
    // ignored by _onRelayout (no x-axis change), so this cannot loop. Mid-pan,
    // the Repeated bars already drawn stay: they follow the axis.
    const marksOn = tsMode && (plot.showNaN || plot.showGaps);
    const gapsDense = marksOn && plot.div ? this._updateTimeseriesMarks(plot) : false;
    const repeatedUpdate = plot.div && !options.live ? this._repeatedOverlayUpdate(plot) : null;
    if ((marksOn || repeatedUpdate) && plot.div) {
        Plotly.relayout(plot.div, { shapes: this._timeseriesOverlayShapes(plot) });
    }
    if (tsMode && plot.div) this._refreshGapsNotice(plot, gapsDense);
    if (plot.mode === 'timeseries' && !options.live) this._refreshRepeatedNotice(plot);
    this._refreshElapsedDateTimeAxisTicks(plot, range);
    return drawn;
};

// Repaint the NaN/Inf and Gaps overlays after a legend visibility change.
//
// The strip and the bands are layout SHAPES, not trace data, so Plotly's own
// show/hide leaves them exactly as they were: hiding the trace that owned a NaN
// run left its mark on screen until some later pan or zoom happened to repaint.
// The overlays are over VISIBLE traces, so a visibility change is a content
// change and has to go through the authoritative refresh — which also covers
// the lazy path and the notice.
//
// Gated on the toggles: with both off there is nothing on screen that depends
// on which traces are visible, and rebuilding every trace on each legend click
// would be pure cost.
proto._refreshMissingOverlayForVisibility = function(panelId, plot) {
    if (plot?.mode !== 'timeseries' || !(plot.showNaN || plot.showGaps) || !plot.div) return;
    this._refreshTimeseriesVisuals(panelId, plot);
};

proto._refreshTimeseriesVisualsLazy = function(panelId, plot, range, options = {}) {
    if (!this._zoomTokens) this._zoomTokens = new Map();
    const token = (this._zoomTokens.get(panelId) || 0) + 1;
    this._zoomTokens.set(panelId, token);
    this._cancelPendingLazyDetail(panelId);
    const cancelActivePromise = this._cancelActiveLazySources(panelId);

    const targetInfo = this._lazyTimeseriesTarget();
    const target = targetInfo.limit;
    const [t0, t1] = range.map(v => this._coerceAxisValue(v));
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) return Promise.resolve();
    // Truthful NaN/Inf and Gaps marks for the visible range (opt-in; their own
    // async DuckDB query, token-guarded, independent of the trace-data queries).
    this._refreshLazyMissingBands(panelId, plot, t0, t1, token);
    // State bands: their own query (changes of value), and meanwhile what
    // they already hold for this view.
    if (plot.mode === 'timeseries' && this._stateBandTraces?.(plot)?.length) {
        this._refreshStateBands(plot, range);
        this._refreshStateBandsLazy(panelId, plot, t0, t1);
    }
    const perf = this._beginLazyPerf(panelId, plot, {
        token,
        range: [t0, t1],
        target,
        capped: !!targetInfo.capped,
    });

    let lazyQueryCount = 0;
    const previewResults = [];
    const immediateResults = [];
    const queryGroups = new Map();
    // Samples on: a window with few rows is asked for as its rows, which is
    // what a dot marks (docs/sample-markers-design.md, "Lazy files").
    const wantRows = !!this._timeseriesSamplesEnabled?.(plot);
    plot.traces.forEach((t, idx) => {
        if (plot.mode === 'timeseries' && this._isStateBandTrace?.(t)) return;
        const fileEntry = this.files.get(t.fileId);
        const data = fileEntry?.data;
        const lazyMeta = data?._duckdb;
        if (!lazyMeta) {
            // Mixed lazy/eager: fall back to the sync path for this trace.
            const built = this._buildTimeTrace(t, range, plot, idx);
            if (built) immediateResults.push({ idx, x: built.x, y: built.y, customdata: built.customdata, mode: built.mode, marker: built.marker, prepared: true });
            if (perf) perf.eagerTraces++;
            return;
        }
        // Generated series computed in JS (the time-axis "sample index", or a
        // formula with no SQL form such as one using diff()) have no DuckDB
        // column to range-query, so render them eagerly from their in-memory
        // (overview-length) data. Lazy Data Tools variables and formulas
        // translated to SQL are also `derived` but can be read from the file,
        // and must keep using the DuckDB path — hence the check.
        const droppedVar = data?.variables?.[t.varName];
        const readable = lazyMeta.source?.hasSqlValue
            ? lazyMeta.source.hasSqlValue(droppedVar)
            : !!(droppedVar?._duckdbCol || droppedVar?._duckdbExpr);
        // A parameter of a simulation result opened lazily is a constant held
        // in memory: drawn from there, as in a file in memory.
        if (droppedVar?.kind === 'parameter' || (droppedVar?.derived && !readable)) {
            const built = this._buildTimeTrace(t, range, plot, idx);
            if (built) immediateResults.push({ idx, x: built.x, y: built.y, customdata: built.customdata, mode: built.mode, marker: built.marker, prepared: true });
            if (perf) perf.eagerTraces++;
            return;
        }
        if (perf) perf.lazyTraces++;
        const timeVar = this._getTimeVar(t.fileId);
        const sourceViewportRange = this._sourceRangeForDisplayRange(t.fileId, [t0, t1], timeVar);
        if (!sourceViewportRange || !sourceViewportRange.every(Number.isFinite)) {
            const built = this._buildTimeTrace(t, range, plot, idx);
            if (built) immediateResults.push({ idx, x: built.x, y: built.y, customdata: built.customdata, mode: built.mode, marker: built.marker, prepared: true });
            if (perf) perf.overviewTraces++;
            return;
        }
        const [sourceT0, sourceT1] = sourceViewportRange;

        // Density heuristic: if the in-memory overview already has enough
        // resolution in the visible range, skip the DuckDB round-trip. The
        // overview holds `overviewPoints` samples spread uniformly across
        // [timeStart, timeEnd]; for a viewport covering `coverage` of that
        // span, it carries ~ overviewPoints*coverage samples — already
        // greater than the target visual budget when zoomed out far.
        const tStart = Number(data?.metadata?.timeStart);
        const tEnd = Number(data?.metadata?.timeEnd);
        if (Number.isFinite(tStart) && Number.isFinite(tEnd) && tEnd > tStart) {
            const minSource = Math.min(sourceT0, sourceT1);
            const maxSource = Math.max(sourceT0, sourceT1);
            const overlap = Math.max(0, Math.min(maxSource, tEnd) - Math.max(minSource, tStart));
            const coverage = overlap / (tEnd - tStart);
            const overviewPts = Number(data?.variables?.[data?.metadata?.timeName]?.data?.length)
                || lazyMeta.overviewPoints
                || 10000;
            const overviewPtsInView = overviewPts * coverage;
            if (overviewPtsInView >= target * 1.25) {
                // Overview is enough — use the sync path (slice + downsample in JS).
                const built = this._buildTimeTrace(t, range, plot, idx);
                if (built) immediateResults.push({ idx, x: built.x, y: built.y, customdata: built.customdata, mode: built.mode, marker: built.marker, prepared: true });
                if (perf) perf.overviewTraces++;
                return;
            }
        }

        const cached = this._lazyCacheResult(t, idx, sourceT0, sourceT1, target, { rows: wantRows });
        if (cached) {
            immediateResults.push(cached);
            if (perf) perf.traceCacheHits++;
            return;
        }

        const source = lazyMeta.source;
        if (!source?.getColumnRange) {
            return;
        }
        lazyQueryCount++;
        const queryRange = this._lazyExpandedRange(data, sourceT0, sourceT1);
        const queryTarget = this._lazyExpandedTarget(target, queryRange, sourceT0, sourceT1);
        const preview = this._renderedTracePreview(plot, idx, t0, t1, target);
        if (preview) previewResults.push({ idx, x: preview.x, y: preview.y, prepared: true });
        if (perf && preview) perf.previewTraces++;

        const groupKey = [
            t.fileId,
            queryRange[0],
            queryRange[1],
            queryTarget,
        ].join('\u0001');
        let group = queryGroups.get(groupKey);
        if (!group) {
            group = { source, data, queryRange, queryTarget, sourceViewportRange, displayViewportRange: [t0, t1], rows: wantRows, items: [] };
            queryGroups.set(groupKey, group);
        }
        group.items.push({ trace: t, idx });
    });

    if (previewResults.length && this._zoomTokens.get(panelId) === token) {
        this._applyBatchedTimeseriesRestyle(plot, previewResults);
    }
    let immediateRestyle = Promise.resolve();
    if (immediateResults.length && this._zoomTokens.get(panelId) === token) {
        immediateRestyle = this._applyBatchedTimeseriesRestyle(plot, immediateResults);
    }
    if (lazyQueryCount > 0) this._setLazyDetailLoading(plot, true, targetInfo);
    else this._setLazyDetailLoading(plot, false);
    if (plot.mode === 'timeseries') {
        this._refreshSamplesNotice(plot);
        const repeatedUpdate = options.live ? null : this._repeatedOverlayUpdate(plot);
        if (repeatedUpdate && plot.div) {
            Plotly.relayout(plot.div, { shapes: this._timeseriesOverlayShapes(plot) });
        }
        if (!options.live) this._refreshRepeatedNotice(plot);
    }
    this._refreshElapsedDateTimeAxisTicks(plot, range);
    if (lazyQueryCount === 0) {
        Promise.resolve(immediateRestyle)
            .then(() => this._liveExpandYAfterLazyDetail(panelId, plot, token))
            .catch(() => { /* the view stays as it was */ });
        const settledNoQuery = Promise.resolve(immediateResults);
        this._lastLazyRefresh = settledNoQuery;
        this._finishLazyPerf(perf, { status: 'cache-or-overview', results: immediateResults });
        return settledNoQuery;
    }

    const queryGroupsList = [...queryGroups.values()];
    if (perf) {
        perf.queryGroups = queryGroupsList.length;
        perf.queries = lazyQueryCount;
        perf.setupMs = this._roundPerfMs(this._perfNow() - perf.startedAt);
    }
    this._rememberActiveLazySources(panelId, queryGroupsList.map(group => group.source));
    const settled = this._scheduleLazyDetail(panelId, async () => {
        await cancelActivePromise;
        if (perf) perf.debounceMs = this._roundPerfMs(this._perfNow() - perf.startedAt - (perf.setupMs || 0));
        const results = [];
        for (const group of queryGroupsList) {
            if (this._zoomTokens.get(panelId) !== token) break;
            results.push(await this._runLazyDetailGroup(panelId, token, plot, group, target));
        }
        return results;
    }).then(async results => {
        if (this._zoomTokens.get(panelId) !== token) {
            this._finishLazyPerf(perf, { status: 'stale', results: results.flat?.() || [] });
            return results;
        }
        const flat = [];
        for (const result of results) {
            if (Array.isArray(result)) {
                if (perf && result._omvPerf) perf.groupPerf.push(result._omvPerf);
                flat.push(...result);
            } else if (result) {
                flat.push(result);
            }
        }
        const restyleStartedAt = this._perfNow();
        await this._applyBatchedTimeseriesRestyle(plot, flat);
        // Whether a trace has dots was decided by that restyle, on the rows
        // that just arrived: the Samples notice follows it.
        if (plot.mode === 'timeseries' && plot.div && this.plots.get(panelId) === plot) {
            this._refreshSamplesNotice(plot);
            // A file whose dots just came or went moves between the rings
            // and the strip of bars.
            if (!options.live && this._repeatedOverlayUpdate(plot)) {
                Plotly.relayout(plot.div, { shapes: this._timeseriesOverlayShapes(plot) });
                this._refreshRepeatedNotice(plot);
            }
        }
        if (perf) {
            perf.restyleMs = this._roundPerfMs(this._perfNow() - restyleStartedAt);
            this._finishLazyPerf(perf, { status: 'loaded', results: flat });
        }
        return flat;
    }).catch(err => {
        this._finishLazyPerf(perf, { status: err?.name === 'AbortError' ? 'cancelled' : 'error', error: err });
        throw err;
    });
    // Expose the in-flight promise so benchmarks (or tests) can await it.
    this._lastLazyRefresh = settled;
    // Re-render the measurement cursor (A|B) overlay + info box once the
    // lazy queries have actually replaced the trace data. _onRelayout drew
    // the cursor synchronously above with stale rendered points, so without
    // this re-draw the round dot ends up floating off the curve at deep
    // zoom — the data under it changed while the cursor was already painted.
    settled.then(() => {
        if (this._zoomTokens.get(panelId) !== token) return;
        if (!plot?.div) return;
        if (plot?.cursors?.enabled) {
            try { this._syncCursorDisplay(panelId, plot); } catch (_) { /* ignore */ }
        }
        this._setLazyDetailLoading(plot, false);
        return this._liveExpandYAfterLazyDetail(panelId, plot, token);
    }).catch(() => { /* per-trace errors already handled */ });
    settled.finally(() => {
        if (this._zoomTokens.get(panelId) === token) {
            this._clearActiveLazySources(panelId);
        }
    });
    return settled;
};

// Live "Expand if needed" on a lazy file asked for one more look once the
// viewport detail is drawn (_timeseriesLiveAppendView). A refresh superseded
// by a newer zoom leaves the request to that one.
proto._liveExpandYAfterLazyDetail = function(panelId, plot, token) {
    if (!plot?._liveExpandYAfterDetail || this._zoomTokens.get(panelId) !== token) return Promise.resolve();
    delete plot._liveExpandYAfterDetail;
    if (this._normalizeLiveViewPolicy(plot).yMode !== 'expand') return Promise.resolve();
    return this._expandTimeseriesYToDrawnData(plot);
};

proto._refreshPhaseVisualsLazy = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div || !['phase2d', 'phase2dt', 'phase3d'].includes(plot.mode)) return Promise.resolve([]);
    const lazyItems = [];
    const targetInfo = this._phaseTargetInfo();
    plot.phaseTraces.forEach((pt, idx) => {
        const data = this.files.get(pt.fileId)?.data;
        const source = data?._duckdb?.source;
        if (!source?.getPhaseTrajectory) return;
        if (this._phaseCachedTrajectory(plot, pt, targetInfo)) return;
        lazyItems.push({ pt, idx, data, source });
    });
    if (!lazyItems.length) {
        this._setLazyDetailLoading(plot, false);
        return Promise.resolve([]);
    }

    if (!this._phaseLazyTokens) this._phaseLazyTokens = new Map();
    const token = (this._phaseLazyTokens.get(panelId) || 0) + 1;
    this._phaseLazyTokens.set(panelId, token);
    this._cancelPendingLazyDetail(panelId);
    const cancelActivePromise = this._cancelActiveLazySources(panelId);
    this._setLazyDetailLoading(plot, true, targetInfo, 'phase');
    this._rememberActiveLazySources(panelId, lazyItems.map(item => item.source));

    const settled = this._scheduleLazyDetail(panelId, async () => {
        await cancelActivePromise;
        const results = [];
        for (const item of lazyItems) {
            if (this._phaseLazyTokens.get(panelId) !== token) break;
            results.push(await this._runLazyPhaseItem(panelId, token, plot, item, targetInfo));
        }
        return results.filter(Boolean);
    }).then(async results => {
        if (this._phaseLazyTokens.get(panelId) !== token) return results;
        await this._applyBatchedPhaseRestyle(plot, results);
        await this._relayoutPhaseLazyExtents(plot);
        this._setLazyDetailLoading(plot, false);
        return results;
    }).catch(err => {
        if (this._phaseLazyTokens.get(panelId) === token) {
            console.warn('[duckdb] lazy phase query failed; keeping current phase view:', err?.message || err);
            this._setLazyDetailLoading(plot, false);
        }
        return [];
    }).finally(() => {
        if (this._phaseLazyTokens.get(panelId) === token) {
            this._clearActiveLazySources(panelId);
        }
    });
    this._lastLazyPhaseRefresh = settled;
    return settled;
};

proto._runLazyPhaseItem = async function(panelId, token, plot, item, targetInfo) {
    const { pt, idx, data, source } = item;
    const varNames = this._phaseTraceVariables(plot, pt);
    const key = this._phaseTraceCacheKey(plot, pt, targetInfo);
    const result = await source.getPhaseTrajectory(data, varNames, {
        maxPoints: targetInfo.limit,
        sourceTimeRange: this._phaseSourceTimeRange(pt.fileId),
    });
    if (this._phaseLazyTokens.get(panelId) !== token) return null;
    const transformed = this._transformFetchedPhaseTrajectory(
        pt.fileId,
        result.time,
        result.rowIndex,
        result.yByVar,
        varNames
    );
    const visual = {
        time: transformed.time,
        x: transformed.valuesByVar.get(pt.x) || new Float64Array(0),
        y: transformed.valuesByVar.get(pt.y) || new Float64Array(0),
        z: plot.mode === 'phase3d' ? (transformed.valuesByVar.get(pt.z) || new Float64Array(0)) : undefined,
        _perf: result._perf || null,
    };
    pt._lazyPhaseCache = { key, visual };
    return { idx, pt, visual };
};

proto._applyBatchedPhaseRestyle = function(plot, results = []) {
    if (!plot?.div) return Promise.resolve();
    const valid = results
        .filter(result => result && Number.isInteger(result.idx) && plot.phaseTraces[result.idx])
        .sort((a, b) => a.idx - b.idx);
    if (!valid.length) return Promise.resolve();

    // Map a phaseTraces index to the REAL div trace index. Adding a pair appends
    // its data trace with Plotly.addTraces AFTER the __origin__ cross and the
    // __hover__ markers, so the phaseTraces index no longer equals the div index
    // — restyling by the raw index would land on the origin (its cross marker
    // then draws the pair's points as black crosses with no legend entry).
    const dataTraceIndices = [];
    (plot.div.data || []).forEach((tr, i) => {
        if (tr && tr.name !== '__origin__' && tr.name !== '__hover__') dataTraceIndices.push(i);
    });

    const isPhase2d = plot.mode === 'phase2d';
    const phase2dShowsMarkers = isPhase2d
        ? this._phase2dShowsMarkers(this._ensurePhase2dState(plot))
        : false;
    const xs = [];
    const ys = [];
    const zs = [];
    const types = [];
    const customdata = [];
    let anyCustomdata = false;
    const indices = [];
    for (const result of valid) {
        const divIdx = dataTraceIndices[result.idx];
        if (divIdx === undefined) continue;
        const { pt, visual } = result;
        if (plot.mode === 'phase2dt') {
            const timeVar = this._getTimeVar(pt.fileId);
            xs.push(this._plotlyTimeArray(pt.fileId, visual.time, timeVar));
            ys.push(visual.x);
            zs.push(visual.y);
            const timeCustomdata = this._phase2DtHighResolutionTimeCustomData(plot, pt, visual.time);
            customdata.push(timeCustomdata);
            if (timeCustomdata) anyCustomdata = true;
        } else if (plot.mode === 'phase3d') {
            xs.push(visual.x);
            ys.push(visual.y);
            zs.push(visual.z);
        } else {
            xs.push(visual.x);
            ys.push(visual.y);
        }
        if (isPhase2d) {
            // The trace was built while its lazy data was still empty, so it is a
            // plain SVG 'scatter'; switch marker displays to WebGL or panning
            // crawls (SVG makes one DOM node per point).
            const n = visual.x?.length || 0;
            types.push(this._phase2dUseGL(n, phase2dShowsMarkers) ? 'scattergl' : 'scatter');
        }
        indices.push(divIdx);
    }
    if (!indices.length) return Promise.resolve();
    const update = { x: xs, y: ys };
    if (plot.mode === 'phase2dt' || plot.mode === 'phase3d') update.z = zs;
    if (plot.mode === 'phase2dt' && anyCustomdata) update.customdata = customdata;
    if (isPhase2d) update.type = types;
    return Plotly.restyle(plot.div, update, indices);
};

proto._relayoutPhaseLazyExtents = function(plot) {
    if (!plot?.div || !['phase2d', 'phase2dt', 'phase3d'].includes(plot.mode)) return Promise.resolve();
    const update = {};
    if (plot.mode === 'phase2d') {
        const layout = this._buildPhase2DLayout(plot);
        if (layout.xaxis?.range) update['xaxis.range'] = layout.xaxis.range;
        if (layout.yaxis?.range) update['yaxis.range'] = layout.yaxis.range;
    } else {
        const layout = this._buildPhase3DLayout(plot, plot.mode === 'phase2dt');
        update['scene.xaxis.range'] = layout.scene.xaxis.range;
        update['scene.yaxis.range'] = layout.scene.yaxis.range;
        update['scene.zaxis.range'] = layout.scene.zaxis.range;
        if (plot.mode === 'phase2dt') {
            Object.assign(update, this._timeAxisRelayoutUpdate(layout.scene.xaxis, 'scene.xaxis'));
        }
        const cam = plot.div._fullLayout?.scene?.camera;
        if (cam) update['scene.camera'] = cam;
    }
    return Object.keys(update).length ? Plotly.relayout(plot.div, update) : Promise.resolve();
};

proto._scheduleLazyDetail = function(panelId, run) {
    if (!this._lazyDetailTimers) this._lazyDetailTimers = new Map();
    const delayMs = 90;
    const scheduled = {};
    const promise = new Promise((resolve, reject) => {
        scheduled.resolve = resolve;
        scheduled.reject = reject;
        scheduled.timer = setTimeout(() => {
            this._lazyDetailTimers.delete(panelId);
            Promise.resolve()
                .then(run)
                .then(resolve, reject);
        }, delayMs);
    });
    this._lazyDetailTimers.set(panelId, scheduled);
    return promise;
};

proto._cancelPendingLazyDetail = function(panelId) {
    const scheduled = this._lazyDetailTimers?.get(panelId);
    if (!scheduled) return;
    clearTimeout(scheduled.timer);
    this._lazyDetailTimers.delete(panelId);
    scheduled.resolve([]);
};

proto._rememberActiveLazySources = function(panelId, sources = []) {
    if (!this._lazyActiveSources) this._lazyActiveSources = new Map();
    const active = new Set(sources.filter(Boolean));
    if (active.size) this._lazyActiveSources.set(panelId, active);
};

proto._clearActiveLazySources = function(panelId) {
    this._lazyActiveSources?.delete(panelId);
};

proto._cancelActiveLazySources = function(panelId) {
    const active = this._lazyActiveSources?.get(panelId);
    if (!active?.size) return Promise.resolve(false);
    this._lazyActiveSources.delete(panelId);
    return Promise.allSettled([...active].map(source => {
        if (typeof source?.cancelActiveQuery !== 'function') return false;
        return Promise.resolve(source.cancelActiveQuery()).catch(() => null);
    }));
};

proto._cleanupLazyDetailForPanel = function(panelId, plot = this.plots?.get(panelId)) {
    this._clearRelayoutingRefresh(plot);
    this._cancelPendingLazyDetail(panelId);
    this._cancelActiveLazySources(panelId);
    this._cancelLazyMissingRequest(panelId);
    this._cancelRepeatedLazy?.(plot);
    if (this._zoomTokens) {
        this._zoomTokens.set(panelId, (this._zoomTokens.get(panelId) || 0) + 1);
    }
    if (this._phaseLazyTokens) {
        this._phaseLazyTokens.set(panelId, (this._phaseLazyTokens.get(panelId) || 0) + 1);
    }
    if (plot) this._setLazyDetailLoading(plot, false);
    const panelEl = plot?.div?.closest?.('.layout-panel')
        || (typeof document !== 'undefined' ? document.querySelector(`.layout-panel[data-id="${panelId}"]`) : null);
    panelEl?.querySelectorAll('.lazy-detail-indicator').forEach(indicator => indicator.remove());
};

// Missing/NaN scans are viewport work too, but they are deliberately tracked
// separately from trace-detail queries. A fast pan can otherwise enqueue one
// full-file CSV scan per relayout; token guards prevent stale paint, but do not
// remove those scans from DuckDB's serialized connection queue.
proto._cancelLazyMissingRequest = function(panelId) {
    const request = this._lazyMissingRequests?.get(panelId);
    if (!request) return false;
    this._lazyMissingRequests.delete(panelId);
    request.controller?.abort?.();
    return true;
};

proto._runLazyDetailGroup = function(panelId, token, plot, group, target) {
    const varNames = group.items.map(item => item.trace.varName);
    const startedAt = this._perfNow();
    const fetch = group.source?.getColumnsRange
        ? group.source.getColumnsRange(group.data, varNames, group.queryRange[0], group.queryRange[1], group.queryTarget, { rows: !!group.rows })
        : Promise.all(varNames.map(varName =>
            group.source.getColumnRange(group.data, varName, group.queryRange[0], group.queryRange[1], group.queryTarget)
        )).then(series => ({
            x: series[0]?.x || new Float64Array(0),
            yByVar: new Map(series.map((entry, index) => [varNames[index], entry?.y || new Float64Array(0)])),
        }));

    return fetch.then(({ x, yByVar, _perf, exactRows }) => {
        if (this._zoomTokens.get(panelId) !== token) return [];
        if (!plot?.div) return [];
        const mapped = group.items.map(({ trace, idx }) => {
            if (!plot.traces[idx]) return null;
            const y = yByVar?.get(trace.varName);
            if (!y) return null;
            trace._lazyDetailCache = {
                fileId: trace.fileId,
                varName: trace.varName,
                start: group.queryRange[0],
                end: group.queryRange[1],
                target: group.queryTarget,
                x,
                y,
                // Whether the rows were asked for, and whether these are they
                // (every row of [start, end], not min/max buckets).
                rowsAsked: !!group.rows,
                exactRows: !!exactRows,
            };
            const [sourceT0, sourceT1] = group.sourceViewportRange || group.queryRange;
            return this._lazyCacheResult(trace, idx, sourceT0, sourceT1, target, { rows: !!group.rows }) || { idx, trace, x, y };
        });
        mapped._omvPerf = {
            ...(_perf || {}),
            elapsedMs: this._roundPerfMs(this._perfNow() - startedAt),
            traces: group.items.length,
            outputRows: x?.length || 0,
            queryTarget: group.queryTarget,
        };
        return mapped;
    }).catch(err => {
        if (this._zoomTokens.get(panelId) !== token) return [];
        console.warn('[duckdb] grouped viewport query failed; keeping current lazy view:', err?.message || err);
        const [displayT0, displayT1] = group.displayViewportRange || group.sourceViewportRange || group.queryRange;
        return group.items.map(({ idx }) => {
            const preview = this._renderedTracePreview(plot, idx, displayT0, displayT1, target);
            return preview ? { ...preview, idx, prepared: true } : null;
        });
    });
};

proto._renderedTracePreview = function(plot, idx, t0, t1, target) {
    const rendered = plot?.div?.data?.[idx];
    const xValues = rendered?.x;
    const yValues = rendered?.y;
    const n = Math.min(xValues?.length || 0, yValues?.length || 0);
    if (n <= 1) return null;
    const minX = Math.min(t0, t1);
    const maxX = Math.max(t0, t1);
    const xs = [];
    const ys = [];
    for (let i = 0; i < n; i++) {
        const x = this._coerceAxisValue(xValues[i]);
        if (!Number.isFinite(x)) continue;
        if (x < minX || x > maxX) continue;
        xs.push(xValues[i]);
        ys.push(yValues[i]);
    }
    if (xs.length < 2) return null;
    if (!Number.isFinite(target) || target <= 0 || xs.length <= target) {
        return { x: xs, y: ys };
    }
    return this._downsampleTimeseries(xs, ys, target);
};

proto._lazyCacheResult = function(trace, idx, t0, t1, target, { rows = false } = {}) {
    const cache = trace?._lazyDetailCache;
    if (!cache || cache.fileId !== trace.fileId || cache.varName !== trace.varName) return null;
    if (!cache.x?.length || !cache.y?.length) return null;
    if (Number.isFinite(cache.target) && cache.target < target) return null;
    const minX = Math.min(t0, t1);
    const maxX = Math.max(t0, t1);
    if (minX < cache.start || maxX > cache.end) return null;
    // Samples was turned on since this was read: the rows were not asked for.
    if (rows && !cache.rowsAsked) return null;
    // The rows themselves hold all the detail there is: no query can add any.
    if (!cache.exactRows && !this._lazyCacheHasViewportDetail(cache, minX, maxX, target)) return null;
    const visual = this._visualFromSeriesRange(cache.x, cache.y, minX, maxX, target);
    // What the Samples toggle needs to know about this window (the lazy twin
    // of _buildTimeseriesVisualData's): drawn row for row, and at how many
    // distinct instants. `fromFile` says the rows were read from the file —
    // the overview a lazy trace is first drawn from never is.
    let sampleWindow = null;
    if (visual && cache.exactRows) {
        const n = Math.min(cache.x.length, cache.y.length);
        const visibleStart = this._lowerBound(cache.x, minX);
        const visibleEnd = this._upperBound(cache.x, maxX);
        const windowLength = Math.min(n, visibleEnd + 1) - Math.max(0, visibleStart - 1);
        const exact = Math.max(visual.x?.length || 0, visual.y?.length || 0) === windowLength;
        const visibleCount = Math.max(0, visibleEnd - visibleStart);
        sampleWindow = {
            exact,
            fromFile: true,
            visibleCount,
            visiblePositions: exact && visibleCount <= SAMPLE_POSITION_SCAN_LIMIT
                ? countDistinctPositions(cache.x, visibleStart, visibleEnd)
                : visibleCount,
        };
    }
    if (visual && this.isVariableSignInverted?.(trace.fileId, trace.varName)) {
        visual.y = ArrayBuffer.isView(visual.y)
            ? visual.y.map(value => Number.isFinite(value) ? -value : value)
            : visual.y.map(value => Number.isFinite(value) ? -value : value);
    }
    return visual ? { idx, trace, x: visual.x, y: visual.y, sampleWindow } : null;
};

proto._lazyCacheHasViewportDetail = function(cache, minX, maxX, target) {
    const n = Math.min(cache.x?.length || 0, cache.y?.length || 0);
    if (n <= 0) return false;
    const start = this._lowerBound(cache.x, minX);
    const end = this._upperBound(cache.x, maxX);
    const pointsInView = Math.max(0, end - start);
    const finiteTarget = Number.isFinite(target) && target > 0 ? target : 4000;
    const required = Math.max(32, Math.min(finiteTarget * 0.6, 1200));
    if (pointsInView >= required) return true;

    // If the cache is already roughly the same width as the viewport, another
    // query cannot materially increase horizontal resolution without changing
    // the configured point budget. Reuse it to avoid query loops on sparse data.
    const cacheSpan = cache.end - cache.start;
    const viewSpan = maxX - minX;
    return Number.isFinite(cacheSpan)
        && Number.isFinite(viewSpan)
        && viewSpan > 0
        && cacheSpan <= viewSpan * 1.25;
};

proto._visualFromSeriesRange = function(xValues, yValues, minX, maxX, target) {
    const n = Math.min(xValues?.length || 0, yValues?.length || 0);
    if (n <= 0) return null;
    let start = this._lowerBound(xValues, minX);
    let end = this._upperBound(xValues, maxX);
    start = Math.max(0, start - 1);
    end = Math.min(n, end + 1);
    if (end - start <= 0) return { x: new Float64Array(0), y: new Float64Array(0) };
    // Same change as _buildTimeseriesVisualData: decimate over the range rather
    // than slicing the window out of the source first.
    if (!Number.isFinite(target) || target <= 0) {
        return { x: xValues.slice(start, end), y: yValues.slice(start, end) };
    }
    return visualPairForRange(xValues, yValues, start, end, target);
};

proto._lazyExpandedRange = function(data, t0, t1) {
    const minX = Math.min(t0, t1);
    const maxX = Math.max(t0, t1);
    const span = maxX - minX;
    if (!Number.isFinite(span) || span <= 0) return [minX, maxX];
    const tileWidth = span;
    let start = minX - span;
    let end = maxX + span;
    if (Number.isFinite(tileWidth) && tileWidth > 0) {
        const startTile = Math.floor(minX / tileWidth) - 1;
        const endTile = Math.ceil(maxX / tileWidth) + 1;
        const tiledStart = startTile * tileWidth;
        const tiledEnd = endTile * tileWidth;
        if (Number.isFinite(tiledStart) && Number.isFinite(tiledEnd) && tiledStart < tiledEnd) {
            start = tiledStart;
            end = tiledEnd;
        }
    }
    const dataStart = Number(data?.metadata?.timeStart);
    const dataEnd = Number(data?.metadata?.timeEnd);
    if (Number.isFinite(dataStart)) start = Math.max(start, dataStart);
    if (Number.isFinite(dataEnd)) end = Math.min(end, dataEnd);
    return start < end ? [start, end] : [minX, maxX];
};

proto._lazyExpandedTarget = function(target, queryRange, t0, t1) {
    const viewportSpan = Math.abs(t1 - t0);
    const querySpan = Math.abs((queryRange?.[1] ?? t1) - (queryRange?.[0] ?? t0));
    const factor = viewportSpan > 0 && Number.isFinite(querySpan)
        ? Math.max(1, Math.min(4, querySpan / viewportSpan))
        : 1;
    const expanded = Math.max(target, Math.ceil(target * factor));
    const cap = Math.max(6000, target * 4);
    return Math.min(cap, expanded);
};

proto._applyBatchedTimeseriesRestyle = function(plot, results = []) {
    if (!plot?.div) return Promise.resolve();
    const valid = results
        .filter(result => {
            if (!result || !Number.isInteger(result.idx) || !plot.traces[result.idx]) return false;
            // A detail query may finish after another trace was removed and all
            // following indices shifted. Never restyle the new occupant with
            // stale x/y data from the old trace.
            return !result.trace || plot.traces[result.idx] === result.trace;
        })
        .sort((a, b) => a.idx - b.idx);
    if (!valid.length) return Promise.resolve();
    const xs = [];
    const ys = [];
    const cds = [];
    const modes = [];
    const markers = [];
    const texts = [];
    const hovers = [];
    let anyRepeatedHover = false;
    let anyCustomdata = false;
    const samplesEnabled = this._timeseriesSamplesEnabled?.(plot);
    // Cut the min/max envelope across real time gaps (empty buckets) so it never
    // draws a diagonal across a hole — same intent as the eager line breaks.
    // FFT pane: always; timeseries: only while Gaps is on.
    const breakGaps = plot.mode === 'fft' || (plot.mode === 'timeseries' && plot.showGaps);
    for (const result of valid) {
        const trace = result.trace || plot.traces[result.idx];
        const prepared = result.prepared
            ? { x: result.x, y: result.y, customdata: result.customdata }
            : this._prepareLazyTimeseriesRestyle(trace, result.x, result.y, plot, breakGaps);
        xs.push(prepared.x);
        ys.push(prepared.y);
        cds.push(prepared.customdata ?? null);
        if (prepared.customdata) anyCustomdata = true;
        // An eager trace sharing the panel brings its own decision along with
        // its data. A lazy one has dots when what arrived is the rows of its
        // window (result.sampleWindow) and they have room — the same rule,
        // with the same hysteresis; a preview drawn while the rows are read
        // (`prepared`, no mode) decides nothing and leaves that memory alone.
        // A markers-only preview keeps what it is drawn with.
        const current = plot.div.data?.[result.idx];
        const keepMarkers = current?.mode === 'markers';
        const lazyDots = !result.prepared && !keepMarkers && samplesEnabled
            && this._timeseriesSampleMarkersShown(plot, trace, { sampleWindow: result.sampleWindow });
        modes.push(result.prepared && result.mode ? result.mode : (keepMarkers ? 'markers' : (lazyDots ? 'lines+markers' : 'lines')));
        // Repeated on top of Samples, as on an in-memory trace: a red ring on
        // each dot whose instant is shared, counted in the rows read around
        // the view (a run cut by their edge is outside it).
        let decoration = null;
        if (lazyDots && plot.showRepeated && this._repeatedSampleDecoration) {
            const rows = trace._lazyDetailCache?.x;
            const lengths = this._repeatedRunLengthsForPoints(rows || result.x, result.x);
            // Line breaks put a point of their own after some rows.
            const drawn = prepared.breakAfter?.length ? [] : lengths;
            if (prepared.breakAfter?.length) {
                const breaks = new Set(prepared.breakAfter);
                lengths.forEach((length, i) => {
                    drawn.push(length);
                    if (breaks.has(i)) drawn.push(0);
                });
            }
            decoration = this._repeatedSampleDecoration(trace, drawn);
        }
        if (!result.prepared && !keepMarkers && plot.showRepeated && samplesEnabled) {
            anyRepeatedHover = true;
            const template = String(current?.hovertemplate ?? '').split('%{text}').join('');
            texts.push(decoration ? decoration.text : null);
            hovers.push(decoration && template.includes('<extra>')
                ? template.replace('<extra>', '%{text}<extra>')
                : (template || null));
        } else {
            texts.push(current?.text ?? null);
            hovers.push(current?.hovertemplate ?? null);
        }
        markers.push(decoration?.marker || result.marker || (keepMarkers && current?.marker)
            || (samplesEnabled ? this._timeseriesSampleMarker(trace) : null));
    }
    const update = { x: xs, y: ys };
    if (anyCustomdata) update.customdata = cds;
    if (samplesEnabled) {
        update.mode = modes;
        update.marker = markers;
        if (anyRepeatedHover) {
            update.text = texts;
            update.hovertemplate = hovers;
        }
    }
    return Plotly.restyle(plot.div, update, valid.map(result => result.idx));
};

proto._prepareLazyTimeseriesRestyle = function(trace, x, y, plot = null, breakGaps = false) {
    const fileId = trace?.fileId;
    const timeVar = this._getTimeVar(fileId);
    let visualX = Array.from(x || [], (value, index) =>
        this._displayTimeForFetchedSourceTime(fileId, value, index, timeVar)
    );
    let visualY = y;
    if (plot?.timeseriesStacked) {
        const padded = this._applyTimeseriesStackZeroPadding(plot, trace, { x: visualX, y });
        visualX = padded.x;
        visualY = padded.y;
    }
    // Detect gap-break positions on the numeric display time BEFORE the Plotly
    // conversion (which may return Date objects / strings that don't subtract).
    const breaks = breakGaps ? this._lazyGapBreakIndices(visualX) : null;
    const plotX = this._plotlyTimeArray(fileId, visualX, timeVar);
    const generatedCalendarAxis = this._isGeneratedCalendarTime(fileId, timeVar);
    const durationAxis = this._timeDisplayModeForVar(fileId, timeVar) === 'elapsedDateTime'
        || (this._isGeneratedDurationTime(fileId, timeVar) && !generatedCalendarAxis);
    const customdata = generatedCalendarAxis
        ? visualX.map(value => this._formatGeneratedCalendarDateTime(fileId, value, timeVar))
        : durationAxis
        ? visualX.map(value => this._formatElapsedDateTime(value, this._durationFractionDigits(fileId)))
        : undefined;
    if (breaks && breaks.length) return { ...this._insertTraceGapBreaks(plotX, visualY, customdata, breaks), breakAfter: breaks };
    return { x: plotX, y: visualY, customdata };
};

// Indices i (0-based) after which a min/max-envelope trace jumps across a real
// time gap: the visible range is bucketed uniformly (~2 points per bucket), so a
// normal step is at most one bucket width; anything well beyond that is a hole.
proto._lazyGapBreakIndices = function(visualX) {
    const n = visualX?.length || 0;
    if (n < 4) return [];
    const span = visualX[n - 1] - visualX[0];
    if (!(span > 0)) return [];
    const threshold = (span / (n / 2)) * 1.5; // 1.5 × bucket width
    const idx = [];
    for (let i = 1; i < n; i++) {
        if (visualX[i] - visualX[i - 1] > threshold) idx.push(i - 1);
    }
    return idx;
};

// Insert a NaN point after each break index so Plotly cuts the connecting
// segment (mirrors _applyLineBreaks for the eager path).
proto._insertTraceGapBreaks = function(plotX, y, customdata, breakIdx) {
    const breakSet = new Set(breakIdx);
    const n = Math.min(plotX.length, y.length);
    const outX = [];
    const outY = [];
    const outCd = customdata ? [] : undefined;
    for (let i = 0; i < n; i++) {
        outX.push(plotX[i]);
        outY.push(y[i]);
        if (outCd) outCd.push(customdata[i]);
        if (breakSet.has(i)) {
            outX.push(plotX[i]);
            outY.push(NaN);
            if (outCd) outCd.push(null);
        }
    }
    return { x: outX, y: outY, customdata: outCd };
};

proto._beginLazyPerf = function(panelId, plot, base = {}) {
    if (!this._lazyPerfEnabled()) return null;
    return {
        ...base,
        panelId,
        traces: plot?.traces?.length || 0,
        lazyTraces: 0,
        eagerTraces: 0,
        overviewTraces: 0,
        traceCacheHits: 0,
        previewTraces: 0,
        queryGroups: 0,
        queries: 0,
        groupPerf: [],
        startedAt: this._perfNow(),
    };
};

proto._finishLazyPerf = function(perf, { status, results = [], error = null } = {}) {
    if (!perf) return;
    if (perf.finished) return;
    perf.finished = true;
    const finished = {
        ...perf,
        status,
        resultTraces: results.filter(Boolean).length,
        outputPoints: results.reduce((sum, result) => sum + (result?.x?.length || 0), 0),
        totalMs: this._roundPerfMs(this._perfNow() - perf.startedAt),
    };
    if (error) finished.error = error?.message || String(error);
    delete finished.startedAt;
    this._lastLazyPerf = finished;
    if (perf.panelId && this.plots?.has(perf.panelId)) {
        this.plots.get(perf.panelId)._lastLazyPerf = finished;
    }
    console.debug('[omv-perf] lazy detail', finished);
    if (finished.groupPerf?.length && console.table) {
        console.table(finished.groupPerf);
    }
};

proto._lazyPerfEnabled = function() {
    try {
        return globalThis.localStorage?.getItem('omv_perf_debug') === '1';
    } catch (_) {
        return false;
    }
};

proto._perfNow = function() {
    return globalThis.performance?.now?.() ?? Date.now();
};

proto._roundPerfMs = function(value) {
    return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
};

proto._maxTimeseriesDownsamplingMenuLimit = function() {
    const select = typeof document !== 'undefined'
        ? document.getElementById('timeseries-downsampling')
        : null;
    const values = select
        ? [...select.options].map(option => Number(option.value)).filter(value => Number.isFinite(value) && value > 0)
        : [];
    const max = values.length ? Math.max(...values) : NaN;
    return Number.isFinite(max) ? Math.round(max) : PlotManager.MAX_MENU_VISUAL_POINTS;
};

proto._maxPhaseDownsamplingMenuLimit = function() {
    const select = typeof document !== 'undefined'
        ? document.getElementById('phase-downsampling')
        : null;
    const values = select
        ? [...select.options].map(option => Number(option.value)).filter(value => Number.isFinite(value) && value > 0)
        : [];
    const max = values.length ? Math.max(...values) : NaN;
    return Number.isFinite(max) ? Math.round(max) : PlotManager.MAX_MENU_VISUAL_POINTS;
};

proto._lazyTimeseriesTarget = function() {
    const configured = this.timeseriesVisualMaxPoints;
    if (Number.isFinite(configured) && configured > 0) {
        return { limit: Math.round(configured), capped: false };
    }
    // "No downsampling" is unsafe for lazy files: it could request millions
    // of points from DuckDB and hand them to Plotly. Use the highest numeric
    // menu budget so "none" remains monotonic with explicit options.
    return { limit: this._maxTimeseriesDownsamplingMenuLimit(), capped: true };
};

proto._timeseriesNeedsEagerDetailLoading = function(plot) {
    if (plot?.mode !== 'timeseries' && plot?.mode !== 'fft') return false;
    const threshold = PlotManager.LIVE_RELAYOUT_MAX_SOURCE_POINTS || 500000;
    return (plot.traces || []).some(trace => {
        const data = this.files.get(trace.fileId)?.data;
        if (!data || data._duckdb) return false;
        const variable = data.variables?.[trace.varName];
        const timeVar = this._getTimeVar(trace.fileId);
        return Math.max(variable?.data?.length || 0, timeVar?.data?.length || 0) > threshold;
    });
};

proto._setEagerDetailLoading = function(plot, loading, panelElement = null) {
    const panelEl = panelElement || plot?.div?.closest('.layout-panel');
    if (!panelEl) return;
    let indicator = panelEl.querySelector('.eager-data-detail-indicator');
    if (loading && !indicator) {
        indicator = document.createElement('div');
        indicator.className = 'lazy-detail-indicator eager-data-detail-indicator';
        indicator.setAttribute('aria-live', 'polite');
        indicator.innerHTML = '<span class="lazy-detail-spinner" aria-hidden="true"></span><span class="lazy-detail-text"></span>';
        panelEl.appendChild(indicator);
    }
    if (!indicator) return;
    if (loading) {
        const limit = Number.isFinite(this.timeseriesVisualMaxPoints)
            ? Math.round(this.timeseriesVisualMaxPoints)
            : PlotManager.DEFAULT_VISUAL_MAX_POINTS_TIMESERIES;
        indicator.title = i18n.t('lazyDetailLoading').replace('{limit}', String(limit));
        indicator.setAttribute('aria-label', indicator.title);
        // Written on every show, like the other pills: the words were hard-coded
        // in English here, so this was the one pill that stayed English.
        const eagerText = indicator.querySelector('.lazy-detail-text');
        if (eagerText) eagerText.textContent = i18n.t('lazyDetailPill');
        indicator.classList.add('active');
    } else {
        indicator.classList.remove('active');
        indicator.remove();
    }
};

proto._yieldForDetailIndicatorPaint = function() {
    // A frame is the accurate "the indicator is on screen" signal, and chart
    // creation and the analysis recomputes are gated on this promise so the
    // label is visible before the main thread is blocked for seconds.
    //
    // A hidden document produces no frames at all: requestAnimationFrame is
    // suspended and delayed timers are throttled (a 50 ms one can take a
    // minute), while zero-delay ones still run. Waiting for a paint that
    // cannot happen would strand the work and leave the panel blank until the
    // tab is looked at again — and there is nothing on screen to wait for
    // anyway, so hand the work straight back on a macrotask.
    return new Promise(resolve => {
        const hidden = typeof document !== 'undefined' && document.hidden;
        if (hidden || typeof requestAnimationFrame !== 'function') {
            setTimeout(resolve, 0);
            return;
        }
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            setTimeout(resolve, 0);
        };
        requestAnimationFrame(done);
        // A visible document can still miss a frame (occluded window, a
        // compositor that never ticks). Timers are not throttled there, so
        // this backstop is reliable.
        setTimeout(done, 250);
    });
};

// Paint-then-block for an analysis whose recompute is one long synchronous
// pass. The caller has just written its "Calculating…" status; a setTimeout(0)
// hop is not enough to get that on screen, because the continuation can be
// dispatched in the same event-loop turn as the DOM write and the compute then
// blocks the main thread before any frame is produced — the label is set, and
// the user still sees a frozen panel with the previous result.
//
// `runKey` names a per-plot slot holding the latest scheduled run. A newer
// schedule (slider drag, option toggle) replaces it, so the superseded run is
// dropped instead of computing a result nobody is waiting for.
proto._runAnalysisAfterPaint = function(plot, runKey, isReady, work) {
    if (!plot) return Promise.resolve();
    const token = {};
    plot[runKey] = token;
    return this._yieldForDetailIndicatorPaint().then(() => {
        if (plot[runKey] !== token || !isReady()) return;
        plot[runKey] = null;
        return work();
    });
};

// The pane the range selector is drawn on. Every analysis but Curve Fit
// reparents the panel's own time plot into its shell; Curve Fit builds its own.
proto._analysisTimeDivForMode = function(plot, mode = plot?.mode) {
    if (mode === 'phase2d') return plot?.phase2dFitTimeDiv || null;
    return plot?.div || null;
};

// Whether the view this panel is about to restore came from a saved session
// rather than from the mode the user just left. Reads once and clears, beside
// the _pendingViewRestore it describes.
proto._consumeSessionViewRestore = function(plot) {
    const fromSession = plot?._viewRestoreFromSession === true;
    if (plot) delete plot._viewRestoreFromSession;
    return fromSession;
};

// The time extent of the panel itself, independent of what any one analysis
// makes of the axis. Heatmap and Profile report no domain at all when the axis
// is not a calendar — they cannot run on one — but their pane still draws a
// time axis, and it still has to open onto the data instead of keeping the
// zoom the previous mode left behind.
proto._panelTimeDomain = function(plot) {
    for (const trace of plot?.traces || []) {
        if (!this._isVisible(trace)) continue;
        const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        const count = times?.length || 0;
        if (count < 2) continue;
        // The transformed axis is sorted, so the ends are the extent.
        const min = Number(times[0]);
        const max = Number(times[count - 1]);
        if (Number.isFinite(min) && Number.isFinite(max) && max > min) return { min, max };
    }
    return null;
};

proto._analysisTimeDomainForMode = function(plot, mode = plot?.mode) {
    const own = this._ownAnalysisTimeDomain(plot, mode);
    if (Number.isFinite(own?.min) && Number.isFinite(own?.max) && own.max > own.min) return own;
    return this._panelTimeDomain(plot);
};

proto._ownAnalysisTimeDomain = function(plot, mode = plot?.mode) {
    switch (mode) {
        case 'fft': return this._fftDomain?.(plot);
        case 'histogram': return this._histogramDomain?.(plot);
        case 'heatmap': return this._calendarHeatmapDomain?.(plot);
        case 'temporal-profile': return this._temporalProfileDomain?.(plot);
        case 'integral': return this._integralDomain?.(plot);
        case 'curve-fit': return this._curveFitDomain?.(plot);
        case 'trend': return this._trendDomain?.(plot);
        case 'correlation': return this._correlationDomain?.(plot);
        case 'phase2d': return this._phase2dFitDomain?.(plot);
        default: return null;
    }
};

// Move the time view onto whatever range the analysis settled on. Called once
// the pane exists, because the range is decided before it is built.
proto._applyPendingAnalysisFocus = function(plot, mode = plot?.mode) {
    const state = this._analysisStateForMode(plot, mode);
    if (!state?.autoRangeFocusPending) return false;
    state.autoRangeFocusPending = false;
    const div = this._analysisTimeDivForMode(plot, mode);
    const domain = this._analysisTimeDomainForMode(plot, mode);
    if (!div?._fullLayout || !domain) return false;
    // Back to a full range (the measurement widened it): show all of it again.
    const range = state.rangeFull
        ? [domain.min, domain.max]
        : this._analysisFocusViewRange(state.x1, state.x2, domain.min, domain.max);
    if (!range) return false;
    // This panel's own move, not one for the linked time axes: turning an
    // analysis on here used to send its whole range to every linked panel,
    // undoing the zoom made there (_onRelayout reads the mark; Plotly emits
    // plotly_relayout before the promise settles).
    plot._analysisFocusRelayout = true;
    const clear = () => { plot._analysisFocusRelayout = false; };
    // The domain and the analysed range are the data's own times: on a calendar
    // axis, floating milliseconds. Plotly reads a NUMBER on a date axis as an
    // epoch time and shows it in the browser's local zone, so outside UTC the
    // pane opened shifted by the UTC offset — off the data on a short record,
    // and Selection, taken from what is on screen, came out empty. The axis
    // takes the date strings every other range of the app is written as.
    const axisRange = div._fullLayout.xaxis?.type === 'date'
        ? range.map(value => this._plotlyTimeValue(null, value, null, true))
        : range.slice();
    Promise.resolve(Plotly.relayout(div, { 'xaxis.range': axisRange, 'xaxis.autorange': false })).then(clear, clear);
    return true;
};

// Times only the data-dependent kernel of an analysis and hands the result to
// the auto-limit reconsider. Timing the whole recompute instead would fold in
// Plotly.react and the options-panel rebuild — costs that do not grow with the
// sample count — and extrapolating those linearly turned a 5 ms histogram over
// 262k points into a projected two minutes over the full signal.
proto._measureAnalysisKernel = function(panelId, plot, run, warnings = null) {
    const state = this._analysisStateForMode(plot, plot?.mode);
    // Callers seed their warning list from the pre-measurement guess before the
    // kernel runs. Remember that so the guess can be replaced in place, rather
    // than leaving the panel quoting a number the measurement just disproved.
    const seededIndex = Array.isArray(warnings) && state?.autoRangeWarning
        ? warnings.indexOf(state.autoRangeWarning)
        : -1;
    const startedAt = performance.now();
    const result = run();
    const elapsedMs = performance.now() - startedAt;
    const superseded = this._reconsiderAutoLimitedRange(panelId, plot, elapsedMs);
    if (!superseded && seededIndex >= 0) {
        if (state.autoRangeWarning) warnings[seededIndex] = state.autoRangeWarning;
        else warnings.splice(seededIndex, 1);
    }
    return { result, elapsedMs, superseded };
};

// The same measurement around a kernel that is awaited (a worker job): the
// time it took is what the auto-limit reconsider projects from, as above.
proto._measureAnalysisKernelAsync = async function(panelId, plot, run, warnings = null) {
    const state = this._analysisStateForMode(plot, plot?.mode);
    const seededIndex = Array.isArray(warnings) && state?.autoRangeWarning
        ? warnings.indexOf(state.autoRangeWarning)
        : -1;
    const startedAt = performance.now();
    const result = await run();
    const elapsedMs = performance.now() - startedAt;
    const superseded = this._reconsiderAutoLimitedRange(panelId, plot, elapsedMs);
    if (!superseded && seededIndex >= 0) {
        if (state.autoRangeWarning) warnings[seededIndex] = state.autoRangeWarning;
        else warnings.splice(seededIndex, 1);
    }
    return { result, elapsedMs, superseded };
};

proto._panelIdForPlot = function(plot) {
    for (const [id, candidate] of this.plots) {
        if (candidate === plot) return id;
    }
    return null;
};

proto._runWithEagerDetailLoading = function(panelId, work) {
    const plot = this.plots.get(panelId);
    if (!this._timeseriesNeedsEagerDetailLoading(plot)) {
        return Promise.resolve().then(work);
    }
    plot._eagerDetailLoadingCount = (plot._eagerDetailLoadingCount || 0) + 1;
    this._setEagerDetailLoading(plot, true);
    return this._yieldForDetailIndicatorPaint()
        .then(work)
        .finally(() => {
            plot._eagerDetailLoadingCount = Math.max(0, (plot._eagerDetailLoadingCount || 1) - 1);
            if (!plot._eagerDetailLoadingCount) this._setEagerDetailLoading(plot, false);
        });
};

proto._plotlyModebarButtonName = function(div, target) {
    const button = target?.closest?.('.modebar-btn');
    if (!button || !div?.contains?.(button)) return '';
    const direct = button.__data__?.name
        || button.__data__?.attr
        || button.dataset?.name
        || button.getAttribute?.('data-name');
    if (direct) return String(direct);

    // Plotly binds its button descriptors to the DOM in most builds. Keep an
    // index fallback for minified/distribution variants that omit __data__.
    const domButtons = Array.from(div.querySelectorAll?.('.modebar-btn') || []);
    const index = domButtons.indexOf(button);
    const definitions = (div?._fullLayout?._modeBar?.buttons || []).flat(Infinity).filter(Boolean);
    const definition = index >= 0 ? definitions[index] : null;
    if (definition?.name) return String(definition.name);

    // Last-resort tooltip fallback for the locales bundled by the app.
    const title = String(button.getAttribute?.('data-title') || button.title || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    if (/autoscale|auto scale|escala automatica|echelle automatique|scala automatica/.test(title)) {
        return 'autoScale2d';
    }
    if (/reset axes|restablecer ejes|reinitialiser les axes|reimposta assi/.test(title)) {
        return 'resetScale2d';
    }
    return '';
};

proto._isPlotlyAutoscaleModebarTarget = function(div, target) {
    const name = this._plotlyModebarButtonName(div, target).toLowerCase();
    return name === 'autoscale2d' || name === 'resetscale2d';
};

proto._installEagerTimeseriesAutoscaleGuards = function(panelId, plot, div) {
    if (!div || div._eagerAutoscaleGuardsInstalled) return;
    div._eagerAutoscaleGuardsInstalled = true;

    const cancelNative = event => {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
    };
    const runAutoscale = event => {
        cancelNative(event);
        if (plot._eagerNativeAutoscalePending) return;
        plot._eagerNativeAutoscalePending = true;
        Promise.resolve(this._runWithEagerDetailLoading(
            panelId,
            () => this._autoScalePlot(panelId, plot),
        )).finally(() => {
            plot._eagerNativeAutoscalePending = false;
        });
    };
    const nativeDoubleClickIsActive = event => (
        event?.button === 0
        && event.detail >= 2
        && !event.target?.closest?.('.modebar')
        && this._eventInsidePlotArea(div, event)
    );

    // Plotly starts its double-click autorange from the second mousedown. This
    // guard is installed before newPlot, so the loading pill owns the first
    // synchronous work and Plotly never begins a hidden full-range relayout.
    div.addEventListener('mousedown', event => {
        if (!nativeDoubleClickIsActive(event)) return;
        plot._suppressNativeAutoscaleUntil = performance.now() + 750;
        runAutoscale(event);
    }, { capture: true });

    // Modebar autoscale/reset is a normal click. Intercept the actual Plotly
    // button before its handler and route it through the painted loading path.
    div.addEventListener('click', event => {
        if (this._isPlotlyAutoscaleModebarTarget(div, event.target)) {
            runAutoscale(event);
            return;
        }
        if (event.detail >= 2 && performance.now() < (plot._suppressNativeAutoscaleUntil || 0)) {
            cancelNative(event);
        }
    }, { capture: true });
    for (const type of ['mouseup', 'dblclick']) {
        div.addEventListener(type, event => {
            if (performance.now() < (plot._suppressNativeAutoscaleUntil || 0)) cancelNative(event);
        }, { capture: true });
    }
};

proto._setLazyDetailLoading = function(plot, loading, targetInfo = null, kind = 'timeseries') {
    const panelEl = plot?.div?.closest('.layout-panel');
    if (!panelEl) return;
    // This indicator has a dedicated class: Missing/NaN and analysis modes use
    // the same visual component but own independent lifecycles. A generic
    // `.lazy-detail-indicator` lookup used to hijack and later remove the
    // "Searching for missing data…" pill while its query was still running.
    // The two pills now coexist (CSS stacks them so they don't overlap), so we
    // no longer suppress "Loading detail" when the missing-data search is active.
    let indicator = panelEl.querySelector('.lazy-data-detail-indicator');
    if (loading && !indicator) {
        indicator = document.createElement('div');
        indicator.className = 'lazy-detail-indicator lazy-data-detail-indicator';
        indicator.setAttribute('aria-live', 'polite');
        indicator.innerHTML = '<span class="lazy-detail-spinner" aria-hidden="true"></span><span class="lazy-detail-text"></span>';
        panelEl.appendChild(indicator);
    }
    if (!indicator) return;
    if (loading) {
        const capped = targetInfo?.capped;
        const limit = targetInfo?.limit || 2000;
        const key = kind === 'phase'
            ? (capped ? 'lazyPhaseLoadingCapped' : 'lazyPhaseLoading')
            : (capped ? 'lazyDetailLoadingCapped' : 'lazyDetailLoading');
        indicator.title = i18n.t(key).replace('{limit}', String(limit));
        indicator.setAttribute('aria-label', indicator.title);
        const text = indicator.querySelector('.lazy-detail-text');
        if (text) text.textContent = i18n.t(kind === 'phase' ? 'lazyPhasePill' : 'lazyDetailPill');
        indicator.classList.add('active');
    } else {
        indicator.classList.remove('active');
        indicator.remove();
    }
};

// Non-blocking "gaps too dense — zoom in" hint over the timeseries plot, shown
// when the Gaps bands are denser than the pixels for the current view. Reuses
// the lazy-detail pill styling (pointer-events:none) but without a spinner.
// Toggled from the authoritative restyle path so it tracks zoom, and cleared
// when Gaps is turned off.
// `state`: false/null → hide; true/'dense' → "too dense, zoom in"; 'loading' →
// a spinner + "Searching for NaN/Inf and gaps…" while the lazy DuckDB query
// runs (so the user knows something is happening before the marks appear); or
// an object `{ mode, label }` carrying its own text — used for the step
// notices (unsorted timestamps, weak agreement with Δt).
proto._setMissingDensityNotice = function(plot, state) {
    const panelEl = plot?.div?.closest('.layout-panel');
    if (!panelEl) return;
    const custom = state && typeof state === 'object' ? state : null;
    const mode = custom ? custom.mode : (state === true ? 'dense' : (state || null));
    let pill = panelEl.querySelector('.missing-dense-indicator');
    if (custom || mode === 'dense' || mode === 'loading') {
        if (!pill) {
            pill = document.createElement('div');
            pill.className = 'lazy-detail-indicator missing-dense-indicator';
            pill.setAttribute('aria-live', 'polite');
            pill.innerHTML = '<span class="lazy-detail-spinner missing-notice-spinner" aria-hidden="true"></span><span class="lazy-detail-text"></span>';
            panelEl.appendChild(pill);
        }
        const label = custom
            ? custom.label
            : i18n.t(mode === 'loading' ? 'timeseriesMarksSearching' : 'timeseriesGapsDense');
        const text = pill.querySelector('.lazy-detail-text');
        if (text) text.textContent = label;
        const spinner = pill.querySelector('.missing-notice-spinner');
        if (spinner) spinner.style.display = mode === 'loading' ? '' : 'none';
        pill.title = label;
        pill.setAttribute('aria-label', label);
        pill.classList.add('active');
    } else if (pill) {
        pill.classList.remove('active');
        pill.remove();
    }
};

// Truthful missing-data bands for a LAZY (DuckDB) view. The eager
// _refreshTimeseriesVisuals path never runs for a lazy panel (it returns early
// to _refreshTimeseriesVisualsLazy), and the in-memory overview is a reservoir
// sample that can't reveal real gaps — so query DuckDB for per-pixel-bucket
// missing counts over the visible range and reduce them. The time-series
// NaN/Inf strip and Gaps bands have their own reducer
// (_refreshLazyTimeseriesMarks, marks-methods.js); what follows is the FFT time
// pane's, which draws gaps and NaN runs together as bands, always. Eager files
// sharing the panel keep their sync detection (they are view-mode-gated out of
// the query but flow through _missingDataInfo here).
proto._refreshLazyMissingBands = function(panelId, plot, t0, t1, token) {
    if (plot?.mode === 'timeseries') return this._refreshLazyTimeseriesMarks(panelId, plot, t0, t1, token);
    // FFT time pane: always on (the bands tell the user which spans are clean
    // enough to select for the FFT). Other modes: nothing.
    const active = plot?.div && plot.mode === 'fft';
    if (!active) {
        this._cancelLazyMissingRequest(panelId);
        return Promise.resolve([]);
    }

    // Latest viewport wins. Aborting here cancels an executing scan and also
    // marks queued scans so DuckDbSource drops them before they reach DuckDB.
    this._cancelLazyMissingRequest(panelId);

    const perFile = new Map();
    for (const t of plot.traces) {
        if (!this._isVisible(t)) continue;
        const data = this.files.get(t.fileId)?.data;
        const source = data?._duckdb?.source;
        if (!source?.getMissingIntervals || !data._duckdb.viewMode) continue;
        let entry = perFile.get(t.fileId);
        if (!entry) {
            entry = { data, source, timeVar: this._getTimeVar(t.fileId), varNames: new Set() };
            perFile.set(t.fileId, entry);
        }
        entry.varNames.add(t.varName);
    }
    const eagerInfo = this._missingDataInfo(plot); // non-view files only
    const eagerItems = eagerInfo.bandItems;

    // Cache the verdict, then paint. Timeseries paints the bands directly and
    // shows the "zoom in" pill; the FFT time pane re-derives its shapes via
    // _fftTimePaneShapes (so the selection rectangle survives) and skips the pill.
    const render = (allItems, solidItems, dense) => {
        if (!plot.div) return;
        plot._lazyMissItems = allItems;
        plot._lazyMissSolid = solidItems;
        plot._lazyMissDense = dense;
        this._setMissingDensityNotice(plot, false); // no pill on the FFT pane
        Plotly.relayout(plot.div, { shapes: this._fftTimePaneShapes(plot) });
    };

    if (!perFile.size) {
        render(eagerItems, [], this._missingViewIsDense(plot, eagerItems));
        return Promise.resolve([]);
    }

    const xa = plot.div._fullLayout?.xaxis;
    const pxWidth = Math.max(50, Math.min(2000, Math.round(xa?._length || 1500)));
    const sig = [
        pxWidth, Math.round(t0), Math.round(t1), eagerItems.length,
        [...perFile.entries()].map(([fid, e]) => `${fid}:${[...e.varNames].sort().join(',')}`).join('|'),
    ].join('');
    if (plot._lazyMissSig === sig && plot._lazyMissItems) {
        render(plot._lazyMissItems, plot._lazyMissSolid || [], plot._lazyMissDense);
        return Promise.resolve(plot._lazyMissItems);
    }

    const controller = new AbortController();
    const request = { controller, token, plot };
    if (!this._lazyMissingRequests) this._lazyMissingRequests = new Map();
    this._lazyMissingRequests.set(panelId, request);

    const settled = Promise.all([...perFile.entries()].map(([fileId, entry]) => {
        const src = this._sourceRangeForDisplayRange(fileId, [t0, t1], entry.timeVar);
        if (!src || !src.every(Number.isFinite)) return { intervals: [], solidIntervals: [], dense: false };
        const sourceLo = Math.min(src[0], src[1]);
        const sourceHi = Math.max(src[0], src[1]);
        if (!(sourceHi > sourceLo)) return { intervals: [], solidIntervals: [], dense: false };
        // Cap buckets to the estimated sample count where a cheap row estimate
        // exists (notably Parquet). Raw CSV views deliberately skip COUNT at
        // load time; their timestamp bounds make oversampled buckets safe.
        const nBuckets = this._lazyMissingBucketCount(entry.data, sourceLo, sourceHi, pxWidth);
        return entry.source.getMissingIntervals(
            entry.data,
            [...entry.varNames],
            sourceLo,
            sourceHi,
            nBuckets,
            { signal: controller.signal },
        ).then(({ buckets }) => missingBucketsToIntervals(buckets, {
            t0: sourceLo,
            t1: sourceHi,
            nBuckets,
            fileId,
            timeVar: entry.timeVar,
            // The FFT time pane and the trace data both use this canonical
            // conversion. Keeping bands on it prevents source/display drift.
            mapTime: value => this._displayTimeForFetchedSourceTime(fileId, value, null, entry.timeVar),
        })).catch(err => {
            if (err?.name === 'AbortError') throw err;
            console.warn('[missing] lazy query failed:', err);
            return { intervals: [], solidIntervals: [], dense: false };
        });
    })).then(perFileResults => {
        const stillActive = plot.mode === 'fft';
        if (this._lazyMissingRequests?.get(panelId) !== request
            || this._zoomTokens?.get(panelId) !== token
            || !plot.div
            || !stillActive) return [];
        const lazyItems = [];
        const solidItems = [];
        let lazyDense = false;
        for (const r of perFileResults) {
            lazyItems.push(...(r.intervals || []));
            solidItems.push(...(r.solidIntervals || []));
            if (r.dense) lazyDense = true;
        }
        const items = [...eagerItems, ...lazyItems];
        const dense = lazyDense || this._missingViewIsDense(plot, eagerItems);
        plot._lazyMissSig = sig;
        render(items, solidItems, dense); // caches items/solid/dense on the plot
        return items;
    }).catch(err => {
        if (err?.name !== 'AbortError') console.warn('[missing] lazy refresh failed:', err);
        return [];
    }).finally(() => {
        if (this._lazyMissingRequests?.get(panelId) === request) {
            this._lazyMissingRequests.delete(panelId);
        }
    });
    request.promise = settled;
    this._lastLazyMissingRefresh = settled;
    return settled;
};

// Shapes for the FFT time pane's cached lazy missing-data verdict: the wash (any-missing,
// dense-aware, wall-suppressed) with fully-missing gaps/blocks always on top.
proto._lazyMissingShapes = function(plot) {
    const items = plot?._lazyMissItems || [];
    const solid = plot?._lazyMissSolid || [];
    if (!items.length && !solid.length) return [];
    const dense = !!plot._lazyMissDense;
    const wash = this._adaptiveGapBandShapes(plot, items, dense);
    const solidShapes = dense ? this._adaptiveGapBandShapes(plot, solid, false) : [];
    return [...wash, ...solidShapes];
};

// Buckets for the lazy Missing/NaN query: ~one per on-screen pixel, but never
// more than the estimated number of samples in view (uniform-rate estimate from
// totalRows over the data's time extent) — otherwise sub-sampling buckets sit
// empty and get read as time gaps.
proto._lazyMissingBucketCount = function(data, sourceLo, sourceHi, pxWidth) {
    const meta = data?._duckdb;
    const totalRows = Number(meta?.totalRows);
    const dataStart = Number(data?.metadata?.timeStart);
    const dataEnd = Number(data?.metadata?.timeEnd);
    let estimate = pxWidth;
    if (Number.isFinite(totalRows) && totalRows > 0
        && Number.isFinite(dataStart) && Number.isFinite(dataEnd) && dataEnd > dataStart) {
        const lo = Math.min(sourceLo, sourceHi);
        const hi = Math.max(sourceLo, sourceHi);
        const overlap = Math.max(0, Math.min(hi, dataEnd) - Math.max(lo, dataStart));
        estimate = totalRows * (overlap / (dataEnd - dataStart));
    }
    return Math.max(1, Math.min(pxWidth, Math.ceil(estimate)));
};

/**
 * Is this autorange request the app answering itself?
 *
 * An autoscale ends in a relayout, and a relayout that carries
 * `autorange: true` is exactly how a reader asks for an autoscale — so the two
 * can answer each other for as long as the tab lives. That is what happened
 * with every trace hidden (#167): 31 rounds in 2.5 seconds, each a full
 * relayout, and the page stopped responding.
 *
 * The cause is fixed where it was — an autoscale with nothing to scale to now
 * does nothing — and this is the bound that holds whatever else asks. A hand
 * does not ask eight times in a row without pausing 400 ms somewhere; an echo
 * never pauses.
 */
proto._autorangeRequestIsAnEcho = function(plot) {
    if (!plot) return false;
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const gap = now - (plot._lastAutorangeRequestAt || 0);
    plot._lastAutorangeRequestAt = now;
    if (gap > 400) plot._autorangeRequestRun = 0;
    plot._autorangeRequestRun = (plot._autorangeRequestRun || 0) + 1;
    if (plot._autorangeRequestRun <= 8) return false;
    if (!plot._autorangeEchoWarned) {
        plot._autorangeEchoWarned = true;
        console.warn('[plots] ignoring an autorange request that is answering itself');
    }
    return true;
};

proto._refreshElapsedDateTimeAxisTicks = function(plot, range = null) {
    if (!plot?.div || !['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode)) {
        return Promise.resolve();
    }
    const fid = this._primaryTimeFileId(plot);
    const timeVar = this._getTimeVar(fid);
    const generatedCalendarAxis = this._isGeneratedCalendarTime(fid, timeVar);
    if (generatedCalendarAxis) {
        const values = Array.isArray(range) && range.length >= 2
            ? range.map(value => {
                const numeric = Number(value);
                return Number.isFinite(numeric) ? numeric : NaN;
            })
            : plot.traces.map(t => this._getTransformedTimeDataForVariable(t.fileId, t.varName));
        const config = this._calendarAxisConfig(fid, timeVar, values);
        if (!config.tickvals || !config.ticktext) return Promise.resolve();
        return Plotly.relayout(plot.div, {
            'xaxis.tickmode': config.tickmode,
            'xaxis.tickvals': config.tickvals,
            'xaxis.ticktext': config.ticktext,
        });
    }
    if (this._timeDisplayModeForVar(fid, timeVar) !== 'elapsedDateTime' && !this._isGeneratedDurationTime(fid, timeVar)) {
        return Promise.resolve();
    }
    const values = Array.isArray(range) && range.length >= 2
        ? range.map(value => {
            const numeric = Number(value);
            return Number.isFinite(numeric) ? numeric : NaN;
        })
        : plot.traces.map(t => this._getTransformedTimeDataForVariable(t.fileId, t.varName));
    const config = this._elapsedDateTimeAxisConfig(values, fid);
    if (!config.tickvals || !config.ticktext) return Promise.resolve();
    return Plotly.relayout(plot.div, {
        'xaxis.tickmode': config.tickmode,
        'xaxis.tickvals': config.tickvals,
        'xaxis.ticktext': config.ticktext,
    });
};

proto._refreshAllTimeseriesVisuals = function() {
    for (const [panelId, plot] of this.plots) {
        if (plot?.div && ['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode)) {
            this._refreshTimeseriesVisuals(panelId, plot);
        }
    }
};

proto._refreshAllPhaseVisuals = function() {
    for (const [panelId, plot] of this.plots) {
        if (plot?.div && (plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d')) {
            this._rebuildPanel(panelId, { preserveView: true });
        }
    }
};

/**
 * The time window the panels linked to `plot` are showing right now, or null
 * when there is none to adopt.
 *
 * A panel laid out from its own traces alone opens fitted to them. That is the
 * right answer for the first panel and the wrong one for the second: dropping
 * a trace whose record is shorter (or starts later) than what the other panels
 * show left the two charts on different windows, side by side, with the time
 * axes linked and nothing having asked for a zoom. The link only ever moved a
 * window that already existed — it had no say in the one a panel is born with.
 *
 * Eligibility is _syncXAxisUpdate's, so a panel adopts exactly the window the
 * next pan or zoom would have handed it anyway: both panels are time plots,
 * neither is on an axis of its own (a correlation's lag), and their clocks
 * display the same way. Linked panels are kept in step, so the first eligible
 * one speaks for all of them.
 */
proto._linkedTimeWindow = function(panelId, plot) {
    if (!this.syncAxes || plot?.mode !== 'timeseries') return null;
    if (this._plotAxisIsIndependent(plot)) return null;
    const fileId = this._linkTimeFileId(plot);
    for (const [id, candidate] of this.plots) {
        if (id === panelId || !candidate.div || candidate.mode !== 'timeseries') continue;
        if (this._plotAxisIsIndependent(candidate)) continue;
        if (this._timeDisplayMode(this._linkTimeFileId(candidate)) !== this._timeDisplayMode(fileId)) continue;
        const range = candidate.div._fullLayout?.xaxis?.range || candidate.div.layout?.xaxis?.range;
        if (!Array.isArray(range) || range.length < 2) continue;
        return [range[0], range[1]];
    }
    return null;
};

/**
 * Whether two time windows meet at all. Either may arrive as date strings, so
 * both go through the axis coercion the rest of the link uses. Touching at a
 * single instant counts: that point is drawn.
 */
proto._timeWindowsOverlap = function(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    const bounds = (range) => {
        const lo = this._coerceAxisValue(range[0]);
        const hi = this._coerceAxisValue(range[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        return lo <= hi ? [lo, hi] : [hi, lo];
    };
    const first = bounds(a);
    const second = bounds(b);
    if (!first || !second) return false;
    return first[0] <= second[1] && second[0] <= first[1];
};

/**
 * The smallest window covering both, written the way `plot`'s own range is.
 *
 * When the record dropped into a panel does not reach what the linked panels
 * show, no single window holds both — and with the time axes linked there is
 * only one window. Moving everyone to the newcomer empties the panels that
 * were already there; leaving them where they are breaks the alignment the
 * link exists for. Widening to cover both keeps every curve on screen and
 * every panel on one axis: the two records simply sit in their own stretches
 * of a longer span, which is the truth about them.
 */
proto._mergedTimeWindow = function(plot, a, b) {
    const bounds = [];
    for (const range of [a, b]) {
        if (!Array.isArray(range) || range.length < 2) return null;
        const lo = this._coerceAxisValue(range[0]);
        const hi = this._coerceAxisValue(range[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        bounds.push(lo, hi);
    }
    const merged = [Math.min(...bounds), Math.max(...bounds)];
    // The same test _buildTimeLayout writes the panel's range by: a calendar
    // axis takes instants, every other kind the raw numbers.
    const fileId = plot?.traces?.[0]?.fileId || this.activeFileId;
    const timeVar = this._getTimeVar(fileId);
    return this._timeDisplayModeForVar(fileId, timeVar) === 'calendar'
        || this._isGeneratedCalendarTime(fileId, timeVar)
        ? this._plotlyTimeArray(fileId, merged, timeVar)
        : merged;
};

proto._syncXAxisUpdate = function(sourcePanelId, update) {
    const targets = [];
    const sourcePlot = this.plots.get(sourcePanelId);
    // A panel that draws nothing but correlations is on an axis of its own and
    // neither sends nor receives: the number on its x-axis is a shift, not a
    // moment, so zooming the signals must not move it and zooming it must not
    // move them. A panel that also draws signals stays in the link — it is
    // their time axis that moves, and the lag trace rides along.
    if (this._plotAxisIsIndependent(sourcePlot)) return;
    const sourceFid = this._linkTimeFileId(sourcePlot);
    for (const [id, plot] of this.plots) {
        if (id === sourcePanelId || !plot.div || plot.mode !== 'timeseries') continue;
        if (this._plotAxisIsIndependent(plot)) continue;
        const targetFid = this._linkTimeFileId(plot);
        if (this._timeDisplayMode(sourceFid) !== this._timeDisplayMode(targetFid)) continue;
        targets.push({ id, plot, div: plot.div });
    }
    if (targets.length === 0) return;

    this._syncing = true;
    this._syncSourcePanelId = sourcePanelId;
    Promise.all(targets.map(({ id, plot, div }) => Plotly.relayout(div, update).then(() => {
        const visibleRange = Array.isArray(update['xaxis.range']) ? update['xaxis.range'] : null;
        this._refreshTimeseriesVisuals(id, plot, visibleRange);
    })))
        .finally(() => {
            this._syncing = false;
            this._syncSourcePanelId = null;

            const pending = this._pendingAxisSync;
            this._pendingAxisSync = null;
            if (pending) this._syncXAxisUpdate(pending.sourcePanelId, pending.update);
        });
};

// ─── Synchronized hover ────────────────────────────────────────

proto._onHover = function(sourcePanelId, eventData) {
    if (!this.syncHover || this._hovering) return;
    const pt = eventData.points?.[0];
    if (pt == null) return;
    const traceName = pt.data?.name || pt.fullData?.name;
    if (traceName === '__hover__' || traceName === '__origin__') return;
    if (this._hoverClearTimer) {
        clearTimeout(this._hoverClearTimer);
        this._hoverClearTimer = null;
    }
    // A bar of a state band reports its LENGTH as x: the time under the
    // pointer is what the hover is about.
    const hoveredBand = !!(pt.data?.meta?.stateBand || pt.fullData?.meta?.stateBand);
    const sourceXVal = this._coerceAxisValue(hoveredBand ? (eventData.xvals?.[0] ?? pt.x) : pt.x);
    if (!Number.isFinite(sourceXVal)) return;

    this._hovering = true;
    try {
        const srcPlot    = this.plots.get(sourcePanelId);
        const srcFid     = srcPlot?.traces?.[0]?.fileId ?? this.activeFileId;
        const formatHoverTime = (fileId, x) => this._formatTimeValue(fileId || srcFid, x);
        // The shared hover reads one x value across panels, so it only means
        // something where that value means the same thing. A lag is not a
        // moment: hovering the signals must not drop a marker on a panel of
        // correlations, nor the other way round. Between two correlations it
        // is the same quantity, so those still follow each other — and a panel
        // that mixes the two counts as a signal panel, since that is the axis
        // it is drawn on.
        const sourceIsIndependent = this._plotAxisIsIndependent(srcPlot);

        for (const [, plot] of this.plots) {
            if (!plot.div || !plot.div.isConnected) continue;
            if (this._plotAxisIsIndependent(plot) !== sourceIsIndependent) continue;
            const panelEl = plot.div.closest('.layout-panel');
            const targetFid = this._primaryTimeFileId(plot);
            const xVal = this._mapTimeValueBetweenFiles(srcFid, targetFid, sourceXVal);
            if (!Number.isFinite(xVal)) continue;
            const plotXVal = this._plotlyTimeValue(targetFid, xVal, this._getTimeVar(targetFid));
            const targetTimeUnit = this._timeUnitLabel(targetFid);
            const targetTimeSuffix = (targetTimeUnit === 'datetime' || targetTimeUnit === 'duration') ? '' : ' ' + this._escapeHTML(targetTimeUnit);

            if (plot.mode === 'timeseries') {
                const lines = [`<b>t = ${this._escapeHTML(formatHoverTime(targetFid, xVal))}${targetTimeSuffix}</b>`];
                const markers = [];
                const stateColors = this._stateBandTraces?.(plot)?.length ? this._stateBandColorMap(plot) : null;
                plot.traces.forEach(t => {
                    if (t.visible === 'legendonly' || t.visible === false) return;
                    if (stateColors && this._isStateBandTrace?.(t)) {
                        // A state holds forward: the value at or before t.
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, t.fileId, sourceXVal);
                        lines.push(this._stateBandHoverLine(plot, t, traceXVal, stateColors));
                        return;
                    }
                    const d    = this.files.get(t.fileId)?.data;
                    const v    = d?.variables[t.varName];
                    const tdata = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
                    const traceXVal = this._mapTimeValueBetweenFiles(srcFid, t.fileId, sourceXVal);
                    const tidx = this._findTimeIdx(tdata, traceXVal);
                    const ydata = v ? this._getTransformedVariableData(t.fileId, t.varName) : [];
                    if (v && v.kind !== 'parameter' && ydata.length) {
                        const unit  = this._extractUnit(v.description);
                        const label = this._traceName(t.varName, t.fileId);
                        const matchedX = tdata[tidx];
                        if (Number.isFinite(matchedX) && Number.isFinite(ydata[tidx])) {
                            markers.push({
                                x: this._plotlyTimeValue(t.fileId, matchedX, this._getTimeVar(t.fileId)),
                                y: ydata[tidx],
                                color: t.color,
                                axis: this._traceYAxis(t, plot),
                            });
                        }
                        lines.push(`<span style="color:${t.color}">●</span> ${this._escapeHTML(label)} = ${this._formatReadoutHTML(ydata[tidx], unit)}`);
                    }
                });
                this._renderHoverOverlay(plot, plotXVal, markers);
                this._showInfoBox(panelEl, lines.join('<br>'));

            } else if (plot.mode === 'phase2d') {
                if (plot.markerTraceIdx != null) {
                    plot.phaseTraces.forEach((pt2, i) => {
                        const hidden = pt2.visible === 'legendonly' || pt2.visible === false;
                        const d = this.files.get(pt2.fileId)?.data;
                        if (!d) return;
                        const xv = d.variables[pt2.x], yv = d.variables[pt2.y];
                        if (!xv || !yv) return;
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const midx = Array.isArray(plot.markerTraceIdx) ? plot.markerTraceIdx[i] : plot.markerTraceIdx;
                        if (hidden) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        const xdata = this._getTransformedVariableData(pt2.fileId, pt2.x);
                        const ydata = this._getTransformedVariableData(pt2.fileId, pt2.y);
                        Plotly.restyle(plot.div, { x: [[xdata[tidx]]], y: [[ydata[tidx]]], visible: true }, [midx]);
                    });
                }
                const lines = [`<b>t = ${this._escapeHTML(formatHoverTime(targetFid, xVal))}${targetTimeSuffix}</b>`];
                plot.phaseTraces.forEach(pt2 => {
                    if (pt2.visible === 'legendonly' || pt2.visible === false) return;
                    const d = this.files.get(pt2.fileId)?.data;
                    if (!d) return;
                    const xv = d.variables[pt2.x], yv = d.variables[pt2.y];
                    if (xv && yv) {
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) return;
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        const xdata = this._getTransformedVariableData(pt2.fileId, pt2.x);
                        const ydata = this._getTransformedVariableData(pt2.fileId, pt2.y);
                        const xu = this._extractUnit(xv.description), yu = this._extractUnit(yv.description);
                        lines.push(`<span style="color:${pt2.color}">●</span> ${this._escapeHTML(pt2.x)} = ${this._formatReadoutHTML(xdata[tidx], xu)}`);
                        lines.push(`<span style="color:${pt2.color}">●</span> ${this._escapeHTML(pt2.y)} = ${this._formatReadoutHTML(ydata[tidx], yu)}`);
                    }
                });
                this._showInfoBox(panelEl, lines.join('<br>'));

            } else if (plot.mode === 'phase2dt') {
                if (plot.markerTraceIdx != null) {
                    plot.phaseTraces.forEach((pt2, i) => {
                        const hidden = pt2.visible === 'legendonly' || pt2.visible === false;
                        const d = this.files.get(pt2.fileId)?.data;
                        if (!d) return;
                        const xv = d.variables[pt2.x], yv = d.variables[pt2.y];
                        if (!xv || !yv) return;
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const midx = Array.isArray(plot.markerTraceIdx) ? plot.markerTraceIdx[i] : plot.markerTraceIdx;
                        if (hidden) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        const xdata = this._getTransformedVariableData(pt2.fileId, pt2.x);
                        const ydata = this._getTransformedVariableData(pt2.fileId, pt2.y);
                        Plotly.restyle(plot.div, { x: [[this._plotlyTimeValue(pt2.fileId, traceXVal, this._getTimeVar(pt2.fileId))]], y: [[xdata[tidx]]], z: [[ydata[tidx]]], visible: true }, [midx]);
                    });
                }
                const lines = [`<b>t = ${this._escapeHTML(formatHoverTime(targetFid, xVal))}${targetTimeSuffix}</b>`];
                plot.phaseTraces.forEach(pt2 => {
                    if (pt2.visible === 'legendonly' || pt2.visible === false) return;
                    const d = this.files.get(pt2.fileId)?.data;
                    if (!d) return;
                    const xv = d.variables[pt2.x], yv = d.variables[pt2.y];
                    if (xv && yv) {
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) return;
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        const xdata = this._getTransformedVariableData(pt2.fileId, pt2.x);
                        const ydata = this._getTransformedVariableData(pt2.fileId, pt2.y);
                        const xu = this._extractUnit(xv.description), zu = this._extractUnit(yv.description);
                        lines.push(`<span style="color:${pt2.color}">●</span> ${this._escapeHTML(pt2.x)} = ${this._formatReadoutHTML(xdata[tidx], xu)}`);
                        lines.push(`<span style="color:${pt2.color}">●</span> ${this._escapeHTML(pt2.y)} = ${this._formatReadoutHTML(ydata[tidx], zu)}`);
                    }
                });
                this._showInfoBox(panelEl, lines.join('<br>'));

            } else if (plot.mode === 'phase3d') {
                if (plot.markerTraceIdx != null) {
                    plot.phaseTraces.forEach((pt2, i) => {
                        const hidden = pt2.visible === 'legendonly' || pt2.visible === false;
                        const d = this.files.get(pt2.fileId)?.data;
                        if (!d) return;
                        const xv = d.variables[pt2.x], yv = d.variables[pt2.y], zv = d.variables[pt2.z];
                        if (!xv || !yv || !zv) return;
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const midx = Array.isArray(plot.markerTraceIdx) ? plot.markerTraceIdx[i] : plot.markerTraceIdx;
                        if (hidden) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) { Plotly.restyle(plot.div, { visible: false }, [midx]); return; }
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        const xdata = this._getTransformedVariableData(pt2.fileId, pt2.x);
                        const ydata = this._getTransformedVariableData(pt2.fileId, pt2.y);
                        const zdata = this._getTransformedVariableData(pt2.fileId, pt2.z);
                        Plotly.restyle(plot.div, { x: [[xdata[tidx]]], y: [[ydata[tidx]]], z: [[zdata[tidx]]], visible: true }, [midx]);
                    });
                }
                const lines = [`<b>t = ${this._escapeHTML(formatHoverTime(targetFid, xVal))}${targetTimeSuffix}</b>`];
                plot.phaseTraces.forEach(pt2 => {
                    if (pt2.visible === 'legendonly' || pt2.visible === false) return;
                    const d = this.files.get(pt2.fileId)?.data;
                    if (!d) return;
                    const xv = d.variables[pt2.x], yv = d.variables[pt2.y], zv = d.variables[pt2.z];
                    if (xv && yv && zv) {
                        const tdata = this._getTransformedTimeDataForVariable(pt2.fileId, pt2.x);
                        const traceXVal = this._mapTimeValueBetweenFiles(srcFid, pt2.fileId, sourceXVal);
                        if (!Number.isFinite(traceXVal)) return;
                        const tidx = this._findTimeIdx(tdata, traceXVal);
                        [xv, yv, zv].forEach((v, vi) => {
                            const name = [pt2.x, pt2.y, pt2.z][vi];
                            const dataName = [pt2.x, pt2.y, pt2.z][vi];
                            const values = this._getTransformedVariableData(pt2.fileId, dataName);
                            const u = this._extractUnit(v.description);
                            lines.push(`<span style="color:${pt2.color}">●</span> ${this._escapeHTML(name)} = ${this._formatReadoutHTML(values[tidx], u)}`);
                        });
                    }
                });
                this._showInfoBox(panelEl, lines.join('<br>'));

            } else if (plot.mode === 'state-anim') {
                const tvar = this._getTimeVar(plot.stateSlots.fileId);
                if (tvar) {
                    const tidx = this._findTimeIdx(this._getTransformedTimeDataForVariable(
                        plot.stateSlots.fileId,
                        plot.stateSlots.x?.[0],
                    ), xVal);
                    this._stateAnimUpdateFrame(plot, tidx);
                }
            }
        }
    } catch (error) {
        console.error('Synchronized hover failed:', error);
        this._clearHoverMarkers();
    } finally {
        this._hovering = false;
    }
};

proto._onUnhover = function(sourcePanelId) {
    if (!this.syncHover) return;
    if (this._hoverClearTimer) clearTimeout(this._hoverClearTimer);
    this._hoverClearTimer = setTimeout(() => {
        this._hoverClearTimer = null;
        this._clearHoverMarkers();
    }, 80);
};

/**
 * Where a data value sits, in pixels from the plot's left edge.
 *
 * The linear form below — (x − r0)/(r1 − r0) × length — is exactly Plotly's own
 * for a linear axis, and wrong for a logarithmic one, whose range is kept in
 * log10 (the spectrum's period axis is the first of those, #108). Plotly's
 * `d2p` handles both, so it is asked when it is there.
 */
/**
 * An axis's visible range, in the units its DATA is in.
 *
 * A logarithmic axis reports [4.6, 5.3] for a window of 40 ks to 200 ks, and
 * a reader that takes those for seconds has compared a number against its own
 * logarithm. The spectrum's period axis is the one that does this (#108).
 */
proto._axisDataRange = function(axis) {
    const lo = this._coerceAxisValue(axis?.range?.[0]);
    const hi = this._coerceAxisValue(axis?.range?.[1]);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    return axis?.type === 'log' ? [10 ** lo, 10 ** hi] : [lo, hi];
};

proto._axisPixelForValue = function(axis, value, range = null) {
    const offset = axis?._offset || 0;
    // Not on a date axis: there d2p reads a number of ms as a JS Date, in the
    // browser's local zone, while our times are floating (wall clock read as
    // UTC). Outside UTC the line lands hours away from its sample (#176). A
    // date axis is linear in ms, so the formula below is exact.
    if (!range && axis?.type !== 'date' && typeof axis?.d2p === 'function') {
        const pixel = axis.d2p(value);
        if (Number.isFinite(pixel)) return offset + pixel;
    }
    const bounds = Array.isArray(range) && range.length >= 2 ? range : axis?.range;
    const r0 = this._coerceAxisValue(bounds?.[0]);
    const r1 = this._coerceAxisValue(bounds?.[1]);
    const span = r1 - r0;
    if (!Number.isFinite(r0) || !Number.isFinite(r1) || span === 0) return NaN;
    return offset + ((value - r0) / span) * (axis?._length || 0);
};

/**
 * Where a data value sits on a Y axis, in pixels from the plot's top edge.
 * Linear in the axis range, which on a log axis is log10 of the window: the
 * value is taken there first. A value a log axis cannot show (0 or below)
 * has no pixel.
 */
proto._axisPixelForYValue = function(ya, y) {
    const y0 = Number(ya?.range?.[0]);
    const y1 = Number(ya?.range?.[1]);
    const ry = y1 - y0;
    if (!Number.isFinite(y) || !Number.isFinite(y0) || !Number.isFinite(y1) || ry === 0) return NaN;
    const value = ya?.type === 'log' ? (y > 0 ? Math.log10(y) : NaN) : y;
    if (!Number.isFinite(value)) return NaN;
    return (ya._offset || 0) + (1 - ((value - y0) / ry)) * (ya._length || 0);
};

proto._hoverOverlayGeometry = function(plot, x, y = null, axis = 'y') {
    if (!plot?.div) return null;
    const xValue = this._coerceAxisValue(x);
    if (!Number.isFinite(xValue)) return null;
    const fl = plot.div._fullLayout;
    const xa = fl?.xaxis;
    const ya = axis === 'y2' && fl?.yaxis2 ? fl.yaxis2 : fl?.yaxis;
    if (!xa?.range || !ya?.range || !xa._length || !ya._length) return null;

    const x0 = this._coerceAxisValue(xa.range[0]);
    const x1 = this._coerceAxisValue(xa.range[1]);
    const rx = x1 - x0;
    if (!Number.isFinite(x0) || !Number.isFinite(x1) || rx === 0) return null;

    const left = this._axisPixelForValue(xa, xValue);
    const leftAxis = xa._offset || 0;
    const rightAxis = leftAxis + xa._length;
    const topAxis = ya._offset || 0;
    const bottomAxis = topAxis + ya._length;
    const top = this._axisPixelForYValue(ya, y);

    return { left, leftAxis, rightAxis, top, topAxis, bottomAxis };
};

proto._renderHoverOverlay = function(plot, x, markers = []) {
    if (!plot?.div) return;
    let overlay = plot.div.querySelector('.hover-plot-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'hover-plot-overlay';
        plot.div.appendChild(overlay);
    }

    const line = this._hoverOverlayGeometry(plot, x);
    if (!line || line.left < line.leftAxis || line.left > line.rightAxis) {
        overlay.style.display = 'none';
        overlay.innerHTML = '';
        return;
    }

    const parts = [
        `<div class="hover-overlay-line" style="left:${line.left}px;top:${line.topAxis}px;height:${Math.max(0, line.bottomAxis - line.topAxis)}px"></div>`,
    ];
    for (const marker of markers) {
        const g = this._hoverOverlayGeometry(plot, marker.x, marker.y, marker.axis || 'y');
        if (!g || g.left < g.leftAxis || g.left > g.rightAxis || !Number.isFinite(g.top) || g.top < g.topAxis || g.top > g.bottomAxis) continue;
        const color = this._escapeHTML(marker.color || '#888888');
        parts.push(`<div class="hover-overlay-dot" style="left:${g.left}px;top:${g.top}px;background:${color}"></div>`);
    }
    overlay.innerHTML = parts.join('');
    overlay.style.display = 'block';
};

proto._hideHoverOverlay = function(plot) {
    const overlay = plot?.div?.querySelector('.hover-plot-overlay');
    if (overlay) {
        overlay.style.display = 'none';
        overlay.innerHTML = '';
    }
};

proto._clearHoverMarkers = function(options = {}) {
    const plotlyClears = [];
    for (const [, plot] of this.plots) {
        if (!plot.div) continue;
        const panelEl = plot.div.closest('.layout-panel');
        this._hideInfoBox(panelEl);
        if (plot.mode === 'timeseries') {
            this._hideHoverOverlay(plot);
        }
        if (plot.markerTraceIdx != null) {
            if (plot.mode === 'timeseries') continue;
            const idxList = Array.isArray(plot.markerTraceIdx) ? plot.markerTraceIdx : [plot.markerTraceIdx];
            idxList.forEach(i => {
                const is3d = plot.mode === 'phase2dt' || plot.mode === 'phase3d';
                const upd = is3d ? { x: [[null]], y: [[null]], z: [[null]], visible: false }
                                : { x: [[null]], y: [[null]], visible: false };
                plotlyClears.push(() => Plotly.restyle(plot.div, upd, [i]));
            });
        }
    }
    const runPlotlyClears = () => plotlyClears.forEach(fn => fn());
    if (options.deferPlotly && plotlyClears.length) requestAnimationFrame(runPlotlyClears);
    else runPlotlyClears();
};

proto._showInfoBox = function(panelEl, html) {
    if (!panelEl) return;
    let box = panelEl.querySelector('.hover-info-box');
    if (!box) {
        box = document.createElement('div');
        box.className = 'hover-info-box';
        panelEl.appendChild(box);
    }
    box.innerHTML = html;
    this._applyHoverInfoBoxPosition(box);
    box.style.display = 'block';
};

proto._hideInfoBox = function(panelEl) {
    if (!panelEl) return;
    const box = panelEl.querySelector('.hover-info-box');
    if (box) box.style.display = 'none';
};

proto._applyHoverInfoBoxPosition = function(box) {
    const corner = ['tl', 'tr', 'bl', 'br'].includes(this.hoverInfoCorner) ? this.hoverInfoCorner : 'bl';
    box.classList.remove('hover-corner-tl', 'hover-corner-tr', 'hover-corner-bl', 'hover-corner-br');
    box.classList.add(`hover-corner-${corner}`);
};

// ─── Measurement cursors (time-series panels) ─────────────────

proto._defaultCursors = function() {
    return { enabled: false, a: null, b: null, traceA: null, traceB: null, showSecant: false };
};

// ---- Cursor views ---------------------------------------------------------
// The measurement-cursor machinery runs per "view": a small descriptor that
// names which plotly div and which cursor-state object to operate on. The
// timeseries mode has one view ('main'). The FFT mode has two: 'main' (the
// FFT time pane — plot.div, identical semantics to timeseries) and
// 'spectrum' (plot.fftDiv, fed by the computed spectra; x is frequency,
// 1/Δx is a period, and the secant/slope have no meaning there).

proto._plotSupportsCursors = function(plot) {
    return plot?.mode === 'timeseries' || plot?.mode === 'fft'
        || plot?.mode === 'histogram' || plot?.mode === 'heatmap' || plot?.mode === 'temporal-profile'
        || plot?.mode === 'integral' || plot?.mode === 'curve-fit' || plot?.mode === 'trend';
};

// True while ANY cursor window is open. FFT has two (time + spectrum); the A|B
// button reflects this, so it reads "on" until both are closed, and one press
// then closes whatever remains before the next press reopens both.
proto._anyCursorEnabled = function(plot) {
    if (!plot) return false;
    if (plot.cursors?.enabled) return true;
    return plot.mode === 'fft' && !!plot.cursorsSpectrum?.enabled;
};

proto._cursorViews = function(panelId, plot) {
    if (!plot?.div || !this._plotSupportsCursors(plot)) return [];
    const main = { id: 'main', panelId, plot, isSpectrum: false };
    if (plot.mode !== 'fft') return [main];
    return plot.fftDiv ? [main, { id: 'spectrum', panelId, plot, isSpectrum: true }] : [main];
};

proto._viewDiv = function(view) {
    return view.isSpectrum ? view.plot.fftDiv : view.plot.div;
};

proto._viewCursors = function(view) {
    const plot = view.plot;
    if (view.isSpectrum) {
        if (!plot.cursorsSpectrum) plot.cursorsSpectrum = this._defaultCursors();
        return plot.cursorsSpectrum;
    }
    if (!plot.cursors) plot.cursors = this._defaultCursors();
    return plot.cursors;
};

// The spectrum series backing a trace: the computed spectrum whose plotly
// name matches the trace (plot._fftSpectra is rebuilt on every recompute).
proto._fftSpectrumSeriesForTrace = function(plot, trace) {
    if (!trace) return null;
    const name = this._traceName(trace.varName, trace.fileId);
    const spectrum = (plot._fftSpectra || []).find(s => s.name === name);
    if (!spectrum?.x?.length || !spectrum?.y?.length) return null;
    return { times: spectrum.x, values: spectrum.y };
};

// The series a cursor at x reads. On a lazy file, the file's rows around x
// (cursor-lazy-methods.js): `which` names the cursor, whose rows are then
// asked for if they are not here yet (the drawn curve, provisional, till then).
proto._cursorSeriesForTrace = function(view, trace, x = NaN, which = null) {
    if (view.isSpectrum) return this._fftSpectrumSeriesForTrace(view.plot, trace);
    if (this._isLazyCursorTrace?.(view, trace)) return this._lazyCursorSeries(view, trace, x, which);
    return this._traceInterpolationSeries(view.plot, trace);
};

proto._cursorInterpolationMode = function(view, trace) {
    return view.isSpectrum ? 'linear' : this._traceInterpolationMode(trace);
};

proto._toggleCursors = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || !plot.div || !this._plotSupportsCursors(plot)) return;
    // Merge with the defaults so cursors restored from older sessions gain
    // any newly added fields.
    plot.cursors = { ...this._defaultCursors(), ...(plot.cursors || {}) };
    plot.cursorsSpectrum = { ...this._defaultCursors(), ...(plot.cursorsSpectrum || {}) };
    // Any open window means the press closes everything first; only from the
    // fully-closed state does a press reopen all views.
    const enabled = !this._anyCursorEnabled(plot);
    for (const view of this._cursorViews(panelId, plot)) {
        this._viewCursors(view).enabled = enabled;
    }
    if (enabled) {
        for (const view of this._cursorViews(panelId, plot)) {
            this._pickCursorTracesInView(view);
            this._initializeCursorPositionsInView(view);
        }
        this._installCursorHandlers(panelId, plot);
        this._syncCursorDisplay(panelId, plot);
        this._refreshActionBtns(panelId);
    } else {
        document.body.classList.remove('cursor-dragging', 'cursor-box-dragging');
        for (const view of this._cursorViews(panelId, plot)) {
            const div = this._viewDiv(view);
            if (div) div.style.cursor = '';
            this._hideCursorOverlay(view);
        }
        plot.div.closest('.layout-panel')?.classList.remove('cursor-near');
        this._hideCursorBox(plot.div.closest('.layout-panel'));
        this._refreshActionBtns(panelId);
    }
};

// Close a single cursor window (the X on its box). In FFT the other window
// stays open; the A|B button reflects _anyCursorEnabled, so it only switches
// off once every window is closed.
proto._closeCursorView = function(panelId, plot, view) {
    if (!plot || !view) return;
    this._viewCursors(view).enabled = false;
    const div = this._viewDiv(view);
    if (div) div.style.cursor = '';
    this._hideCursorOverlay(view);
    const panelEl = plot.div?.closest('.layout-panel');
    this._hideCursorViewBox(panelEl, view.id);
    // When nothing is left open, drop the shared drag/hover affordances too.
    if (!this._anyCursorEnabled(plot)) {
        document.body.classList.remove('cursor-dragging', 'cursor-box-dragging');
        panelEl?.classList.remove('cursor-near');
    }
    this._refreshActionBtns(panelId);
};

// Turning cursors on: A and B read traces that have data in the current view.
// With one variable continued across several files (one trace per file), the
// first ones in the legend are usually files that are not on screen, and the
// cursors would be clamped to their time span, off-screen (#176). A remembered
// choice that is still in view is kept.
proto._pickCursorTracesInView = function(view) {
    if (view.isSpectrum) return;
    const range = this._axisDataRange(this._viewDiv(view)?._fullLayout?.xaxis);
    if (!range) return;
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    const inView = (view.plot.traces || []).filter(t => {
        if (t.visible === false || t.visible === 'legendonly') return false;
        const bounds = this._cursorTraceBounds(view, t);
        return !!bounds && bounds.start <= hi && bounds.end >= lo;
    });
    if (!inView.length) return;
    const cursors = this._viewCursors(view);
    const ref = t => ({ fileId: t.fileId, varName: t.varName });
    const shown = choice => !!choice && inView.some(t => this._sameCursorTrace(t, choice));
    if (!shown(cursors.traceA)) cursors.traceA = ref(inView[0]);
    if (!shown(cursors.traceB)) {
        cursors.traceB = ref(inView.find(t => !this._sameCursorTrace(t, cursors.traceA)) || inView[0]);
    }
};

proto._ensureCursorPositions = function(view) {
    this._ensureCursorPosition(view, 'a', 0.25);
    this._ensureCursorPosition(view, 'b', 0.75);
};

proto._initializeCursorPositionsInView = function(view) {
    this._initializeCursorPositionInView(view, 'a', 0.25);
    this._initializeCursorPositionInView(view, 'b', 0.75);
};

proto._cursorTraceBounds = function(view, trace) {
    if (!trace) return null;
    let times;
    if (view.isSpectrum) {
        // The whole spectrum, not the windowed slice that happens to be drawn.
        const full = this._fftSpectrumCursorBounds?.(view.plot, trace);
        if (full) return full;
        times = this._fftSpectrumSeriesForTrace(view.plot, trace)?.times;
    } else {
        // A lazy file reaches as far as its rows do, not as far as the
        // overview in memory happens to.
        const extent = this._isLazyCursorTrace?.(view, trace) ? this._lazyCursorExtent?.(view, trace) : null;
        times = extent?.length === 2 && extent.every(Number.isFinite)
            ? extent
            : this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    }
    if (!times?.length) return null;
    const start = Number(times[0]);
    const end = Number(times[times.length - 1]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return start <= end ? { start, end } : { start: end, end: start };
};

proto._cursorViewBounds = function(view, trace) {
    const traceBounds = this._cursorTraceBounds(view, trace);
    if (!traceBounds) return null;
    const range = this._axisDataRange(this._viewDiv(view)?._fullLayout?.xaxis);
    const range0 = this._coerceAxisValue(range?.[0]);
    const range1 = this._coerceAxisValue(range?.[1]);
    const viewStart = Number.isFinite(range0) ? range0 : traceBounds.start;
    const viewEnd = Number.isFinite(range1) ? range1 : traceBounds.end;
    const overlapStart = Math.max(traceBounds.start, Math.min(viewStart, viewEnd));
    const overlapEnd = Math.min(traceBounds.end, Math.max(viewStart, viewEnd));
    if (Number.isFinite(overlapStart) && Number.isFinite(overlapEnd) && overlapStart <= overlapEnd) {
        return { start: overlapStart, end: overlapEnd };
    }
    return traceBounds;
};

proto._coerceAxisValue = function(value) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const text = String(value).trim();
    const floatingIso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?$/);
    if (floatingIso) {
        const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '0'] = floatingIso;
        const msPart = Number(String(fraction).padEnd(3, '0').slice(0, 3));
        return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), msPart);
    }
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : NaN;
};

proto._xAxisRangeLock = function(plot) {
    const range = plot?.div?._fullLayout?.xaxis?.range || plot?.div?.layout?.xaxis?.range;
    if (!Array.isArray(range) || range.length < 2) return {};
    return {
        'xaxis.autorange': false,
        'xaxis.range': [range[0], range[1]],
    };
};

proto._clampCursorX = function(view, which, x) {
    if (!Number.isFinite(x)) return x;
    const trace = this._resolveCursorTrace(view, which);
    const bounds = this._cursorTraceBounds(view, trace);
    if (!bounds) return x;
    return Math.max(bounds.start, Math.min(bounds.end, x));
};

proto._ensureCursorPosition = function(view, which, fraction) {
    const cursors = this._viewCursors(view);
    const trace = this._resolveCursorTrace(view, which);
    const bounds = this._cursorViewBounds(view, trace);
    if (!bounds) return;
    const span = bounds.end - bounds.start;
    const target = bounds.start + (span || 0) * fraction;
    cursors[which] = Number.isFinite(cursors[which])
        ? this._clampCursorX(view, which, cursors[which])
        : this._clampCursorX(view, which, target);
};

proto._initializeCursorPositionInView = function(view, which, fraction) {
    const cursors = this._viewCursors(view);
    const trace = this._resolveCursorTrace(view, which);
    const bounds = this._cursorViewBounds(view, trace);
    if (!bounds) return;
    const span = bounds.end - bounds.start;
    cursors[which] = this._clampCursorX(view, which, bounds.start + (span || 0) * fraction);
};

proto._resolveCursorTrace = function(view, which) {
    const plot = view.plot;
    if (!plot?.traces?.length) return null;
    const cursors = this._viewCursors(view);
    // A cursor measures a curve; a state band is read in its own row.
    const visibleTraces = plot.traces.filter(t => t.visible !== false && t.visible !== 'legendonly'
        && !this._isStateBandTrace?.(t));
    if (!visibleTraces.length) return null;
    const key = which === 'b' ? 'traceB' : 'traceA';
    if (!cursors[key] && cursors.trace) {
        cursors[key] = cursors.trace;
    }
    const preferred = cursors[key];
    if (preferred) {
        const found = visibleTraces.find(t => t.fileId === preferred.fileId && t.varName === preferred.varName);
        if (found) return found;
    }
    const fallback = which === 'b'
        ? (visibleTraces[1] || visibleTraces[0])
        : visibleTraces[0];
    if (fallback) cursors[key] = { fileId: fallback.fileId, varName: fallback.varName };
    return fallback;
};

proto._sameCursorTrace = function(traceA, traceB) {
    return !!(traceA && traceB && traceA.fileId === traceB.fileId && traceA.varName === traceB.varName);
};

/**
 * Pick the (times, values) arrays the cursor should interpolate over.
 *
 * For DuckDB-lazy-backed files the variable's source `.data` is only a
 * coarse overview (≈ 10 k pts), but Plotly is rendering whatever the most
 * recent lazy refresh streamed in (≈ 4 k pts inside the current viewport).
 * Reading from the overview gives a marker that no longer follows the
 * curve when the user zooms in. So we prefer the rendered trace data
 * (`plot.div.data[i]`) when lazy mode is active.
 *
 * For eager files the source `.data` already has full resolution and the
 * existing min-max-bucket visual downsampler preserves spikes, so we keep
 * the original behavior — interpolating over the source is more accurate
 * between visible samples.
 */
proto._traceInterpolationSeries = function(plot, trace) {
    if (!trace) return null;
    const lazy = !!this.files.get(trace.fileId)?.data?._duckdb;
    if (lazy && plot?.div?.data) {
        const idx = plot.traces.indexOf(trace);
        const rendered = idx >= 0 ? plot.div.data[idx] : null;
        const rx = rendered?.x;
        const ry = rendered?.y;
        if (rx && ry && rx.length === ry.length && rx.length > 0) {
            const times = this._cursorNumericTimes(rx);
            if (times?.length === ry.length) return { times, values: ry };
        }
    }
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    if (!times?.length || !values?.length) return null;
    return { times, values };
};

proto._cursorNumericTimes = function(values) {
    if (!values?.length) return values;
    let allNumeric = true;
    for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(Number(values[i]))) {
            allNumeric = false;
            break;
        }
    }
    if (allNumeric) return values;
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) {
        out[i] = this._coerceAxisValue(values[i]);
    }
    return out;
};

proto._traceInterpolationMode = function(trace) {
    if (!trace) return 'linear';
    // A per-trace line-shape override (legend menu) must drive the cursor
    // interpolation too, so the A|B intersection dot lands on the drawn step
    // ('hv' holds the left value, exactly what 'step' interpolation returns)
    // instead of floating on a linear chord.
    if (trace.lineShape) return trace.lineShape === 'hv' ? 'step' : 'linear';
    // Otherwise the variable decides, by the same rule the drawing uses: a
    // time-axis sample index is drawn as stairs too, not only a boolean, and
    // the cursor used to read it on a linear chord across the step.
    const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
    return this._variableDefaultsToStairs(variable) ? 'step' : 'linear';
};

proto._findNextExtremum = function(times, values, fromX, type, direction = 'next') {
    const n = Math.min(times?.length || 0, values?.length || 0);
    if (n < 3) return NaN;
    const plateauAt = (i) => {
        const v = values[i];
        if (!Number.isFinite(v)) return null;
        let left = i;
        let right = i;
        while (left > 0 && values[left - 1] === v) left--;
        while (right < n - 1 && values[right + 1] === v) right++;
        if (left === 0 || right === n - 1) return null;
        const before = values[left - 1];
        const after = values[right + 1];
        if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
        if (type === 'max' && v > before && v > after) return { left, right };
        if (type === 'min' && v < before && v < after) return { left, right };
        return null;
    };
    if (direction === 'prev') {
        let i = n - 2;
        while (i >= 1 && times[i] >= fromX) i--;
        while (i >= 1) {
            const plateau = plateauAt(i);
            if (plateau) {
                if (times[plateau.right] < fromX) return times[plateau.right];
                i = plateau.left - 1;
                continue;
            }
            i--;
        }
        return NaN;
    }
    let i = 0;
    while (i < n && times[i] <= fromX) i++;
    if (i < 1) i = 1;
    while (i < n - 1) {
        const plateau = plateauAt(i);
        if (plateau) {
            if (times[plateau.left] > fromX) return times[plateau.left];
            i = plateau.right + 1;
            continue;
        }
        i++;
    }
    return NaN;
};

proto._findNextZeroCrossing = function(times, values, fromX, mode, direction = 'next') {
    const n = Math.min(times?.length || 0, values?.length || 0);
    if (n < 2) return NaN;
    const segmentCrossing = (i) => {
        const v0 = values[i - 1], v1 = values[i];
        const t0 = times[i - 1],  t1 = times[i];
        if (!Number.isFinite(v0) || !Number.isFinite(v1)) return NaN;
        if (!Number.isFinite(t0) || !Number.isFinite(t1)) return NaN;
        if (mode === 'step') {
            return Math.sign(v0) !== Math.sign(v1) ? t1 : NaN;
        }
        if (v1 === 0) return t1;
        if (v0 === 0) return t0;
        if ((v0 < 0 && v1 > 0) || (v0 > 0 && v1 < 0)) {
            return t0 + (-v0) * (t1 - t0) / (v1 - v0);
        }
        return NaN;
    };
    if (direction === 'prev') {
        for (let i = n - 1; i >= 1; i--) {
            const tCross = segmentCrossing(i);
            if (Number.isFinite(tCross) && tCross < fromX) return tCross;
        }
        return NaN;
    }
    for (let i = 1; i < n; i++) {
        const tCross = segmentCrossing(i);
        if (Number.isFinite(tCross) && tCross > fromX) return tCross;
    }
    return NaN;
};

proto._findNextSampleValue = function(times, fromX, direction = 'next') {
    const n = times?.length || 0;
    if (n < 1 || !Number.isFinite(fromX)) return NaN;
    if (direction === 'prev') {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (times[mid] < fromX) lo = mid + 1;
            else hi = mid;
        }
        for (let i = lo - 1; i >= 0; i--) {
            if (Number.isFinite(times[i]) && times[i] < fromX) return times[i];
        }
        return NaN;
    }
    let lo = 0;
    let hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= fromX) lo = mid + 1;
        else hi = mid;
    }
    for (let i = lo; i < n; i++) {
        if (Number.isFinite(times[i]) && times[i] > fromX) return times[i];
    }
    return NaN;
};

proto._findCursorTargetInSeries = function(trace, target, times, values, fromX, direction = 'next') {
    if (target === 'max' || target === 'min') {
        return this._findNextExtremum(times, values, fromX, target, direction);
    }
    if (target === 'sample') {
        return this._findNextSampleValue(times, fromX, direction);
    }
    if (target === 'zero') {
        return this._findNextZeroCrossing(times, values, fromX, this._traceInterpolationMode(trace), direction);
    }
    return NaN;
};

// The next (previous) max, min, zero crossing or sample of a lazy trace,
// searched in the file's rows from the cursor on, a window at a time. The
// rows are transformed as the panel's are (gain, offset, sign, time shift,
// show-as, crop), so the jump lands where it does in memory.
proto._findLazyCursorTarget = async function(fileData, trace, cursorX, target, direction = 'next') {
    const source = fileData?._duckdb?.source;
    if (!source?.fetchSourceWindow) return NaN;

    if (typeof source.cancelActiveQuery === 'function') {
        try { await source.cancelActiveQuery(); } catch (_) { /* ignore */ }
    }

    const fileId = trace.fileId;
    const timeVar = this._getTimeVar(fileId);
    const transformActive = this._isFileTransformActive(this._fileTransform(fileId))
        || !!this.isVariableSignInverted?.(fileId, trace.varName);
    const generated = !!fileData._duckdb.generatedTime;
    const toDisplay = (chunk) => {
        if (!transformActive) return chunk;
        const transformed = this._transformFetchedPhaseTrajectory(
            fileId, chunk.times, generated ? chunk.times : null, new Map([[trace.varName, chunk.values]]), [trace.varName],
        );
        return { times: transformed.time, values: transformed.valuesByVar.get(trace.varName) };
    };
    const startSource = transformActive
        ? this._sourceRangeForDisplayRange(fileId, [cursorX, cursorX], timeVar)?.[0]
        : cursorX;
    if (!Number.isFinite(startSource)) return NaN;

    const isSample = target === 'sample';
    const maxRows = isSample ? 2048 : 200000;
    const contextRows = isSample ? 8 : 64;
    const maxAttempts = isSample ? 1 : 8;
    let probe = startSource;
    let displayProbe = cursorX;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const chunk = await source.fetchSourceWindow(
            fileData, trace.varName, probe, direction, maxRows, contextRows,
        );
        const rawTimes = chunk?.times;
        if (!rawTimes?.length) break;
        const { times, values } = toDisplay(chunk);
        // Rows the transform cannot place (a date-time column shown as a
        // row index has no row number here): the caller reads the overview.
        if (!times?.length && attempt === 0) throw Object.assign(new Error('rows not placeable'), { reason: 'noDisplayRows' });

        if (times?.length) {
            const found = this._findCursorTargetInSeries(trace, target, times, values, displayProbe, direction);
            if (Number.isFinite(found) && (direction === 'prev' ? found < cursorX : found > cursorX)) {
                return found;
            }
        }

        // The next window starts at this one's far end (in the file's time),
        // and the search there from that row's place on the panel.
        let edge = -1;
        if (direction === 'prev') {
            for (let i = 0; i < rawTimes.length; i++) if (Number.isFinite(rawTimes[i])) { edge = i; break; }
            if (edge < 0 || rawTimes[edge] >= probe) break;
        } else {
            for (let i = rawTimes.length - 1; i >= 0; i--) if (Number.isFinite(rawTimes[i])) { edge = i; break; }
            if (edge < 0 || rawTimes[edge] <= probe) break;
        }
        probe = rawTimes[edge];
        if (transformActive) {
            const edgeDisplay = toDisplay({ times: Float64Array.of(probe), values: Float64Array.of(0) }).times?.[0];
            if (!Number.isFinite(edgeDisplay)) break; // past the crop
            displayProbe = edgeDisplay;
        } else {
            displayProbe = probe;
        }
    }

    return NaN;
};

proto._jumpCursorTo = async function(view, which, target, direction = 'next') {
    const { panelId, plot } = view;
    const cursors = this._viewCursors(view);
    if (!cursors.enabled) return;
    const trace = this._resolveCursorTrace(view, which);
    if (!trace) return;
    const cursorX = cursors[which];
    if (!Number.isFinite(cursorX)) return;

    if (view.isSpectrum) {
        const series = this._fftSpectrumSeriesForTrace(plot, trace);
        const nextX = this._findCursorTargetInSeries(trace, target, series?.times, series?.values, cursorX, direction);
        if (!Number.isFinite(nextX)) return;
        cursors[which] = nextX;
        this._syncCursorDisplay(panelId, plot);
        return;
    }

    let times = null;
    let values = null;

    // Lazy-backed file: the overview in `variable.data` is too sparse for
    // these jumps ("next sample" would skip ~150 real samples), and so is the
    // curve as drawn when zoomed out. Pull windows of the file's rows from
    // DuckDB instead, transformed as the panel's are, and run the same JS
    // detectors on them.
    const fileData = this.files.get(trace.fileId)?.data;
    const lazyMeta = fileData?._duckdb;
    if (lazyMeta?.source?.fetchSourceWindow) {
        try {
            const lazyNextX = await this._findLazyCursorTarget(fileData, trace, cursorX, target, direction);
            if (Number.isFinite(lazyNextX)) {
                cursors[which] = lazyNextX;
                this._syncCursorDisplay(panelId, plot);
            }
            // None in the file: no jump, as in memory (the overview would
            // offer one that is not there).
            return;
        } catch (err) {
            if (err?.reason !== 'noDisplayRows') console.warn('[duckdb] cursor jump query failed; falling back to overview:', err?.message || err);
        }
    }

    if (!times) {
        times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        values = this._getTransformedVariableData(trace.fileId, trace.varName);
    }

    let nextX = NaN;
    nextX = this._findCursorTargetInSeries(trace, target, times, values, cursorX, direction);
    if (!Number.isFinite(nextX)) return;
    cursors[which] = nextX;
    this._syncCursorDisplay(panelId, plot);
};

proto._panelGuideShapes = function(plot, extra = []) {
    return extra;
};

// An analysis can hide its time pane; the cursors of that pane go with it.
proto._cursorTimePaneHidden = function(plot) {
    return (plot?.mode === 'fft' && plot.fft?.timeSeriesHidden === true)
        || (plot?.mode === 'histogram' && plot.histogram?.timeSeriesHidden === true)
        || (plot?.mode === 'heatmap' && plot.heatmap?.timeSeriesHidden === true)
        || (plot?.mode === 'temporal-profile' && plot.temporalProfile?.timeSeriesHidden === true)
        || (plot?.mode === 'integral' && plot.integral?.timeSeriesHidden === true);
};

proto._syncCursorDisplay = function(panelId, plot, options = {}) {
    if (!plot?.div || !this._plotSupportsCursors(plot)) return;
    const panelEl = plot.div.closest('.layout-panel');
    const timeSeriesHidden = this._cursorTimePaneHidden(plot);
    for (const view of this._cursorViews(panelId, plot)) {
        if (timeSeriesHidden && !view.isSpectrum) {
            this._hideCursorOverlay(view);
            this._hideCursorViewBox(panelEl, view.id);
            continue;
        }
        const cursors = this._viewCursors(view);
        if (cursors.enabled) {
            this._ensureCursorPositions(view);
            this._renderCursorViewOverlay(view, options);
        } else {
            this._hideCursorOverlay(view);
        }
        this._updateCursorBox(view);
    }
};

proto._cursorOverlayGeometry = function(view, trace, x, options = {}) {
    const div = this._viewDiv(view);
    if (!div || !trace || !Number.isFinite(x)) return null;
    const fl = div._fullLayout;
    const xa = fl?.xaxis;
    const yaPrimary = fl?.yaxis;
    if (!xa?.range || !yaPrimary?.range || !xa._length || !yaPrimary._length) return null;
    // Map the y-value through the axis the trace actually lives on. A trace on the
    // secondary axis (Y2) has its own range, so mapping it against Y1 would place
    // the dot off the curve (it would follow the Y1 scale). For an overlaying Y2
    // the plot-area offset/length match Y1; only the range differs.
    const yAxisKey = this._traceYAxis(trace, view.plot);
    const ya = (yAxisKey === 'y2' && fl.yaxis2?.range && fl.yaxis2._length)
        ? fl.yaxis2
        : yaPrimary;

    const range = Array.isArray(options.range) && options.range.length >= 2
        ? options.range
        : xa.range;
    const x0 = this._coerceAxisValue(range[0]);
    const x1 = this._coerceAxisValue(range[1]);
    const rx = x1 - x0;
    if (!Number.isFinite(x0) || !Number.isFinite(x1) || rx === 0) return null;

    let y = NaN;
    if (!options.lightweight) {
        const series = this._cursorSeriesForTrace(view, trace, x);
        y = series
            ? this._interpolateAt(series.times, series.values, x, this._cursorInterpolationMode(view, trace))
            : NaN;
    }
    const left = this._axisPixelForValue(xa, x, Array.isArray(options.range) ? range : null);
    const leftAxis = xa._offset || 0;
    const rightAxis = leftAxis + xa._length;
    const topAxis = ya._offset || 0;
    const bottomAxis = topAxis + ya._length;
    const top = this._axisPixelForYValue(ya, y);

    return { left, leftAxis, rightAxis, top, topAxis, bottomAxis, y };
};

proto._cursorSecantClip = function(gA, gB) {
    const x1 = Number(gA?.left);
    const y1 = Number(gA?.top);
    const x2 = Number(gB?.left);
    const y2 = Number(gB?.top);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;

    const left = Math.max(Number(gA.leftAxis), Number(gB.leftAxis));
    const right = Math.min(Number(gA.rightAxis), Number(gB.rightAxis));
    const top = Math.max(Number(gA.topAxis), Number(gB.topAxis));
    const bottom = Math.min(Number(gA.bottomAxis), Number(gB.bottomAxis));
    if (![left, right, top, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;

    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return null;

    const points = [];
    const eps = 0.5;
    const push = (x, y) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < left - eps || x > right + eps || y < top - eps || y > bottom + eps) return;
        const clamped = {
            x: Math.max(left, Math.min(right, x)),
            y: Math.max(top, Math.min(bottom, y)),
        };
        if (!points.some(p => Math.abs(p.x - clamped.x) < eps && Math.abs(p.y - clamped.y) < eps)) {
            points.push(clamped);
        }
    };

    if (Math.abs(dx) < 1e-9) {
        push(x1, top);
        push(x1, bottom);
    } else {
        for (const x of [left, right]) {
            const t = (x - x1) / dx;
            push(x, y1 + t * dy);
        }
    }

    if (Math.abs(dy) < 1e-9) {
        push(left, y1);
        push(right, y1);
    } else {
        for (const y of [top, bottom]) {
            const t = (y - y1) / dy;
            push(x1 + t * dx, y);
        }
    }

    if (points.length < 2) return null;
    let best = [points[0], points[1]];
    let bestDist = -1;
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const dist = (points[i].x - points[j].x) ** 2 + (points[i].y - points[j].y) ** 2;
            if (dist > bestDist) {
                bestDist = dist;
                best = [points[i], points[j]];
            }
        }
    }
    return { x1: best[0].x, y1: best[0].y, x2: best[1].x, y2: best[1].y };
};

proto._svgNumber = function(value) {
    return Number(value).toFixed(2).replace(/\.?0+$/, '');
};

// Compatibility wrapper: external callers hold a plot; render every view.
proto._renderCursorOverlay = function(plot, options = {}) {
    for (const view of this._cursorViews(null, plot)) {
        if (!this._viewCursors(view).enabled) continue;
        // options.range comes from timeseries relayout events and only makes
        // sense for the main view's x axis.
        this._renderCursorViewOverlay(view, view.isSpectrum ? { lightweight: options.lightweight, force: options.force } : options);
    }
};

proto._renderCursorViewOverlay = function(view, options = {}) {
    const plot = view.plot;
    const div = this._viewDiv(view);
    const cursors = this._viewCursors(view);
    if (!div || !cursors.enabled) return;
    if (plot._cursorBoxZoomActive && !options.force) {
        return;
    }
    let overlay = div.querySelector('.cursor-plot-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'cursor-plot-overlay';
        div.appendChild(overlay);
    }

    const traceA = this._resolveCursorTrace(view, 'a');
    const traceB = this._resolveCursorTrace(view, 'b');
    const items = [
        { key: 'a', trace: traceA, x: cursors.a, color: traceA?.color || '#ff9800', dash: false },
        { key: 'b', trace: traceB, x: cursors.b, color: traceB?.color || '#2196f3', dash: this._sameCursorTrace(traceA, traceB) },
    ];
    const parts = [];
    const dots = [];
    const geometries = {};
    // Every cursor's pixel, on screen or not: the phone layout's tabs say
    // where an off-screen one went.
    const pixels = {};
    const dotHeights = {};
    let frame = null;
    for (const item of items) {
        const g = this._cursorOverlayGeometry(view, item.trace, item.x, options);
        if (!g) continue;
        pixels[item.key] = g.left;
        frame = g;
        if (g.left < g.leftAxis || g.left > g.rightAxis) continue;
        geometries[item.key] = g;
        const lineStyle = [
            `left:${g.left}px`,
            `top:${g.topAxis}px`,
            `height:${Math.max(0, g.bottomAxis - g.topAxis)}px`,
            `border-left-color:${item.color}`,
            item.dash ? 'border-left-style:dashed' : '',
        ].filter(Boolean).join(';');
        parts.push(`<div class="cursor-overlay-line cursor-overlay-line-${item.key}" style="${lineStyle}"></div>`);
        if (!options.lightweight && Number.isFinite(g.top) && g.top >= g.topAxis && g.top <= g.bottomAxis) {
            dotHeights[item.key] = g.top;
            dots.push(`<div class="cursor-overlay-dot cursor-overlay-dot-${item.key}" style="left:${g.left}px;top:${g.top}px;background:${item.color};border-color:${item.color}"></div>`);
        }
    }
    if (!options.lightweight && !view.isSpectrum && cursors.showSecant && geometries.a && geometries.b) {
        const secant = this._cursorSecantClip(geometries.a, geometries.b);
        if (secant) {
            const color = this._escapeHTML(traceA?.color || traceB?.color || '#555555');
            parts.unshift(
                `<svg class="cursor-secant-svg" aria-hidden="true" focusable="false">`
                + `<line class="cursor-secant-line" x1="${this._svgNumber(secant.x1)}" y1="${this._svgNumber(secant.y1)}" x2="${this._svgNumber(secant.x2)}" y2="${this._svgNumber(secant.y2)}" stroke="${color}"></line>`
                + `</svg>`
            );
        }
    }
    // The dots last: a tab at the foot of a line must not hide the value it
    // reads when the curve runs low.
    parts.push(...this._cursorHandlesHTML(view, div, frame, pixels, dotHeights, items), ...dots);
    overlay.innerHTML = parts.join('');
    overlay.style.display = parts.length ? 'block' : 'none';
};

// The phone layout's A and B tabs (utils/cursor-handles.js): drawn with the
// lines, and remembered on the pane so a touch can be tested against them.
proto._cursorHandlesHTML = function(view, div, frame, pixels, dotHeights, items) {
    div._cursorHandles = [];
    if (!this.compactLayout || !frame) return [];
    const handles = cursorHandleLayout({
        left: frame.leftAxis,
        right: frame.rightAxis,
        top: frame.topAxis,
        bottom: frame.bottomAxis,
        a: pixels.a,
        b: pixels.b,
        dotA: dotHeights.a,
        dotB: dotHeights.b,
    });
    div._cursorHandles = handles;
    return handles.map(handle => {
        const item = items.find(candidate => candidate.key === handle.which);
        const letter = handle.which.toUpperCase();
        const label = handle.side === 'left' ? `\u2039${letter}` : handle.side === 'right' ? `${letter}\u203a` : letter;
        const color = this._escapeHTML(item?.color || '#888888');
        const edge = handle.side ? ` is-edge is-${handle.side}` : '';
        return `<div class="cursor-overlay-handle cursor-overlay-handle-${handle.which}${edge}" data-cursor="${handle.which}" style="left:${this._svgNumber(handle.x)}px;top:${this._svgNumber(handle.y)}px;--cursor-color:${color}">${label}</div>`;
    });
};

proto._hideCursorOverlay = function(view) {
    const div = this._viewDiv(view);
    if (div) div._cursorHandles = [];
    const overlay = div?.querySelector('.cursor-plot-overlay');
    if (overlay) {
        overlay.style.display = 'none';
        overlay.innerHTML = '';
    }
};

proto._beginCursorBoxZoomSuppress = function(panelId, plot) {
    if (!plot?.div || plot._cursorBoxZoomActive) return;
    plot._cursorBoxZoomActive = true;
    this._suppressLiveRelayout(plot, 2000);
    const release = () => {
        document.removeEventListener('mouseup', release, true);
        document.removeEventListener('keydown', cancel, true);
        window.setTimeout(() => {
            plot._cursorBoxZoomActive = false;
            plot._suppressLiveRelayoutUntil = 0;
            if (plot?.cursors?.enabled) this._syncCursorDisplay(panelId, plot);
        }, 0);
    };
    const cancel = (event) => {
        if (event.key !== 'Escape') return;
        release();
    };
    document.addEventListener('mouseup', release, true);
    document.addEventListener('keydown', cancel, true);
};

proto._eventInsidePlotArea = function(div, event) {
    const fl = div?._fullLayout;
    const xa = fl?.xaxis;
    const ya = fl?.yaxis;
    if (!xa || !ya || !xa._length || !ya._length) return false;
    const rect = div.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const left = xa._offset || 0;
    const right = left + xa._length;
    const top = ya._offset || 0;
    const bottom = top + ya._length;
    return x >= left && x <= right && y >= top && y <= bottom;
};

proto._cursorPairSlideDelta = function(view, startA, startB, delta) {
    if (!Number.isFinite(delta)) return 0;
    let minDelta = -Infinity;
    let maxDelta = Infinity;
    for (const which of ['a', 'b']) {
        const start = which === 'a' ? startA : startB;
        if (!Number.isFinite(start)) continue;
        const trace = this._resolveCursorTrace(view, which);
        const bounds = this._cursorTraceBounds(view, trace);
        if (!bounds) continue;
        minDelta = Math.max(minDelta, bounds.start - start);
        maxDelta = Math.min(maxDelta, bounds.end - start);
    }
    if (minDelta > maxDelta) return 0;
    if (Number.isFinite(minDelta)) delta = Math.max(delta, minDelta);
    if (Number.isFinite(maxDelta)) delta = Math.min(delta, maxDelta);
    return delta;
};

// Two-finger trackpad pan on 2D cartesian plots.
//
// Plotly only maps the wheel to zoom (via deltaY), so a horizontal swipe does
// nothing today. This adds an ADDITIVE gesture: a swipe that STARTS
// horizontally latches into "pan" for the whole gesture — panning by both
// deltaX and deltaY — so "sideways then up" pans in 2D. A gesture that starts
// vertically (or a pinch, ctrlKey) is left untouched so Plotly's zoom keeps
// working exactly as before. 3D scenes are never wired up.
proto._installWheelPan = function(panelId, plot, div, options = {}) {
    if (!div || div._wheelPanBound) return;
    div._wheelPanBound = true;

    // A single idle timer defines the gesture: while it is alive the latched
    // mode never changes. Windows locks the scroll axis per physical touch,
    // so a horizontal-started gesture never delivers deltaY — to pan
    // vertically the user must lift and re-place their fingers, which starts
    // a fresh (Y-locked) gesture. This window keeps the pan latch alive long
    // enough to bridge that lift-and-replace before it reverts to
    // "vertical two-finger = zoom". The OS also fires inertia events, so a
    // plain pan glides to a stop on its own.
    const END_MS = 800;
    // The data refresh (new points at the right resolution for the new
    // window) fires this soon after movement stops — decoupled from the long
    // pan-mode latch, so points do not appear only when the latch expires.
    const SETTLE_MS = 150;
    const state = { mode: null, raf: 0, endTimer: 0, settleTimer: 0, base: null, pendingDX: 0, pendingDY: 0, latestXRange: null, active: false, activeTimer: 0 };

    // Zoom stays Plotly's, so a mode that has to react to the whole wheel
    // gesture cannot hook the pan latch alone — the state animation pauses
    // playback and gives up its dynamic zoom for a zoom just as much as for a
    // pan. This fires once per burst of wheel activity, whichever it turns out
    // to be, and closes it on the same idle gap that ends a pan.
    const hasGestureHooks = !!(options.onGestureStart || options.onGestureEnd);
    const noteWheelActivity = () => {
        if (!hasGestureHooks) return;
        if (!state.active) {
            state.active = true;
            options.onGestureStart?.('wheel');
        }
        clearTimeout(state.activeTimer);
        state.activeTimer = setTimeout(() => {
            state.activeTimer = 0;
            state.active = false;
            options.onGestureEnd?.('wheel');
        }, END_MS);
    };

    const deltaScale = (event) => {
        if (event.deltaMode === 1) return 16;   // lines -> px (Firefox)
        if (event.deltaMode === 2) return div.clientHeight || 800; // pages -> px
        return 1;
    };

    const captureBase = () => {
        const fl = div._fullLayout;
        const xa = fl?.xaxis, ya = fl?.yaxis;
        if (!xa || !ya || !xa._length || !ya._length) return null;
        const xNumeric = xa.range.map(v => this._coerceAxisValue(v));
        const yNumeric = ya.range.map(v => Number(v));
        if (!xNumeric.every(Number.isFinite) || !yNumeric.every(Number.isFinite)) return null;
        const y2a = (plot.timeseriesY2Enabled && plot.mode === 'timeseries') ? fl?.yaxis2 : null;
        const y2Numeric = y2a?.range ? y2a.range.map(v => Number(v)) : null;
        return {
            xLen: xa._length,
            yLen: ya._length,
            xSpan: xNumeric[1] - xNumeric[0],
            ySpan: yNumeric[1] - yNumeric[0],
            curX: xNumeric.slice(),
            curY: yNumeric.slice(),
            isDateX: xa.type === 'date',
            y2Len: y2a?._length || null,
            y2Span: y2Numeric ? y2Numeric[1] - y2Numeric[0] : null,
            curY2: y2Numeric ? y2Numeric.slice() : null,
        };
    };

    const flush = () => {
        state.raf = 0;
        const base = state.base;
        if (!base) return;
        // Browser convention: deltaX>0 scrolls right, deltaY>0 scrolls down.
        // Panning follows the revealed direction (scroll right -> later data,
        // scroll up -> higher values), so the view tracks the fingers.
        const dxPx = state.pendingDX;
        const dyPx = state.pendingDY;
        state.pendingDX = 0;
        state.pendingDY = 0;
        const xShift = (dxPx / base.xLen) * base.xSpan;
        const yShift = -(dyPx / base.yLen) * base.ySpan;
        base.curX = [base.curX[0] + xShift, base.curX[1] + xShift];
        base.curY = [base.curY[0] + yShift, base.curY[1] + yShift];
        state.latestXRange = base.isDateX ? base.curX.map(v => new Date(v).toISOString()) : base.curX.slice();
        const update = {
            'xaxis.range': state.latestXRange,
            'yaxis.range': base.curY.slice(),
        };
        if (base.curY2 && base.y2Len && base.y2Span != null) {
            // The secondary Y pans by the same pixel delta as the primary.
            const y2Shift = -(dyPx / base.y2Len) * base.y2Span;
            base.curY2 = [base.curY2[0] + y2Shift, base.curY2[1] + y2Shift];
            update['yaxis2.range'] = base.curY2.slice();
        }
        plot._relayoutLiveOnly = true;
        // Read the Pan/zoom refresh setting live so it applies immediately in
        // whatever analysis mode owns this pane. Responsive re-fits during the
        // drag; Auto/After-pan defer to the settle finalize below. Only the
        // TIME pane (plot.div) may drive this — panning the results pane
        // (spectrum/histogram) carries a FREQUENCY range that must never be fed
        // to the time pane, or its traces empty out.
        if (div === plot.div && (this.relayoutRefreshMode || 'auto') === 'responsive') {
            this._scheduleLivePanRefresh(panelId, plot, state.latestXRange);
        }
        Plotly.relayout(div, update).finally(() => {
            if (plot._relayoutLiveOnly) this._renderCursorOverlay(plot, { range: state.latestXRange, lightweight: true });
        });
    };

    // Redraw at the panned range and let the full relayout settle (lazy
    // refetch, downsample to the new window, axis sync). Owned by the short
    // settle timer so new points show promptly, not at latch expiry.
    const settle = () => {
        state.settleTimer = 0;
        if (!state.latestXRange) return;
        this._clearLivePanRefresh(plot);
        plot._relayoutLiveOnly = false;
        if (typeof options.finalize === 'function') options.finalize(state.latestXRange);
    };

    const endGesture = () => {
        state.endTimer = 0;
        state.mode = null;
        state.base = null;
        // settle() owns the refresh; run any pending one now so nothing is left
        // half-applied if the latch expires first.
        if (state.settleTimer) { clearTimeout(state.settleTimer); settle(); }
        state.latestXRange = null;
    };

    div.addEventListener('wheel', (event) => {
        noteWheelActivity();
        // Only PAN is latched. While the latch is alive a vertical event still
        // pans (bridging the lift-and-replace). Otherwise every event is
        // re-evaluated, so a horizontal swipe starts a pan immediately — even
        // right after a vertical zoom, which is never latched.
        if (state.mode !== 'pan') {
            if (!event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
                state.base = captureBase();
                if (state.base) state.mode = 'pan';
            }
        }
        if (state.mode !== 'pan') {
            // Vertical two-finger wheel/pinch is Plotly zoom. Avoid changing
            // trace data mid-zoom; doing so can fight Plotly's zoom transform.
            if (plot.mode === 'timeseries' || plot.mode === 'fft') {
                this._suppressLiveRelayout(plot);
            }
            return;
        }
        // Refresh both timers on each pan event: the long latch keeps pan mode
        // alive (lift-and-replace bridge), the short one refreshes the points.
        clearTimeout(state.endTimer);
        state.endTimer = setTimeout(endGesture, END_MS);
        clearTimeout(state.settleTimer);
        state.settleTimer = setTimeout(settle, SETTLE_MS);
        // Capture-phase stopPropagation keeps the event from Plotly's inner
        // drag-layer wheel handler; preventDefault stops the page/zoom default.
        event.preventDefault();
        event.stopPropagation();
        const scale = deltaScale(event);
        state.pendingDX += event.deltaX * scale;
        state.pendingDY += event.deltaY * scale;
        if (!state.raf) state.raf = requestAnimationFrame(flush);
    }, { capture: true, passive: false });
};

// Right-button drag pans a Plotly pane by manipulating its axis ranges
// directly — Plotly's own drag only reacts to button 0, so without this a
// right-drag falls through to the native zoom-box and snaps to a strange
// scale on release. Generic over the given `div` (time pane, spectrum,
// histogram, …); the trackpad two-finger pan in _installWheelPan is left
// untouched and both share the same live/finalize contract.
proto._installRightButtonPan = function(panelId, plot, div, options = {}) {
    if (!div || div._rightPanBound) return;
    div._rightPanBound = true;

    div.addEventListener('mousedown', (e) => {
        if (e.button !== 2) return;
        const fl = div._fullLayout;
        const xa = fl?.xaxis, ya = fl?.yaxis;
        if (!xa || !ya || !xa._length || !ya._length) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX, startY = e.clientY;
        const x0 = xa.range.slice(), y0 = ya.range.slice();
        // Secondary Y only exists (and only pans) on the timeseries chart.
        const y2a = (plot.timeseriesY2Enabled && plot.mode === 'timeseries') ? fl?.yaxis2 : null;
        const y20 = y2a?.range ? y2a.range.slice() : null;
        const xNumeric0 = x0.map(value => this._coerceAxisValue(value));
        const yNumeric0 = y0.map(value => Number(value));
        const y2Numeric0 = y20?.map(value => Number(value)) || null;
        if (!xNumeric0.every(Number.isFinite) || !yNumeric0.every(Number.isFinite)) return;
        const xLen = xa._length, yLen = ya._length;
        const isDateXAxis = xa.type === 'date';
        let latestXRange = x0;
        const formatXRange = (range) => isDateXAxis
            ? range.map(value => new Date(value).toISOString())
            : range;
        const onMove = (mv) => {
            const xSpan = xNumeric0[1] - xNumeric0[0];
            const ySpan = yNumeric0[1] - yNumeric0[0];
            const dx = -((mv.clientX - startX) / xLen) * xSpan;
            const dy =  ((mv.clientY - startY) / yLen) * ySpan;
            latestXRange = formatXRange([xNumeric0[0] + dx, xNumeric0[1] + dx]);
            plot._relayoutLiveOnly = true;
            const update = {
                'xaxis.range': latestXRange,
                'yaxis.range': [yNumeric0[0] + dy, yNumeric0[1] + dy],
            };
            if (y2Numeric0?.every(Number.isFinite) && y2a?._length) {
                const y2Span = y2Numeric0[1] - y2Numeric0[0];
                const dy2 = ((mv.clientY - startY) / y2a._length) * y2Span;
                update['yaxis2.range'] = [y2Numeric0[0] + dy2, y2Numeric0[1] + dy2];
            }
            // Only the TIME pane may live re-fit; the results pane carries a
            // frequency range that would empty the time-pane traces.
            if (div === plot.div && (this.relayoutRefreshMode || 'auto') === 'responsive') {
                this._scheduleLivePanRefresh(panelId, plot, latestXRange);
            }
            Plotly.relayout(div, update).finally(() => {
                if (plot._relayoutLiveOnly) this._renderCursorOverlay(plot, { range: latestXRange, lightweight: true });
            });
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            this._clearLivePanRefresh(plot);
            plot._relayoutLiveOnly = false;
            // Mirror the wheel-pan settle: only the caller-supplied finalize
            // commits the pan (e.g. refetch the time pane). Panes without one
            // (spectrum, histogram) keep the range already applied above.
            if (typeof options.finalize === 'function') options.finalize(latestXRange);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }, { capture: true });

    div.addEventListener('contextmenu', (e) => { e.preventDefault(); });
};

// The whole pan gesture set for a panel's own 2D plot:
//   Middle-click: toggle Plotly's native pan dragmode (it only reacts to button 0).
//   Right-drag:   custom pan — same reason, so the axis ranges are moved directly
//                 on mousemove, or Plotly's zoom-box catches the drag instead and
//                 snaps to a strange scale on release.
//   Two-finger:   a horizontal trackpad swipe pans (see _installWheelPan).
// Shared so every mode that owns a 2D plot offers the same gestures. The modes
// that must commit a pan (axis sync, refetch) pass the finalize hooks; a mode
// that has to react to the gesture itself passes onGestureStart/onGestureEnd,
// which fire once per gesture with 'wheel' | 'drag' | 'middle'.
//
// The analysis modes wire their secondary panes through _installWheelPan and
// _installRightButtonPan directly: those panes re-fit on a different pipeline
// (relayoutRefreshMode) and have no legend menu or cursor box-zoom guard.
proto._install2DPanGestures = function(panelId, plot, div, options = {}) {
    if (!div || div._panGesturesBound) return;
    div._panGesturesBound = true;

    div.addEventListener('mousedown', (e) => {
        if (e.button === 0
            && plot.mode === 'timeseries'
            && div?._fullLayout?.dragmode !== 'pan'
            && this._eventInsidePlotArea(div, e)) {
            this._beginCursorBoxZoomSuppress(panelId, plot);
        }
        if (e.button === 1) {
            e.preventDefault();
            options.onGestureStart?.('middle');
            Plotly.relayout(div, { dragmode: 'pan' });
            document.addEventListener('mouseup', () => {
                Plotly.relayout(div, { dragmode: 'zoom' });
                options.onGestureEnd?.('middle');
            }, { once: true });
            return;
        }
        if (e.button !== 2) return;
        const fl = div._fullLayout;
        const xa = fl?.xaxis, ya = fl?.yaxis;
        if (!xa || !ya || !xa._length || !ya._length) return;
        e.preventDefault();
        e.stopPropagation();
        options.onGestureStart?.('drag');
        const startX = e.clientX, startY = e.clientY;
        const x0 = xa.range.slice(), y0 = ya.range.slice();
        const y2a = plot.timeseriesY2Enabled ? fl?.yaxis2 : null;
        const y20 = y2a?.range ? y2a.range.slice() : null;
        const xNumeric0 = x0.map(value => this._coerceAxisValue(value));
        const yNumeric0 = y0.map(value => Number(value));
        const y2Numeric0 = y20?.map(value => Number(value)) || null;
        if (!xNumeric0.every(Number.isFinite) || !yNumeric0.every(Number.isFinite)) {
            options.onGestureEnd?.('drag');
            return;
        }
        const xLen = xa._length, yLen = ya._length;
        const isDateXAxis = xa.type === 'date';
        let latestXRange = x0;
        const formatXRange = (range) => isDateXAxis
            ? range.map(value => new Date(value).toISOString())
            : range;
        const onMove = (mv) => {
            const xSpan = xNumeric0[1] - xNumeric0[0];
            const ySpan = yNumeric0[1] - yNumeric0[0];
            const dx = -((mv.clientX - startX) / xLen) * xSpan;
            const dy =  ((mv.clientY - startY) / yLen) * ySpan;
            latestXRange = formatXRange([xNumeric0[0] + dx, xNumeric0[1] + dx]);
            plot._relayoutLiveOnly = true;
            const update = {
                'xaxis.range': latestXRange,
                'yaxis.range': [yNumeric0[0] + dy, yNumeric0[1] + dy],
            };
            if (y2Numeric0?.every(Number.isFinite) && y2a?._length) {
                const y2Span = y2Numeric0[1] - y2Numeric0[0];
                const dy2 = ((mv.clientY - startY) / y2a._length) * y2Span;
                update['yaxis2.range'] = [y2Numeric0[0] + dy2, y2Numeric0[1] + dy2];
            }
            if (plot.mode === 'timeseries' && this._canLiveRefreshTimeseriesRelayout(plot, latestXRange)) {
                this._scheduleLiveRelayoutingRefresh(panelId, plot, latestXRange, { allowRelayoutLiveOnly: true });
            }
            Plotly.relayout(div, update).finally(() => {
                if (plot._relayoutLiveOnly) this._renderCursorOverlay(plot, { range: latestXRange, lightweight: true });
            });
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            plot._relayoutLiveOnly = false;
            options.dragFinalize?.(latestXRange);
            options.onGestureEnd?.('drag');
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }, { capture: true });

    div.addEventListener('contextmenu', (e) => {
        if (this._handlePlotLegendContextMenu(panelId, plot, div, e)) return;
        e.preventDefault();
    });

    this._installWheelPan(panelId, plot, div, {
        finalize: options.wheelFinalize,
        onGestureStart: options.onGestureStart,
        onGestureEnd: options.onGestureEnd,
    });
};

proto._installCursorHandlers = function(panelId, plot) {
    for (const view of this._cursorViews(panelId, plot)) {
        this._installCursorViewHandlers(view);
    }
};

// A finger is a pointer too, and everything below was written for a mouse.
// All any of it wants is the point the event happened at.
const pointerPoint = (event) => {
    const touch = event.touches?.[0] || event.changedTouches?.[0];
    return touch ? { clientX: touch.clientX, clientY: touch.clientY } : event;
};

// A mouse is placed to the pixel and can see what it is over; a finger covers
// about forty of them and hides the line it is reaching for. So the reach to
// grab a cursor is not the same for both.
const CURSOR_GRAB_PX = 5;
const CURSOR_TOUCH_GRAB_PX = 18;

// Ctrl and drag slides both cursors at once, keeping the distance between them
// — the measurement itself, moved along the signal. A touch screen has no
// modifier, so the finger asks for it the way a finger asks for anything else:
// by staying put. Long enough to be a decision, short enough not to feel stuck.
const CURSOR_PAIR_HOLD_MS = 450;
const CURSOR_PAIR_HOLD_SLOP_PX = 10;

/**
 * A drag written for a mouse, given a finger as well.
 *
 * Every analysis mode owns a selection band on its time pane, and every one of
 * them drags it the same way: a mousedown on the pane, then mousemove and
 * mouseup on the document. None of them heard a finger — so once a panel was
 * in FFT, histogram, correlation or any of the others, the range it analyses
 * could not be changed by hand at all, and with the plot's own touch gestures
 * in place (ui/plot-touch-gestures.js) a finger reaching for a band edge
 * panned the plot instead.
 *
 * Rather than seven copies of the same plumbing, each hands its three handlers
 * here. The touch is described as the mouse event they already understand —
 * the same point, a left button, and a preventDefault that reaches the real
 * event — and the plot is told the touch is spoken for.
 *
 * @param {HTMLElement} div the pane the band is drawn on
 * @param {object} plot the panel's plot state, which remembers the binding
 * @param {string} key where on it to remember
 * @param {{hitTest: Function, onDown: Function, onMove: Function, onUp: Function}} handlers
 */
proto._alsoDragWithTouch = function(div, plot, key, { hitTest, onDown, onMove, onUp }) {
    if (!div || !plot || plot[key] === div) return;
    plot[key] = div;
    // The document listeners of the previous chart go before this one's are
    // added (and _destroyChart sweeps them): each closes over its chart, so
    // one left on document keeps a discarded chart alive for the session.
    const docKey = `_touchDragDocListeners${key}`;
    this._removeTouchDragDocListeners(plot[docKey]);
    let active = false;

    const asMouse = (event) => {
        const point = pointerPoint(event);
        return {
            button: 0,
            buttons: 1,
            clientX: point.clientX,
            clientY: point.clientY,
            target: event.target,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            metaKey: false,
            preventDefault: () => event.preventDefault(),
            stopPropagation: () => event.stopPropagation(),
            stopImmediatePropagation: () => event.stopImmediatePropagation?.(),
        };
    };

    div.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) return;
        const described = asMouse(event);
        if (!hitTest(described)) return;
        active = true;
        onDown(described);
    }, { capture: true, passive: false });

    const onTouchMove = (event) => {
        if (!active) return;
        // The band follows the finger instead of the page scrolling under it.
        event.preventDefault();
        onMove(asMouse(event));
    };
    const onTouchEnd = () => {
        if (!active) return;
        active = false;
        onUp();
    };
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd);
    document.addEventListener('touchcancel', onTouchEnd);
    plot[docKey] = { move: onTouchMove, end: onTouchEnd };

    // A drag under way keeps the touch whatever else lands: a second finger
    // would otherwise be read as a pinch and zoom the plot out from under it.
    claimTouchGestures(div, event => active
        || (event.touches?.length === 1 && !!hitTest(asMouse(event))));
};

proto._removeTouchDragDocListeners = function(listeners) {
    if (!listeners) return;
    document.removeEventListener('touchmove', listeners.move, { passive: false });
    document.removeEventListener('touchend', listeners.end);
    document.removeEventListener('touchcancel', listeners.end);
};

proto._installCursorViewHandlers = function(view) {
    const { panelId, plot } = view;
    const div = this._viewDiv(view);
    const guardKey = `_cursorHandlersDiv_${view.id}`;
    const docKey = `_cursorDocListeners_${view.id}`;
    if (!div || plot[guardKey] === div) return;
    if (plot[docKey]) {
        document.removeEventListener('mousemove', plot[docKey].move);
        document.removeEventListener('mouseup',   plot[docKey].up);
        document.removeEventListener('touchmove', plot[docKey].touchMove);
        document.removeEventListener('touchend',  plot[docKey].up);
        document.removeEventListener('touchcancel', plot[docKey].up);
        plot[docKey] = null;
    }
    plot[guardKey] = div;

    let dragging = null;
    const cursorNearPointer = (event, reachPx = CURSOR_GRAB_PX) => {
        const cursors = this._viewCursors(view);
        if (!cursors.enabled || !this._plotSupportsCursors(plot)) return null;
        const xa = div?._fullLayout?.xaxis;
        if (!xa || !Number.isFinite(cursors.a) || !Number.isFinite(cursors.b)) return null;
        // In pixels, not in data units. The reach is a number of pixels to
        // begin with, and on a logarithmic axis the same few pixels are a
        // different number of seconds at each end of it — while the span this
        // used to scale by was, on that axis, the span of its LOGARITHMS: a
        // tolerance of 0.7 against cursors in the tens of thousands (#108).
        const point = pointerPoint(event);
        const pointer = Number(point.clientX) - div.getBoundingClientRect().left;
        if (!Number.isFinite(pointer)) return null;
        const distance = (value) => {
            const pixel = this._axisPixelForValue(xa, value);
            return Number.isFinite(pixel) ? Math.abs(pointer - pixel) : Infinity;
        };
        const da = distance(cursors.a);
        const db = distance(cursors.b);
        if (Math.min(da, db) > reachPx) return null;
        return da <= db ? 'a' : 'b';
    };

    // The phone layout's tabs at the foot of each line (_cursorHandlesHTML).
    const handleNearPointer = (event) => {
        if (!this.compactLayout || !this._viewCursors(view).enabled) return null;
        const point = pointerPoint(event);
        const rect = div.getBoundingClientRect();
        return cursorHandleAt(div._cursorHandles, point.clientX - rect.left, point.clientY - rect.top);
    };
    // A tab waiting at an edge stands for a cursor out of view: grabbing it
    // brings the cursor to the finger, and the drag goes on from there.
    const grab = (event) => {
        const handle = handleNearPointer(event);
        const which = handle?.which || cursorNearPointer(event, event.touches ? CURSOR_TOUCH_GRAB_PX : CURSOR_GRAB_PX);
        if (handle?.side) {
            const x = this._eventToXValue(div, pointerPoint(event));
            if (Number.isFinite(x)) {
                this._viewCursors(view)[which] = this._clampCursorX(view, which, x);
                this._syncCursorDisplay(panelId, plot, { force: true });
            }
        }
        return which;
    };

    div.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        const cursors = this._viewCursors(view);
        const hit = grab(event);
        if (!hit) {
            if (cursors.enabled
                && div?._fullLayout?.dragmode !== 'pan'
                && this._eventInsidePlotArea(div, event)) {
                this._beginCursorBoxZoomSuppress(panelId, plot);
            }
            return;
        }
        const x = this._eventToXValue(div, event);
        dragging = event.ctrlKey && Number.isFinite(x)
            ? { mode: 'pair', which: hit, startPointerX: x, startA: cursors.a, startB: cursors.b }
            : { mode: 'single', which: hit };
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        document.body.classList.add('cursor-dragging');
    }, true);

    // The plot's own touch gestures are installed before this (see
    // ui/plot-touch-gestures.js) and would pan the plot from under the finger.
    // They ask here first, and a finger that landed on a cursor is not a pan.
    // A drag already under way keeps the claim whatever else lands: a second
    // finger arriving mid-drag would otherwise start a pinch on top of it.
    claimTouchGestures(div, (event) => !!dragging
        || (event.touches?.length === 1 && (!!handleNearPointer(event) || !!cursorNearPointer(event, CURSOR_TOUCH_GRAB_PX))));

    let holdTimer = null;
    let holdFrom = null;     // where the finger landed, in pixels
    let lastPointerX = NaN;  // where it is now, in data units
    const clearHold = () => {
        if (holdTimer) clearTimeout(holdTimer);
        holdTimer = null;
        holdFrom = null;
    };

    div.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) return;
        const hit = grab(event);
        if (!hit) return;
        const point = pointerPoint(event);
        dragging = { mode: 'single', which: hit };
        lastPointerX = this._eventToXValue(div, point);
        holdFrom = { x: point.clientX, y: point.clientY };
        clearTimeout(holdTimer);
        // Held still on a cursor: the reader is asking for the pair, which is
        // what Ctrl and drag does for a mouse.
        holdTimer = setTimeout(() => {
            holdTimer = null;
            if (!dragging || dragging.mode === 'pair') return;
            const held = this._viewCursors(view);
            if (!Number.isFinite(lastPointerX) || !Number.isFinite(held.a) || !Number.isFinite(held.b)) return;
            dragging = { mode: 'pair', which: hit, startPointerX: lastPointerX, startA: held.a, startB: held.b };
            document.body.classList.add('cursor-pair-dragging');
            // Something has to say the gesture changed under a finger that has
            // not moved. Where there is nothing to feel, the lines thicken.
            try { navigator.vibrate?.(12); } catch (_) { /* not every device has one */ }
        }, CURSOR_PAIR_HOLD_MS);
        // Nothing synthesises a click out of this, and nothing scrolls.
        event.preventDefault();
        event.stopPropagation();
        document.body.classList.add('cursor-dragging');
    }, true);

    div.addEventListener('mousemove', (event) => {
        if (dragging || !this._viewCursors(view).enabled) return;
        const near = !!cursorNearPointer(event) || !!handleNearPointer(event);
        div.style.cursor = near ? 'ew-resize' : '';
        div.closest('.layout-panel')?.classList.toggle('cursor-near', near);
    });

    div.addEventListener('mouseleave', () => {
        if (!dragging && div) div.style.cursor = '';
        div?.closest('.layout-panel')?.classList.remove('cursor-near');
    });

    const onDocMove = (event) => {
        if (!dragging || !div) return;
        const cursors = this._viewCursors(view);
        const x = this._eventToXValue(div, pointerPoint(event));
        if (!Number.isFinite(x)) return;
        lastPointerX = x;
        if (dragging.mode === 'pair') {
            const delta = this._cursorPairSlideDelta(view, dragging.startA, dragging.startB, x - dragging.startPointerX);
            cursors.a = this._clampCursorX(view, 'a', dragging.startA + delta);
            cursors.b = this._clampCursorX(view, 'b', dragging.startB + delta);
        } else {
            cursors[dragging.which] = this._clampCursorX(view, dragging.which, x);
        }
        // A left-button gesture inside a timeseries plot temporarily enables
        // the box-zoom overlay guard before the cursor hit-test runs. Once a
        // cursor drag is confirmed, its visual overlay must bypass that guard
        // so the vertical line follows every mousemove just like its readout.
        this._syncCursorDisplay(panelId, plot, { force: true });
    };
    const onDocUp = () => {
        if (!dragging) return;
        clearHold();
        dragging = null;
        document.body.classList.remove('cursor-dragging', 'cursor-pair-dragging');
        div?.closest('.layout-panel')?.classList.remove('cursor-near');
    };
    const onDocTouchMove = (event) => {
        if (!dragging) return;
        // A finger that travels is dragging one cursor; only one that stays
        // put is asking for both.
        const point = pointerPoint(event);
        if (holdFrom && movedBeyondSlop([holdFrom], [{ x: point.clientX, y: point.clientY }], CURSOR_PAIR_HOLD_SLOP_PX)) {
            clearHold();
        }
        // The cursor follows the finger instead of the page scrolling under it.
        event.preventDefault();
        onDocMove(event);
    };
    document.addEventListener('mousemove', onDocMove);
    document.addEventListener('mouseup',   onDocUp);
    document.addEventListener('touchmove', onDocTouchMove, { passive: false });
    document.addEventListener('touchend',  onDocUp);
    document.addEventListener('touchcancel', onDocUp);
    plot[docKey] = { move: onDocMove, up: onDocUp, touchMove: onDocTouchMove };
};

proto._eventToXValue = function(div, event) {
    const xa = div?._fullLayout?.xaxis;
    if (!xa?.range) return NaN;
    const rect = div.getBoundingClientRect();
    const pixel = event.clientX - rect.left - (xa._offset || 0);
    // p2d, not p2c: on a log axis p2c hands back log10 of the value (#108).
    if (typeof xa.p2d === 'function') return this._coerceAxisValue(xa.p2d(pixel));
    if (typeof xa.p2c === 'function') return this._coerceAxisValue(xa.p2c(pixel));
    const frac = pixel / (xa._length || rect.width || 1);
    const r0 = this._coerceAxisValue(xa.range[0]);
    const r1 = this._coerceAxisValue(xa.range[1]);
    return r0 + frac * (r1 - r0);
};

proto._interpolateAt = function(times, values, x, mode = 'linear') {
    if (!times?.length || !values?.length || !Number.isFinite(x)) return NaN;
    const last = Math.min(times.length, values.length) - 1;
    if (last < 0) return NaN;
    if (x <= times[0]) return values[0];
    if (x >= times[last]) return values[last];
    let lo = 0, hi = last;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= x) lo = mid;
        else hi = mid;
    }
    if (mode === 'step') return values[lo];
    const t0 = times[lo], t1 = times[hi];
    const y0 = values[lo], y1 = values[hi];
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 === t0) return y0;
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) return NaN;
    return y0 + (y1 - y0) * ((x - t0) / (t1 - t0));
};

/**
 * The numbers the cursor box shows for a view: where A and B are, what each
 * reads on its trace, and Δx, Δy, the slope and 1/Δx (Δf, 1/Δf and each
 * cursor's f and T in a spectrum) — no HTML. _updateCursorBox draws them;
 * the AI assistant's get_cursors reads them (_cursorReadout).
 */
proto._cursorMeasurements = function(view, cursors, traceA, traceB) {
    const { plot } = view;
    const aX = cursors.a;
    const bX = cursors.b;
    const measure = (trace, x, which) => {
        if (!trace) return { y: NaN, timeUnit: 's', yUnit: '', name: '' };
        const series   = this._cursorSeriesForTrace(view, trace, x, which);
        const mode     = this._cursorInterpolationMode(view, trace);
        const y        = series
            ? this._interpolateAt(series.times, series.values, x, mode)
            : NaN;
        const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
        return {
            y,
            // Lazy: read from the drawn curve while the file's rows come.
            provisional: !!series?.provisional,
            unreadable: !!series?.failed,
            valuesFrom: series?.from || null,
            fileId: trace.fileId,
            timeUnit: view.isSpectrum ? '' : this._timeUnitLabel(trace.fileId),
            yUnit: view.isSpectrum
                ? this._fftCursorAmplitudeUnit(plot)
                : (variable ? this._extractUnit(variable.description) : ''),
            name:     this._traceName(trace.varName, trace.fileId),
        };
    };
    const a = measure(traceA, aX, 'a');
    const b = measure(traceB, bX, 'b');
    // On a period axis the cursor's own x IS the period, so the spectrum
    // readout — Δf, 1/Δf, each cursor's f and T — is computed from the
    // frequencies those periods stand for (#108). The rows below then print
    // the same two lines in either reading.
    const spectrumIsPeriod = view.isSpectrum && this._fftXAxisIsPeriod?.(plot);
    const toFrequency = (value) => (spectrumIsPeriod
        ? (Number.isFinite(value) && value !== 0 ? 1 / Math.abs(value) : NaN)
        : value);
    const spectrumFreqA = toFrequency(aX);
    const spectrumFreqB = toFrequency(bX);
    const spectrum = view.isSpectrum ? spectrumCursorMeasurements(spectrumFreqA, spectrumFreqB) : null;
    const dx = bX - aX;
    const isDateTimeCursor = a.timeUnit === 'datetime' || b.timeUnit === 'datetime';
    const isDurationCursor = a.timeUnit === 'duration' || b.timeUnit === 'duration';
    const dxForRate = isDateTimeCursor ? dx / 1000 : dx;
    const dy = b.y - a.y;
    const slope = dxForRate !== 0 ? dy / dxForRate : NaN;
    const inverseDx = dxForRate !== 0 ? 1 / dxForRate : NaN;
    const sameTrace = this._sameCursorTrace(traceA, traceB);
    const sameUnit  = a.yUnit === b.yUnit;
    const timeUnit  = a.timeUnit || b.timeUnit;
    const normalizedTimeUnit = String(timeUnit || '').trim().toLowerCase();
    const inverseTimeUnit = view.isSpectrum
        ? this._fftCursorPeriodUnit(plot)
        : isDateTimeCursor || isDurationCursor
        ? 'Hz'
        : !timeUnit
        ? ''
        : ['s', 'sec', 'secs', 'second', 'seconds'].includes(normalizedTimeUnit)
            ? 'Hz'
            : `1/${timeUnit}`;
    return {
        aX, bX, a, b, dx, dy, slope, inverseDx, spectrum, spectrumIsPeriod, spectrumFreqA, spectrumFreqB,
        isDateTimeCursor, isDurationCursor, sameTrace, sameUnit, timeUnit, inverseTimeUnit,
    };
};

proto._updateCursorBox = function(view) {
    const { panelId, plot } = view;
    const panelEl = plot.div?.closest('.layout-panel');
    if (!panelEl) return;
    const cursors = this._viewCursors(view);
    if (!cursors.enabled) {
        this._hideCursorViewBox(panelEl, view.id);
        return;
    }
    const traceA = this._resolveCursorTrace(view, 'a');
    const traceB = this._resolveCursorTrace(view, 'b');
    if (!traceA && !traceB) {
        this._showCursorBox(view, i18n.t('cursorsNoTrace'));
        this.onCursorReadout?.(view, { empty: true, message: i18n.t('cursorsNoTrace') });
        return;
    }
    const {
        aX, bX, a, b, dx, dy, slope, inverseDx, spectrum, spectrumFreqA, spectrumFreqB,
        isDateTimeCursor, isDurationCursor, sameTrace, sameUnit, timeUnit, inverseTimeUnit,
    } = this._cursorMeasurements(view, cursors, traceA, traceB);
    const unit = (u) => u ? ` ${this._escapeHTML(u)}` : '';
    const colorA = traceA?.color || '#ff9800';
    const colorB = traceB?.color || '#2196f3';
    const visibleTraces = plot.traces
        .filter(t => t.visible !== false && t.visible !== 'legendonly' && !this._isStateBandTrace?.(t));
    const traceKey = (trace) => trace ? `${trace.fileId}\u0000${trace.varName}` : '';
    const optionsKey = visibleTraces
        .map(t => `${t.fileId}\u0000${t.varName}\u0000${t.color || ''}`)
        .join('\u0001');
    const boxSignature = [
        view.id,
        i18n.currentLang,
        optionsKey,
        traceKey(traceA),
        traceKey(traceB),
        colorA,
        colorB,
        sameTrace ? 'same' : 'different',
        cursors.showSecant ? 'secant' : 'no-secant',
    ].join('\u0002');
    const buildOptions = (selectedTrace) => visibleTraces
        .map((t, index) => {
            const selected = selectedTrace && t.fileId === selectedTrace.fileId && t.varName === selectedTrace.varName ? ' selected' : '';
            const color = this._escapeHTML(t.color || '#333333');
            return `<option value="${index}"${selected} style="color:${color}">${this._escapeHTML(this._traceName(t.varName, t.fileId))}</option>`;
        })
        .join('');
    const traceLabel = this._escapeHTML(i18n.t('cursorTraceLabel'));
    const maxIcon  = `<svg viewBox="0 0 16 12" width="12" height="10" aria-hidden="true" focusable="false"><path d="M1 11 Q 8 0 15 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
    const minIcon  = `<svg viewBox="0 0 16 12" width="12" height="10" aria-hidden="true" focusable="false"><path d="M1 1 Q 8 12 15 1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
    const zeroIcon = `<svg viewBox="0 0 16 12" width="12" height="10" aria-hidden="true" focusable="false"><path d="M1 6 H 15" stroke="currentColor" stroke-width="0.8" opacity="0.55" fill="none"/><path d="M2.5 1.5 Q 6 6 8 6 Q 10 6 13.5 10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><circle cx="8" cy="6" r="1.4" fill="currentColor"/></svg>`;
    const sampleIcon = `<svg viewBox="0 0 16 12" width="12" height="10" aria-hidden="true" focusable="false"><path d="M2 6 H10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M8 3 L11 6 L8 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="13" cy="6" r="1.6" fill="currentColor"/></svg>`;
    const maxTitle  = this._escapeHTML(i18n.t('cursorNextMax'));
    const minTitle  = this._escapeHTML(i18n.t('cursorNextMin'));
    const zeroTitle = this._escapeHTML(i18n.t('cursorNextZero'));
    const sampleTitle = this._escapeHTML(i18n.t('cursorNextValue'));
    const shiftHint = this._escapeHTML(i18n.t('cursorShiftPreviousHint'));
    // Ctrl is not a thing a finger has. Where the pointer IS a finger, the hint
    // names the gesture that reader can actually make (#110).
    const slideHint = this._escapeHTML(i18n.t(
        globalThis.matchMedia?.('(pointer: coarse)')?.matches ? 'cursorSlideBothHintTouch' : 'cursorSlideBothHint',
    ));
    const labelX = this._escapeHTML(i18n.t('cursorLabelX'));
    const labelY = this._escapeHTML(i18n.t('cursorLabelY'));
    const labelDx = this._escapeHTML(i18n.t('cursorLabelDeltaX'));
    const labelDy = this._escapeHTML(i18n.t('cursorLabelDeltaY'));
    const labelSlope = this._escapeHTML(i18n.t('cursorLabelSlope'));
    const labelInvDx = this._escapeHTML(i18n.t('cursorLabelInverseDeltaX'));
    const secantLabel = this._escapeHTML(i18n.t('cursorSecantLine'));
    const secantChecked = cursors.showSecant ? ' checked' : '';
    const buildExtremaBtns = (which, color) => `
        <button type="button" class="cursor-extremum-btn" data-cursor="${which}" data-target="max"  style="color:${color}" title="${maxTitle} (${which.toUpperCase()}) | ${shiftHint}"  aria-label="${maxTitle} (${which.toUpperCase()}) | ${shiftHint}">${maxIcon}</button>
        <button type="button" class="cursor-extremum-btn" data-cursor="${which}" data-target="min"  style="color:${color}" title="${minTitle} (${which.toUpperCase()}) | ${shiftHint}"  aria-label="${minTitle} (${which.toUpperCase()}) | ${shiftHint}">${minIcon}</button>
        <button type="button" class="cursor-extremum-btn" data-cursor="${which}" data-target="zero" style="color:${color}" title="${zeroTitle} (${which.toUpperCase()}) | ${shiftHint}" aria-label="${zeroTitle} (${which.toUpperCase()}) | ${shiftHint}">${zeroIcon}</button>
        <button type="button" class="cursor-extremum-btn" data-cursor="${which}" data-target="sample" style="color:${color}" title="${sampleTitle} (${which.toUpperCase()}) | ${shiftHint}" aria-label="${sampleTitle} (${which.toUpperCase()}) | ${shiftHint}">${sampleIcon}</button>
    `;
    const selectorsHTML = `
        <label class="cursor-trace-select" data-cursor="a">
            <span><b style="color:${colorA}">A</b> ${traceLabel}</span>
            <select>${buildOptions(traceA)}</select>
            ${buildExtremaBtns('a', colorA)}
        </label>
        <label class="cursor-trace-select" data-cursor="b">
            <span><b style="color:${colorB}">B</b> ${traceLabel}</span>
            <select>${buildOptions(traceB)}</select>
            ${buildExtremaBtns('b', colorB)}
        </label>
    `;
    const secantHTML = `
        <label class="cursor-secant-toggle">
            <input type="checkbox" class="cursor-secant-checkbox"${secantChecked}>
            <span>${secantLabel}</span>
        </label>
    `;
    // The copy button shares the A-B line's row, outside its label so a
    // click on it never toggles the checkbox. The spectrum box has no A-B
    // line, and a row for the button alone would only make the box taller:
    // there it sits beside the hints (#178).
    const copyTitle = this._escapeHTML(i18n.t('cursorCopy'));
    const copyBtnHTML = `<button type="button" class="cursor-copy-btn" title="${copyTitle}" aria-label="${copyTitle}">${CURSOR_COPY_ICON}</button>`;
    const hintHTML = `
        <div class="cursor-info-hint">
            <div>${shiftHint}</div>
            <div>${slideHint}</div>
        </div>
    `;
    const optionsHTML = view.isSpectrum
        ? `<div class="cursor-options-row cursor-options-row-hint">${hintHTML}${copyBtnHTML}</div>`
        : `<div class="cursor-options-row">${secantHTML}${copyBtnHTML}</div>${hintHTML}`;
    const moveIcon = `<svg class="cursor-info-move-icon" width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M13 6V11H18V7.75L22.25 12L18 16.25V13H13V18H16.25L12 22.25L7.75 18H11V13H6V16.25L1.75 12L6 7.75V11H11V6H7.75L12 1.75L16.25 6H13Z"/></svg>`;
    // Spectrum view: x is frequency; each cursor also reads its own period
    // T = 1/|f|. Δf is the absolute cursor separation, and 1/Δf is presented
    // as the inverse frequency spacing (a beat period only when A and B mark
    // two real nearby components — see the help popover). The slope has no
    // physical meaning there.
    const xLabel = view.isSpectrum ? 'f' : labelX;
    const dxLabel = view.isSpectrum ? '&Delta;f' : labelDx;
    const invDxLabel = view.isSpectrum ? '1/&Delta;f' : labelInvDx;
    const freqUnit = view.isSpectrum ? this._fftCursorFrequencyUnit(plot) : '';
    const formatCursorNumber = (value) => (value === Infinity
        ? '&infin;'
        : value === -Infinity ? '-&infin;' : this._formatHTMLNumber(value));
    const formatXValue = (m, x) => (view.isSpectrum
        ? formatCursorNumber(x)
        : this._escapeHTML(this._formatTimeValue(m.fileId, x)));
    const xUnitSuffix = view.isSpectrum
        ? unit(freqUnit)
        : ((isDateTimeCursor || isDurationCursor) ? '' : unit(timeUnit));
    const formatPeriod = (period) => this._escapeHTML(formatSpectrumPeriod(period, inverseTimeUnit));
    const dxText = view.isSpectrum
        ? `${formatCursorNumber(spectrum.deltaF)}${unit(freqUnit)}`
        : `${this._escapeHTML(isDateTimeCursor ? this._formatDuration(dx, 'datetime') : (isDurationCursor ? this._formatDuration(dx, 's') : this._formatHTMLNumber(dx)))}${(isDateTimeCursor || isDurationCursor) ? '' : unit(timeUnit)}`;
    const inverseDxValue = view.isSpectrum ? spectrum.inverseDeltaF : inverseDx;
    const inverseDxText = view.isSpectrum
        ? formatPeriod(inverseDxValue)
        : `${formatCursorNumber(inverseDxValue)}${unit(inverseTimeUnit)}`;
    const inverseSpacingHTML = view.isSpectrum
        ? `
            <div class="cursor-inverse-spacing-note">${this._escapeHTML(i18n.t('fftCursorInverseSpacing'))}
                <button type="button" class="fft-help-btn cursor-help-btn" title="${this._escapeHTML(i18n.t('fftCursorInverseSpacing'))}" aria-expanded="false">?</button>
            </div>
            <div class="fft-help-popover cursor-help-popover" hidden>${this._escapeHTML(i18n.t('fftCursorInverseSpacingHelp'))}</div>`
        : '';
    // On a lazy file a value read from the drawn curve (the file's rows
    // around the cursor still on their way, or not readable) is marked ≈,
    // and so are the differences made from it; a note says which.
    const provisional = !view.isSpectrum && (a.provisional || b.provisional);
    const unreadable = provisional && (a.unreadable || b.unreadable);
    const approxTitle = this._escapeHTML(i18n.t(unreadable ? 'cursorValueDrawnHint' : 'cursorValueProvisionalHint'));
    const approxMark = `<span class="cursor-value-approx" title="${approxTitle}">&asymp;</span>`;
    const approx = (measurement) => (measurement?.provisional ? approxMark : '');
    const approxDelta = provisional ? approxMark : '';
    const provisionalHTML = provisional
        ? `<div class="cursor-provisional-note">${approxMark} ${approxTitle}</div>`
        : '';
    const spectrumCursorRows = (letter, color, measurement, x, period) => `
            <div class="cursor-spectrum-frequency-row"><b style="color:${color}">${letter}</b> ${xLabel}=${formatXValue(measurement, x)}${xUnitSuffix} ${labelY}=${this._formatHTMLNumber(measurement.y)}${unit(measurement.yUnit)}</div>
            <div class="cursor-spectrum-period-row">T=${formatPeriod(period)}</div>`;
    const cursorRowsHTML = view.isSpectrum
        ? `${spectrumCursorRows('A', colorA, a, spectrumFreqA, spectrum.periodA)}
           ${spectrumCursorRows('B', colorB, b, spectrumFreqB, spectrum.periodB)}`
        : `<div><b style="color:${colorA}">A</b> ${xLabel}=${formatXValue(a, aX)}${xUnitSuffix} ${labelY}=${approx(a)}${this._formatHTMLNumber(a.y)}${unit(a.yUnit)}</div>
           <div><b style="color:${colorB}">B</b> ${xLabel}=${formatXValue(b, bX)}${xUnitSuffix} ${labelY}=${approx(b)}${this._formatHTMLNumber(b.y)}${unit(b.yUnit)}</div>`;
    const valuesHTML = `
            ${cursorRowsHTML}
            <div><b>${dxLabel}=</b>${dxText}</div>
            <div><b>${labelDy}=</b>${approxDelta}${this._formatHTMLNumber(dy)}${sameUnit ? unit(a.yUnit) : ''}</div>
            ${view.isSpectrum ? '' : `<div><b>${labelSlope}=</b>${approxDelta}${this._formatHTMLNumber(slope)}</div>`}
            <div><b>${invDxLabel}=</b>${inverseDxText}</div>
            ${inverseSpacingHTML}
            ${provisionalHTML}
            ${view.isSpectrum ? '' : (this._stateBandCursorRows?.(plot, aX, bX) || '')}
    `;
    // The phone layout shows the same reading in a sheet of its own, and its
    // differences in the app bar (compact-methods). HTML escaped as above.
    this.onCursorReadout?.(view, {
        valuesHTML,
        dxHTML: `<b>${dxLabel}=</b>${dxText}`,
        dyHTML: `<b>${labelDy}=</b>${approxDelta}${this._formatHTMLNumber(dy)}${sameUnit ? unit(a.yUnit) : ''}`,
        colorA,
        colorB,
    });
    const existingBox = this._cursorViewBoxElement(panelEl, view.id);
    if (existingBox?.dataset.cursorSignature === boxSignature) {
        const valuesEl = existingBox.querySelector('.cursor-info-values');
        if (valuesEl) {
            // The help popover lives inside the values area: keep it open
            // across the value refreshes that happen while dragging.
            const helpWasOpen = !!valuesEl.querySelector('.cursor-help-popover:not([hidden])');
            valuesEl.innerHTML = valuesHTML;
            if (helpWasOpen) {
                const popover = valuesEl.querySelector('.cursor-help-popover');
                if (popover) popover.hidden = false;
                valuesEl.querySelector('.cursor-help-btn')?.setAttribute('aria-expanded', 'true');
                this._positionCursorHelpPopover(existingBox);
            }
        }
        this._applyCursorBoxPosition(panelEl, existingBox, view);
        existingBox.style.display = 'block';
        return;
    }
    const titleSuffix = plot.mode === 'fft'
        ? ` — ${i18n.t(view.isSpectrum ? 'fftCursorSpectrumSection' : 'fftCursorTimeSection')}`
        : '';
    const html = `
        <div class="cursor-info-header">
            <span class="cursor-info-title">${moveIcon}${this._escapeHTML(i18n.t('cursorsToggle') + titleSuffix)}</span>
            <button type="button" class="cursor-close-btn" title="${this._escapeHTML(i18n.t('cursorClose'))}" aria-label="${this._escapeHTML(i18n.t('cursorClose'))}">×</button>
        </div>
        ${selectorsHTML}
        ${optionsHTML}
        <div class="cursor-info-values">
            ${valuesHTML}
        </div>
    `;
    const box = this._showCursorBox(view, html);
    if (box) box.dataset.cursorSignature = boxSignature;
};

proto._fftCursorFrequencyUnit = function(plot) {
    return String(this._fftFrequencyUnitSuffix?.(plot) || '').replace(/[[\]]/g, '').trim();
};

proto._fftCursorAmplitudeUnit = function(plot) {
    return String(this._fftAmplitudeUnitSuffix?.(plot) || '').replace(/[[\]]/g, '').trim();
};

proto._fftCursorPeriodUnit = function(plot) {
    const trace = (plot?.traces || []).find(item => this._isVisible(item)) || plot?.traces?.[0];
    if (trace && this._fftTimeKind?.(trace.fileId) === 'index') return i18n.t('fftSampleUnit');
    const freqUnit = this._fftCursorFrequencyUnit(plot);
    if (!freqUnit || freqUnit === 'Hz') return 's';
    const inverse = freqUnit.match(/^1\/(.+)$/);
    return inverse ? inverse[1] : `1/${freqUnit}`;
};

// Floats the help popover (position: fixed) next to its button, clamped to
// the viewport so it never truncates when the box sits near a panel edge.
proto._positionCursorHelpPopover = function(box) {
    const btn = box?.querySelector('.cursor-help-btn');
    const popover = box?.querySelector('.cursor-help-popover');
    if (!btn || !popover || popover.hidden) return;
    const margin = 8;
    const btnRect = btn.getBoundingClientRect();
    popover.style.maxHeight = '';
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    let left = Math.min(btnRect.right - width, window.innerWidth - width - margin);
    left = Math.max(margin, left);
    // Below the button; above it only where it fits better there. What does
    // not fit either way scrolls inside the popover.
    const minTop = popoverTopLimit(margin);
    const below = window.innerHeight - margin - (btnRect.bottom + 6);
    const above = btnRect.top - 6 - minTop;
    let top = btnRect.bottom + 6;
    if (height > below && above > below) top = Math.max(minTop, btnRect.top - 6 - Math.min(height, above));
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
    fitPopoverToViewport(popover, { margin });
};

// Copies what the box reads to the clipboard (#178), then shows a check mark
// on the button for a moment. The values area is re-rendered while cursors
// move, but the button is not, so the confirmation survives a drag.
proto._copyCursorReadout = async function(box, btn) {
    const traceLines = Array.from(box.querySelectorAll('.cursor-trace-select')).map(label => {
        const select = label.querySelector('select');
        const name = select?.options[select.selectedIndex]?.textContent || '';
        return name ? `${String(label.dataset.cursor || '').toUpperCase()}: ${name}` : '';
    });
    const text = cursorReadoutText(box.querySelector('.cursor-info-values'), traceLines);
    const copied = text ? await copyTextToClipboard(text) : false;
    showCopyResult(btn, copied, i18n.t('cursorCopy'));
};

proto._cursorViewBoxElement = function(panelEl, viewId) {
    return panelEl?.querySelector(`.cursor-info-box[data-cursor-view="${viewId}"]`)
        // Pre-view boxes had no scope attribute; treat them as the main box.
        || (viewId === 'main' ? panelEl?.querySelector('.cursor-info-box:not([data-cursor-view])') : null);
};

proto._showCursorBox = function(view, html) {
    const { panelId, plot } = view;
    const panelEl = plot.div?.closest('.layout-panel');
    if (!panelEl) return null;
    let box = this._cursorViewBoxElement(panelEl, view.id);
    if (!box) {
        box = document.createElement('div');
        box.className = 'cursor-info-box';
        box.dataset.cursorView = view.id;
        panelEl.appendChild(box);
    }
    box.dataset.cursorView = view.id;
    box.innerHTML = html;
    box.querySelectorAll('.cursor-trace-select').forEach(label => {
        const which = label.getAttribute('data-cursor');
        const select = label.querySelector('select');
        if (!select || (which !== 'a' && which !== 'b')) return;
        const syncSelectColor = () => {
            const option = select.options[select.selectedIndex];
            select.style.color = option?.style?.color || '';
        };
        syncSelectColor();
        select.addEventListener('change', (event) => {
            const visibleTraces = plot.traces
                .filter(t => t.visible !== false && t.visible !== 'legendonly');
            const selectedTrace = visibleTraces[Number(event.target.value)];
            if (!selectedTrace) return;
            syncSelectColor();
            this._setCursorTrace(view, which, selectedTrace);
        });
    });
    box.querySelectorAll('.cursor-extremum-btn').forEach(btn => {
        const which  = btn.getAttribute('data-cursor');
        const target = btn.getAttribute('data-target');
        if ((which !== 'a' && which !== 'b') || !['max', 'min', 'zero', 'sample'].includes(target)) return;
        btn.addEventListener('mousedown', (e) => { e.stopPropagation(); });
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const direction = e.shiftKey ? 'prev' : 'next';
            this._jumpCursorTo(view, which, target, direction);
        });
    });
    const secantCheckbox = box.querySelector('.cursor-secant-checkbox');
    if (secantCheckbox) {
        secantCheckbox.addEventListener('change', (e) => {
            e.stopPropagation();
            this._viewCursors(view).showSecant = !!e.target.checked;
            this._syncCursorDisplay(panelId, plot);
        });
    }
    if (!box._helpBound) {
        // Delegated so the binding survives the innerHTML swaps of the
        // values area while cursors are being dragged.
        box._helpBound = true;
        // The panel-level mousedown re-renders the box contents (same reason
        // the extremum buttons stop it): without this, the button is replaced
        // before its click event ever fires.
        box.addEventListener('mousedown', (e) => {
            if (e.target.closest('.cursor-help-btn') || e.target.closest('.cursor-help-popover') || e.target.closest('.cursor-close-btn') || e.target.closest('.cursor-copy-btn')) {
                e.stopPropagation();
            }
        });
        box.addEventListener('click', (e) => {
            if (e.target.closest('.cursor-close-btn')) {
                e.preventDefault();
                e.stopPropagation();
                this._closeCursorView(panelId, plot, view);
                return;
            }
            const copyBtn = e.target.closest('.cursor-copy-btn');
            if (copyBtn) {
                e.preventDefault();
                e.stopPropagation();
                this._copyCursorReadout(box, copyBtn);
                return;
            }
            const helpBtn = e.target.closest('.cursor-help-btn');
            const popover = box.querySelector('.cursor-help-popover');
            if (helpBtn && popover) {
                e.preventDefault();
                e.stopPropagation();
                const show = popover.hidden;
                popover.hidden = !show;
                helpBtn.setAttribute('aria-expanded', String(show));
                if (show) this._positionCursorHelpPopover(box);
                return;
            }
            if (!e.target.closest('.cursor-help-popover')) {
                const openPopover = box.querySelector('.cursor-help-popover:not([hidden])');
                if (openPopover) {
                    openPopover.hidden = true;
                    box.querySelector('.cursor-help-btn')?.setAttribute('aria-expanded', 'false');
                }
            }
        });
    }
    this._ensureCursorBoxDrag(view, box);
    // Displayed before positioning: the spectrum default position needs the
    // box measurable (offsetWidth is 0 while display is none).
    box.style.display = 'block';
    this._applyCursorBoxPosition(panelEl, box, view);
    return box;
};

// Which trace a cursor reads; it stays inside that trace's time span.
// ─── Cursors for a command (the AI assistant's get_cursors / set_cursors) ──

/** The view of a panel's cursors: 'time' (the main pane) or 'spectrum' (FFT). */
proto._cursorViewFor = function(panelId, which = 'time') {
    const plot = this.plots.get(panelId);
    return this._cursorViews(panelId, plot).find(view => (which === 'spectrum') === !!view.isSpectrum) || null;
};

/**
 * What the cursor box of a view says, as numbers: `{ enabled }`, or with the
 * cursors on `{ enabled, a, b, dx, dy, slope, inverse_dx, … }`. The same
 * measurements the box draws (_cursorMeasurements).
 */
proto._cursorReadout = function(panelId, which = 'time') {
    const view = this._cursorViewFor(panelId, which);
    if (!view) return null;
    const cursors = this._viewCursors(view);
    if (!cursors.enabled) return { enabled: false };
    const traceA = this._resolveCursorTrace(view, 'a');
    const traceB = this._resolveCursorTrace(view, 'b');
    if (!traceA && !traceB) return { enabled: true, empty: true };
    const m = this._cursorMeasurements(view, cursors, traceA, traceB);
    const one = (trace, x, measured) => ({
        file: trace?.fileId ?? null,
        name: trace?.varName ?? null,
        x,
        y: measured.y,
        y_unit: measured.yUnit || '',
    });
    const out = {
        enabled: true,
        view: view.isSpectrum ? 'spectrum' : 'time',
        a: one(traceA, m.aX, m.a),
        b: one(traceB, m.bX, m.b),
        dy: m.dy,
        same_unit: m.sameUnit,
    };
    // A lazy file's cursors read its rows; while they come (or where they
    // cannot be read) the values are the drawn curve's: said, not hidden.
    const lazy = [m.a, m.b].some(measured => measured.valuesFrom);
    if (lazy) out.values_from = m.a.provisional || m.b.provisional ? 'drawn' : 'file';
    if (view.isSpectrum) {
        Object.assign(out, {
            x_is_period: !!m.spectrumIsPeriod,
            frequency_unit: this._fftCursorFrequencyUnit(view.plot),
            period_unit: this._fftCursorPeriodUnit(view.plot),
            a_frequency: m.spectrumFreqA, b_frequency: m.spectrumFreqB,
            a_period: m.spectrum.periodA, b_period: m.spectrum.periodB,
            delta_f: m.spectrum.deltaF, inverse_delta_f: m.spectrum.inverseDeltaF,
        });
    } else {
        Object.assign(out, {
            // On a date-time axis x is milliseconds; Δx, the slope and 1/Δx
            // are per second, as the box shows them.
            dx: m.isDateTimeCursor ? m.dx / 1000 : m.dx,
            dx_unit: m.isDateTimeCursor || m.isDurationCursor ? 's' : (m.timeUnit || ''),
            slope: m.slope,
            inverse_dx: m.inverseDx,
            inverse_dx_unit: m.inverseTimeUnit || '',
        });
    }
    return out;
};

/**
 * Turns a view's cursors on or off, places A and B (axis values, as the
 * cursors keep them) and picks their traces, as the A|B button, a drag and
 * the box's pickers do. Returns false where the plot has no cursors.
 */
proto._setCursorsFor = function(panelId, { which = 'time', enabled = true, a, b, traceA, traceB } = {}) {
    const plot = this.plots.get(panelId);
    if (!plot?.div || !this._plotSupportsCursors(plot)) return false;
    let view = this._cursorViewFor(panelId, which);
    if (!view) return false;
    if (!enabled) {
        if (this._viewCursors(view).enabled) {
            if (this._cursorViews(panelId, plot).length > 1) this._closeCursorView(panelId, plot, view);
            else this._toggleCursors(panelId);
        }
        return true;
    }
    if (!this._viewCursors(view).enabled) {
        if (!this._anyCursorEnabled(plot)) this._toggleCursors(panelId);
        else {
            this._viewCursors(view).enabled = true;
            this._pickCursorTracesInView(view);
            this._initializeCursorPositionsInView(view);
            this._syncCursorDisplay(panelId, plot);
            this._refreshActionBtns(panelId);
        }
        view = this._cursorViewFor(panelId, which);
    }
    const cursors = this._viewCursors(view);
    if (traceA) cursors.traceA = { fileId: traceA.fileId, varName: traceA.varName };
    if (traceB) cursors.traceB = { fileId: traceB.fileId, varName: traceB.varName };
    if (Number.isFinite(a)) cursors.a = this._clampCursorX(view, 'a', a);
    else if (traceA) cursors.a = this._clampCursorX(view, 'a', cursors.a);
    if (Number.isFinite(b)) cursors.b = this._clampCursorX(view, 'b', b);
    else if (traceB) cursors.b = this._clampCursorX(view, 'b', cursors.b);
    this._syncCursorDisplay(panelId, plot);
    return true;
};

proto._setCursorTrace = function(view, which, trace) {
    if (!trace || (which !== 'a' && which !== 'b')) return;
    const cursors = this._viewCursors(view);
    cursors[which === 'b' ? 'traceB' : 'traceA'] = { fileId: trace.fileId, varName: trace.varName };
    cursors[which] = this._clampCursorX(view, which, cursors[which]);
    this._syncCursorDisplay(view.panelId, view.plot);
};

proto._applyCursorBoxPosition = function(panelEl, box, view) {
    let pos = this._viewCursors(view).boxPos;
    if (!pos && view.isSpectrum && box.offsetWidth) {
        // First display of the spectrum box: right-aligned, stacked under
        // the time-pane box, clamped inside the panel — a box hanging past
        // the panel edge would sit under the neighboring panel's chart and
        // swallow every click.
        const panelRect = panelEl.getBoundingClientRect();
        const mainBox = this._cursorViewBoxElement(panelEl, 'main');
        const maxX = Math.max(6, panelRect.width - box.offsetWidth - 10);
        const maxY = Math.max(6, panelRect.height - box.offsetHeight - 6);
        let y = 42;
        if (mainBox && mainBox.style.display !== 'none') {
            const mainRect = mainBox.getBoundingClientRect();
            y = mainRect.bottom - panelRect.top + 8;
        }
        pos = {
            x: maxX,
            y: Math.min(maxY, Math.max(6, y)),
        };
        this._viewCursors(view).boxPos = pos;
    }
    if (!pos) return;
    box.style.left = `${pos.x}px`;
    box.style.top = `${pos.y}px`;
    box.style.right = 'auto';
};

proto._ensureCursorBoxDrag = function(view, box = null) {
    const { plot } = view;
    const panelEl = plot.div?.closest('.layout-panel');
    box = box || this._cursorViewBoxElement(panelEl, view.id);
    if (!panelEl || !box || box._dragBound) return;
    box._dragBound = true;
    let drag = null;

    const startBoxDrag = (event, point) => {
        if (!event.target.closest('.cursor-info-header')) return;
        if (event.target.closest('.cursor-close-btn')) return; // let the close click through
        event.preventDefault();
        event.stopPropagation();
        // The help popover is position:fixed; it would stay behind while
        // the box moves, so close it when a drag starts.
        const openPopover = box.querySelector('.cursor-help-popover:not([hidden])');
        if (openPopover) {
            openPopover.hidden = true;
            box.querySelector('.cursor-help-btn')?.setAttribute('aria-expanded', 'false');
        }
        const panelRect = panelEl.getBoundingClientRect();
        const boxRect = box.getBoundingClientRect();
        drag = {
            offsetX: point.clientX - boxRect.left,
            offsetY: point.clientY - boxRect.top,
            panelRect,
        };
        document.body.classList.add('cursor-box-dragging');
    };

    const moveBox = (point) => {
        if (!drag) return;
        const rect = panelEl.getBoundingClientRect();
        const maxX = Math.max(0, rect.width - box.offsetWidth - 6);
        const maxY = Math.max(0, rect.height - box.offsetHeight - 6);
        const x = Math.max(6, Math.min(maxX, point.clientX - rect.left - drag.offsetX));
        const y = Math.max(6, Math.min(maxY, point.clientY - rect.top - drag.offsetY));
        this._viewCursors(view).boxPos = { x, y };
        this._applyCursorBoxPosition(panelEl, box, view);
    };

    const endBoxDrag = () => {
        if (!drag) return;
        drag = null;
        document.body.classList.remove('cursor-box-dragging');
    };

    // The readout box is moved out of the way of the curve it is about, which
    // a finger needs at least as much as a mouse does.
    box.addEventListener('mousedown', event => startBoxDrag(event, event));
    box.addEventListener('touchstart', (event) => {
        if (event.touches.length !== 1) return;
        startBoxDrag(event, pointerPoint(event));
    }, { passive: false });
    document.addEventListener('mousemove', event => moveBox(event));
    document.addEventListener('touchmove', (event) => {
        if (!drag) return;
        event.preventDefault();
        moveBox(pointerPoint(event));
    }, { passive: false });
    document.addEventListener('mouseup', endBoxDrag);
    document.addEventListener('touchend', endBoxDrag);
    document.addEventListener('touchcancel', endBoxDrag);
};

proto._hideCursorViewBox = function(panelEl, viewId) {
    const box = this._cursorViewBoxElement(panelEl, viewId);
    if (box) box.style.display = 'none';
};

proto._hideCursorBox = function(panelEl) {
    panelEl?.querySelectorAll('.cursor-info-box').forEach(box => {
        box.style.display = 'none';
    });
};

/** Add hidden marker trace(s) for hover sync. Called once after newPlot. */
proto._initMarkerTrace = function(plot) {
    if (!plot.div) return;

    if (plot.mode === 'timeseries') {
        plot.markerTraceIdx = null;
    } else if (plot.mode === 'phase2d') {
        const traces = plot.phaseTraces.map(pt => ({
            x: [null], y: [null], type: 'scatter', mode: 'markers',
            marker: { size: 10, color: pt.color, line: { color: '#fff', width: 1.5 } },
            showlegend: false, hoverinfo: 'skip', visible: false, name: '__hover__',
        }));
        if (!traces.length) return;
        Plotly.addTraces(plot.div, traces).then(() => {
            const n = plot.div.data.length;
            plot.markerTraceIdx = traces.map((_, i) => n - traces.length + i);
        });
    } else if (plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
        const traces = plot.phaseTraces.map(pt => ({
            x: [null], y: [null], z: [null], type: 'scatter3d', mode: 'markers',
            marker: { size: 5, color: pt.color, line: { color: '#fff', width: 1 } },
            showlegend: false, hoverinfo: 'skip', visible: false, name: '__hover__',
        }));
        if (!traces.length) return;
        Plotly.addTraces(plot.div, traces).then(() => {
            const n = plot.div.data.length;
            plot.markerTraceIdx = traces.map((_, i) => n - traces.length + i);
        });
    }
};

proto._syncTimeseriesMarkerColors = function(plot) {
    if (!plot?.div || plot.mode !== 'timeseries' || !Number.isInteger(plot.markerTraceIdx)) return;
    Plotly.restyle(plot.div, { 'marker.color': [plot.traces.map(t => t.color)] }, [plot.markerTraceIdx]);
};

proto._addOneMarkerTrace = function(plot, pt) {
    if (!plot.div || !pt) return;
    const is3d = plot.mode === 'phase2dt' || plot.mode === 'phase3d';
    const trace = is3d
        ? { x: [null], y: [null], z: [null], type: 'scatter3d', mode: 'markers',
            marker: { size: 5, color: pt.color, line: { color: '#fff', width: 1 } },
            showlegend: false, hoverinfo: 'skip', visible: false, name: '__hover__' }
        : { x: [null], y: [null], type: 'scatter', mode: 'markers',
            marker: { size: 10, color: pt.color, line: { color: '#fff', width: 1.5 } },
            showlegend: false, hoverinfo: 'skip', visible: false, name: '__hover__' };
    Plotly.addTraces(plot.div, trace).then(() => {
        const newIdx = plot.div.data.length - 1;
        if (plot.markerTraceIdx == null) {
            plot.markerTraceIdx = [newIdx];
        } else {
            plot.markerTraceIdx = [...(Array.isArray(plot.markerTraceIdx) ? plot.markerTraceIdx : [plot.markerTraceIdx]), newIdx];
        }
    });
};

// ─── 3D camera views ───────────────────────────────────────────

proto._updateCameraOverlay = function(plot) {
    if (!plot?.cameraOverlayEl || !plot.div) return;
    const camera = plot.div._fullLayout?.scene?.camera || plot.div.layout?.scene?.camera || {};
    const projection = camera.projection?.type || plot.projection || 'orthographic';
    const eye = camera.eye || { x: 1.25, y: 1.25, z: 1.25 };
    const up = camera.up || { x: 0, y: 0, z: 1 };
    const center = camera.center || { x: 0, y: 0, z: 0 };
    const fmtObj = (obj) => `{ x: ${this._fmtCameraNumber(obj.x)}, y: ${this._fmtCameraNumber(obj.y)}, z: ${this._fmtCameraNumber(obj.z)} }`;

    plot.cameraOverlayEl.textContent =
        `camera\n` +
        `projection: ${projection}\n` +
        `eye: ${fmtObj(eye)}\n` +
        `up: ${fmtObj(up)}\n` +
        `center: ${fmtObj(center)}`;
};

proto._fmtCameraNumber = function(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    return n.toFixed(4).replace(/\.?0+$/, '');
};

// A camera preset is a fresh view from that side, zoom included. The zoom is
// the camera distance in perspective but the aspect ratio in orthographic, so
// setting the camera alone undid a perspective zoom and kept an orthographic
// one. Back to the aspect every 3D chart opens with.
proto._sceneViewUpdate3D = function(plot, camera) {
    return {
        'scene.camera': { ...camera, projection: { type: plot.projection || 'orthographic' } },
        ...sceneAspectUpdate(null),
    };
};

proto._setCamera = function(panelId, preset) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;
    const cameras = {
        home:  this._homeCamera3D(plot),
        top:   { eye: { x: 0, y: 0, z: 2 }, center: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } },
        front: { eye: { x: 0,    y: -2,   z: 0    }, center: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 } },
        yz:    { eye: { x: 2,    y: 0,    z: 0    }, center: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 } },
    };
    const cam = cameras[preset] || cameras.home;
    const layoutUpdate = this._sceneViewUpdate3D(plot, cam);
    // Note: don't re-enable autorange here — explicit ranges (set at layout-build time
    // and including origin) are what lets the origin-anchored axis lines render at
    // equal visual length. Re-enabling autorange would let the axis lines themselves
    // expand the scene and break that property.
    Plotly.relayout(plot.div, layoutUpdate).then(() => this._updateCameraOverlay(plot));
};

proto._toggleProjection = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    plot.projection = plot.projection === 'orthographic' ? 'perspective' : 'orthographic';
    if (plot.div) {
        Plotly.relayout(plot.div, { 'scene.camera.projection.type': plot.projection })
            .then(() => this._updateCameraOverlay(plot));
    }
    // Iso / Persp is a View-menu setting now.
    this._syncMarksControls?.(panelId);
};

/**
 * Animate a 90° (or arbitrary angle) rotation of the 3D camera around an axis.
 * axis: 'x', 'y', or 'z'
 * angle: radians to rotate (e.g. Math.PI/2)
 * duration: animation duration in ms
 */
proto._animateRotation = function(panelId, axis, angle, duration) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;

    // Read current camera
    const cam = plot.div.layout?.scene?.camera || {};
    const eye0 = { ...(cam.eye || { x: 1.25, y: 1.25, z: 1.25 }) };
    const up0  = { ...(cam.up  || { x: 0, y: 0, z: 1 }) };
    const center = cam.center || { x: 0, y: 0, z: 0 };

    const rotateVec = (v, theta) => {
        const c = Math.cos(theta), s = Math.sin(theta);
        switch (axis) {
            case 'x': return { x: v.x, y: v.y * c - v.z * s, z: v.y * s + v.z * c };
            case 'y': return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
            case 'z': return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z };
        }
    };

    // Relative eye vector (eye - center)
    const rel0 = { x: eye0.x - center.x, y: eye0.y - center.y, z: eye0.z - center.z };

    const startTime = performance.now();
    const step = () => {
        const elapsed = performance.now() - startTime;
        const t = Math.min(elapsed / duration, 1);
        // Ease in-out
        const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const theta = angle * ease;

        const rel = rotateVec(rel0, theta);
        const up  = rotateVec(up0, theta);

        Plotly.relayout(plot.div, {
            'scene.camera.eye': { x: center.x + rel.x, y: center.y + rel.y, z: center.z + rel.z },
            'scene.camera.up': up,
        });

        if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
};

// ─── Mode buttons injected into panel toolbar ──────────────────

proto._injectModeButtons = function(panelId, panelEl, currentMode) {
    const toolbar = panelEl.querySelector('.layout-panel-toolbar');
    if (!toolbar) return;

    // Remove existing mode buttons if any (re-render case). The analysis group
    // wraps action buttons, so it must be removed too — otherwise its empty
    // shell (with margin/border) accumulates on every toolbar rebuild.
    toolbar.querySelectorAll('.mode-btn-group, .timeseries-tools-group, .view-btn-group, .phase2d-analysis-group, .dashboard-tools-group').forEach(el => el.remove());
    toolbar.querySelectorAll('.panel-action-btn').forEach(el => el.remove());

    const plot = this.plots.get(panelId);
    const timeseriesFamilyModes = new Set(['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend']);
    const phase2dFamilyModes = new Set(['phase2d', 'correlation']);
    const isTimeseriesFamily = timeseriesFamilyModes.has(currentMode);
    const isPhase2dFamily = phase2dFamilyModes.has(currentMode);
    const createAutoscaleButton = () => {
        const button = document.createElement('button');
        button.className = 'layout-toolbar-btn panel-action-btn view-btn panel-autoscale-btn';
        // Keep this icon identical to the global "Auto-fit all plots" action.
        button.textContent = '⛶';
        button.title = i18n.t('viewHome');
        button.disabled = !this._hasContent(plot);
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            this._runWithEagerDetailLoading(
                panelId,
                () => this._autoScalePlot(panelId, this.plots.get(panelId)),
            );
        });
        return button;
    };
    // Per-axis auto-scale (timeseries + 2D): fit X to all data, or fit Y to the
    // data visible in the current X window. SVG icon = two end-bars + a double
    // arrow along the axis (currentColor, so it follows the theme).
    const createAutoscaleAxisButton = (axis) => {
        const button = document.createElement('button');
        button.className = 'layout-toolbar-btn panel-action-btn view-btn panel-autoscale-axis-btn';
        button.innerHTML = axis === 'x'
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5v14M20 5v14"/><path d="M8 12h8M8 12l3-3M8 12l3 3M16 12l-3-3M16 12l-3 3"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14M5 20h14"/><path d="M12 8v8M12 8l-3 3M12 8l3 3M12 16l-3-3M12 16l3-3"/></svg>';
        button.title = i18n.t(axis === 'x' ? 'autoScaleXTitle' : 'autoScaleYTitle');
        button.setAttribute('aria-label', button.title);
        button.disabled = !this._hasContent(plot);
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            this._runWithEagerDetailLoading(
                panelId,
                () => this._autoScalePlotAxis(panelId, this.plots.get(panelId), axis),
            );
        });
        return button;
    };

    // Mode toggle group
    const modeGroup = document.createElement('div');
    modeGroup.className = 'mode-btn-group';

    // One button that names the type that is on, and opens the gallery of
    // types (marks-methods.js, plot-type-gallery.js).
    modeGroup.appendChild(this._createPlotTypeButton(panelId, plot, currentMode));
    toolbar.appendChild(modeGroup);

    // A dashboard has nothing to zoom, measure, compare or listen to: its own
    // card size, and the button that clears the panel.
    if (currentMode === 'dashboard') {
        toolbar.appendChild(this._createDashboardToolsGroup(panelId, plot));
        const clearBtn = document.createElement('button');
        clearBtn.className = 'layout-toolbar-btn panel-action-btn trash-panel-btn';
        clearBtn.textContent = '🗑️';
        clearBtn.title = i18n.t('clearPlot');
        clearBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._clearPanel(panelId);
        });
        toolbar.appendChild(clearBtn);
        return;
    }

    if (isTimeseriesFamily) {
        const timeseriesToolsGroup = document.createElement('div');
        timeseriesToolsGroup.className = 'timeseries-tools-group';

        timeseriesToolsGroup.appendChild(createAutoscaleButton());
        // Per-axis auto-fit for the whole timeseries family (fits the analysis
        // pane in the analysis modes). Heatmap's vertical axis is a fixed
        // categorical axis, so it gets the horizontal button only.
        timeseriesToolsGroup.appendChild(createAutoscaleAxisButton('x'));
        if (currentMode !== 'heatmap') {
            timeseriesToolsGroup.appendChild(createAutoscaleAxisButton('y'));
        }

        // NaN/Inf, Gaps, Repeated and Samples live in the Marks dropdown
        // (docs/marks-menu-nan-gaps-design.md); how the axes read the data —
        // log scales, Stack, Y2, the line shape — in the View one beside it.
        timeseriesToolsGroup.appendChild(this._createMarksButton(panelId, plot));
        timeseriesToolsGroup.appendChild(this._createViewButton(panelId, plot));

        // Fourier, Histogram, Heatmap, Profile and Integral: one Analysis
        // dropdown, whose button names the analysis that is on.
        timeseriesToolsGroup.appendChild(this._createAnalysisButton(panelId, plot));
        toolbar.appendChild(timeseriesToolsGroup);
    }

    // Contextual view buttons. In 2D modes this group contains Autoscale and
    // 1:1; 3D modes add their camera/projection controls after Autoscale.
    const viewGroup = document.createElement('div');
    viewGroup.className = 'view-btn-group';
    const supportsEqualAspect2D = this._supportsEqualAspect2D(plot);
    const show3DControls = this._is3D(currentMode) || this._isStateAnim3D(plot);
    viewGroup.style.display = (show3DControls || supportsEqualAspect2D || isPhase2dFamily) ? '' : 'none';

    if (!isTimeseriesFamily) {
        viewGroup.appendChild(createAutoscaleButton());
        // phase2d (incl. Curve fit) and Correlation share the 2D pair view, so
        // both get the per-axis auto-fit buttons.
        if (currentMode === 'phase2d' || currentMode === 'correlation') {
            viewGroup.appendChild(createAutoscaleAxisButton('x'));
            viewGroup.appendChild(createAutoscaleAxisButton('y'));
        }
    }

    // How the view reads the data — 2D: display, marker size/opacity, 1:1, log
    // axes; 2D animation: 1:1; 3D: projection, camera presets, rotations — all
    // live in the View menu. Correlation's axes are fixed by what it shows, so
    // its menu only goes back to the last view.
    if (currentMode === 'phase2d' || currentMode === 'state-anim' || currentMode === 'correlation' || this._is3D(currentMode)) {
        viewGroup.appendChild(this._createViewButton(panelId, plot));
    }

    // Correlation and Curve fit: the 2D plot's Analysis menu, after View, the
    // same button and gallery the time series has.
    if (isPhase2dFamily) viewGroup.appendChild(this._createAnalysisButton(panelId, plot));

    toolbar.appendChild(viewGroup);

    // Compare (overlay traces from other files) — left of CSV
    const compareBtn = document.createElement('button');
    compareBtn.className = 'layout-toolbar-btn panel-action-btn compare-files-btn';
    compareBtn.textContent = '⧉';
    compareBtn.title = i18n.t('compareFiles');
    const canCompare = this._hasContent(plot)
        && plot.mode !== 'state-anim'
        && plot.mode !== 'fft'
        && plot.mode !== 'heatmap'
        && plot.mode !== 'temporal-profile'
        && plot.mode !== 'integral'
        && plot.mode !== 'curve-fit'
        && plot.mode !== 'trend'
        && plot.mode !== 'correlation'
        && this.files.size > 1;
    compareBtn.disabled = !canCompare;
    compareBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._compareAcrossFiles(panelId);
    });
    toolbar.appendChild(compareBtn);

    const cursorBtn = document.createElement('button');
    cursorBtn.className = 'layout-toolbar-btn panel-action-btn cursor-btn' + (this._anyCursorEnabled(plot) ? ' active' : '');
    cursorBtn.textContent = 'A|B';
    cursorBtn.title = i18n.t('cursorsToggle');
    cursorBtn.disabled = !(this._hasContent(plot) && this._plotSupportsCursors(plot));
    cursorBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleCursors(panelId);
    });
    toolbar.appendChild(cursorBtn);

    // Listen to what the panel is showing. Next to A|B because both are tools
    // over the same time data — and because the strip it opens reads the same
    // selection the analysis modes use.
    const audioBtn = document.createElement('button');
    audioBtn.className = 'layout-toolbar-btn panel-action-btn panel-audio-btn' + (plot?.audio?.open ? ' active' : '');
    audioBtn.textContent = '🔊';
    // Optional-chained like the other cross-module toolbar hooks: without the
    // audio module installed the button stays disabled rather than throwing.
    audioBtn.title = this._audioButtonTitle?.(plot) || i18n.t('audioToggle');
    audioBtn.disabled = !this._audioPanelPlayable?.(plot);
    audioBtn.setAttribute('aria-pressed', String(!!plot?.audio?.open));
    audioBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleAudioStrip(panelId);
    });
    toolbar.appendChild(audioBtn);

    // Quick numeric summary for reports and lab analysis
    const statsBtn = document.createElement('button');
    statsBtn.className = 'layout-toolbar-btn panel-action-btn panel-stats-btn';
    statsBtn.textContent = 'Σ';
    statsBtn.title = i18n.t('panelStats');
    statsBtn.disabled = !this._hasContent(plot);
    statsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showPanelStats(panelId);
    });
    toolbar.appendChild(statsBtn);

    // Export button - pushed to far right, 🗑️ follows immediately after. It
    // opens the export dialog (CSV data, or the plot as PNG / SVG) rather than
    // writing a file on click, so the icon says "download", not "CSV".
    const exportBtn = document.createElement('button');
    exportBtn.className = 'layout-toolbar-btn panel-action-btn panel-export-btn';
    exportBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>';
    exportBtn.title = i18n.t('exportPanel');
    exportBtn.setAttribute('aria-label', exportBtn.title);
    exportBtn.disabled = !this._hasContent(plot);
    exportBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._openExportDialog(panelId);
    });
    toolbar.appendChild(exportBtn);

    // Clear button — immediately right of the export button
    const clearBtn = document.createElement('button');
    clearBtn.className = 'layout-toolbar-btn panel-action-btn trash-panel-btn';
    clearBtn.textContent = '🗑️';
    clearBtn.title = i18n.t('clearPlot');
    clearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._clearPanel(panelId);
    });
    toolbar.appendChild(clearBtn);
};

proto._toggleTimeseriesAnalysisMode = function(panelId, analysisMode) {
    if (!['fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(analysisMode)) return;
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const targetMode = plot.mode === analysisMode ? 'timeseries' : analysisMode;
    this._requestModeChange(panelId, targetMode);
};

proto._requestModeChange = function(panelId, mode, stateAnimDim = null) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const nextDim = mode === 'state-anim' ? (stateAnimDim || plot.stateAnimDim || 2) : plot.stateAnimDim;
    if (plot.mode === mode && plot.stateAnimDim === nextDim) {
        this._dismissModeChangeWarning(panelId);
        return;
    }
    const timeTraceModes = new Set(['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'dashboard']);
    const preservesTimeTraces = timeTraceModes.has(plot.mode) && timeTraceModes.has(mode);
    if (preservesTimeTraces) {
        this._setMode(panelId, mode, stateAnimDim, { preserveTimeTraces: true });
        return;
    }
    // phase2d ↔ correlation keep the shared pair list; switch without warning.
    const phasePairModes = new Set(['phase2d', 'correlation']);
    if (phasePairModes.has(plot.mode) && phasePairModes.has(mode)) {
        this._setMode(panelId, mode, stateAnimDim);
        return;
    }
    if (!this._hasContent(plot)) {
        this._setMode(panelId, mode, stateAnimDim);
        return;
    }
    this._showModeChangeWarning(panelId, mode, stateAnimDim);
};

proto._showModeChangeWarning = function(panelId, mode, stateAnimDim = null) {
    const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
    if (!panelEl) return;

    panelEl.querySelector('.mode-change-warning-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.className = 'mode-change-warning-overlay';
    overlay.addEventListener('click', e => e.stopPropagation());
    overlay.addEventListener('pointerdown', e => e.stopPropagation());
    overlay.addEventListener('pointermove', e => e.stopPropagation());
    overlay.addEventListener('wheel', e => {
        e.preventDefault();
        e.stopPropagation();
    }, { passive: false });

    const warning = document.createElement('div');
    warning.className = 'mode-change-warning';
    warning.setAttribute('role', 'status');
    warning.addEventListener('click', e => e.stopPropagation());

    const text = document.createElement('div');
    text.className = 'mode-change-warning-text';
    text.dataset.i18n = 'modeChangeClearsTracesWarning';
    text.textContent = i18n.t('modeChangeClearsTracesWarning');
    warning.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'mode-change-warning-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'mode-change-warning-btn';
    cancelBtn.dataset.i18n = 'cancel';
    cancelBtn.textContent = i18n.t('cancel');
    cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._dismissModeChangeWarning(panelId);
    });

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'mode-change-warning-btn confirm';
    confirmBtn.dataset.i18n = 'modeChangeConfirm';
    confirmBtn.textContent = i18n.t('modeChangeConfirm');
    confirmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._dismissModeChangeWarning(panelId);
        this._setMode(panelId, mode, stateAnimDim);
    });

    actions.append(cancelBtn, confirmBtn);
    warning.appendChild(actions);
    overlay.appendChild(warning);
    panelEl.appendChild(overlay);
};

proto._dismissModeChangeWarning = function(panelId) {
    const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
    panelEl?.querySelector('.mode-change-warning-overlay')?.remove();
};

proto._updateModeButtons = function(panelEl, activeMode) {
    const panelId = panelEl.dataset.id;
    const plot = panelId ? this.plots.get(panelId) : null;
    this._applyPlotTypeButtonState(plot, panelEl.querySelector('.plot-type-btn'), activeMode);
    this._applyAnalysisButtonState(plot, panelEl.querySelector('.timeseries-analysis-menu-btn'));
};

proto._toggle3DViewButtons = function(panelEl, show) {
    const group = panelEl.querySelector('.view-btn-group');
    if (group) group.style.display = show ? '' : 'none';
};

proto._toggleTimeseriesStack = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'timeseries') return;
    plot.timeseriesStacked = !plot.timeseriesStacked;
    if (plot.timeseriesStacked && plot.timeseriesY2Enabled) {
        plot.timeseriesY2Enabled = false;
        plot.traces.forEach(trace => { trace.axis = 'y'; });
    }
    const capturedView = plot.div ? this._capturePlotView(plot) : null;
    let restoreView = null;
    if (capturedView?.mode === '2d') {
        const traceSeries = [];
        const yArrays = [];
        for (const trace of plot.traces.filter(t => this._isVisible(t))) {
            const data = this.files.get(trace.fileId)?.data;
            const variable = data?.variables?.[trace.varName];
            if (!variable || variable.kind === 'parameter') continue;
            const x = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
            const y = this._getTransformedVariableData(trace.fileId, trace.varName);
            traceSeries.push({ x, y });
            yArrays.push(y);
        }
        const yExtent = this._timeseriesYExtentForSeries(plot, traceSeries, yArrays, capturedView.xRange);
        restoreView = {
            ...capturedView,
            yRange: this._padAxisRange(yExtent, this._axisIsLog(plot, 'y')),
        };
    }


    if (plot.div) {
        this._rebuildPanel(panelId, { restoreView: restoreView || capturedView });
    } else {
        this._refreshActionBtns(panelId);
    }
    this._syncMarksControls(panelId);
};

/**
 * Log Y (or log Y2) on a time plot. The X window stays; the toggled axis is
 * refitted to what that window shows, because a range kept in data units
 * means nothing in decades and back. Values a log axis cannot show (0 and
 * below) are left out of the fit and counted in the notice.
 */
proto._toggleTimeseriesLogAxis = function(panelId, axis = 'y') {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'timeseries') return;
    if (axis === 'y2' && !plot.timeseriesY2Enabled) return;
    const key = axis === 'y2' ? 'timeseriesY2Log' : 'timeseriesYLog';
    const capturedView = plot.div ? this._capturePlotView(plot) : null;
    plot[key] = !plot[key];
    let restoreView = capturedView;
    if (capturedView?.mode === '2d') {
        const traceSeries = [];
        const yArrays = [];
        for (const trace of plot.traces.filter(t => this._isVisible(t) && this._traceYAxis(t, plot) === axis)) {
            const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
            if (!variable || variable.kind === 'parameter') continue;
            const x = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
            const y = this._getTransformedVariableData(trace.fileId, trace.varName);
            traceSeries.push({ x, y });
            yArrays.push(y);
        }
        const plotLike = axis === 'y2' ? { ...plot, timeseriesStacked: false } : plot;
        const extent = this._timeseriesYExtentForSeries(plotLike, traceSeries, yArrays, capturedView.xRange, axis);
        const isLog = this._axisIsLog(plot, axis);
        const rangeKey = axis === 'y2' ? 'y2Range' : 'yRange';
        // Nothing positive in the window: 0.1 to 10 rather than an autorange
        // over values a log axis cannot draw.
        restoreView = {
            ...capturedView,
            [rangeKey]: this._padAxisRange(extent, isLog) || (isLog ? [-1, 1] : null),
        };
    }
    if (plot.div) this._rebuildPanel(panelId, { restoreView });
    else this._refreshActionBtns(panelId);
    this._syncMarksControls(panelId);
};

/** Log X / log Y on the 2D view. Both axes are refitted, in the new scales. */
proto._togglePhase2dLogAxis = function(panelId, axis = 'y') {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'phase2d') return;
    const key = axis === 'x' ? 'phase2dXLog' : 'phase2dYLog';
    plot[key] = !plot[key];
    // 1:1 cannot hold between a log axis and a linear one.
    if (plot.equalAspect2D && !this._equalAspectAllowed(plot)) plot.equalAspect2D = false;
    if (plot.div) this._rebuildPanel(panelId);
    else this._refreshActionBtns(panelId);
    this._syncMarksControls(panelId);
};

/**
 * How many finite values the panel's log axes cannot draw (0 or below), over
 * everything the panel shows. The data is not changed; the notice says so
 * and points at abs() for the magnitude.
 *
 * In-memory files are counted here. A memory-saving (DuckDB) file only holds
 * an overview sample in memory, so its rows are returned as `lazy` items for
 * an exact count in SQL (see _refreshLogAxisNotice); `approx` is what the
 * overview says, the fallback when that query cannot run.
 */
proto._logAxisHiddenCount = function(plot) {
    const out = { hidden: 0, approx: 0, lazy: new Map() };
    if (!plot) return out;
    const sign = (fileId, name) => (this.isVariableSignInverted?.(fileId, name) ? -1 : 1);
    const lazyItem = (fileId, item) => {
        if (!out.lazy.has(fileId)) out.lazy.set(fileId, []);
        out.lazy.get(fileId).push(item);
    };
    const isLazy = (fileId) => !!this.files.get(fileId)?.data?._duckdb;
    if (plot.mode === 'timeseries') {
        for (const trace of plot.traces || []) {
            if (!this._isVisible(trace)) continue;
            if (!this._axisIsLog(plot, this._traceYAxis(trace, plot))) continue;
            const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
            if (!variable || variable.kind === 'parameter' || this._isStateBandVariable?.(variable)) continue;
            const values = this._getTransformedVariableData(trace.fileId, trace.varName);
            let n = 0;
            for (const value of values || []) {
                const v = Number(value);
                if (Number.isFinite(v) && v <= 0) n++;
            }
            if (isLazy(trace.fileId)) {
                out.approx += n;
                const term = { name: trace.varName, sign: sign(trace.fileId, trace.varName) };
                lazyItem(trace.fileId, { finite: [term], nonPositive: [term] });
            } else {
                out.hidden += n;
            }
        }
    } else if (plot.mode === 'phase2d') {
        const xLog = this._axisIsLog(plot, 'x');
        const yLog = this._axisIsLog(plot, 'y');
        if (!xLog && !yLog) return out;
        for (const pt of plot.phaseTraces || []) {
            if (!this._isVisible(pt)) continue;
            // Every row, not the drawn (decimated) points: the note counts values.
            const xs = this._getTransformedVariableData(pt.fileId, pt.x);
            const ys = this._getTransformedVariableData(pt.fileId, pt.y);
            const n = Math.min(xs?.length || 0, ys?.length || 0);
            let count = 0;
            for (let i = 0; i < n; i++) {
                const x = Number(xs[i]);
                const y = Number(ys[i]);
                if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
                if ((xLog && x <= 0) || (yLog && y <= 0)) count++;
            }
            if (isLazy(pt.fileId)) {
                out.approx += count;
                const tx = { name: pt.x, sign: sign(pt.fileId, pt.x) };
                const ty = { name: pt.y, sign: sign(pt.fileId, pt.y) };
                lazyItem(pt.fileId, {
                    finite: [tx, ty],
                    nonPositive: [...(xLog ? [tx] : []), ...(yLog ? [ty] : [])],
                });
            } else {
                out.hidden += count;
            }
        }
    }
    return out;
};

/**
 * The "N values ≤ 0 not shown" pill over a panel with a log axis. Called from
 * every time-series refresh, so the count is only taken again when what it
 * depends on — the log axes, the traces on them, their data — has changed.
 * A memory-saving file is counted exactly in DuckDB; until that answer is in
 * (or if the query cannot run) the overview's count is shown as approximate.
 */
proto._refreshLogAxisNotice = function(plot) {
    const panelEl = plot?.div?.closest?.('.layout-panel');
    if (!panelEl) return;
    const signOf = (fileId, name) => (this.isVariableSignInverted?.(fileId, name) ? '-' : '+');
    const onLog = (plot.mode === 'timeseries'
        ? (plot.traces || []).filter(t => this._isVisible(t) && this._axisIsLog(plot, this._traceYAxis(t, plot)))
            .map(t => `${t.fileId}/${t.varName}:${this._getTransformedVariableData(t.fileId, t.varName)?.length ?? 0}:${signOf(t.fileId, t.varName)}`)
        : (plot.mode === 'phase2d' && (this._axisIsLog(plot, 'x') || this._axisIsLog(plot, 'y'))
            ? [`x${+this._axisIsLog(plot, 'x')}y${+this._axisIsLog(plot, 'y')}`,
                ...(plot.phaseTraces || []).filter(pt => this._isVisible(pt))
                    .map(pt => `${pt.fileId}/${pt.x}${signOf(pt.fileId, pt.x)}/${pt.y}${signOf(pt.fileId, pt.y)}`)]
            : []));
    // A transform (gain, offset, sign) changes which values are ≤ 0.
    const transforms = [...new Set((plot.traces || []).map(t => t.fileId).concat((plot.phaseTraces || []).map(p => p.fileId)))]
        .map(fileId => JSON.stringify(this._fileTransform?.(fileId) || null));
    const signature = `${plot.mode}|${onLog.join(',')}|${transforms.join(',')}`;
    if (plot._logAxisNotice?.signature !== signature) {
        const counted = onLog.length ? this._logAxisHiddenCount(plot) : { hidden: 0, approx: 0, lazy: new Map() };
        const notice = {
            signature,
            hidden: counted.hidden + counted.approx,
            approximate: counted.lazy.size > 0,
        };
        plot._logAxisNotice = notice;
        if (counted.lazy.size) this._countLazyLogAxisHidden(plot, notice, counted);
    }
    this._renderLogAxisNotice(plot);
};

// The exact count for memory-saving files, one query per file. Only lands if
// nothing changed in the meantime.
proto._countLazyLogAxisHidden = function(plot, notice, counted) {
    const jobs = [...counted.lazy.entries()].map(([fileId, items]) => {
        const data = this.files.get(fileId)?.data;
        const source = data?._duckdb?.source;
        if (!source?.countNonPositiveRows) return Promise.reject(new Error('noSql'));
        const transform = this._fileTransform?.(fileId) || {};
        // A crop narrows the rows the plot shows; the whole-table count would
        // overstate it, so a cropped file keeps the overview's estimate.
        if (transform.cropStart !== null && transform.cropStart !== undefined) return Promise.reject(new Error('cropped'));
        if (transform.cropEnd !== null && transform.cropEnd !== undefined) return Promise.reject(new Error('cropped'));
        return source.countNonPositiveRows(data, items, { gain: transform.gain, yOffset: transform.yOffset })
            .then(counts => counts.reduce((sum, n) => sum + n, 0));
    });
    Promise.all(jobs).then((sums) => {
        if (plot._logAxisNotice !== notice) return;
        notice.hidden = counted.hidden + sums.reduce((sum, n) => sum + n, 0);
        notice.approximate = false;
        this._renderLogAxisNotice(plot);
    }).catch(() => {
        // The overview's count stays, marked as approximate.
    });
};

proto._renderLogAxisNotice = function(plot) {
    const panelEl = plot?.div?.closest?.('.layout-panel');
    if (!panelEl) return;
    const { hidden = 0, approximate = false } = plot._logAxisNotice || {};
    let pill = panelEl.querySelector('.log-axis-notice');
    if (!hidden) {
        pill?.remove();
        return;
    }
    if (!pill) {
        pill = document.createElement('div');
        pill.className = 'log-axis-notice';
        pill.setAttribute('role', 'status');
        panelEl.appendChild(pill);
    }
    const count = `${approximate ? '≈ ' : ''}${i18n.formatNumber(hidden)}`;
    const text = hidden === 1 && !approximate
        ? i18n.t('logAxisHiddenValue')
        : i18n.t('logAxisHiddenValues').replace('{count}', count);
    pill.textContent = text;
    pill.title = `${text}. ${i18n.t('logAxisHiddenHint')}`
        + (approximate ? ` ${i18n.t('logAxisHiddenApprox')}` : '');
};

proto._toggleCorrelationMode = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    if (plot.mode !== 'phase2d' && plot.mode !== 'correlation') return;
    // _setMode preserves phaseTraces/pending across the phase2d↔correlation pair family.
    this._setMode(panelId, plot.mode === 'correlation' ? 'phase2d' : 'correlation');
};

proto._toggleSamples = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'timeseries') return;
    const capturedView = plot.div ? this._capturePlotView(plot) : null;
    plot.showSamples = !plot.showSamples;
    plot._samplesAutoOn = false;
    plot._sampleMarkerState = null;
    plot._samplesWaiting = null;
    // The pill is shown once, for the refresh this click causes — never on a
    // later zoom. See _refreshSamplesNotice.
    plot._samplesHintPending = !!plot.showSamples;

    if (!plot.showSamples) this._setSamplesNotice(plot, null);

    // Rebuild rather than restyle, like NaN/Inf and Gaps: the rebuilt panel runs
    // the authoritative refresh, which decides the dots against the laid-out axis.
    if (plot.div) this._rebuildPanel(panelId, { restoreView: capturedView });
    else this._refreshActionBtns(panelId);
    this._syncMarksControls(panelId);
};

// How long the Samples pill stays after the click that turned the toggle on.
const SAMPLES_HINT_MS = 3000;

// Why a switched-on Samples toggle has nothing on screen lives on its item in
// the Marks menu, not over the plot: a pill that stayed for as long as the view
// was zoomed out covered the curve the user was looking at.
// `plot._samplesWaiting` is null (dots shown, or toggle off), 'zoom' (zoom in to
// see them) or 'lazy' (a memory-saving file: zooming would not help). The item
// stays checked but reads as "waiting", and its tooltip gives the reason
// (_marksMenuModel).

// The Samples pill. `state`: null → hide; 'zoom' / 'lazy' → as above. Shown
// only right after the click, and it goes by itself after SAMPLES_HINT_MS.
proto._setSamplesNotice = function(plot, state) {
    if (plot?._samplesHintTimer) {
        clearTimeout(plot._samplesHintTimer);
        plot._samplesHintTimer = 0;
    }
    const panelEl = plot?.div?.closest('.layout-panel');
    if (!panelEl) return;
    let pill = panelEl.querySelector('.samples-zoom-indicator');
    if (state === 'zoom' || state === 'lazy') {
        if (!pill) {
            pill = document.createElement('div');
            pill.className = 'lazy-detail-indicator samples-zoom-indicator';
            pill.setAttribute('aria-live', 'polite');
            pill.innerHTML = '<span class="lazy-detail-text"></span>';
            panelEl.appendChild(pill);
        }
        const label = i18n.t(state === 'lazy' ? 'timeseriesSamplesLazy' : 'timeseriesSamplesZoomIn');
        const text = pill.querySelector('.lazy-detail-text');
        if (text) text.textContent = label;
        pill.title = label;
        pill.setAttribute('aria-label', label);
        pill.classList.add('active');
        this._placeSamplesPill(panelEl, pill);
        plot._samplesHintTimer = setTimeout(() => {
            plot._samplesHintTimer = 0;
            this._setSamplesNotice(plot, null);
        }, SAMPLES_HINT_MS);
    } else if (pill) {
        pill.classList.remove('active');
        pill.remove();
    }
};

// The pill shows right after the click that turned Samples on, while the Marks
// menu is still open — and the menu, drawn above the panel, hid it whenever it
// sat over the middle of the plot. Then the pill goes beside the menu, level
// with the Samples item: to its right, or its left, or under it when the
// panel is too narrow for either. Otherwise it keeps its usual place.
proto._placeSamplesPill = function(panelEl, pill) {
    pill.style.left = '';
    pill.style.top = '';
    pill.style.transform = '';
    const menu = document.querySelector('.timeseries-marks-menu:not(.panel-view-menu):not(.panel-gallery-menu)');
    if (!menu?.isConnected) return;
    const menuRect = menu.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    if (!menuRect.width || !pillRect.width) return;
    const overlaps = pillRect.left < menuRect.right && pillRect.right > menuRect.left
        && pillRect.top < menuRect.bottom && pillRect.bottom > menuRect.top;
    if (!overlaps) return;
    const panelRect = panelEl.getBoundingClientRect();
    const row = menu.querySelector('.marks-item-samples')?.getBoundingClientRect() || menuRect;
    const gap = 8;
    let left;
    let top = (row.top + row.bottom) / 2 - pillRect.height / 2;
    if (menuRect.right + gap + pillRect.width <= panelRect.right - 4) {
        left = menuRect.right + gap;
    } else if (menuRect.left - gap - pillRect.width >= panelRect.left + 4) {
        left = menuRect.left - gap - pillRect.width;
    } else {
        left = Math.max(panelRect.left + 4, Math.min(panelRect.right - 4 - pillRect.width, menuRect.left));
        top = menuRect.bottom + gap;
    }
    pill.style.transform = 'none';
    pill.style.left = `${left - panelRect.left}px`;
    pill.style.top = `${top - panelRect.top}px`;
};

// After a refresh: work out why no dots are on screen, if none are, and show
// it on the button. Traces the legend hides do not count, and neither do those
// that can never have dots — unless they are all there is (then the reason is
// the memory-saving file, not the zoom).
proto._refreshSamplesNotice = function(plot) {
    // Same refresh, same moment: the log axes' "values ≤ 0" count.
    this._refreshLogAxisNotice(plot);
    if (!this._timeseriesSamplesEnabled?.(plot)) {
        if (plot) plot._samplesWaiting = null;
        this._syncMarksControlsForPlot(plot);
        this._setSamplesNotice(plot, null);
        return;
    }
    const visible = plot.traces.filter(t => t.visible !== false && t.visible !== 'legendonly');
    const eligible = visible.filter(t => this._timeseriesSampleMarkersEligible(plot, t));
    const anyShown = eligible.some(t => plot._sampleMarkerState?.get(t) === true);
    const anyLazy = visible.some(t => !!this.files.get(t.fileId)?.data?._duckdb);
    let state = null;
    if (!anyShown) {
        if (eligible.length) state = 'zoom';
        else if (anyLazy) state = 'lazy';
    }
    const changed = plot._samplesWaiting !== state;
    plot._samplesWaiting = state;
    if (changed) this._syncMarksControlsForPlot(plot);

    // The one-off pill: consumed by the first refresh that could judge the
    // dots — one with a laid-out axis, since before that nothing qualifies and
    // the pill would flash while the dots were about to appear.
    if (plot._samplesHintPending && plot.div?._fullLayout?.xaxis?._length > 0) {
        plot._samplesHintPending = false;
        this._setSamplesNotice(plot, state);
    } else if (!state) {
        this._setSamplesNotice(plot, null);
    }
};

proto._toggleRepeated = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'timeseries') return;
    const capturedView = plot.div ? this._capturePlotView(plot) : null;
    plot.showRepeated = !plot.showRepeated;
    plot._repeatedWaiting = null;
    plot._repeatedShapes = [];
    plot._repeatedHintPending = !!plot.showRepeated;
    // Repeated works through the Samples dots when zoomed in (a red ring on
    // each repeated sample), so it turns Samples on with it — and off again
    // with it, unless the user had Samples on already or has touched it since.
    if (plot.showRepeated && !plot.showSamples && !plot.timeseriesStacked) {
        plot.showSamples = true;
        plot._samplesAutoOn = true;
        plot._sampleMarkerState = null;
        plot._samplesWaiting = null;
        plot._samplesHintPending = true;
    } else if (!plot.showRepeated && plot._samplesAutoOn) {
        plot.showSamples = false;
        plot._samplesAutoOn = false;
        plot._sampleMarkerState = null;
        plot._samplesWaiting = null;
        plot._samplesHintPending = false;
        this._setSamplesNotice(plot, null);
    }

    if (!plot.showRepeated) this._setRepeatedNotice(plot, null);

    // Rebuild, like Samples: the marks are laid out against the settled axis
    // by the refresh that follows, and the rings are part of the traces.
    if (plot.div) this._rebuildPanel(panelId, { restoreView: capturedView });
    else this._refreshActionBtns(panelId);
    this._syncMarksControls(panelId);
};

// Same convention as Samples: the Marks menu item carries the state. Disabled
// when no file on the panel repeats an instant — the item itself then answers
// "are there any?" — and "waiting" (checked, dashed, reason in the tooltip)
// while only memory-saving files on the panel could hold repeats. See
// _marksMenuModel.

// The Repeated one-off pill, shown after the click that turns it on when only
// memory-saving files on the panel could hold repeats. (Too far out to see
// the rings is the Samples pill's to say.)
proto._setRepeatedNotice = function(plot, state) {
    if (plot?._repeatedHintTimer) {
        clearTimeout(plot._repeatedHintTimer);
        plot._repeatedHintTimer = 0;
    }
    const panelEl = plot?.div?.closest('.layout-panel');
    if (!panelEl) return;
    let pill = panelEl.querySelector('.repeated-hint-indicator');
    if (state === 'lazy') {
        if (!pill) {
            pill = document.createElement('div');
            pill.className = 'lazy-detail-indicator repeated-hint-indicator';
            pill.setAttribute('aria-live', 'polite');
            pill.innerHTML = '<span class="lazy-detail-text"></span>';
            panelEl.appendChild(pill);
        }
        const label = i18n.t('timeseriesRepeatedLazy');
        const text = pill.querySelector('.lazy-detail-text');
        if (text) text.textContent = label;
        pill.title = label;
        pill.setAttribute('aria-label', label);
        pill.classList.add('active');
        plot._repeatedHintTimer = setTimeout(() => {
            plot._repeatedHintTimer = 0;
            this._setRepeatedNotice(plot, null);
        }, SAMPLES_HINT_MS);
    } else if (pill) {
        pill.classList.remove('active');
        pill.remove();
    }
};

// Compute the Repeated overlay for the current view and remember its shapes
// (they share layout.shapes with the Missing/NaN bands, which are recomputed
// on their own schedule). Returns the relayout fragment, or null when off.
proto._repeatedOverlayUpdate = function(plot) {
    if (plot?.mode !== 'timeseries' || !plot.showRepeated) {
        if (plot) {
            plot._repeatedShapes = [];
            plot._repeatedHoverMarks = [];
            this._cancelRepeatedLazy?.(plot);
        }
        return null;
    }
    const overlay = this._repeatedOverlay(plot);
    plot._repeatedShapes = overlay.shapes;
    plot._repeatedHoverMarks = overlay.hoverMarks;
    plot._repeatedWaiting = overlay.state;
    this._ensureRepeatedHover(plot);
    return { shapes: overlay.shapes };
};

// A lazy file's Repeated marks have arrived (_repeatedLazyMarks, in
// repeated-methods.js, which stays free of Plotly so it loads in Node): redraw
// the bars and the item's state.
proto._repeatedLazyArrived = function(plot) {
    if (!plot?.div || !plot.showRepeated || plot.mode !== 'timeseries') {
        this._syncMarksControlsForPlot?.(plot);
        return;
    }
    if (![...this.plots.values()].includes(plot)) return;
    if (this._repeatedOverlayUpdate(plot)) {
        Plotly.relayout(plot.div, { shapes: this._timeseriesOverlayShapes(plot) });
    }
    this._refreshRepeatedNotice(plot);
};

proto._refreshRepeatedNotice = function(plot) {
    this._syncMarksControlsForPlot(plot);
    if (plot?.mode !== 'timeseries' || !plot.showRepeated) {
        this._setRepeatedNotice(plot, null);
        return;
    }
    const state = plot._repeatedWaiting
        || (this._repeatedAvailability(plot) === 'lazy' ? 'lazy' : null);
    if (plot._repeatedHintPending && plot.div?._fullLayout?.xaxis?._length > 0) {
        plot._repeatedHintPending = false;
        this._setRepeatedNotice(plot, state);
    } else if (!state) {
        this._setRepeatedNotice(plot, null);
    }
};

proto._toggleTimeseriesY2 = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'timeseries') return;
    const capturedView = plot.div ? this._capturePlotView(plot) : null;
    plot.timeseriesY2Enabled = !plot.timeseriesY2Enabled;
    if (plot.timeseriesY2Enabled) {
        plot.timeseriesStacked = false;
    } else {
        plot.traces.forEach(trace => { trace.axis = 'y'; });
    }

    if (plot.div) {
        this._rebuildPanel(panelId, { restoreView: capturedView });
    } else {
        this._refreshActionBtns(panelId);
    }
    this._syncMarksControls(panelId);
};

proto._supportsEqualAspect2D = function(plot) {
    return !!plot && (plot.mode === 'phase2d' || (plot.mode === 'state-anim' && (plot.stateAnimDim || 2) === 2));
};

/**
 * 1:1 needs the two axes on the same scale. Both linear: a unit is a unit.
 * Both log: a decade is a decade — slopes then read true in a log-log plot.
 * One of each has no common scale.
 */
proto._equalAspectAllowed = function(plot) {
    if (plot?.mode !== 'phase2d') return true;
    return !!plot.phase2dXLog === !!plot.phase2dYLog;
};

proto._toggleEqualAspect2D = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!this._supportsEqualAspect2D(plot)) return;
    if (!plot.equalAspect2D && !this._equalAspectAllowed(plot)) return;
    plot.equalAspect2D = !plot.equalAspect2D;
    if (plot.div) {
        const update = plot.equalAspect2D
            ? { 'yaxis.scaleanchor': 'x', 'yaxis.scaleratio': 1 }
            : { 'yaxis.scaleanchor': null, 'yaxis.scaleratio': null, 'xaxis.autorange': true, 'yaxis.autorange': true };
        Plotly.relayout(plot.div, update);
    }
    // 1:1 is a View-menu setting: the button count and the open menu follow.
    this._syncMarksControls?.(panelId);
};

// ─── Placeholder text ──────────────────────────────────────────

proto._updatePlaceholder = function(panelId, panelEl) {
    const placeholder = panelEl.querySelector('.layout-panel-placeholder');
    if (!placeholder) return;

    const plot = this.plots.get(panelId);
    // If plot has content, placeholder is hidden — nothing to update
    if (plot && this._hasContent(plot)) return;

    // Phone layout: nothing is dragged, and there is no Ctrl key or legend
    // Shift+click to explain. One sentence and the way to the signals.
    if (this.compactLayout) {
        placeholder.innerHTML = '';
        const text = document.createElement('span');
        // A 2D or 3D plot is built from signals in roles, an animation from
        // its state variables: say which signal comes next.
        const pending = plot?.phasePending || {};
        const mode = plot?.mode;
        if (mode === 'phase3d' && pending.x && pending.y) {
            text.textContent = i18n.t('compactPendingZ').replace('{x}', pending.x).replace('{y}', pending.y);
        } else if ((mode === 'phase2d' || mode === 'phase2dt' || mode === 'phase3d') && pending.x) {
            text.textContent = i18n.t('compactPendingY').replace('{x}', pending.x);
        } else if (mode === 'phase2d') {
            text.textContent = i18n.t('compactPlaceholderPhase2d');
        } else if (mode === 'phase2dt') {
            text.textContent = i18n.t('compactPlaceholderPhase2dt');
        } else if (mode === 'phase3d') {
            text.textContent = i18n.t('compactPlaceholderPhase3d');
        } else if (mode === 'state-anim') {
            const filled = plot.stateSlots?.x?.length || 0;
            text.textContent = i18n.t('compactStateNext').replace('{slot}', ['x₁', 'x₂', 'x₃'][filled] || 'x₁');
        } else {
            text.textContent = i18n.t('compactPlaceholderEmpty');
        }
        const choose = document.createElement('button');
        choose.type = 'button';
        choose.className = 'compact-placeholder-btn';
        choose.textContent = i18n.t('compactChooseSignals');
        choose.addEventListener('click', (event) => {
            event.stopPropagation();
            this.onCompactChooseSignals?.(panelId);
        });
        placeholder.append(text, choose);
        return;
    }

    const mode = plot ? plot.mode : 'timeseries';
    const pp   = plot ? plot.phasePending : { x: null, y: null, z: null };

    let msg;
    switch (mode) {
        case 'state-anim': {
            const sx = plot ? (plot.stateSlots?.x || []) : [];
            const dim = plot ? (plot.stateAnimDim || 2) : 2;
            msg = sx.length === 0 ? (dim === 3 ? i18n.t('dropState3dMulti') : i18n.t('dropState2dMulti'))
                : sx.length === 1 ? i18n.t('dropStateX2Short')
                : dim === 3 ?        i18n.t('dropStateX3')
                :                    i18n.t('dropVariableHere');
            break;
        }
        case 'phase2d':
            msg = !pp.x ? i18n.t('dropPhase2dMulti') : i18n.t('dropY');
            break;
        case 'phase2dt':
            msg = !pp.x ? i18n.t('dropPhase2dtMulti') : i18n.t('dropYAutoTime');
            break;
        case 'phase3d':
            msg = !pp.x ? i18n.t('dropPhase3dMulti')
                : !pp.y ? i18n.t('dropY')
                :         i18n.t('dropZ');
            break;
        case 'correlation':
            msg = !pp.x ? i18n.t('correlationDropX') : i18n.t('correlationDropY');
            break;
        case 'fft':
            msg = i18n.t('dropFftMulti');
            break;
        case 'histogram':
            msg = i18n.t('dropHistogramMulti');
            break;
        case 'heatmap':
            msg = i18n.t('dropHeatmapMulti');
            break;
        case 'temporal-profile':
            msg = i18n.t('temporalProfileDrop');
            break;
        case 'integral':
            msg = i18n.t('integralDrop');
            break;
        case 'curve-fit':
            msg = i18n.t('curveFitDrop');
            break;
        case 'trend':
            msg = i18n.t('trendDrop');
            break;
        case 'dashboard':
            msg = i18n.t('dashboardDrop');
            break;
        default: // timeseries
            msg = i18n.t('dropTimeseriesMulti');
    }
    // A finger has no Ctrl or Shift: on a touch-first device the two hints say
    // how a variable gets here by touch and what a tap on the legend does.
    const touchFirst = isTouchFirst();
    placeholder.innerHTML = `
        <span>${msg}</span>
        <small class="layout-panel-placeholder-hint">${formatPlaceholderHint(touchFirst ? 'dropHintTouch' : 'multiSelectHint')}</small>
        <small class="layout-panel-placeholder-hint">${formatPlaceholderHint(touchFirst ? 'legendHintTouch' : 'legendHint')}</small>
    `;
    // Halfway through a pair: the way out of it, under what to drop next.
    if (pp?.x && PENDING_PAIR_MODES.has(mode)) {
        placeholder.insertBefore(this._pendingCancelButton(panelId), placeholder.children[1] || null);
    }
};

// ─── Helpers ───────────────────────────────────────────────────

}
