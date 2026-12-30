// What get_state answers: what is open in the app, as names, units, counts,
// ranges and settings — never the values of a signal (docs/ai-control-design.md,
// section 5). Read from what the app already holds, so it costs no pass over
// the data: on a lazy file the row count and the ends of the time axis are the
// file's (_lazyTimeExtent), not those of the overview in memory.

import { senderLabel } from '../app/incoming-data.js';
import { ANALYSIS_PARAMS, SCHEMA_DEFS } from './command-catalog.js';
import { axisValueOut, fingerprint } from './result-summary.js';
import { plotTypeOf } from '../plots/plot-type-gallery.js';
import i18n from '../i18n/index.js';

const TEXT_LIMIT = 200;
// A status line and its warnings are the app's own text, and often what the
// model must pass on (what to select, what to change): cut short, the advice
// at their end was lost (#591). Several signals' warnings add up, hence room.
const STATUS_LIMIT = 1000;
const clip = (text, limit = TEXT_LIMIT) => {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
};

// The settings of an analysis the model can set, as the catalog names them.
const ANALYSIS_SETTINGS = Object.fromEntries(Object.entries(ANALYSIS_PARAMS)
    .map(([mode, def]) => [mode, Object.keys(SCHEMA_DEFS[def].properties)]));
// Where each analysis keeps its state on the plot.
const STATE_KEY = {
    fft: 'fft', histogram: 'histogram', heatmap: 'heatmap', 'temporal-profile': 'temporalProfile', integral: 'integral',
    'curve-fit': 'curveFit', trend: 'trend', correlation: 'correlation', 'phase2d-fit': 'phase2d',
};
// The analyses with a range per fit (segment) rather than one range.
const LIST_ANALYSES = new Set(['curve-fit', 'trend']);
// An item's own range, as the model reads it.
const itemRange = (item, kind) => (item.rangeFull
    ? { full: true }
    : { start: axisValueOut(Number(item.x1), kind), end: axisValueOut(Number(item.x2), kind) });
const itemSignal = item => (item.varName ? { file: item.fileId, name: item.varName } : null);
// A setting the state keeps in another shape: the profile's bin width is per
// period; a fit's (segment's) signal and range are the app's own fields.
const DERIVED_SETTING = {
    'temporal-profile': { resolutionMinutes: state => state.resolutionByPeriod?.[state.period] ?? null },
    'curve-fit': {
        fits: (state, kind) => (state.fits || []).map(fit => ({ signal: itemSignal(fit), model: fit.model, range: itemRange(fit, kind) })),
    },
    // One model per pair, in their order: each pair keeps its own.
    'phase2d-fit': { models: (state, kind, plot) => (plot.phaseTraces || []).map(pair => pair.fitModel || 'none') },
    trend: {
        segments: (state, kind) => (state.segments || []).map(segment => ({
            signal: itemSignal(segment),
            range: itemRange(segment, kind),
            ...(segment.bandOn ? { band: { lower: segment.lower, upper: segment.upper } } : {}),
            expModel: segment.expModel || 'none',
        })),
        curves: state => ({ ...state.curves }),
    },
};

/** The panels in reading order (the layout's own order). */
export function panelIds(app) {
    const layout = app.layoutManager;
    if (!layout?.root) return [];
    return layout._collectPanelIds(layout.root).map(String);
}

export function panelElement(panelId) {
    if (typeof document === 'undefined') return null;
    return document.querySelector(`#plots-area .layout-panel[data-id="${panelId}"]`)
        || document.querySelector(`.layout-panel[data-id="${panelId}"]`);
}

/** The plot "active" names: the one a command last touched, the phone layout's, or the first. */
export function activePanelId(app) {
    const ids = panelIds(app);
    const last = app._aiState?.lastPanelId;
    if (last && ids.includes(String(last))) return String(last);
    if (app._compactIsActive?.()) {
        const id = app._compactActivePanelId?.();
        if (id !== null && id !== undefined && ids.includes(String(id))) return String(id);
    }
    return ids[0] || null;
}

