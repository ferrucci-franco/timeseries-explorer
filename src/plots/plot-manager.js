import i18n from '../i18n/index.js';
import Modal from '../ui/modal.js';
import { tableText } from '../utils/clipboard.js';
import { formatReadout } from '../utils/readout-format.js';
import Plotly, { onPlotDrawn } from '../vendor/plotly.js';
import { installLegendToggle, resetLegendToggles, syncAllLegendToggles } from '../ui/legend-toggle.js';
import { legendMenuIcon } from '../ui/legend-menu-icons.js';
import { getPlotlyLocale, normalizeAppLanguage } from './plotly-locale.js';
import { expandedAxisRangeForExtent, installPlotDataMethods } from './methods/data-methods.js';
import { installPlotStateMethods } from './methods/state-methods.js';
import { installPlotStateDerivativeMethods } from './methods/state-derivative-methods.js';
import { installPlotStateTrajectoryMethods } from './methods/state-trajectory-methods.js';
import { installPlotInteractionMethods } from './methods/interaction-methods.js';
import { installPlotRepeatedMethods } from './methods/repeated-methods.js';
import { installPlotMarksMethods } from './methods/marks-methods.js';
import { installPlotFftMethods } from './methods/fft-methods.js';
import { installPlotHistogramMethods } from './methods/histogram-methods.js';
import { installPlotHistogramLazyMethods } from './methods/histogram-lazy-methods.js';
import { installPlotStatsLazyMethods } from './methods/stats-lazy-methods.js';
import { installPlotCorrelationMethods } from './methods/correlation-methods.js';
import { installPlotAnalysisBusyMethods } from './methods/analysis-busy-methods.js';
import { installPlotAnalysisRangeMethods } from './methods/analysis-range-methods.js';
import { installPlotAnalysisFitMethods } from './methods/analysis-fit-methods.js';
import { installPlotFitLazyMethods } from './methods/fit-lazy-methods.js';
import { installPlotCursorLazyMethods } from './methods/cursor-lazy-methods.js';
import { installPlotPhase2dFitMethods } from './methods/phase2d-fit-methods.js';
import { installPlotCurveFitMethods } from './methods/curve-fit-methods.js';
import { installPlotTrendMethods } from './methods/trend-methods.js';
import { installPlotTrendLazyMethods } from './methods/trend-lazy-methods.js';
import { installPlotCalendarHeatmapMethods } from './methods/heatmap-methods.js';
import { installPlotTemporalProfileMethods } from './methods/temporal-profile-methods.js';
import { installPlotIntegralMethods } from './methods/integral-methods.js';
import { installPlotIntegralLazyMethods } from './methods/integral-lazy-methods.js';
import { installPlotExportMethods } from './methods/export-methods.js';
import { installPlotAudioMethods } from './methods/audio-methods.js';
import { installPlotAudioLazyMethods } from './methods/audio-lazy-methods.js';
import { installPlotAudioWavMethods } from './methods/audio-wav-methods.js';
import { installPlotViewHistoryMethods } from './methods/view-history-methods.js';
import { installPlotTraceStyleMethods } from './methods/trace-style-methods.js';
import { installPlotSeenColumnsMethods } from './methods/seen-columns-methods.js';
import { installPlotDashboardMethods } from './methods/dashboard-methods.js';
import { installPlotStateBandMethods, STATE_BAND_LEGEND_PX } from './methods/state-band-methods.js';
import { sceneAspectUpdate, sceneZoomAspect } from '../ui/plot-3d-gestures.js';
import { isPythonVariableDrag, readPythonVariableDrag } from '../python/python-drag.js';
import { csvTextCell, csvValueCell } from '../utils/csv-cell.js';
import { streamColumns } from '../data/column-stream.js';
import { concatenatedCsvBlocks, planTimeConcat } from './timeseries-concat.js';

// Pieces of transformed chunks, joined into one block of rows. A time column
// may be formatted text (a plain Array) or numbers (a Float64Array); `rawTime`
// is that same time as numbers, for comparing instants; values are always
// numbers. A block that is one piece of one chunk is served as a view.
function joinCsvRowPieces(pieces, varNames, rows) {
    if (pieces.length === 1) {
        const { chunk, from, to } = pieces[0];
        const view = column => (ArrayBuffer.isView(column) ? column.subarray(from, to) : column.slice(from, to));
        return {
            rows,
            time: view(chunk.time),
            rawTime: view(chunk.rawTime),
            values: new Map(varNames.map(name => [name, view(chunk.values.get(name))])),
        };
    }
    const joinColumn = (select) => {
        const typed = pieces.every(piece => select(piece.chunk) instanceof Float64Array);
        const out = typed ? new Float64Array(rows) : new Array(rows);
        let at = 0;
        for (const { chunk, from, to } of pieces) {
            const column = select(chunk);
            for (let i = from; i < to; i++) out[at++] = column[i];
        }
        return out;
    };
    return {
        rows,
        time: joinColumn(chunk => chunk.time),
        rawTime: joinColumn(chunk => chunk.rawTime),
        values: new Map(varNames.map(name => [name, joinColumn(chunk => chunk.values.get(name))])),
    };
}
import { dropMissingVariablesFromPanels } from '../utils/panel-variables.js';
import { formatMissingCount, seriesStats } from '../utils/series-stats.js';
import { SAMPLE_MARKERS_MIN_PX_ON, SAMPLE_MARKERS_MIN_PX_OFF } from '../utils/sample-markers.js';
import { REPEATED_MARK_MIN_RUN } from '../utils/repeated-marks.js';
import { createExtentCache, scanFiniteExtent } from '../utils/finite-extent.js';
import { finiteRangeExtent, isSortedFiniteAxis, sortedLowerBound, sortedUpperBound } from '../compute/kernels/block-index.js';

/**
 * PlotManager — Plotly chart lifecycle tied to the dynamic layout
 *
 * Panel modes:
 *   'timeseries'  — one or more variables vs time (default)
 *   'phase2d'     — x(t) vs y(t)  → 2-D scatter
 *   'phase2dt'    — x(t) vs y(t) vs t → 3-D scatter (plotly X=time, Y=var x, Z=var y)
 *   'phase3d'     — x(t) vs y(t) vs z(t) → 3-D scatter
 *
 * Panel state per panelId:
 *   { div, mode, traces:[{varName,color}], phaseTraces:[{x,y,z,color}], phasePending:{x,y,z}, resizeObserver }
 */

class PlotManager {
    constructor(parser) {
        this.parser         = parser || null;
        this.plots          = new Map();
        this.files          = new Map();   // fileId → { name, data }
        this.activeFileId   = null;
        this.theme          = 'light';
        this.language       = 'en';
        this.syncAxes       = true;
        this.legendPosition = 'overlay';
        this.legendOverlayCorner = 'tl';
        this.timeseriesVisualMaxPoints = PlotManager.DEFAULT_VISUAL_MAX_POINTS_TIMESERIES;
        this.phaseVisualMaxPoints = PlotManager.DEFAULT_VISUAL_MAX_POINTS_PHASE;
        this.relayoutRefreshMode = 'auto';
        this._syncing       = false;
        this._syncSourcePanelId = null;
        this._pendingAxisSync = null;
        this.syncHover      = false;
        this.hoverInfoCorner = 'bl';
        this.hoverProximity = true;
        // Name in the hover the parameters that tell one run from another (#51).
        // Costs nothing until two files are loaded and something actually
        // differs between them, so it is on.
        this.hoverRunParameters = true;
        this.mouseWheelZoom = true;
        this.legendUnits    = false;
        this.liveViewDefaults = {
            timeseries: { xMode: 'pin-start', windowSeconds: 60, yMode: 'expand' },
            phase: { viewMode: 'keep' },
        };
        this._hovering      = false;

        this.onPanelMount   = (id, el) => this._mountPanel(id, el);
        this.onPanelUnmount = (id)     => this._unmountPanel(id);
        // A layout re-render throws every panel element away and builds new
        // ones. The panel *state* survives (that is what makes it a re-render
        // and not a close), but everything the chart hung off the old DOM does
        // not, so it has to be torn down first — same teardown a close does,
        // minus dropping the state.
        this.onPanelDetach  = (id)     => this._destroyChart(id);
        // Optional app hook for a dragged time axis (abscissa). The viewer opens
        // the time-axis inspector and resolves to nothing — a time axis is never
        // plotted as a trace. Kept as a hook (rather than a plain filter) so the
        // drop still has a chance to react. When absent, drops are ignored.
        this.onTimeAxisVariableDrop = null;
        // A Python variable dropped on a panel: (panelId, panelEl, { name, column }, { axis }).
        this.onPythonVariableDrop = null;
        // The signals of a pair come from two files ({ names, fileId, other: { name, fileId } }):
        // resolves to the pair in one file ({ names, name, fileId }), or null.
        this.onPairAcrossFiles = null;
        // Optional app hook for work that blocks long enough to need saying so.
        // Given { title, hint, token }, returns { progress(text), close() }.
        // When absent the work still runs; it just runs silently.
        this.onBusyOverlay = null;
        // Optional app hooks for Shift+click in the Marks/View menus, which
        // gives every time plot the option just picked (marks-methods.js): the
        // plots of the tabs off screen are the app's, not this manager's.
        // onApplyToAllPlots({ key, value } | { lineShape } | { liveView: { family,
        // patch } }), the last from setGlobalLiveViewPolicy; the other says
        // whether there are such plots at all.
        this.onApplyToAllPlots = null;
        this.applyToAllReachesOtherTabs = null;
        // Optional app hooks for the Dashboard mode (dashboard-methods.js):
        // whether a file is being followed by Live Update (its cards say LIVE),
        // and a variable's unit changed from a card (the sidebar shows units).
        this.isFileLive = null;
        this.onVariableUnitChanged = null;
        // Ctrl+Z: back to the previous zoom/pan view (view-history-methods.js).
        this._installViewUndoShortcut();
        // A finger pans a 3D scene after a slow double tap, in every layout:
        // one finger orbits and two zoom, so without it a touch screen had
        // no way to move the view (ui/plot-3d-gestures.js).
        onPlotDrawn(div => this._installTouchScenePan(div));
        // The show/hide button on every overlay legend (ui/legend-toggle.js).
        onPlotDrawn(div => installLegendToggle(div));
    }

    _installTouchScenePan(div) {
        if (!div || div._touchScenePan) return;
        div._touchScenePan = () => {
            const plot = [...this.plots.values()].find(p => p.div === div);
            const is3D = !!plot && (this._is3D(plot.mode) || this._isStateAnim3D(plot));
            return is3D ? { hint: i18n.t('scenePanHint') } : null;
        };
    }

    // ─── Public API ────────────────────────────────────────────────

    /** Active file's data — used as fallback / for addTrace validation */
    get data() {
        return this.activeFileId ? (this.files.get(this.activeFileId)?.data ?? null) : null;
    }

    addFile(fileId, name, data, transform = null, options = {}) {
        const wasOne = this.files.size === 1;
        this.files.set(fileId, {
            name,
            data,
            transform: this._normalizeFileTransform(transform),
            invertedVariables: new Set(),
            _transformCache: null,
            // Counts every change to what this file's panels draw (its data,
            // a transform, a variable's values or name). A tab off screen keeps
            // its panels as they were drawn, and compares this to know whether
            // they still are (app/methods/tab-methods.js).
            dataEpoch: 0,
        });
        this.activeFileId = fileId;
        // Opened with its time shown as the row number (a saved view): read by row.
        this._syncLazyRowAxis?.(fileId);
        // If going 1→2 files, rebuild all panels so legend labels gain
        // [filename]. Nothing is drawn that was not drawn before, so the view
        // each panel is showing stays.
        if (wasOne && !options.deferRebuild) this._rebuildAllPanels({ preserveView: true });
    }

    setActiveFile(fileId) {
        if (this.files.has(fileId)) this.activeFileId = fileId;
    }

