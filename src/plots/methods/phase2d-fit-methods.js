import i18n from '../../i18n/index.js';
import { FIT_KEEP_LAZY_ROWS } from './fit-lazy-methods.js';
import { createAnalysisSide } from '../analysis-side.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import Plotly from '../../vendor/plotly.js';
import { HOVER_READOUT_TOKEN } from '../../utils/hover-readout.js';
import Modal from '../../ui/modal.js';
import { createCopyButton } from '../../ui/copy-button.js';
import {
    defaultPhase2dState,
    normalizePhase2dState,
    phase2dPlotlyMode,
    phase2dShowsMarkers,
    clampNumber,
    MARKER_SIZE_MIN,
    MARKER_SIZE_MAX,
    MARKER_OPACITY_MIN,
    MARKER_OPACITY_MAX,
    PHASE2D_DISPLAY_MODES,
    PHASE2D_FIT_MODELS,
} from '../phase2d-state.js';
import { fitPair, buildFitCurve, ROW_FIT_MODELS } from '../../utils/regression.js';
import {
    FIT_MODEL_OPTIONS,
    FIT_MODEL_SHORT_KEYS,
    FIT_CSV_COEFFICIENTS,
    fitCsvCoefficient,
    fitEquationParts,
} from '../../utils/fit-models.js';
import { csvValueCell } from '../../utils/csv-cell.js';
import { pairFitRows } from '../../compute/analysis/pair-fit.js';
import { ANALYSIS_INLINE_ROWS } from '../../core/analysis-pool.js';