// The id the plot manager keys the panel by (the layout's ids are strings).
export function plotKey(app, panelId) {
    const pm = app.plotManager;
    for (const key of pm.plots.keys()) if (String(key) === String(panelId)) return key;
    return panelId;
}

/** The kind of a file's x axis as a command reads and writes it. */
export function timeKindOf(app, fileId) {
    try {
        return app.plotManager._seenTimeKind?.(fileId) || 'seconds';
    } catch (_) {
        return 'seconds';
    }
}

function fileFormat(entry, pmEntry) {
    if (entry?.python) return 'python';
    const metadata = pmEntry?.data?.metadata || {};
    const ext = String(entry?.extension || '').replace(/^\./, '').toLowerCase();
    return ext || metadata.format || 'dataset';
}

/** A file's time axis: its name, kind, unit and ends (a lazy file's own ends). */
export function fileTimeSummary(app, fileId, info = null, exactExtent = undefined) {
    info = info || app.plotManager._seenColumnsInfo?.(fileId) || null;
    const pm = app.plotManager;
    const kind = info?.timeKind || timeKindOf(app, fileId);
    let start = null;
    let end = null;
    try {
        // A lazy file's ends are the file's, never the overview's: read from
        // the file when a crop leaves its first and last rows out
        // (lazyTimeExtents, which the caller awaits first).
        const lazyExtent = info?.lazy
            ? (exactExtent !== undefined ? exactExtent : pm._lazyTimeExtent?.(fileId))
            : null;
        const time = info?.lazy ? null : pm._getTransformedTimeData(fileId);
        if (lazyExtent?.length) {
            // The file's own ends: the overview is a sample of its rows.
            start = Math.min(Number(lazyExtent[0]), Number(lazyExtent[1]));
            end = Math.max(Number(lazyExtent[0]), Number(lazyExtent[1]));
        } else if (time?.length) {
            const extent = pm._finiteExtent([time], { cache: true });
            start = extent?.min;
            end = extent?.max;
        }
    } catch (_) { /* a file without a time axis */ }
    let unit = '';
    try { unit = pm._timeAxisModel(fileId).unit || ''; } catch (_) { unit = ''; }
    return {
        name: info?.timeName || 'time',
        kind,
        unit: kind === 'calendar' ? 'datetime' : unit,
        start: axisValueOut(start, kind),
        end: axisValueOut(end, kind),
    };
}

/**
 * A file's variables as get_state and list_variables list them: name, unit,
 * and what sets one apart (a parameter, not plottable and why, made in the
 * app). Names and units come from the file: data, clipped.
 */
export function variableRows(app, fileId, info = null) {
    const pm = app.plotManager;
    const data = pm.files.get(fileId)?.data;
    if (!data) return [];
    const seen = info || pm._seenColumnsInfo?.(fileId) || null;
    return (seen?.variables || []).map(({ name, unit, reason }) => {
        const variable = data.variables?.[name] || {};
        const row = { name: clip(name), unit: clip(unit, 40) };
        if (variable.kind === 'parameter') row.kind = 'parameter';
        if (reason) row.not_plottable = reason; // text, own-index, no-source
        if (variable.formula || variable.derived || variable.dataTool) row.made_in_app = true;
        return row;
    });
}