    removeFile(fileId, options = {}) {
        const goingToOne = this.files.size === 2;
        const affectedPanels = new Set();

        for (const [panelId, plot] of this.plots) {
            if (['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode)) {
                const before = plot.traces.length;
                plot.traces = plot.traces.filter(t => t.fileId !== fileId);
                if (plot.traces.length < before) {
                    this._cancelPanelAnalysis?.(panelId, plot, 'File removed');
                    affectedPanels.add(panelId);
                }
            } else {
                const before = plot.phaseTraces.length;
                plot.phaseTraces = plot.phaseTraces.filter(t => t.fileId !== fileId);
                if (plot.phaseTraces.length < before) {
                    this._cancelPanelAnalysis?.(panelId, plot, 'File removed');
                    affectedPanels.add(panelId);
                }
                if (plot.phasePending?.fileId === fileId) {
                    plot.phasePending = { x: null, y: null, z: null, fileId: null };
                }
            }
        }

        // A closed file must not keep sounding, and its samples must not be
        // held by a buffer built from them.
        this.stopAudioPlayback?.();
        this.files.delete(fileId);
        if (this.activeFileId === fileId) {
            this.activeFileId = this.files.size > 0 ? [...this.files.keys()][0] : null;
        }

        // Closing several files in one go (a source and the datasets derived
        // from it) rebuilds once, at the end: back-to-back rebuilds of the same
        // panel race inside Plotly.
        if (options.deferRebuild) return;
        // If going 2→1, rebuild all (legend labels lose [filename]); else
        // rebuild affected only. No view is preserved here: a panel may have
        // lost traces, and with `rebuildAll` (a cascaded close) the panels the
        // earlier, deferred removals emptied are not in `affectedPanels`, so
        // there is no telling which ones still describe their data.
        if (goingToOne || options.rebuildAll) {
            this._rebuildAllPanels();
        } else {
            for (const id of affectedPanels) this._rebuildPanel(id);
        }
    }

    updateFileData(fileId, newData, options = {}) {
        const entry = this.files.get(fileId);
        if (!entry) return;
        const previousData = entry.data;
        entry.data = newData;
        entry._transformCache = null;
        entry.dataEpoch = (entry.dataEpoch || 0) + 1;
        // A lazy file shown against its row number is read by row (row mode).
        this._syncLazyRowAxis?.(fileId);
        // Units set from a dashboard card are the user's: data read again keeps them.
        this._applyUnitOverrides?.(fileId);
        // A lazy (DuckDB-backed) dataset owns a view, a registered file handle and
        // a File snapshot pinned in the ~3 GB WASM worker. Replacing it here — a
        // Reload, or an adjust-CSV re-parse, both of which register a FRESH lazy
        // dataset — used to abandon all of that: nothing dropped the old view, so
        // every Reload of a 100 MB+ CSV added one more until parse queries ran the
        // worker out of memory. removeFile already honours this contract.
        //
        // Only when the old data really is being replaced: liveAppend mutates the
        // dataset in place and hands the same object (and the same _duckdb meta)
        // straight back, so releasing there would drop the live view.
        if (previousData && previousData !== newData
            && previousData._duckdb && previousData._duckdb !== newData?._duckdb) {
            const stale = previousData;
            Promise.resolve(stale._duckdb.source?.release?.(stale))
                .catch(err => console.warn('Could not release the previous lazy dataset.', err));
        }
        // What the new data no longer has cannot stay on a panel. Done before
        // the rebuild below, so each panel is redrawn from what is really there.
        const { dropped, panels } = this._dropTracesForMissingVariables(fileId, newData);
        // Rebuild every panel that has at least one trace from this file — and
        // every panel something was just taken off, which may no longer have
        // one.
        for (const [panelId, plot] of this.plots) {
            const uses = plot.traces.some(t => t.fileId === fileId) ||
                         plot.phaseTraces.some(t => t.fileId === fileId) ||
                         plot.stateSlots?.fileId === fileId;
            if (!uses && !panels.has(panelId)) continue;
            // The missing-data / sampling-gap overlays memoize by a time-only
            // signature, which does not change when a data tool alters a
            // variable's VALUES (e.g. NaN -> interpolated). Drop those caches so
            // the bands recompute against the new data instead of persisting.
            plot._missSig = null; plot._missCache = null;
            plot._fftGapsSig = null; plot._fftGapsCache = null;
            // A dashboard's cards stay; their values are read again. Rebuilding
            // them on every Live Update poll would drop a card being dragged
            // or edited.
            if (plot.mode === 'dashboard' && plot.dashboardEl && !panels.has(panelId)) {
                this._refreshDashboard(panelId);
                continue;
            }
            if (plot.mode === 'temporal-profile') {
                this._invalidateTemporalProfileForDataChange?.(plot, fileId);
            }
            if (plot.mode === 'integral') {
                this._invalidateIntegralForDataChange?.(plot);
            }
            // A lazy Heatmap must not silently re-scan a multi-GB file on every
            // live poll: flag it dirty and let the user click Update. Eager
            // Heatmaps and every other mode recompute as before.
            if (options.liveAppend
                && plot.mode === 'heatmap'
                && plot.traces.some(t => t.fileId === fileId && !!this.files.get(t.fileId)?.data?._duckdb)) {
                this._markCalendarHeatmapDirty?.(panelId);
                continue;
            }
            // Same guard for lazy Correlation: a DuckDB pair must not re-run its
            // aggregate query on every live poll. Flag dirty and let the user
            // click Update. Eager pairs recompute via the rebuild below.
            if (options.liveAppend
                && plot.mode === 'correlation'
                && plot.phaseTraces.some(t => t.fileId === fileId && !!this.files.get(t.fileId)?.data?._duckdb)) {
                this._markCorrelationDirty?.(panelId);
                continue;
            }
            // Same guard for a lazy 2D Curve Fit: a DuckDB fit pair must not
            // re-run its aggregate query on every live poll. Flag dirty and let
            // the user click Update.
            if (options.liveAppend
                && plot.mode === 'phase2d'
                && plot.phase2d?.fitEnabled
                && plot.phaseTraces.some(t => t.fileId === fileId
                    && this._phase2dPairModel?.(t) !== 'none'
                    && !!this.files.get(t.fileId)?.data?._duckdb)) {
                this._markPhase2dFitDirty?.(panelId);
                continue;
            }
            const captured = this._capturePlotView(plot);
            const restoreView = options.liveAppend
                ? this._liveAppendRestoreView(plot, fileId, captured, previousData, newData)
                : captured;
            if (options.liveAppend && !panels.has(panelId)
                && this._liveAppendUpdateInPlace(panelId, plot, restoreView)) continue;
            this._rebuildPanel(panelId, { restoreView });
        }
        return dropped;
    }

    // Thin wrapper: the rule itself is pure and lives in utils, so it can be
    // checked without a browser.
    _dropTracesForMissingVariables(fileId, data) {
        const variables = data?.variables || {};
        return dropMissingVariablesFromPanels(
            this.plots,
            fileId,
            (name) => Object.prototype.hasOwnProperty.call(variables, name),
        );
    }

    setFileTransform(fileId, transform, options = {}) {
        const entry = this.files.get(fileId);
        if (!entry) return;
        const previousTransform = this._normalizeFileTransform(entry.transform);
        const previousTimeMode = this._timeDisplayMode(fileId);
        // Read before the transform is replaced. Demoting a promoted calendar
        // back to seconds clears the origin, and converting the view still
        // needs it — read afterwards it is 0, which turned a 0-15 ms view into
        // seconds since 1970 and left the trace off screen.
        const previousOriginMs = this._timeOriginMs(fileId);
        const nextTransform = this._normalizeFileTransform(transform);
        const autoscaleX = options.autoscaleX === true;
        // GATE: only reindex (Row index) transitions use the row-preserving remap.
        // Every other change (incl. all "Use time vector from file" formats) keeps
        // the original view handling untouched, so it can never be regressed here.
        const rowIndexInvolved = previousTransform.timeDisplayMode === 'index'
            || nextTransform.timeDisplayMode === 'index';
        const mainTimePaneModes = new Set(['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'correlation']);
        const pendingViews = new Map();
        const pendingRowRanges = new Map();
        // A lazy file going into or out of row mode (enterRowAxis) changes its
        // overview: its view is carried by the file's own times and rows (one
        // small query each way), not by the overview's positions.
        const lazyMeta = entry.data?._duckdb;
        const lazyRowSwitch = rowIndexInvolved && !!lazyMeta?.source?.enterRowAxis
            && !(lazyMeta.generatedTime && !lazyMeta.rowAxis);
        const wasRowAxis = !!lazyMeta?.rowAxis;
        const lazySourceRanges = new Map();
        for (const [panelId, plot] of this.plots) {
            const uses = plot.traces.some(t => t.fileId === fileId) ||
                         plot.phaseTraces.some(t => t.fileId === fileId) ||
                         plot.stateSlots?.fileId === fileId;
            if (!uses) continue;
            const view = this._capturePlotView(plot);
            pendingViews.set(panelId, view);
            if (rowIndexInvolved && view?.mode === '2d' && Array.isArray(view.xRange)
                && plot.mode === 'timeseries' && this._primaryTimeFileId(plot) === fileId) {
                if (lazyRowSwitch) {
                    const display = view.xRange.map(v => this._coerceAxisValue(v));
                    const range = display.every(Number.isFinite) ? this._sourceRangeForDisplayRange(fileId, display) : null;
                    if (range?.every(Number.isFinite)) lazySourceRanges.set(panelId, range);
                } else {
                    pendingRowRanges.set(panelId, this._viewRangeToRowIndices(fileId, plot, view.xRange));
                }
            }
        }
        entry.transform = nextTransform;
        entry._transformCache = null;
        entry.dataEpoch = (entry.dataEpoch || 0) + 1;
        // Changing a file's time axis must not silently make it render-incompatible
        // with the traces it is already overlaid with (that would draw them at the
        // wrong place, e.g. elapsed seconds interpreted as epoch-ms → 1970). If it
        // would, revert and warn instead. Pass { force: true } to override.
        if (!options.force) {
            const breakReason = this._transformBreaksOverlay(fileId);
            if (breakReason) {
                entry.transform = previousTransform;
                entry._transformCache = null;
                entry.dataEpoch = (entry.dataEpoch || 0) + 1;
                this._alertIncompatibleTimeAxes(breakReason);
                return false;
            }
        }
        // Into or out of row mode with the axis (entering redraws once the
        // file's rows are numbered, showing the rows the view showed; leaving
        // is done before the redraw below).
        const rowAxisEntry = this._syncLazyRowAxis?.(fileId, {
            viewFor: async (panelId, captured) => {
                const range = lazySourceRanges.get(panelId);
                const rows = range ? await lazyMeta.source.rowRangeForTimes(entry.data, range).catch(() => null) : null;
                const xRange = rows ? this._lazyDisplayRangeFor(fileId, rows) : null;
                return xRange ? { ...(captured || {}), xRange } : captured;
            },
        });
        const nextTimeMode = this._timeDisplayMode(fileId);
        for (const [panelId, plot] of this.plots) {
            const uses = plot.traces.some(t => t.fileId === fileId) ||
                         plot.phaseTraces.some(t => t.fileId === fileId) ||
                         plot.stateSlots?.fileId === fileId;
            if (!uses) continue;
            const restoreView = pendingViews.get(panelId);
            if (autoscaleX && restoreView?.mode === '2d' && this._primaryTimeFileId(plot) === fileId) {
                if (mainTimePaneModes.has(plot.mode)) restoreView.xRange = null;
                if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled && restoreView.phase2dFitTime) {
                    restoreView.phase2dFitTime.xRange = null;
                }
            } else if (restoreView?.mode === '2d' && plot.mode === 'timeseries' && this._primaryTimeFileId(plot) === fileId) {
                if (lazyRowSwitch) {
                    // The whole file until its own times or rows place the view.
                    restoreView.xRange = null;
                } else if (rowIndexInvolved) {
                    const rows = pendingRowRanges.get(panelId);
                    const mapped = rows ? this._rowIndicesToViewRange(fileId, plot, rows) : null;
                    // Keep the same rows in view; if that fails, fit to data (null)
                    // rather than leave a stale/wrong range.
                    restoreView.xRange = (mapped && mapped.every(v => v != null && (typeof v === 'string' || Number.isFinite(v)))) ? mapped : null;
                } else {
                    restoreView.xRange = this._mapTimeRangeBetweenModes(fileId, restoreView.xRange, previousTimeMode, nextTimeMode, previousTransform, nextTransform, previousOriginMs);
                }
            }
            this._rebuildPanel(panelId, { restoreView });
        }
        // Out of row mode: the times of the rows the view showed.
        if (lazyRowSwitch && wasRowAxis && !lazyMeta.rowAxis && !rowAxisEntry && lazySourceRanges.size) {
            const data = entry.data;
            const epoch = entry.dataEpoch;
            for (const [panelId, rows] of lazySourceRanges) {
                lazyMeta.source.timeRangeForRows(data, rows).then((times) => {
                    const plot = this.plots.get(panelId);
                    if (!times || !plot || entry.data !== data || entry.dataEpoch !== epoch) return;
                    const xRange = this._lazyDisplayRangeFor(fileId, times);
                    if (xRange) this._rebuildPanel(panelId, { restoreView: { ...(this._capturePlotView(plot) || {}), xRange } });
                }).catch(() => {});
            }
        }
        // A lazy file reindexed to its row number needs its row count to place
        // the overview's samples (a CSV opened as a view is not counted when it
        // loads): counted once, then the panels showing it are drawn again.
        // (Row mode counts them itself, and places the view.)
        if (this._needsLazyRowCount?.(fileId) && !rowAxisEntry) {
            const data = entry.data;
            this._ensureLazyRowCount(fileId).then((rows) => {
                if (!rows || this.files.get(fileId)?.data !== data || !this._isGeneratedIndexTime(fileId)) return;
                for (const [panelId, plot] of this.plots) {
                    if ((plot.traces || []).some(trace => trace.fileId === fileId)) this._rebuildPanel(panelId, { restoreView: { xRange: null } });
                }
            });
        }
    }

    // If fileId's CURRENT render signature no longer matches another file it shares
    // a time panel with, return a user-facing reason; otherwise null. Used to block
    // a transform change that would break an existing overlay.
    _transformBreaksOverlay(fileId) {
        const sig = this._renderSignature(fileId);
        for (const [, plot] of this.plots) {
            if (!this._plotModeRequiresCompatibleTime(plot.mode)) continue;
            const others = new Set();
            let usesFile = false;
            for (const t of [...(plot.traces || []), ...(plot.phaseTraces || [])]) {
                if (!t.fileId) continue;
                if (t.fileId === fileId) usesFile = true;
                else others.add(t.fileId);
            }
            if (!usesFile) continue;
            for (const other of others) {
                // Full render-signature check: now that a stepped reindex is
                // correctly elapsed-seconds (not count), this allows compatible
                // reindexes (step = seconds/min/hour/custom) while still blocking a
                // pure Index (0,1,2 counts) or a Calendar date against elapsed
                // seconds, either of which would misplace the overlaid traces.
                if (this._renderSignature(other) !== sig) {
                    return i18n.t('incompatTimeIntroTransform');
                }
            }
        }
        return null;
    }

    // Data-index (row) indices at a view range's edges, from the primary file's
    // transformed time series (index i === row i). Used only for reindex changes.
    _viewRangeToRowIndices(fileId, plot, xRange) {
        const trace = plot?.traces?.find(t => t.fileId === fileId);
        if (!trace) return null;
        const x = this._getTransformedTimeDataForVariable(fileId, trace.varName);
        if (!x || x.length < 2 || !Array.isArray(xRange)) return null;
        const target = xRange.map(v => this._coerceAxisValue(v));
        if (!target.every(Number.isFinite)) return null;
        // Fractional row positions (may be < 0 or > n-1) so empty margins on either
        // side of the data are preserved, not snapped to the first/last point.
        return [this._fractionalIndexInSeries(x, target[0]), this._fractionalIndexInSeries(x, target[1])];
    }

    // A range of a lazy file's raw axis (its times, or its rows in row mode)
    // as the panel's x range under the current transform.
    _lazyDisplayRangeFor(fileId, raw) {
        const timeVar = this._getTimeVar(fileId);
        const shown = raw.map(value => this._displayTimeForFetchedSourceTime(fileId, value));
        if (!shown.every(Number.isFinite)) return null;
        return shown.map(value => this._plotlyTimeValue(fileId, value, timeVar));
    }

    // Convert captured fractional row positions into an axis range under the
    // CURRENT (already updated) transform, formatted for the new axis (ISO for
    // calendar). Interpolates/extrapolates so the exact window is reproduced.
    _rowIndicesToViewRange(fileId, plot, rows) {
        if (!Array.isArray(rows)) return null;
        const trace = plot?.traces?.find(t => t.fileId === fileId);
        if (!trace) return null;
        const x = this._getTransformedTimeDataForVariable(fileId, trace.varName);
        if (!x || x.length < 2) return null;
        const timeVar = this._getTimeVar(fileId);
        const a = this._valueAtFractionalIndex(x, rows[0]);
        const b = this._valueAtFractionalIndex(x, rows[1]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
        return [this._plotlyTimeValue(fileId, a, timeVar), this._plotlyTimeValue(fileId, b, timeVar)];
    }

    // Fractional index r such that x[r] === target (linear interp; extrapolates
    // beyond the ends using the first/last segment slope). Assumes x monotonic.
    _fractionalIndexInSeries(x, target) {
        const n = x.length;
        const xv = (i) => Number(x[i]);
        if (target <= xv(0)) { const dx = xv(1) - xv(0); return dx !== 0 ? (target - xv(0)) / dx : 0; }
        if (target >= xv(n - 1)) { const dx = xv(n - 1) - xv(n - 2); return dx !== 0 ? (n - 1) + (target - xv(n - 1)) / dx : n - 1; }
        let lo = 0, hi = n - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xv(mid) <= target) lo = mid; else hi = mid; }
        const xa = xv(lo), xb = xv(hi);
        return xb !== xa ? lo + (target - xa) / (xb - xa) : lo;
    }

    // Inverse of the above: value of series x at fractional index r (extrapolates).
    _valueAtFractionalIndex(x, r) {
        const n = x.length;
        const xv = (i) => Number(x[i]);
        if (r <= 0) return xv(0) + r * (xv(1) - xv(0));
        if (r >= n - 1) return xv(n - 1) + (r - (n - 1)) * (xv(n - 1) - xv(n - 2));
        const lo = Math.floor(r);
        return xv(lo) + (r - lo) * (xv(lo + 1) - xv(lo));
    }

    getFileTransform(fileId) {
        return this._normalizeFileTransform(this.files.get(fileId)?.transform);
    }

    isVariableSignInverted(fileId, varName) {
        return this.files.get(fileId)?.invertedVariables?.has(varName) === true;
    }

    setVariableSignInverted(fileId, varName, inverted) {
        const entry = this.files.get(fileId);
        const variable = entry?.data?.variables?.[varName];
        if (!entry || !variable || variable.kind === 'abscissa' || variable.dataType === 'string') return;
        entry.invertedVariables ||= new Set();
        if (inverted) entry.invertedVariables.add(varName);
        else entry.invertedVariables.delete(varName);
        entry._transformCache = null;
        entry.dataEpoch = (entry.dataEpoch || 0) + 1;

        for (const [panelId, plot] of this.plots) {
            const uses = plot.traces.some(t => t.fileId === fileId && t.varName === varName)
                || plot.phaseTraces.some(t => t.fileId === fileId && [t.x, t.y, t.z].includes(varName))
                || (plot.stateSlots?.fileId === fileId
                    && [...(plot.stateSlots.x || []), ...(plot.stateSlots.dx || [])].includes(varName));
            if (!uses) continue;
            for (const trace of plot.traces) {
                if (trace.fileId === fileId && trace.varName === varName) trace._lazyDetailCache = null;
            }
            const restoreView = this._capturePlotView(plot);
            this._expandCapturedTimeYForVariable(plot, restoreView, fileId, varName);
            this._rebuildPanel(panelId, { restoreView });
        }
    }

    _expandCapturedTimeseriesYForVariable(plot, view, fileId, varName) {
        this._expandCapturedTimeYForVariable(plot, view, fileId, varName);
    }

    _timePlotDescriptorsForSignExpansion(plot) {
        if (!plot) return [];
        if (plot.mode === 'correlation' && typeof this._correlationTimeDescriptors === 'function') {
            return this._correlationTimeDescriptors(plot);
        }
        if (plot.mode === 'phase2d'
            && plot.phase2d?.fitEnabled
            && typeof this._phase2dFitTimeDescriptors === 'function') {
            return this._phase2dFitTimeDescriptors(plot);
        }
        if (['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode)) {
            return plot.traces || [];
        }
        return [];
    }

    _capturedTimeViewForSignExpansion(plot, view) {
        if (!plot || !view || view.mode !== '2d') return null;
        if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled) {
            return view.phase2dFitTime || null;
        }
        return view;
    }

    _expandCapturedTimeYForVariable(plot, view, fileId, varName) {
        if (!plot || !view || view.mode !== '2d') return;
        const timeView = this._capturedTimeViewForSignExpansion(plot, view);
        if (!timeView) return;
        const descriptors = this._timePlotDescriptorsForSignExpansion(plot);
        const changedTrace = descriptors.find(trace =>
            trace.fileId === fileId && trace.varName === varName && this._isVisible(trace));
        if (!changedTrace) return;
        const plotLike = plot.mode === 'timeseries'
            ? plot
            // The analysis modes' time panes are linear whatever the 2D axes are.
            : { ...plot, traces: descriptors, timeseriesStacked: false, timeseriesY2Enabled: false, phase2dXLog: false, phase2dYLog: false };
        const axis = this._traceYAxis(changedTrace, plotLike);
        const rangeKey = axis === 'y2' ? 'y2Range' : 'yRange';
        const currentRange = timeView[rangeKey];
        if (!Array.isArray(currentRange)) return;
        const traces = plotLike.timeseriesStacked
            ? descriptors.filter(trace => this._isVisible(trace) && this._traceYAxis(trace, plotLike) === axis)
            : [changedTrace];
        const series = traces.map(trace => ({
            x: this._getTransformedTimeDataForVariable(trace.fileId, trace.varName),
            y: this._getTransformedVariableData(trace.fileId, trace.varName),
        }));
        const extent = this._timeseriesYExtentForSeries(
            plotLike,
            series,
            series.map(item => item.y),
            timeView.xRange,
            axis,
        );
        const expanded = expandedAxisRangeForExtent(currentRange, extent);
        if (expanded) timeView[rangeKey] = expanded;
    }

    setExampleLayout(fileId, { tlId, trId, blId, brId }) {
        const c = this._nextColor.bind(this);

        // Top-left: timeseries theta + omega
        const tl = this.plots.get(tlId);
        if (tl) {
            tl.mode = 'timeseries';
            tl.traces = [
                { varName: 'theta', color: c(0), fileId },
                { varName: 'omega', color: c(1), fileId },
            ];
            this._rebuildPanel(tlId);
        }

        // Bottom-left: timeseries Ekin + Epot + Etot
        const bl = this.plots.get(blId);
        if (bl) {
            bl.mode = 'timeseries';
            bl.traces = [
                { varName: 'Ekin', color: c(0), fileId },
                { varName: 'Epot', color: c(1), fileId },
                { varName: 'Etot', color: c(2), fileId },
            ];
            this._rebuildPanel(blId);
        }

        // Top-right: phase2dt x vs y
        const tr = this.plots.get(trId);
        if (tr) {
            tr.mode = 'phase2dt';
            tr.phaseTraces = [{ x: 'x', y: 'y', z: null, color: c(0), fileId }];
            const trEl = document.querySelector(`.layout-panel[data-id="${trId}"]`);
            if (trEl) this._injectModeButtons(trId, trEl, 'phase2dt');
            this._rebuildPanel(trId);
        }

        // Bottom-right: phase2d theta vs omega
        const br = this.plots.get(brId);
        if (br) {
            br.mode = 'phase2d';
            br.phaseTraces = [{ x: 'theta', y: 'omega', z: null, color: c(0), fileId }];
            const brEl = document.querySelector(`.layout-panel[data-id="${brId}"]`);
            if (brEl) this._injectModeButtons(brId, brEl, 'phase2d');
            this._rebuildPanel(brId);
        }
    }

    setLorenzExampleLayout(fileId, { panelId, brId, tlId }) {
        const id = panelId || brId || tlId;
        const plot = this.plots.get(id);
        if (!plot) return;

        plot.mode = 'state-anim';
        plot.stateAnimDim = 3;
        plot.projection = 'orthographic';
        plot.animSpeed = 0.25;
        plot.autoPlayOnRender = true;
        plot.showCameraOverlay = false;
        plot.homeCamera = {
            eye: { x: 2.7443, y: -1.2215, z: 1.5367 },
            up: { x: 0, y: 0, z: 1 },
            center: { x: 0.147, y: 0.2334, z: -0.1396 },
        };
        plot.stateSlots = { x: ['x', 'y', 'z'], dx: ['der(x)', 'der(y)', 'der(z)'], fileId };
        plot.stateConfig = {
            showFullTrace: true,
            showTrace: true,
            showArrowX: true,
            showArrowDx: true,
            normalizeDx: true,
            dynamicZoom: false,
        };

        const panelEl = document.querySelector(`.layout-panel[data-id="${id}"]`);
        if (panelEl) this._injectModeButtons(id, panelEl, 'state-anim');
        this._rebuildPanel(id);
    }

    hasAnyTraces() {
        for (const [, plot] of this.plots) {
            if (this._hasContent(plot)) return true;
        }
        return false;
    }

    /** Like _setMode but returns a Promise so callers can await mode change. */
    setModeAsync(panelId, mode) {
        this._setMode(panelId, mode);
        return Promise.resolve();
    }

    hasTracesForFile(fileId) {
        for (const [, plot] of this.plots) {
            if (plot.traces.some(t => t.fileId === fileId)) return true;
            if (plot.phaseTraces.some(t => t.fileId === fileId)) return true;
        }
        return false;
    }

    setTheme(theme)            { this.theme = theme;          this._relayoutAll(); }
    setLanguage(language)      { this.language = normalizeAppLanguage(language); syncAllLegendToggles(); }
    preserveViewsForNextRender() {
        for (const [, plot] of this.plots) {
            const view = this._capturePlotView(plot, { manualRangesOnly: true });
            if (view) plot._pendingViewRestore = view;
        }
    }
    setSyncAxes(v)             { this.syncAxes = v; }
    setLegendPosition(pos) {
        this.legendPosition = ['overlay', 'above', 'right', 'hidden'].includes(pos) ? pos : 'overlay';
        // A legend setting chosen in the sidebar shows each legend again as
        // it starts, whatever its button was left at.
        resetLegendToggles();
        this._relayoutLegendAll();
    }
    setLegendOverlayCorner(corner) {
        if (!['tl', 'tr', 'bl', 'br'].includes(corner)) return;
        this.legendOverlayCorner = corner;
        resetLegendToggles();
        if (this.legendPosition === 'overlay') this._relayoutLegendAll();
    }
    setTimeseriesDownsamplingLimit(limit) {
        this.timeseriesVisualMaxPoints = this._normalizeTimeseriesDownsamplingLimit(limit);
        this._refreshAllTimeseriesVisuals();
    }
    setPhaseDownsamplingLimit(limit) {
        this.phaseVisualMaxPoints = this._normalizePhaseDownsamplingLimit(limit);
        this._refreshAllPhaseVisuals();
    }
    setRelayoutRefreshMode(mode) {
        this.relayoutRefreshMode = ['auto', 'smooth', 'responsive'].includes(mode) ? mode : 'auto';
    }
    setSyncHover(v) {
        this.syncHover = v;
        document.body.classList.toggle('sync-hover-active', v);
        if (!v) this._clearHoverMarkers({ deferPlotly: true });
    }
    setHoverInfoCorner(corner) {
        if (!['tl', 'tr', 'bl', 'br'].includes(corner)) return;
        this.hoverInfoCorner = corner;
        for (const [, plot] of this.plots) {
            const panelEl = plot?.div?.closest('.layout-panel');
            const box = panelEl?.querySelector('.hover-info-box');
            if (box) this._applyHoverInfoBoxPosition(box);
        }
    }
    setHoverRunParameters(v) {
        const next = !!v;
        if (this.hoverRunParameters === next) return;
        this.hoverRunParameters = next;
        this._runParameterCache = null;
        // What a hover says, nothing else: the view stays as it was.
        this._rebuildAllPanels({ preserveView: true });
    }

    setHoverProximity(v) {
        const next = !!v;
        if (this.hoverProximity === next) return;
        this.hoverProximity = next;
        const hovermode = next ? 'closest' : 'x';
        for (const [, plot] of this.plots) {
            if (plot?.div && (plot.mode === 'timeseries' || plot.mode === 'fft')) {
                Plotly.relayout(plot.div, { hovermode });
            }
        }
    }
    setMouseWheelZoom(v) {
        const next = !!v;
        if (this.mouseWheelZoom === next) return;
        this.mouseWheelZoom = next;
        for (const [, plot] of this.plots) {
            this._applyMouseWheelZoomConfig(plot?.div, next);
            this._applyMouseWheelZoomConfig(plot?.fftDiv, next);
            this._applyMouseWheelZoomConfig(plot?.histogramDiv, next);
            this._applyMouseWheelZoomConfig(plot?.heatmapDiv, next);
            this._applyMouseWheelZoomConfig(plot?.temporalProfileDiv, next);
            this._applyMouseWheelZoomConfig(plot?.integralDiv, next);
            this._applyMouseWheelZoomConfig(plot?.integralPieDiv, next);
        }
    }

    // Units in the legend are a display choice, so the panels are rebuilt
    // rather than restyled: several modes fold the trace name into hovers,
    // exports and legend-click identity, and a restyle would desynchronise them.
    // A rebuild starts from the data's own extent, though, so the zoom the user
    // was reading used to vanish with the tick: the view is kept.
    setLegendUnits(enabled) {
        const next = !!enabled;
        if (this.legendUnits === next) return;
        this.legendUnits = next;
        resetLegendToggles();
        this._rebuildAllPanels({ preserveView: true });
    }

    _getPlotlyConfig(overrides = {}) {
        return {
            responsive: true,
            // The modebar and Plotly's "double-click to zoom back out" notifier
            // are hidden: zoom, pan and reset are reachable from the mouse and
            // the app's own controls.
            displayModeBar: false,
            displaylogo: false,
            showTips: false,
            scrollZoom: this.mouseWheelZoom,
            locale: getPlotlyLocale(this.language),
            ...overrides,
        };
    }

    _applyMouseWheelZoomConfig(div, enabled = this.mouseWheelZoom) {
        if (!div?._context) return;
        const value = enabled ? 1 : 0;
        div._context.scrollZoom = !!enabled;
        div._context._scrollZoom = {
            ...(div._context._scrollZoom || {}),
            cartesian: value,
            gl3d: value,
            geo: value,
            mapbox: value,
            map: value,
        };
        if (div._fullLayout) {
            div._fullLayout._enablescrollzoom = !!enabled;
            for (const key of Object.keys(div._fullLayout)) {
                const scene = div._fullLayout[key];
                if (key.startsWith('scene') && scene?._scene?.camera) {
                    scene._scene.camera.enableWheel = !!enabled;
                }
            }
        }
    }

    /**
     * Resize one panel's charts. Opening or closing something that takes height
     * inside the panel — the audio strip — changes the container under Plotly,
     * whose SVG keeps its old pixel height until it is told. Waiting for the
     * ResizeObserver leaves the drag layer overhanging what is now below it.
     */
    // Resize one Plotly chart if it is displayed. Plotly throws (not rejects)
    // for a chart that is not: a div a rebuild detached while a render was in
    // flight, a pane folded away, a panel the phone layout is not showing. Such
    // a chart is resized when it is shown again.
    _resizePlotlyDiv(div) {
        if (!div?.isConnected || div.offsetParent === null) return;
        try {
            Promise.resolve(Plotly.Plots.resize(div)).catch(() => {});
        } catch { /* not displayed */ }
    }

    _resizePanelCharts(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        const divs = [plot.div, plot.fftDiv, plot.histogramDiv, plot.heatmapDiv,
            plot.temporalProfileDiv, plot.integralDiv, plot.integralPieDiv,
            plot.correlationDiv].filter(div => div?.isConnected);
        for (const div of divs) {
            Promise.resolve(Plotly.Plots.resize(div)).then(() => {
                this._refreshPanelDomOverlays(plot);
            }).catch(() => {});
        }
    }

    resizeAll() {
        // Plotly rejects a chart that is not displayed — a panel the phone
        // layout is not showing, a pane folded away. It is resized when shown.
        const resize = (div) => {
            if (!div || !div.isConnected || div.offsetParent === null) return null;
            return Promise.resolve(Plotly.Plots.resize(div)).catch(() => {});
        };
        // Settled when every chart has its new size: the phone's export waits
        // for it, so the image is the plot as it is once the sheet is gone.
        const pending = [];
        for (const [, plot] of this.plots) {
            if (!plot.div) continue;
            const main = resize(plot.div);
            if (main) {
                pending.push(main.then(() => {
                    this._refreshPanelDomOverlays(plot);
                }));
            }
            for (const div of [plot.fftDiv, plot.histogramDiv, plot.heatmapDiv, plot.temporalProfileDiv, plot.integralDiv, plot.integralPieDiv]) {
                const done = resize(div);
                if (done) pending.push(done);
            }
        }
        return Promise.all(pending);
    }

    _refreshPanelDomOverlays(plot) {
        if (!plot?.div || !plot.div.isConnected) return;
        if (this._plotSupportsCursors?.(plot) && plot.cursors?.enabled && typeof this._renderCursorOverlay === 'function') {
            this._renderCursorOverlay(plot);
        }
        if (this.syncHover && typeof this._hideHoverOverlay === 'function') {
            this._hideHoverOverlay(plot);
        }
        // The playhead is placed in pixels like the cursors are, so it has to
        // be re-placed for the same reasons: a zoom, a pan, a resize.
        this._refreshAudioPlayhead?.(plot);
        // So is a held dashboard's instant.
        this._refreshDashboardTimeMarks?.(plot);
        // The lanes of the state bands are a height in pixels: a resize moves
        // their share of the plot. Their row of value chips sits under it.
        this._syncStateBandLanes?.(plot);
        this._renderStateBandLegend?.(plot);
        // The analysis pane's own fit buttons: made with the pane, and shown
        // only while the time series is beside it.
        this._refreshAnalysisFitButtons?.(plot);
    }

    autoZoomAll() {
        for (const [id, plot] of this.plots) {
            if (!plot.div) continue;
            this._runWithEagerDetailLoading(id, () => this._autoScalePlot(id, plot));
        }
    }

    clearAll() {
        this.stopAudioPlayback?.();
        for (const [id] of this.plots) this._clearPanel(id);
    }

    // ─── Panel lifecycle ───────────────────────────────────────────

    _mountPanel(panelId, panelEl) {
        // Ensure state exists (may already exist after a re-render)
        if (!this.plots.has(panelId)) {
            this.plots.set(panelId, this._makeState());
        }
        const plot = this.plots.get(panelId);

        // Inject mode buttons into the panel toolbar
        this._injectModeButtons(panelId, panelEl, plot.mode);

        // Set up drop handlers
        this._bindDropHandlers(panelId, panelEl);

        // Re-create chart if this panel already had data (after language/layout re-render)
        if (this._hasContent(plot)) {
            if (plot.mode === 'state-anim') {
                this._createStateAnimChart(panelId, panelEl);
            } else {
                this._createChart(panelId, panelEl);
            }
        } else {
            this._updatePlaceholder(panelId, panelEl);
        }
    }

    _unmountPanel(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        // The panel is leaving the DOM for good: whatever it was playing has
        // nowhere left to be shown, so it stops here rather than in the chart
        // teardown, which a redraw also goes through.
        this._stopAudioIfOwner?.(panelId);
        this._destroyChart(panelId);
        this.plots.delete(panelId);  // panel is gone from DOM — remove completely
    }

    // ─── Mode switching ────────────────────────────────────────────

    _setMode(panelId, mode, stateAnimDim = null, options = {}) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        const previousMode = plot.mode;
        const nextDim = mode === 'state-anim' ? (stateAnimDim || plot.stateAnimDim || 2) : plot.stateAnimDim;
        if (plot.mode === mode && plot.stateAnimDim === nextDim) return;
        this._dismissModeChangeWarning?.(panelId);
        // The dashboard shows the same signals as cards: they go with it both ways.
        const timeTraceModes = new Set(['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'dashboard']);
        const preserveTimeTraces = !!options.preserveTimeTraces
            && timeTraceModes.has(previousMode)
            && timeTraceModes.has(mode);
        // A card can show what a plot cannot draw (a text signal, a parameter):
        // those stay behind when the dashboard turns back into a plot.
        // A state band is drawn on a time series and read on a card: it
        // stays behind in the analyses, and comes back with either.
        const drawable = trace => {
            if (mode === 'dashboard') return true;
            const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
            if (this._isStateBandVariable?.(variable)) return mode === 'timeseries';
            if (previousMode !== 'dashboard') return true;
            return !!variable && variable.plottable !== false && variable.kind !== 'abscissa' && variable.dataType !== 'string';
        };
        const leftBands = preserveTimeTraces && mode !== 'timeseries' && mode !== 'dashboard'
            ? plot.traces.filter(trace => this._isStateBandTrace?.(trace))
            : [];
        const returningBands = preserveTimeTraces && (mode === 'timeseries' || mode === 'dashboard')
            ? (plot._leftStateBands || []).filter(trace => this.files.get(trace.fileId)?.data?.variables?.[trace.varName]
                && !plot.traces.some(t => t.fileId === trace.fileId && t.varName === trace.varName))
            : [];
        const preservedTraces = preserveTimeTraces
            ? plot.traces.filter(drawable).map(trace => {
                const clone = { ...trace, axis: 'y' };
                // _fullVisualCache is deliberately non-enumerable so saved
                // sessions never traverse its large source-array references.
                // Carry it explicitly only across the in-memory analysis mode
                // switch where it avoids rebuilding the same screen overview.
                if (trace._fullVisualCache) {
                    Object.defineProperty(clone, '_fullVisualCache', {
                        configurable: true,
                        writable: true,
                        value: trace._fullVisualCache,
                    });
                }
                return clone;
            })
            : [];
        // phase2d and correlation share the pair list; preserve pairs (and the
        // correlation window) when toggling between them so the user keeps them.
        const phasePairModes = new Set(['phase2d', 'correlation']);
        const preservePhasePairs = phasePairModes.has(previousMode) && phasePairModes.has(mode);
        const preservedPhaseTraces = preservePhasePairs ? plot.phaseTraces.map(t => ({ ...t })) : [];
        const preservedPhasePending = preservePhasePairs
            ? { ...plot.phasePending }
            : { x: null, y: null, z: null, fileId: null };
        // Remember each analysis's own zoom (time pane + its results pane) so
        // returning to a mode restores what the user last had there — not the
        // view of the mode they came from. A mode visited for the first time
        // still inherits the current time window (the previous behaviour).
        plot._modeViews = plot._modeViews || {};
        const leavingView = plot.div ? this._capturePlotView(plot) : null;
        let restoreView = null;
        if (preserveTimeTraces) {
            if (leavingView) plot._modeViews[previousMode] = leavingView;
            restoreView = plot._modeViews[mode] || leavingView;
            // Entering Fourier is an analysis action: show the complete finite
            // signal instead of inheriting a stale/manual zoom.
            if (mode === 'fft') restoreView = null;
        } else {
            // A family change resets the traces, so old per-mode views no longer
            // describe the same data.
            plot._modeViews = {};
        }

        // Stop animation if running
        this._stopAnim(plot);

        // Tear down existing chart
        this._destroyChart(panelId);
        plot.mode         = mode;
        plot.stateAnimDim = nextDim;
        plot.traces       = preservedTraces.concat(returningBands.map(trace => ({ ...trace, axis: 'y' })));
        if (leftBands.length) {
            plot._leftStateBands = leftBands.map(trace => ({ ...trace }));
            this._showStateBandNotice?.(panelId, i18n.t('stateBandLeftBehind'));
        } else if (!preserveTimeTraces || returningBands.length || mode === 'timeseries' || mode === 'dashboard') {
            delete plot._leftStateBands;
        }
        plot.phaseTraces  = preservedPhaseTraces;
        plot.phasePending = preservedPhasePending;
        plot.stateSlots   = { x: [], dx: [], fileId: null };
        plot.equalAspect2D = false;
        plot.timeseriesStacked = false;
        plot.timeseriesY2Enabled = false;
        plot.showNaN = false;
        plot.showGaps = false;
        plot.showSamples = false;
        plot.showRepeated = false;
        plot.traces.forEach(trace => { trace.axis = 'y'; });
        // Preserve per-mode config (FFT, histogram, calendar heatmap and temporal profile options,
        // selection, cursors) when switching inside the time-series family, so
        // the user can move between those modes without losing settings.
        // A hard change to a phase/state mode still starts each config fresh.
        if (preserveTimeTraces) {
            plot.fft = plot.fft || this._defaultFftState?.();
            plot.histogram = plot.histogram || this._defaultHistogramState?.();
            plot.heatmap = plot.heatmap || this._defaultHeatmapState?.();
            plot.temporalProfile = plot.temporalProfile || this._defaultTemporalProfileState?.();
            plot.integral = plot.integral || this._defaultIntegralState?.();
            plot.curveFit = plot.curveFit || this._defaultCurveFitState?.();
            plot.trend = plot.trend || this._defaultTrendState?.();
            // Switching analysis tears down the chart (and the cursor overlay
            // with it). Keep cursor positions, but close the windows so the A|B
            // button is not left stuck "on" over a chart that has no cursors.
            if (plot.cursors) plot.cursors.enabled = false;
            if (plot.cursorsSpectrum) plot.cursorsSpectrum.enabled = false;
        } else {
            plot.cursors = this._defaultCursors();
            plot.cursorsSpectrum = this._defaultCursors();
            plot.fft = this._defaultFftState?.() || plot.fft;
            plot.histogram = this._defaultHistogramState?.() || plot.histogram;
            plot.heatmap = this._defaultHeatmapState?.() || plot.heatmap;
            plot.temporalProfile = this._defaultTemporalProfileState?.() || plot.temporalProfile;
            plot.integral = this._defaultIntegralState?.() || plot.integral;
            plot.curveFit = this._defaultCurveFitState?.() || plot.curveFit;
            plot.trend = this._defaultTrendState?.() || plot.trend;
        }
        // Cached FFT spectra are only useful to the FFT panel and can hold tens
        // of megabytes of amplitudes; leaving the mode drops them.
        if (mode !== 'fft') plot._fftSpectrumCache = null;
        plot.correlation = preservePhasePairs
            ? (plot.correlation || this._defaultCorrelationState?.())
            : (this._defaultCorrelationState?.() || plot.correlation);
        plot.liveView = this._defaultLiveViewPolicy(mode);
        plot.animFrame    = 0;
        if (mode === 'dashboard') this._ensureDashboardState(plot);

        // Update UI — re-inject all buttons so view labels reflect the new mode
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!panelEl) return;
        // Cursor windows live on the panel, not the (now torn-down) plot divs,
        // and each is only re-hidden by a mode whose _cursorViews still lists it
        // (e.g. the FFT 'spectrum' box). Remove them all on a mode change so none
        // is stranded — cursors were just closed above.
        panelEl.querySelectorAll('.cursor-info-box').forEach(box => box.remove());
        const placeholder = panelEl.querySelector('.layout-panel-placeholder');
        if (placeholder) { placeholder.style.display = ''; placeholder.classList.remove('drag-over'); }
        this._injectModeButtons(panelId, panelEl, mode);
        // A view captured before this change belongs to the mode it was taken
        // in. The dashboard draws no chart and never takes it, so without this
        // a time window left there by a time series was applied to the next
        // chart drawn — a 2D phase plot came up with time as its X range.
        if (restoreView) plot._pendingViewRestore = restoreView;
        else delete plot._pendingViewRestore;
        if (this._hasContent(plot)) {
            if (placeholder) placeholder.style.display = 'none';
            if (mode === 'state-anim') this._createStateAnimChart(panelId, panelEl);
            else this._createChart(panelId, panelEl);
        } else {
            this._updatePlaceholder(panelId, panelEl);
        }
    }

    // ─── Drop handling ─────────────────────────────────────────────

    _bindDropHandlers(panelId, panelEl) {
        if (panelEl._dropBound) return;
        panelEl._dropBound = true;

        // Create a persistent overlay that sits on top of the plot during drag
        const overlay = document.createElement('div');
        overlay.className = 'drop-overlay';
        panelEl.appendChild(overlay);

        const getPlaceholder = () => panelEl.querySelector('.layout-panel-placeholder');
        const hasChart = () => { const p = this.plots.get(panelId); return !!(p && (p.div || p.dashboardEl)); };

        const showDragHint = (event = null) => {
            const axis = this._timeseriesDropAxis(panelId, panelEl, event);
            const msg = this._dropMessage(panelId, axis);
            const plot = this.plots.get(panelId);
            const y2Drop = !!(plot?.mode === 'timeseries' && plot.timeseriesY2Enabled);
            if (hasChart()) {
                // Existing plot: show transparent overlay on top
                overlay.innerHTML = `<span>${msg}</span>`;
                overlay.classList.add('active');
                overlay.classList.toggle('timeseries-y2-drop', y2Drop);
                overlay.classList.toggle('axis-left', y2Drop && axis !== 'y2');
                overlay.classList.toggle('axis-right', y2Drop && axis === 'y2');
            } else {
                overlay.classList.remove('timeseries-y2-drop', 'axis-left', 'axis-right');
                // Empty panel: update the placeholder text in-place (no position shift)
                const ph = getPlaceholder();
                if (ph) {
                    ph.dataset.savedHtml = ph.innerHTML;
                    ph.innerHTML = `<span>${msg}</span>`;
                    ph.classList.add('drag-over');
                }
            }
        };

        const hideDragHint = () => {
            // If a pending trace is in progress AND a chart already exists, keep overlay visible
            const p = this.plots.get(panelId);
            const hasPending = p && p.div && p.mode !== 'timeseries' && p.phasePending && p.phasePending.x;
            if (hasPending) {
                this._fillPendingOverlay(panelId, overlay, this._dropMessage(panelId));
            } else {
                overlay.classList.remove('active', 'pending');
            }
            overlay.classList.remove('timeseries-y2-drop', 'axis-left', 'axis-right');
            const ph = getPlaceholder();
            if (ph) {
                ph.classList.remove('drag-over');
                if (ph.dataset.savedHtml !== undefined) {
                    ph.innerHTML = ph.dataset.savedHtml;
                    delete ph.dataset.savedHtml;
                }
            }
        };

        // The same two, for a drag that has no DataTransfer behind it: a finger
        // (#110). Kept on the element so the touch path shows the panel exactly
        // the hint a mouse drag does, rather than a second one of its own.
        panelEl._dropHint = { show: showDragHint, hide: hideDragHint };

        panelEl.addEventListener('dragover', (e) => {
            // A Python variable is not of the active file: it can be dropped
            // with no file open (app/methods/python-plot-methods.js).
            if (!this.data && !isPythonVariableDrag(e.dataTransfer)) return;
            e.preventDefault();
            showDragHint(e);
        });

        panelEl.addEventListener('dragleave', (e) => {
            if (panelEl.contains(e.relatedTarget)) return;
            hideDragHint();
        });

        panelEl.addEventListener('drop', (e) => {
            e.preventDefault();
            hideDragHint();
            // Asked first: its plain-text form (its name, for the editor)
            // would otherwise be read as a signal of the active file.
            const python = readPythonVariableDrag(e.dataTransfer);
            if (python) {
                this.onPythonVariableDrop?.(panelId, panelEl, python, { axis: this._timeseriesDropAxis(panelId, panelEl, e) });
                return;
            }
            const varNames = this._getDroppedVariableNames(e.dataTransfer);
            if (!varNames.length || !this.data) return;
            const axis = this._timeseriesDropAxis(panelId, panelEl, e);
            const fileId = this._getDroppedFileId(e.dataTransfer);
            this._handleVariableDrop(panelId, varNames, panelEl, { axis, fileId });
        });
    }

    // ─── The same drop, from a finger ──────────────────────────────
    //
    // A touch drag carries its payload in hand rather than in a DataTransfer,
    // and knows only where the finger is — so these two take a point and do
    // the hit test themselves. Everything after that is the mouse path.

    /** The panel under a point, or null when the finger is somewhere else. */
    _panelAtPoint(point) {
        const element = point?.target || (typeof document !== 'undefined' && document.elementFromPoint
            ? document.elementFromPoint(point?.clientX ?? -1, point?.clientY ?? -1)
            : null);
        const panelEl = element?.closest?.('.layout-panel') || null;
        const panelId = panelEl?.dataset?.id || null;
        return panelId && this.plots.has(panelId) ? { panelId, panelEl } : null;
    }

    /** Highlight the panel a finger is over, and un-highlight the others. */
    showTouchDropHint(point) {
        const over = this._panelAtPoint(point);
        for (const panelEl of document.querySelectorAll('.layout-panel')) {
            if (panelEl === over?.panelEl) continue;
            panelEl._dropHint?.hide();
        }
        if (!over || !this.data) return;
        over.panelEl._dropHint?.show({ clientX: point.clientX, clientY: point.clientY });
    }

    clearTouchDropHints() {
        for (const panelEl of document.querySelectorAll('.layout-panel')) panelEl._dropHint?.hide();
    }

    /**
     * Drop what a finger was carrying wherever it let go.
     * @returns {boolean} false when it let go over nothing.
     */
    dropVariablesAtPoint(payload, point) {
        this.clearTouchDropHints();
        const names = (payload?.names || []).filter(Boolean);
        const over = this._panelAtPoint(point);
        if (!names.length || !over || !this.data) return false;
        const axis = this._timeseriesDropAxis(over.panelId, over.panelEl, point);
        const fileId = payload.fileId && this.files.has(payload.fileId) ? payload.fileId : null;
        this._handleVariableDrop(over.panelId, names, over.panelEl, { axis, fileId });
        return true;
    }

    // Dispatch a set of dropped variable names to the panel. A dragged time axis
    // (abscissa) goes to the app hook, which opens the time-axis inspector and
    // resolves to nothing; other names pass through unchanged.
    async _handleVariableDrop(panelId, varNames, panelEl, options = {}) {
        // A drop from a derived dataset names its file; the variables are looked
        // up there and added with that file active. Its abscissa is simply left
        // out — the time-axis inspector hook is about the active file's axis.
        const fileId = options.fileId && this.files.has(options.fileId) && options.fileId !== this.activeFileId
            ? options.fileId
            : null;
        const data = fileId ? this.files.get(fileId).data : this.data;
        let resolved = varNames;
        if (this.onTimeAxisVariableDrop && !fileId) {
            const out = [];
            for (const name of varNames) {
                if (this.data?.variables?.[name]?.kind === 'abscissa') {
                    const derivedName = await this.onTimeAxisVariableDrop(name);
                    if (derivedName) out.push(derivedName);
                } else {
                    out.push(name);
                }
            }
            resolved = out;
        } else {
            resolved = varNames.filter(name => data?.variables?.[name]?.kind !== 'abscissa');
        }
        if (!resolved.length) return;
        // A pair is drawn from one file, row by row. The next signal of one
        // already started comes from another file: both in one file, or said.
        const started = resolved.length === 1 ? this._startedPair(this.plots.get(panelId)) : null;
        const from = fileId || this.activeFileId;
        if (started && started.fileId !== from) {
            const other = { name: resolved[0], fileId: from };
            const joined = await this.onPairAcrossFiles?.({ names: started.names, fileId: started.fileId, other });
            const now = this._startedPair(this.plots.get(panelId));
            // Given up, or another signal dropped, while it was being read.
            if (!now || now.fileId !== started.fileId || now.names.join('\n') !== started.names.join('\n')) return;
            if (!joined) {
                this._alertPairAcrossFiles(started, other);
                return;
            }
            now.move(joined.names, joined.fileId);
            const live = document.querySelector(`.layout-panel[data-id="${panelId}"]`) || panelEl;
            this.withActiveFile(joined.fileId, () => this.addTrace(panelId, joined.name, live, { axis: options.axis }));
            return;
        }
        const add = () => {
            if (resolved.length > 1) {
                this._addDroppedVariables(panelId, resolved, panelEl, { axis: options.axis });
            } else {
                this.addTrace(panelId, resolved[0], panelEl, { axis: options.axis });
            }
        };
        if (fileId) this.withActiveFile(fileId, add);
        else add();
    }

    /**
     * The pair (or the state variables) a panel is still being given.
     * @returns {{ names: string[], fileId: string, move: (names: string[], fileId: string) => void } | null}
     */
    _startedPair(plot) {
        if (!plot) return null;
        if (plot.mode === 'state-anim') {
            const slots = plot.stateSlots;
            if (!slots?.x?.length || !slots.fileId || slots.x.length >= (plot.stateAnimDim || 2)) return null;
            return { names: [...slots.x], fileId: slots.fileId, move: (names, fileId) => { slots.x = [...names]; slots.fileId = fileId; } };
        }
        if (!['phase2d', 'phase2dt', 'phase3d', 'correlation'].includes(plot.mode)) return null;
        const pending = plot.phasePending;
        if (!pending?.x || !pending.fileId) return null;
        return {
            names: [pending.x, pending.y].filter(Boolean),
            fileId: pending.fileId,
            move: (names, fileId) => { [pending.x, pending.y = null] = names; pending.fileId = fileId; },
        };
    }

    /** Why the signal did not complete the pair; the one before it still waits. */
    _alertPairAcrossFiles(started, other) {
        const nameOf = fileId => this.files.get(fileId)?.name || '';
        const values = {
            first: started.names.join(', '), firstFile: nameOf(started.fileId),
            second: other.name, secondFile: nameOf(other.fileId),
        };
        Modal.alert(i18n.t('pairFilesTitle'), i18n.t('pairFilesBody').replace(/\{(\w+)\}/g, (_, key) => values[key] ?? ''));
    }

    _timeseriesDropAxis(panelId, panelEl, event = null) {
        const plot = this.plots.get(panelId);
        if (!plot?.timeseriesY2Enabled || plot.mode !== 'timeseries' || !event) return 'y';
        const rect = panelEl.getBoundingClientRect?.();
        if (!rect?.width) return 'y';
        return event.clientX >= rect.left + rect.width / 2 ? 'y2' : 'y';
    }

    _getDroppedVariableNames(dataTransfer) {
        const raw = dataTransfer.getData('application/x-openmodelica-variables');
        if (raw) {
            try {
                const payload = JSON.parse(raw);
                if (payload?.type === 'variables' && Array.isArray(payload.names)) {
                    return payload.names.filter(Boolean);
                }
            } catch (_) {}
        }
        const varName = dataTransfer.getData('text/plain');
        return varName ? [varName] : [];
    }

    // A drag from a derived dataset's leaves (drawn in its SOURCE file's tree)
    // names the file the variables live in; every other drag is from the active
    // file and carries none.
    _getDroppedFileId(dataTransfer) {
        const raw = dataTransfer.getData('application/x-openmodelica-variables');
        if (!raw) return null;
        try {
            const payload = JSON.parse(raw);
            return payload?.fileId && this.files.has(payload.fileId) ? payload.fileId : null;
        } catch (_) {
            return null;
        }
    }

    /**
     * Add a trace from a file other than the active one. Every add path reads
     * `this.data`, i.e. the active file, so the active file is switched for the
     * duration of the call and put back afterwards — the sidebar's notion of
     * the active file is untouched.
     */
    withActiveFile(fileId, fn) {
        if (!fileId || !this.files.has(fileId) || fileId === this.activeFileId) return fn();
        const previous = this.activeFileId;
        this.activeFileId = fileId;
        try {
            return fn();
        } finally {
            this.activeFileId = previous;
        }
    }

    _addDroppedVariables(panelId, varNames, panelEl, options = {}) {
        if (options.fileId && options.fileId !== this.activeFileId) {
            return this.withActiveFile(options.fileId, () =>
                this._addDroppedVariables(panelId, varNames, panelEl, { ...options, fileId: null }));
        }
        if (!this.plots.has(panelId)) this.plots.set(panelId, this._makeState());
        const plot = this.plots.get(panelId);
        if (plot.mode === 'dashboard') {
            this._addDashboardCards(panelId, varNames.filter(varName => {
                const variable = this.data?.variables?.[varName];
                return variable && variable.kind !== 'abscissa';
            }), panelEl);
            return;
        }
        const names = varNames.filter(varName => {
            const variable = this.data?.variables?.[varName];
            if (!variable || variable.plottable === false || variable.kind === 'abscissa') return false;
            return variable.dataType !== 'string' || this._acceptsStateBand(panelId, variable, varName);
        });
        if (!names.length) return;

        if (plot.mode === 'timeseries') {
            this._addTimeseriesBatch(panelId, names, panelEl, plot, { axis: options.axis || 'y' });
            return;
        }

        if (plot.mode === 'fft') {
            names.forEach(varName => this.addTrace(panelId, varName, panelEl));
            return;
        }

        if (plot.mode === 'histogram') {
            names.forEach(varName => this.addTrace(panelId, varName, panelEl));
            return;
        }

        if (plot.mode === 'heatmap') {
            names.forEach(varName => this.addTrace(panelId, varName, panelEl));
            return;
        }

        if (plot.mode === 'temporal-profile') {
            names.forEach(varName => this.addTrace(panelId, varName, panelEl));
            return;
        }

        if (plot.mode === 'integral' || plot.mode === 'curve-fit' || plot.mode === 'trend') {
            names.forEach(varName => this.addTrace(panelId, varName, panelEl));
            return;
        }

        if (plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
            const groupSize = plot.mode === 'phase3d' ? 3 : 2;
            if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
            plot.phasePending = { x: null, y: null, z: null, fileId: null };
            let added = 0;
            for (let i = 0; i + groupSize - 1 < names.length; i += groupSize) {
                plot.phaseTraces.push({
                    x: names[i],
                    y: names[i + 1],
                    z: groupSize === 3 ? names[i + 2] : null,
                    color: this._nextTraceColor(plot.phaseTraces),
                    fileId: this.activeFileId,
                });
                added += 1;
            }
            if (added > 0) {
                if (!plot.div) this._createChart(panelId, panelEl);
                else this._updatePhaseChart(panelId, plot);
                this._setPendingOverlay(panelId, panelEl, false);
            } else {
                this._updatePlaceholder(panelId, panelEl);
            }
            return;
        }

        if (plot.mode === 'state-anim') {
            const dim = plot.stateAnimDim || 2;
            if (plot.div) this._destroyChart(panelId);
            plot.stateSlots = { x: names.slice(0, dim), dx: [], fileId: this.activeFileId };
            this._resolveStateDerivatives(plot);
            if (plot.stateSlots.x.length >= dim) {
                this._createStateAnimChart(panelId, panelEl);
            } else {
                const placeholder = panelEl.querySelector('.layout-panel-placeholder');
                if (placeholder) placeholder.style.display = '';
                this._updatePlaceholder(panelId, panelEl);
            }
            return;
        }

        this.addTrace(panelId, names[0], panelEl);
    }

    /** Show or hide a persistent "waiting for next variable" overlay on top of an existing chart. */
    _setPendingOverlay(panelId, panelEl, show) {
        const overlay = panelEl.querySelector('.drop-overlay');
        if (!overlay) return;
        if (show) {
            // On the phone layout nothing is dropped: the X is chosen, the Y is next.
            const pending = this.plots.get(panelId)?.phasePending || {};
            const message = !this.compactLayout || !pending.x ? this._dropMessage(panelId)
                : pending.y ? i18n.t('compactPendingZ').replace('{x}', pending.x).replace('{y}', pending.y)
                : i18n.t('compactPendingY').replace('{x}', pending.x);
            this._fillPendingOverlay(panelId, overlay, message);
        } else {
            overlay.classList.remove('active', 'pending');
        }
    }

    /**
     * The pending hint: what to drop next, and a way out. Without the Cancel
     * the only way to give up a half-built pair was to drop something and
     * delete the trace it made, or to clear the whole panel.
     */
    _fillPendingOverlay(panelId, overlay, message) {
        overlay.innerHTML = '';
        const span = document.createElement('span');
        span.textContent = message;
        overlay.appendChild(span);
        // The phone layout has its own Cancel in the banner above the plot.
        if (!this.compactLayout) overlay.appendChild(this._pendingCancelButton(panelId));
        overlay.classList.add('active', 'pending');
    }

    _pendingCancelButton(panelId) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pending-cancel-btn';
        btn.textContent = i18n.t('cancel');
        btn.title = i18n.t('pendingCancelTip');
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.cancelPhasePending(panelId);
        });
        return btn;
    }

    /** Forget the X (and Y) dropped so far for the next 2D/3D or correlation pair. */
    cancelPhasePending(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot?.phasePending?.x) return;
        plot.phasePending = { x: null, y: null, z: null, fileId: null };
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (panelEl) {
            this._setPendingOverlay(panelId, panelEl, false);
            this._updatePlaceholder(panelId, panelEl);
        }
        // Correlation lists the pending X in its options panel.
        if (plot.mode === 'correlation' && plot.correlationOptionsEl) this._renderCorrelationOptionsPanel?.(panelId, plot);
    }

    /** Message shown in the drop overlay depending on mode and current state. */
    _dropMessage(panelId, axis = null) {
        const plot = this.plots.get(panelId);
        if (!plot) return i18n.t('dropVariableHere');

        const pp   = plot.phasePending;
        const mode = plot.mode;
        const n    = plot.phaseTraces.length; // completed traces

        if (mode === 'dashboard') {
            return plot.traces.length === 0 ? i18n.t('dashboardDrop') : i18n.t('dashboardDropMore');
        }

        // Timeseries: always accept more variables
        if (mode === 'timeseries') {
            if (plot.timeseriesY2Enabled) {
                return axis === 'y2' ? i18n.t('timeseriesDropRightAxis') : i18n.t('timeseriesDropLeftAxis');
            }
            return plot.traces.length === 0
                ? i18n.t('dropTimeseriesMulti')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'fft') {
            return plot.traces.length === 0
                ? i18n.t('dropFftMulti')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'histogram') {
            return plot.traces.length === 0
                ? i18n.t('dropHistogramMulti')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'heatmap') {
            return plot.traces.length === 0
                ? i18n.t('dropHeatmapMulti')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'temporal-profile') {
            return plot.traces.length === 0
                ? i18n.t('temporalProfileDrop')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'integral') {
            return plot.traces.length === 0
                ? i18n.t('integralDrop')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'curve-fit') {
            return plot.traces.length === 0
                ? i18n.t('curveFitDrop')
                : i18n.t('dropToAddTrace');
        }

        if (mode === 'trend') {
            return plot.traces.length === 0
                ? i18n.t('trendDrop')
                : i18n.t('dropToAddTrace');
        }

        // State-anim mode
        if (mode === 'state-anim') {
            const sx = plot.stateSlots?.x || [];
            const dim = plot.stateAnimDim || 2;
            if (sx.length === 0) return dim === 3 ? i18n.t('dropState3dMulti') : i18n.t('dropState2dMulti');
            if (sx.length === 1) return i18n.t('dropStateX2');
            return dim === 3 ? i18n.t('dropStateX3') : i18n.t('dropVariableHere');
        }

        if (mode === 'correlation') {
            return !pp.x ? i18n.t('correlationDropX') : i18n.t('correlationDropY');
        }

        // Phase modes: guide axis by axis
        switch (mode) {
            case 'phase2d':
                return !pp.x ? i18n.t('dropPhase2dMulti') : i18n.t('dropY');
            case 'phase2dt':
                return !pp.x ? i18n.t('dropPhase2dtMulti') : i18n.t('dropYAutoTime');
            case 'phase3d':
                return !pp.x ? i18n.t('dropPhase3dMulti')
                     : !pp.y ? i18n.t('dropY')
                     :         i18n.t('dropZ');
        }
        return i18n.t('dropVariableHere');
    }

    // ─── Adding variables ──────────────────────────────────────────

    // Whether a text variable can go on this panel: as a state band on a time
    // series (an empty panel is one), never on an analysis. A refusal says so.
    _acceptsStateBand(panelId, variable, varName) {
        if (!this._isStateBandVariable?.(variable)) return false;
        const mode = this.plots.get(panelId)?.mode || 'timeseries';
        if (mode === 'timeseries') return true;
        const label = this._traceName(varName, this.activeFileId, { units: false });
        this._showStateBandNotice(panelId, i18n.t('stateBandRefusedMode').replace('{name}', label));
        return false;
    }

    addTrace(panelId, varName, panelEl, options = {}) {
        if (!this.data) return;
        // A card shows a text signal as well as a number.
        if (this.plots.get(panelId)?.mode === 'dashboard') {
            this._addDashboardCards(panelId, [varName], panelEl);
            return;
        }
        const variable = this.data.variables[varName];
        if (!variable || variable.plottable === false || variable.kind === 'abscissa') return;
        // A text column is drawn as a state band, on a time series only.
        if (variable.dataType === 'string' && !this._acceptsStateBand(panelId, variable, varName)) return;

        if (!this.plots.has(panelId)) {
            this.plots.set(panelId, this._makeState());
        }
        const plot = this.plots.get(panelId);

        if (plot.mode === 'timeseries') {
            this._addTimeseries(panelId, varName, panelEl, plot, options);
        } else if (plot.mode === 'fft') {
            this._addFftTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'histogram') {
            this._addHistogramTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'heatmap') {
            this._addHeatmapTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'temporal-profile') {
            this._addTemporalProfileTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'integral') {
            this._addIntegralTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'curve-fit') {
            this._addCurveFitTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'trend') {
            this._addTrendTrace(panelId, varName, panelEl, plot);
        } else if (plot.mode === 'state-anim') {
            this._addStateAnimVar(panelId, varName, panelEl, plot);
        } else {
            this._addPhaseVar(panelId, varName, panelEl, plot);
        }
        // The audio strip lists the panel's traces: a variable dropped in has
        // to appear in it without the user hunting for a way to refresh.
        this._syncAudioStrip?.(panelId);
    }

    /**
     * Take one curve off a timeseries panel.
     *
     * `fileId` narrows it to that file's trace: two loaded files can hold the
     * same variable name, and a caller removing one file's copy must not take
     * the other's off instead.
     */
    removeTrace(panelId, varName, fileId = null) {
        const plot = this.plots.get(panelId);
        if (!plot || !plot.div || plot.mode !== 'timeseries') return false;
        const index = plot.traces.findIndex(t => t.varName === varName
            && (fileId === null || t.fileId === fileId));
        return this._removeTimeseriesTraceAt(panelId, index);
    }

    /**
     * Drop one timeseries trace from the chart that is already on screen.
     *
     * Shift-clicking a legend entry used to splice the trace out and rebuild
     * the whole panel, which blanks the chart for as long as the re-plot takes
     * — and, since a rebuild destroys the chart, stopped whatever was playing,
     * even when the trace removed was not the one being heard. Deleting the
     * one curve leaves the chart, the panel and the sound alone.
     */
    _removeTimeseriesTraceAt(panelId, idx) {
        const plot = this.plots.get(panelId);
        if (!plot?.div || plot.mode !== 'timeseries') return false;
        if (!Number.isInteger(idx) || idx < 0 || idx >= plot.traces.length) return false;
        // A band's lane goes with it, and bands left without a curve lose the
        // Y axis: either way the lanes are laid out again once it is gone.
        const relayLanes = this._isStateBandTrace?.(plot.traces[idx]) || this._stateBandTraces?.(plot)?.length > 0;
        const removed = plot.traces[idx];
        plot.traces.splice(idx, 1);
        const markerWasAfterTrace = Number.isInteger(plot.markerTraceIdx) && idx < plot.markerTraceIdx;
        Plotly.deleteTraces(plot.div, idx).then(() => {
            if (markerWasAfterTrace) plot.markerTraceIdx -= 1;
            this._syncTimeseriesMarkerColors(plot);
            if (plot.traces.length === 0) this._clearPanel(panelId);
            else {
                this._syncCursorDisplay(panelId, plot);
                this._turnOffEmptyTimeseriesY2(panelId, plot, removed);
                if (relayLanes) {
                    Plotly.relayout(plot.div, this._stateBandLayoutUpdate(plot))
                        .then(() => this._refreshTimeseriesVisuals(panelId, plot))
                        .catch(error => console.warn('[state band] lanes relayout failed:', error));
                }
            }
            this._syncAudioStrip?.(panelId);
        });
        return true;
    }

    _addTimeseries(panelId, varName, panelEl, plot, options = {}) {
        if (plot.traces.find(t => t.varName === varName && t.fileId === this.activeFileId)) return; // deduplicate
        if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
        const axis = plot.timeseriesY2Enabled && options.axis === 'y2' ? 'y2' : 'y';
        // `traceStyle` is how a caller that needs the curve drawn a particular
        // way — dotted, markers only — says so BEFORE it is built. Setting those
        // fields afterwards means rebuilding the panel to apply them, which
        // blanks the chart and purges a div Plotly may still be redrawing (#39).
        plot.traces.push({
            varName,
            color: this._nextTraceColor(plot.traces),
            fileId: this.activeFileId,
            axis,
            ...(options.traceStyle || {}),
        });

        const added = plot.traces[plot.traces.length - 1];
        if (this._isStateBandTrace?.(added)) this._noticeStateBandOverflow?.(panelId, added);
        if (!plot.div) {
            // This panel is getting its first curve. Dropped beside panels that
            // already show one, it must not open on a window of its own: see
            // _linkedTimeWindow. Adding to a chart that EXISTS already keeps the
            // window (only Y expands), which is the behaviour this extends.
            plot._adoptLinkedTimeWindow = true;
            this._createChart(panelId, panelEl);
        } else if (this._stateBandTraces?.(plot)?.length) {
            // Beside state bands the axes are laid out again (a band takes a
            // lane; the first curve brings the Y axis back), then the trace
            // joins the chart that is there — never a redraw from scratch.
            this._addTimeTracesBesideBands(panelId, plot, [added]);
        } else {
            const t = plot.traces[plot.traces.length - 1];
            const insertIndex = Number.isInteger(plot.markerTraceIdx) ? plot.markerTraceIdx : undefined;
            const traceIndex = plot.traces.length - 1;
            const currentRange = plot.div._fullLayout?.xaxis?.range || plot.div.layout?.xaxis?.range || null;
            const builtTrace = this._buildTimeTrace(t, currentRange, plot, traceIndex);
            const addTracePromise = insertIndex === undefined
                ? Plotly.addTraces(plot.div, builtTrace)
                : Plotly.addTraces(plot.div, builtTrace, insertIndex);
            addTracePromise.then(() => {
                if (insertIndex !== undefined) plot.markerTraceIdx += 1;
                this._syncTimeseriesMarkerColors(plot);
                this._installLegendHoverHint(plot.div);
                this._expandTimeseriesYAxisForAddedTrace(plot, builtTrace, axis);
                // A trace is built from the overview, which is everything a
                // zoomed-out panel needs. Dropped onto a panel that is zoomed
                // in, it stayed at that resolution while every trace beside it
                // showed detail: only a zoom or a pan ever asked for the
                // viewport to be filled in. This is the call they make.
                this._refreshTimeseriesVisuals(panelId, plot);
            });
            // Update Y axis title: clear when 2+ traces (X/time label always stays)
            const layout = this._buildTimeLayout(plot);
            const relayout = { 'yaxis.title': layout.yaxis.title, margin: layout.margin };
            if (layout.yaxis2) relayout.yaxis2 = layout.yaxis2;
            Plotly.relayout(plot.div, relayout);
            this._syncCursorDisplay(panelId, plot);
        }
    }

    /**
     * Add several dropped variables to a timeseries panel in one go.
     *
     * One addTrace per variable meant one Plotly.addTraces and one relayout per
     * variable, each re-laying-out a chart that had just grown — so the cost
     * per variable climbed as the drop went on and the window stopped
     * repainting entirely: 20 variables over 100k rows blocked the thread for
     * 2.6 s and produced NOT ONE frame; 60 over 200k took 17 s (#40).
     *
     * Almost none of that was the data. Measured on the same drop, building
     * the decimated traces took 36 ms of the 2656 — the report's suspicion
     * that the variables were not being downsampled does not hold, and each
     * drawn trace really does carry ~2k points from 100k rows. The rest was
     * Plotly, called once per variable instead of once.
     *
     * So they are built together and handed over in a single call, and the
     * work that follows an add — the marker colours, the legend hint, the Y
     * expansion, the viewport fill — happens once rather than per variable.
     * The same two drops now take 147 ms and 418 ms.
     */
    _addTimeseriesBatch(panelId, varNames, panelEl, plot, options = {}) {
        const axis = plot.timeseriesY2Enabled && options.axis === 'y2' ? 'y2' : 'y';
        // Deduplicated against the panel AND within the drop itself: the same
        // name twice would otherwise become two identical traces, where the
        // per-variable path silently dropped the second.
        const seen = new Set();
        const fresh = varNames.filter((varName) => {
            if (seen.has(varName)) return false;
            seen.add(varName);
            return !plot.traces.some(t => t.varName === varName && t.fileId === this.activeFileId);
        });
        if (!fresh.length) return;
        // Asked once for the whole drop: every variable here comes from the
        // active file, so the answer cannot change between them.
        if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;

        // An empty panel has no chart to add to. The first variable creates it
        // through the ordinary path — that is a full render either way — and
        // the rest join it in one call.
        let pending = fresh;
        if (!plot.div) {
            this._addTimeseries(panelId, fresh[0], panelEl, plot, { axis });
            pending = fresh.slice(1);
            if (!pending.length || !plot.div) return;
        }

        if (this._stateBandTraces?.(plot)?.length
            || pending.some(varName => this._isStateBandVariable?.(this.data?.variables?.[varName]))) {
            // Bands on the panel, or coming: the lanes are laid out first.
            const states = pending.map((varName) => {
                const state = { varName, color: this._nextTraceColor(plot.traces), fileId: this.activeFileId, axis };
                plot.traces.push(state);
                if (this._isStateBandTrace?.(state)) this._noticeStateBandOverflow?.(panelId, state);
                return state;
            });
            this._addTimeTracesBesideBands(panelId, plot, states);
            return;
        }
        const insertAt = Number.isInteger(plot.markerTraceIdx) ? plot.markerTraceIdx : null;
        const currentRange = plot.div._fullLayout?.xaxis?.range || plot.div.layout?.xaxis?.range || null;
        const built = [];
        const indices = [];
        for (const varName of pending) {
            // _nextTraceColor reads the array as it grows, so the colours have
            // to be assigned one at a time even though the add is batched.
            const state = { varName, color: this._nextTraceColor(plot.traces), fileId: this.activeFileId, axis };
            plot.traces.push(state);
            built.push(this._buildTimeTrace(state, currentRange, plot, plot.traces.length - 1));
            if (insertAt !== null) indices.push(insertAt + indices.length);
        }

        const added = indices.length ? Plotly.addTraces(plot.div, built, indices) : Plotly.addTraces(plot.div, built);
        added.then(() => {
            if (insertAt !== null) plot.markerTraceIdx += built.length;
            this._syncTimeseriesMarkerColors(plot);
            this._installLegendHoverHint(plot.div);
            for (const trace of built) this._expandTimeseriesYAxisForAddedTrace(plot, trace, axis);
            // Dropped onto a panel that is zoomed in, a trace built from the
            // overview stays at that resolution until something asks for the
            // viewport. One call covers every trace just added.
            this._refreshTimeseriesVisuals(panelId, plot);
        });

        // Y axis title: cleared once 2+ traces share it. Same single relayout
        // the per-variable path did, now done once for the whole drop.
        const layout = this._buildTimeLayout(plot);
        const relayout = { 'yaxis.title': layout.yaxis.title, margin: layout.margin };
        if (layout.yaxis2) relayout.yaxis2 = layout.yaxis2;
        Plotly.relayout(plot.div, relayout);
        this._syncCursorDisplay(panelId, plot);
        this._syncAudioStrip?.(panelId);
    }

    _expandTimeseriesYAxisForAddedTrace(plot, builtTrace, axis = 'y') {
        if (!plot?.div || !builtTrace) return Promise.resolve();
        const axisKey = axis === 'y2' ? 'yaxis2' : 'yaxis';
        const axisLayout = plot.div._fullLayout?.[axisKey];
        // Plotly already expands an autoranged axis. This helper is only for a
        // user-controlled Y view, where addTraces intentionally preserves zoom.
        if (!axisLayout || axisLayout.autorange !== false) return Promise.resolve();
        const isLog = axisLayout.type === 'log';
        const extent = this._extentInAxisUnits(this._finiteExtent([builtTrace.y], { positive: isLog }), isLog);
        const range = expandedAxisRangeForExtent(axisLayout.range, extent);
        if (!range) return Promise.resolve();
        return Plotly.relayout(plot.div, {
            [`${axisKey}.range`]: range,
            [`${axisKey}.autorange`]: false,
        });
    }

    _addPhaseVar(panelId, varName, panelEl, plot) {
        const pp   = plot.phasePending;
        const mode = plot.mode;

        // _handleVariableDrop brings a pair into one file; whoever adds a
        // signal without it must not make one that is looked up in the wrong file.
        const started = this._startedPair(plot);
        if (started && started.fileId !== this.activeFileId) {
            this._alertPairAcrossFiles(started, { name: varName, fileId: this.activeFileId });
            return;
        }

        // Fill the next empty slot in the pending trace
        if (!pp.x)                         { pp.x = varName; pp.fileId = this.activeFileId; }
        else if (!pp.y)                    { pp.y = varName; }
        else if (mode === 'phase3d' && !pp.z) { pp.z = varName; }
        else {
            // All slots full for this trace → start a new one
            pp.x = varName; pp.fileId = this.activeFileId;
            pp.y = null;
            pp.z = null;
        }

        const ready = (mode === 'phase2d'  && pp.x && pp.y)          ||
                      (mode === 'phase2dt' && pp.x && pp.y)          ||
                      (mode === 'correlation' && pp.x && pp.y)       ||
                      (mode === 'phase3d'  && pp.x && pp.y && pp.z);

        if (ready) {
            // Commit pending → completed trace
            if (!this._canAddTraceWithFileTime(plot, pp.fileId)) {
                plot.phasePending = { x: null, y: null, z: null, fileId: null };
                this._setPendingOverlay(panelId, panelEl, false);
                return;
            }
            const color = this._nextTraceColor(plot.phaseTraces);
            plot.phaseTraces.push({ x: pp.x, y: pp.y, z: pp.z || null, color, fileId: pp.fileId });
            plot.phasePending = { x: null, y: null, z: null, fileId: null };

            if (!plot.div) this._createChart(panelId, panelEl);
            else if (mode === 'correlation') this._updateCorrelationChart(panelId, plot);
            else           this._updatePhaseChart(panelId, plot);
            this._setPendingOverlay(panelId, panelEl, false);
        } else {
            this._updatePlaceholder(panelId, panelEl);
            // Only show overlay hint when a chart already exists (placeholder handles the empty case)
            if (plot.div) this._setPendingOverlay(panelId, panelEl, true);
        }
    }

    // ─── Chart creation ────────────────────────────────────────────

    _createChart(panelId, panelEl) {
        const plot = this.plots.get(panelId);
        if (!this._hasContent(plot)) return;
        if (plot.mode === 'dashboard') {
            this._createDashboard(panelId, panelEl);
            return;
        }
        if (plot.mode === 'fft') {
            this._createFftChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'histogram') {
            this._createHistogramChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'heatmap') {
            this._createHeatmapChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'temporal-profile') {
            this._createTemporalProfileChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'integral') {
            this._createIntegralChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'curve-fit') {
            this._createCurveFitChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'trend') {
            this._createTrendChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'correlation') {
            this._createCorrelationChart(panelId, panelEl);
            return;
        }
        if (plot.mode === 'timeseries'
            && this._timeseriesNeedsEagerDetailLoading(plot)
            && !plot._eagerInitialDetailReady) {
            if (plot._eagerInitialDetailDeferred) return;
            // Paint the same progress pill used by lazy detail before the first
            // full-range downsample/layout pass starts. On a 160M-sample eager
            // audio trace that synchronous pass takes a few seconds; without a
            // task boundary the panel remains blank with no explanation.
            const token = {};
            plot._eagerInitialDetailDeferred = true;
            plot._eagerInitialDetailToken = token;
            this._setEagerDetailLoading(plot, true, panelEl);
            this._yieldForDetailIndicatorPaint().then(() => {
                // A layout re-render (language change, split, session restore)
                // wipes the panel elements without calling _destroyChart, so by
                // now both the element captured above and plot.div can be
                // detached. Re-find the live panel, and read a detached
                // plot.div as "no chart here" — testing plot.div alone let a
                // stale ref cancel the rebuild, leaving the panel empty for
                // good on exactly the traces that need this deferral.
                const livePanelEl = panelEl.isConnected
                    ? panelEl
                    : document.querySelector(`.layout-panel[data-id="${panelId}"]`);
                if (plot._eagerInitialDetailToken !== token
                    || this.plots.get(panelId) !== plot
                    || plot.mode !== 'timeseries'
                    || !livePanelEl
                    || plot.div?.isConnected) {
                    delete plot._eagerInitialDetailDeferred;
                    this._setEagerDetailLoading(plot, false, livePanelEl || panelEl);
                    return;
                }
                delete plot._eagerInitialDetailDeferred;
                plot._eagerInitialDetailReady = true;
                this._createChart(panelId, livePanelEl);
            });
            return;
        }
        const restoreView = plot._pendingViewRestore || null;
        delete plot._pendingViewRestore;

        const placeholder = panelEl.querySelector('.layout-panel-placeholder');
        if (placeholder) placeholder.style.display = 'none';

        const div = document.createElement('div');
        div.className = `plotly-container plotly-mode-${plot.mode}`;
        panelEl.appendChild(div);
        plot.div = div;
        if (plot.mode === 'timeseries' || plot.mode === 'phase2d') {
            // Install before Plotly registers native dblclick/modebar handlers.
            // On a 2D plot Plotly's own double click ('reset+autosize') would
            // otherwise run after ours: away from the first view it resets to
            // the ranges of the first render (often just the first pair), at
            // that view it autoranges, so each double click flipped between them.
            this._installEagerTimeseriesAutoscaleGuards(panelId, plot, div);
        }

        // NaN/Inf and Gaps toggling rebuilds the timeseries so line breaks can
        // be added safely. Show their lazy-search pill on the first empty frame,
        // before Plotly initialization and before either DuckDB query starts.
        const initialLazyMissingSearch = plot.mode === 'timeseries'
            && (plot.showNaN || plot.showGaps)
            && plot.traces.some(trace => !!this.files.get(trace.fileId)?.data?._duckdb?.viewMode);
        if (initialLazyMissingSearch) this._setMissingDensityNotice?.(plot, 'loading');

        const { traces, layout } = this._buildPlotData(plot);
        // A first curve dropped onto an empty panel, with linked panels already
        // showing a window: open on theirs rather than on this trace's own
        // extent. A view being restored — a session, a rebuild, a mode change —
        // is a window the panel already had, and still wins.
        const adoptLinkedWindow = plot._adoptLinkedTimeWindow;
        delete plot._adoptLinkedTimeWindow;
        const shared = adoptLinkedWindow && !restoreView
            ? this._linkedTimeWindow(panelId, plot)
            : null;
        // Unless the record does not reach that window at all. Adopting it then
        // opens the panel on an empty chart, which says less than the curve
        // does. The window widens to cover both instead, and — since the link
        // means ONE window — the panels already on screen move with it: fitting
        // this panel alone would leave them where they were, which is the
        // misalignment the adoption above exists to stop.
        const ownRange = layout.xaxis?.range;
        const widen = !!shared && !!ownRange && !this._timeWindowsOverlap(ownRange, shared);
        const linkedWindow = widen
            ? this._mergedTimeWindow(plot, ownRange, shared)
            : (shared || null);
        if (linkedWindow && layout.xaxis) {
            layout.xaxis.range = linkedWindow;
            layout.xaxis.autorange = false;
        }
        // A long calendar dataset made in the app (Create data) opens on its
        // first days — a readable week rather than a year of ink; the data are
        // all there, and Fit X shows them. One shot, asked for by whoever adds
        // the first curve (`_openingTimeSpanMs`); a restored view or a window
        // shared with linked panels wins.
        const openingSpan = plot._openingTimeSpanMs;
        delete plot._openingTimeSpanMs;
        let openingWindow = null;
        if (openingSpan > 0 && !restoreView && !linkedWindow && layout.xaxis?.type === 'date' && typeof ownRange?.[0] === 'string') {
            const first = Date.parse(ownRange[0]);
            const last = Date.parse(ownRange[1]);
            if (Number.isFinite(first) && Number.isFinite(last) && last - first > openingSpan) {
                openingWindow = [ownRange[0], new Date(first + openingSpan).toISOString()];
                layout.xaxis.range = openingWindow;
                layout.xaxis.autorange = false;
            }
        }
        const config = this._getPlotlyConfig();

        Plotly.newPlot(div, traces, layout, config).then(() => {
            // The duration and generated-calendar axes carry tick values worked
            // out for a span — the panel's own, here — so the adopted window
            // needs its own ticks. A real date axis has Plotly's, for any range.
            if (linkedWindow || openingWindow) this._refreshElapsedDateTimeAxisTicks(plot, linkedWindow || openingWindow);
            // A widened window is a new window for the whole link, carried the
            // way a pan carries one.
            if (widen && linkedWindow) {
                this._syncXAxisUpdate(panelId, {
                    'xaxis.range': linkedWindow,
                    'xaxis.autorange': false,
                });
            }
            if (plot._eagerInitialDetailReady) {
                delete plot._eagerInitialDetailReady;
                plot._eagerInitialDetailToken = null;
                this._setEagerDetailLoading(plot, false, panelEl);
            }
            this._refreshActionBtns(panelId);
            const finish3DSetup = () => {
                if (!this._is3D(plot.mode)) return;
                this._add3DAxisDecorations(plot);
            };
            const viewPromise = restoreView
                ? this._restorePlotView(plot, restoreView)
                : (this._is3D(plot.mode) ? this._setCamera(panelId, 'home') : Promise.resolve());
            Promise.resolve(viewPromise).then(() => {
                if (plot.mode === 'timeseries') this._refreshTimeseriesVisuals(panelId, plot);
                else if (plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
                    this._refreshPhaseVisualsLazy?.(panelId, plot);
                    // Build the FFT-like fit workspace for a phase2d panel that
                    // loads with the workspace open (session restore, language
                    // change, or switching in from Correlation). Test the live
                    // DOM, not a possibly-stale container ref (a layout re-render
                    // wipes the panel without calling _destroyChart).
                    if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled
                        && !plot.div.closest('.phase2d-fit-container')) {
                        plot._phase2dFitPendingTimeView = restoreView?.phase2dFitTime || null;
                        this._enterPhase2dFitShell?.(panelId, plot);
                    }
                }
                finish3DSetup();
                // Ctrl+Z: the view the chart opens with is the baseline.
                this._bindViewHistory(panelId, plot);
            });
            if (plot.mode !== 'timeseries') {
                div.on('plotly_doubleclick', () => {
                    this._autoScalePlot(panelId, plot);
                    // A double tap reaches Plotly unguarded, and Plotly applies its
                    // own reset/autorange after this event: autoscale once more
                    // after it, so the full extent of every trace is what stays.
                    if (plot.mode === 'phase2d') setTimeout(() => this._autoScalePlot(panelId, plot), 0);
                    return false;
                });
            }
            // Axis sync, hover sync, and scroll-wheel pan (timeseries only)
            if (plot.mode === 'timeseries') {
                this._installStateBandLabelEvents?.(panelId, plot);
                div.on('plotly_relayouting', (ed) => this._onRelayouting(panelId, ed));
                div.on('plotly_relayout', (ed) => this._onRelayout(panelId, ed));
                div.on('plotly_hover',    (ed) => this._onHover(panelId, ed));
                div.on('plotly_unhover',  ()   => this._onUnhover(panelId));
            } else if (plot.mode === 'phase2d') {
                div.on('plotly_relayout', (ed) => {
                    if (ed?.['xaxis.autorange'] === true || ed?.['yaxis.autorange'] === true) {
                        this._autoScalePlot(panelId, plot);
                    }
                });
            }
            // Middle-click pan, right-button drag pan, two-finger horizontal
            // trackpad swipe. Shared with the state animation, which builds its
            // chart on its own path and passes gesture hooks of its own.
            if (plot.mode === 'timeseries' || plot.mode === 'phase2d') {
                this._install2DPanGestures(panelId, plot, div, {
                    // A right-drag has always committed on both modes; the wheel
                    // pan only on timeseries, which is the one with an axis sync
                    // and a window to refetch.
                    dragFinalize: (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange }),
                    wheelFinalize: plot.mode === 'timeseries'
                        ? (xRange) => this._onRelayout(panelId, { 'xaxis.range': xRange })
                        : null,
                });
            }
            // Track legend visibility in our own state so it survives re-renders.
            // We match by trace name, not by curveNumber, because marker traces inserted via
            // Plotly.addTraces shift the indices and make curveNumber unreliable.
            const toggleVisByName = (clickedName) => {
                if (clickedName === '__hover__') return;
                if (plot.mode === 'timeseries') {
                    const t = plot.traces.find(t => this._traceName(t.varName, t.fileId) === clickedName);
                    if (t) t.visible = (t.visible === 'legendonly') ? true : 'legendonly';
                } else {
                    const t = plot.phaseTraces.find(pt => {
                        return this._phaseTraceName(plot, pt) === clickedName;
                    });
                    if (t) t.visible = (t.visible === 'legendonly') ? true : 'legendonly';
                }
            };
            const removeByLegendName = (clickedName) => {
                if (!clickedName || clickedName === '__hover__') return false;
                if (plot.mode === 'timeseries') {
                    const idx = plot.traces.findIndex(t => this._traceName(t.varName, t.fileId) === clickedName);
                    if (idx < 0) return false;
                    // Incremental: no rebuild, so no blank frame and no
                    // interrupted playback.
                    return this._removeTimeseriesTraceAt(panelId, idx);
                } else {
                    const idx = plot.phaseTraces.findIndex(pt => this._phaseTraceName(plot, pt) === clickedName);
                    if (idx < 0) return false;
                    plot.phaseTraces.splice(idx, 1);
                }
                this._rebuildPanel(panelId);
                return true;
            };
            let lastMouseDownHadShift = false;
            div.addEventListener('mousedown', (e) => {
                lastMouseDownHadShift = !!e.shiftKey;
            }, { capture: true });
            div.on('plotly_legendclick', (ed) => {
                // Plotly also emits legendclick for the secondary mouse button.
                // The context menu owns that gesture, so it must never toggle visibility.
                if (ed.event?.button !== undefined && ed.event.button !== 0) {
                    lastMouseDownHadShift = false;
                    return false;
                }
                const clickedName = ed.data[ed.curveNumber]?.name;
                const shiftClick = !!(ed.event?.shiftKey || lastMouseDownHadShift);
                lastMouseDownHadShift = false;
                if (shiftClick) {
                    removeByLegendName(clickedName);
                    return false;
                }
                toggleVisByName(clickedName);
                setTimeout(() => {
                    this._syncCursorDisplay(panelId, plot);
                    this._refreshMissingOverlayForVisibility(panelId, plot);
                }, 0);
            });
            // Double-click isolates one trace (or restores all). Read _fullData after it settles.
            // The trace's own state follows by the name the legend shows — as
            // a single click does (toggleVisByName). It compared the variable
            // name with the legend's ("[file] Angle", "a vs b"), so it never
            // matched, and a 2D plot was not followed at all: after a double
            // click the plot showed one trace while the app still counted them
            // all, and Fit X / Fit Y / Fit all framed the hidden ones too.
            div.on('plotly_legenddoubleclick', () => {
                setTimeout(() => {
                    if (!plot.div || !plot.div._fullData) return;
                    const named = plot.mode === 'timeseries'
                        ? plot.traces.map(t => [this._traceName(t.varName, t.fileId), t])
                        : (plot.phaseTraces || []).map(pt => [this._phaseTraceName(plot, pt), pt]);
                    const byName = new Map(named);
                    plot.div._fullData.forEach(fd => {
                        if (!fd?.name || fd.name.startsWith('__')) return;
                        const t = byName.get(fd.name);
                        if (t) t.visible = fd.visible ?? true;
                    });
                    this._syncCursorDisplay?.(panelId, plot);
                    this._refreshMissingOverlayForVisibility(panelId, plot);
                }, 50);
            });
            div.on('plotly_afterplot', () => {
                this._installLegendHoverHint(div);
                this._refreshPanelDomOverlays(plot);
            });
            this._installLegendHoverHint(div);
            // Pre-allocate marker trace for hover sync on all modes
            this._initMarkerTrace(plot);
            this._installCursorHandlers(panelId, plot);
            this._syncCursorDisplay(panelId, plot);
            // Resize observer
            let timer;
            const ro = new ResizeObserver(() => {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    // Hidden (the phone layout shows one panel at a time): Plotly
                    // rejects it, and the panel is resized when it is shown.
                    if (!div.isConnected || div.offsetParent === null) return;
                    Promise.resolve(Plotly.Plots.resize(div)).then(() => {
                        requestAnimationFrame(() => this._refreshPanelDomOverlays(plot));
                    }).catch(() => {});
                }, 50);
            });
            ro.observe(panelEl);
            plot.resizeObserver = ro;
        });
    }

    _updatePhaseChart(panelId, plot) {
        if (!plot.div) return;
        // With the 2D fit workspace open, appending one trace would land it after
        // the fit curves + origin (wrong order) and leave the time pane / pair
        // dropdown stale. Do a full rebuild of both panes + the drawer instead.
        if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled && plot.phase2dFitContainer) {
            this._rerenderPhase2dPlot?.(panelId, plot);
            this._refreshPhase2dFitTimePlot?.(panelId, plot, { preserveView: true, preserveY: false });
            this._renderPhase2dFitDrawer?.(panelId, plot);
            if (this._hasLazyPhase2dPairs?.(plot)) this._refreshPhase2dLazyFits?.(panelId, plot);
            return;
        }
        // Add only the newest phase trace — never touches the camera/scene.
        // Note: _buildPhase2DTraces appends an __origin__ cross AFTER the phase traces,
        // so we index by phaseTraces.length-1 rather than allTraces.length-1.
        const allTraces = this._buildPlotData(plot).traces;
        const newTrace = allTraces[plot.phaseTraces.length - 1];
        Plotly.addTraces(plot.div, newTrace).then(() => {
            // Add a corresponding marker trace for hover sync
            const panelEl = plot.div.closest('.layout-panel');
            this._addOneMarkerTrace(plot, plot.phaseTraces[plot.phaseTraces.length - 1]);
            this._installLegendHoverHint(plot.div);
            this._refreshPhaseVisualsLazy?.(panelId, plot);
        });
        // Update legend and axis titles (no scene keys → no camera reset for 3D)
        const { bg, gridColor, legendBg } = this._colors();
        const relayoutUpdate = {
            showlegend: true,
            legend: this._legendConfig(legendBg, gridColor),
        };
        if (plot.mode === 'phase2d') {
            const layout = this._buildPhase2DLayout(plot);
            relayoutUpdate['xaxis.title'] = layout.xaxis.title;
            relayoutUpdate['yaxis.title'] = layout.yaxis.title;
        } else if (plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
            const isTimez = plot.mode === 'phase2dt';
            const layout = this._buildPhase3DLayout(plot, isTimez);
            // Read current camera so relayout doesn't reset it
            const cam = plot.div._fullLayout?.scene?.camera;
            relayoutUpdate['scene.xaxis.title'] = layout.scene.xaxis.title;
            relayoutUpdate['scene.yaxis.title'] = layout.scene.yaxis.title;
            relayoutUpdate['scene.zaxis.title'] = layout.scene.zaxis.title;
            // Update axis ranges so added traces expand the box (autorange:false is used)
            relayoutUpdate['scene.xaxis.range'] = layout.scene.xaxis.range;
            relayoutUpdate['scene.yaxis.range'] = layout.scene.yaxis.range;
            relayoutUpdate['scene.zaxis.range'] = layout.scene.zaxis.range;
            if (isTimez) {
                Object.assign(relayoutUpdate, this._timeAxisRelayoutUpdate(layout.scene.xaxis, 'scene.xaxis'));
            }
            if (cam) relayoutUpdate['scene.camera'] = cam;
        }
        Plotly.relayout(plot.div, relayoutUpdate);
    }

    _installLegendHoverHint(div) {
        if (!div) return;
        requestAnimationFrame(() => {
            const items = div.querySelectorAll('.legend .traces');
            items.forEach(item => {
                let title = [...item.children].find(child => child.tagName?.toLowerCase() === 'title');
                if (!title) {
                    title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
                    item.insertBefore(title, item.firstChild);
                }
                // A tooltip is plain text; the **emphasis** markers are for the
                // placeholder hint that renders the same string as HTML.
                title.textContent = i18n.plain('legendHint');
            });
        });
    }

    _legendFullTraceFromContextEvent(div, event) {
        const item = event.target?.closest?.('.legend .traces');
        if (!item) return false;
        const items = [...div.querySelectorAll('.legend .traces')];
        const legendIndex = items.indexOf(item);
        if (legendIndex < 0) return null;
        const legendTraces = (div._fullData || []).filter(fd => fd.showlegend !== false && fd.name !== '__hover__');
        return legendTraces[legendIndex] || null;
    }

    _handlePlotLegendContextMenu(panelId, plot, div, event) {
        if (plot.mode === 'timeseries') return this._handleTimeseriesLegendContextMenu(panelId, plot, div, event);
        if (plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
            return this._handlePhaseLegendContextMenu(panelId, plot, div, event);
        }
        return false;
    }

    _handleTimeseriesLegendContextMenu(panelId, plot, div, event) {
        const fullTrace = this._legendFullTraceFromContextEvent(div, event);
        const clickedName = fullTrace?.name;
        const trace = plot.traces.find(t => this._traceName(t.varName, t.fileId) === clickedName);
        if (!trace) return false;
        event.preventDefault();
        event.stopPropagation();
        this._showTimeseriesAxisMenu(panelId, plot, trace, event);
        return true;
    }

    _handlePhaseLegendContextMenu(panelId, plot, div, event) {
        const fullTrace = this._legendFullTraceFromContextEvent(div, event);
        const clickedName = fullTrace?.name;
        const trace = (plot.phaseTraces || []).find(pt => this._phaseTraceName(plot, pt) === clickedName);
        if (!trace) return false;
        event.preventDefault();
        event.stopPropagation();
        this._showLegendTraceMenu(event, trace, {
            onShow: () => this._setPhaseLegendSelection(panelId, plot, trace, 'show'),
            onHide: () => this._setPhaseLegendSelection(panelId, plot, trace, 'hide'),
            onOnly: () => this._setPhaseLegendSelection(panelId, plot, trace, 'only'),
            onRemove: () => this._removePhaseTraceFromLegend(panelId, plot, trace),
        });
        return true;
    }

    // The legend's context menu, for every mode: show/hide, only this, remove,
    // then the caller's own `extraActions` ({ labelKey, action, className?,
    // icon? }, the icon a name from ui/legend-menu-icons.js), then the trace's
    // colour and place among the others (trace-style-methods.js).
    _showLegendTraceMenu(event, trace, actions, extraActions = []) {
        const hidden = trace.visible === 'legendonly' || trace.visible === false;
        const point = { x: event.clientX, y: event.clientY };
        this._openTraceMenu(point, [
            {
                labelKey: hidden ? 'legendMenuShowTrace' : 'legendMenuHideTrace',
                action: () => (hidden ? actions.onShow?.() : actions.onHide?.()),
                icon: hidden ? 'show' : 'hide',
            },
            { labelKey: 'legendMenuSelectOnlyTrace', action: () => actions.onOnly?.(), icon: 'only' },
            { labelKey: 'legendMenuRemoveTrace', action: () => actions.onRemove?.(), className: 'legend-menu-danger', icon: 'remove' },
            ...extraActions,
            ...(this._traceStyleMenuItems?.(trace, { point }) || []),
        ]);
    }

    // A menu of trace actions at `point` (page pixels): the legend's, and on
    // the phone the one a trace's row in the Plot sheet opens. Each item is
    // { labelKey, action, className?, icon?, disabled? }.
    _openTraceMenu(point, items) {
        document.querySelector('.timeseries-axis-menu')?.remove();
        const menu = document.createElement('div');
        menu.className = 'timeseries-axis-menu';
        menu.setAttribute('role', 'menu');
        const close = (closeEvent = null) => {
            if (closeEvent?.type === 'pointerdown' && menu.contains(closeEvent.target)) return;
            if (closeEvent?.type === 'keydown' && closeEvent.key !== 'Escape') return;
            menu.remove();
            document.removeEventListener('pointerdown', close, true);
            document.removeEventListener('keydown', close, true);
        };
        // Each action: its icon in a column of its own (so the labels line
        // up), then its label, which stays the button's accessible name.
        const addAction = ({ labelKey, action, className = '', icon = '', disabled = false }) => {
            const actionButton = document.createElement('button');
            actionButton.type = 'button';
            actionButton.setAttribute('role', 'menuitem');
            actionButton.className = ['legend-menu-item', className].filter(Boolean).join(' ');
            const iconEl = document.createElement('span');
            iconEl.className = 'legend-menu-icon';
            iconEl.setAttribute('aria-hidden', 'true');
            iconEl.innerHTML = legendMenuIcon(icon);
            if (icon) actionButton.dataset.icon = icon;
            const labelEl = document.createElement('span');
            labelEl.className = 'legend-menu-label';
            labelEl.textContent = i18n.t(labelKey);
            actionButton.append(iconEl, labelEl);
            // A move that would leave the trace where it is: shown, but off.
            actionButton.disabled = !!disabled;
            actionButton.addEventListener('click', async () => {
                actionButton.disabled = true;
                close();
                try {
                    await action();
                } catch (error) {
                    console.error('[legend] context-menu action failed:', error);
                }
            });
            menu.appendChild(actionButton);
            return actionButton;
        };
        for (const item of items) addAction(item);
        document.body.appendChild(menu);
        const x = Math.min(point.x, window.innerWidth - menu.offsetWidth - 8);
        const y = Math.min(point.y, window.innerHeight - menu.offsetHeight - 8);
        menu.style.left = `${Math.max(8, x)}px`;
        menu.style.top = `${Math.max(8, y)}px`;
        // Escape works from the moment the menu is up: with the key listener
        // on the same timer as the pointer one, there were a few milliseconds
        // in which the menu was open and Escape did nothing (the Marks, View
        // and Analysis menus had the same gap, closed in marks-methods.js).
        // The pointer listener still waits a tick, or the press that opened
        // the menu would close it.
        document.addEventListener('keydown', close, true);
        setTimeout(() => {
            if (!menu.isConnected) return;
            document.addEventListener('pointerdown', close, true);
        }, 0);
        return menu;
    }

    _showTimeseriesAxisMenu(panelId, plot, trace, event) {
        const moveRight = this._traceYAxis(trace, plot) !== 'y2';
        const stepped = this._traceIsStepped(trace);
        this._showLegendTraceMenu(event, trace, {
            onShow: () => this._setTimeseriesLegendSelection(panelId, plot, trace, 'show'),
            onHide: () => this._setTimeseriesLegendSelection(panelId, plot, trace, 'hide'),
            onOnly: () => this._setTimeseriesLegendSelection(panelId, plot, trace, 'only'),
            onRemove: () => this._removeTimeseriesTraceFromLegend(panelId, plot, trace),
        }, [{
            labelKey: moveRight ? 'timeseriesY2MoveRight' : 'timeseriesY2MoveLeft',
            action: () => this._moveTimeseriesTraceToAxis(panelId, plot, trace, moveRight ? 'y2' : 'y'),
            className: 'timeseries-axis-menu-divider',
            icon: moveRight ? 'axisRight' : 'axisLeft',
        }, {
            // Stairs vs straight line: helps read discrete/sampled variables.
            labelKey: stepped ? 'legendMenuLineLinear' : 'legendMenuLineStairs',
            action: () => this._setTimeseriesTraceLineShape(panelId, plot, trace, stepped ? 'linear' : 'hv'),
            icon: stepped ? 'linear' : 'stairs',
        }]);
    }

    // Effective line shape of a trace: an explicit per-trace override wins,
    // otherwise the variable decides (see _variableDefaultsToStairs).
    _traceIsStepped(trace) {
        if (trace.lineShape) return trace.lineShape === 'hv';
        const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
        return this._variableDefaultsToStairs(variable);
    }

    _setTimeseriesTraceLineShape(panelId, plot, trace, shape) {
        if (!plot?.div || plot.mode !== 'timeseries') return;
        trace.lineShape = shape === 'hv' ? 'hv' : 'linear';
        // Rebuild the panel (view preserved): switching to/from steps can also
        // flip scattergl↔scatter, which a plain restyle cannot do.
        this._rebuildPanel(panelId, { preserveView: true });
    }

    async _setTimeseriesLegendSelection(panelId, plot, selectedTrace, action) {
        if (!plot?.div || plot.mode !== 'timeseries') return;
        const updates = [];
        for (const trace of plot.traces || []) {
            let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
            if (action === 'show' && trace === selectedTrace) visible = true;
            if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
            if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
            trace.visible = visible;
            const name = this._traceName(trace.varName, trace.fileId);
            const curveIndex = (plot.div._fullData || []).findIndex(fullTrace =>
                fullTrace.name === name && fullTrace.showlegend !== false);
            if (curveIndex >= 0) updates.push({ curveIndex, visible });
        }
        if (!updates.length) return;
        await Plotly.restyle(
            plot.div,
            { visible: updates.map(update => update.visible) },
            updates.map(update => update.curveIndex),
        );
        this._syncCursorDisplay(panelId, plot);
        this._refreshPanelDomOverlays(plot);
    }

    async _setPhaseLegendSelection(panelId, plot, selectedTrace, action) {
        if (!plot?.div || !(plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d')) return;
        for (const trace of plot.phaseTraces || []) {
            let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
            if (action === 'show' && trace === selectedTrace) visible = true;
            if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
            if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
            trace.visible = visible;
        }
        this._rebuildPanel(panelId, { preserveView: true });
    }

    async _removePhaseTraceFromLegend(panelId, plot, trace) {
        if (!plot?.div || !(plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d')) return;
        const index = (plot.phaseTraces || []).indexOf(trace);
        if (index < 0) return;
        plot.phaseTraces.splice(index, 1);
        if (!plot.phaseTraces.length) this._clearPanel(panelId);
        else this._rebuildPanel(panelId, { preserveView: true });
    }

    async _removeTimeseriesTraceFromLegend(panelId, plot, trace) {
        if (!plot?.div || plot.mode !== 'timeseries') return;
        const stateIndex = plot.traces.indexOf(trace);
        if (stateIndex < 0) return;
        const traceName = this._traceName(trace.varName, trace.fileId);
        const curveIndex = (plot.div._fullData || []).findIndex(fullTrace =>
            fullTrace.name === traceName && fullTrace.showlegend !== false);
        if (curveIndex < 0) return;
        plot.traces.splice(stateIndex, 1);
        await Plotly.deleteTraces(plot.div, curveIndex);
        if (!plot.traces.length) {
            this._clearPanel(panelId);
            return;
        }
        if (await this._turnOffEmptyTimeseriesY2(panelId, plot, trace)) {
            this._syncCursorDisplay(panelId, plot);
            this._refreshPanelDomOverlays(plot);
            return;
        }
        const layout = this._buildTimeLayout(plot);
        await Plotly.relayout(plot.div, {
            'yaxis.title': layout.yaxis.title,
            'yaxis2.title': layout.yaxis2?.title || { text: '' },
            margin: layout.margin,
        });
        this._syncCursorDisplay(panelId, plot);
        this._refreshPanelDomOverlays(plot);
    }

    /**
     * Whether Plotly draws the right-hand Y axis of a time panel right now.
     *
     * `timeseriesY2Enabled` is what the panel wants; Plotly only lays out an
     * overlaying axis that some curve is drawn on. Y2 turned on with no curve
     * moved to it, or left behind by the curve that was on it, is in the layout
     * the app built but not in `_fullLayout` — and a relayout of
     * `yaxis2.range` (or `.autorange`) then throws inside Plotly
     * ("reading '_inputDomain'"), taking the whole update with it: the Home
     * button and the double-click did nothing.
     */
    _timeseriesY2Drawn(plot) {
        return !!(plot?.timeseriesY2Enabled && plot.div?._fullLayout?.yaxis2);
    }

    /**
     * After `removed` left a time panel: if it was the last curve on the
     * right-hand axis, turn Y2 off, as moving that curve back to the left
     * does. Resolves true when it did (the axis titles and margins are then
     * laid out again here).
     */
    async _turnOffEmptyTimeseriesY2(panelId, plot, removed) {
        if (!plot?.div || !plot.timeseriesY2Enabled || removed?.axis !== 'y2') return false;
        if ((plot.traces || []).some(candidate => candidate.axis === 'y2')) return false;
        plot.timeseriesY2Enabled = false;
        const layout = this._buildTimeLayout(plot);
        await Plotly.relayout(plot.div, {
            yaxis2: null,
            'yaxis.title': layout.yaxis.title,
            margin: layout.margin,
        });
        this._refreshActionBtns(panelId);
        this._syncMarksControls?.(panelId);
        return true;
    }

    async _moveTimeseriesTraceToAxis(panelId, plot, trace, targetAxis) {
        if (!plot?.div || plot.mode !== 'timeseries') return;
        const axis = targetAxis === 'y2' ? 'y2' : 'y';
        if (this._traceYAxis(trace, plot) === axis) return;
        const traceName = this._traceName(trace.varName, trace.fileId);
        const curveIndex = (plot.div._fullData || []).findIndex(fullTrace =>
            fullTrace.name === traceName && fullTrace.showlegend !== false);
        if (curveIndex < 0) return;

        const view = this._capturePlotView(plot);
        if (axis === 'y2' && !plot.timeseriesY2Enabled) {
            plot.timeseriesY2Enabled = true;
            plot.timeseriesStacked = false;
            const enabledLayout = this._buildTimeLayout(plot);
            await Plotly.relayout(plot.div, {
                yaxis2: enabledLayout.yaxis2,
                margin: enabledLayout.margin,
            });
            this._refreshActionBtns(panelId);
        }
        trace.axis = axis;
        const y2StillUsed = (plot.traces || []).some(candidate =>
            candidate !== trace && candidate.axis === 'y2');
        if (axis === 'y' && !y2StillUsed) {
            plot.timeseriesY2Enabled = false;
            const restoreView = view ? { ...view, y2Range: null } : null;
            this._expandCapturedTimeseriesYForVariable(plot, restoreView, trace.fileId, trace.varName);
            this._refreshActionBtns(panelId);
            this._rebuildPanel(panelId, { restoreView });
            return;
        }
        await Plotly.restyle(plot.div, { yaxis: axis }, [curveIndex]);

        const layout = this._buildTimeLayout(plot);
        const relayout = {
            'yaxis.title': layout.yaxis.title,
            'yaxis2.title': layout.yaxis2?.title || { text: '' },
            margin: layout.margin,
        };
        await Plotly.relayout(plot.div, relayout);

        const traceIndex = plot.traces.indexOf(trace);
        const builtTrace = this._buildTimeTrace(trace, view?.xRange || null, plot, traceIndex);
        await this._expandTimeseriesYAxisForAddedTrace(plot, builtTrace, axis);
        this._syncCursorDisplay(panelId, plot);
        this._refreshPanelDomOverlays(plot);
    }

    _destroyChart(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        this._destroyDashboard?.(plot);
        this._teardownAudioForPanel?.(panelId, plot);
        plot._eagerInitialDetailToken = null;
        delete plot._eagerInitialDetailDeferred;
        delete plot._eagerInitialDetailReady;
        plot._eagerDetailLoadingCount = 0;
        const panelElement = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        this._setEagerDetailLoading(plot, false, panelElement);
        this._cancelPanelAnalysis?.(panelId, plot, 'Panel destroyed');
        if (typeof this._cleanupLazyDetailForPanel === 'function') {
            this._cleanupLazyDetailForPanel(panelId, plot);
        }
        this._abortFftWorkerJob?.(plot, 'FFT panel destroyed');
        // The phase2d fit shell owns extra document listeners + a temporal div;
        // clean them up before the plot.div removal below.
        this._cleanupPhase2dFitDocListeners?.(plot);
        this._stopAnim(plot);
        // Both halves of tearing down the state animation, added on either side
        // of this merge: invalidate any render still in flight, and drop the
        // document listeners its pan gestures installed.
        plot._stateAnimRenderToken = (plot._stateAnimRenderToken || 0) + 1;
        this._cleanupStateAnimDocListeners?.(plot);
        if (plot.resizeObserver) { plot.resizeObserver.disconnect(); plot.resizeObserver = null; }
        // Reset dynamic trace indices
        delete plot._arrowXIdx;
        delete plot._arrowDxIdx;
        delete plot._xAbsMax;
        delete plot._yAbsMax;
        // Cursor handlers are installed per view, and keyed that way:
        // _cursorDocListeners_time, _cursorDocListeners_spectrum, and one
        // _cursorHandlersDiv_* guard each. Sweep the whole family rather than a
        // single flat key — re-installing drops the previous set, but a panel
        // that is closed instead of rebuilt never re-installs, so its listeners
        // would sit on document for the rest of the session holding the panel.
        for (const key of Object.keys(plot)) {
            if (key.startsWith('_cursorDocListeners')) {
                const listeners = plot[key];
                if (listeners) {
                    // Every listener _installCursorViewHandlers put on document,
                    // the touch ones included: each holds the view, so one left
                    // behind kept every rebuilt chart's closure alive.
                    document.removeEventListener('mousemove', listeners.move);
                    document.removeEventListener('mouseup',   listeners.up);
                    document.removeEventListener('touchmove', listeners.touchMove);
                    document.removeEventListener('touchend',  listeners.up);
                    document.removeEventListener('touchcancel', listeners.up);
                }
                plot[key] = null;
            } else if (key.startsWith('_cursorHandlersDiv')) {
                delete plot[key];
            } else if (key.startsWith('_touchDragDocListeners')) {
                // Same for the touch drag of a selection band (_alsoDragWithTouch).
                this._removeTouchDragDocListeners?.(plot[key]);
                delete plot[key];
            }
        }
        if (plot.div) {
            const correlationContainer = plot.div.closest('.correlation-container');
            // The 2D fit shell reuses the fft-container CSS but carries its own
            // marker; check it before the generic fft-container branch so its
            // refs are cleared (otherwise a stale container ref blocks rebuild).
            const phase2dFitContainer = plot.div.closest('.phase2d-fit-container');
            const fftContainer = plot.div.closest('.fft-container');
            const histContainer = plot.div.closest('.hist-container');
            const heatmapContainer = plot.div.closest('.heatmap-container');
            const temporalProfileContainer = plot.div.closest('.temporal-profile-container');
            const integralContainer = plot.div.closest('.integral-container');
            const curveFitContainer = plot.div.closest('.curve-fit-container');
            const trendContainer = plot.div.closest('.trend-container');
            if (trendContainer) {
                // Checked before the generic fft-container branch: the shell
                // reuses the fft-* CSS but is its own panel.
                this._cleanupTrendDocListeners?.(plot);
                Plotly.purge(plot.div);
                trendContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.trendOptionsEl?.remove();
                plot.div = null;
                plot.trendTableEl = null;
                plot.trendContainer = null;
                plot.trendOptionsEl = null;
                plot._trendResults = [];
            } else if (curveFitContainer) {
                // Checked first: the shell reuses the fft-* CSS.
                this._cleanupCurveFitDocListeners?.(plot);
                if (plot.curveFitResidualDiv) Plotly.purge(plot.curveFitResidualDiv);
                Plotly.purge(plot.div);
                curveFitContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.curveFitOptionsEl?.remove();
                plot.div = null;
                plot.curveFitResidualDiv = null;
                plot.curveFitContainer = null;
                plot.curveFitOptionsEl = null;
                plot._curveFitResults = [];
            } else if (correlationContainer) {
                // Checked before .fft-container: the shell reuses fft-* CSS but
                // carries a distinct correlation-container marker.
                if (plot.correlationDiv) Plotly.purge(plot.correlationDiv);
                Plotly.purge(plot.div);
                correlationContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.correlationOptionsEl?.remove();
                plot.div = null;
                plot.correlationDiv = null;
                plot.correlationContainer = null;
                plot.correlationOptionsEl = null;
            } else if (integralContainer) {
                // A lazy file's integral still reading it stops with the pane.
                this._abortAnalysisRun?.(plot, '_integralRunAbort');
                if (plot.integralDiv) Plotly.purge(plot.integralDiv);
                if (plot.integralPieDiv) Plotly.purge(plot.integralPieDiv);
                Plotly.purge(plot.div);
                integralContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.integralOptionsEl?.remove();
                plot.div = null;
                plot.integralDiv = null;
                plot.integralPieDiv = null;
                plot.integralContainer = null;
                plot.integralOptionsEl = null;
                plot._integralPieVisible = undefined;
            } else if (temporalProfileContainer) {
                if (plot.temporalProfileDiv) Plotly.purge(plot.temporalProfileDiv);
                Plotly.purge(plot.div);
                temporalProfileContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.temporalProfileOptionsEl?.remove();
                plot.div = null;
                plot.temporalProfileDiv = null;
                plot.temporalProfileContainer = null;
                plot.temporalProfileOptionsEl = null;
            } else if (heatmapContainer) {
                this._cleanupHeatmapChart?.(panelId, plot);
                if (plot.heatmapDiv) Plotly.purge(plot.heatmapDiv);
                Plotly.purge(plot.div);
                heatmapContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.heatmapOptionsEl?.remove();
                plot.div = null;
                plot.heatmapDiv = null;
                plot.heatmapContainer = null;
                plot.heatmapOptionsEl = null;
            } else if (histContainer) {
                if (plot.histogramDiv) Plotly.purge(plot.histogramDiv);
                Plotly.purge(plot.div);
                histContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.histogramOptionsEl?.remove();
                plot.div = null;
                plot.histogramDiv = null;
                plot.histogramContainer = null;
                plot.histogramOptionsEl = null;
            } else if (phase2dFitContainer) {
                // 2D fitting shell (TODO 10): the 2D plot.div is reparented into
                // the container next to a temporal div. Checked before the
                // generic fft-container branch (it reuses that CSS) so the fit
                // refs are cleared and the shell can be rebuilt later.
                this._stopLazyFits?.(plot);
                if (plot.phase2dFitTimeDiv) Plotly.purge(plot.phase2dFitTimeDiv);
                Plotly.purge(plot.div);
                phase2dFitContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the shell.
                plot.phase2dFitOptions?.remove();
                plot.div = null;
                plot.phase2dFitTimeDiv = null;
                plot.phase2dFitContainer = null;
                plot.phase2dFitOptions = null;
            } else if (fftContainer) {
                if (plot.fftDiv) Plotly.purge(plot.fftDiv);
                Plotly.purge(plot.div);
                fftContainer.remove();
                // Lent to the phone's Analyze sheet, it is outside the container.
                plot.fftOptionsEl?.remove();
                plot.div = null;
                plot.fftDiv = null;
                plot.fftContainer = null;
                plot.fftOptionsEl = null;
            } else {
                // Remove state-anim container if present (wraps the plot div)
                const saContainer = plot.div.closest('.state-anim-container');
                if (saContainer) { Plotly.purge(plot.div); saContainer.remove(); }
                else { Plotly.purge(plot.div); plot.div.remove(); }
                plot.div = null;
            }
        }
        if (plot._fftSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._fftSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._fftSelectionDocListeners.up);
            plot._fftSelectionDocListeners = null;
        }
        if (plot._fftSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._fftSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._fftSplitterDocListeners.up);
            plot._fftSplitterDocListeners = null;
        }
        if (plot._fftHelpDocListeners) {
            document.removeEventListener('click', plot._fftHelpDocListeners.click, true);
            document.removeEventListener('keydown', plot._fftHelpDocListeners.key);
            plot._fftHelpDocListeners = null;
        }
        plot._fftHandlerTimeDiv = null;
        plot._fftHandlerSpectrumDiv = null;
        plot._fftSelectionDiv = null;
        if (plot._histSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._histSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._histSelectionDocListeners.up);
            plot._histSelectionDocListeners = null;
        }
        if (plot._histSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._histSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._histSplitterDocListeners.up);
            plot._histSplitterDocListeners = null;
        }
        clearTimeout(plot._histRecomputeTimer);
        plot._histHandlerTimeDiv = null;
        plot._histHandlerAnalysisDiv = null;
        plot._histSelectionDiv = null;
        if (plot._temporalProfileSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._temporalProfileSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._temporalProfileSelectionDocListeners.up);
            plot._temporalProfileSelectionDocListeners = null;
        }
        if (plot._temporalProfileSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._temporalProfileSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._temporalProfileSplitterDocListeners.up);
            plot._temporalProfileSplitterDocListeners = null;
        }
        clearTimeout(plot._temporalProfileRecomputeTimer);
        plot._temporalProfileRecomputeTimer = null;
        plot._temporalProfileHandlerTimeDiv = null;
        plot._temporalProfileHandlerAnalysisDiv = null;
        plot._temporalProfileSelectionDiv = null;
        if (plot._integralSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._integralSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._integralSelectionDocListeners.up);
            plot._integralSelectionDocListeners = null;
        }
        if (plot._integralSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._integralSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._integralSplitterDocListeners.up);
            plot._integralSplitterDocListeners = null;
        }
        if (plot._integralPieSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._integralPieSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._integralPieSplitterDocListeners.up);
            plot._integralPieSplitterDocListeners = null;
        }
        clearTimeout(plot._integralRecomputeTimer);
        plot._integralRecomputeTimer = null;
        plot._integralSelectionDiv = null;
        plot._integralModels = [];
        if (plot._correlationSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._correlationSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._correlationSelectionDocListeners.up);
            plot._correlationSelectionDocListeners = null;
        }
        if (plot._correlationSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._correlationSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._correlationSplitterDocListeners.up);
            plot._correlationSplitterDocListeners = null;
        }
        if (plot._trendSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._trendSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._trendSelectionDocListeners.up);
            plot._trendSelectionDocListeners = null;
        }
        if (plot._trendSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._trendSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._trendSplitterDocListeners.up);
            plot._trendSplitterDocListeners = null;
        }
        clearTimeout(plot._trendRecomputeTimer);
        plot._trendRecomputeTimer = null;
        plot._trendSelectionDiv = null;
        clearTimeout(plot._correlationRecomputeTimer);
        plot._correlationRecomputeTimer = null;
        clearTimeout(plot._corrVisualTimer);
        clearTimeout(plot._fftSpectrumWindowTimer);
        clearTimeout(plot._fftAxisLimitResetTimer);
        if (plot._fftSpectrumWindowFrame) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(plot._fftSpectrumWindowFrame);
            else clearTimeout(plot._fftSpectrumWindowFrame);
            plot._fftSpectrumWindowFrame = 0;
        }
        this._clearLivePanRefresh?.(plot);
        plot._correlationSelectionDiv = null;
        this._cleanupHeatmapChart?.(panelId, plot);
        plot.cameraOverlayEl = null;
    }

    _cancelPanelAnalysis(panelId, plot = this.plots.get(panelId), reason = 'Analysis cancelled') {
        if (!plot) return;
        // The same stop as the pill's Cancel (analysis-busy-methods.js), plus
        // the panel's lazy detail: the panel or its file is going away.
        this._dropAnalysisRuns(plot, reason);
        this._setAnalysisComputing(plot, false);
        this._cleanupLazyDetailForPanel?.(panelId, plot);
    }

    _clearPanel(panelId) {
        const existing = this.plots.get(panelId);
        let modeReset = false;
        this._dismissModeChangeWarning?.(panelId);
        if (typeof this._cleanupLazyDetailForPanel === 'function') {
            this._cleanupLazyDetailForPanel(panelId, existing);
        }
        if (existing) this._stopAnim(existing);
        this._stopAudioIfOwner?.(panelId);
        this._destroyChart(panelId);

        // Reset state to empty (keep panel alive with fresh state)
        if (existing) {
            existing.traces        = [];
            existing.phaseTraces   = [];
            existing.phasePending  = { x: null, y: null, z: null };
            existing.markerTraceIdx = null;
            existing.timeseriesStacked = false;
            existing.timeseriesY2Enabled = false;
            existing.timeseriesYLog = false;
            existing.timeseriesY2Log = false;
            existing.phase2dXLog = false;
            existing.phase2dYLog = false;
            existing.showNaN = false;
            existing.showGaps = false;
            existing.showSamples = false;
            existing.showRepeated = false;
            existing.fft = this._defaultFftState?.() || existing.fft;
            existing._fftSpectrumCache = null;
            existing.heatmap = this._defaultHeatmapState?.() || existing.heatmap;
            existing.temporalProfile = this._defaultTemporalProfileState?.() || existing.temporalProfile;
            existing.integral = this._defaultIntegralState?.() || existing.integral;
            existing.curveFit = this._defaultCurveFitState?.() || existing.curveFit;
            existing.trend = this._defaultTrendState?.() || existing.trend;
            existing.correlation = this._defaultCorrelationState?.() || existing.correlation;
            existing.phase2d = this._defaultPhase2dState?.() || existing.phase2d;
            existing.pairDisplay3D = {};
            existing.stateSlots    = { x: [], dx: [], fileId: null };
            existing.equalAspect2D = false;
            existing.cursors = this._defaultCursors();
            existing.cursorsSpectrum = this._defaultCursors();
            existing.showCameraOverlay = false;
            existing.homeCamera = null;
            existing.animFrame     = 0;
            // An analysis (FFT/Histogram/Heatmap, or Correlation in the 2D
            // family) is a toggle on top of a base view; clearing drops it and
            // returns to that base so its toolbar button un-presses. Other modes
            // (timeseries, 2D, 3D, state-anim) are kept.
            if (['fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(existing.mode)) { existing.mode = 'timeseries'; modeReset = true; }
            else if (existing.mode === 'correlation') { existing.mode = 'phase2d'; modeReset = true; }
        }

        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (panelEl) {
            if (modeReset) this._injectModeButtons(panelId, panelEl, existing.mode);
            const placeholder = panelEl.querySelector('.layout-panel-placeholder');
            if (placeholder) { placeholder.style.display = ''; placeholder.classList.remove('drag-over'); }
            this._setPendingOverlay(panelId, panelEl, false);
            this._hideCursorBox(panelEl);
            this._updatePlaceholder(panelId, panelEl);
        }
        this._refreshActionBtns(panelId);
    }

    _refreshActionBtns(panelId) {
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!panelEl) return;
        const plot = this.plots.get(panelId);
        const has = this._hasContent(plot);
        const isTimeseriesFamily = ['timeseries', 'fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot?.mode);
        if (!isTimeseriesFamily) {
            panelEl.querySelector('.timeseries-tools-group')?.remove();
        }
        const exportBtn = panelEl.querySelector('.panel-export-btn');
        if (exportBtn) {
            // The dialog behind this button also writes PNG and SVG, so it stays
            // available in the modes that have no data table to export
            // (Heatmap, Temporal Profile, a stale Correlation); the CSV option
            // inside is the one that reports why it is unavailable.
            exportBtn.disabled = !has;
        }
        const audioBtn = panelEl.querySelector('.panel-audio-btn');
        if (audioBtn) {
            const playable = this._audioPanelPlayable?.(plot);
            audioBtn.disabled = !playable;
            audioBtn.title = this._audioButtonTitle?.(plot) || audioBtn.title;
            audioBtn.classList.toggle('active', !!plot?.audio?.open);
            audioBtn.setAttribute('aria-pressed', String(!!plot?.audio?.open));
            const audioMode = ['timeseries', 'fft', 'histogram', 'integral'].includes(plot?.mode);
            if (plot?.audio?.open && !audioMode) {
                // A mode with nothing to listen to (2D, 3D, animation) has no
                // 🔊 button either, so the strip and the sound go with it.
                plot.audio.open = false;
                this._stopAudioIfOwner?.(panelId);
                this._teardownAudioForPanel?.(panelId, plot);
            } else if (plot?.audio?.open) {
                // An empty panel keeps its strip, disabled and saying so. It
                // closed itself before, and a strip that vanishes when the last
                // trace is removed — then has to be reopened by hand once a
                // trace is back — is a worse answer than one that waits.
                this._syncAudioStrip?.(panelId);
            }
        }
        const statsBtn = panelEl.querySelector('.panel-stats-btn');
        if (statsBtn) {
            statsBtn.disabled = !this._panelStatsAvailable(plot);
            if (plot?.mode === 'heatmap') statsBtn.title = i18n.t('heatmapStatsPending');
        }
        const compareBtn = panelEl.querySelector('.compare-files-btn');
        if (compareBtn) {
            compareBtn.disabled = !(has && plot?.mode !== 'state-anim' && plot?.mode !== 'fft' && plot?.mode !== 'heatmap' && plot?.mode !== 'temporal-profile' && plot?.mode !== 'integral' && plot?.mode !== 'curve-fit' && plot?.mode !== 'trend' && plot?.mode !== 'correlation' && this.files.size > 1);
        }
        const cursorBtn = panelEl.querySelector('.cursor-btn');
        if (cursorBtn) {
            const enabled = has && this._plotSupportsCursors?.(plot);
            cursorBtn.disabled = !enabled;
            cursorBtn.classList.toggle('active', !!this._anyCursorEnabled?.(plot));
        }
        // The phone layout keeps its own A|B button and readout in step.
        this.onCursorsChanged?.(panelId, plot);
        // NaN/Inf, Gaps, Repeated, Samples (Marks); how the axes and camera read the data (View).
        this._syncMarksControls?.(panelId);
        this._applyAnalysisButtonState?.(plot, panelEl.querySelector('.timeseries-analysis-menu-btn'));
        panelEl.querySelectorAll('.panel-autoscale-btn, .panel-autoscale-axis-btn').forEach(btn => {
            btn.disabled = !has;
        });
        // Show view-btn-group for 3D modes, state-anim (2D or 3D), and the
        // phase2d/correlation family (which hosts the Correlation toggle here).
        const isAnim = plot?.mode === 'state-anim' && has;
        const is3DMode = this._is3D(plot?.mode) || this._isStateAnim3D(plot);
        const isPhase2dFamilyMode = plot?.mode === 'phase2d' || plot?.mode === 'correlation';
        const showGroup = is3DMode || isAnim || this._supportsEqualAspect2D(plot) || isPhase2dFamilyMode;
        const viewGroup = panelEl.querySelector('.view-btn-group');
        // 1:1, projection, camera presets and rotations are in the View menu,
        // which _syncMarksControls keeps in step.
        if (viewGroup) viewGroup.style.display = showGroup ? '' : 'none';
    }

    // options.fileName / options.baseName carry the name chosen in the export
    // dialog. Without them the file keeps the name the CSV button always wrote.
    _exportCSV(panelId, options = {}) {
        const plot = this.plots.get(panelId);
        if (!plot || !this._hasContent(plot)) return;

        // With the 2D Curve Fit workspace open, offer the fit-specific exports
        // (summary / curve / displayed points) instead of the raw X/Y dump.
        if (plot.mode === 'curve-fit' && this._exportCurveFitCsv) {
            return this._exportCurveFitCsv(panelId, plot, { baseName: options.baseName, table: options.table });
        }
        if (plot.mode === 'trend' && this._exportTrendCsv) {
            return this._exportTrendCsv(panelId, plot, { baseName: options.baseName });
        }
        if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled && this._exportPhase2dFitCsv) {
            return this._exportPhase2dFitCsv(panelId, plot, { baseName: options.baseName, table: options.table });
        }

        const headers = [];
        const columns = [];

        if (plot.mode === 'timeseries') {
            // Files that follow one another in time (one per day, overlaid)
            // are written as one record: a time column and a column per
            // variable. That is the default; the dialog can ask for the
            // trace-by-trace layout below instead.
            if (options.timeLayout !== 'per-trace') {
                const concat = this._timeseriesConcatPlan(plot);
                if (concat?.available) {
                    return this._exportConcatenatedTimeseriesCsv(
                        plot, concat, options.fileName || `${plot.mode}_export.csv`, options);
                }
            }
            // A lazy file holds only an overview in memory; the panel's traces
            // are that overview. Exported as they are, a 5 GB file became a
            // CSV of ten thousand rows that looked complete. When the rows can
            // be read from the file instead, they are.
            const lazyPlan = this._lazyTimeseriesCsvPlan(plot);
            if (lazyPlan?.exact) {
                return this._exportLazyTimeseriesCsv(plot, lazyPlan, options.fileName || `${plot.mode}_export.csv`);
            }
            if (lazyPlan) {
                // Some traces could not be read in full (below). Said, not
                // hidden: the file still goes out, and the user knows what it is.
                Modal.alert(i18n.t('exportDialogTitle'), i18n.t('csvExportOverviewNotice'), { icon: '⚠️', className: 'modal-dialog-wide' });
            }
            this._appendTimeseriesExportColumns(plot, headers, columns);
        } else if (plot.mode === 'fft') {
            // The spectrum, not the samples under it: see
            // _appendFftExportColumns.
            this._appendFftExportColumns(plot, headers, columns);
        } else if (plot.mode === 'histogram') {
            const table = this._histogramExportTable(plot);
            headers.push(...table.headers);
            columns.push(...table.columns);
        } else if (plot.mode === 'phase2dt') {
            for (const pt of plot.phaseTraces) {
                this._appendPhaseCSVTrace(headers, columns, pt, ['x', 'y']);
            }
        } else if (plot.mode === 'phase2d') {
            for (const pt of plot.phaseTraces) {
                this._appendPhaseCSVTrace(headers, columns, pt, ['x', 'y']);
            }
        } else if (plot.mode === 'phase3d') {
            for (const pt of plot.phaseTraces) {
                this._appendPhaseCSVTrace(headers, columns, pt, ['x', 'y', 'z']);
            }
        } else if (plot.mode === 'state-anim') {
            const slots = plot.stateSlots;
            const d = this.files.get(slots.fileId)?.data;
            if (d) {
                const timeVar  = this._getTimeVar(slots.fileId);
                if (timeVar) {
                    const timeUnit = this._timeUnitLabel(slots.fileId) || 's';
                    headers.push(csvTextCell(this._isCalendarTime(slots.fileId) ? 'time [datetime UTC]' : `time [${timeUnit}]`));
                    // The rows the animation plays (a file in memory-saving
                    // mode: the trajectory read from it, state-trajectory-methods.js).
                    columns.push(this._formatTimeColumnForExport(slots.fileId, this._stateTimes(plot)));
                }
                const dim = Math.min(slots.x.length, slots.x.length >= 3 ? 3 : 2);
                // State variables first
                for (let i = 0; i < dim; i++) {
                    const name = slots.x[i];
                    const v = d.variables[name];
                    if (!v) continue;
                    const u = this._extractUnit(v.description);
                    headers.push(csvTextCell(u ? `${name} [${u}]` : name));
                    columns.push(Array.from(this._stateSeries(plot, name)));
                }
                // Then derivatives
                for (let i = 0; i < dim; i++) {
                    const name = slots.dx[i];
                    if (!name) {
                        // The derivative computed from the state variable.
                        const computed = this._stateDerivativeSeries(plot, i);
                        if (computed) {
                            headers.push(csvTextCell(this._stateDerivativeLabel(slots, i)));
                            columns.push(Array.from(computed));
                        }
                        continue;
                    }
                    const v = d.variables[name];
                    if (!v) continue;
                    const u = this._extractUnit(v.description);
                    headers.push(csvTextCell(u ? `${name} [${u}]` : name));
                    columns.push(Array.from(this._stateDerivativeSeries(plot, i)
                        || this._getTransformedVariableData(slots.fileId, name, { includeYOffset: false })));
                }
            }
        } else if (plot.mode === 'correlation') {
            const results = plot._correlationResults || [];
            if (!results.length) return;
            const state = this._ensureCorrelationState(plot);
            const scope = state.rangeFull ? 'all' : 'selection';
            const selStart = state.rangeFull ? '' : (state.x1 ?? '');
            const selEnd = state.rangeFull ? '' : (state.x2 ?? '');
            // Numbers stay numbers so csvValueCell can tell them from the
            // file-derived names beside them, which must not reach a spreadsheet
            // as formulas.
            const num = (v) => Number.isFinite(v) ? v : '';
            const varUnit = (fileId, varName) => {
                const v = this.files.get(fileId)?.data?.variables?.[varName];
                return v ? this._extractUnit(v.description) : '';
            };
            // One row per pair (summary of exact results, never overview points).
            const fields = [
                ['pair_index', (r, i) => i + 1],
                ['file', (r) => this.files.get(r.pair.fileId)?.name ?? r.pair.fileId ?? ''],
                ['x', (r) => this._variableLabel(r.pair.x, r.pair.fileId)],
                ['y', (r) => this._variableLabel(r.pair.y, r.pair.fileId)],
                ['x_unit', (r) => varUnit(r.pair.fileId, r.pair.x)],
                ['y_unit', (r) => varUnit(r.pair.fileId, r.pair.y)],
                ['temporal_scope', () => scope],
                ['selection_start', () => selStart],
                ['selection_end', () => selEnd],
                ['method', () => 'pearson'],
                ['n_scope', (r) => num(r.nScope)],
                ['n_pair', (r) => num(r.n ?? r.nPair)],
                ['n_excluded', (r) => num(r.nExcluded)],
                ['pearson_r', (r) => num(r.r)],
                ['r_squared', (r) => num(r.r2)],
                ['mean_x', (r) => num(r.meanX)],
                ['std_x', (r) => num(r.stdX)],
                ['mean_y', (r) => num(r.meanY)],
                ['std_y', (r) => num(r.stdY)],
                ['status', (r) => r.status ?? ''],
                ['warning', (r) => (r.status && r.status !== 'ok') ? r.status : ''],
            ];
            for (const [header, fn] of fields) {
                headers.push(header);
                columns.push(results.map((r, i) => csvValueCell(fn(r, i))));
            }
        } else if (plot.mode === 'integral') {
            // One row per signal: the totals ARE the analysis, so the raw series
            // would be the wrong table. Values go out unscaled — the panel's
            // display prefix is for reading, not for a spreadsheet.
            const table = this._integralExportTable?.(plot);
            if (!table?.rows.length) return;
            table.headers.forEach((header, index) => {
                headers.push(header);
                columns.push(table.rows.map(row => csvValueCell(row[index])));
            });
        }

        if (!columns.length) return;
        return this._writeCsvFile(headers, columns, options.fileName || `${plot.mode}_export.csv`);
    }

    /**
     * Join the columns into a CSV file and hand it to the browser.
     *
     * The whole table used to be built in one synchronous pass: a string per
     * row, then one join over all of them, then a Blob. Nothing repainted
     * while that ran, so a 400 MB table simply froze the window — no cursor,
     * no message — until the save dialog appeared a minute later (#132).
     *
     * It now goes a chunk at a time, yielding between chunks so the browser
     * can paint and so a cancel can be noticed. The chunks are handed to the
     * Blob as an array rather than joined first: that giant intermediate
     * string is a second full copy of the file, at exactly the size where a
     * second copy is what there is no room for.
     */
    async _writeCsvFile(headers, columns, fileName) {
        const nRows = Math.max(...columns.map(c => c.length));
        return this._writeCsvChunks(headers, [{ columns, rows: nRows }], fileName, { totalRows: nRows });
    }

    /**
     * The writer behind _writeCsvFile, fed a sequence of row blocks instead of
     * whole columns: `{ columns, rows }`, where each block's columns are read
     * from index 0 to `rows`. An in-memory table is one block; a file too large
     * to hold arrives as many, from an async iterable, and is written without
     * ever existing in one piece. Blocks can be of any size — lines are grouped
     * into chunks of their own regardless.
     *
     * `totalRows` is shown in the progress when known. `alwaysReport` shows the
     * overlay from the start even when the size is unknown, which it always is
     * for a stream: there is no deciding up front that it will be quick.
     *
     * Stopping early — a cancel, or an error from the source — returns from
     * the loop, which ends the source's iteration too, so a stream reading a
     * file is told to stop reading it.
     */
    async _writeCsvChunks(headers, blocks, fileName, { totalRows = null, alwaysReport = false } = {}) {
        const nColumns = headers.length;
        // Below this the whole thing is a few milliseconds and an overlay
        // would be a flash with nothing to read. Measured per cell rather than
        // per row: sixty columns of ten thousand rows is not a small export.
        const CELLS_BEFORE_REPORTING = 400000;
        // Big enough that yielding costs nothing measurable, small enough that
        // the window stays responsive between them.
        const ROWS_PER_CHUNK = 20000;
        // Text written so far is handed to a Blob every this many characters.
        // A Blob's bytes live with the browser, outside the JavaScript heap
        // (and can go to disk), so the strings can be collected: an audio
        // channel of minutes is a CSV of a gigabyte, and holding all of it as
        // strings until the end is what ran the tab out of memory.
        const SPILL_CHARS = 32 * 1024 * 1024;
        let blob = null;
        const token = { cancelled: false };
        const knownTotal = Number.isFinite(totalRows) && totalRows >= 0;
        const overlay = alwaysReport || (knownTotal && totalRows * nColumns >= CELLS_BEFORE_REPORTING)
            ? this.onBusyOverlay?.({ title: i18n.t('csvExportBuilding'), token })
            : null;

        try {
            const spilled = [];
            let chunks = [headers.join(',')];
            let chunkChars = chunks[0].length;
            let pending = [];
            let done = 0;
            for await (const { columns, rows } of blocks) {
                for (let i = 0; i < rows; i++) {
                    // Concatenated, not an array joined per row: the same text,
                    // without allocating a row array millions of times.
                    const first = columns[0][i];
                    let line = first !== undefined ? String(first) : '';
                    for (let c = 1; c < nColumns; c++) {
                        const value = columns[c][i];
                        line += value !== undefined ? `,${value}` : ',';
                    }
                    pending.push(line);
                    done++;
                    if (pending.length < ROWS_PER_CHUNK) continue;
                    const chunk = '\n' + pending.join('\n');
                    chunks.push(chunk);
                    chunkChars += chunk.length;
                    pending = [];
                    if (chunkChars >= SPILL_CHARS) {
                        spilled.push(new Blob(chunks));
                        chunks = [];
                        chunkChars = 0;
                    }
                    if (overlay) {
                        overlay.progress(knownTotal
                            ? i18n.t('csvExportProgress')
                                .replace('{done}', i18n.formatNumber(done))
                                .replace('{total}', i18n.formatNumber(totalRows))
                            : i18n.t('csvExportProgressRows')
                                .replace('{done}', i18n.formatNumber(done)));
                    }
                    await this._yieldToPaint();
                    // Abandoned: nothing has been written anywhere yet, so there
                    // is nothing to undo — the file simply never appears.
                    if (token.cancelled) return null;
                }
            }
            if (pending.length) chunks.push('\n' + pending.join('\n'));

            blob = new Blob([...spilled, ...chunks], { type: 'text/csv;charset=utf-8;' });
        } finally {
            overlay?.close();
        }
        // Once the overlay is down: sharing may need one more tap.
        await this._saveExportBlob(blob, fileName);
        return fileName;
    }

    /**
     * Whether a time-series panel shows a lazy file, and if so whether every
     * trace can be written in full. Null when no trace is lazy: the in-memory
     * path is then already exact.
     *
     * A trace can be written in full when its file is in memory (the arrays
     * are the file) or when it is a column of a lazy file (the column can be
     * read from disk). A lazy Data Tools result counts as a column: it is one
     * plus an expression, and the file query applies it; so does a formula
     * translated to SQL (src/expr/sql.js). What falls outside, and exports the
     * overview with a notice instead:
     *   · variables computed in the app over a lazy file's overview with no
     *     SQL form (a formula over a variable that has none), which have no
     *     column to read;
     *   · independent-index variables, whose own row axis the streamed layout
     *     does not reproduce.
     *
     * `sharedTime` is the layout decision the in-memory export makes: one time
     * column when every trace comes from one file, one per trace otherwise.
     */
    _lazyTimeseriesCsvPlan(plot) {
        const traces = plot?.traces || [];
        const fileIds = [...new Set(traces.map(trace => trace.fileId))];
        if (!fileIds.some(fileId => this.files.get(fileId)?.data?._duckdb)) return null;
        const exact = traces.every(trace => {
            const data = this.files.get(trace.fileId)?.data;
            const variable = data?.variables?.[trace.varName];
            // Absent variables are skipped by the export, as in memory.
            if (!variable) return true;
            if (variable.independentIndex) return false;
            if (!data._duckdb) return true;
            return !!(variable._duckdbCol || variable._duckdbExpr)
                && variable.kind !== 'parameter'
                && variable.kind !== 'abscissa';
        });
        return { exact, sharedTime: fileIds.length === 1 };
    }

    /**
     * Every row of a time-series panel whose traces come from lazy files —
     * alone, or alongside files held in memory — written as the in-memory
     * export would write it had every file fitted in memory: the same headers,
     * the same columns in the same order, the same values.
     *
     * Each lazy file is read once, through its own stream, for all of its
     * traces; each file in memory is read from the arrays it has. The CSV is
     * then assembled a block of rows at a time by taking the next rows from
     * every file in step, so a panel over a 5 GB file and a 50 MB one never
     * holds more than a block of either. Files of different lengths leave the
     * shorter file's columns empty below its last row, as the in-memory export
     * does.
     *
     * "The same" is by construction rather than by care. Rows read from a lazy
     * file go through _transformFetchedPhaseTrajectory — the transform already
     * used for rows read from the file for phase plots — which applies the
     * crop, the time shift and display mode, the gain, the per-variable sign
     * and the offset exactly as the in-memory pipeline does; files in memory go
     * through that pipeline itself; and every time column goes through the same
     * export formatter.
     */
    async _exportLazyTimeseriesCsv(plot, plan, fileName) {
        const traces = plot.traces.filter(trace => this.files.get(trace.fileId)?.data?.variables?.[trace.varName]);
        const fileIds = [...new Set(traces.map(trace => trace.fileId))];

        const headers = [];
        if (plan.sharedTime) {
            const firstFid = plot.traces[0]?.fileId;
            const timeUnit = this._timeUnitLabel(firstFid);
            // As the in-memory export writes it: "time", not "time []".
            headers.push(csvTextCell(this._isCalendarTime(firstFid)
                ? 'time [datetime UTC]'
                : (timeUnit ? `time [${timeUnit}]` : 'time')));
        }
        for (const trace of traces) {
            const variable = this.files.get(trace.fileId).data.variables[trace.varName];
            const unit = this._extractUnit(variable.description);
            const name = this._traceName(trace.varName, trace.fileId, { units: false });
            if (!plan.sharedTime) {
                headers.push(csvTextCell(this._isCalendarTime(trace.fileId)
                    ? `${name} time [datetime UTC]`
                    : `${name} time [${this._timeUnitLabel(trace.fileId) || 's'}]`));
            }
            headers.push(csvTextCell(unit ? `${name} [${unit}]` : name));
        }

        const feeders = new Map(fileIds.map(fileId => {
            const varNames = [...new Set(traces.filter(trace => trace.fileId === fileId).map(trace => trace.varName))];
            const data = this.files.get(fileId).data;
            return [fileId, data._duckdb
                ? this._lazyCsvRowFeeder(fileId, data, varNames)
                : this._memoryCsvRowFeeder(fileId, varNames)];
        }));

        // Rows per block, per file. A block is what the writer turns into text
        // before asking for the next, so this bounds what is held at once.
        const BLOCK_ROWS = 65536;
        async function* blocks() {
            try {
                for (;;) {
                    const taken = new Map();
                    let rows = 0;
                    for (const [fileId, feeder] of feeders) {
                        const part = await feeder.take(BLOCK_ROWS);
                        taken.set(fileId, part);
                        rows = Math.max(rows, part.rows);
                    }
                    if (!rows) return;
                    const columns = [];
                    if (plan.sharedTime) columns.push(taken.get(fileIds[0]).time);
                    for (const trace of traces) {
                        const part = taken.get(trace.fileId);
                        if (!plan.sharedTime) columns.push(part.time);
                        columns.push(part.values.get(trace.varName));
                    }
                    yield { columns, rows };
                }
            } finally {
                // Stopped early — a cancel, or a failed read — or finished: in
                // every case, no lazy file is left mid-query.
                for (const feeder of feeders.values()) await feeder.close();
            }
        }

        const totals = [...feeders.values()].map(feeder => feeder.totalRows);
        const totalRows = totals.every(Number.isFinite) ? Math.max(0, ...totals) : null;
        try {
            return await this._writeCsvChunks(headers, blocks(), fileName, { totalRows, alwaysReport: true });
        } catch (err) {
            console.error('[export] could not read the file for export:', err);
            await Modal.alert(i18n.t('exportDialogTitle'),
                i18n.t('csvExportReadFailed').replace('{error}', err?.message || String(err)),
                { icon: '⚠️' });
            return null;
        }
    }

    /**
     * Whether a time-series panel's files can be written one after another in
     * time, as one record (see timeseries-concat.js). Null when there is
     * nothing to join: the panel draws from a single file.
     *
     * Otherwise `available` says whether they can, and `reason` why not. The
     * files are compared by their time ranges as plotted — crop, time shift
     * and display mode applied — because that is the time the CSV writes: in
     * relative time every day starts at zero, and they all overlap. A lazy
     * file's range comes from its true first and last instants (see
     * _concatTimeRange), not from its overview alone.
     *
     * `segments` are the files in the order they are written, each with the
     * panel's variables it has; `varNames` are the value columns, in the order
     * the panel first shows them.
     */
    _timeseriesConcatPlan(plot) {
        if (plot?.mode !== 'timeseries') return null;
        const traces = (plot.traces || []).filter(trace => this.files.get(trace.fileId)?.data?.variables?.[trace.varName]);
        const fileIds = [...new Set(traces.map(trace => trace.fileId))];
        if (fileIds.length < 2) return null;
        const varNames = [...new Set(traces.map(trace => trace.varName))];
        const unavailable = reason => ({
            available: false, reason, fileCount: fileIds.length, varNames, segments: [], boundaryInstants: 0,
        });

        const ownIndex = traces.find(trace => this.files.get(trace.fileId).data.variables[trace.varName].independentIndex);
        if (ownIndex) {
            return unavailable(i18n.t('exportCsvLayoutIndependentIndex')
                .replace('{name}', this._variableLabel(ownIndex.varName, ownIndex.fileId)));
        }
        const clocks = new Set(fileIds.map(fileId => (this._isCalendarTime(fileId)
            ? 'datetime'
            : (this._timeUnitLabel(fileId) || 's'))));
        if (clocks.size > 1) return unavailable(i18n.t('exportCsvLayoutTimeUnits'));

        const segments = fileIds.map((fileId) => {
            const names = varNames.filter(name => traces.some(trace => trace.fileId === fileId && trace.varName === name));
            const { start, end } = this._concatTimeRange(fileId, names[0]);
            return {
                fileId,
                label: this.files.get(fileId)?.name || String(fileId),
                varNames: names,
                start,
                end,
            };
        });
        const plan = planTimeConcat(segments);
        if (plan.overlaps) {
            // One example, however many overlaps: thirty days in relative time
            // overlap every one of the others, and listing them is no answer.
            const { earlier, later } = plan.firstOverlap;
            const key = plan.overlaps === 1 ? 'exportCsvLayoutOverlapOne' : 'exportCsvLayoutOverlapMany';
            return unavailable(i18n.t(key)
                .replace('{count}', String(plan.overlaps))
                .replace('{earlier}', segments[earlier].label)
                .replace('{later}', segments[later].label));
        }
        return {
            available: true,
            reason: '',
            fileCount: fileIds.length,
            varNames,
            segments: plan.order.map(index => segments[index]),
            boundaryInstants: plan.boundaryInstants,
        };
    }

    /**
     * The first and last instants of a file as plotted, NaN when it has none.
     *
     * In memory, the transformed time column itself. A lazy file holds only an
     * overview, a sample of the file that need not include its first or last
     * row, so its range is widened to the file's true extremes — the MIN and
     * MAX DuckDB measured when it opened the file, or the row count for a
     * generated axis — taken through the same display transform, and held
     * inside the crop. A crop edge falling between two samples makes that end
     * a bound rather than a sample: the files may then be judged to touch or
     * overlap when they do not quite, never the other way round, and the rows
     * themselves are merged only where their instants are really equal.
     */
    _concatTimeRange(fileId, varName) {
        const times = this._getTransformedTimeDataForVariable(fileId, varName) || [];
        let start = Infinity;
        let end = -Infinity;
        for (let i = 0; i < times.length; i++) {
            const value = Number(times[i]);
            if (!Number.isFinite(value)) continue;
            if (value < start) start = value;
            if (value > end) end = value;
        }
        const data = this.files.get(fileId)?.data;
        const duck = data?._duckdb;
        if (duck) {
            const totalRows = Number(duck.totalRows);
            const rawStart = duck.generatedTime ? 0 : Number(data.metadata?.timeStart);
            const rawEnd = duck.generatedTime ? totalRows - 1 : Number(data.metadata?.timeEnd);
            if (Number.isFinite(rawStart) && Number.isFinite(rawEnd)) {
                const a = this._displayTimeForFetchedSourceTime(fileId, rawStart, 0);
                const b = this._displayTimeForFetchedSourceTime(fileId, rawEnd, Number.isFinite(totalRows) ? totalRows - 1 : null);
                if (Number.isFinite(a) && Number.isFinite(b)) {
                    const transform = this._fileTransform(fileId);
                    let lo = this._parseTimeBoundary(fileId, transform.cropStart) ?? -Infinity;
                    let hi = this._parseTimeBoundary(fileId, transform.cropEnd) ?? Infinity;
                    if (lo > hi) [lo, hi] = [hi, lo];
                    start = Math.min(start, Math.max(lo, Math.min(a, b)));
                    end = Math.max(end, Math.min(hi, Math.max(a, b)));
                }
            }
        }
        return {
            start: start === Infinity ? NaN : start,
            end: end === -Infinity ? NaN : end,
        };
    }

    /**
     * A time-series panel written as one record: the files one after another
     * in time, one time column, one column per variable, and — when asked —
     * a last column naming the file each row comes from.
     *
     * Each file is read through the same feeders the other exports use, one
     * file at a time: a lazy file streams its rows from disk, a file in memory
     * serves its arrays. So the values are the ones the trace-by-trace export
     * writes, only placed differently.
     *
     * `options.boundaryMode` decides the rows at an instant where one file
     * ends and the next begins: kept, or merged into one (see
     * concatenatedCsvBlocks). `options.sourceColumn` adds the file column.
     */
    async _exportConcatenatedTimeseriesCsv(plot, concat, fileName, options = {}) {
        const lazyPlan = this._lazyTimeseriesCsvPlan(plot);
        if (lazyPlan && !lazyPlan.exact) {
            // The same notice, for the same reason, as the per-trace layout.
            Modal.alert(i18n.t('exportDialogTitle'), i18n.t('csvExportOverviewNotice'), { icon: '⚠️', className: 'modal-dialog-wide' });
        }
        const readsFromDisk = (fileId) => !!(lazyPlan?.exact && this.files.get(fileId)?.data?._duckdb);

        const firstFid = concat.segments[0].fileId;
        const headers = [csvTextCell(this._isCalendarTime(firstFid)
            ? 'time [datetime UTC]'
            : `time [${this._timeUnitLabel(firstFid) || 's'}]`)];
        for (const name of concat.varNames) {
            // The first file that has the variable names it. No file name in
            // the header: the column is that variable from every file.
            const owner = concat.segments.find(segment => segment.varNames.includes(name)).fileId;
            const variable = this.files.get(owner).data.variables[name];
            const unit = this._extractUnit(variable.description);
            const label = this._variableLabel(name, owner);
            headers.push(csvTextCell(unit ? `${label} [${unit}]` : label));
        }
        if (options.sourceColumn) headers.push('source_file');

        // Feeders open as their file's turn comes, so thirty lazy files are
        // never thirty open queries; each is closed once read, and every one
        // opened is closed again on the way out, whatever ends the export.
        const opened = [];
        const segments = concat.segments.map((segment) => {
            let feeder = null;
            return {
                label: segment.label,
                varNames: segment.varNames,
                take: async (n) => {
                    if (!feeder) {
                        const data = this.files.get(segment.fileId).data;
                        feeder = readsFromDisk(segment.fileId)
                            ? this._lazyCsvRowFeeder(segment.fileId, data, segment.varNames)
                            : this._memoryCsvRowFeeder(segment.fileId, segment.varNames);
                        opened.push(feeder);
                    }
                    const part = await feeder.take(n);
                    if (!part.rows) await feeder.close();
                    return part;
                },
            };
        });
        const source = concatenatedCsvBlocks({
            segments,
            varNames: concat.varNames,
            boundaryMode: options.boundaryMode,
            // File names are text a file system chose: escaped like any header.
            sourceCell: options.sourceColumn ? csvTextCell : null,
        });
        async function* blocks() {
            try {
                yield* source;
            } finally {
                for (const feeder of opened) await feeder.close();
            }
        }

        // Only the progress reads this. A lazy file's count is the file's,
        // before any crop, as in _exportLazyTimeseriesCsv.
        const totals = concat.segments.map((segment) => {
            if (readsFromDisk(segment.fileId)) {
                const rows = Number(this.files.get(segment.fileId).data._duckdb?.totalRows);
                return rows > 0 ? rows : NaN;
            }
            return (this._getTransformedTimeDataForVariable(segment.fileId, segment.varNames[0]) || []).length;
        });
        const totalRows = totals.every(Number.isFinite) ? totals.reduce((sum, rows) => sum + rows, 0) : null;
        const alwaysReport = concat.segments.some(segment => readsFromDisk(segment.fileId));
        try {
            return await this._writeCsvChunks(headers, blocks(), fileName, { totalRows, alwaysReport });
        } catch (err) {
            console.error('[export] could not read the file for export:', err);
            await Modal.alert(i18n.t('exportDialogTitle'),
                i18n.t('csvExportReadFailed').replace('{error}', err?.message || String(err)),
                { icon: '⚠️' });
            return null;
        }
    }

    // The next rows of a lazy file, transformed and with its time formatted,
    // served in blocks of whatever size is asked for regardless of the size of
    // the chunks the stream reads. `totalRows` is the file's row count when
    // DuckDB knows it (Parquet), before any crop; it only feeds the progress.
    _lazyCsvRowFeeder(fileId, data, varNames) {
        const self = this;
        const iterator = streamColumns(data, varNames)[Symbol.asyncIterator]();
        let pending = null;     // the transformed chunk being served
        let offset = 0;         // rows of it already served
        let exhausted = false;
        const nextChunk = async () => {
            for (;;) {
                const step = await iterator.next();
                if (step.done) { exhausted = true; return null; }
                const chunk = step.value;
                // The file row of each value, which a generated time axis is
                // built from. The stream is the whole file, so it is simply the
                // running count.
                const rowIndex = new Float64Array(chunk.x.length);
                for (let i = 0; i < rowIndex.length; i++) rowIndex[i] = chunk.rowStart + i;
                const { time, valuesByVar } = self._transformFetchedPhaseTrajectory(
                    fileId, chunk.x, rowIndex, chunk.yByVar, varNames);
                for (const name of varNames) {
                    if (data.variables?.[name]?.dataType !== 'string') continue;
                    valuesByVar.set(name, Array.from(valuesByVar.get(name) || [], csvTextCell));
                }
                if (time.length) {
                    return {
                        time: self._formatTimeColumnForExport(fileId, time),
                        rawTime: time,
                        values: valuesByVar,
                        rows: time.length,
                    };
                }
            }
        };
        const totalRows = Number(data._duckdb?.totalRows);
        return {
            totalRows: Number.isFinite(totalRows) && totalRows > 0 ? totalRows : NaN,
            async take(n) {
                const pieces = [];
                let rows = 0;
                while (rows < n && !exhausted) {
                    if (!pending || offset >= pending.rows) {
                        pending = await nextChunk();
                        offset = 0;
                        if (!pending) break;
                    }
                    const count = Math.min(n - rows, pending.rows - offset);
                    pieces.push({ chunk: pending, from: offset, to: offset + count });
                    offset += count;
                    rows += count;
                }
                return joinCsvRowPieces(pieces, varNames, rows);
            },
            async close() {
                try { await iterator.return?.(); } catch (_) { /* already closed */ }
            },
        };
    }

    // A file held in memory, served in blocks through the same interface. The
    // columns are the in-memory export's own, computed the same way.
    _memoryCsvRowFeeder(fileId, varNames) {
        const rawTime = this._getTransformedTimeDataForVariable(fileId, varNames[0]);
        const time = this._formatTimeColumnForExport(fileId, rawTime);
        const textVariable = name => this.files.get(fileId)?.data?.variables?.[name]?.dataType === 'string';
        const values = new Map(varNames.map(name => {
            const column = this._getTransformedVariableData(fileId, name);
            return [name, textVariable(name) ? Array.from(column, csvTextCell) : column];
        }));
        const length = Math.max(time.length, ...[...values.values()].map(column => column.length));
        let offset = 0;
        return {
            totalRows: length,
            async take(n) {
                const from = offset;
                const to = Math.min(length, from + n);
                offset = to;
                const view = column => (ArrayBuffer.isView(column) ? column.subarray(from, to) : column.slice(from, to));
                return {
                    rows: to - from,
                    time: view(time),
                    rawTime: view(rawTime),
                    values: new Map([...values].map(([name, column]) => [name, view(column)])),
                };
            },
            async close() {},
        };
    }

    // A real frame, not a microtask: setTimeout(0) alone lets the loop continue
    // without the browser having drawn anything, which is the state this is
    // meant to get out of.
    _yieldToPaint() {
        return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    }

    // Build the time-series / FFT export columns. A single shared time column is
    // emitted only when every trace is drawn against one time vector (all from the
    // same file, none using its own independent index). Once traces span multiple
    // files (now overlay-compatible) or use their own independent index, each
    // trace gets its OWN time column so rows line up with the right values instead
    // of being stretched against the first file's clock.
    _appendTimeseriesExportColumns(plot, headers, columns) {
        const independentIndexes = plot.traces.some(trace =>
            this.files.get(trace.fileId)?.data?.variables?.[trace.varName]?.independentIndex);
        const fileIds = new Set(plot.traces.map(t => t.fileId));
        const perTraceTime = independentIndexes || fileIds.size > 1;

        if (!perTraceTime) {
            const firstFid = plot.traces[0]?.fileId;
            const timeVar = this._getTimeVar(firstFid);
            const times = firstFid
                ? this._getTransformedTimeDataForVariable(firstFid, plot.traces[0]?.varName)
                : [];
            const timeUnit = firstFid ? this._timeUnitLabel(firstFid) : (timeVar ? this._extractUnit(timeVar.description) : 's');
            // A time without a unit is "time", not "time []".
            headers.push(csvTextCell(this._isCalendarTime(firstFid) ? 'time [datetime UTC]' : (timeUnit ? `time [${timeUnit}]` : 'time')));
            columns.push(this._formatTimeColumnForExport(firstFid, times));
        }
        for (const t of plot.traces) {
            const d = this.files.get(t.fileId)?.data;
            const v = d?.variables[t.varName];
            if (!v) continue;
            const u    = this._extractUnit(v.description);
            const name = this._traceName(t.varName, t.fileId, { units: false });
            if (perTraceTime) {
                // Independent-index variables keep their row-index column; a
                // cross-file overlay exports each trace's real time column.
                const header = independentIndexes
                    ? `${name} index`
                    : (this._isCalendarTime(t.fileId)
                        ? `${name} time [datetime UTC]`
                        : `${name} time [${this._timeUnitLabel(t.fileId) || 's'}]`);
                headers.push(csvTextCell(header));
                columns.push(this._formatTimeColumnForExport(
                    t.fileId,
                    this._getTransformedTimeDataForVariable(t.fileId, t.varName)
                ));
            }
            headers.push(csvTextCell(u ? `${name} [${u}]` : name));
            // Read, never written: no copy of what may be millions of samples.
            // Text is the exception: a value can hold the delimiter, a quote
            // or a newline, and a spreadsheet must never run it.
            const values = this._getTransformedVariableData(t.fileId, t.varName);
            columns.push(v.dataType === 'string' ? Array.from(values, csvTextCell) : values);
        }
    }

    _appendPhaseCSVTrace(headers, columns, phaseTrace, axes) {
        const d = this.files.get(phaseTrace.fileId)?.data;
        if (!d) return;

        const vars = axes.map(axis => d.variables[phaseTrace[axis]]);
        if (vars.some(v => !v)) return;

        const timeVar = this._getTimeVar(phaseTrace.fileId);
        const timeUnit = this._timeUnitLabel(phaseTrace.fileId);
        const timeName = timeVar?.name || 'time';

        headers.push(csvTextCell(this._isCalendarTime(phaseTrace.fileId)
            ? `${timeName} [datetime UTC]`
            : (timeUnit ? `${timeName} [${timeUnit}]` : timeName)));
        columns.push(this._formatTimeColumnForExport(
            phaseTrace.fileId,
            this._getTransformedTimeDataForVariable(phaseTrace.fileId, phaseTrace.x)
        ));

        axes.forEach((axis, index) => {
            const varName = phaseTrace[axis];
            const variable = vars[index];
            const unit = this._extractUnit(variable.description);
            const name = this._traceName(varName, phaseTrace.fileId, { units: false });
            headers.push(csvTextCell(unit ? `${name} [${unit}]` : name));
            columns.push(Array.from(this._getTransformedVariableData(phaseTrace.fileId, varName)));
        });
    }

    _compareAcrossFiles(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot || !this._hasContent(plot) || plot.mode === 'state-anim' || plot.mode === 'fft' || plot.mode === 'heatmap' || plot.mode === 'temporal-profile' || plot.mode === 'integral' || plot.mode === 'curve-fit' || plot.mode === 'trend') return;
        const usesTimeTraces = ['timeseries', 'histogram'].includes(plot.mode);

        // Collect variables used. Overlay must be decided per trace signature,
        // not per file: a file can already contribute var_1 and still be
        // missing the newly added var_2.
        const vars = new Set();
        const existingTimeseries = new Set();
        const existingPhase = new Set();
        if (usesTimeTraces) {
            for (const t of plot.traces) {
                vars.add(t.varName);
                existingTimeseries.add(`${t.fileId}\u0000${t.varName}`);
            }
        } else {
            for (const pt of plot.phaseTraces) {
                vars.add(pt.x); vars.add(pt.y);
                if (pt.z) vars.add(pt.z);
                existingPhase.add(`${pt.fileId}\u0000${pt.x}\u0000${pt.y}\u0000${pt.z || ''}`);
            }
        }

        const foundByVar = new Map([...vars].map(v => [v, []]));
        const missingByFile = [];
        let addedCount = 0;
        let candidateCount = 0;

        // Clone traces with the new fileId where the variables exist. Dedupe originals first so
        // that running overlay a second time (after loading more files) doesn't multiply
        // copies by the number of files already overlaid.
        if (usesTimeTraces) {
            const seen = new Set();
            const originals = plot.traces.filter(t => {
                if (seen.has(t.varName)) return false;
                seen.add(t.varName);
                return true;
            });
            for (const [fid, entry] of this.files.entries()) {
                const candidates = originals.filter(t => !existingTimeseries.has(`${fid}\u0000${t.varName}`));
                if (!candidates.length) continue;
                candidateCount++;
                if (!this._canAddTraceWithFileTime(plot, fid, { silent: true })) {
                    this._alertIncompatibleTimeAxes(i18n.t('incompatTimeIntroOverlay'));
                    return;
                }
                const missing = [];
                for (const t of candidates) {
                    if (!entry.data.variables[t.varName]) {
                        missing.push(t.varName);
                        continue;
                    }
                    plot.traces.push({
                        varName: t.varName,
                        color:   this._nextTraceColor(plot.traces),
                        fileId:  fid,
                        visible: t.visible ?? true,
                    });
                    foundByVar.get(t.varName)?.push(entry.name);
                    addedCount++;
                }
                if (missing.length) missingByFile.push({ file: entry.name, vars: missing });
            }
        } else {
            const seen = new Set();
            const originals = plot.phaseTraces.filter(pt => {
                const key = `${pt.x}\u0000${pt.y}\u0000${pt.z || ''}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            for (const [fid, entry] of this.files.entries()) {
                const candidates = originals.filter(pt =>
                    !existingPhase.has(`${fid}\u0000${pt.x}\u0000${pt.y}\u0000${pt.z || ''}`)
                );
                if (!candidates.length) continue;
                candidateCount++;
                if (!this._canAddTraceWithFileTime(plot, fid, { silent: true })) {
                    this._alertIncompatibleTimeAxes(i18n.t('incompatTimeIntroOverlay'));
                    return;
                }
                const missing = new Set();
                for (const pt of candidates) {
                    const needed = [pt.x, pt.y, pt.z].filter(Boolean);
                    const missingForTrace = needed.filter(v => !entry.data.variables[v]);
                    if (missingForTrace.length) {
                        missingForTrace.forEach(v => missing.add(v));
                        continue;
                    }
                    plot.phaseTraces.push({
                        x: pt.x, y: pt.y, z: pt.z || null,
                        color:   this._nextTraceColor(plot.phaseTraces),
                        fileId:  fid,
                        visible: pt.visible ?? true,
                    });
                    needed.forEach(v => foundByVar.get(v)?.push(entry.name));
                    addedCount++;
                }
                if (missing.size) missingByFile.push({ file: entry.name, vars: [...missing] });
            }
        }

        if (candidateCount === 0) {
            Modal.alert(i18n.t('compareFilesErrorTitle'), i18n.t('compareFilesNoOthers'));
            return;
        }

        if (!addedCount) {
            const body = i18n.t('compareFilesNoMatches')
                .replace('{vars}', this._escapeHTML([...vars].join(', ')));
            Modal.alert(i18n.t('compareFilesErrorTitle'), body, { html: true });
            return;
        }

        this._rebuildPanel(panelId);
        this._showCompareSummary(foundByVar, missingByFile);
    }

    _showCompareSummary(foundByVar, missingByFile = []) {
        // One name per line. Joined with commas, a variable found in four files
        // ran off the edge as a single bullet — unreadable exactly in the case
        // the dialog exists to report.
        const sublist = items => `<ul>${items.map(i => `<li>${this._escapeHTML(i)}</li>`).join('')}</ul>`;
        const foundRows = [...foundByVar.entries()]
            .filter(([, files]) => files.length)
            .map(([varName, files]) =>
                `<li><b>${this._escapeHTML(varName)}</b>${sublist([...new Set(files)])}</li>`)
            .join('');
        const skippedRows = missingByFile.length
            ? `<p>${this._escapeHTML(i18n.t('compareFilesSkippedIntro'))}</p><ul>${
                missingByFile.map(({ file, vars }) =>
                    `<li><b>${this._escapeHTML(file)}</b>${sublist(vars)}</li>`
                ).join('')
            }</ul>`
            : '';
        // No newlines between the parts: .modal-message keeps white-space:
        // pre-line, so template indentation would show up as blank lines.
        const body = `<p>${this._escapeHTML(i18n.t('compareFilesSummaryIntro'))}</p>`
            + `<ul>${foundRows}</ul>`
            + skippedRows;
        Modal.alert(i18n.t('compareFilesSummaryTitle'), body, {
            html: true,
            // Same glyph as the toolbar button that ran the overlay, so the
            // dialog names the action instead of warning about it.
            icon: '⧉',
            className: 'modal-dialog-wide modal-dialog-compare-summary',
        });
    }

    // Whether Σ has something to say about this panel. The analyses that are
    // a table of their own (the heatmap, the profile, the integral, the curve
    // fit, the trend) report their results themselves. The desktop's Σ button
    // and the phone's Plot sheet both ask here.
    _panelStatsAvailable(plot) {
        if (!plot || !this._hasContent(plot)) return false;
        return !['heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend'].includes(plot.mode);
    }

    async _showPanelStats(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot || !this._hasContent(plot)) return;
        // Correlation reports the exact per-pair results, not raw variable stats.
        if (plot.mode === 'correlation') { this._showCorrelationStats?.(plot); return; }

        const wanted = [];
        const addVar = (fileId, varName) => {
            const variable = this.files.get(fileId)?.data?.variables?.[varName];
            if (variable) wanted.push({ fileId, varName, variable });
        };

        // A time series, and the analyses drawn from its traces that Σ is
        // offered on: FFT and the histogram (whose signals were looked for
        // among the 2D pairs, and Σ said there was no numeric data).
        if (['timeseries', 'fft', 'histogram'].includes(plot.mode)) {
            plot.traces.forEach(t => addVar(t.fileId, t.varName));
        } else if (plot.mode === 'state-anim') {
            plot.stateSlots.x.forEach(v => addVar(plot.stateSlots.fileId, v));
            plot.stateSlots.dx.filter(Boolean).forEach(v => addVar(plot.stateSlots.fileId, v));
        } else {
            plot.phaseTraces.forEach(pt => {
                addVar(pt.fileId, pt.x);
                addVar(pt.fileId, pt.y);
                if (pt.z) addVar(pt.fileId, pt.z);
            });
        }

        // A file in memory-saving mode holds an overview, not its rows: its
        // variables are read from the file (stats-lazy-methods.js), with the
        // rows counted on screen and a Cancel. One with no file to read — made
        // from the overview — is said to be so, never summed from it.
        const lazy = wanted.filter(entry => this._isLazyStatsEntry(entry));
        let lazyStats = new Map();
        if (lazy.length) {
            lazyStats = await this._readLazyPanelStats(lazy);
            if (!lazyStats) return;
        }

        const entries = [];
        const overviewOnly = [];
        for (const entry of wanted) {
            const { fileId, varName, variable } = entry;
            const name = this._traceName(varName, fileId, { units: false });
            let stats;
            if (lazyStats.has(entry)) stats = lazyStats.get(entry);
            else if (lazy.includes(entry)) { overviewOnly.push(name); continue; }
            else stats = seriesStats(this._getTransformedVariableData(fileId, varName));
            if (!stats) continue;
            entries.push({ name, unit: this._extractUnit(variable.description), ...stats });
        }

        if (!entries.length) {
            Modal.alert(i18n.t('panelStatsTitle'), overviewOnly.length
                ? i18n.t('statsLazyOverviewOnly').replace('{names}', overviewOnly.join(', '))
                : i18n.t('statsNoNumeric'), { icon: 'Σ' });
            return;
        }

        // A variable with no finite sample prints four gaps and a full NaN
        // count: the row is the answer, so it is no longer dropped.
        const fmt = value => Number.isFinite(value) ? value.toPrecision(6) : '';
        // Each cell names its column (data-label): the phone layout draws a
        // card per variable from them instead of seven columns it cannot fit.
        const label = key => this._escapeHTML(i18n.t(key));
        const rows = entries.map(e => `
            <tr>
                <td data-label="${label('statsVariable')}">${this._escapeHTML(e.name)}</td>
                <td data-label="${label('statsUnit')}">${this._escapeHTML(e.unit)}</td>
                <td data-label="${label('statsMin')}">${fmt(e.min)}</td>
                <td data-label="${label('statsMax')}">${fmt(e.max)}</td>
                <td data-label="${label('statsMean')}">${fmt(e.mean)}</td>
                <td data-label="${label('statsRms')}">${fmt(e.rms)}</td>
                <td data-label="${label('statsNaN')}">${this._escapeHTML(formatMissingCount(e.missing, e.total))}</td>
            </tr>
        `).join('');
        const body = `
            <div class="stats-table-wrap">
                <table class="stats-table stats-table-cards">
                    <thead>
                        <tr>
                            <th>${this._escapeHTML(i18n.t('statsVariable'))}</th>
                            <th>${this._escapeHTML(i18n.t('statsUnit'))}</th>
                            <th>${this._escapeHTML(i18n.t('statsMin'))}</th>
                            <th>${this._escapeHTML(i18n.t('statsMax'))}</th>
                            <th>${this._escapeHTML(i18n.t('statsMean'))}</th>
                            <th>${this._escapeHTML(i18n.t('statsRms'))}</th>
                            <th title="${this._escapeHTML(i18n.t('statsNaNHint'))}">${this._escapeHTML(i18n.t('statsNaN'))}</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            ${overviewOnly.length ? `<p class="stats-table-note">${this._escapeHTML(i18n.t('statsLazyOverviewOnly').replace('{names}', overviewOnly.join(', ')))}</p>` : ''}
        `;
        Modal.alert(i18n.t('panelStatsTitle'), body, {
            icon: 'Σ', html: true, className: 'modal-dialog-stats',
            copyText: dialog => tableText(dialog.querySelector('.stats-table')),
        });
    }

    // Σ over the rows of lazy files: the busy overlay counts the rows read, and
    // its Cancel aborts the stream. Null when cancelled (nothing is shown) or
    // when the read failed (said, then nothing is shown). A command
    // (describe_signal) passes its own `signal`, which aborts the read too, and
    // `alertOnError: false`: it answers the error instead of showing it.
    async _readLazyPanelStats(entries, { signal = null, alertOnError = true } = {}) {
        const controller = new AbortController();
        if (signal?.aborted) controller.abort();
        else signal?.addEventListener('abort', () => controller.abort(), { once: true });
        // The overlay sets token.cancelled; here that aborts the read at once,
        // rather than at the next chunk.
        const token = {
            get cancelled() { return controller.signal.aborted; },
            set cancelled(value) { if (value) controller.abort(); },
        };
        const overlay = this.onBusyOverlay?.({ title: i18n.t('statsLazyComputing'), token });
        try {
            return await this._lazyPanelStats(entries, {
                signal: controller.signal,
                onRows: rows => overlay?.progress(i18n.t('statsLazyProgress').replace('{rows}', i18n.formatNumber(rows))),
            });
        } catch (err) {
            if (err?.name === 'AbortError' || controller.signal.aborted) return null;
            if (!alertOnError) throw err;
            console.error('[stats] could not read the file:', err);
            await Modal.alert(i18n.t('panelStatsTitle'),
                i18n.t('statsLazyReadFailed').replace('{error}', err?.message || String(err)),
                { icon: '⚠️' });
            return null;
        } finally {
            overlay?.close();
        }
    }

    // ─── Helpers ───────────────────────────────────────────────────

    _relayoutAll() {
        for (const [panelId, plot] of this.plots) {
            if (!plot.div) continue;
            Plotly.relayout(plot.div, this._themeRelayoutUpdate(plot));
            if (plot.fftDiv) Plotly.relayout(plot.fftDiv, this._themeRelayoutUpdate(plot));
            if (plot.histogramDiv) Plotly.relayout(plot.histogramDiv, this._themeRelayoutUpdate(plot));
            if (plot.temporalProfileDiv) Plotly.relayout(plot.temporalProfileDiv, this._themeRelayoutUpdate(plot));
            if (plot.integralDiv) Plotly.relayout(plot.integralDiv, this._themeRelayoutUpdate(plot));
            if (plot.integralPieDiv) Plotly.relayout(plot.integralPieDiv, this._themeRelayoutUpdate(plot));
            if (plot.heatmapDiv) {
                // Rebuild only the cached Plotly traces/layout so every
                // small-multiple y-axis picks up the theme. Source data and
                // calendar accumulators are deliberately not recomputed.
                this._renderCalendarHeatmapModels?.(panelId, plot, { preserveView: true });
            }
            this._refreshAxisDecorations(plot);
            // State bands have a palette per theme (and lane labels in the
            // theme's ink): repainted, not relaid out.
            this._refreshStateBandsForTheme?.(plot);
            // Origin cross marker color follows theme; restyle it separately.
            this._refreshOriginCross(plot);
        }
    }

    _themeRelayoutUpdate(plot) {
        const { bg, gridColor, fontColor, legendBg } = this._colors();
        // Theme changes must not include range/autorange/camera keys; those alter the user's current view.
        const update = {
            paper_bgcolor: bg,
            plot_bgcolor: bg,
            'font.color': fontColor,
            'font.size': 11,
            'font.family': 'system-ui, sans-serif',
            'legend.bgcolor': legendBg,
            'legend.bordercolor': gridColor,
            'legend.font.color': fontColor,
        };

        if (this._is3D(plot.mode) || this._isStateAnim3D(plot)) {
            update['scene.bgcolor'] = bg;
            for (const axis of ['xaxis', 'yaxis', 'zaxis']) {
                update[`scene.${axis}.gridcolor`] = gridColor;
                update[`scene.${axis}.linecolor`] = gridColor;
                update[`scene.${axis}.tickcolor`] = gridColor;
                update[`scene.${axis}.backgroundcolor`] = bg;
                update[`scene.${axis}.tickfont.color`] = fontColor;
            }
            return update;
        }

        for (const axis of ['xaxis', 'yaxis']) {
            update[`${axis}.gridcolor`] = gridColor;
            update[`${axis}.linecolor`] = gridColor;
            update[`${axis}.tickcolor`] = gridColor;
            update[`${axis}.zerolinecolor`] = gridColor;
            update[`${axis}.tickfont.color`] = fontColor;
            update[`${axis}.title.font.color`] = fontColor;
        }

        if (plot.timeseriesY2Enabled || plot.div?._fullLayout?.yaxis2) {
            update['yaxis2.linecolor'] = gridColor;
            update['yaxis2.tickcolor'] = gridColor;
            update['yaxis2.zerolinecolor'] = gridColor;
            update['yaxis2.tickfont.color'] = fontColor;
            update['yaxis2.title.font.color'] = fontColor;
        }

        return update;
    }

    /** Re-apply axis decoration colors (no-op now; X/Y/Z colors are theme-independent). */
    _refreshAxisDecorations(plot) {
        // Lines and diamond tips use fixed X=red, Y=green, Z=blue regardless of theme.
        // Function kept as a hook in case future styling needs theme refresh.
        void plot;
    }

    /** Re-apply theme color to the 2D origin cross marker. */
    _refreshOriginCross(plot) {
        if (!plot?.div?.data) return;
        const { fontColor } = this._colors();
        plot.div.data.forEach((t, i) => {
            if (t.name === '__origin__') {
                Plotly.restyle(plot.div, {
                    'marker.color': fontColor,
                    'marker.line.color': fontColor,
                }, [i]);
            }
        });
    }

    /**
     * One variable's VALUES changed, and nothing else about the file did.
     *
     * `updateFileData` answers that by DESTROYING and recreating every panel
     * that draws the file. For a data-tool preview — which recomputes on every
     * slider tick and every keystroke — that is the wrong answer twice over: the
     * chart blanks and re-plots each time, and the purge lands on a graph div
     * Plotly may still have a redraw queued for, whose auto-margin pass then
     * throws on the `_fullLayout` that is no longer there. The redraw it was
     * going to do is lost with it, which is how a live preview ends up showing
     * the previous values (#39).
     *
     * The timeseries pane already has the cheap answer: rebuild the traces from
     * the variable and restyle them in place, no teardown, no lost redraw, zoom
     * untouched. Anything this cannot answer for — a phase pair, a state
     * animation, a mode whose result is computed from more than the values —
     * is refused, and the caller still owes those panels an `updateFileData`.
     *
     * @returns {boolean} true when every panel drawing the variable was updated.
     */
    /**
     * A file's variable map changed — one was added or taken away — without
     * anything already drawn changing. Drops the cache the traces are built
     * through; the panels themselves need nothing.
     */
    invalidateTransformCache(fileId) {
        const entry = this.files.get(fileId);
        if (entry) {
            entry._transformCache = null;
            entry.dataEpoch = (entry.dataEpoch || 0) + 1;
        }
    }

    /**
     * A variable is about to be renamed and nothing else about it changes: its
     * curves keep every sample, only their labels move. Records, per timeseries
     * panel drawing it, which Plotly traces carry its current label, so that
     * `relabelTimeseriesTraces` can restyle just the legend name and the hover
     * afterwards instead of rebuilding the chart (which re-decimates and redraws
     * every curve — seconds on long records).
     *
     * Panels this cannot answer for (another mode, a phase pair, a chart not yet
     * drawn) are left out; the caller rebuilds those.
     *
     * @returns {Map<string, {oldLabel: string, oldHover: string, indices: number[]}>}
     */
    captureTimeseriesLabels(fileId, varName) {
        const captured = new Map();
        const oldLabel = this._traceName(varName, fileId);
        const oldHover = this._escapeHTML(this._traceName(varName, fileId, { units: false }));
        for (const [panelId, plot] of this.plots) {
            if (!plot.traces.some(t => t.fileId === fileId && t.varName === varName)) continue;
            if (plot.mode !== 'timeseries' || !plot.div?._fullLayout) continue;
            if (plot.phaseTraces.some(t => t.fileId === fileId && (t.x === varName || t.y === varName || t.z === varName))) continue;
            // Every Plotly trace under that label: the curve and any companion
            // drawn for it (stack padding, markers) share its name.
            const indices = [];
            (plot.div.data || []).forEach((trace, index) => { if (trace?.name === oldLabel) indices.push(index); });
            if (indices.length) captured.set(panelId, { oldLabel, oldHover, indices });
        }
        return captured;
    }

    /**
     * The second half of `captureTimeseriesLabels`, once the variable carries its
     * new name: legend entry and hover label restyled in place, overlays that
     * print trace names (cursor read-outs, stats) refreshed. No data moves.
     */
    relabelTimeseriesTraces(panelId, captured, fileId, newName) {
        const plot = this.plots.get(panelId);
        if (!plot?.div?._fullLayout || !captured?.indices?.length) return false;
        const name = this._traceName(newName, fileId);
        const hover = this._escapeHTML(this._traceName(newName, fileId, { units: false }));
        const rename = text => text.split(`<b>${captured.oldHover}</b>`).join(`<b>${hover}</b>`);
        const hovertemplate = captured.indices.map(index => {
            const trace = plot.div.data[index];
            // The name in a hover readout lives in its declared lines; the
            // restyle below (it carries a hovertemplate) writes them again.
            const readout = trace?._hoverReadout;
            if (readout) {
                for (const line of readout.lines || []) {
                    if (typeof line.label === 'string') line.label = rename(line.label);
                }
                if (typeof readout.fallback === 'string') readout.fallback = rename(readout.fallback);
            }
            const template = trace?.hovertemplate;
            return typeof template === 'string' ? rename(template) : template;
        });
        const div = plot.div;
        // Still this panel's live chart: a rebuild that replaced it has already
        // drawn the new name, and a purged one has nothing left to update.
        const current = () => this.plots.get(panelId)?.div === div && !!div._fullLayout;
        let restyled;
        try {
            restyled = Plotly.restyle(div, { name, hovertemplate }, captured.indices);
        } catch (err) {
            restyled = Promise.reject(err);
        }
        Promise.resolve(restyled)
            .then(() => {
                if (!current()) return;
                // The Y axis carries the name of the one curve drawn against
                // it: it is renamed too, or the axis would keep the old name
                // while the legend shows the new one.
                const titles = this._timeseriesAxisTitleUpdate(plot, div);
                return Object.keys(titles).length ? Plotly.relayout(div, titles) : null;
            })
            .then(() => {
                if (!current()) return;
                this._syncCursorDisplay?.(panelId, plot);
                this._refreshPanelDomOverlays(plot);
            })
            .catch(err => {
                if (!current()) return;
                console.warn('Could not relabel the renamed trace in place; rebuilding the panel.', err);
                this._rebuildPanel(panelId, { preserveView: true });
            });
        return true;
    }

    /**
     * The transform cache keys a variable's series by its name. On a rename the
     * entries move with it: kept, nothing is recomputed; left under the old key,
     * a variable created later under that name would be served these values.
     */
    renameTransformCacheEntries(fileId, oldName, newName) {
        const touched = this.files.get(fileId);
        if (touched) touched.dataEpoch = (touched.dataEpoch || 0) + 1;
        const series = this.files.get(fileId)?._transformCache?.series;
        if (!series) return;
        const prefix = `${oldName}\u0000`;
        for (const [key, value] of [...series]) {
            if (!key.startsWith(prefix)) continue;
            series.delete(key);
            series.set(`${newName}\u0000${key.slice(prefix.length)}`, value);
        }
    }

    /**
     * A variable is gone: drop its transformed series from the cache. They hold
     * (or are) its full-length arrays, so leaving them keyed under a name nobody
     * reads again would keep that memory for as long as the file is open.
     */
    forgetVariableCache(fileId, varName) {
        const touched = this.files.get(fileId);
        if (touched) touched.dataEpoch = (touched.dataEpoch || 0) + 1;
        const series = this.files.get(fileId)?._transformCache?.series;
        if (!series) return;
        const prefix = `${varName}\u0000`;
        for (const key of [...series.keys()]) if (key.startsWith(prefix)) series.delete(key);
    }

    /**
     * Whether `refreshTraceValues` would take this variable: drawn somewhere,
     * and only by timeseries panels that are on screen. Asked first by a caller
     * with several variables, so it can choose between restyling all of them
     * and one rebuild — restyling some and then rebuilding purges charts that
     * still have the restyle's redraw queued.
     */
    canRefreshTraceValues(fileId, varName) {
        const entry = this.files.get(fileId);
        if (!entry?.data?.variables?.[varName]) return false;
        const drawsIt = plot => plot.traces.some(t => t.fileId === fileId && t.varName === varName);
        let found = false;
        for (const [, plot] of this.plots) {
            const usedElsewhere = plot.phaseTraces.some(t => t.fileId === fileId
                    && (t.x === varName || t.y === varName || t.z === varName))
                || (plot.stateSlots?.fileId === fileId
                    && ['x', 'y', 'z'].some(axis => (plot.stateSlots[axis] || []).includes(varName)));
            if (usedElsewhere) return false;
            if (!drawsIt(plot)) continue;
            if (plot.mode !== 'timeseries' || !plot.div?._fullLayout) return false;
            found = true;
        }
        return found;
    }

    refreshTraceValues(fileId, varName) {
        if (!this.canRefreshTraceValues(fileId, varName)) return false;
        const entry = this.files.get(fileId);
        const drawsIt = plot => plot.traces.some(t => t.fileId === fileId && t.varName === varName);
        // The values are read through the transform cache, which still holds the
        // previous ones.
        entry._transformCache = null;
        entry.dataEpoch = (entry.dataEpoch || 0) + 1;
        for (const [panelId, plot] of this.plots) {
            if (!drawsIt(plot)) continue;
            // Same reason updateFileData drops these: the overlays memoize on a
            // time-only signature that a value change does not move.
            plot._missSig = null;
            plot._missCache = null;
            this._refreshTimeseriesVisuals(panelId, plot);
        }
        return true;
    }

    _hasContent(plot) {
        if (!plot) return false;
        if (plot.mode === 'timeseries') return plot.traces.length > 0;
        if (plot.mode === 'fft') return plot.traces.length > 0;
        if (plot.mode === 'histogram') return plot.traces.length > 0;
        if (plot.mode === 'heatmap') return plot.traces.length > 0;
        if (plot.mode === 'temporal-profile') return plot.traces.length > 0;
        if (plot.mode === 'integral') return plot.traces.length > 0;
        if (plot.mode === 'curve-fit') return plot.traces.length > 0;
        if (plot.mode === 'trend') return plot.traces.length > 0;
        if (plot.mode === 'dashboard') return plot.traces.length > 0;
        if (plot.mode === 'state-anim') return plot.stateSlots.x.length >= (plot.stateAnimDim || 2);
        return plot.phaseTraces.length > 0;
    }

    _is3D(mode) { return mode === 'phase2dt' || mode === 'phase3d'; }
    _isStateAnim3D(plot) { return plot?.mode === 'state-anim' && (plot.stateAnimDim || 2) === 3 && plot.stateSlots?.x?.length >= 3; }
    _normalizeTimeseriesDownsamplingLimit(limit) {
        if (limit == null || limit === false) return null;
        const n = Number(limit);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : PlotManager.DEFAULT_VISUAL_MAX_POINTS_TIMESERIES;
    }
    _normalizePhaseDownsamplingLimit(limit) {
        if (limit == null || limit === false) return null;
        const n = Number(limit);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : PlotManager.DEFAULT_VISUAL_MAX_POINTS_PHASE;
    }

    _isVisible(traceState) {
        return !!traceState && traceState.visible !== false && traceState.visible !== 'legendonly';
    }

    // Shared, pedagogical alert for time-axis / overlay-alignment mismatches.
    // `intro` is the one-line context; the body explains what the axis kinds are
    // and how to make the files match. Shown in a wide, left-aligned modal.
    _alertIncompatibleTimeAxes(intro) {
        const t = (k) => i18n.t(k);
        const body =
            `<p>${intro}</p>`
            + `<p>${t('incompatTimeBodyLead')}</p>`
            + `<p><b>${t('incompatTimeKindsTitle')}</b></p>`
            + `<ul>`
            + `<li>${t('incompatTimeKindCalendar')}</li>`
            + `<li>${t('incompatTimeKindSeconds')}</li>`
            + `<li>${t('incompatTimeKindIndex')}</li>`
            + `</ul>`
            + `<p><b>${t('incompatTimeFixTitle')}</b></p>`
            + `<ul>`
            + `<li>${t('incompatTimeFixSeconds')}</li>`
            + `<li>${t('incompatTimeFixCalendar')}</li>`
            + `<li>${t('incompatTimeFixRemove')}</li>`
            + `</ul>`;
        Modal.alert(i18n.t('incompatTimeTitle'), body, { html: true, className: 'modal-dialog-wide' });
    }

    _canAddTraceWithFileTime(plot, fileId, options = {}) {
        if (!plot || !fileId) return true;
        if (!this._plotModeRequiresCompatibleTime(plot.mode)) return true;
        // An empty plot takes any file: its axis is the first file's. (Its
        // "primary" falls back to the active file, which a signal dropped from
        // the list always is, but a command naming another file is not.)
        if (!this._hasContent(plot)) return true;
        const primaryFileId = this._primaryTimeFileId(plot);
        if (!primaryFileId || primaryFileId === fileId) return true;
        // Compatible iff both files render on the same effective x-axis (v4 §4.1):
        // a calendar date, elapsed seconds (duration and seconds share this), an
        // index count, or an identical raw unit. This lets a datetime shown as
        // Elapsed (seconds) mix with another elapsed-seconds trace, while still
        // rejecting genuinely different axes (a calendar date vs raw seconds).
        if (this._renderSignature(primaryFileId) === this._renderSignature(fileId)) return true;
        if (!options.silent) {
            this._alertIncompatibleTimeAxes(i18n.t('incompatTimeIntroTraces'));
        }
        return false;
    }

    _plotModeRequiresCompatibleTime(mode) {
        return mode === 'timeseries' || mode === 'phase2dt' || mode === 'fft' || mode === 'histogram' || mode === 'heatmap' || mode === 'temporal-profile' || mode === 'integral' || mode === 'curve-fit' || mode === 'trend' || mode === 'correlation';
    }

    _padRange(min, max, pad = 0.05) {
        if (!Number.isFinite(min) || !Number.isFinite(max)) return [-1, 1];
        if (min === max) {
            const delta = Math.max(Math.abs(min) * pad, 1e-9, 1);
            return [min - delta, max + delta];
        }
        const span = max - min;
        return [min - span * pad, max + span * pad];
    }

    _exactRange(min, max) {
        if (!Number.isFinite(min) || !Number.isFinite(max)) return [-1, 1];
        if (min === max) return this._padRange(min, max);
        return [min, max];
    }

    /**
     * @param {object} [options]
     * @param {boolean} [options.positive] only values > 0 count — what a
     *   logarithmic axis can show.
     */
    _finiteExtent(arrays, options = {}) {
        const positive = !!options.positive;
        // `cache`: for arrays never changed in place (the time axes), each
        // array's own extent is kept (src/utils/finite-extent.js).
        const cache = options.cache === true;
        let min = Infinity;
        let max = -Infinity;
        for (const arr of arrays) {
            if (!arr) continue;
            if (cache) {
                const own = this._arrayExtent(arr, positive);
                if (own.min < min) min = own.min;
                if (own.max > max) max = own.max;
                continue;
            }
            // A long typed series answers from its block index (the same
            // numbers, without reading every value: an autoscale of a decoded
            // song read 19 M of them); positive-only needs every value.
            const own = !positive && ArrayBuffer.isView(arr)
                ? finiteRangeExtent(arr)
                : scanFiniteExtent(arr, positive);
            if (own.min < min) min = own.min;
            if (own.max > max) max = own.max;
        }
        return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
    }

    _arrayExtent(arr, positive) {
        if (!this._arrayExtentCache) this._arrayExtentCache = createExtentCache();
        return this._arrayExtentCache(arr, positive);
    }

    /**
     * Whether a panel draws `axis` ('x', 'y' or 'y2') on a logarithmic scale.
     * Each mode keeps its own flag, so a switch of mode never carries a log
     * axis into a view that did not ask for one.
     */
    _axisIsLog(plot, axis = 'y') {
        if (!plot) return false;
        if (plot.mode === 'timeseries') {
            if (axis === 'y') return !!plot.timeseriesYLog;
            if (axis === 'y2') return !!(plot.timeseriesY2Enabled && plot.timeseriesY2Log);
            return false;
        }
        if (plot.mode === 'phase2d') {
            if (axis === 'x') return !!plot.phase2dXLog;
            if (axis === 'y') return !!plot.phase2dYLog;
        }
        return false;
    }

    /**
     * An extent in data units, read in the units the axis keeps its range in.
     * Plotly holds a log axis's range as log10 of the window, so an extent
     * that is to become a range (padded, expanded, compared with one) has to
     * be taken to log10 first. `extent` must already hold positive values
     * only (see `positive` in _finiteExtent).
     */
    _extentInAxisUnits(extent, isLog) {
        if (!extent || !isLog) return extent;
        if (!(extent.min > 0) || !(extent.max > 0)) return null;
        return { min: Math.log10(extent.min), max: Math.log10(extent.max) };
    }

    /**
     * The Y extent of a time plot, in the units of its axis range: data units
     * on a linear axis, log10 of the positive values on a log one.
     */
    _timeseriesYExtentForSeries(plot, traceSeries, yArrays, xRange = null, axis = 'y') {
        const isLog = this._axisIsLog(plot, axis);
        const options = { positive: isLog };
        let extent;
        if (plot?.timeseriesStacked) {
            extent = this._finiteStackedYExtentInXRange(traceSeries, xRange, options);
        } else {
            extent = xRange
                ? this._finiteYExtentInXRange(traceSeries, xRange, options)
                : this._finiteExtent(yArrays, options);
        }
        return this._extentInAxisUnits(extent, isLog);
    }

    /** The padded range of an extent already in axis units (see above). */
    _padAxisRange(extent, isLog) {
        if (!extent) return null;
        if (isLog && extent.min === extent.max) {
            // A flat positive signal: half a decade either side.
            return [extent.min - 0.5, extent.max + 0.5];
        }
        return this._padRange(extent.min, extent.max);
    }

    /**
     * The vertical extent of a STACKED time panel, over the X window `xRange`
     * (the whole record when it is null).
     *
     * A stacked panel is drawn with Plotly `stackgroup` + `stackgaps:
     * 'interpolate'` (see `_timeseriesStackAttrs`), so the layer a trace
     * contributes at an instant is its value INTERPOLATED onto the union of
     * the group's time grids — not its sample at the same array position.
     * Pairing by position is the same thing only while every trace shares one
     * sampling grid: true for several variables of one file, false as soon as
     * two files are stacked, and the extent then described a stack top that
     * was never drawn (Fit-Y landing well below the data).
     *
     * So the sum is read where it can turn: every time either trace samples,
     * inside the window, plus the window's own edges — the stack is drawn
     * across the whole window, and a trace whose nearest samples fall outside
     * it still covers it. A sum of piecewise-linear layers takes its extremes
     * at one of those times. Outside its own support a trace contributes 0,
     * which is what `_applyTimeseriesStackZeroPadding` gives the drawn traces
     * (no sideways extrapolation of a first or last value).
     *
     * The traces are swept together, each with its own cursor, so this is one
     * pass over the samples with no merged time array built: it runs on panels
     * with millions of points, on every Fit-Y.
     */
    _finiteStackedYExtentInXRange(series, xRange = null, options = {}) {
        const items = (series || []).filter(item => item?.x?.length && item?.y?.length);
        if (!items.length) return null;
        const hasRange = Array.isArray(xRange);
        const a = hasRange ? this._coerceAxisValue(xRange[0]) : null;
        const b = hasRange ? this._coerceAxisValue(xRange[1]) : null;
        const windowed = hasRange && Number.isFinite(a) && Number.isFinite(b);
        const minX = windowed ? Math.min(a, b) : -Infinity;
        const maxX = windowed ? Math.max(a, b) : Infinity;
        const positiveOnly = !!options.positive;

        // One cursor per trace: `px`/`py` is its last finite sample at or
        // before the sweep time, `nx`/`ny` the first finite one after it.
        const tracks = items.map(item => ({
            x: item.x,
            y: item.y,
            n: Math.min(item.x.length, item.y.length),
            i: 0,
            px: NaN, py: NaN, hasPrev: false,
            nx: NaN, ny: NaN, hasNext: false,
        }));
        const trackCount = tracks.length;
        // A time array is numbers (the common case) or ISO strings on a
        // calendar axis; the fast path keeps the per-sample cost to a compare.
        const axisValue = (value) => (
            typeof value === 'number' && value - value === 0 ? value : this._coerceAxisValue(value)
        );
        const pullNext = (track) => {
            while (track.i < track.n) {
                const xv = axisValue(track.x[track.i]);
                const yv = Number(track.y[track.i]);
                track.i++;
                // A non-finite sample is a gap, and `stackgaps: 'interpolate'`
                // draws straight across it rather than dropping to zero.
                if (Number.isFinite(xv) && Number.isFinite(yv)) {
                    track.nx = xv;
                    track.ny = yv;
                    track.hasNext = true;
                    return;
                }
            }
            track.hasNext = false;
            track.nx = NaN;
            track.ny = NaN;
        };
        for (let k = 0; k < trackCount; k++) pullNext(tracks[k]);

        let min = 0;
        let max = 0;
        let found = false;
        // On a log axis a stack starts at its lowest positive layer, not at 0.
        let minPositive = Infinity;
        /**
         * One step of the sweep: advance every cursor to `t`, fold the layers
         * the stack draws there into the extent, and report the earliest time
         * any trace samples after it (Infinity once they are all spent).
         */
        const sweepTo = (t) => {
            let positive = 0;
            let negative = 0;
            let any = false;
            let next = Infinity;
            for (let k = 0; k < trackCount; k++) {
                const track = tracks[k];
                while (track.hasNext && track.nx <= t) {
                    track.px = track.nx;
                    track.py = track.ny;
                    track.hasPrev = true;
                    pullNext(track);
                }
                if (track.hasNext && track.nx < next) next = track.nx;
                if (!track.hasPrev) continue;           // before this trace's support
                let yv;
                if (track.px === t) {
                    yv = track.py;
                } else if (!track.hasNext) {
                    continue;                           // after it: zero-padded away
                } else {
                    // The cursors straddle `t` (px < t < nx), so the layer the
                    // stack draws here is the segment between them, read at `t`.
                    const span = track.nx - track.px;
                    yv = track.py + (track.ny - track.py) * ((t - track.px) / span);
                }
                if (!Number.isFinite(yv)) continue;
                if (yv >= 0) positive += yv;
                else negative += yv;
                if (yv > 0 && yv < minPositive) minPositive = yv;
                any = true;
            }
            if (any) {
                found = true;
                if (negative < min) min = negative;
                if (positive > max) max = positive;
            }
            return next;
        };

        // The first time to read: the window's left edge, or — with no window —
        // the earliest sample any trace holds.
        let t = Number.isFinite(minX) ? minX : Infinity;
        if (!Number.isFinite(t)) {
            for (let k = 0; k < trackCount; k++) {
                const track = tracks[k];
                if (track.hasNext && track.nx < t) t = track.nx;
            }
            if (!Number.isFinite(t)) return null;       // no finite sample anywhere
        }
        for (;;) {
            const next = sweepTo(t);
            if (!Number.isFinite(next) || next > maxX) {
                // Out of samples, or past the window: its right edge closes the
                // sweep, since the stack is drawn up to it either way.
                if (Number.isFinite(maxX) && t < maxX) sweepTo(maxX);
                break;
            }
            t = next;
        }

        if (positiveOnly) {
            return found && max > 0 && Number.isFinite(minPositive) ? { min: minPositive, max } : null;
        }
        return found ? { min, max } : null;
    }

    /**
     * The values a lazy (DuckDB-backed) trace is drawn with right now: the
     * viewport detail fetched for the current zoom, already transformed (gain,
     * offset, sign) as it is on screen. Null for an in-memory file — its own
     * values are exact — or when the chart does not hold this trace's curve
     * where expected (the caller then falls back to the file's values).
     */
    _drawnLazySeries(plot, trace, index) {
        if (!this.files.get(trace?.fileId)?.data?._duckdb) return null;
        const drawn = plot?.div?.data?.[index];
        if (!drawn?.y?.length || !drawn?.x?.length) return null;
        if (drawn.name !== this._traceName(trace.varName, trace.fileId)) return null;
        return { x: drawn.x, y: drawn.y };
    }

    // Build the Plotly relayout update for a SINGLE axis, leaving the other axis
    // untouched (timeseries and 2D only):
    //   axis 'x' → fit X to the full data extent ("show all X").
    //   axis 'y' → fit Y (and Y2) to the data visible in the CURRENT X window.
    // Kept pure (no Plotly call) so it can be unit-tested.
    /**
     * @param {object} [options]
     * @param {boolean} [options.treatAsTimeseries] read the panel's time traces
     *   even when its mode is an analysis one. The FFT's time pane is the same
     *   chart drawn from the same traces, so fitting it is the timeseries fit.
     */
    _autoScaleAxisUpdate(plot, axis, options = {}) {
        const fl = plot?.div?._fullLayout || {};
        const series = [];
        const seriesY2 = [];
        const xArrays = [];
        const yArrays = [];
        const y2Arrays = [];
        let primaryFileId = null;
        const fromTimeTraces = options.treatAsTimeseries || plot.mode === 'timeseries';

        if (fromTimeTraces) {
            plot.traces.forEach((t, index) => {
                if (!this._isVisible(t)) return;
                const v = this.files.get(t.fileId)?.data?.variables?.[t.varName];
                if (!v) return;
                // A state band has no Y: it lives in its own lane.
                if (this._isStateBandVariable?.(v)) return;
                if (primaryFileId === null) primaryFileId = t.fileId;
                // Fit Y fits what is on screen. For a lazy file that is the
                // viewport detail DuckDB sent for this zoom, not the in-memory
                // overview (a few thousand points for the whole file), whose
                // extent in a narrow window can miss everything that matters
                // there (#172). Fit X still spans the whole record.
                const drawn = axis === 'y' ? this._drawnLazySeries?.(plot, t, index) : null;
                const x = drawn?.x ?? this._getTransformedTimeDataForVariable(t.fileId, t.varName);
                const y = drawn?.y ?? this._getTransformedVariableData(t.fileId, t.varName);
                xArrays.push(x);
                if (this._traceYAxis(t, plot) === 'y2') { seriesY2.push({ x, y }); y2Arrays.push(y); }
                else { series.push({ x, y }); yArrays.push(y); }
            });
        } else {
            for (const pt of plot.phaseTraces.filter(p => this._isVisible(p))) {
                const visual = this._phaseVisualDataForTrace(plot, pt);
                if (!visual) continue;
                series.push({ x: visual.x, y: visual.y });
                xArrays.push(visual.x);
                yArrays.push(visual.y);
            }
        }

        const update = {};
        if (axis === 'x') {
            const xLog = !fromTimeTraces && this._axisIsLog(plot, 'x');
            const xExtent = this._extentInAxisUnits(this._finiteExtent(xArrays, { positive: xLog }), xLog);
            // Nothing finite to fit — every trace hidden, or every value NaN.
            // Asking Plotly for autorange here is the app asking ITSELF for an
            // autoscale, and answering, for ever (#167). An empty update is a
            // relayout that does not happen.
            if (!xExtent) return update;
            if (fromTimeTraces) {
                const timeVar = this._getTimeVar(primaryFileId);
                const isCalendar = this._timeDisplayModeForVar(primaryFileId, timeVar) === 'calendar';
                const xRange = this._exactRange(xExtent.min, xExtent.max);
                update['xaxis.range'] = isCalendar ? this._plotlyTimeArray(primaryFileId, xRange, timeVar) : xRange;
            } else {
                update['xaxis.range'] = this._padAxisRange(xExtent, xLog);
            }
            update['xaxis.autorange'] = false;
            return update;
        }

        // The visible X window, in data units: a log X axis (2D) reports log10.
        const xRange = Array.isArray(fl.xaxis?.range)
            ? (fl.xaxis.type === 'log' ? this._axisDataRange(fl.xaxis) : fl.xaxis.range)
            : null;
        const yLog = this._axisIsLog(plot, 'y');
        const yExtent = this._timeseriesYExtentForSeries(plot, series, yArrays, xRange);
        if (yExtent) update['yaxis.range'] = this._padAxisRange(yExtent, yLog);
        if (fromTimeTraces && this._timeseriesY2Drawn(plot)) {
            const y2Extent = this._timeseriesYExtentForSeries({ ...plot, timeseriesStacked: false }, seriesY2, y2Arrays, xRange, 'y2');
            if (y2Extent) update['yaxis2.range'] = this._padAxisRange(y2Extent, this._axisIsLog(plot, 'y2'));
        }
        return update;
    }

    _autoScalePlotAxis(panelId, plot = this.plots.get(panelId), axis = 'y') {
        if (!plot?.div) return Promise.resolve();
        if (plot.mode === 'timeseries' || plot.mode === 'phase2d') {
            const update = this._autoScaleAxisUpdate(plot, axis);
            // Nothing to fit: the axis keeps what it is showing, and the app
            // does not start a conversation with its own relayout (#167).
            if (!Object.keys(update).length) return Promise.resolve();
            return Plotly.relayout(plot.div, update)
                .then(() => { if (plot.mode === 'timeseries') this._refreshElapsedDateTimeAxisTicks(plot); });
        }
        // An analysis panel has two panes, and these buttons belong to the one
        // the panel is BUILT ON — the time series, for every analysis but the
        // 2D fit — while it is on screen. The analysis' own pane has three
        // floating buttons of its own in its corner while both are shown
        // (analysis-fit-methods.js). Fold the time series away and there is
        // one pane left, which is what the toolbar then fits, as it always did.
        const plan = this._analysisFitPlan?.(plot);
        // A time pane drawn from something else than plot.traces (the pairs of
        // the correlation) is fitted the way its entry says.
        if (plan?.toolbarOwnsMain && plan.entry?.mainFit) {
            return Promise.resolve(plan.entry.mainFit({ pm: this, panelId, plot }, axis));
        }
        if (plan?.toolbarOwnsMain) {
            const update = this._autoScaleAxisUpdate(plot, axis, { treatAsTimeseries: true });
            if (!Object.keys(update).length) return Promise.resolve();
            return Plotly.relayout(plot.div, update);
        }
        // With the time series folded away, each analysis fits its own pane,
        // with its own axis conventions. Heatmap has no vertical fit (fixed
        // categorical Y), so its 'y' path is a no-op and the button is hidden.
        if (plot.mode === 'fft') return this._autoScaleFftAxis(plot, axis);
        if (plot.mode === 'histogram') return this._autoScaleHistogramAxis(plot, axis);
        if (plot.mode === 'heatmap') return this._autoScaleHeatmapAxis(plot, axis);
        if (plot.mode === 'temporal-profile') return this._autoScaleTemporalProfileAxis(plot, axis);
        if (plot.mode === 'integral') return this._autoScaleIntegralAxis(plot, axis);
        if (plot.mode === 'curve-fit') return this._autoScaleCurveFitAxis(plot, axis);
        if (plot.mode === 'trend') return this._autoScaleTrendAxis(plot, axis);
        if (plot.mode === 'correlation') return this._autoScaleCorrelationAxis(plot, axis);
        return Promise.resolve();
    }

    /**
     * Sets one axis of a plot to [min, max] in its own units, as a drag of
     * that axis does: 'y' or 'y2' of a time series (not stacked), 'x' or 'y'
     * of a 2D plot. On a log axis the values are the data's (Plotly's are
     * their log10). The relayout reaches _onRelayout as a drag's does and
     * makes a step Ctrl+Z goes back from (src/ai/commands.js, set_view).
     * Resolves to true, or to why not: 'no_axis' | 'log_needs_positive' |
     * 'category'. `div`: another chart of the panel (an analysis' own pane).
     */
    async _setPlotAxisRange(panelId, axis, range, { div = null } = {}) {
        const chart = div || this.plots.get(panelId)?.div;
        const name = axis === 'y2' ? 'yaxis2' : axis === 'x' ? 'xaxis' : 'yaxis';
        const full = chart?._fullLayout?.[name];
        if (!full) return 'no_axis';
        if (full.type === 'category') return 'category';
        let [a, b] = range[0] <= range[1] ? range : [range[1], range[0]];
        if (full.type === 'log') {
            if (!(a > 0 && b > 0)) return 'log_needs_positive';
            a = Math.log10(a);
            b = Math.log10(b);
        }
        await Plotly.relayout(chart, { [`${name}.range`]: [a, b], [`${name}.autorange`]: false });
        return true;
    }

    /** An axis' range as _setPlotAxisRange takes it, or null. */
    _plotAxisRange(plot, axis) {
        const name = axis === 'y2' ? 'yaxis2' : axis === 'x' ? 'xaxis' : 'yaxis';
        const full = plot?.div?._fullLayout?.[name];
        const range = full?.range;
        if (!Array.isArray(range) || range.length !== 2) return null;
        const values = range.map(Number);
        if (!values.every(Number.isFinite)) return null;
        return full.type === 'log' ? values.map(v => 10 ** v) : values;
    }

    /**
     * Zooms a time-series panel's x axis as a drag-zoom does: `range` is
     * [x1, x2] on the axis (seconds, rows, or ms on a calendar axis), or null
     * for the whole extent, as the autoscale button does. The relayout reaches
     * _onRelayout as the user's does (the Y re-fit, the axis sync, a lazy
     * file's detail) and makes a step Ctrl+Z goes back from. The AI layer
     * calls it (src/ai/commands.js, set_x_range). Resolves to whether it
     * applied.
     */
    async _setTimeseriesXRange(panelId, range) {
        const plot = this.plots.get(panelId);
        if (!plot?.div || plot.mode !== 'timeseries') return false;
        if (!range) {
            await this._autoScalePlot(panelId, plot);
            // A lazy file's overview is a sample of its rows and may stop
            // short of its ends, so the autoscale does too: the whole signal
            // reaches the file's own first and last rows (_lazyTimeExtent).
            const lazy = [...new Set((plot.traces || []).map(t => t.fileId))]
                .map(fileId => this.files.get(fileId)?.data?._duckdb ? this._lazyTimeExtent(fileId) : null)
                .filter(Boolean);
            if (!lazy.length || !plot.div) return true;
            const shown = (plot.div._fullLayout?.xaxis?.range || []).map(v => this._coerceAxisValue(v));
            const ends = [...lazy.flatMap(extent => [Number(extent[0]), Number(extent[1])]), ...shown].filter(Number.isFinite);
            if (!ends.length) return true;
            range = [Math.min(...ends), Math.max(...ends)];
        }
        const [a, b] = range[0] <= range[1] ? range : [range[1], range[0]];
        const fileId = this._primaryTimeFileId?.(plot) || plot.traces?.[0]?.fileId || null;
        const values = fileId
            ? [this._plotlyTimeValue(fileId, a, this._getTimeVar(fileId)), this._plotlyTimeValue(fileId, b, this._getTimeVar(fileId))]
            : [a, b];
        await Plotly.relayout(plot.div, { 'xaxis.range': values, 'xaxis.autorange': false });
        return true;
    }

    _autoScalePlot(panelId, plot = this.plots.get(panelId)) {
        if (!plot?.div) return Promise.resolve();

        // As for the per-axis buttons: while the time series is on screen this
        // is its button, and the analysis' pane has its own in its corner.
        const fitPlan = this._analysisFitPlan?.(plot);
        if (fitPlan?.toolbarOwnsMain && fitPlan.entry?.mainFit) {
            return Promise.resolve(fitPlan.entry.mainFit({ pm: this, panelId, plot }, 'all'));
        }
        if (fitPlan?.toolbarOwnsMain) return Promise.resolve(this._autoScalePlotTimeOnly(plot));

        if (plot.mode === 'fft') {
            return this._autoScaleFftPanel(panelId, plot);
        }

        if (plot.mode === 'histogram') {
            return this._autoScaleHistogramPanel(panelId, plot);
        }

        if (plot.mode === 'heatmap') {
            return this._autoScaleHeatmapPanel(panelId, plot);
        }

        if (plot.mode === 'temporal-profile') {
            return this._autoScaleTemporalProfilePanel(panelId, plot);
        }

        if (plot.mode === 'integral') {
            return this._autoScaleIntegralPanel(panelId, plot);
        }

        if (plot.mode === 'curve-fit') {
            return this._autoScaleCurveFitPanel(panelId, plot);
        }

        if (plot.mode === 'trend') {
            return this._autoScaleTrendPanel(panelId, plot);
        }

        if (plot.mode === 'correlation') {
            this._autoScaleCorrelationTime(plot);
            // Results pane: restore the fixed r range and the reversed pair order
            // (P1 on top). Plain autorange would flip P1..Pn vertically.
            if (plot.correlationDiv) Plotly.relayout(plot.correlationDiv, { 'xaxis.range': [-1, 1], 'yaxis.autorange': 'reversed' });
            return Promise.resolve();
        }

        if (plot.mode === 'timeseries') {
            const visibleTraces = plot.traces.filter(t => this._isVisible(t));
            if (!visibleTraces.length) {
                // Nothing on screen, nothing to scale to — and above all,
                // nothing to ask Plotly for. Asking for autorange here put the
                // app in a conversation with itself: the relayout it caused
                // carries `autorange: true`, which is exactly how a reader
                // asks for an autoscale, so the answer was another autoscale,
                // for as long as the tab lived (#167). The axes keep what they
                // were showing, which is what the reader is looking at anyway.
                return Promise.resolve();
            }

            const xArrays = [];
            const yArrays = [];
            const y2Arrays = [];
            const traceSeries = [];
            const traceSeriesY2 = [];
            for (const t of visibleTraces) {
                const d = this.files.get(t.fileId)?.data;
                const v = d?.variables?.[t.varName];
                if (!d || !v) continue;
                const x = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
                const y = this._getTransformedVariableData(t.fileId, t.varName);
                xArrays.push(x);
                if (this._traceYAxis(t, plot) === 'y2') {
                    traceSeriesY2.push({ x, y });
                    y2Arrays.push(y);
                } else {
                    traceSeries.push({ x, y });
                    yArrays.push(y);
                }
            }

            const xExtent = this._finiteExtent(xArrays);
            const yExtent = this._timeseriesYExtentForSeries(plot, traceSeries, yArrays);
            const y2Extent = plot.timeseriesY2Enabled
                ? this._timeseriesYExtentForSeries({ ...plot, timeseriesStacked: false }, traceSeriesY2, y2Arrays, null, 'y2')
                : null;
            const update = {};
            if (xExtent) {
                const primaryFileId = visibleTraces[0]?.fileId;
                const timeVar = this._getTimeVar(primaryFileId);
                const isCalendarAxis = this._timeDisplayModeForVar(primaryFileId, timeVar) === 'calendar';
                const xRange = this._exactRange(xExtent.min, xExtent.max);
                update['xaxis.range'] = isCalendarAxis ? this._plotlyTimeArray(primaryFileId, xRange, timeVar) : xRange;
                update['xaxis.autorange'] = false;
            }
            // No finite time to fit — every value NaN, say. The axis keeps what
            // it shows: asking Plotly for autorange is how the app ends up
            // answering its own relayout for ever (#167), and the y axis below
            // has been avoiding a cousin of that since before it had a number.
            if (yExtent) update['yaxis.range'] = this._padAxisRange(yExtent, this._axisIsLog(plot, 'y'));
            else {
                // Plotly can loop indefinitely while autoranging an all-NaN
                // trace. An explicit empty range is safe and deterministic.
                // (On a log axis the same numbers are 0.1 to 10.)
                update['yaxis.range'] = [-1, 1];
                update['yaxis.autorange'] = false;
            }
            if (this._timeseriesY2Drawn(plot)) {
                if (y2Extent) {
                    update['yaxis2.range'] = this._padAxisRange(y2Extent, this._axisIsLog(plot, 'y2'));
                    update['yaxis2.autorange'] = false;
                } else {
                    update['yaxis2.range'] = [-1, 1];
                    update['yaxis2.autorange'] = false;
                }
            }
            const tickRange = xExtent ? [xExtent.min, xExtent.max] : null;
            return Plotly.relayout(plot.div, update)
                .then(() => this._refreshElapsedDateTimeAxisTicks(plot, tickRange));
        }

        if (plot.mode === 'phase2d') {
            const visibleTraces = plot.phaseTraces.filter(pt => this._isVisible(pt));
            if (!visibleTraces.length) {
                return Plotly.relayout(plot.div, { 'xaxis.autorange': true, 'yaxis.autorange': true });
            }

            const xArrays = [];
            const yArrays = [];
            for (const pt of visibleTraces) {
                const visual = this._phaseVisualDataForTrace(plot, pt);
                if (!visual) continue;
                xArrays.push(visual.x);
                yArrays.push(visual.y);
            }

            const xLog = this._axisIsLog(plot, 'x');
            const yLog = this._axisIsLog(plot, 'y');
            const xExtent = this._extentInAxisUnits(this._finiteExtent(xArrays, { positive: xLog }), xLog);
            const yExtent = this._extentInAxisUnits(this._finiteExtent(yArrays, { positive: yLog }), yLog);
            const update = {};
            if (xExtent) {
                update['xaxis.range'] = this._padAxisRange(xExtent, xLog);
                update['xaxis.autorange'] = false;
            }
            else update['xaxis.autorange'] = true;
            if (yExtent) {
                update['yaxis.range'] = this._padAxisRange(yExtent, yLog);
                update['yaxis.autorange'] = false;
            }
            else update['yaxis.autorange'] = true;
            return Plotly.relayout(plot.div, update);
        }

        if (this._is3D(plot.mode)) {
            const layout = this._buildPhase3DLayout(plot, plot.mode === 'phase2dt');
            const update = {
                'scene.xaxis.range': layout.scene.xaxis.range,
                'scene.yaxis.range': layout.scene.yaxis.range,
                'scene.zaxis.range': layout.scene.zaxis.range,
            };
            if (plot.mode === 'phase2dt') {
                Object.assign(update, this._timeAxisRelayoutUpdate(layout.scene.xaxis, 'scene.xaxis'));
            }
            Object.assign(update, this._sceneViewUpdate3D(plot, this._homeCamera3D(plot)));
            return Plotly.relayout(plot.div, update).then(() => this._updateCameraOverlay(plot));
        }

        if (plot.mode === 'state-anim') {
            const dim = plot.stateAnimDim || 2;
            if (dim >= 3) {
                this._stateAnimResetView(plot);
                return Promise.resolve();
            }

            const xName = plot.stateSlots?.x?.[0];
            const yName = plot.stateSlots?.x?.[1];
            const fileId = plot.stateSlots?.fileId;
            const d = this.files.get(fileId)?.data;
            if (!d?.variables?.[xName] || !d?.variables?.[yName]) {
                return Plotly.relayout(plot.div, { 'xaxis.autorange': true, 'yaxis.autorange': true });
            }

            const xExtent = this._finiteExtent([this._getTransformedVariableData(fileId, xName)]);
            const yExtent = this._finiteExtent([this._getTransformedVariableData(fileId, yName)]);
            const update = {};
            if (xExtent) update['xaxis.range'] = this._padRange(xExtent.min, xExtent.max);
            else update['xaxis.autorange'] = true;
            if (yExtent) update['yaxis.range'] = this._padRange(yExtent.min, yExtent.max);
            else update['yaxis.autorange'] = true;
            return Plotly.relayout(plot.div, update);
        }

        return Promise.resolve();
    }

    _rebuildPanel(panelId, options = {}) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!panelEl) return;
        const captured = options.restoreView || (options.preserveView ? this._capturePlotView(plot) : null);
        // A signal taken off: the time axis keeps its zoom, Y fits what is left
        // (the one removed may have been the only one that needed the room).
        const restoreView = captured && options.refitY ? { ...captured, yRange: null, y2Range: null } : captured;
        this._destroyChart(panelId);
        if (restoreView) plot._pendingViewRestore = restoreView;
        plot.markerTraceIdx = null;
        if (this._hasContent(plot)) {
            if (plot.mode === 'state-anim') {
                this._createStateAnimChart(panelId, panelEl);
            } else {
                this._createChart(panelId, panelEl);
            }
        } else {
            document.body.classList.remove('cursor-dragging', 'cursor-box-dragging');
            if (plot.mode === 'timeseries' || plot.mode === 'fft') {
                plot.cursors = this._defaultCursors();
                plot.cursorsSpectrum = this._defaultCursors();
            }
            const ph = panelEl.querySelector('.layout-panel-placeholder');
            if (ph) { ph.style.display = ''; ph.classList.remove('drag-over'); }
            this._setPendingOverlay(panelId, panelEl, false);
            this._hideCursorBox(panelEl);
            this._updatePlaceholder(panelId, panelEl);
            this._refreshActionBtns(panelId);
        }
    }

    _relayoutLegendAll() {
        const { gridColor, legendBg } = this._colors();
        const legend = this._legendConfig(legendBg, gridColor);
        for (const [, plot] of this.plots) {
            if (!plot.div) continue;
            const update = {
                legend,
                showlegend: this.legendPosition !== 'hidden',
            };
            if (plot.mode === 'timeseries') {
                update.margin = this._marginConfig();
                update.margin.b += 6;
                if (this._stateBandTraces?.(plot)?.length) update.margin.b += STATE_BAND_LEGEND_PX;
            }
            else if (plot.mode === 'phase2d') update.margin = { l: 60, r: 15, t: this.legendPosition === 'above' ? 50 : 10, b: 50 };
            Plotly.relayout(plot.div, update);
            if (plot.fftDiv) Plotly.relayout(plot.fftDiv, update);
            if (plot.histogramDiv) Plotly.relayout(plot.histogramDiv, update);
            if (plot.heatmapDiv) Plotly.relayout(plot.heatmapDiv, { ...update, showlegend: false });
            if (plot.temporalProfileDiv) Plotly.relayout(plot.temporalProfileDiv, update);
            if (plot.integralDiv) Plotly.relayout(plot.integralDiv, { ...update, showlegend: false });
            if (plot.integralPieDiv) Plotly.relayout(plot.integralPieDiv, { ...update, showlegend: false });
        }
    }

    // `options` are each panel's (`preserveView: true` for a rebuild that only
    // changes how something is labelled: the zoom the user is reading must not
    // be thrown away by a checkbox).
    _rebuildAllPanels(options = {}) {
        for (const [id] of this.plots) this._rebuildPanel(id, options);
    }

    _makeState() {
        return {
            div: null, mode: 'timeseries',
            dashboardEl: null,
            dashboard: this._defaultDashboardState?.() || null,
            traces: [],                                    // timeseries: [{varName, color}]
            phaseTraces: [],                               // phase: [{x, y, z, color}] — completed traces
            phasePending: { x: null, y: null, z: null, fileId: null },  // phase trace being built
            projection: 'orthographic',                    // 3D camera projection
            markerTraceIdx: null,                          // index of the hover-marker trace in plot.div.data
            timeseriesStacked: false,
            timeseriesY2Enabled: false,
            timeseriesYLog: false,
            timeseriesY2Log: false,
            phase2dXLog: false,
            phase2dYLog: false,
            showNaN: false,
            showGaps: false,
            showSamples: false,
            showRepeated: false,
            equalAspect2D: false,
            resizeObserver: null,
            fftDiv: null,
            fftContainer: null,
            fft: this._defaultFftState?.() || null,
            histogramDiv: null,
            histogramContainer: null,
            histogram: this._defaultHistogramState?.() || null,
            heatmapDiv: null,
            heatmapContainer: null,
            heatmap: this._defaultHeatmapState?.() || null,
            temporalProfileDiv: null,
            temporalProfileContainer: null,
            temporalProfile: this._defaultTemporalProfileState?.() || null,
            integralDiv: null,
            integralPieDiv: null,
            integralContainer: null,
            integral: this._defaultIntegralState?.() || null,
            curveFitResidualDiv: null,
            curveFitContainer: null,
            curveFit: this._defaultCurveFitState?.() || null,
            trendTableEl: null,
            trendContainer: null,
            trendOptionsEl: null,
            trend: this._defaultTrendState?.() || null,
            correlationDiv: null,
            correlationContainer: null,
            correlation: this._defaultCorrelationState?.() || null,
            // Listening state belongs to the panel; the player itself is one
            // for the whole app (src/plots/methods/audio-methods.js).
            audio: this._defaultAudioState?.() || null,
            // state-anim mode
            stateSlots:   { x: [], dx: [], fileId: null }, // x: [varName,...], dx: [derName,...]
            stateAnimDim: 2,
            stateConfig:  { showFullTrace: true, showTrace: true, showArrowX: true, showArrowDx: true, normalizeDx: true, dynamicZoom: false },
            showCameraOverlay: false,
            cameraOverlayEl: null,
            homeCamera: null,
            animFrame:    0,                               // current time index
            animPlaying:  false,
            animSpeed:    1,
            animRAF:      null,
            autoPlayOnRender: false,
            liveView: this._defaultLiveViewPolicy('timeseries'),
        };
    }

    _defaultLiveViewPolicy(mode = 'timeseries') {
        if (mode === 'timeseries') {
            return { ...this.liveViewDefaults.timeseries };
        }
        return { ...this.liveViewDefaults.phase };
    }

    _normalizeLiveViewPolicy(plot) {
        if (!plot) return this._defaultLiveViewPolicy();
        const current = plot.liveView || {};
        if (plot.mode === 'timeseries') {
            const xMode = ['autoscale', 'sliding', 'pin-start', 'keep'].includes(current.xMode)
                ? current.xMode
                : 'pin-start';
            const yMode = ['autoscale', 'expand', 'keep'].includes(current.yMode)
                ? current.yMode
                : 'expand';
            const windowSeconds = Number.isFinite(Number(current.windowSeconds)) && Number(current.windowSeconds) > 0
                ? Number(current.windowSeconds)
                : 60;
            return { xMode, yMode, windowSeconds };
        }
        return {
            viewMode: current.viewMode === 'autoscale' ? 'autoscale' : 'keep',
        };
    }

    setLiveViewPolicy(panelId, patch = {}) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        plot.liveView = { ...this._normalizeLiveViewPolicy(plot), ...patch };
        this._refreshActionBtns(panelId);
    }

    setGlobalLiveViewPolicy(mode, patch = {}, options = {}) {
        const key = mode === 'timeseries' ? 'timeseries' : 'phase';
        const base = key === 'timeseries'
            ? this._normalizeLiveViewPolicy({ mode: 'timeseries', liveView: this.liveViewDefaults.timeseries })
            : this._normalizeLiveViewPolicy({ mode: 'phase2d', liveView: this.liveViewDefaults.phase });
        this.liveViewDefaults[key] = { ...(this.liveViewDefaults[key] || {}), ...base, ...patch };
        for (const [, plot] of this.plots) {
            if (key === 'timeseries' && plot.mode !== 'timeseries') continue;
            if (key === 'phase' && plot.mode === 'timeseries') continue;
            if (plot.mode === 'state-anim') continue;
            plot.liveView = { ...(plot.liveView || {}), ...this._normalizeLiveViewPolicy(plot), ...patch };
        }
        // The plots of the tabs off screen take the same choice.
        if (Object.keys(patch).length) this.onApplyToAllPlots?.({ liveView: { family: key, patch: { ...patch } } });
        if (options.applyNow) this._applyLiveViewPolicyToCurrentPlots(key);
    }

    _applyLiveViewPolicyToCurrentPlots(key) {
        for (const [panelId, plot] of this.plots) {
            if (!plot?.div) continue;
            if (key === 'timeseries') {
                if (plot.mode !== 'timeseries') continue;
                const captured = this._capturePlotView(plot);
                if (!captured) continue;
                const view = this._timeseriesLiveAppendView(plot, this._primaryTimeFileId(plot) || this.activeFileId, captured, this._normalizeLiveViewPolicy(plot));
                this._applyLiveViewRelayout(plot, view);
            } else {
                // FFT panels keep their own view; the phase autoscale policy
                // must not reset their time plot or spectrum.
                if (plot.mode === 'timeseries' || plot.mode === 'state-anim' || plot.mode === 'fft') continue;
                const policy = this._normalizeLiveViewPolicy(plot);
                if (policy.viewMode === 'autoscale') this._autoScalePlot(panelId, plot);
            }
        }
    }

    _applyLiveViewRelayout(plot, view) {
        if (!plot?.div || !view || view.mode !== '2d') return Promise.resolve();
        const update = {};
        if (view.xRange) {
            update['xaxis.range'] = view.xRange;
            update['xaxis.autorange'] = false;
        } else {
            update['xaxis.autorange'] = true;
        }
        if (view.yRange) {
            update['yaxis.range'] = view.yRange;
            update['yaxis.autorange'] = false;
        } else {
            update['yaxis.autorange'] = true;
        }
        if (view.y2Range && this._timeseriesY2Drawn(plot)) {
            update['yaxis2.range'] = view.y2Range;
            update['yaxis2.autorange'] = false;
        }
        return Plotly.relayout(plot.div, update).then(() => this._refreshPanelDomOverlays(plot));
    }

    useCurrentZoomForLiveWindow(panelId) {
        const plot = this.plots.get(panelId);
        const view = this._capturePlotView(plot);
        if (!plot || plot.mode !== 'timeseries' || !view?.xRange) return;
        const start = this._coerceAxisValue(view.xRange[0]);
        const end = this._coerceAxisValue(view.xRange[1]);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
        const axis = plot.div?._fullLayout?.xaxis;
        const divisor = axis?.type === 'date' ? 1000 : 1;
        plot.liveView = {
            ...this._normalizeLiveViewPolicy(plot),
            xMode: 'sliding',
            windowSeconds: Math.max((end - start) / divisor, 1e-9),
        };
        this._refreshActionBtns(panelId);
    }

    _liveAppendRestoreView(plot, fileId, captured, previousData, newData) {
        if (!plot || !captured) return null;
        const policy = this._normalizeLiveViewPolicy(plot);
        if (plot.mode === 'timeseries') {
            return this._timeseriesLiveAppendView(plot, fileId, captured, policy);
        }
        if (plot.mode === 'phase2d') {
            return policy.viewMode === 'autoscale' ? null : captured;
        }
        return captured;
    }

    // A Live Update poll on a time-series panel: the chart stays, only its data
    // and its view move, in one Plotly.update — what a pan does, not what
    // opening the panel does. Rebuilding every panel on every poll (purge,
    // newPlot, restore the view, then the zoom restyle on top) blocked the
    // page for most of a second with six panels on a 20k-row recording, and
    // dropped whatever the user was doing on a chart (a hover, a drag) every
    // two seconds. Plotly.update fires no plotly_relayout, so the move is not
    // an axis-sync source for the other panels (each is updated on its own
    // here) nor a Ctrl+Z step; the view-history baseline is reset as a
    // rebuild does. Returns false, and the caller rebuilds, wherever the
    // in-place path cannot draw exactly what a rebuild would.
    _liveAppendUpdateInPlace(panelId, plot, view) {
        if (plot?.mode !== 'timeseries' || view?.mode !== '2d') return false;
        const div = plot.div;
        if (!div?._fullLayout || !div.isConnected) return false;
        if (plot._eagerInitialDetailDeferred || plot._eagerInitialDetailReady) return false;
        if (!plot.traces.length || (div.data?.length || 0) < plot.traces.length) return false;
        if (plot.traces.some(t => this.files.get(t.fileId)?.data?._duckdb)) return false;
        // A trace switches to WebGL past GL_POINT_THRESHOLD drawn points, and a
        // restyle cannot change a trace's type. Every downsampling limit stays
        // far under it; with no limit, or a GL trace already there, rebuild.
        const limit = this.timeseriesVisualMaxPoints;
        if (!(limit > 0) || limit * 4 >= PlotManager.GL_POINT_THRESHOLD) return false;
        if (div.data.some(trace => trace?.type === 'scattergl')) return false;

        let buildRange = view.xRange;
        if (!buildRange) {
            // X on autoscale: draw the whole series, and let Plotly fit it.
            let min = Infinity;
            let max = -Infinity;
            for (const t of plot.traces) {
                const x = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
                const extent = this._finiteExtent([[x?.[0], x?.[x.length - 1]]]);
                if (!extent) continue;
                min = Math.min(min, extent.min);
                max = Math.max(max, extent.max);
            }
            if (!(max > min)) return false;
            const primaryFileId = plot.traces[0].fileId;
            buildRange = this._plotlyTimeArray(primaryFileId, [min, max], this._getTimeVar(primaryFileId));
        }
        const layoutUpdate = {};
        const setAxis = (axis, range) => {
            if (range) {
                layoutUpdate[`${axis}.range`] = range;
                layoutUpdate[`${axis}.autorange`] = false;
            } else {
                layoutUpdate[`${axis}.autorange`] = true;
            }
        };
        setAxis('xaxis', view.xRange);
        setAxis('yaxis', view.yRange);
        if (this._timeseriesY2Drawn(plot)) setAxis('yaxis2', view.y2Range);

        const drawn = this._refreshTimeseriesVisuals(panelId, plot, buildRange, { layoutUpdate });
        Promise.resolve(drawn).then(() => {
            if (this.plots.get(panelId) !== plot || plot.div !== div) return;
            this._refreshPanelDomOverlays(plot);
            this._refreshActionBtns(panelId);
            plot._viewCurrent = null;
            this._markViewHistoryDirty?.(panelId);
        }).catch(err => console.warn('Live update redraw failed.', err));
        return true;
    }

    _timeseriesLiveAppendView(plot, fileId, captured, policy) {
        const visibleTraces = plot.traces.filter(t => this._isVisible(t) && !this._isStateBandTrace?.(t));
        if (!visibleTraces.length) return captured;

        const traceSeries = [];
        const traceSeriesY2 = [];
        const xArrays = [];
        const yArrays = [];
        const y2Arrays = [];
        for (const trace of visibleTraces) {
            const data = this.files.get(trace.fileId)?.data;
            const variable = data?.variables?.[trace.varName];
            if (!variable) continue;
            const x = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
            const y = this._getTransformedVariableData(trace.fileId, trace.varName);
            xArrays.push(x);
            if (this._traceYAxis(trace, plot) === 'y2') {
                traceSeriesY2.push({ x, y });
                y2Arrays.push(y);
            } else {
                traceSeries.push({ x, y });
                yArrays.push(y);
            }
        }

        const xExtent = this._finiteExtent(xArrays);
        const nextView = { ...captured };
        const primaryFileId = visibleTraces[0]?.fileId || fileId;
        const timeVar = this._getTimeVar(primaryFileId);
        const isCalendarAxis = this._timeDisplayModeForVar(primaryFileId, timeVar) === 'calendar';
        const formatX = range => isCalendarAxis ? this._plotlyTimeArray(primaryFileId, range, timeVar) : range;

        if (policy.xMode === 'autoscale') {
            nextView.xRange = null;
        } else if (xExtent) {
            const end = xExtent.max;
            if (policy.xMode === 'sliding') {
                const seconds = Number(policy.windowSeconds) || 60;
                const width = isCalendarAxis ? seconds * 1000 : seconds;
                nextView.xRange = formatX([end - width, end]);
            } else if (policy.xMode === 'pin-start') {
                const capturedStart = this._coerceAxisValue(captured.xRange?.[0]);
                const start = Number.isFinite(capturedStart) ? capturedStart : xExtent.min;
                nextView.xRange = formatX([start, end]);
            } else {
                nextView.xRange = captured.xRange;
            }
        }

        if (policy.yMode === 'autoscale') {
            nextView.yRange = null;
            if (plot.timeseriesY2Enabled) nextView.y2Range = null;
        } else if (policy.yMode === 'expand') {
            const yExtent = nextView.xRange
                ? this._timeseriesYExtentForSeries(plot, traceSeries, yArrays, nextView.xRange)
                : this._timeseriesYExtentForSeries(plot, traceSeries, yArrays);
            const y2Extent = plot.timeseriesY2Enabled
                ? this._timeseriesYExtentForSeries({ ...plot, timeseriesStacked: false }, traceSeriesY2, y2Arrays, nextView.xRange || null, 'y2')
                : null;
            nextView.yRange = this._liveExpandedYRange(plot, captured.yRange, yExtent, 'y');
            if (plot.timeseriesY2Enabled) {
                nextView.y2Range = this._liveExpandedYRange(plot, captured.y2Range, y2Extent, 'y2');
            }
            // A lazy file holds only a thinned overview in memory: a peak that
            // fell between its samples is missing from the extent above, yet
            // the viewport detail DuckDB sends next draws it. Expand once more
            // from what is drawn, when that detail arrives.
            if (visibleTraces.some(t => this.files.get(t.fileId)?.data?._duckdb)) {
                plot._liveExpandYAfterDetail = true;
            }
        } else {
            nextView.yRange = captured.yRange;
            if (plot.timeseriesY2Enabled) nextView.y2Range = captured.y2Range;
        }

        return nextView;
    }

    /**
     * Live "Expand if needed": the range only grows, on the side the new data
     * crosses, with the same headroom an added trace gets, so a rising signal
     * is not drawn along the frame. `extent` is in axis units.
     */
    _liveExpandedYRange(plot, currentRange, extent, axis = 'y') {
        if (!extent) return currentRange;
        const isLog = this._axisIsLog(plot, axis);
        if (!currentRange?.map(Number).every(Number.isFinite)) return this._padAxisRange(extent, isLog);
        const expanded = expandedAxisRangeForExtent(currentRange, extent);
        if (!expanded) return currentRange;
        return Number(expanded[0]) === Number(expanded[1]) ? this._padAxisRange(extent, isLog) : expanded;
    }

    /**
     * The lazy half of live "Expand if needed" (see _timeseriesLiveAppendView):
     * grows Y and Y2 to the values drawn in the current X window, once the
     * viewport detail is on screen. Never shrinks them.
     */
    _expandTimeseriesYToDrawnData(plot) {
        const fl = plot?.div?._fullLayout;
        if (!fl || plot.mode !== 'timeseries') return Promise.resolve();
        const series = [];
        const yArrays = [];
        const seriesY2 = [];
        const y2Arrays = [];
        plot.traces.forEach((t, index) => {
            if (!this._isVisible(t)) return;
            if (!this.files.get(t.fileId)?.data?.variables?.[t.varName]) return;
            if (this._isStateBandTrace?.(t)) return;
            const drawn = this._drawnLazySeries(plot, t, index);
            const x = drawn?.x ?? this._getTransformedTimeDataForVariable(t.fileId, t.varName);
            const y = drawn?.y ?? this._getTransformedVariableData(t.fileId, t.varName);
            if (this._traceYAxis(t, plot) === 'y2') { seriesY2.push({ x, y }); y2Arrays.push(y); }
            else { series.push({ x, y }); yArrays.push(y); }
        });
        const xRange = Array.isArray(fl.xaxis?.range) ? fl.xaxis.range : null;
        const update = {};
        const yRange = fl.yaxis?.range;
        const nextY = this._liveExpandedYRange(plot, yRange, this._timeseriesYExtentForSeries(plot, series, yArrays, xRange), 'y');
        if (nextY && nextY !== yRange) {
            update['yaxis.range'] = nextY;
            update['yaxis.autorange'] = false;
        }
        if (plot.timeseriesY2Enabled && fl.yaxis2) {
            const y2Range = fl.yaxis2.range;
            const y2Extent = this._timeseriesYExtentForSeries({ ...plot, timeseriesStacked: false }, seriesY2, y2Arrays, xRange, 'y2');
            const nextY2 = this._liveExpandedYRange(plot, y2Range, y2Extent, 'y2');
            if (nextY2 && nextY2 !== y2Range) {
                update['yaxis2.range'] = nextY2;
                update['yaxis2.autorange'] = false;
            }
        }
        if (!Object.keys(update).length) return Promise.resolve();
        return Plotly.relayout(plot.div, update);
    }

    _finiteYExtentInXRange(series, xRange, options = {}) {
        const positive = !!options.positive;
        const a = this._coerceAxisValue(xRange?.[0]);
        const b = this._coerceAxisValue(xRange?.[1]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
        const minX = Math.min(a, b);
        const maxX = Math.max(a, b);
        let min = Infinity;
        let max = -Infinity;
        for (const item of series || []) {
            const x = item?.x || [];
            const y = item?.y || [];
            const count = Math.min(x.length, y.length);
            // A typed time axis in order (nearly every one): the samples in the
            // window are one run, found by binary search, and its extent comes
            // from the block index — the same numbers as the test per sample
            // below, which read every sample of the record for a Fit Y.
            if (ArrayBuffer.isView(y) && isSortedFiniteAxis(x)) {
                const lo = sortedLowerBound(x, minX, count);
                const hi = sortedUpperBound(x, maxX, count);
                const own = positive ? scanFiniteExtent(y.subarray(lo, hi), true) : finiteRangeExtent(y, lo, hi);
                if (own.min < min) min = own.min;
                if (own.max > max) max = own.max;
                continue;
            }
            for (let i = 0; i < count; i++) {
                const xv = this._coerceAxisValue(x[i]);
                if (!Number.isFinite(xv) || xv < minX || xv > maxX) continue;
                const yv = Number(y[i]);
                if (!Number.isFinite(yv)) continue;
                if (positive && !(yv > 0)) continue;
                if (yv < min) min = yv;
                if (yv > max) max = yv;
            }
        }
        return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
    }

    _getTimeVar(fileId = this.activeFileId) {
        const d = fileId ? this.files.get(fileId)?.data : null;
        if (!d) return null;
        return Object.values(d.variables).find(v => v.kind === 'abscissa') || null;
    }

    /**
     * Compute a range [min, max] that covers every finite value in `arrays` AND includes 0,
     * with a symmetric relative `pad` on each side. Used for 3D scene axes so the
     * origin-anchored axis lines can be drawn without triggering Plotly autorange expansion.
     *
     * If the positive side is too small (e.g. all-negative data like [-20, 0]), the upper
     * bound is extended so the positive side is at least `minPositiveFrac` of the negative
     * extent. Without this, the +axis line would be constrained to the tiny padding region
     * and would force the other two lines to match that length — visibly tiny.
     */
    _rangeIncluding0(arrays, pad = 0.05, minPositiveFrac = 0.3) {
        let lo = Infinity, hi = -Infinity;
        for (const arr of arrays) {
            if (!arr) continue;
            for (const v of arr) {
                if (Number.isFinite(v)) {
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
            }
        }
        if (!Number.isFinite(lo)) { lo = -1; hi = 1; }
        lo = Math.min(lo, 0);
        hi = Math.max(hi, 0);
        // Guarantee the +axis line has meaningful room to draw.
        if (lo < 0) hi = Math.max(hi, -lo * minPositiveFrac);
        const span = Math.max(hi - lo, 1e-12);
        return [lo - pad * span, hi + pad * span];
    }

    _capturePlotView(plot, options = {}) {
        if (!plot?.div?._fullLayout) return null;
        const fl = plot.div._fullLayout;
        const axisRange = (axis) => {
            if (!Array.isArray(axis?.range)) return null;
            if (options.manualRangesOnly && axis.autorange !== false) return null;
            return [...axis.range];
        };
        const manualAxisRange = (axis) => axis?.autorange === false && Array.isArray(axis.range)
            ? [...axis.range]
            : null;
        if (this._is3D(plot.mode) || this._isStateAnim3D(plot)) {
            const scene = fl.scene;
            if (!scene) return null;
            return {
                mode: '3d',
                camera: scene.camera ? JSON.parse(JSON.stringify(scene.camera)) : null,
                // An orthographic zoom is the aspect ratio, not the camera.
                aspect: sceneZoomAspect(scene),
                xRange: axisRange(scene.xaxis),
                yRange: axisRange(scene.yaxis),
                zRange: axisRange(scene.zaxis),
            };
        }

        const view = {
            mode: '2d',
            xRange: axisRange(fl.xaxis),
            yRange: axisRange(fl.yaxis),
            y2Range: axisRange(fl.yaxis2),
        };
        // FFT panels have a second plot: keep the spectrum's manual zoom
        // across rebuilds (live update, transforms) too.
        if (plot.mode === 'fft') {
            const sfl = plot.fftDiv?._fullLayout;
            view.fftSpectrum = {
                xRange: manualAxisRange(sfl?.xaxis),
                yRange: manualAxisRange(sfl?.yaxis),
            };
        } else if (plot.mode === 'histogram') {
            const hfl = plot.histogramDiv?._fullLayout;
            view.histogramBars = {
                xRange: manualAxisRange(hfl?.xaxis),
                yRange: manualAxisRange(hfl?.yaxis),
            };
        } else if (plot.mode === 'heatmap') {
            const hfl = plot.heatmapDiv?._fullLayout;
            view.heatmapCalendar = {
                xRange: manualAxisRange(hfl?.xaxis),
                yRange: manualAxisRange(hfl?.yaxis),
            };
        } else if (plot.mode === 'temporal-profile') {
            const pfl = plot.temporalProfileDiv?._fullLayout;
            view.temporalProfileView = {
                xRange: manualAxisRange(pfl?.xaxis),
                yRange: manualAxisRange(pfl?.yaxis),
            };
        } else if (plot.mode === 'integral') {
            const ifl = plot.integralDiv?._fullLayout;
            view.integralView = {
                xRange: manualAxisRange(ifl?.xaxis),
                yRange: manualAxisRange(ifl?.yaxis),
            };
        } else if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled) {
            const tfl = plot.phase2dFitTimeDiv?._fullLayout;
            view.phase2dFitTime = {
                xRange: axisRange(tfl?.xaxis),
                yRange: axisRange(tfl?.yaxis),
            };
        }
        return view;
    }

    _timeShiftForMode(transform, mode) {
        const value = transform?.timeShift;
        if (value === '' || value === null || value === undefined) return 0;
        if (mode === 'calendar') return this._parseDurationMs(value);
        if (mode === 'elapsedDateTime') {
            const numeric = Number(value);
            return Number.isFinite(numeric) ? numeric : this._parseDurationMs(value) / 1000;
        }
        const numeric = Number(value);
        return Number.isFinite(numeric) ? numeric : 0;
    }

    _mapTimeRangeBetweenModes(fileId, range, fromMode, toMode, fromTransform = null, toTransform = null, fallbackOriginMs = 0) {
        if (!Array.isArray(range) || range.length < 2 || fromMode === toMode) return range;
        if (fromMode === 'index' || toMode === 'index') return null;
        // Both halves of the conversion must use the SAME origin, or the round
        // trip walks the view. Only one side of a promotion carries one: going
        // numeric → calendar it is the new transform's, and coming back it is
        // the old one's, since demoting has already cleared it. Whichever side
        // has it defines the absolute-millisecond domain for both.
        const origin = this._timeOriginMs(fileId) || fallbackOriginMs || 0;
        const fromShift = this._timeShiftForMode(fromTransform, fromMode);
        const toShift = this._timeShiftForMode(toTransform, toMode);
        // 'numeric' reaches here only for a file whose own numeric axis is being
        // promoted to (or demoted from) a calendar or a duration — a datetime
        // axis never reports 'numeric', and numeric-to-numeric returns above.
        // Its values are therefore seconds measured from the origin, exactly
        // like elapsedSeconds. Treating them as absolute epoch-ms instead sent
        // a 0-600 s view to 1970, which is where the whole signal went missing
        // until the user pressed auto-scale.
        const secondsFromOrigin = mode => mode === 'elapsedDateTime' || mode === 'elapsedSeconds' || mode === 'numeric';
        const toAbsoluteMs = (value) => {
            if (fromMode === 'calendar') return this._coerceAxisValue(value) - fromShift;
            if (secondsFromOrigin(fromMode)) {
                const numeric = Number(value);
                return Number.isFinite(numeric) ? origin + (numeric - fromShift) * 1000 : NaN;
            }
            const numeric = Number(value);
            return Number.isFinite(numeric) ? numeric : NaN;
        };
        const fromAbsoluteMs = (value) => {
            if (!Number.isFinite(value)) return value;
            if (toMode === 'calendar') return new Date(value + toShift).toISOString();
            if (secondsFromOrigin(toMode)) return (value - origin) / 1000 + toShift;
            return value;
        };
        const mapped = range.map(value => fromAbsoluteMs(toAbsoluteMs(value)));
        return mapped.every(value => value !== null && value !== undefined && (typeof value === 'string' || Number.isFinite(value)))
            ? mapped
            : range;
    }

    _restorePlotView(plot, view) {
        if (!plot?.div || !view) return Promise.resolve();
        const update = {};
        if (view.mode === '3d') {
            if (view.xRange) { update['scene.xaxis.range'] = view.xRange; update['scene.xaxis.autorange'] = false; }
            if (view.yRange) { update['scene.yaxis.range'] = view.yRange; update['scene.yaxis.autorange'] = false; }
            if (view.zRange) { update['scene.zaxis.range'] = view.zRange; update['scene.zaxis.autorange'] = false; }
            if (view.camera) update['scene.camera'] = view.camera;
            if (view.aspect) Object.assign(update, sceneAspectUpdate(view.aspect));
        } else {
            if (view.xRange) { update['xaxis.range'] = view.xRange; update['xaxis.autorange'] = false; }
            if (view.yRange) { update['yaxis.range'] = view.yRange; update['yaxis.autorange'] = false; }
            if (view.y2Range && this._timeseriesY2Drawn(plot)) { update['yaxis2.range'] = view.y2Range; update['yaxis2.autorange'] = false; }
        }
        if (!Object.keys(update).length) return Promise.resolve();
        return Plotly.relayout(plot.div, update).then(() => this._updateCameraOverlay(plot));
    }

    _restore2DViewToDiv(div, view) {
        if (!div || !view) return Promise.resolve();
        const update = {};
        if (view.xRange) { update['xaxis.range'] = view.xRange; update['xaxis.autorange'] = false; }
        if (view.yRange) { update['yaxis.range'] = view.yRange; update['yaxis.autorange'] = false; }
        if (!Object.keys(update).length) return Promise.resolve();
        return Plotly.relayout(div, update);
    }

    _varUnit(varName, fileId = this.activeFileId) {
        if (!varName) return '';
        const d = fileId ? this.files.get(fileId)?.data : null;
        if (!d) return '';
        const v = d.variables[varName];
        return v ? this._extractUnit(v.description) : '';
    }

    // `options.units` overrides the global setting. Callers that append the
    // unit themselves (CSV headers, the statistics table, hover templates) pass
    // false, otherwise the unit would appear twice.
    _traceName(label, fileId, options = {}) {
        const displayLabel = this._variableLabel(label, fileId) || label;
        const wantUnits = options.units === undefined ? this.legendUnits : !!options.units;
        const unit = wantUnits ? this._varUnit(label, fileId) : '';
        const labelled = unit ? `${displayLabel} [${unit}]` : displayLabel;
        if (this.files.size >= 2 && fileId) {
            const f = this.files.get(fileId);
            if (f) return `[${f.name}] ${labelled}`;
        }
        return labelled;
    }

    _findTimeIdx(times, xVal) {
        if (!times || !times.length) return 0;
        const numericX = Number(xVal);
        if (!Number.isFinite(numericX)) {
            const parsed = Date.parse(String(xVal));
            if (Number.isFinite(parsed)) xVal = parsed;
        } else {
            xVal = numericX;
        }
        if (times.length === 1 || xVal <= times[0]) return 0;
        const last = times.length - 1;
        if (xVal >= times[last]) return last;

        let lo = 0;
        let hi = last;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (times[mid] <= xVal) lo = mid;
            else hi = mid;
        }

        return (xVal - times[lo]) <= (times[hi] - xVal) ? lo : hi;
    }

    _escapeHTML(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[ch]));
    }

    _formatHTMLNumber(value) {
        return Number.isFinite(value) ? value.toPrecision(5) : this._escapeHTML(value);
    }

    /**
     * A value and its unit as every hover box reads them (utils/readout-format.js):
     * "627.4 µs", "7.213 mV", "0.1234 V" — escaped for HTML.
     */
    _formatReadoutHTML(value, unit = '') {
        return this._escapeHTML(formatReadout(value, { unit, format: i18n.numberFormat }));
    }

    _extractUnit(description) {
        if (!description) return '';
        const match = description.match(/\[([^\]]+)\]/);
        if (!match) return '';
        // Strip Dymola's "unit:#(type=…):#(clock=…)" metadata; the real unit is
        // everything before the first ":#" (see MatParser._extractUnit).
        const content = match[1].split(':#')[0];
        const parts = content.split('|');
        return (parts[1] ?? parts[0]).trim();
    }

    _colors() {
        const isDark   = this.theme === 'dark';
        return {
            bg:        isDark ? '#2d2d2d' : '#ffffff',
            gridColor: isDark ? '#3d3d3d' : '#e8e8e8',
            fontColor: isDark ? '#d0d0d0' : '#333333',
            legendBg:  isDark ? 'rgba(30,30,30,0.85)' : 'rgba(255,255,255,0.85)',
        };
    }

    _legendConfig(legendBg, gridColor) {
        const base = { showlegend: true, bgcolor: legendBg, bordercolor: gridColor, borderwidth: 1, font: { size: 10 } };
        switch (this.legendPosition) {
            case 'above':   return { ...base, orientation: 'h', x: 0.5, xanchor: 'center', y: 1.02, yanchor: 'bottom' };
            case 'right':   return { ...base, x: 1.02, y: 0.5, xanchor: 'left', yanchor: 'middle' };
            case 'hidden':  return { ...base, visible: false };
            default:
                switch (this.legendOverlayCorner) {
                    case 'tr': return { ...base, x: 0.99, y: 0.99, xanchor: 'right', yanchor: 'top' };
                    case 'bl': return { ...base, x: 0.01, y: 0.01, xanchor: 'left', yanchor: 'bottom' };
                    case 'br': return { ...base, x: 0.99, y: 0.01, xanchor: 'right', yanchor: 'bottom' };
                    default:   return { ...base, x: 0.01, y: 0.99, xanchor: 'left', yanchor: 'top' };
                }
        }
    }

    _marginConfig() {
        return this.legendPosition === 'above'
            ? { l: 55, r: 15, t: 50, b: 40 }
            : { l: 55, r: 15, t: 10, b: 40 };
    }

    static COLORS = [
        '#2196F3', '#FF5722', '#4CAF50', '#FF9800',
        '#9C27B0', '#00BCD4', '#F44336', '#8BC34A',
    ];
    static GL_POINT_THRESHOLD = 50000;
    static DEFAULT_VISUAL_MAX_POINTS_TIMESERIES = 2000;
    // Samples toggle: dots appear at ≥ ON px per sample and go below OFF px.
    static SAMPLE_MARKERS_MIN_PX_ON = SAMPLE_MARKERS_MIN_PX_ON;
    static SAMPLE_MARKERS_MIN_PX_OFF = SAMPLE_MARKERS_MIN_PX_OFF;
    static SAMPLE_MARKER_SIZE = 5;
    // Repeated toggle: shortest run of rows at one instant that gets a mark.
    static REPEATED_MARK_MIN_RUN = REPEATED_MARK_MIN_RUN;
    static DEFAULT_VISUAL_MAX_POINTS_PHASE = 4000;
    static MAX_MENU_VISUAL_POINTS = 10000;
    static LIVE_RELAYOUT_MAX_SOURCE_POINTS = 500000;
    static LIVE_RELAYOUT_MAX_VIEW_POINTS = 100000;
    static AUTO_LIVE_RELAYOUT_TRACE_SOFT_LIMIT = 12;
    static AUTO_LIVE_RELAYOUT_MAX_TRACES = 24;

    _nextColor(idx) { return PlotManager.COLORS[idx % PlotManager.COLORS.length]; }
    _nextTraceColor(traceStates) {
        const used = new Set((traceStates || []).map(t => t?.color).filter(Boolean));
        const paletteColor = PlotManager.COLORS.find(color => !used.has(color));
        if (paletteColor) return paletteColor;

        const start = traceStates?.length || 0;
        for (let i = 0; i < 360; i++) {
            const hue = Math.round((start + i) * 137.508) % 360;
            const color = `hsl(${hue}, 70%, 45%)`;
            if (!used.has(color)) return color;
        }
        return this._nextColor(used.size);
    }
}

installPlotDataMethods(PlotManager);
installPlotStateMethods(PlotManager);
installPlotStateDerivativeMethods(PlotManager);
installPlotStateTrajectoryMethods(PlotManager);
installPlotInteractionMethods(PlotManager);
installPlotRepeatedMethods(PlotManager);
installPlotMarksMethods(PlotManager);
// Before the analyses: every one of them builds its range section with it.
installPlotAnalysisRangeMethods(PlotManager);
installPlotAnalysisFitMethods(PlotManager);
installPlotFftMethods(PlotManager);
installPlotHistogramMethods(PlotManager);
installPlotHistogramLazyMethods(PlotManager);
installPlotStatsLazyMethods(PlotManager);
installPlotCorrelationMethods(PlotManager);
installPlotAnalysisBusyMethods(PlotManager);
installPlotFitLazyMethods(PlotManager);
installPlotCursorLazyMethods(PlotManager);
installPlotPhase2dFitMethods(PlotManager);
installPlotCalendarHeatmapMethods(PlotManager);
installPlotTemporalProfileMethods(PlotManager);
installPlotIntegralMethods(PlotManager);
installPlotIntegralLazyMethods(PlotManager);
installPlotCurveFitMethods(PlotManager);
installPlotTrendLazyMethods(PlotManager);
installPlotTrendMethods(PlotManager);
installPlotExportMethods(PlotManager);
installPlotDashboardMethods(PlotManager);
installPlotStateBandMethods(PlotManager);
installPlotAudioMethods(PlotManager);
installPlotAudioLazyMethods(PlotManager);
installPlotAudioWavMethods(PlotManager);
installPlotViewHistoryMethods(PlotManager);
installPlotTraceStyleMethods(PlotManager);
installPlotSeenColumnsMethods(PlotManager);

export default PlotManager;