// Range-input formatting / datetime conversion — mirrors the FFT & Correlation
// panels so the Todo/Selección controls look and behave identically.
const PHASE2D_FIT_LAYOUTS = new Set(['horizontal', 'vertical']);
const p2dFiniteOrNull = (value) => {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

// TODO 10 — 2D mode: point/line display + (later) linear/quadratic fitting.
// Phase 1 installs only the display state and the Lines / Points / Lines+points
// controls with compact marker options; the fitting shell/kernel come in later
// phases into this same module. Pure state lives in plots/phase2d-state.js.

export function installPlotPhase2dFitMethods(TargetClass) {
    const proto = TargetClass.prototype;

    // ── State ──────────────────────────────────────────────────────
    proto._defaultPhase2dState = function() {
        return defaultPhase2dState();
    };

    proto._normalizePhase2dState = function(raw = {}) {
        return normalizePhase2dState(raw);
    };

    proto._ensurePhase2dState = function(plot) {
        if (!plot) return defaultPhase2dState();
        if (!plot.phase2d) {
            plot.phase2d = normalizePhase2dState({});
            return plot.phase2d;
        }
        Object.assign(plot.phase2d, normalizePhase2dState(plot.phase2d));
        return plot.phase2d;
    };

    proto._phase2dPlotlyMode = function(state) {
        return phase2dPlotlyMode(state);
    };

    proto._phase2dShowsMarkers = function(state) {
        return phase2dShowsMarkers(state);
    };

    // Modes that offer the Lines / Points / Lines+points display. Each keeps its
    // own setting and starts on Lines: 2D in plot.phase2d (with the fit state),
    // 2D+t and 3D in plot.pairDisplay3D[mode].
    const DISPLAY_MODES = new Set(['phase2d', 'phase2dt', 'phase3d']);

    const normalizeDisplay = (raw = {}) => {
        const defaults = defaultPhase2dState();
        return {
            displayMode: PHASE2D_DISPLAY_MODES.has(raw.displayMode) ? raw.displayMode : defaults.displayMode,
            markerSize: clampNumber(raw.markerSize, MARKER_SIZE_MIN, MARKER_SIZE_MAX, defaults.markerSize),
            markerOpacity: clampNumber(raw.markerOpacity, MARKER_OPACITY_MIN, MARKER_OPACITY_MAX, defaults.markerOpacity),
        };
    };

    proto._normalizePairDisplay3D = function(raw) {
        const out = {};
        for (const mode of ['phase2dt', 'phase3d']) {
            if (raw && typeof raw === 'object' && raw[mode]) out[mode] = normalizeDisplay(raw[mode]);
        }
        return out;
    };

    // The display state ({ displayMode, markerSize, markerOpacity }) of the
    // panel's current pair mode.
    proto._pairDisplayState = function(plot, mode = plot?.mode) {
        if (mode === 'phase2d') return this._ensurePhase2dState(plot);
        if (!plot || (mode !== 'phase2dt' && mode !== 'phase3d')) return normalizeDisplay();
        if (!plot.pairDisplay3D || typeof plot.pairDisplay3D !== 'object') plot.pairDisplay3D = {};
        plot.pairDisplay3D[mode] = normalizeDisplay(plot.pairDisplay3D[mode]);
        return plot.pairDisplay3D[mode];
    };

    proto._setPhase2dDisplayMode = function(panelId, displayMode) {
        const plot = this.plots.get(panelId);
        if (!plot || !DISPLAY_MODES.has(plot.mode)) return;
        const state = this._pairDisplayState(plot);
        state.displayMode = PHASE2D_DISPLAY_MODES.has(displayMode) ? displayMode : 'lines';
        this._restylePhase2dDisplay(panelId, plot);
        // The View menu shows marker size and opacity only while points are drawn.
        this._syncMarksControls?.(panelId);
    };

    proto._setPhase2dMarkerSetting = function(panelId, key, rawValue) {
        const plot = this.plots.get(panelId);
        if (!plot || !DISPLAY_MODES.has(plot.mode)) return;
        const state = this._pairDisplayState(plot);
        if (key === 'markerSize') state.markerSize = clampNumber(rawValue, MARKER_SIZE_MIN, MARKER_SIZE_MAX, state.markerSize);
        else if (key === 'markerOpacity') state.markerOpacity = clampNumber(rawValue, MARKER_OPACITY_MIN, MARKER_OPACITY_MAX, state.markerOpacity);
        else return;
        this._restylePhase2dDisplay(panelId, plot);
        // The View menu shows the value as clamped.
        this._syncMarksControls?.(panelId);
    };

    // Display change is a pure restyle over the SAME visual data — no query, no
    // pair change, no fitting recompute (that matters for the lazy path).
    proto._restylePhase2dDisplay = function(panelId, plot = this.plots.get(panelId)) {
        if (!plot?.div || !DISPLAY_MODES.has(plot.mode)) return;
        const is3d = plot.mode !== 'phase2d';
        const state = this._pairDisplayState(plot);
        const mode = this._phase2dPlotlyMode(state);
        const showMarkers = this._phase2dShowsMarkers(state);
        const data = plot.div.data || [];
        const indices = [];
        const modes = [];
        const markers = [];
        const types = [];
        let typeChanged = false;
        data.forEach((tr, i) => {
            // Leave the origin cross, transient hover markers, and fit curves
            // alone — fit lines must stay dashed lines regardless of Display.
            // In 3D the origin axes (__axis__) and other helpers are skipped too.
            if (!tr || tr.name === '__origin__' || tr.name === '__hover__' || tr._phase2dFit) return;
            if (is3d && typeof tr.name === 'string' && tr.name.startsWith('__')) return;
            indices.push(i);
            modes.push(mode);
            const color = tr.line?.color || tr.marker?.color;
            markers.push(showMarkers
                ? { color, size: state.markerSize, opacity: state.markerOpacity }
                : { color });
            if (is3d) return; // scatter3d is always WebGL: no type switch
            // Toggling markers on/off can switch the trace into/out of WebGL, so
            // a Points display doesn't crawl in SVG. Only send `type` when it
            // actually changes — restyling `type` forces a replot, and marker
            // size/opacity tweaks must stay cheap.
            const len = Math.max(tr.x?.length || 0, tr.y?.length || 0);
            const wantType = this._phase2dUseGL(len, showMarkers) ? 'scattergl' : 'scatter';
            types.push(wantType);
            if (wantType !== (tr.type || 'scatter')) typeChanged = true;
        });
        if (!indices.length) return;
        const update = { mode: modes, marker: markers };
        if (typeChanged) update.type = types;
        // A change of type replots, and Plotly's autorange then takes in the
        // origin cross: the view jumped out to (0, 0). The same data stays in
        // the same view.
        const layout = plot.div._fullLayout;
        const view = !is3d && typeChanged && layout?.xaxis?.range && layout?.yaxis?.range
            ? { 'xaxis.range': [...layout.xaxis.range], 'yaxis.range': [...layout.yaxis.range] }
            : null;
        Plotly.restyle(plot.div, update, indices);
        if (view) Plotly.relayout(plot.div, view);
    };

    // ── Eager fitting pipeline (TODO 10 Phase 2) ────────────────────
    // Full-resolution, pairwise-finite rows for one pair. This is the EXACT
    // data the fit uses — never the visual/downsampled trajectory. gain/yOffset
    // are already applied by the transformed-data getters. In Selección only the
    // rows whose transformed time falls inside [lo, hi] participate; value-level
    // NaN/±Inf are left for the kernel to exclude and count.
    // Where those rows are, without copying them.
    proto._phase2dPairSpan = function(plot, pair) {
        const state = this._ensurePhase2dState(plot);
        const xVals = this._getTransformedVariableData(pair.fileId, pair.x) || [];
        const yVals = this._getTransformedVariableData(pair.fileId, pair.y) || [];
        if (state.rangeFull) {
            return { xVals, yVals, start: 0, end: Math.min(xVals.length || 0, yVals.length || 0) };
        }
        const times = this._getTransformedTimeDataForVariable(pair.fileId, pair.x);
        const n = Math.min(times?.length || 0, xVals.length || 0, yVals.length || 0);
        const [lo, hi] = this._phase2dFitActiveRange(plot);
        const start = Math.max(0, Math.min(n, this._lowerBound(times, lo)));
        const end = Math.max(start, Math.min(n, this._upperBound(times, hi)));
        return { xVals, yVals, start, end };
    };

    proto._phase2dPairSeries = function(plot, pair) {
        const { xVals, yVals, start, end } = this._phase2dPairSpan(plot, pair);
        return { x: xVals.slice(start, end), y: yVals.slice(start, end), nScope: end - start };
    };

    // How a pair's fit arrives when it is not computed on the spot: 'lazy' —
    // read from a file in memory-saving mode; 'memory' — the rows are in
    // memory, many of them, and the fit runs on the compute worker; null —
    // computed here and now (few rows, or no worker to hand them to). Both
    // deferred kinds go through _refreshPhase2dLazyFits and keep their result
    // in plot._phase2dLazyFits, so nothing is fitted twice.
    proto._phase2dPairDeferred = function(plot, pair) {
        if (this._isLazyFile?.(pair.fileId)) return 'lazy';
        if (!this._analysisPool?.()) return null;
        const span = this._phase2dPairSpan(plot, pair);
        return span.end - span.start > ANALYSIS_INLINE_ROWS ? 'memory' : null;
    };

    // An in-memory pair on the compute worker: the same kernel, off the main
    // thread, stopped when `signal` fires. Null where there is no worker.
    proto._phase2dFitOnWorker = async function(plot, pair, model, signal) {
        const pool = this._analysisPool?.() || null;
        if (!pool) return null;
        const span = this._phase2dPairSpan(plot, pair);
        const [x, y] = await this._analysisRowsForWorker([span.xVals, span.yVals], span.start, span.end, signal);
        try {
            return await pool.run('analysis:pairFit', { model, x, y }, { transfer: [x.buffer, y.buffer], signal });
        } catch (error) {
            if (error?.workerUnavailable) return null;
            throw error;
        }
    };

    // Compute one OLS fit per visible pair for the active model, cache on the
    // plot, and return the results. Lazy (DuckDB) files are not fitted eagerly
    // yet — they are flagged so the drawer can say so without a wrong number.
    proto._computePhase2dFits = function(plot) {
        const state = this._ensurePhase2dState(plot);
        if (!state.fitEnabled) { plot._phase2dFits = []; return plot._phase2dFits; }
        // On a log X axis the curve is sampled in decades, or its first decade
        // would be drawn from a couple of points.
        const curveOptions = { logX: !!this._axisIsLog?.(plot, 'x') };
        const results = [];
        (plot.phaseTraces || []).forEach((pair, index) => {
            if (pair.visible === false) return;
            const model = this._phase2dPairModel(pair);
            const label = this._phase2dFitPairLabel(plot, pair);
            // Pairs with no model are still listed (so the drawer/dropdown can
            // show them) but carry no fit/curve.
            if (model === 'none') {
                results.push({ pair, index, label, model, fit: null, curve: null, nScope: NaN, lazy: false });
                return;
            }
            const deferred = this._phase2dPairDeferred(plot, pair);
            if (deferred) {
                // Lazy pairs are fitted exactly in DuckDB by _refreshPhase2dLazyFits
                // (async), and in-memory pairs of many rows on the compute
                // worker by the same. Reuse its cached result when it matches
                // the current pair/model/range; otherwise show it as pending.
                // (`lazy` says "of a lazy file" once the fit is known, and
                // "still coming" until then; `inMemory` tells the two apart.)
                const inMemory = deferred === 'memory';
                const key = this._phase2dLazyFitKey(plot, pair);
                const cached = plot._phase2dLazyFits?.get(this._phase2dPairId(pair));
                if (cached && cached.key === key && cached.fit) {
                    const curve = cached.fit.status === 'ok' ? buildFitCurve(cached.fit, undefined, curveOptions) : { x: [], y: [] };
                    results.push({ pair, index, label, model, fit: cached.fit, curve, nScope: cached.nScope, lazy: !inMemory });
                } else {
                    // Until the new fit arrives (or after it was cancelled from
                    // the computing pill) the previous curve stays drawn; `fit`
                    // stays null, so the drawer does not present it as current.
                    const sameKey = cached?.key === key;
                    const previous = sameKey ? cached?.previous : (cached?.fit || cached?.previous);
                    const curve = previous?.status === 'ok' ? buildFitCurve(previous, undefined, curveOptions) : null;
                    results.push({
                        pair, index, label, model, fit: null, curve, nScope: NaN, lazy: true, inMemory,
                        lazyStatus: sameKey ? cached?.status : 'pending', stale: !!curve,
                        curveModel: curve ? previous.model : null,
                    });
                }
                return;
            }
            const series = this._phase2dPairSeries(plot, pair);
            const { fit } = pairFitRows({ model, x: series.x, y: series.y });
            const curve = fit && fit.status === 'ok' ? buildFitCurve(fit, undefined, curveOptions) : { x: [], y: [] };
            results.push({ pair, index, label, model, fit, curve, nScope: series.nScope, lazy: false });
        });
        plot._phase2dFits = results;
        return results;
    };

    // ── Lazy (DuckDB) exact fitting — mirrors the correlation lazy path ──
    proto._phase2dPairId = function(pair) {
        return `${pair?.x}\u0000${pair?.y}\u0000${pair?.fileId}`;
    };
    // Identity of a lazy fit result: recompute when pair, model, range or the
    // file's data and transforms (its data token) change — and only then: a
    // fit streamed over a large file can take minutes.
    proto._phase2dLazyFitKey = function(plot, pair) {
        const state = this._ensurePhase2dState(plot);
        const model = this._phase2dPairModel(pair);
        const range = state.rangeFull ? 'full' : `${state.x1}_${state.x2}`;
        const token = this._fftDataToken?.(pair.fileId) ?? '';
        return `${this._phase2dPairId(pair)}\u0000${model}\u0000${range}\u0000${token}`;
    };

    proto._hasLazyPhase2dPairs = function(plot) {
        return (plot?.phaseTraces || []).some(p =>
            p.visible !== false
            && this._phase2dPairModel(p) !== 'none'
            && !!this._phase2dPairDeferred(plot, p));
    };

    // Pairs whose fit is not known yet for what is asked now. A pair whose
    // result is cached under its current key is not fitted again.
    proto._phase2dPairsToFit = function(plot) {
        return (plot.phaseTraces || []).filter(p => {
            if (p.visible === false || this._phase2dPairModel(p) === 'none' || !this._phase2dPairDeferred(plot, p)) return false;
            const cached = plot._phase2dLazyFits?.get(this._phase2dPairId(p));
            // Known for what is asked now, or cancelled from the pill for it:
            // either way not fitted again until something changes.
            const key = this._phase2dLazyFitKey(plot, p);
            return !(cached && cached.key === key && (cached.status === 'ok' || cached.status === 'cancelled'));
        });
    };

    // The fits under way answer something that is no longer asked (a model or
    // the range changed): stopped now, when the change is scheduled, rather
    // than when the recompute it schedules gets to run (#382).
    proto._abortStalePhase2dFitJob = function(plot) {
        const job = plot?._phase2dLazyJob;
        if (!job) return;
        const wanted = this._phase2dPairsToFit(plot).map(p => this._phase2dLazyFitKey(plot, p)).join('\u0001');
        if (wanted === job.wanted) return;
        job.controller?.abort();
        plot._phase2dLazyJob = null;
    };

    // Query DuckDB for the exact fit of every lazy pair with a model, cache the
    // results on the plot, then re-render curves + drawer. Token-guarded so a
    // superseded query never paints stale coefficients.
    proto._refreshPhase2dLazyFits = async function(panelId, plot = this.plots.get(panelId)) {
        if (!plot || plot.mode !== 'phase2d' || !plot.phase2dFitContainer) return;
        const state = this._ensurePhase2dState(plot);
        if (!state.fitEnabled) return;
        if (!plot._phase2dLazyFits) plot._phase2dLazyFits = new Map();

        const lazyPairs = this._phase2dPairsToFit(plot);
        const wanted = lazyPairs.map(p => this._phase2dLazyFitKey(plot, p)).join('\u0001');
        // The same fits already under way: let them finish. Anything else asked
        // now replaces them — a newer request stops the one it supersedes
        // rather than queue behind it.
        if (wanted && plot._phase2dLazyJob?.wanted === wanted) return;
        plot._phase2dLazyJob?.controller?.abort();
        plot._phase2dLazyJob = null;
        if (!lazyPairs.length) return;
        const token = (plot._phase2dLazyToken || 0) + 1;
        plot._phase2dLazyToken = token;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const job = { wanted, controller };
        plot._phase2dLazyJob = job;
        const signal = controller?.signal || null;
        // "Fitting the large file…" is for a file being read; pairs in memory
        // are simply being calculated.
        const reading = lazyPairs.some(p => this._isLazyFile?.(p.fileId));
        this._setPhase2dFitStatus(plot, i18n.t(reading ? 'phase2dFitLazyPending' : 'phase2dFitCalculating'), 'loading');

        const [lo, hi] = this._phase2dFitActiveRange(plot);
        const byFile = new Map();
        for (const pair of lazyPairs) {
            if (!byFile.has(pair.fileId)) byFile.set(pair.fileId, []);
            byFile.get(pair.fileId).push(pair);
        }

        const jobs = [...byFile.entries()].map(async ([fileId, pairs]) => {
            const data = this.files.get(fileId)?.data;
            const source = data?._duckdb?.source;
            // The exponential family and the damped sine are not linear in
            // their coefficients, so no SQL aggregate holds them: those pairs
            // read their rows and are fitted here, by the same kernel as an
            // eager file.
            const sqlPairs = pairs.filter(p => !ROW_FIT_MODELS.has(this._phase2dPairModel(p)));
            const rowPairs = pairs.filter(p => ROW_FIT_MODELS.has(this._phase2dPairModel(p)));
            const byPair = new Map();
            try {
                if (!this._isLazyFile?.(fileId)) {
                    // A file in memory: each pair on the compute worker, or
                    // here where there is none — the same kernel either way.
                    for (const pair of pairs) {
                        const model = this._phase2dPairModel(pair);
                        const computed = await this._phase2dFitOnWorker(plot, pair, model, signal)
                            || (() => {
                                const series = this._phase2dPairSeries(plot, pair);
                                return pairFitRows({ model, x: series.x, y: series.y });
                            })();
                        byPair.set(pair, { status: 'ok', fit: computed.fit, nScope: computed.nScope });
                    }
                    return { pairs, stats: pairs.map(p => byPair.get(p)) };
                }
                if (sqlPairs.length) {
                    if (!source?.getPhaseRegressionStats) {
                        sqlPairs.forEach(p => byPair.set(p, { status: 'noSql' }));
                    } else {
                        const transform = this._fileTransform(fileId);
                        const timeVar = this._getTimeVar(fileId);
                        const sourceTimeRange = state.rangeFull ? null : this._sourceRangeForDisplayRange(fileId, [lo, hi], timeVar);
                        const stats = await source.getPhaseRegressionStats(
                            data,
                            sqlPairs.map(p => ({
                                x: p.x, y: p.y, model: this._phase2dPairModel(p),
                                signX: this.isVariableSignInverted?.(fileId, p.x) ? -1 : 1,
                                signY: this.isVariableSignInverted?.(fileId, p.y) ? -1 : 1,
                            })),
                            { sourceTimeRange, gain: transform.gain, yOffset: transform.yOffset, signal },
                        );
                        sqlPairs.forEach((p, i) => byPair.set(p, stats?.[i]));
                    }
                }
                for (const pair of rowPairs) {
                    const model = this._phase2dPairModel(pair);
                    const streamProgress = (pass, read) => {
                        if (plot._phase2dLazyToken !== token) return;
                        this._setPhase2dFitStatus(plot, i18n.t('fitLazyStreaming')
                            .replace('{pass}', String(pass))
                            .replace('{rows}', i18n.formatNumber(read)), 'loading');
                    };
                    // With a worker to fit on: the rows read as a stream,
                    // handed over chunk by chunk and fitted there by the
                    // in-memory kernel (#382).
                    if (this._analysisPool?.()) {
                        const collected = await this._collectLazyFitRows(fileId, [pair.x, pair.y], [lo, hi], FIT_KEEP_LAZY_ROWS, {
                            signal, onRows: read => streamProgress(1, read),
                        });
                        if (collected.ok) {
                            const computed = await this._lazyFitJob('analysis:pairFit', { model },
                                { x: collected.valuesByVar.get(pair.x), y: collected.valuesByVar.get(pair.y) }, signal);
                            if (computed) {
                                byPair.set(pair, { status: 'ok', fit: computed.fit, nScope: computed.nScope });
                                continue;
                            }
                        } else if (collected.reason !== 'tooManyRows') {
                            byPair.set(pair, { status: collected.reason || 'noSql' });
                            continue;
                        } else {
                            const streamed = await this._streamLazyFit(fileId, [pair.x, pair.y], [lo, hi], model,
                                (time, byVar) => [byVar.get(pair.x), byVar.get(pair.y)], { signal, onProgress: streamProgress });
                            byPair.set(pair, { status: 'ok', fit: streamed.fit, nScope: streamed.nScope });
                            continue;
                        }
                    }
                    const rows = await this._fetchLazyFitRows(fileId, [pair.x, pair.y], [lo, hi], undefined, signal);
                    if (rows.ok) {
                        const fit = fitPair(model, rows.valuesByVar.get(pair.x), rows.valuesByVar.get(pair.y));
                        byPair.set(pair, { status: 'ok', fit, nScope: rows.time.length });
                        continue;
                    }
                    if (rows.reason !== 'tooManyRows') {
                        byPair.set(pair, { status: rows.reason || 'noSql' });
                        continue;
                    }
                    // Past what one fetch should hold: the same kernel, its
                    // passes streamed over every row (the same numbers).
                    const streamed = await this._streamLazyFit(fileId, [pair.x, pair.y], [lo, hi], model,
                        (time, byVar) => [byVar.get(pair.x), byVar.get(pair.y)], {
                            signal,
                            onProgress: (pass, read) => {
                                if (plot._phase2dLazyToken !== token) return;
                                this._setPhase2dFitStatus(plot, i18n.t('fitLazyStreaming')
                                    .replace('{pass}', String(pass))
                                    .replace('{rows}', i18n.formatNumber(read)), 'loading');
                            },
                        });
                    byPair.set(pair, { status: 'ok', fit: streamed.fit, nScope: streamed.nScope });
                }
                return { pairs, stats: pairs.map(p => byPair.get(p)) };
            } catch (err) {
                if (err?.name === 'AbortError') return { pairs, aborted: true };
                console.warn('[phase2d-fit] deferred fit failed:', err);
                return { pairs, error: 'error' };
            }
        });

        const settled = await Promise.all(jobs);
        if (plot._phase2dLazyJob === job) plot._phase2dLazyJob = null;
        if (plot._phase2dLazyToken !== token) return; // superseded while awaiting
        if (settled.some(entry => entry.aborted)) return;

        for (const job of settled) {
            job.pairs.forEach((pair, i) => {
                const id = this._phase2dPairId(pair);
                const key = this._phase2dLazyFitKey(plot, pair);
                if (job.error) {
                    const prev = plot._phase2dLazyFits.get(id);
                    plot._phase2dLazyFits.set(id, { key, fit: prev?.fit || null, nScope: prev?.nScope ?? NaN, status: job.error });
                    return;
                }
                const s = job.stats?.[i];
                if (s && s.status === 'ok' && s.fit) {
                    plot._phase2dLazyFits.set(id, { key, fit: s.fit, nScope: s.nScope, status: 'ok' });
                } else {
                    plot._phase2dLazyFits.set(id, { key, fit: null, nScope: NaN, status: s?.status || 'undefined' });
                }
            });
        }
        this._rerenderPhase2dPlot(panelId, plot);
        this._renderPhase2dFitDrawer(panelId, plot, { results: plot._phase2dFits || [] });
        // Last: the results are in the cache and drawn, so the status line
        // notes the settings they came from (for Cancel).
        this._setPhase2dFitIdleStatus(plot);
    };

    // Plotly traces for the fit curves: same colour as the pair, thicker dashed
    // line, no legend duplication of markers. Appended after data traces and
    // before the origin cross by _buildPhase2DTraces. Each pair uses its own
    // model, so different pairs can carry different fit curves.
    proto._buildPhase2dFitCurveTraces = function(plot) {
        const state = this._ensurePhase2dState(plot);
        if (!state.fitEnabled) return [];
        const results = this._computePhase2dFits(plot);
        const traces = [];
        for (const r of results) {
            if (!r.curve || !r.curve.x.length) continue;
            // Named by the model of the curve on screen (the previous one's,
            // while a new fit is computed).
            const modelWord = i18n.t(FIT_MODEL_SHORT_KEYS[r.curveModel || r.model] || 'phase2dFitLinear');
            traces.push({
                x: r.curve.x,
                y: r.curve.y,
                type: 'scatter',
                mode: 'lines',
                name: `${modelWord} · ${r.label}`,
                line: { color: r.pair.color, width: 2.5, dash: 'dash' },
                hovertemplate: `<b>${this._escapeHTML(modelWord)}</b><br>${HOVER_READOUT_TOKEN}`
                    + `<extra>${this._escapeHTML(r.label)}</extra>`,
                _hoverReadout: {
                    lines: [
                        { label: 'x', source: 'x', unit: this._variableUnit(r.pair?.fileId, r.pair?.x) },
                        { label: 'ŷ', source: 'y', unit: this._variableUnit(r.pair?.fileId, r.pair?.y) },
                    ],
                    fallback: 'x = %{x:.4~g}<br>ŷ = %{y:.4~g}',
                },
                _phase2dFit: true,
            });
        }
        return traces;
    };

    proto._phase2dFitPairLabel = function(plot, pair) {
        const xName = this._traceName ? this._traceName(pair.x, pair.fileId) : pair.x;
        const yName = this._traceName ? this._traceName(pair.y, pair.fileId) : pair.y;
        return `${xName} vs ${yName}`;
    };

    // Range-limited VISUAL points for the scatter when a Selección is active, so
    // the 2D pane shows the same window the fit uses. Eager only (lazy keeps the
    // normal visual path). Downsampled with the shared visual cap; each drawn
    // point is a real X/Y row pair (never mixed across rows). Returns null when
    // rangeFull / lazy so callers fall back to _phaseVisualDataForTrace.
    proto._phase2dRangeLimitedVisual = function(plot, pt) {
        const state = this._ensurePhase2dState(plot);
        if (!state.fitEnabled || state.rangeFull) return null;
        if (this._isLazyFile?.(pt.fileId)) return null;
        const times = this._getTransformedTimeDataForVariable(pt.fileId, pt.x);
        const xAll = this._getTransformedVariableData(pt.fileId, pt.x);
        const yAll = this._getTransformedVariableData(pt.fileId, pt.y);
        const n = Math.min(times?.length || 0, xAll?.length || 0, yAll?.length || 0);
        if (!n) return null;
        const [lo, hi] = this._phase2dFitActiveRange(plot);
        const start = Math.max(0, Math.min(n, this._lowerBound(times, lo)));
        const end = Math.max(start, Math.min(n, this._upperBound(times, hi)));
        const xs = (xAll || []).slice(start, end);
        const ys = (yAll || []).slice(start, end);
        const [x, y] = this._buildPhaseVisualSeries([xs, ys]);
        return { x, y };
    };

    // Per-pair model helper: the fit model for one pair (default 'none').
    proto._phase2dPairModel = function(pair) {
        return PHASE2D_FIT_MODELS.has(pair?.fitModel) ? pair.fitModel : 'none';
    };

    // Whether any visible pair would actually be fitted right now.
    proto._phase2dHasSelectedFitModel = function(plot) {
        return (plot?.phaseTraces || []).some(pair => (
            pair?.visible !== false && this._phase2dPairModel(pair) !== 'none'
        ));
    };

    // The pair the drawer currently edits (clamped to the visible pairs).
    proto._phase2dActivePair = function(plot) {
        const pairs = (plot?.phaseTraces || []).filter(p => p.visible !== false);
        if (!pairs.length) return null;
        const state = this._ensurePhase2dState(plot);
        const idx = Math.max(0, Math.min(pairs.length - 1, state.activePairIndex | 0));
        return pairs[idx];
    };

    // Curve Fit toolbar toggle: open/close the fit workspace (fitEnabled). The
    // per-pair models are preserved on the pairs, so re-opening restores them.
    proto._togglePhase2dFit = function(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        const state = this._ensurePhase2dState(plot);
        state.fitEnabled = !state.fitEnabled;
        this._syncPhase2dFitToggleBtn(panelId, plot);
        if (state.fitEnabled) {
            this._enterPhase2dFitShell(panelId, plot);
        } else {
            this._exitPhase2dFitShell(panelId, plot);
            this._rerenderPhase2dPlot(panelId, plot);
        }
    };

    // The fit is not a mode, so the Analysis button that names it is told here.
    proto._syncPhase2dFitToggleBtn = function(panelId, plot) {
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        this._applyAnalysisButtonState?.(plot, panelEl?.querySelector('.timeseries-analysis-menu-btn'));
    };

    // Full or Selection, as the drawer's range switch sets it: a selection
    // starts as the time pane's view, clamped to the data, and shows the time
    // pane (Curve Fit starts with it hidden).
    proto._setPhase2dFitRangeMode = function(panelId, isFull) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        const state = this._ensurePhase2dState(plot);
        this._clearPhase2dAutoRangeNotice(plot, state);
        state.rangeFull = isFull;
        if (!isFull) {
            const domain = this._phase2dFitDomain(plot);
            const xa = plot.phase2dFitTimeDiv?._fullLayout?.xaxis;
            let lo = this._coerceAxisValue(xa?.range?.[0]);
            let hi = this._coerceAxisValue(xa?.range?.[1]);
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
                if (lo > hi) [lo, hi] = [hi, lo];
                if (domain) { lo = Math.max(domain.min, Math.min(domain.max, lo)); hi = Math.max(domain.min, Math.min(domain.max, hi)); }
                state.x1 = lo; state.x2 = hi;
            }
            this._ensurePhase2dFitRange(plot);
            this._showPhase2dFitTimePane(plot, state);
        }
        this._updatePhase2dFitSelectionShapes(panelId, plot);
        this._schedulePhase2dFitRecompute(panelId, { immediate: true });
    };

    // A selected time window must remain visible.
    proto._showPhase2dFitTimePane = function(plot, state = this._ensurePhase2dState(plot)) {
        if (!state.timeSeriesHidden) return;
        state.timeSeriesHidden = false;
        plot.phase2dFitContainer?.classList.remove('fft-time-series-hidden');
        const timeButton = plot.phase2dFitContainer?.querySelector('.fft-time-series-btn');
        timeButton?.classList.remove('active');
        timeButton?.setAttribute('aria-pressed', 'false');
        if (plot.phase2dFitTimeDiv) Plotly.Plots.resize(plot.phase2dFitTimeDiv);
    };

    // The range a command sets: Full, or a selection between x1 and x2 (in the
    // axis units), clamped to the data — as typing both bounds does.
    proto._setPhase2dFitRange = function(panelId, { full = true, x1 = null, x2 = null } = {}) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        if (full) {
            this._setPhase2dFitRangeMode(panelId, true);
            return;
        }
        const state = this._ensurePhase2dState(plot);
        const domain = this._phase2dFitDomain(plot);
        const clamp = (value) => (domain ? Math.max(domain.min, Math.min(domain.max, value)) : value);
        this._clearPhase2dAutoRangeNotice(plot, state);
        state.rangeFull = false;
        state.x1 = clamp(Math.min(x1, x2));
        state.x2 = clamp(Math.max(x1, x2));
        this._ensurePhase2dFitRange(plot);
        this._showPhase2dFitTimePane(plot, state);
        this._updatePhase2dFitSelectionShapes(panelId, plot);
        this._schedulePhase2dFitRecompute(panelId, { immediate: true });
    };

    // A command's settings of the 2D fit: a model per pair, in the order of
    // the pairs (as the drawer's model select sets the active pair's), and
    // the display (as the View menu sets it).
    proto._setPhase2dFitOptions = function(panelId, { models, displayMode, markerSize, markerOpacity } = {}) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        if (displayMode !== undefined) this._setPhase2dDisplayMode(panelId, displayMode);
        if (markerSize !== undefined) this._setPhase2dMarkerSetting(panelId, 'markerSize', markerSize);
        if (markerOpacity !== undefined) this._setPhase2dMarkerSetting(panelId, 'markerOpacity', markerOpacity);
        if (Array.isArray(models)) {
            models.forEach((model, index) => {
                const pair = plot.phaseTraces?.[index];
                if (pair) pair.fitModel = PHASE2D_FIT_MODELS.has(model) ? model : 'none';
            });
            this._schedulePhase2dFitRecompute(panelId, { immediate: true });
        }
    };

    // Set the fit model of the drawer's ACTIVE pair (None/Linear/Quadratic) and
    // recompute in place — the workspace stays open.
    proto._setPhase2dFitModel = function(panelId, model) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        const pair = this._phase2dActivePair(plot);
        if (!pair) return;
        pair.fitModel = PHASE2D_FIT_MODELS.has(model) ? model : 'none';
        this._schedulePhase2dFitRecompute(panelId, { immediate: true });
    };

    // Re-render the 2D plot preserving the current view (a fit/range change must
    // not rescale it). plot.div stays the same 2D div so 1:1 / autoscale /
    // legend keep working whether standalone or inside the shell.
    proto._rerenderPhase2dPlot = function(panelId, plot = this.plots.get(panelId)) {
        if (!plot?.div || plot.mode !== 'phase2d') return Promise.resolve();
        const { traces, layout } = this._buildPlotData(plot);
        const xr = plot.div._fullLayout?.xaxis?.range;
        const yr = plot.div._fullLayout?.yaxis?.range;
        if (Array.isArray(xr)) layout.xaxis = { ...(layout.xaxis || {}), range: xr.slice(), autorange: false };
        if (Array.isArray(yr)) layout.yaxis = { ...(layout.yaxis || {}), range: yr.slice(), autorange: false };
        return Plotly.react(plot.div, traces, layout, this._getPlotlyConfig());
    };

    // ── Shell (topbar + temporal pane + splitter + 2D pane + drawer) ─
    // Keeps plot.div as the SAME 2D div (reparented into the shell) so all the
    // existing 2D pan/zoom/1:1/legend handlers survive. Mirrors the FFT /
    // Correlation shell contract with phase2d-owned state and listeners.
    proto._enterPhase2dFitShell = function(panelId, plot) {
        const div = plot.div;
        const panelEl = div?.closest('.layout-panel')
            || document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!div || !panelEl) return;
        // Already built and live → nothing to do. A stale ref (its DOM was wiped
        // by a layout re-render) is cleared so the shell rebuilds.
        if (plot.phase2dFitContainer?.isConnected) return;
        plot.phase2dFitContainer = null;
        const state = this._ensurePhase2dState(plot);
        // Opening Curve Fit computes nothing: the user still has to pick a pair
        // and a fit type. Cutting the range here would announce a speed-up for
        // work that is not about to happen, and would quietly leave a narrowed
        // selection behind for the fit they eventually ask for.
        if (this._phase2dHasSelectedFitModel(plot)
            && this._autoLimitAnalysisRange(plot, state, 'phase2d', { initial: true })) {
            state.timeSeriesHidden = false;
        }
        // Like every other analysis: this build owns its time view. Without it
        // a Curve Fit whose range was cut for a previous fit reopens with that
        // range drawn a few pixels wide, both green edges inside one grab
        // tolerance, exactly the way FFT did before it was given the same line.
        if (!this._consumeSessionViewRestore(plot)) state.autoRangeFocusPending = true;
        // A fresh build re-reads current data, so any prior live-append dirtiness
        // is resolved by construction.
        state.dirty = false;

        const container = document.createElement('div');
        container.className = `fft-container phase2d-fit-container fft-layout-${state.layout}${state.timeSeriesHidden ? ' fft-time-series-hidden' : ''}`;
        container.style.setProperty('--fft-split', `${Math.round(state.split * 1000) / 10}%`);

        const makeButton = (className, text, title, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = className;
            b.textContent = text;
            b.title = title;
            b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
            return b;
        };

        // Topbar: V/H, Reset, Options, status.
        const topbar = document.createElement('div');
        topbar.className = 'fft-topbar';
        const layoutGroup = document.createElement('div');
        layoutGroup.className = 'fft-topbar-group';
        const layoutBtn = makeButton('fft-tool-btn', 'V/H', i18n.t('fftLayoutToggle'), () => {
            const cur = this._ensurePhase2dState(plot).layout;
            this._setPhase2dFitLayout(panelId, cur === 'horizontal' ? 'vertical' : 'horizontal');
        });
        layoutBtn.setAttribute('aria-label', i18n.t('fftLayoutToggle'));
        const timeSeriesBtn = makeButton('fft-tool-btn fft-time-series-btn', i18n.t('hideTimeSeries'), i18n.t('hideTimeSeriesTooltip'), () => this._togglePhase2dFitTimeSeries(panelId));
        timeSeriesBtn.classList.toggle('active', state.timeSeriesHidden);
        timeSeriesBtn.setAttribute('aria-pressed', String(state.timeSeriesHidden));
        layoutGroup.append(layoutBtn, timeSeriesBtn);
        const actionGroup = document.createElement('div');
        actionGroup.className = 'fft-topbar-group';
        const optionsBtn = makeButton('fft-tool-btn fft-options-btn', i18n.t('fftOptionsLabel'), i18n.t('fftOptionsToggle'), () => this._togglePhase2dOptions(panelId));
        optionsBtn.classList.toggle('active', state.optionsVisible);
        optionsBtn.setAttribute('aria-pressed', String(state.optionsVisible));
        // Update button — shown only while a lazy fit is stale after a live
        // append (re-querying every poll would be too costly).
        const refreshBtn = makeButton('fft-tool-btn phase2d-fit-refresh-btn', i18n.t('phase2dFitUpdate'), i18n.t('phase2dFitUpdateTooltip'), () => this._refreshDirtyPhase2dFit(panelId));
        refreshBtn.hidden = !state.dirty;
        actionGroup.append(
            makeButton('fft-tool-btn', i18n.t('fftResetLabel'), i18n.t('fftResetView'), () => this._resetPhase2dFitView(panelId)),
            refreshBtn,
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
        const scatterPane = document.createElement('div');
        scatterPane.className = 'fft-pane fft-spectrum-pane';
        const splitter = document.createElement('div');
        splitter.className = 'fft-splitter';
        splitter.setAttribute('role', 'separator');

        const timeDiv = document.createElement('div');
        timeDiv.className = 'plotly-container plotly-mode-phase2d-fit-time';
        timePane.appendChild(timeDiv);
        // Move the EXISTING 2D plot into the scatter pane (keeps its handlers).
        scatterPane.appendChild(div);
        plotArea.append(timePane, splitter, scatterPane);

        const options = document.createElement('aside');
        options.className = 'fft-options phase2d-fit-options';
        options.hidden = !state.optionsVisible;
        options.setAttribute('aria-label', i18n.t('phase2dFitResultsTitle'));
        // The rail takes no width of its own, so the border between the plot
        // and the options keeps the one it has; the pill hangs off it.
        workspace.append(plotArea, createEdgeToggle({
            side: 'right',
            collapsed: !state.optionsVisible,
            hideKey: 'edgeHideOptions',
            showKey: 'edgeShowOptions',
            onToggle: () => this._togglePhase2dOptions(panelId),
        }), createAnalysisSide(topbar, options));
        container.append(workspace);
        panelEl.appendChild(container);

        plot.phase2dFitContainer = container;
        plot.phase2dFitTimeDiv = timeDiv;
        plot.phase2dFitOptions = options;

        this._ensurePhase2dFitRange(plot);
        const openingWithFit = this._phase2dHasSelectedFitModel(plot);
        if (openingWithFit) this._setPhase2dFitStatus(plot, i18n.t('phase2dFitCalculating'), 'loading');
        this._renderPhase2dFitDrawer(panelId, plot, { pending: openingWithFit });
        const timeRestoreView = plot._phase2dFitPendingTimeView || null;
        delete plot._phase2dFitPendingTimeView;
        // Paint the shell, controls and progress message before either Plotly
        // pane starts reading a large eager source.
        plot._phase2dFitOpenTimer = setTimeout(() => {
            if (this.plots.get(panelId) !== plot || !container.isConnected) return;
            Plotly.newPlot(timeDiv, this._buildPhase2dFitTimeTraces(plot), this._buildPhase2dFitTimeLayout(plot), this._getPlotlyConfig()).then(() => {
                this._applyPendingAnalysisFocus(plot);
                timeDiv.on('plotly_doubleclick', () => { this._autoScalePhase2dFitTime(plot); return false; });
                timeDiv.on('plotly_relayout', (ed) => {
                    const touchesX = ed && (
                        ed['xaxis.autorange'] !== undefined
                        || ed['xaxis.range'] !== undefined
                        || ed['xaxis.range[0]'] !== undefined
                        || ed['xaxis.range[1]'] !== undefined
                    );
                    if (!touchesX) return;
                    clearTimeout(plot._phase2dFitVisualTimer);
                    plot._phase2dFitVisualTimer = setTimeout(() => {
                        const r = timeDiv?._fullLayout?.xaxis?.range;
                        this._refreshPhase2dFitTimeVisuals(panelId, plot, Array.isArray(r) ? r : null);
                    }, 120);
                });
                this._installPhase2dFitSelectionHandlers(panelId, plot);
                this._installPhase2dFitSplitterHandlers(panelId, plot);
                this._installWheelPan?.(panelId, plot, timeDiv, {});
                this._installRightButtonPan?.(panelId, plot, timeDiv, {});
                Promise.resolve(this._restore2DViewToDiv?.(timeDiv, timeRestoreView)).then(() => {
                    const range = timeDiv?._fullLayout?.xaxis?.range;
                    this._refreshPhase2dFitTimeVisuals(panelId, plot, Array.isArray(range) ? range : null);
                    // Ctrl+Z, on the 2D chart and this time pane together.
                    this._bindViewHistory(panelId, plot);
                });
                Plotly.Plots.resize(div);
            });
            this._schedulePhase2dFitRecompute(panelId, { immediate: true });
        }, 0);
    };

    proto._exitPhase2dFitShell = function(panelId, plot = this.plots.get(panelId)) {
        const container = plot?.phase2dFitContainer;
        const div = plot?.div;
        if (!container) return;
        const panelEl = container.closest('.layout-panel');
        // Move the 2D plot back out as a direct child of the panel.
        if (div && panelEl) panelEl.appendChild(div);
        if (plot.phase2dFitTimeDiv) { Plotly.purge(plot.phase2dFitTimeDiv); }
        this._cleanupPhase2dFitDocListeners(plot);
        this._stopLazyFits?.(plot);
        container.remove();
        // Lent to the phone's Analyze sheet, the drawer is outside the shell.
        plot.phase2dFitOptions?.remove();
        plot.phase2dFitContainer = null;
        plot.phase2dFitTimeDiv = null;
        plot.phase2dFitOptions = null;
        if (div) Plotly.Plots.resize(div);
    };

    proto._cleanupPhase2dFitDocListeners = function(plot) {
        if (plot._phase2dFitSelectionDocListeners) {
            document.removeEventListener('mousemove', plot._phase2dFitSelectionDocListeners.move);
            document.removeEventListener('mouseup', plot._phase2dFitSelectionDocListeners.up);
            plot._phase2dFitSelectionDocListeners = null;
        }
        if (plot._phase2dFitSplitterDocListeners) {
            document.removeEventListener('mousemove', plot._phase2dFitSplitterDocListeners.move);
            document.removeEventListener('mouseup', plot._phase2dFitSplitterDocListeners.up);
            plot._phase2dFitSplitterDocListeners = null;
        }
        clearTimeout(plot._phase2dFitRecomputeTimer);
        plot._phase2dFitRecomputeTimer = null;
        clearTimeout(plot._phase2dFitVisualTimer);
        clearTimeout(plot._phase2dFitOpenTimer);
    };

    // ── Temporal pane: X(t) solid + Y(t) dashed, one per pair ───────
    proto._phase2dFitTimeDescriptors = function(plot) {
        const out = [];
        (plot.phaseTraces || []).forEach((pair, idx) => {
            if (pair.visible === false) return;
            out.push({ varName: pair.x, fileId: pair.fileId, color: pair.color, dash: 'solid', role: 'X', pairIndex: idx });
            out.push({ varName: pair.y, fileId: pair.fileId, color: pair.color, dash: '5px,1px', role: 'Y', pairIndex: idx });
        });
        return out;
    };

    proto._buildPhase2dFitTimeTraces = function(plot) {
        const descriptors = this._phase2dFitTimeDescriptors(plot);
        const plotLike = { ...plot, traces: descriptors, timeseriesStacked: false, timeseriesY2Enabled: false };
        const state = this._ensurePhase2dState(plot);
        const visualRange = state.autoRangeWarning ? this._phase2dFitActiveRange(plot) : null;
        return descriptors.map((d, idx) => {
            const built = this._buildTimeTrace(d, visualRange, plotLike, idx);
            if (!built) return null;
            if (built.type === 'scattergl') built.type = 'scatter';
            built.line = { ...(built.line || {}), color: d.color, dash: d.dash };
            built.name = `P${d.pairIndex + 1}·${d.role}: ${this._traceName(d.varName, d.fileId)}`;
            return built;
        }).filter(Boolean);
    };

    proto._buildPhase2dFitTimeLayout = function(plot) {
        const descriptors = this._phase2dFitTimeDescriptors(plot);
        const plotLike = { ...plot, traces: descriptors, timeseriesStacked: false, timeseriesY2Enabled: false };
        const layout = this._buildTimeLayout(plotLike);
        layout.shapes = this._phase2dFitSelectionShapes(plot);
        layout.margin = { ...(layout.margin || {}), t: 8 };
        layout.hovermode = 'closest';
        return layout;
    };

    proto._refreshPhase2dFitTimePlot = function(panelId, plot = this.plots.get(panelId), options = {}) {
        const timeDiv = plot?.phase2dFitTimeDiv;
        if (!timeDiv) return Promise.resolve();
        const xRange = options.preserveView ? timeDiv._fullLayout?.xaxis?.range : null;
        const yRange = (options.preserveView && options.preserveY !== false) ? timeDiv._fullLayout?.yaxis?.range : null;
        const layout = this._buildPhase2dFitTimeLayout(plot);
        if (Array.isArray(xRange)) layout.xaxis = { ...(layout.xaxis || {}), range: xRange, autorange: false };
        if (Array.isArray(yRange)) layout.yaxis = { ...(layout.yaxis || {}), range: yRange, autorange: false };
        return Plotly.react(timeDiv, this._buildPhase2dFitTimeTraces(plot), layout, this._getPlotlyConfig());
    };

    proto._refreshPhase2dFitTimeVisuals = function(panelId, plot = this.plots.get(panelId), range = null) {
        const timeDiv = plot?.phase2dFitTimeDiv;
        if (!timeDiv) return;
        const descriptors = this._phase2dFitTimeDescriptors(plot);
        if (!descriptors.length) return;
        const plotLike = { ...plot, traces: descriptors, timeseriesStacked: false, timeseriesY2Enabled: false };
        const xs = [], ys = [], indices = [];
        let plotIdx = 0;
        for (const d of descriptors) {
            const built = this._buildTimeTrace(d, range, plotLike, plotIdx);
            if (!built) continue;
            xs.push(built.x);
            ys.push(built.y);
            indices.push(plotIdx);
            plotIdx++;
        }
        if (indices.length) Plotly.restyle(timeDiv, { x: xs, y: ys }, indices);
    };

    proto._autoScalePhase2dFitTime = function(plot) {
        const timeDiv = plot?.phase2dFitTimeDiv;
        if (timeDiv) Plotly.relayout(timeDiv, { 'xaxis.autorange': true, 'yaxis.autorange': true });
    };

    // ── Temporal domain / active range (Todo/Selección) ─────────────
    proto._phase2dFitDomain = function(plot) {
        const arrays = [];
        const seen = new Set();
        for (const pair of plot?.phaseTraces || []) {
            if (seen.has(pair.fileId)) continue;
            seen.add(pair.fileId);
            const xTimes = this._getTransformedTimeDataForVariable(pair.fileId, pair.x);
            const yTimes = this._getTransformedTimeDataForVariable(pair.fileId, pair.y);
            if (xTimes?.length) arrays.push(xTimes);
            if (yTimes?.length) arrays.push(yTimes);
            // A lazy file's overview is a sample of its rows: its ends are
            // the file's, read from the metadata (as the FFT's and the
            // histogram's domain), so "Full" reaches its first and last rows.
            if (this.files?.get(pair.fileId)?.data?._duckdb) {
                const extent = this._lazyTimeExtent?.(pair.fileId);
                if (extent?.length) arrays.push(extent);
            }
        }
        return this._finiteSortedExtent(arrays);
    };

    proto._phase2dFitActiveRange = function(plot) {
        const state = this._ensurePhase2dState(plot);
        const domain = this._phase2dFitDomain(plot);
        if (state.rangeFull) {
            if (domain && Number.isFinite(domain.min) && Number.isFinite(domain.max)) return [domain.min, domain.max];
            return [0, 1];
        }
        let lo = p2dFiniteOrNull(state.x1);
        let hi = p2dFiniteOrNull(state.x2);
        if (lo === null || hi === null) { lo = domain?.min; hi = domain?.max; }
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
        if (lo > hi) [lo, hi] = [hi, lo];
        if (domain) {
            lo = Math.max(domain.min, Math.min(domain.max, lo));
            hi = Math.max(domain.min, Math.min(domain.max, hi));
        }
        return [lo, hi];
    };

    proto._ensurePhase2dFitRange = function(plot, options = {}) {
        const state = this._ensurePhase2dState(plot);
        const domain = this._phase2dFitDomain(plot);
        if (!domain) return state;
        if (options.reset || state.x1 === null || state.x2 === null) {
            state.x1 = domain.min;
            state.x2 = domain.max;
        }
        state.x1 = Math.max(domain.min, Math.min(domain.max, Number(state.x1)));
        state.x2 = Math.max(domain.min, Math.min(domain.max, Number(state.x2)));
        return state;
    };

    proto._phase2dFitUsesCalendarTime = function(plot) {
        const pair = (plot?.phaseTraces || []).find(p => p.visible !== false) || plot?.phaseTraces?.[0];
        return pair ? this._fftTimeKind(pair.fileId) === 'datetime' : false;
    };

    // ── Selection band (orange) on the temporal pane ────────────────
    proto._phase2dFitSelectionShapes = function(plot) {
        if (this._ensurePhase2dState(plot).rangeFull) return [];
        const [lo, hi] = this._phase2dFitActiveRange(plot);
        const firstPair = plot.phaseTraces?.[0];
        const timeVar = firstPair ? this._getTimeVar(firstPair.fileId) : null;
        const x0 = firstPair ? this._plotlyTimeValue(firstPair.fileId, lo, timeVar) : lo;
        const x1 = firstPair ? this._plotlyTimeValue(firstPair.fileId, hi, timeVar) : hi;
        // Green selection, matching the FFT time-range picker.
        const color = '#43a047';
        return [
            { type: 'rect', xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: 'rgba(67, 160, 71, 0.14)', line: { width: 0 }, layer: 'below' },
            { type: 'line', xref: 'x', yref: 'paper', x0, x1: x0, y0: 0, y1: 1, line: { color, width: 2 } },
            { type: 'line', xref: 'x', yref: 'paper', x0: x1, x1, y0: 0, y1: 1, line: { color, width: 2 } },
        ];
    };

    proto._updatePhase2dFitSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
        const timeDiv = plot?.phase2dFitTimeDiv;
        // `_fullLayout` is Plotly still owning this div: a relayout on one it
        // has already torn down throws inside Plotly (#399, as in the FFT).
        if (timeDiv?._fullLayout) Plotly.relayout(timeDiv, { shapes: this._phase2dFitSelectionShapes(plot) });
    };

    proto._installPhase2dFitSelectionHandlers = function(panelId, plot) {
        const timeDiv = plot?.phase2dFitTimeDiv;
        if (!timeDiv || plot._phase2dFitSelectionDiv === timeDiv) return;
        plot._phase2dFitSelectionDiv = timeDiv;
        let dragging = null;
        const hitTest = (event) => {
            if (this._ensurePhase2dState(plot).rangeFull) return null;
            if (!this._eventInsidePlotArea(timeDiv, event)) return null;
            const x = this._eventToXValue(timeDiv, event);
            if (!Number.isFinite(x)) return null;
            const domain = this._phase2dFitDomain(plot);
            if (!domain) return null;
            const [lo, hi] = this._phase2dFitActiveRange(plot);
            const xa = timeDiv._fullLayout?.xaxis;
            const span = Math.abs(this._coerceAxisValue(xa?.range?.[1]) - this._coerceAxisValue(xa?.range?.[0])) || Math.abs(hi - lo) || 1;
            const tol = Math.max((12 / (xa?._length || 1)) * span, span * 1e-6);
            if (Math.abs(x - lo) <= tol) return 'left';
            if (Math.abs(x - hi) <= tol) return 'right';
            const domainSpan = Math.abs(domain.max - domain.min) || 1;
            if (x >= lo && x <= hi && Math.abs(hi - lo) < domainSpan - tol) return 'move';
            return null;
        };
        timeDiv.addEventListener('mousemove', event => {
            if (dragging) return;
            const hit = hitTest(event);
            timeDiv.classList.toggle('fft-cursor-ew', hit === 'left' || hit === 'right');
            timeDiv.classList.toggle('fft-cursor-grab', hit === 'move');
        });
        const onDown = (event) => {
            if (event.button !== 0) return;
            const hit = hitTest(event);
            if (!hit) return;
            const x = this._eventToXValue(timeDiv, event);
            const [lo, hi] = this._phase2dFitActiveRange(plot);
            dragging = { hit, startX: x, startLo: lo, startHi: hi };
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            document.body.classList.add('fft-selection-dragging');
        };
        timeDiv.addEventListener('mousedown', onDown, true);
        const onMove = event => {
            if (!dragging || !timeDiv) return;
            const domain = this._phase2dFitDomain(plot);
            const x = this._eventToXValue(timeDiv, event);
            if (!Number.isFinite(x) || !domain) return;
            const state = this._ensurePhase2dState(plot);
            this._clearPhase2dAutoRangeNotice(plot, state);
            let lo = dragging.startLo, hi = dragging.startHi;
            if (dragging.hit === 'left') lo = x;
            else if (dragging.hit === 'right') hi = x;
            else {
                let delta = x - dragging.startX;
                if (dragging.startLo + delta < domain.min) delta = domain.min - dragging.startLo;
                if (dragging.startHi + delta > domain.max) delta = domain.max - dragging.startHi;
                lo = dragging.startLo + delta; hi = dragging.startHi + delta;
            }
            if (lo > hi) [lo, hi] = [hi, lo];
            state.x1 = Math.max(domain.min, Math.min(domain.max, lo));
            state.x2 = Math.max(domain.min, Math.min(domain.max, hi));
            this._updatePhase2dFitSelectionShapes(panelId, plot);
            this._syncPhase2dFitRangeInputs(plot);
        };
        const onUp = () => {
            if (!dragging) return;
            dragging = null;
            document.body.classList.remove('fft-selection-dragging');
            timeDiv.classList.remove('fft-cursor-ew', 'fft-cursor-grab');
            this._schedulePhase2dFitRecompute(panelId);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        plot._phase2dFitSelectionDocListeners = { move: onMove, up: onUp };
        // A finger drags the same band: see _alsoDragWithTouch (#110).
        this._alsoDragWithTouch(timeDiv, plot, '_phase2dFitSelectionTouchDiv', { hitTest, onDown, onMove, onUp });
    };

    proto._installPhase2dFitSplitterHandlers = function(panelId, plot) {
        const splitter = plot.phase2dFitContainer?.querySelector('.fft-splitter');
        if (!splitter || splitter._phase2dFitBound) return;
        splitter._phase2dFitBound = true;
        let dragging = false;
        const apply = (event) => {
            const container = plot.phase2dFitContainer;
            if (!container) return;
            const state = this._ensurePhase2dState(plot);
            const horizontal = state.layout === 'horizontal';
            const rect = container.querySelector('.fft-plot-area').getBoundingClientRect();
            const frac = horizontal
                ? (event.clientX - rect.left) / (rect.width || 1)
                : (event.clientY - rect.top) / (rect.height || 1);
            const split = Math.max(0.2, Math.min(0.8, frac));
            state.split = split;
            container.style.setProperty('--fft-split', `${Math.round(split * 1000) / 10}%`);
            if (plot.phase2dFitTimeDiv) Plotly.Plots.resize(plot.phase2dFitTimeDiv);
            if (plot.div) Plotly.Plots.resize(plot.div);
        };
        splitter.addEventListener('mousedown', event => { dragging = true; event.preventDefault(); document.body.classList.add('fft-split-dragging'); });
        const onMove = event => { if (dragging) apply(event); };
        const onUp = () => { dragging = false; document.body.classList.remove('fft-split-dragging'); };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        plot._phase2dFitSplitterDocListeners = { move: onMove, up: onUp };
    };

    // ── Topbar handlers ─────────────────────────────────────────────
    proto._setPhase2dFitLayout = function(panelId, layout) {
        const plot = this.plots.get(panelId);
        if (!plot?.phase2dFitContainer || !PHASE2D_FIT_LAYOUTS.has(layout)) return;
        this._ensurePhase2dState(plot).layout = layout;
        plot.phase2dFitContainer.classList.toggle('fft-layout-horizontal', layout === 'horizontal');
        plot.phase2dFitContainer.classList.toggle('fft-layout-vertical', layout === 'vertical');
        if (plot.phase2dFitTimeDiv) Plotly.Plots.resize(plot.phase2dFitTimeDiv);
        if (plot.div) Plotly.Plots.resize(plot.div);
    };

    proto._togglePhase2dFitTimeSeries = function(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot?.phase2dFitContainer) return;
        const state = this._ensurePhase2dState(plot);
        state.timeSeriesHidden = !state.timeSeriesHidden;
        plot.phase2dFitContainer.classList.toggle('fft-time-series-hidden', state.timeSeriesHidden);
        const btn = plot.phase2dFitContainer.querySelector('.fft-time-series-btn');
        if (btn) {
            btn.classList.toggle('active', state.timeSeriesHidden);
            btn.setAttribute('aria-pressed', String(state.timeSeriesHidden));
        }
        if (!state.timeSeriesHidden && plot.phase2dFitTimeDiv) Plotly.Plots.resize(plot.phase2dFitTimeDiv);
        if (plot.div) Plotly.Plots.resize(plot.div);
        // The pane's floating fit buttons go with it.
        this._refreshAnalysisFitButtons(plot);
    };

    proto._togglePhase2dOptions = function(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot?.phase2dFitContainer) return;
        const state = this._ensurePhase2dState(plot);
        state.optionsVisible = !state.optionsVisible;
        syncEdgeToggle(plot.phase2dFitContainer, !state.optionsVisible);
        if (plot.phase2dFitOptions) plot.phase2dFitOptions.hidden = !state.optionsVisible;
        const btn = plot.phase2dFitContainer.querySelector('.fft-options-btn');
        if (btn) {
            btn.classList.toggle('active', state.optionsVisible);
            btn.setAttribute('aria-pressed', String(state.optionsVisible));
        }
        if (plot.phase2dFitTimeDiv) Plotly.Plots.resize(plot.phase2dFitTimeDiv);
        if (plot.div) Plotly.Plots.resize(plot.div);
    };

    proto._resetPhase2dFitView = function(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot?.phase2dFitContainer) return;
        const state = this._ensurePhase2dState(plot);
        // The notice goes first, as it does when a bound is typed or Full is
        // pressed: wiping it writes a status line, and a status line notes the
        // settings of the result it reports. Written after the new range was
        // already in the state, it would report that range as the one on
        // screen before anything had been fitted over it.
        this._clearPhase2dAutoRangeNotice(plot, state);
        state.rangeFull = true;
        state.x1 = null;
        state.x2 = null;
        this._autoScalePhase2dFitTime(plot);
        // 2D pane back to autoscale (respecting 1:1) + recompute over all rows.
        if (plot.div) Plotly.relayout(plot.div, { 'xaxis.autorange': true, 'yaxis.autorange': true });
        this._schedulePhase2dFitRecompute(panelId, { immediate: true });
    };

    // The status line once nothing is computing: the auto-range pointer if
    // the range was limited, else empty.
    proto._setPhase2dFitIdleStatus = function(plot) {
        const state = this._ensurePhase2dState(plot);
        this._setPhase2dFitStatus(
            plot,
            state.autoRangeWarning ? i18n.t('phase2dFitWarningSeePanel') : '',
            state.autoRangeWarning ? 'warning' : 'muted',
            state.autoRangeWarning || '',
        );
    };

    // Cancel from the pill: every lazy pair still being fitted is kept as
    // cancelled under the key it was asked for (so a refresh does not start
    // it again), with its previous fit, whose curve stays drawn.
    proto._markPhase2dFitsCancelled = function(plot) {
        if (!plot || plot.mode !== 'phase2d' || !plot._phase2dLazyJob) return;
        if (!plot._phase2dLazyFits) plot._phase2dLazyFits = new Map();
        for (const pair of plot.phaseTraces || []) {
            if (pair.visible === false || this._phase2dPairModel(pair) === 'none' || !this._phase2dPairDeferred(plot, pair)) continue;
            const id = this._phase2dPairId(pair);
            const key = this._phase2dLazyFitKey(plot, pair);
            const cached = plot._phase2dLazyFits.get(id);
            if (cached && cached.key === key && cached.status === 'ok') continue;
            const fresh = cached?.key !== key && cached?.fit;
            const previous = fresh ? cached.fit : (cached?.previous || null);
            const previousNScope = fresh ? cached.nScope : cached?.previousNScope;
            plot._phase2dLazyFits.set(id, { key, fit: null, nScope: NaN, status: 'cancelled', previous, previousNScope });
        }
    };

    // After Cancel put the previous models and range back: each cancelled
    // pair's previous fit is the fit of those settings again, under their key.
    proto._rekeyPhase2dFitsAfterRestore = function(plot) {
        for (const pair of plot?.phaseTraces || []) {
            const id = this._phase2dPairId(pair);
            const cached = plot._phase2dLazyFits?.get(id);
            if (cached?.status !== 'cancelled' || !cached.previous) continue;
            plot._phase2dLazyFits.set(id, {
                key: this._phase2dLazyFitKey(plot, pair),
                fit: cached.previous,
                nScope: cached.previousNScope ?? NaN,
                status: 'ok',
            });
        }
    };

    proto._setPhase2dFitStatus = function(plot, message, type = 'muted', tooltip = '') {
        // While it loads, the shared computing pill with its Cancel button.
        this._noteAnalysisStatus?.(plot, type, { label: message });
        const el = plot?.phase2dFitContainer?.querySelector('.fft-status');
        if (!el) return;
        el.textContent = message || '';
        el.className = `fft-status fft-status-${type}`;
        el.title = tooltip || message || '';
    };

    proto._clearPhase2dAutoRangeNotice = function(plot, state = this._ensurePhase2dState(plot)) {
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        if (Array.isArray(state.warnings)) state.warnings = [];
        plot?.phase2dFitOptions?.querySelector('.phase2d-auto-range-warning')?.remove();
        this._setPhase2dFitStatus(plot, '', 'muted');
    };

    // ── Live-update dirty (lazy pairs only) ────────────────────────
    proto._markPhase2dFitDirty = function(panelId, message = i18n.t('phase2dFitDirty')) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        this._ensurePhase2dState(plot).dirty = true;
        this._syncPhase2dFitDirtyUi(plot);
        this._setPhase2dFitStatus(plot, message, 'warning');
        this._refreshActionBtns?.(panelId); // CSV export refuses while dirty
    };

    proto._syncPhase2dFitDirtyUi = function(plot) {
        const btn = plot?.phase2dFitContainer?.querySelector('.phase2d-fit-refresh-btn');
        if (!btn) return;
        const dirty = !!this._ensurePhase2dState(plot).dirty;
        btn.hidden = !dirty;
        btn.disabled = !dirty;
    };

    proto._refreshDirtyPhase2dFit = function(panelId) {
        const plot = this.plots.get(panelId);
        if (!plot) return;
        this._ensurePhase2dState(plot).dirty = false;
        this._syncPhase2dFitDirtyUi(plot);
        this._setPhase2dFitStatus(plot, '', 'muted');
        // Rebuild so the visual panes AND the lazy fits re-read the appended data.
        this._rebuildPanel?.(panelId);
    };

    // Debounced recompute of the fits (curves + coefficients + drawer) after a
    // Todo/Selección range change. Eager only for now.
    proto._schedulePhase2dFitRecompute = function(panelId, options = {}) {
        const plot = this.plots.get(panelId);
        if (!plot || plot.mode !== 'phase2d') return;
        clearTimeout(plot._phase2dFitRecomputeTimer);
        plot._phase2dFitRecomputeTimer = null;
        const state = this._ensurePhase2dState(plot);
        if (state.fitEnabled) this._abortStalePhase2dFitJob(plot);
        const adjusted = this._autoLimitAnalysisRange(plot, state, 'phase2d');
        if (adjusted) {
            state.timeSeriesHidden = false;
            plot.phase2dFitContainer?.classList.remove('fft-time-series-hidden');
            const timeButton = plot.phase2dFitContainer?.querySelector('.fft-time-series-btn');
            timeButton?.classList.remove('active');
            timeButton?.setAttribute('aria-pressed', 'false');
            this._updatePhase2dFitSelectionShapes(panelId, plot);
            this._syncPhase2dFitRangeInputs(plot);
        }
        // No pair carries a model yet, so nothing is being calculated. Saying
        // otherwise puts a spinner on a panel that is simply waiting for the
        // user to choose.
        const pending = this._phase2dHasSelectedFitModel(plot);
        if (pending) this._setPhase2dFitStatus(plot, i18n.t('phase2dFitCalculating'), 'loading');
        this._renderPhase2dFitDrawer(panelId, plot, { pending });
        const run = async () => {
            plot._phase2dFitRecomputeTimer = null; // fired: no longer waiting (_analysisBusy)
            if (this.plots.get(panelId) !== plot || !plot.phase2dFitContainer?.isConnected) return;
            // The OLS fits are the range-dependent cost. Measuring them ahead of
            // the redraw keeps Plotly's fixed cost out of the projection.
            const measured = this._measureAnalysisKernel(panelId, plot, () => this._computePhase2dFits(plot));
            // The measurement widened the range and rescheduled; this is stale.
            if (measured.superseded) return;
            // The range for this pass is settled, so the time view can follow it.
            this._applyPendingAnalysisFocus(plot);
            await this._rerenderPhase2dPlot(panelId, plot);
            if (this.plots.get(panelId) !== plot || !plot.phase2dFitContainer?.isConnected) return;
            this._renderPhase2dFitDrawer(panelId, plot, { results: plot._phase2dFits || [] });
            // The drawer already shows the full auto-range explanation in its
            // own box. The topbar only points at it.
            this._setPhase2dFitStatus(
                plot,
                state.autoRangeWarning ? i18n.t('phase2dFitWarningSeePanel') : '',
                state.autoRangeWarning ? 'warning' : 'muted',
                state.autoRangeWarning || '',
            );
            // Lazy pairs re-query DuckDB on release (never on every drag frame).
            if (this._hasLazyPhase2dPairs(plot)) this._refreshPhase2dLazyFits(panelId, plot);
        };
        if (options.immediate) {
            this._runAnalysisAfterPaint(
                plot,
                '_phase2dFitRecomputeRun',
                () => plot.mode === 'phase2d' && !!plot.phase2dFitContainer?.isConnected,
                run,
            );
        } else {
            plot._phase2dFitRecomputeTimer = setTimeout(run, 150);
        }
    };

    // Generic model formula + resolved coefficient values for a fit result.
    // Returns { generic: 'y = a·x + b', coeffs: [['a', '2.5'], ['b', '1.1']] }.
    proto._phase2dFitEquationParts = function(fit) {
        return fitEquationParts(fit, 'x');
    };

    // "About this fit" — the OLS methodology, in a modal (same help pattern as
    // Correlation's "About Pearson").
    proto._showPhase2dFitHelp = function() {
        Modal.alert(
            i18n.t('phase2dFitAboutTitle'),
            `<div class="help-doc">${i18n.t('phase2dFitOlsHelp')}${i18n.t('fitExpFamilyHelp')}${i18n.t('fitDampedSineHelp')}</div>`,
            { html: true, icon: false, className: 'modal-dialog-help phase2d-fit-help-dialog' },
        );
    };

    // Explains each goodness-of-fit metric (Pearson r, R², RMSE, N).
    proto._showPhase2dFitMetricsHelp = function() {
        Modal.alert(
            i18n.t('phase2dFitMetricsHelpTitle'),
            `<div class="help-doc">${i18n.t('phase2dFitMetricsHelpBody')}</div>`,
            { html: true, icon: false, className: 'modal-dialog-help phase2d-fit-help-dialog' },
        );
    };

    proto._phase2dFitWarningText = function(fit, lazy, lazyStatus) {
        if (!fit) {
            if (lazy) {
                if (lazyStatus === 'cancelled') return i18n.t('analysisCancelled');
                if (lazyStatus === 'error') return i18n.t('phase2dFitLazyError');
                if (lazyStatus === 'noRegr' || lazyStatus === 'noSql') return i18n.t('phase2dFitLazyNoRegr');
                if (lazyStatus === 'undefined') return i18n.t('phase2dFitNoData');
                return i18n.t(lazy === 'memory' ? 'phase2dFitCalculating' : 'phase2dFitLazyPending');
            }
            return i18n.t('phase2dFitNoData');
        }
        const map = {
            'insufficient-n': i18n.t('phase2dFitInsufficientN'),
            'x-constant': i18n.t('phase2dFitXConstant'),
            'y-constant': i18n.t('phase2dFitYConstant'),
            'out-of-range': i18n.t('fitOutOfRange'),
            'singular': i18n.t('phase2dFitSingular'),
            'coefficient-overflow': i18n.t('fitCoefficientOverflow'),
        };
        return fit.warning ? (map[fit.warning] || fit.warning) : '';
    };

    // Render the options/results drawer inside the shell. Order (per spec):
    // 1) temporal range, 2) pair selector, 3) fit type (+ help), 4) the selected
    // pair's equation / metrics. Each pair carries its own model, so switching
    // the pair selector shows/edits that pair's fit.
    proto._renderPhase2dFitDrawer = function(panelId, plot = this.plots.get(panelId), options = {}) {
        const drawer = plot?.phase2dFitOptions;
        if (!drawer) return;
        const state = this._ensurePhase2dState(plot);
        const results = options.results || (options.pending ? [] : this._computePhase2dFits(plot));
        const fmt = (v, d = 4) => (Number.isFinite(v) ? v.toPrecision(d) : 'N/A');

        drawer.replaceChildren();
        if (state.autoRangeWarning) {
            // Same boxed style every other analysis drawer uses, not the bare
            // red line reserved for a per-fit remark.
            const notice = document.createElement('div');
            notice.className = 'fft-message fft-message-warning phase2d-auto-range-warning';
            notice.setAttribute('role', 'alert');
            notice.textContent = state.autoRangeWarning;
            drawer.appendChild(notice);
        }

        // ── 1) Temporal range: Todo / Selección (mirrors FFT/Correlation) ──
        const domain = this._phase2dFitDomain(plot);
        const usesCalendar = this._phase2dFitUsesCalendarTime(plot);
        // The shared range block (analysis-range-methods.js), the one every
        // analysis has.
        const writeBound = (key, value, { recompute = true } = {}) => {
            this._clearPhase2dAutoRangeNotice(plot, state);
            state[key] = value;
            this._ensurePhase2dFitRange(plot);
            this._updatePhase2dFitSelectionShapes(panelId, plot);
            if (recompute) this._schedulePhase2dFitRecompute(panelId, { immediate: true });
        };
        drawer.appendChild(this._buildAnalysisRangeSection({
            prefix: 'p2d',
            rangeFull: state.rangeFull,
            lo: state.x1,
            hi: state.x2,
            domain,
            calendar: usesCalendar,
            onMode: (isFull) => this._setPhase2dFitRangeMode(panelId, isFull),
            onType: (key, value) => {
                writeBound(key, value);
                this._syncPhase2dFitRangeInputs(plot);
            },
            onSlide: (key, value) => {
                writeBound(key, value, { recompute: false });
                this._syncPhase2dFitRangeInputs(plot, { skipSliders: true });
            },
            onCommit: () => this._schedulePhase2dFitRecompute(panelId),
        }));

        // ── 2) Pair selector — full width, ellipsis on overflow, full name in
        // the tooltip. Lets the user fit different pairs independently. ──
        const visiblePairs = (plot.phaseTraces || []).filter(p => p.visible !== false);
        if (!visiblePairs.length) {
            const empty = document.createElement('p');
            empty.className = 'phase2d-fit-empty';
            empty.textContent = i18n.t('phase2dFitNoPairs');
            drawer.appendChild(empty);
            return;
        }
        const activeIdx = Math.max(0, Math.min(visiblePairs.length - 1, state.activePairIndex | 0));
        state.activePairIndex = activeIdx;
        const activePair = visiblePairs[activeIdx];

        const pairField = document.createElement('div');
        pairField.className = 'phase2d-fit-field';
        const pairLbl = document.createElement('span');
        pairLbl.className = 'phase2d-fit-field-label';
        pairLbl.textContent = i18n.t('phase2dFitPair');
        const pairSelect = document.createElement('select');
        pairSelect.className = 'phase2d-fit-pair-select';
        pairSelect.setAttribute('aria-label', i18n.t('phase2dFitPair'));
        visiblePairs.forEach((p, i) => {
            const label = this._phase2dFitPairLabel(plot, p);
            const opt = document.createElement('option');
            opt.value = String(i);
            opt.textContent = label;
            opt.title = label;
            if (i === activeIdx) opt.selected = true;
            pairSelect.appendChild(opt);
        });
        pairSelect.title = this._phase2dFitPairLabel(plot, activePair);
        pairSelect.addEventListener('change', () => {
            state.activePairIndex = Number(pairSelect.value) || 0;
            this._renderPhase2dFitDrawer(panelId, plot, { results: plot._phase2dFits || [] });
        });
        pairField.append(pairLbl, pairSelect);
        drawer.appendChild(pairField);

        // ── 3) Fit type dropdown (None / Linear / Quadratic) for the active pair
        // + "About this fit" help. None disables the result block below. ──
        const model = this._phase2dPairModel(activePair);
        const typeField = document.createElement('div');
        typeField.className = 'phase2d-fit-field phase2d-fit-type-field';
        const typeLbl = document.createElement('span');
        typeLbl.className = 'phase2d-fit-field-label';
        typeLbl.textContent = i18n.t('phase2dFitType');
        const typeSelect = document.createElement('select');
        typeSelect.className = 'phase2d-fit-type-select';
        typeSelect.setAttribute('aria-label', i18n.t('phase2dFitType'));
        FIT_MODEL_OPTIONS.forEach(({ id: m, key }) => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = i18n.t(key);
            if (m === model) opt.selected = true;
            typeSelect.appendChild(opt);
        });
        typeSelect.addEventListener('change', () => this._setPhase2dFitModel(panelId, typeSelect.value));
        const aboutBtn = document.createElement('button');
        aboutBtn.type = 'button';
        aboutBtn.className = 'fft-help-btn';
        aboutBtn.textContent = '?';
        aboutBtn.title = i18n.t('phase2dFitAboutTitle');
        aboutBtn.setAttribute('aria-label', i18n.t('phase2dFitAboutTitle'));
        aboutBtn.addEventListener('click', () => this._showPhase2dFitHelp());
        typeField.append(typeLbl, typeSelect, aboutBtn);
        drawer.appendChild(typeField);

        // ── 4) Result of the selected pair (disabled when model is None) ──
        if (model === 'none') {
            const hint = document.createElement('p');
            hint.className = 'phase2d-fit-empty';
            hint.textContent = i18n.t('phase2dFitSelectModel');
            drawer.appendChild(hint);
            return;
        }

        const resultsHead = document.createElement('div');
        resultsHead.className = 'phase2d-fit-results-head';
        const title = document.createElement('h3');
        title.className = 'phase2d-fit-drawer-title';
        title.textContent = i18n.t('phase2dFitResultsTitle');
        const metricsHelpBtn = document.createElement('button');
        metricsHelpBtn.type = 'button';
        metricsHelpBtn.className = 'fft-help-btn';
        metricsHelpBtn.textContent = '?';
        metricsHelpBtn.title = i18n.t('phase2dFitMetricsHelpTitle');
        metricsHelpBtn.setAttribute('aria-label', i18n.t('phase2dFitMetricsHelpTitle'));
        metricsHelpBtn.addEventListener('click', () => this._showPhase2dFitMetricsHelp());
        // What the block below says, as text, for a report or a notebook:
        // the pair, the model, its coefficients and how well it fits.
        const copyLines = [];
        const copyBtn = createCopyButton(() => copyLines.join('\n'), { className: 'phase2d-fit-copy-btn' });
        resultsHead.append(title, metricsHelpBtn, copyBtn);
        drawer.appendChild(resultsHead);

        const r = results.find(res => res.pair === activePair) || {};
        const block = document.createElement('div');
        block.className = 'phase2d-fit-result';
        const ok = r.fit && r.fit.status === 'ok';
        if (ok) {
            // Generic formula (a bit larger), then the resolved coefficients.
            const parts = this._phase2dFitEquationParts(r.fit);
            const eq = document.createElement('div');
            eq.className = 'phase2d-fit-equation';
            eq.textContent = parts.generic;
            block.appendChild(eq);
            const coeffs = document.createElement('div');
            coeffs.className = 'phase2d-fit-coeffs';
            for (const [k, v] of parts.coeffs) {
                const row = document.createElement('div');
                row.className = 'phase2d-fit-coeff';
                const kEl = document.createElement('span');
                kEl.className = 'phase2d-fit-coeff-k';
                kEl.textContent = k;
                const vEl = document.createElement('span');
                vEl.className = 'phase2d-fit-coeff-v';
                vEl.textContent = `= ${v}`;
                row.append(kEl, vEl);
                coeffs.appendChild(row);
            }
            block.appendChild(coeffs);

            const stats = document.createElement('dl');
            stats.className = 'phase2d-fit-stats';
            const rows = [];
            // A power fit is a line in log-log: its r, R² and RMSE are that
            // line's, and say so (RMSE in decades).
            const logLog = r.fit.model === 'power';
            if (r.fit.model === 'linear' || logLog) rows.push([i18n.t(logLog ? 'phase2dFitPearsonRLog' : 'phase2dFitPearsonR'), fmt(r.fit.r)]);
            rows.push([i18n.t(logLog ? 'phase2dFitRSquaredLog' : 'phase2dFitRSquared'), fmt(r.fit.r2)]);
            rows.push([i18n.t(logLog ? 'phase2dFitRmseLog' : 'phase2dFitRmse'), fmt(r.fit.rmse)]);
            rows.push([i18n.t('phase2dFitN'), `${r.fit.n}${r.fit.nExcluded ? ` (−${r.fit.nExcluded})` : ''}`]);
            for (const [k, v] of rows) {
                const dt = document.createElement('dt'); dt.textContent = k;
                const dd = document.createElement('dd'); dd.textContent = v;
                stats.append(dt, dd);
            }
            block.appendChild(stats);
            copyLines.push(
                this._phase2dFitPairLabel(plot, activePair),
                parts.generic,
                ...parts.coeffs.map(([k, v]) => `${k} = ${v}`),
                ...rows.map(([k, v]) => `${k}: ${v}`),
            );
        }
        // Nothing worked out yet (or the fit failed): nothing worth copying.
        copyBtn.disabled = !copyLines.length;

        const warn = options.pending
            ? i18n.t('phase2dFitCalculating')
            : this._phase2dFitWarningText(r.fit, r.lazy && r.inMemory ? 'memory' : r.lazy, r.lazyStatus);
        if (warn) {
            const w = document.createElement('div');
            w.className = 'phase2d-fit-warning';
            w.setAttribute('role', 'alert');
            w.textContent = warn;
            block.appendChild(w);
        }
        drawer.appendChild(block);
    };

    // Refresh the Start/End inputs + sliders from state without stealing focus.
    proto._syncPhase2dFitRangeInputs = function(plot, options = {}) {
        const panel = plot?.phase2dFitOptions;
        if (!panel) return;
        const state = this._ensurePhase2dState(plot);
        // `skipSliders`: a slider being dragged is what wrote these numbers.
        this._syncAnalysisRangeSection(panel, {
            prefix: 'p2d',
            rangeFull: state.rangeFull,
            lo: state.x1,
            hi: state.x2,
            domain: this._phase2dFitDomain(plot),
            calendar: this._phase2dFitUsesCalendarTime(plot),
            skipRole: options.skipSliders ? 'slider' : null,
        });
    };

    // ── CSV export (fit summary / fit curve / displayed points) ─────
    proto._exportPhase2dFitCsv = async function(panelId, plot = this.plots.get(panelId), options = {}) {
        if (!plot || plot.mode !== 'phase2d') return;
        const state = this._ensurePhase2dState(plot);
        // A stale lazy fit must not be exported as if it were current.
        if (state.dirty) {
            Modal.alert(i18n.t('exportCsv'), i18n.t('phase2dFitCsvDirty'), { icon: false });
            return;
        }
        // options.table (an AI assistant's export) names the table: no question.
        const choice = ['summary', 'curve', 'displayed'].includes(options.table) ? options.table : await Modal.choice(i18n.t('phase2dFitCsvChooseMsg'), {
            title: i18n.t('phase2dFitCsvChooseTitle'),
            icon: false,
            choices: [
                { text: i18n.t('phase2dFitCsvSummary'), value: 'summary', className: 'modal-btn-confirm', autoFocus: true },
                { text: i18n.t('phase2dFitCsvCurve'), value: 'curve', className: 'modal-btn-cancel' },
                { text: i18n.t('phase2dFitCsvDisplayed'), value: 'displayed', className: 'modal-btn-cancel' },
            ],
        });
        if (!choice) return;
        let out;
        if (choice === 'summary') out = this._phase2dFitSummaryCsv(plot);
        else if (choice === 'curve') out = this._phase2dFitCurveCsv(plot);
        else out = this._phase2dFitDisplayedCsv(plot);
        if (!out) return;
        // The export dialog owns the file name; each fit export still adds the
        // suffix that says which of the three it is.
        const suffix = { summary: 'summary', curve: 'curve', displayed: 'displayed_visual_sample' }[choice];
        const filename = options.baseName ? `${options.baseName}_${suffix}.csv` : out.filename;
        return this._downloadCsvColumns(out.headers, out.columns, filename);
    };

    proto._downloadCsvColumns = function(headers, columns, filename) {
        if (!columns.length) return;
        const nRows = Math.max(0, ...columns.map(c => c.length));
        const rows = [headers.join(',')];
        for (let i = 0; i < nRows; i++) rows.push(columns.map(c => (c[i] !== undefined ? c[i] : '')).join(','));
        const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
        // Shared or downloaded, as the export dialog was asked (export-methods.js).
        return this._saveExportBlob(blob, filename);
    };

    // Shared CSV helpers. Cell escaping itself lives in utils/csv-cell.js, which
    // also keeps a file-derived name from reaching a spreadsheet as a formula.
    proto._phase2dVarUnit = function(fileId, varName) {
        const v = this.files.get(fileId)?.data?.variables?.[varName];
        return v ? this._extractUnit(v.description) : '';
    };
    proto._phase2dDisplayedVisual = function(plot, pair) {
        return (this._phase2dRangeLimitedVisual?.(plot, pair))
            || this._phaseVisualDataForTrace(plot, pair)
            || { x: [], y: [] };
    };

    // 1) Fit summary — one row per visible pair with the exact fit results.
    proto._phase2dFitSummaryCsv = function(plot) {
        const results = this._computePhase2dFits(plot);
        if (!results.length) return null;
        const state = this._ensurePhase2dState(plot);
        const scope = state.rangeFull ? 'all' : 'selection';
        const selStart = state.rangeFull ? '' : (state.x1 ?? '');
        const selEnd = state.rangeFull ? '' : (state.x2 ?? '');
        const esc = csvValueCell;
        // Kept as a number so the escaper can tell -0.5 (data) from a
        // file-derived name that merely opens with a minus sign (a formula).
        const num = (v) => (Number.isFinite(v) ? v : '');
        const fitOf = (r, key) => (r.fit && r.fit.status === 'ok' ? r.fit[key] : NaN);
        const displayedCount = (r) => {
            const vis = this._phase2dDisplayedVisual(plot, r.pair);
            return Math.min(vis.x?.length || 0, vis.y?.length || 0);
        };
        const fields = [
            ['pair_index', (r, i) => i + 1],
            ['file', (r) => this.files.get(r.pair.fileId)?.name ?? r.pair.fileId ?? ''],
            ['x', (r) => this._variableLabel(r.pair.x, r.pair.fileId)],
            ['y', (r) => this._variableLabel(r.pair.y, r.pair.fileId)],
            ['x_unit', (r) => this._phase2dVarUnit(r.pair.fileId, r.pair.x)],
            ['y_unit', (r) => this._phase2dVarUnit(r.pair.fileId, r.pair.y)],
            ['temporal_scope', () => scope],
            ['selection_start', () => selStart],
            ['selection_end', () => selEnd],
            ['model', (r) => r.model],
            ['n_scope', (r) => num(r.nScope)],
            ['n_pair', (r) => num(fitOf(r, 'n'))],
            ['n_excluded', (r) => num(fitOf(r, 'nExcluded'))],
            ['n_displayed', (r) => num(displayedCount(r))],
            ['min_x', (r) => num(fitOf(r, 'minX'))],
            ['max_x', (r) => num(fitOf(r, 'maxX'))],
            ...FIT_CSV_COEFFICIENTS.map(([header, models, key]) => (
                [header, (r) => (fitCsvCoefficient(r.model, models) ? num(fitOf(r, key)) : '')]
            )),
            ['center_x', (r) => (r.model === 'quadratic' ? num(fitOf(r, 'centerX')) : '')],
            ['scale_x', (r) => (r.model === 'quadratic' ? num(fitOf(r, 'scaleX')) : '')],
            // For a power fit, r / R² / RMSE are those of the log-log line.
            ['pearson_r', (r) => (r.model === 'linear' || r.model === 'power' ? num(fitOf(r, 'r')) : '')],
            ['r_squared', (r) => num(fitOf(r, 'r2'))],
            ['rmse', (r) => num(fitOf(r, 'rmse'))],
            // A lazy file's pairs are fitted exactly in DuckDB: once the fit is
            // in, its status is the fit's, as in memory; until then, pending.
            ['status', (r) => (r.model === 'none' ? 'none' : (r.fit?.status ?? 'pending'))],
            ['warning', (r) => r.fit?.warning ?? ''],
        ];
        const headers = [];
        const columns = [];
        for (const [header, fn] of fields) {
            headers.push(header);
            columns.push(results.map((r, i) => esc(fn(r, i))));
        }
        return { headers, columns, filename: 'phase2d_fit_summary.csv' };
    };

    // 2) Fit curve — long format, 200 points per fitted pair (no extrapolation).
    proto._phase2dFitCurveCsv = function(plot) {
        const results = this._computePhase2dFits(plot);
        const esc = csvValueCell;
        const pairIdx = [];
        const pairCol = [];
        const modelCol = [];
        const xCol = [];
        const yCol = [];
        results.forEach((r, i) => {
            if (!r.curve || !r.curve.x.length) return;
            for (let k = 0; k < r.curve.x.length; k++) {
                pairIdx.push(i + 1);
                pairCol.push(esc(r.label));
                modelCol.push(r.model);
                xCol.push(r.curve.x[k]);
                yCol.push(r.curve.y[k]);
            }
        });
        if (!xCol.length) return null;
        return {
            headers: ['pair_index', 'pair', 'model', 'x', 'y_predicted'],
            columns: [pairIdx, pairCol, modelCol, xCol, yCol],
            filename: 'phase2d_fit_curve.csv',
        };
    };

    // 3) Displayed points — the VISUAL sample actually drawn (may be downsampled;
    // never the exact fitted rows). Long format, labelled as a visual sample.
    proto._phase2dFitDisplayedCsv = function(plot) {
        const pairs = (plot.phaseTraces || []).filter(p => p.visible !== false);
        if (!pairs.length) return null;
        const esc = csvValueCell;
        const pairIdx = [];
        const pairCol = [];
        const xCol = [];
        const yCol = [];
        pairs.forEach((pair, i) => {
            const vis = this._phase2dDisplayedVisual(plot, pair);
            const n = Math.min(vis.x?.length || 0, vis.y?.length || 0);
            const label = this._phase2dFitPairLabel(plot, pair);
            for (let k = 0; k < n; k++) {
                pairIdx.push(i + 1);
                pairCol.push(esc(label));
                xCol.push(vis.x[k]);
                yCol.push(vis.y[k]);
            }
        });
        if (!xCol.length) return null;
        return {
            headers: ['pair_index', 'pair', 'x_displayed_visual', 'y_displayed_visual'],
            columns: [pairIdx, pairCol, xCol, yCol],
            filename: 'phase2d_fit_displayed_visual_sample.csv',
        };
    };
}