function fileSummary(app, fileId, { detail, lazyExtents = null }) {
    const pm = app.plotManager;
    const pmEntry = pm.files.get(fileId);
    const entry = app.files?.get(fileId);
    const data = pmEntry?.data;
    if (!data) return null;
    const info = pm._seenColumnsInfo?.(fileId) || null;
    const lazy = !!data._duckdb;
    const limit = detail === 'full' ? 200 : 20;
    const variables = variableRows(app, fileId, info);
    const summary = {
        id: fileId,
        name: clip(app._fileDisplayName?.(entry) || pmEntry.name || fileId, 120),
        format: fileFormat(entry, pmEntry),
        mode: lazy ? 'lazy' : 'memory',
    };
    // Sent by another web app: there is no file on disk, so nothing to reload.
    if (entry?.received) summary.received_from = clip(senderLabel(entry.received.origin), 120);
    // What that app said of how to read it (separator, time column…): the rest was found in the file.
    if (entry?.received?.declared?.length) summary.format_declared_by_sender = [...entry.received.declared];
    if (lazy && data.metadata?.lazyReason) summary.lazy_reason = data.metadata.lazyReason;
    // Over the memory-saving limit, yet whole: the mode cannot read its form.
    if (!lazy && data.metadata?.wholeReason) {
        summary.memory_reason = data.metadata.wholeReason === 'encoding'
            ? 'over the memory-saving limit, but its text is not UTF-8: only the in-memory reader takes it'
            : 'over the memory-saving limit, but its columns are not split by one delimiter character (aligned with spaces): only the in-memory reader takes it';
    }
    summary.rows = info?.rows ?? null;
    summary.rows_exact = info?.rowsExact ?? null;
    summary.time = fileTimeSummary(app, fileId, info, lazyExtents?.has(fileId) ? lazyExtents.get(fileId) : undefined);
    summary.variables = {
        count: variables.length,
        first: variables.slice(0, limit),
    };
    if (variables.length > limit) {
        summary.variables.more = `${variables.length - limit} more: list_variables(file="${fileId}", offset=${limit})`;
    }
    if (pm.activeFileId === fileId) summary.active = true;
    // A gridded dataset (NetCDF, GRIB): its map, set_map.
    if (entry?.gridded) {
        const view = app._griddedState?.().views.get(fileId);
        summary.gridded = {
            map_open: app._griddedState?.().visibleFileId === fileId,
            places: (view?.groups || []).map(group => group.tag),
        };
    }
    return summary;
}

/** The plot type (a key of the gallery) and the analysis that is on. */
export function plotType(app, plot) {
    const mode = plot?.mode || 'timeseries';
    const type = plotTypeOf(mode, plot?.stateAnimDim)?.key || mode;
    const analysis = app.plotManager._activeAnalysisId?.(plot) || 'none';
    return { type, analysis };
}

/** The file whose time axis a plot's x axis is. */
export function plotTimeFile(app, plot) {
    const pm = app.plotManager;
    // Correlation's time pane is its first pair's file's axis.
    if (plot?.mode === 'correlation') return plot.phaseTraces?.[0]?.fileId || null;
    return pm._primaryTimeFileId?.(plot) || plot?.traces?.[0]?.fileId || null;
}

/** The x range a plot shows, in the axis units, or null. */
export function plotXRange(app, plot) {
    const axis = plot?.div?._fullLayout?.xaxis;
    if (!axis || !Array.isArray(axis.range)) return null;
    const fileId = plotTimeFile(app, plot);
    const kind = fileId ? timeKindOf(app, fileId) : 'seconds';
    const [a, b] = axis.range.map(v => app.plotManager._coerceAxisValue?.(v) ?? Number(v));
    return { start: axisValueOut(a, kind), end: axisValueOut(b, kind), zoomed: axis.autorange === false };
}

/** The settings, range and status of a plot's analysis. */
export function analysisSummary(app, panelId, plot) {
    // The 2D fit is not a mode: the 2D plot with its fit workspace open.
    const mode = plot?.mode === 'phase2d' && plot.phase2d?.fitEnabled ? 'phase2d-fit' : plot?.mode;
    const pm = app.plotManager;
    const out = {};
    const stateKey = STATE_KEY[mode];
    if (stateKey && plot[stateKey]) {
        const state = plot[stateKey];
        const fileId = plotTimeFile(app, plot);
        const kind = fileId ? timeKindOf(app, fileId) : 'seconds';
        const derived = DERIVED_SETTING[mode] || {};
        // Correlation has none of its own: only its range.
        if (ANALYSIS_SETTINGS[mode].length) out.settings = Object.fromEntries(ANALYSIS_SETTINGS[mode]
            .map(key => [key, derived[key] ? derived[key](state, kind, plot) : (state[key] ?? null)]));
        if (!LIST_ANALYSES.has(mode)) out.range = state.rangeFull !== false
            ? { full: true }
            : { start: axisValueOut(Number(state.x1), kind), end: axisValueOut(Number(state.x2), kind) };
        if (state.autoRangeLimited && out.range) out.range.limited_automatically = true;
        const warnings = Array.isArray(state.warnings) ? state.warnings : [];
        if (warnings.length) out.warnings = warnings.slice(0, 5).map(text => clip(text, STATUS_LIMIT));
    }
    const busy = !!pm._analysisBusy?.(plot);
    out.status = busy ? 'computing' : (plot._analysisLastStatus === 'error' ? 'error' : 'done');
    const panel = panelElement(panelId);
    // The line shown may only point at the side panel ("Warning: see message
    // in the … side panel"); the message itself is in its title.
    const statusEl = panel?.querySelector('.fft-status, .hist-status, .heatmap-status');
    const statusText = statusEl?.title?.trim() || statusEl?.textContent;
    if (statusText && statusText.trim()) out.status_text = clip(statusText, STATUS_LIMIT);
    return out;
}

// What a state animation's "derivative_from" says, per source of the
// derivative (plots/methods/state-derivative-methods.js).
const DERIVATIVE_FROM = { der: 'file', match: 'match', calc: 'computed', computed: 'computed', signal: 'signal', none: 'none' };

/**
 * The state variables of a state animation, each with where its arrow of
 * dx/dt reads the derivative: `derivative` (the signal read; null when it is
 * computed or there is none), `derivative_from` and, when the user or an
 * assistant chose it, `derivative_chosen`.
 */
export function animationState(plot) {
    const slots = plot?.stateSlots;
    if (plot?.mode !== 'state-anim' || !slots?.x?.length) return [];
    const dim = plot.stateAnimDim || 2;
    const complete = slots.x.length >= dim;
    return slots.x.slice(0, dim).map((name, i) => {
        if (!complete) return { file: slots.fileId, name };
        const source = slots.dxSource?.[i] || (slots.dx?.[i] ? 'der' : 'calc');
        return {
            file: slots.fileId,
            name,
            derivative: slots.dx?.[i] || null,
            derivative_from: DERIVATIVE_FROM[source],
            ...(['signal', 'computed', 'none'].includes(source) ? { derivative_chosen: true } : {}),
        };
    });
}

function plotSummary(app, panelId, index, activeId, { detail }) {
    const pm = app.plotManager;
    const plot = pm.plots.get(plotKey(app, panelId));
    const { type, analysis } = plotType(app, plot);
    const summary = { id: String(panelId), index };
    if (String(panelId) === String(activeId)) summary.active = true;
    summary.type = type;
    summary.analysis = analysis;
    const signals = plotSignals(app, plot, { detail });
    summary.signals = signals;
    // A state animation lists no signals: its state variables, each with
    // where dx/dt reads its derivative (set_animation changes it).
    const state = animationState(plot);
    if (state.length) summary.state = state;
    // A file in memory-saving mode: which of its rows the animation plays.
    const played = state.length ? pm._stateAnimationRows?.(plot) : null;
    if (played && played.source !== 'memory' && plot.div) {
        summary.state_rows = {
            source: played.source,
            frames: played.frames,
            ...(played.rows !== null ? { file_rows: played.rows } : {}),
            ...(played.step ? { step: played.step } : {}),
            ...(played.source === 'overview' ? { why: played.why } : {}),
        };
    }
    if (!signals.length && !state.length) summary.empty = true;
    const range = plotXRange(app, plot);
    if (range) summary.x_range = range;
    if (analysis !== 'none') summary.analysis_state = analysisSummary(app, panelId, plot);
    // The audio strip, when it is open (set_audio reads the rest).
    if (plot?.audio?.open) summary.audio = { open: true, playing: !!pm._audioPanelIsPlaying?.(plot) };
    if (detail === 'full' && plot) {
        const options = plotOptionsSummary(app, plot);
        if (options) summary.options = options;
    }
    return summary;
}

// A legend entry hidden by a click (Plotly's 'legendonly') or by the app.
const hiddenTrace = trace => trace?.visible === false || trace?.visible === 'legendonly';

/**
 * The signals of a plot as get_state lists them: a time series' by name, a
 * pair plot's by its x, y (z), each `pair` its number in the legend from 1.
 * In full detail each also says its colour and, in a time series, its line
 * (linear or stairs).
 */
export function plotSignals(app, plot, { detail = 'brief' } = {}) {
    const pm = app.plotManager;
    const signals = [];
    for (const trace of plot?.traces || []) {
        const signal = { file: trace.fileId, name: clip(trace.varName) };
        if (trace.axis === 'y2') signal.axis = 'y2';
        if (hiddenTrace(trace)) signal.hidden = true;
        if (detail === 'full') {
            if (trace.color) signal.color = trace.color;
            if (plot.mode === 'timeseries') signal.line = pm._traceIsStepped?.(trace) ? 'stairs' : 'linear';
        }
        signals.push(signal);
    }
    (plot?.phaseTraces || []).forEach((pair, index) => {
        const signal = { pair: index + 1, file: pair.fileId, x: clip(pair.x), y: clip(pair.y) };
        if (pair.z) signal.z = clip(pair.z);
        if (hiddenTrace(pair)) signal.hidden = true;
        if (detail === 'full' && pair.color) signal.color = pair.color;
        signals.push(signal);
    });
    return signals;
}

const DISPLAY_OUT = { lines: 'lines', markers: 'points', 'lines+markers': 'lines_points' };

/**
 * A plot's display options, by its mode, under the names set_plot_options
 * takes: a time series' View and Marks menus; a 2D, 2D+t or 3D plot's
 * points, scales and projection; an animation's 1:1 or projection. null for
 * a plot with none (an analysis keeps its own in its state).
 */
export function plotOptionsSummary(app, plot) {
    const pm = app.plotManager;
    if (!plot) return null;
    if (plot.mode === 'timeseries') {
        const shape = pm._panelLineShapeState?.(plot) || 'auto';
        return {
            stacked: !!plot.timeseriesStacked,
            y2: !!plot.timeseriesY2Enabled,
            log_y: !!plot.timeseriesYLog,
            log_y2: !!(plot.timeseriesY2Enabled && plot.timeseriesY2Log),
            show_nan: !!plot.showNaN,
            show_gaps: !!plot.showGaps,
            show_samples: !!plot.showSamples,
            show_repeated: !!plot.showRepeated,
            line_shape: shape === 'hv' ? 'stairs' : shape,
        };
    }
    const out = {};
    if (['phase2d', 'phase2dt', 'phase3d'].includes(plot.mode)) {
        const display = pm._pairDisplayState?.(plot) || {};
        out.display = DISPLAY_OUT[display.displayMode] || 'lines';
        out.marker_size = display.markerSize;
        out.marker_opacity = display.markerOpacity;
    }
    if (plot.mode === 'phase2d') {
        out.equal_aspect = !!plot.equalAspect2D;
        out.log_x = !!plot.phase2dXLog;
        out.log_y = !!plot.phase2dYLog;
    }
    const is3d = plot.mode === 'phase2dt' || plot.mode === 'phase3d' || !!pm._isStateAnim3D?.(plot);
    if (is3d) out.projection = plot.projection === 'perspective' ? 'perspective' : 'orthographic';
    else if (plot.mode === 'state-anim') out.equal_aspect = !!plot.equalAspect2D;
    return Object.keys(out).length ? out : null;
}

/**
 * What the Signals… button, or run_python's "load", put in Python and is
 * there still: the variable it made, the file, the signals.
 */
function pythonLoaded(app, engine) {
    const names = new Set((engine?.variables || []).map(variable => variable.name));
    const out = [];
    for (const form of ['numpy', 'pandas']) {
        const record = app._pythonLoaded?.[form];
        const holder = form === 'pandas' ? 'df' : 'sig';
        if (!record || !names.has(holder)) continue;
        const entry = {
            form,
            variables: form === 'pandas' ? ['df'] : ['sig', 't', 'fs'],
            file: app.plotManager.files.has(record.fileId) ? record.fileId : null,
            file_name: record.fileName,
            signals: record.names.slice(0, 50),
            rows: record.rows,
        };
        if (record.names.length > 50) entry.signals_more = record.names.length - 50;
        if (form === 'numpy') entry.fs = Number.isFinite(record.fs) ? record.fs : null;
        out.push(entry);
    }
    if (out.length && app._pythonSourcesChanged?.()) {
        out.forEach(entry => { entry.note = 'A file changed since it was loaded: load again for what it shows now.'; });
    }
    return out;
}

/**
 * @param {object} app the OpenModelicaViewer
 * @param {{ detail?: 'brief'|'full' }} [options]
 */
/**
 * The exact ends of the time axis of each lazy file with a crop, read from the
 * file: `Map(fileId → [start, end] | [])`, for buildStateSummary. Files
 * without a crop are not read (_lazyTimeExtent knows their ends).
 */
export async function lazyTimeExtents(app, { signal = null } = {}) {
    const pm = app.plotManager;
    const out = new Map();
    for (const [fileId, entry] of pm.files) {
        if (!entry?.data?._duckdb || !pm._phaseSourceTimeRange?.(fileId)) continue;
        try {
            out.set(fileId, await pm._lazyTimeExtentExact(fileId, { signal }));
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            out.set(fileId, []);
        }
    }
    return out;
}

const px = value => Math.round(Number(value) || 0);
const boxOf = element => (element ? element.getBoundingClientRect() : null);

/**
 * How the window is laid out: the plots' sizes and the splits between them
 * (each split's share of its first side), the sidebar, the top bar, the
 * Python panel and the Assistant panel. What set_layout changes.
 */
export function layoutSummary(app) {
    if (typeof document === 'undefined') return null;
    const layout = app.layoutManager;
    const area = document.getElementById('plots-area') || layout?.container || null;
    const areaBox = boxOf(area);
    const plots = panelIds(app).map((id) => {
        // The plot's slot, as a drag sizes it and set_layout's "height_px" gives it.
        const panel = panelElement(id);
        const slot = panel?.parentElement?.classList.contains('layout-split-child') ? panel.parentElement : panel;
        const box = boxOf(slot);
        return { plot: id, width_px: px(box?.width), height_px: px(box?.height) };
    });
    const splits = (layout?.describeSplits?.() || []).map(split => ({
        direction: split.direction === 'v' ? 'side_by_side' : 'stacked',
        first_share: Number(split.ratio.toFixed(3)),
        first: split.first.map(String),
        second: split.second.map(String),
    }));
    const sidebar = document.getElementById('sidebar');
    const topBar = document.querySelector('.top-bar');
    const summary = {
        window: { width_px: px(globalThis.innerWidth), height_px: px(globalThis.innerHeight) },
        plots_area: { scrollable: !!layout?.scrollablePlotArea, width_px: px(areaBox?.width), height_px: px(areaBox?.height) },
        plots,
        splits,
        sidebar: { visible: !!sidebar && !sidebar.classList.contains('hidden'), width_px: px(boxOf(sidebar)?.width) },
        top_bar: { visible: !!topBar && !topBar.classList.contains('hidden') },
        python_panel: app._pythonDockState?.() || { open: false },
    };
    const chat = app._aiChatGeometry?.();
    if (chat) summary.assistant_panel = chat;
    return summary;
}

const CORNER_NAMES = { tl: 'top_left', tr: 'top_right', bl: 'bottom_left', br: 'bottom_right' };
export const CORNER_CODES = Object.fromEntries(Object.entries(CORNER_NAMES).map(([code, name]) => [name, code]));
const POINTS = value => (value == null ? 'all' : value);

/** The app's options, as set_app_options sets them. */
export function appOptionsSummary(app) {
    const pm = app.plotManager;
    const d = app._displaySettingsState?.() || {};
    return {
        theme: app.theme || 'light',
        language: i18n.currentLang,
        fullscreen: !!app._appFullscreen?.isFullscreen?.(),
        window_zoom_percent: app._desktopZoom ? Math.round((app._desktopZoom.factor || 1) * 100) : null,
        phone_layout: !!app._compactIsActive?.(),
        link_time_axes: !!pm.syncAxes,
        hover_proximity: !!pm.hoverProximity,
        hover_run_parameters: !!pm.hoverRunParameters,
        sync_hover: !!pm.syncHover,
        sync_hover_corner: CORNER_NAMES[pm.hoverInfoCorner] || null,
        mouse_wheel_zoom: !!app.mouseWheelZoom,
        slider_wheel: !!app.sliderWheel,
        legend: { position: pm.legendPosition || 'overlay', corner: CORNER_NAMES[pm.legendOverlayCorner] || null, units: !!pm.legendUnits },
        variable_list: {
            descriptions: !!app.showDescriptions,
            point_counts: !!app.showPointCounts,
            numeric_only: !!app.numericVariablesOnly,
            alphabetical: !!app.sortAlphabetical,
            filter: typeof document !== 'undefined' ? (document.getElementById('variable-filter')?.value || '') : '',
        },
        display: {
            time_points: POINTS(d.timeDetail),
            trajectory_points: POINTS(d.trajectoryDetail),
            pan_zoom_refresh: d.panZoomRefreshMode,
            decimal_separator: d.decimalSeparator,
            thousands_separator: d.thousandsSeparator,
            full_load_mb: {
                csv: d.csvFullLoadMb, parquet: d.parquetFullLoadMb, matlab: d.matlabFullLoadMb, excel: d.excelFullLoadMb,
                pickle: d.pickleFullLoadMb, pypsa_netcdf: d.pypsaNetcdfFullLoadMb, audio: d.audioFullLoadMb,
            },
            lazy_results_mb: d.lazyResultsMb,
            lazy_results_storage: d.lazyResultsStorage,
            compact_hint_mb: d.csvCompactHintMb,
        },
    };
}

/** The tabs of the top bar: number from 1, name, the one on screen. */
export function tabsSummary(app) {
    const tabs = app.tabs;
    if (!tabs?.items?.length) return [{ tab: 1, name: null, current: true }];
    return tabs.items.map((item, i) => ({
        tab: i + 1,
        name: app._tabDisplayName?.(item) ?? (item.name || null),
        current: i === tabs.activeIndex,
    }));
}

export function buildStateSummary(app, { detail = 'brief', lazyExtents = null } = {}) {
    const pm = app.plotManager;
    const files = [];
    for (const fileId of pm.files.keys()) {
        const summary = fileSummary(app, fileId, { detail, lazyExtents });
        if (summary) files.push(summary);
    }
    const ids = panelIds(app);
    const activeId = activePanelId(app);
    const plots = ids.map((id, i) => plotSummary(app, id, i + 1, activeId, { detail }));
    const engine = app._python || null; // created on the first use only
    const python = {
        offered: !!app._pythonIsOffered?.(),
        state: engine?.state || 'off',
        panel_open: !!app._pythonPanel?.open,
        variables: engine?.variables?.length || 0,
        // Whether Python may connect to the internet: only the user's box
        // allows it (src/python/python-network-lock.js); never the desktop app.
        internet: !app.capabilities?.isDesktop && !!app._pythonInternetAllowed?.(),
    };
    const loaded = pythonLoaded(app, engine);
    if (loaded.length) python.loaded = loaded;
    const body = {
        app: {
            edition: app.capabilities?.isDesktop ? 'desktop' : 'web',
            language: i18n.currentLang,
        },
        files,
        plots,
        python,
    };
    // How the window is laid out, with the full detail (set_layout).
    if (detail === 'full') {
        body.layout = layoutSummary(app);
        body.options = appOptionsSummary(app);
    }
    // The tabs, when there is more than one, or in full.
    const tabs = tabsSummary(app);
    if (tabs.length > 1 || detail === 'full') body.tabs = tabs;
    if (!files.length) body.hint = 'No file is open: the user opens one in the app.';
    return { revision: fingerprint(body), ...body };
}
