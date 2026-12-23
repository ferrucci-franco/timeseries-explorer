import i18n from '../../i18n/index.js';
import { createAnalysisSide } from '../analysis-side.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import {
    CALENDAR_HEATMAP_DAY_MS,
    CALENDAR_HEATMAP_HOUR_MS,
    CALENDAR_HEATMAP_MINUTE_MS,
    buildCalendarHeatmap,
    calendarHeatmapCellValue,
    calendarHeatmapRowLabel,
    densifyCalendarHeatmap,
    formatCalendarHeatmapRowStep,
    normalizeCalendarHeatmapRowStepMs,
} from '../../utils/calendar-heatmap.js';
import {
    AXIS_TICK_LABEL_HEIGHT_PX,
    AXIS_TICK_LABEL_WIDTH_PX,
    AXIS_TICK_LABEL_WIDTH_ROTATED_PX,
    fitAxisTicks,
} from '../../utils/axis-ticks.js';
// Shared with the Integral analysis so the two never disagree about how an
// undeclared unit is written.
import { UNKNOWN_UNIT } from '../../utils/integral-presentation.js';
import Plotly from '../../vendor/plotly.js';
import { formatReadout } from '../../utils/readout-format.js';

const HEATMAP_LAYOUTS = new Set(['horizontal', 'vertical']);
const HEATMAP_CALENDAR_MODES = new Set(['week-day', 'day-hour']);
const HEATMAP_AGGREGATIONS = new Set(['mean', 'min', 'max', 'sum', 'count', 'integral']);
const HEATMAP_COLOR_SCALES = new Set(['Viridis', 'Cividis', 'RdBu']);
// Cells whose integral is broken by missing data are painted in a color that
// belongs to no part of the chosen palette, so they cannot be mistaken for a
// value: warm red over the blue-to-yellow scales, green over the red-blue one.
const HEATMAP_GAP_COLORS = { Viridis: '#e03131', Cividis: '#e03131', RdBu: '#2f9e44' };
const HEATMAP_COLOR_RANGE_MODES = new Set(['auto', 'manual']);
const HEATMAP_RECOMPUTE_DEBOUNCE_MS = 150;
const HEATMAP_MANY_TRACES_WARNING = 6;
// Height each small multiple gets when the pane is too short for all of them
// (scrolling), and the height below which a subplot stops being readable.
const HEATMAP_PREFERRED_PLOT_HEIGHT_DAY_HOUR = 360;
const HEATMAP_PREFERRED_PLOT_HEIGHT_WEEK_DAY = 180;
const HEATMAP_MIN_PLOT_HEIGHT_DAY_HOUR = 230;
const HEATMAP_MIN_PLOT_HEIGHT_WEEK_DAY = 110;
const isAxisScalingError = error => /axis scaling/i.test(error?.message || '');
// Half of the vertical room left between two stacked small multiples: the title
// of the lower one is drawn inside that room.
const HEATMAP_SUBPLOT_GAP_PX = 20;

const finiteOrNull = (value) => {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const hasFinite = (value) => value !== ''
    && value !== null
    && value !== undefined
    && Number.isFinite(Number(value));

const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const fallbackText = {
    heatmapLayoutToggle: 'Switch vertical / horizontal layout',
    heatmapReset: 'Reset',
    heatmapResetView: 'Reset time scope, color range and both views',
    heatmapShowOptions: 'Show options',
    heatmapHideOptions: 'Hide options',
    heatmapRefresh: 'Update Heatmap',
    heatmapRefreshTooltip: 'Recompute the Heatmap with the newly appended data',
    heatmapTemporalScope: 'Time scope',
    heatmapTemporalScopeTooltip: 'Choose which part of the time-series feeds the Heatmap cells',
    heatmapScopeAll: 'All',
    heatmapScopeAllTooltip: 'Use the whole time range of the signals; zooming the time-series does not change the Heatmap',
    heatmapScopeSelection: 'Selection',
    heatmapScopeSelectionTooltip: 'Use only the highlighted interval; drag its edges on the time-series or type the bounds below',
    heatmapSelectionStart: 'Start',
    heatmapSelectionStartTooltip: 'First instant of the selection (UTC). Cells at the edge may be only partially covered',
    heatmapSelectionEnd: 'End',
    heatmapSelectionEndTooltip: 'Last instant of the selection (UTC). Cells at the edge may be only partially covered',
    heatmapGeometry: 'Geometry',
    heatmapGeometryTooltip: 'Calendar grid used to lay out the cells',
    heatmapWeekDay: 'Week × day',
    heatmapWeekDayTooltip: 'Columns are ISO weeks, rows are Monday to Sunday. Each cell aggregates one calendar day. Good for weekly patterns',
    heatmapDayHour: 'Day × hour',
    heatmapDayHourTooltip: 'Columns are calendar days, rows follow the sampling step, from 00:00. Each cell aggregates one row of one day. Good for daily patterns',
    heatmapDayStep: 'Day × {step}',
    heatmapRowStep: 'Row height',
    heatmapRowStepTooltip: 'How much time one row of the Day × hour grid covers. Only a height that divides the day is offered, so the rows of a day tile it exactly',
    heatmapRowStepAuto: 'Auto',
    heatmapRowStepAutoTooltip: 'Follow the sampling step of the signal: a file written every 3 hours gets rows 3 h tall, so no row is left empty for want of a finer instrument',
    heatmapRowStepCustom: 'Custom',
    heatmapRowStepCustomTooltip: 'Give the height yourself, in minutes',
    heatmapRowStepMinutes: 'Minutes',
    heatmapRowStepMinutesTooltip: 'Minutes per row. A value that does not divide the day is rounded to the nearest one that does',
    heatmapRowStepHelp: 'Rows follow the sampling step so the grid draws no empty row the data was never going to fill. Set a height yourself to compare files on one grid.',
    heatmapCoarseSampling: 'Some cells are empty: the samples are further apart than one cell.',
    heatmapAggregation: 'Aggregation',
    heatmapAggregationTooltip: 'How the samples inside each cell are reduced to a single color value. Switching it reuses the computed cells and does not re-read the data',
    heatmapMean: 'Mean',
    heatmapMeanTooltip: 'Mean: average of the finite samples in the cell. Default; best for comparing typical levels',
    heatmapMin: 'Minimum',
    heatmapMinTooltip: 'Minimum: smallest finite sample in the cell. Useful for dips and lower bounds',
    heatmapMax: 'Maximum',
    heatmapMaxTooltip: 'Maximum: largest finite sample in the cell. Useful for peaks',
    heatmapSum: 'Sample sum',
    heatmapSumTooltip: 'Sample sum: adds the finite samples of the cell. It is not a time integral (energy). With regular sampling it is just the mean times a constant sample count, so the map can look nearly uniform',
    heatmapCount: 'Finite count',
    heatmapCountTooltip: 'Finite count: how many finite samples fall in the cell, ignoring their value. With regular sampling every full cell holds the same number of samples, so a nearly flat map is expected; it mainly reveals gaps, partial cells and missing data',
    heatmapIntegral: 'Integral',
    heatmapIntegralTooltip: 'Integral: area of the signal over time inside the cell (trapezoidal, split at the cell boundaries), reported in unit x hours — a power in MW gives energy in MWh. Cells whose data has holes are painted in the gap color instead of an untrustworthy value',
    heatmapGapCell: 'Missing data: no integral for this cell',
    heatmapGapMissing: 'time not covered',
    heatmapGapLegend: 'Gap (missing data)',
    heatmapIntegralUnsorted: 'The integral needs timestamps in chronological order.',
    heatmapDataGaps: 'Some cells have missing data and carry no integral.',
    heatmapMedianStep: 'Sampling step',
    heatmapTimeZone: 'Time zone',
    heatmapTimeZoneTooltip: 'Cell boundaries are always computed in UTC so the same file gives the same cells on any machine',
    heatmapColor: 'Color',
    heatmapPalette: 'Palette',
    heatmapPaletteTooltip: 'Color scale of the cells. Viridis and Cividis are colorblind-friendly; RdBu is diverging and suits values crossing zero',
    heatmapReversePalette: 'Reverse palette',
    heatmapReversePaletteTooltip: 'Flip the direction of the color scale',
    heatmapColorRange: 'Color range',
    heatmapColorRangeTooltip: 'Range of values mapped to the palette',
    heatmapRangeAuto: 'Auto',
    heatmapRangeAutoTooltip: 'Fit the color range to the values actually present',
    heatmapRangeManual: 'Manual',
    heatmapRangeManualTooltip: 'Fix the color range yourself; needed to compare Heatmaps across sessions',
    heatmapColorMin: 'Minimum',
    heatmapColorMinTooltip: 'Value mapped to the low end of the palette',
    heatmapColorMax: 'Maximum',
    heatmapColorMaxTooltip: 'Value mapped to the high end of the palette',
    heatmapSharedRange: 'Shared range',
    heatmapSharedRangeTooltip: 'Use one common color range for every Heatmap so they can be compared directly. Only meaningful with signals of compatible units',
    heatmapSharedRangeDisabled: 'Only available with two or more signals',
    heatmapSharedUnitsWarning: 'A shared color range is comparing signals with different units.',
    heatmapSamplingHelp: 'The Heatmap aggregates recorded samples. With irregular sampling, more densely sampled periods have more weight. Sum is not a time integral.',
    heatmapIntegralHelp: 'The Integral weighs samples by the time between them (trapezoidal), so it does not depend on sampling density. Cells with data gaps show the gap color instead of a value.',
    heatmapNoTraces: 'Drop a numeric signal with a calendar DateTime index.',
    heatmapNoVisibleTraces: 'No visible signals.',
    heatmapCalendarRequired: 'Heatmap requires Calendar time mode.',
    heatmapDatetimeRequired: 'Heatmap requires a DateTime index.',
    heatmapGeneratedTimeUnsupported: 'Heatmap cannot use a generated numeric time index.',
    heatmapWarningSeePanel: 'Warning: see message in the Heatmap side panel',
    heatmapLazyDerivedUnsupported: 'this signal exists only on the overview of a large file (it has no exact source in the file), so it is left out',
    heatmapNoRows: 'No rows in the selected time scope.',
    heatmapLoading: 'Building Heatmap…',
    heatmapReady: 'Heatmap ready',
    heatmapDirty: 'New data is available.',
    heatmapManualRangeInvalid: 'Manual color range requires finite minimum < maximum.',
    heatmapManyTraces: 'Many small multiples may require scrolling.',
    heatmapPartial: 'partial selection cell',
    heatmapSamples: 'samples',
    heatmapFinite: 'finite',
    heatmapInvalid: 'invalid',
    heatmapInterval: 'UTC interval',
};

const aggregationLabelKey = {
    mean: 'heatmapMean',
    min: 'heatmapMin',
    max: 'heatmapMax',
    sum: 'heatmapSum',
    count: 'heatmapCount',
    integral: 'heatmapIntegral',
};

const aggregationTooltipKey = {
    mean: 'heatmapMeanTooltip',
    min: 'heatmapMinTooltip',
    max: 'heatmapMaxTooltip',
    sum: 'heatmapSumTooltip',
    count: 'heatmapCountTooltip',
    integral: 'heatmapIntegralTooltip',
};

// The integral of a value sampled over time carries the value's unit times
// hours: a power in MW integrates to energy in MW·h.
//
// A signal whose file never declared a unit gets the same placeholder the
// Integral analysis uses, and for the same reason: writing the integral of an
// undeclared signal as a bare "h" claims the signal was dimensionless, and
// turns an energy into what reads as a duration.
function unitForAggregation(unit, aggregation) {
    if (aggregation === 'count') return '';
    if (aggregation !== 'integral') return unit || '';
    return `${unit || UNKNOWN_UNIT}·h`;
}

function formatDurationMs(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '';
    const hours = value / 3600000;
    if (hours >= 1) return `${Number(hours.toFixed(2))} h`;
    const minutes = value / 60000;
    if (minutes >= 1) return `${Number(minutes.toFixed(1))} min`;
    return `${Math.round(value / 1000)} s`;
}

function text(key) {
    const translated = i18n.t(key);
    return translated && translated !== key ? translated : (fallbackText[key] || key);
}

function utcIso(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value)) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function utcDateLabel(ms) {
    return utcIso(ms).slice(0, 10);
}

function isoWeekLabel(ms) {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '';
    const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const day = new Date(midnight).getUTCDay() || 7;
    const thursday = new Date(midnight + (4 - day) * 86400000);
    const year = thursday.getUTCFullYear();
    const first = Date.UTC(year, 0, 1);
    const week = Math.ceil((((thursday.getTime() - first) / 86400000) + 1) / 7);
    return `${year}-W${String(week).padStart(2, '0')}`;
}

function localizedWeekdays() {
    const language = i18n.currentLang;
    if (language === 'es') return ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
    if (language === 'fr') return ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
    if (language === 'zh') return ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];
    if (language === 'it') return ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
    return ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
}

function cellValue(cell, key, fallback = null) {
    if (!cell) return fallback;
    if (!Array.isArray(cell)) return cell[key] ?? fallback;
    // Kernel array contract: [cellStartMs, cellEndMs, nScope, nFinite,
    // nInvalid, sum, mean, min, max, partial]. Objects are also accepted so
    // this renderer remains tolerant of sparse/lazy results in later phases.
    const index = {
        cellStartMs: 0,
        cellEndMs: 1,
        nScope: 2,
        nFinite: 3,
        nInvalid: 4,
        sum: 5,
        mean: 6,
        min: 7,
        max: 8,
        partial: 9,
    }[key];
    return index === undefined ? fallback : (cell[index] ?? fallback);
}

function zForAggregation(grid, aggregation) {
    if (grid?.zByAggregation?.[aggregation]) return grid.zByAggregation[aggregation];
    if (grid?.aggregations?.[aggregation]) return grid.aggregations[aggregation];
    if (grid?.meta?.aggregation === aggregation || grid?.aggregation === aggregation) return grid.z;
    const cells = grid?.customdata || grid?.cells;
    if (!Array.isArray(cells)) return grid?.z || [];
    return cells.map(row => (Array.isArray(row) ? row.map((cell) => {
        if (!cell) return null;
        const value = calendarHeatmapCellValue(cell, aggregation);
        return Number.isFinite(value) ? value : null;
    }) : []));
}

function gridCellCount(grid) {
    const rows = Array.isArray(grid?.z) ? grid.z.length : 0;
    const columns = rows && Array.isArray(grid.z[0]) ? grid.z[0].length : (grid?.x?.length || 0);
    return rows * columns;
}

// The cells of a drawn heatmap, per signal: "3 × 8,760" is three grids of
// 8,760 cells each. Signals of files of different spans have grids of different
// sizes, each named: "2 × 8,760 + 1 × 4,344".
function gridCellsSummary(grids, formatNumber) {
    const signalsByCells = new Map();
    for (const grid of grids) {
        const cells = gridCellCount(grid);
        signalsByCells.set(cells, (signalsByCells.get(cells) || 0) + 1);
    }
    return [...signalsByCells].map(([cells, signals]) => `${signals} × ${formatNumber(cells)}`).join(' + ');
}

// A lazy file is aggregated in DuckDB whatever axis it shows: a generated
// calendar axis (origin + row × Δt) is bucketed there too (_lazyCalendarTimeSql),
// never over the overview in memory.
function traceIsLazy(manager, trace) {
    return !!manager.files.get(trace.fileId)?.data?._duckdb;
}

export function installPlotCalendarHeatmapMethods(TargetClass) {
    const proto = TargetClass.prototype;

proto._defaultCalendarHeatmapState = function() {
    return {
        layout: 'vertical',
        // The Heatmap area needs more room than the time-series it is derived
        // from, especially day x hour with its 24 rows.
        split: 0.4,
        optionsVisible: true,
        timeSeriesHidden: false,
        rangeFull: true,
        autoRangeLimited: false,
        x1: null,
        x2: null,
        calendarMode: 'week-day',
        // How tall one Day x hour row is. 'auto' follows the sampling step of
        // the signal (a file written every 3 h gets rows 3 h tall, so no row
        // of the grid is empty for want of a finer instrument); 'fixed' uses
        // rowStepMinutes, which must divide the day.
        rowStepMode: 'auto',
        rowStepMinutes: 60,
        aggregation: 'mean',
        timeZone: 'UTC',
        colorScale: 'Viridis',
        reverseColorScale: false,
        colorRangeMode: 'auto',
        colorMin: null,
        colorMax: null,
        sharedColorRange: false,
        warnings: [],
        dirty: false,
    };
};

proto._normalizeCalendarHeatmapState = function(raw = {}) {
    const defaults = this._defaultCalendarHeatmapState();
    const split = Number(raw.split);
    const state = {
        ...defaults,
        ...raw,
        layout: HEATMAP_LAYOUTS.has(raw.layout) ? raw.layout : defaults.layout,
        split: Number.isFinite(split) ? Math.max(0.2, Math.min(0.8, split)) : defaults.split,
        optionsVisible: raw.optionsVisible !== false,
        timeSeriesHidden: raw.timeSeriesHidden === true,
        rangeFull: raw.rangeFull !== undefined
            ? !!raw.rangeFull
            : !(hasFinite(raw.x1) || hasFinite(raw.x2)),
        autoRangeLimited: raw.autoRangeLimited === true,
        x1: finiteOrNull(raw.x1),
        x2: finiteOrNull(raw.x2),
        calendarMode: HEATMAP_CALENDAR_MODES.has(raw.calendarMode) ? raw.calendarMode : defaults.calendarMode,
        rowStepMode: raw.rowStepMode === 'fixed' ? 'fixed' : defaults.rowStepMode,
        rowStepMinutes: normalizeCalendarHeatmapRowStepMs(
            Number(raw.rowStepMinutes) * CALENDAR_HEATMAP_MINUTE_MS,
        ) / CALENDAR_HEATMAP_MINUTE_MS,
        aggregation: HEATMAP_AGGREGATIONS.has(raw.aggregation) ? raw.aggregation : defaults.aggregation,
        timeZone: 'UTC',
        colorScale: HEATMAP_COLOR_SCALES.has(raw.colorScale) ? raw.colorScale : defaults.colorScale,
        reverseColorScale: raw.reverseColorScale === true,
        colorRangeMode: HEATMAP_COLOR_RANGE_MODES.has(raw.colorRangeMode) ? raw.colorRangeMode : defaults.colorRangeMode,
        colorMin: finiteOrNull(raw.colorMin),
        colorMax: finiteOrNull(raw.colorMax),
        sharedColorRange: raw.sharedColorRange === true,
        warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 20) : [],
        dirty: raw.dirty === true,
    };
    // Derived grids and DOM/query state never belong in a saved session.
    delete state.models;
    delete state.accumulators;
    delete state.promise;
    delete state.token;
    return state;
};

proto._ensureCalendarHeatmapState = function(plot) {
    if (!plot) return this._defaultCalendarHeatmapState();
    if (!plot.heatmap) {
        plot.heatmap = this._normalizeCalendarHeatmapState({});
        return plot.heatmap;
    }
    Object.assign(plot.heatmap, this._normalizeCalendarHeatmapState(plot.heatmap));
    return plot.heatmap;
};

/**
 * The row height to compute with: null where it is to be counted from the data
 * (both paths count it the same way), the height in ms where it was asked for.
 * A week's rows are its seven days, so Week x day never has one.
 */
proto._calendarHeatmapRowStepMs = function(state) {
    if (state.calendarMode !== 'day-hour' || state.rowStepMode !== 'fixed') return null;
    return normalizeCalendarHeatmapRowStepMs(state.rowStepMinutes * CALENDAR_HEATMAP_MINUTE_MS);
};

// The row height the drawn grids are actually on, for the labels and the
// options panel: what the models came back with, or what was asked for.
proto._calendarHeatmapGridRowStepMs = function(plot, state = this._ensureCalendarHeatmapState(plot)) {
    const models = plot?._calendarHeatmapModels || [];
    for (const model of models) {
        const step = Number(model?.grid?.meta?.rowStepMs);
        if (Number.isFinite(step) && step > 0) return step;
    }
    return this._calendarHeatmapRowStepMs(state) ?? CALENDAR_HEATMAP_HOUR_MS;
};

proto._calendarHeatmapTraceEligibility = function(trace) {
    if (!trace?.fileId) return { ok: false, reason: text('heatmapDatetimeRequired') };
    const entry = this.files.get(trace.fileId);
    const variable = entry?.data?.variables?.[trace.varName];
    const valueType = String(variable?.dataType || '').toLowerCase();
    if (!variable
        || variable.plottable === false
        || variable.kind === 'abscissa'
        || variable.kind === 'parameter'
        || variable.timeKind === 'datetime'
        || /(string|date|time|duration|categorical|object)/.test(valueType)) {
        return { ok: false, reason: text('heatmapNoTraces') };
    }
    const timeVariable = this._getTimeVar(trace.fileId);
    const generatedCalendar = this._isGeneratedCalendarTime?.(trace.fileId, timeVariable);
    if (this._isGeneratedIndexTime?.(trace.fileId, timeVariable) && !generatedCalendar) {
        return { ok: false, reason: text('heatmapGeneratedTimeUnsupported') };
    }
    const hasDatetimeIndex = this._timeKind?.(trace.fileId) === 'datetime'
        || this._fftTimeKind?.(trace.fileId) === 'datetime';
    if (!hasDatetimeIndex) {
        return { ok: false, reason: text('heatmapDatetimeRequired') };
    }
    if (this._timeDisplayModeForVar(trace.fileId, timeVariable) !== 'calendar') {
        return { ok: false, reason: text('heatmapCalendarRequired') };
    }
    return { ok: true };
};

proto._addCalendarHeatmapTrace = function(panelId, varName, panelEl, plot) {
    if (plot.traces.find(trace => trace.varName === varName && trace.fileId === this.activeFileId)) return;
    const candidate = { varName, fileId: this.activeFileId };
    const eligibility = this._calendarHeatmapTraceEligibility(candidate);
    if (!eligibility.ok) {
        this._setCalendarHeatmapStatus(plot, eligibility.reason, 'blocked');
        const placeholder = panelEl?.querySelector('.layout-panel-placeholder');
        if (placeholder && !plot.div) {
            placeholder.textContent = eligibility.reason;
            placeholder.style.display = '';
        }
        return;
    }
    if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
    plot.traces.push({
        ...candidate,
        color: this._nextTraceColor(plot.traces),
        axis: 'y',
    });
    this._ensureCalendarHeatmapState(plot);
    if (!plot.div) this._createCalendarHeatmapChart(panelId, panelEl);
    else {
        this._refreshCalendarHeatmapTimePlot(panelId, plot, { preserveView: true, preserveY: false });
        this._renderCalendarHeatmapOptionsPanel(panelId, plot);
        this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
    }
};

proto._createCalendarHeatmapChart = function(panelId, panelEl) {
    const plot = this.plots.get(panelId);
    if (!this._hasContent(plot)) return;
    const state = this._ensureCalendarHeatmapState(plot);
    this._autoLimitAnalysisRange(plot, state, 'heatmap', { initial: true });
    const restoreView = plot._pendingViewRestore || null;
    delete plot._pendingViewRestore;
    // Opening an analysis shows the whole signal, or the window around the
    // range it cut for itself — never whatever zoom the previous mode happened
    // to be sitting at. A saved session view outranks both.
    if (!this._consumeSessionViewRestore(plot)) state.autoRangeFocusPending = true;

    const placeholder = panelEl.querySelector('.layout-panel-placeholder');
    if (placeholder) placeholder.style.display = 'none';
    panelEl.querySelector('.heatmap-container')?.remove();

    const container = document.createElement('div');
    container.className = `heatmap-container heatmap-layout-${state.layout}${state.timeSeriesHidden ? ' heatmap-time-series-hidden' : ''}`;
    container.style.setProperty('--heatmap-split', `${Math.round(state.split * 1000) / 10}%`);

    const makeButton = (className, label, title, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.title = title;
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            onClick();
        });
        return button;
    };

    const topbar = document.createElement('div');
    topbar.className = 'heatmap-topbar';
    const layoutGroup = document.createElement('div');
    layoutGroup.className = 'heatmap-topbar-group';
    const timeSeriesButton = makeButton(
        'heatmap-tool-btn heatmap-time-series-btn',
        text('hideTimeSeries'),
        text('hideTimeSeriesTooltip'),
        () => this._toggleCalendarHeatmapTimeSeries(panelId),
    );
    timeSeriesButton.classList.toggle('active', state.timeSeriesHidden);
    timeSeriesButton.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    layoutGroup.append(
        makeButton('heatmap-tool-btn heatmap-layout-btn', 'V/H', text('heatmapLayoutToggle'), () => {
            const current = this._ensureCalendarHeatmapState(plot).layout;
            this._setCalendarHeatmapLayout(panelId, current === 'horizontal' ? 'vertical' : 'horizontal');
        }),
        timeSeriesButton,
    );

    const actionGroup = document.createElement('div');
    actionGroup.className = 'heatmap-topbar-group';
    const refreshButton = makeButton('heatmap-tool-btn heatmap-refresh-btn', text('heatmapRefresh'), text('heatmapRefreshTooltip'), () => {
        this._refreshDirtyCalendarHeatmap(panelId);
    });
    refreshButton.hidden = !state.dirty;
    const optionsButton = makeButton(
        'heatmap-tool-btn heatmap-options-btn',
        state.optionsVisible ? text('heatmapHideOptions') : text('heatmapShowOptions'),
        state.optionsVisible ? text('heatmapHideOptions') : text('heatmapShowOptions'),
        () => this._toggleCalendarHeatmapOptions(panelId),
    );
    optionsButton.classList.toggle('active', state.optionsVisible);
    optionsButton.setAttribute('aria-pressed', String(state.optionsVisible));
    actionGroup.append(
        makeButton('heatmap-tool-btn heatmap-reset-btn', text('heatmapReset'), text('heatmapResetView'), () => this._resetCalendarHeatmapView(panelId)),
        refreshButton,
        optionsButton,
    );

    const status = document.createElement('span');
    status.className = 'heatmap-status heatmap-status-muted';
    status.setAttribute('aria-live', 'polite');
    topbar.append(layoutGroup, actionGroup, status);

    const workspace = document.createElement('div');
    workspace.className = 'heatmap-workspace';
    const plotArea = document.createElement('div');
    plotArea.className = 'heatmap-plot-area';
    const timePane = document.createElement('div');
    timePane.className = 'heatmap-pane heatmap-time-pane';
    const analysisPane = document.createElement('div');
    analysisPane.className = 'heatmap-pane heatmap-analysis-pane';
    const splitter = document.createElement('div');
    splitter.className = 'heatmap-splitter';
    splitter.setAttribute('role', 'separator');
    splitter.setAttribute('aria-orientation', state.layout === 'vertical' ? 'horizontal' : 'vertical');
    splitter.tabIndex = 0;

    const timeDiv = document.createElement('div');
    timeDiv.className = 'plotly-container plotly-mode-heatmap-time';
    const heatmapDiv = document.createElement('div');
    heatmapDiv.className = 'plotly-container plotly-mode-calendar-heatmap';
    timePane.appendChild(timeDiv);
    analysisPane.appendChild(heatmapDiv);
    plotArea.append(timePane, splitter, analysisPane);

    const options = document.createElement('aside');
    options.className = 'heatmap-options';
    options.hidden = !state.optionsVisible;
    // The rail takes no width of its own, so the border between the plot
    // and the options keeps the one it has; the pill hangs off it.
    workspace.append(plotArea, createEdgeToggle({
        side: 'right',
        collapsed: !state.optionsVisible,
        hideKey: 'edgeHideOptions',
        showKey: 'edgeShowOptions',
        onToggle: () => this._toggleCalendarHeatmapOptions(panelId),
    }), createAnalysisSide(topbar, options));
    container.append(workspace);
    panelEl.appendChild(container);

    plot.div = timeDiv;
    plot.heatmapDiv = heatmapDiv;
    plot.heatmapContainer = container;
    // Kept on the plot, not looked up through the container: the phone's
    // Analyze sheet borrows this panel, and while it is lent out it is no
    // longer a child of the workspace.
    plot.heatmapOptionsEl = options;
    plot._calendarHeatmapModels = [];
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);

    const config = this._getPlotlyConfig();
    Promise.all([
        Plotly.newPlot(timeDiv, this._buildCalendarHeatmapTimeTraces(plot), this._buildCalendarHeatmapTimeLayout(plot), config),
        Plotly.newPlot(heatmapDiv, [], this._buildCalendarHeatmapLayout(plot, []), config),
    ]).then(() => {
        if (this.plots.get(panelId) !== plot || plot.mode !== 'heatmap' || plot.div !== timeDiv) return;
        this._refreshActionBtns(panelId);
        const restoredTime = restoreView ? this._restorePlotView(plot, restoreView) : Promise.resolve();
        Promise.resolve(restoredTime).then(() => {
            if (restoreView?.heatmapCalendar?.xRange && plot.heatmapDiv) {
                Plotly.relayout(plot.heatmapDiv, {
                    'xaxis.range': restoreView.heatmapCalendar.xRange,
                    'xaxis.autorange': false,
                });
            }
            this._refreshTimeseriesVisuals(panelId, plot);
            // After any restored view is applied, so the focus is not undone.
            this._applyPendingAnalysisFocus(plot);
            // Ctrl+Z, on both panes; this opening view is the baseline.
            this._bindViewHistory(panelId, plot);
        });
        this._installCalendarHeatmapPlotHandlers(panelId, plot);
        // Cursor capture handlers must be registered before selection handlers,
        // otherwise an enabled cursor that overlaps a selection boundary loses
        // the pointer event to the selection layer.
        this._installCursorHandlers?.(panelId, plot);
        this._installCalendarHeatmapSelectionHandlers(panelId, plot);
        this._installCalendarHeatmapSplitterHandlers(panelId, plot);
        this._installWheelPan(panelId, plot, plot.div, {
            finalize: (range) => this._onRelayout(panelId, { 'xaxis.range': range }),
        });
        this._installWheelPan(panelId, plot, plot.heatmapDiv);
        // Right-button drag pans the same panes, matching FFT/Histogram (Plotly's
        // native drag ignores button 2, which otherwise snaps to a zoom-box).
        this._installRightButtonPan(panelId, plot, plot.div, {
            finalize: (range) => this._onRelayout(panelId, { 'xaxis.range': range }),
        });
        this._installRightButtonPan(panelId, plot, plot.heatmapDiv);
        this._syncCursorDisplay?.(panelId, plot);
        this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });

        if (typeof ResizeObserver === 'function') {
            let timer;
            const observer = new ResizeObserver(() => {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    this._applyCalendarHeatmapMinHeight(plot);
                    if (plot.div) this._resizePlotlyDiv(plot.div);
                    if (!plot.heatmapDiv || plot.mode !== 'heatmap') return;
                    // Cells that found no room are drawn anew at the new size.
                    if (plot._calendarHeatmapAwaitingRoom) this._drawCalendarHeatmapIfRoom(panelId, plot);
                    else this._resizeCalendarHeatmapDiv(panelId, plot);
                }, 50);
            });
            observer.observe(panelEl);
            plot.resizeObserver = observer;
        }
    }).catch((error) => {
        if (this.plots.get(panelId) === plot) this._setCalendarHeatmapStatus(plot, error?.message || String(error), 'error');
    });
};

proto._buildCalendarHeatmapTimeTraces = function(plot) {
    const state = this._ensureCalendarHeatmapState(plot);
    const visualRange = state.autoRangeWarning ? this._activeCalendarHeatmapRange(plot) : null;
    return (plot?.traces || [])
        .map((trace, index) => this._buildTimeTrace(trace, visualRange, plot, index))
        .filter(Boolean);
};

proto._buildCalendarHeatmapTimeLayout = function(plot) {
    const layout = this._buildTimeLayout(plot);
    layout.shapes = this._calendarHeatmapSelectionShapes(plot);
    layout.margin = { ...(layout.margin || {}), t: 8 };
    layout.hovermode = false;
    return layout;
};

proto._refreshCalendarHeatmapTimePlot = function(panelId, plot = this.plots.get(panelId), options = {}) {
    if (!plot?.div || plot.mode !== 'heatmap') return Promise.resolve();
    const xRange = options.preserveView ? plot.div._fullLayout?.xaxis?.range : null;
    // preserveY === false leaves Y on autorange so it takes in a signal added or
    // dropped; X keeps the zoom.
    const yRange = options.preserveView && options.preserveY !== false ? plot.div._fullLayout?.yaxis?.range : null;
    const layout = this._buildCalendarHeatmapTimeLayout(plot);
    if (Array.isArray(xRange)) layout.xaxis = { ...(layout.xaxis || {}), range: xRange, autorange: false };
    if (Array.isArray(yRange)) layout.yaxis = { ...(layout.yaxis || {}), range: yRange, autorange: false };
    return Plotly.react(plot.div, this._buildCalendarHeatmapTimeTraces(plot), layout, this._getPlotlyConfig())
        .then(() => {
            this._installLegendHoverHint(plot.div);
            this._installCalendarHeatmapSelectionHandlers(panelId, plot);
            this._refreshTimeseriesVisuals(panelId, plot);
        });
};

proto._installCalendarHeatmapPlotHandlers = function(panelId, plot) {
    if (!plot?.div || !plot?.heatmapDiv) return;
    // Keyed on the divs, not a boolean — see _installFftPlotHandlers.
    if (plot._calendarHeatmapHandlerTimeDiv === plot.div
        && plot._calendarHeatmapHandlerAnalysisDiv === plot.heatmapDiv) return;
    plot._calendarHeatmapHandlerTimeDiv = plot.div;
    plot._calendarHeatmapHandlerAnalysisDiv = plot.heatmapDiv;
    let lastShift = false;
    plot.div.addEventListener('mousedown', event => { lastShift = !!event.shiftKey; }, { capture: true });
    plot.div.addEventListener('contextmenu', event => {
        if (this._handleCalendarHeatmapLegendContextMenu(panelId, plot, plot.div, event)) return;
        event.preventDefault();
    });
    plot.div.on('plotly_legendclick', (eventData) => {
        if (eventData.event?.button !== undefined && eventData.event.button !== 0) {
            lastShift = false;
            return false;
        }
        const name = eventData.data?.[eventData.curveNumber]?.name;
        const shift = !!(eventData.event?.shiftKey || lastShift);
        lastShift = false;
        this._handleCalendarHeatmapLegendClick(panelId, plot, name, shift);
        return false;
    });
    plot.div.on('plotly_legenddoubleclick', () => false);
    plot.div.on('plotly_afterplot', () => {
        this._installLegendHoverHint(plot.div);
        this._refreshPanelDomOverlays(plot);
    });
    plot.div.on('plotly_relayout', eventData => this._onRelayout(panelId, eventData));
    plot.div.on('plotly_doubleclick', () => {
        this._autoScalePlotTimeOnly(plot);
        return false;
    });
    this._installCalendarHeatmapAnalysisHandlers(plot);
    this._installLegendHoverHint(plot.div);
};

// Re-plotting the analysis div drops its Plotly listeners, so registration is
// kept idempotent and callable again after a rebuild.
proto._installCalendarHeatmapAnalysisHandlers = function(plot) {
    if (!plot?.heatmapDiv?.on) return;
    plot.heatmapDiv.removeAllListeners?.('plotly_doubleclick');
    plot.heatmapDiv.on('plotly_doubleclick', () => {
        Plotly.relayout(plot.heatmapDiv, { 'xaxis.autorange': true });
        return false;
    });
};

proto._handleCalendarHeatmapLegendClick = function(panelId, plot, clickedName, shiftClick = false) {
    if (!clickedName) return;
    const trace = (plot.traces || []).find(item => this._traceName(item.varName, item.fileId) === clickedName);
    if (!trace) return;
    if (shiftClick) {
        this._removeCalendarHeatmapTraceFromLegend(panelId, plot, trace);
        return;
    }
    trace.visible = trace.visible === 'legendonly' ? true : 'legendonly';
    this._refreshCalendarHeatmapTimePlot(panelId, plot, { preserveView: true });
    this._renderCalendarHeatmapModels(panelId, plot, { preserveView: true });
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
};

proto._handleCalendarHeatmapLegendContextMenu = function(panelId, plot, div, event) {
    const fullTrace = this._legendFullTraceFromContextEvent?.(div, event);
    const clickedName = fullTrace?.name;
    const trace = (plot.traces || []).find(item => this._traceName(item.varName, item.fileId) === clickedName);
    if (!trace) return false;
    event.preventDefault();
    event.stopPropagation();
    this._showLegendTraceMenu(event, trace, {
        onShow: () => this._setCalendarHeatmapLegendSelection(panelId, plot, trace, 'show'),
        onHide: () => this._setCalendarHeatmapLegendSelection(panelId, plot, trace, 'hide'),
        onOnly: () => this._setCalendarHeatmapLegendSelection(panelId, plot, trace, 'only'),
        onRemove: () => this._removeCalendarHeatmapTraceFromLegend(panelId, plot, trace),
    });
    return true;
};

proto._setCalendarHeatmapLegendSelection = function(panelId, plot, selectedTrace, action) {
    for (const trace of plot.traces || []) {
        let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
        if (action === 'show' && trace === selectedTrace) visible = true;
        if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
        if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
        trace.visible = visible;
    }
    this._refreshCalendarHeatmapTimePlot(panelId, plot, { preserveView: true });
    this._renderCalendarHeatmapModels(panelId, plot, { preserveView: true });
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
};

proto._removeCalendarHeatmapTraceFromLegend = function(panelId, plot, trace) {
    const index = (plot.traces || []).indexOf(trace);
    if (index >= 0) plot.traces.splice(index, 1);
    if (!plot.traces.length) {
        this._clearPanel(panelId);
        return;
    }
    // Updated in place, as adding one is: a rebuild re-opened the analysis on
    // the whole signal and lost the user's zoom. X stays; Y refits to the
    // signals left; the drawer is rendered again for the signals it lists.
    this._refreshCalendarHeatmapTimePlot(panelId, plot, { preserveView: true, preserveY: false });
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
};

proto._calendarHeatmapDomain = function(plot) {
    const arrays = [];
    for (const trace of plot?.traces || []) {
        if (!this._calendarHeatmapTraceEligibility(trace).ok) continue;
        const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        if (times?.length) arrays.push(times);
        // A lazy file's overview is a sample of its rows: its ends are the
        // file's, read from the metadata (and from the row count, for an axis
        // generated from the row number). The overview is never the result.
        if (traceIsLazy(this, trace)) {
            const extent = this._lazyTimeExtent?.(trace.fileId);
            if (extent?.length) arrays.push(extent);
        }
    }
    const extent = this._finiteSortedExtent(arrays);
    return extent ? { min: extent.min, max: extent.max } : null;
};

proto._activeCalendarHeatmapRange = function(plot) {
    const state = this._ensureCalendarHeatmapState(plot);
    const domain = this._calendarHeatmapDomain(plot);
    if (state.rangeFull) {
        if (domain) return [domain.min, domain.max];
        return [0, 1];
    }
    let lower = hasFinite(state.x1) ? Number(state.x1) : NaN;
    let upper = hasFinite(state.x2) ? Number(state.x2) : NaN;
    if (!Number.isFinite(lower) || !Number.isFinite(upper)) {
        lower = domain?.min;
        upper = domain?.max;
    }
    if (!Number.isFinite(lower) || !Number.isFinite(upper)) return [0, 1];
    if (lower > upper) [lower, upper] = [upper, lower];
    if (domain) {
        lower = Math.max(domain.min, Math.min(domain.max, lower));
        upper = Math.max(domain.min, Math.min(domain.max, upper));
    }
    return [lower, upper];
};

proto._calendarHeatmapSelectionShapes = function(plot) {
    if (this._ensureCalendarHeatmapState(plot).rangeFull) return [];
    const [lower, upper] = this._activeCalendarHeatmapRange(plot);
    const firstTrace = (plot.traces || []).find(trace => this._calendarHeatmapTraceEligibility(trace).ok);
    if (!firstTrace) return [];
    const timeVariable = firstTrace ? this._getTimeVar(firstTrace.fileId) : null;
    const x0 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, lower, timeVariable) : lower;
    const x1 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, upper, timeVariable) : upper;
    // Green selection so it never reads as the amber Missing/NaN wash.
    const green = '#43a047';
    return [
        { type: 'rect', xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: 'rgba(67,160,71,0.14)', line: { width: 0 }, layer: 'below' },
        { type: 'line', xref: 'x', yref: 'paper', x0, x1: x0, y0: 0, y1: 1, line: { color: green, width: 2 } },
        { type: 'line', xref: 'x', yref: 'paper', x0: x1, x1, y0: 0, y1: 1, line: { color: green, width: 2 } },
    ];
};

proto._updateCalendarHeatmapSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
    // `_fullLayout` is Plotly still owning this div: a relayout on one it
    // has already torn down throws inside Plotly (#399, as in the FFT).
    if (!plot?.div?._fullLayout || plot.mode !== 'heatmap') return;
    Plotly.relayout(plot.div, { shapes: this._calendarHeatmapSelectionShapes(plot) });
    this._syncCalendarHeatmapOptionsPanel(plot);
};

proto._installCalendarHeatmapSelectionHandlers = function(panelId, plot) {
    if (!plot?.div || plot._calendarHeatmapSelectionDiv === plot.div) return;
    plot._calendarHeatmapSelectionDiv = plot.div;
    let dragging = null;
    const hitTest = (event) => {
        if (this._ensureCalendarHeatmapState(plot).rangeFull) return null;
        if (!this._eventInsidePlotArea(plot.div, event)) return null;
        const x = this._eventToXValue(plot.div, event);
        const domain = this._calendarHeatmapDomain(plot);
        if (!Number.isFinite(x) || !domain) return null;
        const [lower, upper] = this._activeCalendarHeatmapRange(plot);
        const xaxis = plot.div._fullLayout?.xaxis;
        const visibleSpan = Math.abs(
            this._coerceAxisValue(xaxis?.range?.[1]) - this._coerceAxisValue(xaxis?.range?.[0]),
        ) || Math.abs(upper - lower) || 1;
        const tolerance = Math.max((12 / (xaxis?._length || 1)) * visibleSpan, visibleSpan * 1e-6);
        const nearLower = Math.abs(x - lower) <= tolerance;
        const nearUpper = Math.abs(x - upper) <= tolerance;
        if (nearLower || nearUpper) return nearLower ? 'left' : 'right';
        const domainSpan = Math.abs(domain.max - domain.min) || 1;
        if (x >= lower && x <= upper && Math.abs(upper - lower) < domainSpan - tolerance) return 'move';
        return null;
    };
    const setCursor = (hit) => {
        plot.div.classList.toggle('heatmap-cursor-ew', hit === 'left' || hit === 'right');
        plot.div.classList.toggle('heatmap-cursor-grab', hit === 'move');
    };
    plot.div.addEventListener('mousemove', event => { if (!dragging) setCursor(hitTest(event)); });
    plot.div.addEventListener('mouseleave', () => { if (!dragging && plot.div) setCursor(null); });
    const onDown = (event) => {
        if (event.button !== 0) return;
        const hit = hitTest(event);
        if (!hit) return;
        const x = this._eventToXValue(plot.div, event);
        const [lower, upper] = this._activeCalendarHeatmapRange(plot);
        dragging = { hit, startX: x, startLower: lower, startUpper: upper };
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        document.body.classList.add('heatmap-selection-dragging');
        document.body.classList.toggle('heatmap-selection-moving', hit === 'move');
    };
    plot.div.addEventListener('mousedown', onDown, true);
    const onMove = (event) => {
        if (!dragging || !plot.div) return;
        const domain = this._calendarHeatmapDomain(plot);
        const x = this._eventToXValue(plot.div, event);
        if (!domain || !Number.isFinite(x)) return;
        const state = this._ensureCalendarHeatmapState(plot);
        let lower = dragging.startLower;
        let upper = dragging.startUpper;
        if (dragging.hit === 'left') lower = x;
        else if (dragging.hit === 'right') upper = x;
        else {
            let delta = x - dragging.startX;
            if (dragging.startLower + delta < domain.min) delta = domain.min - dragging.startLower;
            if (dragging.startUpper + delta > domain.max) delta = domain.max - dragging.startUpper;
            lower = dragging.startLower + delta;
            upper = dragging.startUpper + delta;
        }
        if (lower > upper) [lower, upper] = [upper, lower];
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        state.x1 = Math.max(domain.min, Math.min(domain.max, lower));
        state.x2 = Math.max(domain.min, Math.min(domain.max, upper));
        this._updateCalendarHeatmapSelectionShapes(panelId, plot);
        // Eager data can update after a short debounce while the selection is
        // moving. Lazy mode never enters this path in the first delivery.
        this._scheduleCalendarHeatmapRecompute(panelId);
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = null;
        document.body.classList.remove('heatmap-selection-dragging', 'heatmap-selection-moving');
        if (plot.div) setCursor(null);
        this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._calendarHeatmapSelectionDocListeners = { move: onMove, up: onUp };
    // A finger drags the same band: see _alsoDragWithTouch (#110).
    this._alsoDragWithTouch(plot.div, plot, '_calendarHeatmapSelectionTouchDiv', { hitTest, onDown, onMove, onUp });
};

proto._setCalendarHeatmapRangeMode = function(panelId, full) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureCalendarHeatmapState(plot);
    if (state.rangeFull === full) return;
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = full;
    if (!full) {
        const xaxis = plot.div?._fullLayout?.xaxis;
        const domain = this._calendarHeatmapDomain(plot);
        let lower = this._coerceAxisValue(xaxis?.range?.[0]);
        let upper = this._coerceAxisValue(xaxis?.range?.[1]);
        if (!Number.isFinite(lower) || !Number.isFinite(upper)) {
            lower = domain?.min;
            upper = domain?.max;
        }
        if (domain) {
            lower = Math.max(domain.min, Math.min(domain.max, lower));
            upper = Math.max(domain.min, Math.min(domain.max, upper));
        }
        if (lower > upper) [lower, upper] = [upper, lower];
        state.x1 = lower;
        state.x2 = upper;
    }
    this._updateCalendarHeatmapSelectionShapes(panelId, plot);
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
};

// The values a grid draws for an aggregation (what a command summarizes).
proto._calendarHeatmapZ = function(grid, aggregation) {
    return zForAggregation(grid, aggregation);
};

// A shared color range only means something with a second visible signal.
proto._calendarHeatmapSharedRangeAvailable = function(plot) {
    return (plot?.traces || []).filter(trace => this._isVisible(trace)).length > 1;
};

// The settings the options panel changes, each as its control does: the panel
// calls this, and so does a command (src/ai/commands.js). The geometry and the
// row height recompute (and rebuild the panel where it shows other fields);
// the aggregation recomputes only where a lazy file's cached cells cannot
// answer it; the colors restyle what is drawn. A value the control would not
// take is ignored, as there. Returns whether anything changed.
proto._setCalendarHeatmapOptions = function(panelId, patch = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return false;
    const state = this._ensureCalendarHeatmapState(plot);
    let changed = false;
    let recompute = false;
    let rebuild = false;
    let restyle = false;
    let manualColor = false;
    const set = (key, value) => {
        if (state[key] === value) return false;
        state[key] = value;
        changed = true;
        return true;
    };
    for (const [key, value] of Object.entries(patch)) {
        if (key === 'calendarMode' && HEATMAP_CALENDAR_MODES.has(value)) {
            if (set('calendarMode', value)) recompute = rebuild = true;
        } else if (key === 'rowStepMode' && (value === 'auto' || value === 'fixed')) {
            if (set('rowStepMode', value)) recompute = rebuild = true;
        } else if (key === 'rowStepMinutes') {
            // Only a height that divides the day tiles it: the nearest one that does.
            const typed = Number(value) * CALENDAR_HEATMAP_MINUTE_MS;
            if (!(typed > 0)) continue;
            const minutes = normalizeCalendarHeatmapRowStepMs(typed) / CALENDAR_HEATMAP_MINUTE_MS;
            const fixed = set('rowStepMode', 'fixed');
            if (set('rowStepMinutes', minutes) || fixed) recompute = true;
            if (fixed) rebuild = true;
        } else if (key === 'aggregation' && HEATMAP_AGGREGATIONS.has(value)) {
            const previous = state.aggregation;
            if (!set('aggregation', value)) continue;
            // Eager keeps every accumulator, so any switch is a restyle. Lazy
            // caches one aggregate shape: switching to or from the Integral (a
            // different SQL pipeline and cell shape) needs a re-query; among the
            // sample-weighted aggregations the cached cells already carry
            // sum/mean/min/max/count.
            const hasLazy = (plot.traces || []).some(trace => traceIsLazy(this, trace));
            if (hasLazy && (value === 'integral' || previous === 'integral')) recompute = true;
            else restyle = true;
        } else if (key === 'colorScale' && HEATMAP_COLOR_SCALES.has(value)) {
            if (set('colorScale', value)) restyle = true;
        } else if (key === 'reverseColorScale' && typeof value === 'boolean') {
            if (set('reverseColorScale', value)) restyle = true;
        } else if (key === 'sharedColorRange' && typeof value === 'boolean') {
            if (value && !this._calendarHeatmapSharedRangeAvailable(plot)) continue;
            if (!set('sharedColorRange', value)) continue;
            restyle = true;
            if (value && state.aggregation !== 'count') {
                const units = new Set((plot._calendarHeatmapModels || [])
                    .filter(model => this._isVisible(model.trace))
                    .map(model => this._varUnit(model.trace.varName, model.trace.fileId) || ''));
                if (units.size > 1) this._setCalendarHeatmapStatus(plot, text('heatmapSharedUnitsWarning'), 'warning');
            }
        } else if (key === 'colorRangeMode' && HEATMAP_COLOR_RANGE_MODES.has(value)) {
            if (!set('colorRangeMode', value)) continue;
            // Manual starts from the range drawn, so its fields are never empty.
            if (value === 'manual' && !(Number.isFinite(state.colorMin) && Number.isFinite(state.colorMax) && state.colorMin < state.colorMax)) {
                const matrices = (plot._calendarHeatmapModels || []).map(model => zForAggregation(model.grid, state.aggregation));
                const bounds = this._calendarHeatmapColorBounds({ ...state, colorRangeMode: 'auto' }, matrices);
                state.colorMin = bounds[0];
                state.colorMax = bounds[1];
            }
            rebuild = restyle = true;
        } else if (key === 'colorMin' || key === 'colorMax') {
            if (set(key, finiteOrNull(value))) manualColor = true;
        }
    }
    if (!changed) return false;
    if (rebuild) this._renderCalendarHeatmapOptionsPanel(panelId, plot);
    if (manualColor && !restyle && state.colorRangeMode === 'manual') {
        if (Number.isFinite(state.colorMin) && Number.isFinite(state.colorMax) && state.colorMin < state.colorMax) restyle = true;
        else this._setCalendarHeatmapStatus(plot, text('heatmapManualRangeInvalid'), 'warning');
    }
    if (recompute) {
        this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
    } else if (restyle) {
        // z is derived from the retained per-cell accumulators/customdata; no
        // transformed source array is read again here.
        this._renderCalendarHeatmapModels(panelId, plot, { preserveView: true });
        this._syncCalendarHeatmapSummary(plot);
    }
    return true;
};

// The range the heatmap reads, as the range section sets it: the whole signal,
// or [x1, x2] (milliseconds since 1970), kept inside the signal.
proto._setCalendarHeatmapRange = function(panelId, { full = true, x1 = null, x2 = null } = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    if (full) {
        this._setCalendarHeatmapRangeMode(panelId, true);
        return;
    }
    const state = this._ensureCalendarHeatmapState(plot);
    const domain = this._calendarHeatmapDomain(plot);
    const clamp = (value) => (domain ? Math.max(domain.min, Math.min(domain.max, value)) : value);
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = false;
    state.x1 = clamp(Math.min(x1, x2));
    state.x2 = clamp(Math.max(x1, x2));
    this._updateCalendarHeatmapSelectionShapes(panelId, plot);
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
};

proto._scheduleCalendarHeatmapRecompute = function(panelId, options = {}) {
    const plot = this.plots.get(panelId);
    if (!plot?.heatmapDiv || plot.mode !== 'heatmap') return;
    clearTimeout(plot._calendarHeatmapRecomputeTimer);
    plot._calendarHeatmapRecomputeTimer = null;
    // A lazy file's query in flight answers settings that have just changed:
    // stop it now, so the new one does not queue behind it on DuckDB (#384).
    // What it drew stays on screen until the new result replaces it.
    this._abortAnalysisRun(plot, '_calendarHeatmapRunAbort');
    this._abortAnalysisRun(plot, '_calendarHeatmapEagerAbort');
    const run = () => {
        plot._calendarHeatmapRecomputeTimer = null; // fired: no longer waiting (_analysisBusy)
        const state = this._ensureCalendarHeatmapState(plot);
        const adjusted = this._autoLimitAnalysisRange(plot, state, 'heatmap');
        if (adjusted) this._updateCalendarHeatmapSelectionShapes(panelId, plot);
        this._setCalendarHeatmapStatus(plot, text('heatmapLoading'), 'loading');
        plot.heatmapContainer?.setAttribute('aria-busy', 'true');
        // Paint the status and truthful selection before eager aggregation.
        this._runAnalysisAfterPaint(
            plot,
            '_calendarHeatmapRecomputeRun',
            () => plot.mode === 'heatmap' && !!plot.heatmapDiv,
            () => this._recomputeCalendarHeatmap(panelId, plot),
        );
    };
    if (options.immediate) run();
    else plot._calendarHeatmapRecomputeTimer = setTimeout(run, HEATMAP_RECOMPUTE_DEBOUNCE_MS);
};

proto._calendarHeatmapSeriesForTrace = function(trace, range = null) {
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
    const values = this._getTransformedVariableData(trace.fileId, trace.varName);
    const length = Math.min(times?.length || 0, values?.length || 0);
    if (!length || !range) return { times, values };
    let [lower, upper] = range;
    if (lower > upper) [lower, upper] = [upper, lower];
    const start = Math.max(0, Math.min(length, this._lowerBound(times, lower)));
    const end = Math.max(start, Math.min(length, this._upperBound(times, upper)));
    return {
        times: times.slice(start, end),
        values: values.slice(start, end),
    };
};

proto._recomputeCalendarHeatmap = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.heatmapDiv || plot.mode !== 'heatmap') return;
    const token = (plot._calendarHeatmapToken || 0) + 1;
    plot._calendarHeatmapToken = token;
    const state = this._ensureCalendarHeatmapState(plot);
    const warnings = state.autoRangeWarning ? [state.autoRangeWarning] : [];
    const eager = [];
    const allTraces = plot.traces || [];

    state.dirty = false;
    this._syncCalendarHeatmapDirtyUi(plot);
    this._setCalendarHeatmapStatus(plot, text('heatmapLoading'), 'loading');
    plot.heatmapContainer?.setAttribute('aria-busy', 'true');

    const lazyTraces = [];
    for (const trace of allTraces) {
        const name = this._traceName(trace.varName, trace.fileId);
        const eligibility = this._calendarHeatmapTraceEligibility(trace);
        if (!eligibility.ok) {
            warnings.push(`${name}: ${eligibility.reason}`);
            continue;
        }
        if (traceIsLazy(this, trace)) {
            lazyTraces.push(trace);
            continue;
        }
        eager.push(trace);
    }

    // A lazy file whose axis is the row number must be counted before its
    // domain can be told; counted once, then this pass runs again.
    const uncounted = [...new Set(lazyTraces.map(trace => trace.fileId))].filter(fileId => this._needsLazyRowCount(fileId));
    if (uncounted.length) {
        Promise.all(uncounted.map(fileId => this._ensureLazyRowCount(fileId))).then(() => {
            if (plot._calendarHeatmapToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'heatmap') return;
            this._recomputeCalendarHeatmap(panelId, plot);
        });
        return;
    }

    if (!eager.length && !lazyTraces.length) {
        plot._calendarHeatmapModels = [];
        state.warnings = warnings;
        Plotly.react(plot.heatmapDiv, [], this._buildCalendarHeatmapLayout(plot, []), this._getPlotlyConfig());
        this._setCalendarHeatmapStatus(
            plot,
            warnings.join(' | ') || text('heatmapNoTraces'),
            warnings.length ? 'blocked' : 'muted',
        );
        plot.heatmapContainer?.setAttribute('aria-busy', 'false');
        this._syncCalendarHeatmapSummary(plot);
        return;
    }

    const domain = this._calendarHeatmapDomain(plot);
    if (!domain) {
        plot._calendarHeatmapModels = [];
        state.warnings = [text('heatmapNoRows')];
        Plotly.react(plot.heatmapDiv, [], this._buildCalendarHeatmapLayout(plot, []), this._getPlotlyConfig());
        this._setCalendarHeatmapStatus(plot, text('heatmapNoRows'), 'warning');
        plot.heatmapContainer?.setAttribute('aria-busy', 'false');
        return;
    }

    const [rangeStart, rangeEnd] = this._activeCalendarHeatmapRange(plot);
    // Every eligible trace (eager or lazy) is retained so legend hide/show can
    // expose its subplot without recomputing. Count those retained dense grids
    // for the hard memory limit, including temporarily hidden ones.
    const retainedTraceCount = (eager.length + lazyTraces.length) || 1;
    const runtime = globalThis.electronAPI ? 'desktop' : 'web';
    const densifyOptions = {
        calendarMode: state.calendarMode,
        aggregation: state.aggregation,
        // null asks both paths to count the row height from the data.
        rowStepMs: this._calendarHeatmapRowStepMs(state),
        domainStart: state.rangeFull ? domain.min : rangeStart,
        domainEnd: state.rangeFull ? domain.max : rangeEnd,
        traceCount: retainedTraceCount,
        runtime,
    };
    const modelByTrace = new Map();
    // A cell shorter than the step cannot be filled, and it is the grid that
    // is coarse, not any one signal: on a panel of three extractions the same
    // sentence behind three long names was a paragraph nobody reads. Noted
    // once here and said once below, without a name in front of it.
    let coarseSampling = false;
    const noteGridWarnings = (trace, grid) => {
        if (!Array.isArray(grid?.warnings)) return;
        for (const item of grid.warnings) {
            if ((item === 'dataGaps' || item === 'integralUnavailable') && state.aggregation !== 'integral') continue;
            if (item === 'coarseSampling') {
                coarseSampling = true;
                continue;
            }
            const message = {
                dataGaps: text('heatmapDataGaps'),
                integralUnavailable: text('heatmapIntegralUnsorted'),
            }[item] || item;
            warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${message}`);
        }
    };
    const noteGridFailure = (trace, grid) => {
        const reason = grid?.reason === 'cellLimit'
            ? `cell limit (${grid?.limit?.gridCells ?? grid?.meta?.gridCells ?? '?'})`
            : (grid?.reason || text('heatmapNoRows'));
        warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${reason}`);
    };

    // The eager aggregation is the range-dependent cost; the auto-limit
    // reconsider measures exactly this and nothing around it. A trace of many
    // rows is aggregated on the compute worker (the same kernel), so the page
    // and the Cancel button stay free; this run's signal stops it, and so does
    // a newer run.
    const eagerSignal = eager.length ? this._analysisRunSignal(plot, '_calendarHeatmapEagerAbort') : null;
    const eagerDone = this._measureAnalysisKernelAsync(panelId, plot, async () => {
        for (const trace of eager) {
            const span = this._analysisSpan(trace, state.rangeFull ? null : [rangeStart, rangeEnd]);
            if (span.end <= span.start) {
                warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${text('heatmapNoRows')}`);
                continue;
            }
            if ((span.times.length || 0) !== (span.values.length || 0)) {
                warnings.push(`${this._traceName(trace.varName, trace.fileId)}: time/value length mismatch`);
            }
            try {
                const grid = await this._analysisKernelOnRows({
                    op: 'analysis:heatmap',
                    kernel: buildCalendarHeatmap,
                    sources: [span.times, span.values],
                    start: span.start,
                    end: span.end,
                    signal: eagerSignal,
                    payload: ([times, values]) => ({
                        times,
                        values,
                        calendarMode: state.calendarMode,
                        aggregation: state.aggregation,
                        // Eager arrays are already cropped with binary bounds.
                        rangeStart: null,
                        rangeEnd: null,
                        // Transformed arrays already include crop and timeShift.
                        timeShiftMs: 0,
                        rowStepMs: densifyOptions.rowStepMs,
                        domainStart: densifyOptions.domainStart,
                        domainEnd: densifyOptions.domainEnd,
                        traceCount: retainedTraceCount,
                        runtime,
                    }),
                });
                if (!grid?.ok) { noteGridFailure(trace, grid); continue; }
                noteGridWarnings(trace, grid);
                modelByTrace.set(trace, { trace, grid });
            } catch (error) {
                if (error?.name === 'AbortError') throw error;
                warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${error?.message || String(error)}`);
            }
        }
    }, warnings).finally(() => this._settleAnalysisRun(plot, '_calendarHeatmapEagerAbort', eagerSignal));

    // Lazy traces are aggregated exactly in DuckDB (never the overview), then
    // densified through the same kernel path as eager. Group by file so each
    // file is scanned once for all of its requested vars.
    const lazyPromise = eagerDone.then((measured) => {
        // The measurement widened the range and rescheduled, or a newer run
        // took over while the eager traces were aggregated: this pass is stale.
        if (measured.superseded || plot._calendarHeatmapToken !== token) return { aborted: true };
        return lazyTraces.length
            ? this._runLazyCalendarHeatmap(panelId, plot, token, lazyTraces, densifyOptions, {
                rangeFull: state.rangeFull, rangeStart, rangeEnd, warnings, noteGridWarnings, noteGridFailure, modelByTrace,
            })
            : undefined;
    });

    lazyPromise.then((outcome) => {
        // Its query was stopped: Cancel, or a newer run that takes over.
        if (outcome?.aborted) return;
        if (plot._calendarHeatmapToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'heatmap') return;
        // Preserve original trace order across the eager/lazy split.
        const models = allTraces.map(trace => modelByTrace.get(trace)).filter(Boolean);
        if (coarseSampling) warnings.push(text('heatmapCoarseSampling'));
        if (models.filter(model => this._isVisible(model.trace)).length > HEATMAP_MANY_TRACES_WARNING) {
            warnings.push(text('heatmapManyTraces'));
        }
        if (state.sharedColorRange && state.aggregation !== 'count') {
            const units = new Set(models
                .filter(model => this._isVisible(model.trace))
                .map(model => this._varUnit(model.trace.varName, model.trace.fileId) || ''));
            if (units.size > 1) warnings.push(text('heatmapSharedUnitsWarning'));
        }
        plot._calendarHeatmapModels = models;
        state.warnings = warnings.slice(0, 20);
        if (!models.length) {
            Plotly.react(plot.heatmapDiv, [], this._buildCalendarHeatmapLayout(plot, []), this._getPlotlyConfig());
            this._setCalendarHeatmapStatus(plot, warnings.join(' | ') || text('heatmapNoRows'), warnings.length ? 'warning' : 'muted');
            plot.heatmapContainer?.setAttribute('aria-busy', 'false');
            this._syncCalendarHeatmapSummary(plot);
            return;
        }
        this._renderCalendarHeatmapModels(panelId, plot, { preserveView: false }).then((rendered) => {
            if (!rendered) return;
            if (plot._calendarHeatmapToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'heatmap') return;
            this._noteCalendarHeatmapReady(plot);
        });
    }).catch((error) => {
        // Stopped: Cancel, or a newer run that takes over.
        if (error?.name === 'AbortError') return;
        if (plot._calendarHeatmapToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'heatmap') return;
        plot.heatmapContainer?.setAttribute('aria-busy', 'false');
        this._setCalendarHeatmapStatus(plot, error?.message || String(error), 'error');
    });
};

// Query DuckDB for the lazy traces (grouped per file, one scan each), densify
// each returned sparse trace through the shared kernel, and fill modelByTrace.
// Every row of the file is aggregated, by the axis the panel shows
// (_lazyCalendarTimeSql) and with the file's transforms; a signal whose values
// have SQL over the file — a column, a data tool's output, a formula — is
// exact, and one that exists only on the overview is left out and said so.
// Resolves to { aborted: true } when its queries were stopped (Cancel, or a
// newer run scheduled: _scheduleCalendarHeatmapRecompute), for the caller to
// draw nothing.
proto._runLazyCalendarHeatmap = async function(panelId, plot, token, lazyTraces, densifyOptions, ctx) {
    // This run's signal: a newer run aborts it, and so does Cancel.
    const signal = this._analysisRunSignal(plot, '_calendarHeatmapRunAbort');
    try {
        return await this._runLazyCalendarHeatmapQueries(panelId, plot, token, lazyTraces, densifyOptions, ctx, signal);
    } finally {
        this._settleAnalysisRun(plot, '_calendarHeatmapRunAbort', signal);
    }
};

proto._runLazyCalendarHeatmapQueries = async function(panelId, plot, token, lazyTraces, densifyOptions, ctx, signal) {
    const byFile = new Map();
    for (const trace of lazyTraces) {
        if (!byFile.has(trace.fileId)) byFile.set(trace.fileId, []);
        byFile.get(trace.fileId).push(trace);
    }
    for (const [fileId, traces] of byFile) {
        if (plot._calendarHeatmapToken !== token) return;
        const data = this.files.get(fileId)?.data;
        const source = data?._duckdb?.source;
        const timeSql = this._lazyCalendarTimeSql(fileId);
        if (!source?.getCalendarHeatmapAggregates || !timeSql) {
            for (const trace of traces) ctx.warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${text('heatmapCalendarRequired')}`);
            continue;
        }
        const transform = this._fileTransform(fileId);
        const timeShiftMs = this._parseTimeShift(fileId, transform.timeShift) || 0;
        const cropStart = this._parseTimeBoundary(fileId, transform.cropStart);
        const cropEnd = this._parseTimeBoundary(fileId, transform.cropEnd);
        const cropRange = (cropStart != null || cropEnd != null)
            ? [cropStart ?? -Infinity, cropEnd ?? Infinity]
            : null;
        const transforms = {};
        for (const trace of traces) {
            const sign = this.isVariableSignInverted?.(fileId, trace.varName) ? -1 : 1;
            transforms[trace.varName] = { gain: transform.gain * sign, yOffset: transform.yOffset };
        }
        try {
            const result = await source.getCalendarHeatmapAggregates(data, traces.map(t => t.varName), {
                calendarMode: densifyOptions.calendarMode,
                aggregation: densifyOptions.aggregation,
                rowStepMs: densifyOptions.rowStepMs,
                timeShiftMs,
                cropRange,
                selectionRange: ctx.rangeFull ? null : [ctx.rangeStart, ctx.rangeEnd],
                transforms,
                timeSql,
                signal,
            });
            if (plot._calendarHeatmapToken !== token) return;
            if (!result?.ok) {
                const reason = result?.reason === 'notDatetime' ? text('heatmapCalendarRequired') : (result?.reason || text('heatmapNoRows'));
                for (const trace of traces) ctx.warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${reason}`);
                continue;
            }
            for (const blockedName of result.blocked || []) {
                ctx.warnings.push(`${this._traceName(blockedName, fileId)}: ${text('heatmapLazyDerivedUnsupported')}`);
            }
            const entryByVar = new Map(result.traces.map(entry => [entry.varName, entry]));
            for (const trace of traces) {
                const entry = entryByVar.get(trace.varName);
                const cells = entry?.cells;
                if (!cells) continue;
                // No row of the file in the scope (a selection outside the crop):
                // what the in-memory branch says of an empty series.
                if (!cells.some(cell => Number(cell.nScope) > 0)) {
                    ctx.warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${text('heatmapNoRows')}`);
                    continue;
                }
                if (densifyOptions.aggregation === 'integral' && entry.integralAvailable === false) {
                    ctx.warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${text('heatmapIntegralUnsorted')}`);
                }
                const dense = densifyCalendarHeatmap(
                    {
                        accumulators: cells,
                        calendarMode: densifyOptions.calendarMode,
                        // The height the query bucketed by: counted there when
                        // it is automatic, so the dense grid must use the same
                        // one or the cells would land in the wrong rows.
                        rowStepMs: entry.rowStepMs ?? result.rowStepMs ?? densifyOptions.rowStepMs,
                        rowStepAuto: result.rowStepAuto ?? (densifyOptions.rowStepMs == null),
                        // The kernel reports it among the sparse result's
                        // warnings; the query reports it as a flag, so it
                        // joins the same list and reads the same.
                        warnings: result.samplingIsCoarse ? ['coarseSampling'] : [],
                        rangeActive: !ctx.rangeFull,
                        rangeStartMs: ctx.rangeFull ? null : ctx.rangeStart,
                        rangeEndMs: ctx.rangeFull ? null : ctx.rangeEnd,
                        domainStartMs: densifyOptions.domainStart,
                        domainEndMs: densifyOptions.domainEnd,
                    },
                    densifyOptions,
                );
                if (!dense?.ok) { ctx.noteGridFailure(trace, dense); continue; }
                if (!dense.stats) dense.stats = this._calendarHeatmapStatsFromCells(cells);
                ctx.noteGridWarnings(trace, dense);
                ctx.modelByTrace.set(trace, { trace, grid: dense });
            }
        } catch (error) {
            if (error?.name === 'AbortError') {
                // Cancelled from the pill (its token is gone already), or a
                // query shared with a panel whose analysis was cancelled: this
                // run did not ask for that, so it starts again.
                if (this._isForeignAbort(error, signal)) {
                    plot._calendarHeatmapToken = (plot._calendarHeatmapToken || 0) + 1;
                    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
                }
                return { aborted: true };
            }
            for (const trace of traces) ctx.warnings.push(`${this._traceName(trace.varName, trace.fileId)}: ${error?.message || String(error)}`);
        }
    }
};

// Total-sample counts for the drawer summary, matching the eager stats shape.
proto._calendarHeatmapStatsFromCells = function(cells) {
    let nScope = 0;
    let nFinite = 0;
    for (const cell of cells || []) {
        nScope += Number(cell.nScope) || 0;
        nFinite += Number(cell.nFinite) || 0;
    }
    return { nScope, nFinite, nInvalid: Math.max(0, nScope - nFinite) };
};

proto._calendarHeatmapGridHoverText = function(grid, trace, z, aggregation) {
    const customdata = grid?.customdata || [];
    const x = grid?.x || [];
    const y = grid?.y || [];
    const name = escapeHtml(this._traceName(trace.varName, trace.fileId));
    const rawUnit = unitForAggregation(this._varUnit(trace.varName, trace.fileId), aggregation);
    const aggregationLabel = escapeHtml(text(aggregationLabelKey[aggregation] || aggregation));
    // A Day x hour row is as tall as the grid says; it is only an hour while
    // the sampling step is one (see _calendarHeatmapRowStepMs).
    const rowStepMs = Number(grid?.meta?.rowStepMs) || CALENDAR_HEATMAP_HOUR_MS;
    return z.map((row, rowIndex) => row.map((value, columnIndex) => {
        const cell = customdata?.[rowIndex]?.[columnIndex];
        const fallbackStart = grid?.meta?.calendarMode === 'day-hour'
            ? Number(x[columnIndex]) + Number(y[rowIndex]) * rowStepMs
            : Number(x[columnIndex]) + (Number(y[rowIndex]) - 1) * CALENDAR_HEATMAP_DAY_MS;
        const start = Number(cellValue(cell, 'cellStartMs', fallbackStart));
        const duration = grid?.meta?.calendarMode === 'day-hour' ? rowStepMs : CALENDAR_HEATMAP_DAY_MS;
        const end = Number(cellValue(cell, 'cellEndMs', start + duration));
        const nScope = Number(cellValue(cell, 'nScope', 0));
        const nFinite = Number(cellValue(cell, 'nFinite', 0));
        const nInvalid = Number(cellValue(cell, 'nInvalid', Math.max(0, nScope - nFinite)));
        const partial = !!cellValue(cell, 'partial', false);
        // Read like every other hover (utils/readout-format.js): "7.213 mV".
        const displayValue = Number.isFinite(value)
            ? escapeHtml(formatReadout(value, { unit: rawUnit, format: i18n.numberFormat }))
            : '—';
        const title = `<b>${name}</b>`;
        const calendarLabel = grid?.meta?.calendarMode === 'day-hour'
            ? `${utcDateLabel(x[columnIndex])} · ${calendarHeatmapRowLabel(y[rowIndex], rowStepMs)} UTC`
            : `${isoWeekLabel(x[columnIndex])} · ${escapeHtml(localizedWeekdays()[Math.max(0, Number(y[rowIndex]) - 1)] || '')} · ${utcDateLabel(start)} (week starts ${utcDateLabel(x[columnIndex])})`;
        return [
            title,
            calendarLabel,
            `${text('heatmapInterval')}: ${escapeHtml(utcIso(start))} → ${escapeHtml(utcIso(end))}`,
            `${aggregationLabel}: ${displayValue}`,
            `${text('heatmapSamples')}: ${nScope} · ${text('heatmapFinite')}: ${nFinite} · ${text('heatmapInvalid')}: ${nInvalid}`,
            partial ? text('heatmapPartial') : '',
        ].filter(Boolean).join('<br>');
    }));
};

proto._calendarHeatmapColorBounds = function(state, zMatrices) {
    if (state.colorRangeMode === 'manual'
        && Number.isFinite(state.colorMin)
        && Number.isFinite(state.colorMax)
        && state.colorMin < state.colorMax) {
        return [state.colorMin, state.colorMax];
    }
    let minimum = Infinity;
    let maximum = -Infinity;
    for (const matrix of zMatrices) {
        for (const row of matrix || []) {
            for (const value of row || []) {
                if (!Number.isFinite(value)) continue;
                minimum = Math.min(minimum, value);
                maximum = Math.max(maximum, value);
            }
        }
    }
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return [null, null];
    // Plotly rejects a degenerate zmin === zmax and silently keeps whatever
    // range the trace had before, so a constant map (Finite count with regular
    // sampling, a constant signal) would otherwise freeze the previous scale.
    if (minimum === maximum) return [minimum - 0.5, maximum + 0.5];
    return [minimum, maximum];
};

// Gap cells hold no integral, so the main trace leaves them empty and this
// overlay paints them in the palette's gap color. It is drawn after the trace it
// belongs to, and only under the integral, where a hole in the data actually
// invalidates the value.
proto._buildCalendarHeatmapGapTrace = function(plot, model, axisSuffix) {
    const state = this._ensureCalendarHeatmapState(plot);
    if (state.aggregation !== 'integral') return null;
    const grid = model.grid;
    const customdata = grid?.customdata;
    if (!Array.isArray(customdata)) return null;

    let gapCount = 0;
    const z = customdata.map(row => (Array.isArray(row) ? row.map((cell) => {
        if (!cell?.hasGap) return null;
        gapCount++;
        return 1;
    }) : []));
    if (!gapCount) return null;

    const name = escapeHtml(this._traceName(model.trace.varName, model.trace.fileId));
    const hoverText = customdata.map(row => (Array.isArray(row) ? row.map((cell) => {
        if (!cell?.hasGap) return '';
        const missing = formatDurationMs(cell.missingMs);
        return [
            `<b>${name}</b>`,
            `${text('heatmapInterval')}: ${escapeHtml(utcIso(cell.cellStartMs))} → ${escapeHtml(utcIso(cell.cellEndMs))}`,
            text('heatmapGapCell'),
            missing ? `${text('heatmapGapMissing')}: ${missing}` : '',
        ].filter(Boolean).join('<br>');
    }) : []));

    const color = HEATMAP_GAP_COLORS[state.colorScale] || HEATMAP_GAP_COLORS.Viridis;
    return {
        type: 'heatmap',
        x: (grid.x || []).map(utcIso),
        y: grid.y || [],
        z,
        text: hoverText,
        hovertemplate: '%{text}<extra></extra>',
        hoverongaps: false,
        colorscale: [[0, color], [1, color]],
        zmin: 0,
        zmax: 1,
        showscale: false,
        zsmooth: false,
        name: text('heatmapGapLegend'),
        xaxis: 'x',
        yaxis: `y${axisSuffix}`,
    };
};

proto._buildCalendarHeatmapPlot = function(plot, models) {
    const state = this._ensureCalendarHeatmapState(plot);
    const visibleModels = (models || []).filter(model => this._isVisible(model.trace));
    const matrices = visibleModels.map(model => zForAggregation(model.grid, state.aggregation));
    const sharedBounds = this._calendarHeatmapColorBounds(state, matrices);
    const sharedColor = state.sharedColorRange;
    const traces = [];

    visibleModels.forEach((model, index) => {
        const grid = model.grid;
        const z = matrices[index];
        const axisSuffix = index === 0 ? '' : String(index + 1);
        const ownBounds = sharedColor ? sharedBounds : this._calendarHeatmapColorBounds(state, [z]);
        const heatmapTrace = {
            type: 'heatmap',
            x: (grid.x || []).map(utcIso),
            y: grid.y || [],
            z,
            customdata: grid.customdata,
            text: this._calendarHeatmapGridHoverText(grid, model.trace, z, state.aggregation),
            hovertemplate: '%{text}<extra></extra>',
            hoverongaps: false,
            connectgaps: false,
            zsmooth: false,
            name: this._traceName(model.trace.varName, model.trace.fileId),
            xaxis: 'x',
            yaxis: `y${axisSuffix}`,
            showscale: true,
        };
        if (sharedColor) {
            heatmapTrace.coloraxis = 'coloraxis';
            heatmapTrace.showscale = index === 0;
        } else {
            heatmapTrace.colorscale = state.colorScale;
            heatmapTrace.reversescale = state.reverseColorScale;
            if (ownBounds[0] != null) heatmapTrace.zmin = ownBounds[0];
            if (ownBounds[1] != null) heatmapTrace.zmax = ownBounds[1];
            heatmapTrace.colorbar = {
                x: 1.01,
                y: 1 - (index + 0.5) / Math.max(1, visibleModels.length),
                len: Math.max(0.12, 0.82 / Math.max(1, visibleModels.length)),
                thickness: 10,
                title: {
                    text: unitForAggregation(this._varUnit(model.trace.varName, model.trace.fileId), state.aggregation),
                    side: 'right',
                },
            };
        }
        traces.push(heatmapTrace);
        const gapTrace = this._buildCalendarHeatmapGapTrace(plot, model, axisSuffix);
        if (gapTrace) traces.push(gapTrace);
    });
    return { traces, layout: this._buildCalendarHeatmapLayout(plot, visibleModels, matrices, sharedBounds) };
};

// What the grid is, for the X axis title: "Week × day", or "Day × hour" with
// the height its rows actually have — "Day × 3 h" on a file written every
// three hours, so the axis never claims a resolution the grid does not have.
proto._calendarHeatmapGeometryLabel = function(plot, state = this._ensureCalendarHeatmapState(plot)) {
    if (state.calendarMode === 'week-day') return text('heatmapWeekDay');
    const rowStepMs = this._calendarHeatmapGridRowStepMs(plot, state);
    if (rowStepMs === CALENDAR_HEATMAP_HOUR_MS) return text('heatmapDayHour');
    return text('heatmapDayStep').replace('{step}', formatCalendarHeatmapRowStep(rowStepMs));
};

proto._buildCalendarHeatmapLayout = function(plot, models = [], matrices = [], sharedBounds = [null, null]) {
    const { bg, gridColor, fontColor } = this._colors();
    const state = this._ensureCalendarHeatmapState(plot);
    const count = models.length;
    const layout = {
        paper_bgcolor: bg,
        plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        margin: { l: 94, r: state.sharedColorRange ? 76 : 96, t: 20, b: 64 },
        autosize: true,
        hovermode: 'closest',
        showlegend: false,
        // Not keyed on the row height: the Y axes are fixedrange, so there is
        // no user-driven range to keep and the explicit one below always
        // wins, while a changed revision would throw away the X zoom of
        // someone who only asked for taller rows
        // (scripts/e2e-heatmap-rows.mjs checks every row is drawn).
        uirevision: `calendar-heatmap-${state.calendarMode}`,
        annotations: [],
    };
    if (!count) {
        layout.xaxis = { visible: false };
        layout.yaxis = { visible: false };
        layout.annotations.push({
            xref: 'paper', yref: 'paper', x: 0.5, y: 0.5,
            text: text('heatmapNoTraces'), showarrow: false,
            font: { color: fontColor, size: 12 },
        });
        return layout;
    }

    const firstGrid = models[0].grid;
    const xValues = (firstGrid.x || []).map(utcIso);
    const xLabels = (firstGrid.x || []).map(value => (state.calendarMode === 'week-day'
        ? isoWeekLabel(value)
        : utcDateLabel(value)));
    const rotated = xValues.length > 8;
    // A column per day over a year is 365 labels: only as many are drawn as
    // the pane is wide enough to read (axis-ticks.js).
    const xTicks = fitAxisTicks(xValues, xLabels, {
        sizePx: Math.max(0, (plot?.heatmapDiv?.clientWidth || 0) - layout.margin.l - layout.margin.r),
        labelPx: rotated ? AXIS_TICK_LABEL_WIDTH_ROTATED_PX : AXIS_TICK_LABEL_WIDTH_PX,
        // The figure is built before the pane has a width on the first paint;
        // a dozen dates is what this axis showed before it was measured.
        fallbackCapacity: 12,
    });
    layout.xaxis = {
        type: 'date',
        domain: [0, 1],
        anchor: count === 1 ? 'y' : `y${count}`,
        tickmode: 'array',
        tickvals: xTicks.tickvals,
        ticktext: xTicks.ticktext,
        tickangle: rotated ? -35 : 0,
        gridcolor: gridColor,
        linecolor: gridColor,
        tickcolor: gridColor,
        zeroline: false,
        title: { text: this._calendarHeatmapGeometryLabel(plot, state), font: { size: 10 } },
    };

    const weekdays = localizedWeekdays();
    // The title of each small multiple sits in the gap above its own plot, so the
    // gap has to clear both the label and some air below the previous heatmap.
    // Expressed in pixels: a paper fraction would shrink the gap in the shorter
    // week x day figure and widen it in the taller day x hour one.
    const figureHeight = plot?.heatmapDiv?.clientHeight || 420;
    const gap = Math.min(0.12 / Math.max(1, count), Math.max(0.008, HEATMAP_SUBPLOT_GAP_PX / figureHeight));
    models.forEach((model, index) => {
        const number = index + 1;
        const suffix = number === 1 ? '' : String(number);
        const top = 1 - index / count - gap;
        const bottom = 1 - (index + 1) / count + gap;
        // An explicit reversed range, not autorange: uirevision keeps whatever
        // range an axis first resolved to, and the panel is created before any
        // trace exists, so 'reversed' would never reach the first subplot and it
        // would show Sunday (or 23:00) on top.
        const rows = model.grid.y || [];
        const firstRow = rows.length ? Math.min(...rows) : 0;
        const lastRow = rows.length ? Math.max(...rows) : 1;
        const rowStepMs = Number(model.grid.meta?.rowStepMs) || CALENDAR_HEATMAP_HOUR_MS;
        const rowLabels = state.calendarMode === 'week-day'
            ? weekdays
            : rows.map(rowIndex => calendarHeatmapRowLabel(rowIndex, rowStepMs));
        // Two stacked heatmaps leave each subplot a few hundred pixels: 24
        // labels (or 96 on a quarter-hour row) would be drawn one over the
        // other, so only as many are kept as there is height to read them.
        const subplotHeightPx = Math.max(0, (top - bottom) * figureHeight);
        const yTicks = fitAxisTicks(rows, rowLabels, {
            sizePx: subplotHeightPx,
            labelPx: AXIS_TICK_LABEL_HEIGHT_PX,
            fallbackCapacity: 12,
        });
        layout[`yaxis${suffix}`] = {
            domain: [bottom, top],
            anchor: 'x',
            range: [lastRow + 0.5, firstRow - 0.5],
            tickmode: 'array',
            tickvals: yTicks.tickvals,
            ticktext: yTicks.ticktext,
            gridcolor: gridColor,
            linecolor: gridColor,
            tickcolor: gridColor,
            zeroline: false,
            fixedrange: true,
        };
        layout.annotations.push({
            xref: 'paper', yref: 'paper', x: 0, y: top,
            xanchor: 'left', yanchor: 'bottom', yshift: 3,
            text: escapeHtml(this._traceName(model.trace.varName, model.trace.fileId)),
            showarrow: false,
            font: { color: model.trace.color || fontColor, size: 11 },
        });
    });
    if (state.sharedColorRange) {
        layout.coloraxis = {
            colorscale: state.colorScale,
            reversescale: state.reverseColorScale,
            colorbar: { x: 1.01, thickness: 12 },
        };
        if (sharedBounds[0] != null) layout.coloraxis.cmin = sharedBounds[0];
        if (sharedBounds[1] != null) layout.coloraxis.cmax = sharedBounds[1];
    }
    void matrices;
    return layout;
};

// Scrolling is a last resort: the small multiples only get a per-plot floor
// (and therefore a scrollbar) when the pane is too short to show them at a
// legible height. Whenever they fit — a single signal, or two with the
// time-series hidden — the div follows the pane and no scrollbar appears.
proto._applyCalendarHeatmapMinHeight = function(plot) {
    if (!plot?.heatmapDiv) return;
    const visibleCount = (plot._calendarHeatmapModels || []).filter(model => this._isVisible(model.trace)).length;
    if (visibleCount <= 1) {
        plot.heatmapDiv.style.minHeight = '';
        return;
    }
    const state = this._ensureCalendarHeatmapState(plot);
    const dayHour = state.calendarMode === 'day-hour';
    // A Day x hour grid is not always 24 rows tall any more: eight 3 h rows
    // need a third of the room, and asking for the full height would put a
    // scrollbar on a figure that fits. The height asked for follows the rows
    // the grids actually have, between what a week needs and what 24 rows do.
    const rowCount = dayHour
        ? Math.max(1, Math.round(CALENDAR_HEATMAP_DAY_MS / this._calendarHeatmapGridRowStepMs(plot, state)))
        : 7;
    const scale = dayHour ? Math.min(1, Math.max(0.3, rowCount / 24)) : 1;
    const preferred = dayHour
        ? Math.max(
            HEATMAP_PREFERRED_PLOT_HEIGHT_WEEK_DAY,
            Math.round(HEATMAP_PREFERRED_PLOT_HEIGHT_DAY_HOUR * scale),
        )
        : HEATMAP_PREFERRED_PLOT_HEIGHT_WEEK_DAY;
    const legible = dayHour
        ? Math.max(
            HEATMAP_MIN_PLOT_HEIGHT_WEEK_DAY,
            Math.round(HEATMAP_MIN_PLOT_HEIGHT_DAY_HOUR * scale),
        )
        : HEATMAP_MIN_PLOT_HEIGHT_WEEK_DAY;
    const paneHeight = plot.heatmapDiv.parentElement?.clientHeight || 0;
    const fits = paneHeight > 0 && paneHeight / visibleCount >= legible;
    plot.heatmapDiv.style.minHeight = fits ? '' : `${visibleCount * preferred}px`;
};

// The cells found no room in their pane: said, and drawn once it grows.
proto._awaitCalendarHeatmapRoom = function(plot) {
    const message = text('heatmapNeedsRoom');
    // Said again after a recompute, whose 'loading' replaced it.
    if (plot._calendarHeatmapAwaitingRoom && plot._calendarHeatmapStatusMessage === message) return;
    plot._calendarHeatmapAwaitingRoom = true;
    plot.heatmapContainer?.setAttribute('aria-busy', 'false');
    this._setCalendarHeatmapStatus(plot, message, 'warning');
};

// The status of a drawn heatmap: its signals, its cells and the warnings.
proto._noteCalendarHeatmapReady = function(plot) {
    const state = this._ensureCalendarHeatmapState(plot);
    const models = plot._calendarHeatmapModels || [];
    const warnings = state.warnings || [];
    plot.heatmapContainer?.setAttribute('aria-busy', 'false');
    const cells = gridCellsSummary(models.map(model => model.grid), value => i18n.formatNumber(value));
    const ready = `${text('heatmapReady')} · ${text('heatmapCells').replace('{cells}', cells)}`;
    this._setCalendarHeatmapStatus(plot, warnings.length ? `${ready} — ${warnings.join(' | ')}` : ready, warnings.length ? 'warning' : 'ready');
    this._syncCalendarHeatmapSummary(plot);
    // An automatic row height is only known once it has been counted.
    this._syncCalendarHeatmapRowStepControl(plot, state);
};

// Resized to its pane; a size Plotly cannot draw at is drawn anew, which
// waits for room if there is none. What Plotly.Plots.resize does, but called
// here: it relayouts from a timer of its own, where "Something went wrong
// with axis scaling" is thrown to nobody and its promise never settles.
proto._resizeCalendarHeatmapDiv = function(panelId, plot) {
    const div = plot?.heatmapDiv;
    if (!div?.isConnected || div.offsetParent === null || !div._fullLayout) return;
    let resized;
    try {
        if (div.layout) {
            delete div.layout.width;
            delete div.layout.height;
        }
        resized = Promise.resolve(Plotly.relayout(div, { autosize: true }));
    } catch (error) {
        resized = Promise.reject(error);
    }
    resized.catch((error) => {
        if (!isAxisScalingError(error) || !plot._calendarHeatmapModels?.length) return;
        if (this.plots.get(panelId) !== plot || plot.mode !== 'heatmap') return;
        this._renderCalendarHeatmapModels(panelId, plot, { preserveView: true });
    });
};

// Cells that found no room: drawn anew, and waiting again if still none.
proto._drawCalendarHeatmapIfRoom = function(panelId, plot) {
    if (!plot?._calendarHeatmapAwaitingRoom || plot.mode !== 'heatmap' || this.plots.get(panelId) !== plot) return;
    this._renderCalendarHeatmapModels(panelId, plot, { preserveView: false });
};

proto._renderCalendarHeatmapModels = function(panelId, plot = this.plots.get(panelId), options = {}) {
    if (!plot?.heatmapDiv || plot.mode !== 'heatmap') return Promise.resolve();
    const previousRange = options.preserveView ? plot.heatmapDiv._fullLayout?.xaxis?.range : null;
    // Sized before building: the layout turns the subplot gaps into paper
    // fractions, which needs the height the div is about to have.
    this._applyCalendarHeatmapMinHeight(plot);
    const built = this._buildCalendarHeatmapPlot(plot, plot._calendarHeatmapModels || []);
    const wasAwaitingRoom = plot._calendarHeatmapAwaitingRoom;
    plot._calendarHeatmapAwaitingRoom = false;
    if (Array.isArray(previousRange)) {
        built.layout.xaxis = { ...(built.layout.xaxis || {}), range: previousRange, autorange: false };
    }
    // Moving a trace between the shared coloraxis and its own color scale leaves
    // the cells painted with the previous scale: Plotly.react applies the new
    // zmin/zmax (and even Plotly.redraw keeps the stale bitmap), so that switch
    // needs a full re-plot.
    const shared = this._ensureCalendarHeatmapState(plot).sharedColorRange;
    const colorModeChanged = plot._calendarHeatmapSharedApplied !== undefined
        && plot._calendarHeatmapSharedApplied !== shared;
    plot._calendarHeatmapSharedApplied = shared;
    const config = this._getPlotlyConfig();
    // Plotly throws (at once or later) "Something went wrong with axis
    // scaling" for a pane too short for its margins, and for a chart it
    // resized while squeezed so, even once there is room again.
    const attempt = (draw) => {
        try {
            return Promise.resolve(draw());
        } catch (error) {
            return Promise.reject(error);
        }
    };
    const replot = () => attempt(() => Plotly.newPlot(plot.heatmapDiv, built.traces, built.layout, config))
        .then(() => {
            this._installCalendarHeatmapAnalysisHandlers(plot);
            this._bindViewHistory(panelId, plot, { baseline: false });
        });
    const drawn = colorModeChanged
        ? replot()
        : attempt(() => Plotly.react(plot.heatmapDiv, built.traces, built.layout, config)).catch((error) => {
            if (!isAxisScalingError(error)) throw error;
            Plotly.purge(plot.heatmapDiv);
            return replot();
        });
    return drawn
        .then(() => {
            this._syncCalendarHeatmapSummary(plot);
            // Drawn at last, whichever redraw found the room: the status
            // that asked for it gives way.
            if (wasAwaitingRoom) this._noteCalendarHeatmapReady(plot);
            return true;
        })
        .catch((error) => {
            if (this.plots.get(panelId) === plot && plot.mode === 'heatmap') {
                // Still too short, a new plot too: the cells wait, said
                // plainly, and the resize observer tries again.
                if (isAxisScalingError(error)) this._awaitCalendarHeatmapRoom(plot);
                else this._setCalendarHeatmapStatus(plot, error?.message || String(error), 'error');
            }
            return false;
        });
};

proto._setCalendarHeatmapStatus = function(plot, message, kind = 'muted') {
    // While it loads, the shared computing pill with its Cancel button.
    this._noteAnalysisStatus?.(plot, kind, { label: message });
    const status = plot?.heatmapContainer?.querySelector('.heatmap-status');
    const displayKind = kind === 'blocked' ? 'warning' : kind;
    if (status) {
        status.textContent = (displayKind === 'warning' && message)
            ? text('heatmapWarningSeePanel')
            : (message || '');
        status.className = `heatmap-status heatmap-status-${displayKind}`;
        status.title = message || '';
    }
    plot._calendarHeatmapStatusMessage = message || '';
    plot._calendarHeatmapStatusKind = displayKind;
    this._syncCalendarHeatmapMessage(plot);
};

proto._syncCalendarHeatmapMessage = function(plot) {
    const box = this._calendarHeatmapOptionsPanel(plot)?.querySelector('.heatmap-message');
    if (!box) return;
    const message = plot._calendarHeatmapStatusMessage || '';
    const kind = plot._calendarHeatmapStatusKind || 'muted';
    const show = !!message && kind === 'warning';
    box.hidden = !show;
    box.textContent = show ? message : '';
    box.className = `fft-message heatmap-message fft-message-${kind}`;
};

proto._setCalendarHeatmapLayout = function(panelId, layout) {
    const plot = this.plots.get(panelId);
    if (!plot?.heatmapContainer || !HEATMAP_LAYOUTS.has(layout)) return;
    const state = this._ensureCalendarHeatmapState(plot);
    state.layout = layout;
    plot.heatmapContainer.classList.toggle('heatmap-layout-horizontal', layout === 'horizontal');
    plot.heatmapContainer.classList.toggle('heatmap-layout-vertical', layout === 'vertical');
    const splitter = plot.heatmapContainer.querySelector('.heatmap-splitter');
    splitter?.setAttribute('aria-orientation', layout === 'vertical' ? 'horizontal' : 'vertical');
    this._applyCalendarHeatmapMinHeight(plot);
    if (plot.div) this._resizePlotlyDiv(plot.div);
    if (plot.heatmapDiv) this._resizePlotlyDiv(plot.heatmapDiv);
};

proto._toggleCalendarHeatmapTimeSeries = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.heatmapContainer) return;
    const state = this._ensureCalendarHeatmapState(plot);
    state.timeSeriesHidden = !state.timeSeriesHidden;
    plot.heatmapContainer.classList.toggle('heatmap-time-series-hidden', state.timeSeriesHidden);
    const button = plot.heatmapContainer.querySelector('.heatmap-time-series-btn');
    if (button) {
        button.classList.toggle('active', state.timeSeriesHidden);
        button.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    }
    if (!state.timeSeriesHidden && plot.div) {
        this._resizePlotlyDiv(plot.div);
        this._refreshPanelDomOverlays?.(plot);
    }
    this._applyCalendarHeatmapMinHeight(plot);
    if (plot.heatmapDiv) this._resizePlotlyDiv(plot.heatmapDiv);
    this._syncCursorDisplay?.(panelId, plot);
    // The analysis pane's floating fit buttons go when it is the only pane
    // left: the toolbar's are then its own.
    this._refreshAnalysisFitButtons(plot);
};

proto._toggleCalendarHeatmapOptions = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.heatmapContainer) return;
    const state = this._ensureCalendarHeatmapState(plot);
    state.optionsVisible = !state.optionsVisible;
    syncEdgeToggle(plot.heatmapContainer, !state.optionsVisible);
    const options = this._calendarHeatmapOptionsPanel(plot);
    if (options) options.hidden = !state.optionsVisible;
    const button = plot.heatmapContainer.querySelector('.heatmap-options-btn');
    if (button) {
        button.classList.toggle('active', state.optionsVisible);
        button.setAttribute('aria-pressed', String(state.optionsVisible));
        button.textContent = state.optionsVisible ? text('heatmapHideOptions') : text('heatmapShowOptions');
        button.title = button.textContent;
    }
    if (plot.div) this._resizePlotlyDiv(plot.div);
    if (plot.heatmapDiv) this._resizePlotlyDiv(plot.heatmapDiv);
};

proto._resetCalendarHeatmapView = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;
    const state = this._ensureCalendarHeatmapState(plot);
    state.rangeFull = true;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.autoRangeWarning = null;
    state.x1 = null;
    state.x2 = null;
    state.colorRangeMode = 'auto';
    state.colorMin = null;
    state.colorMax = null;
    this._updateCalendarHeatmapSelectionShapes(panelId, plot);
    this._renderCalendarHeatmapOptionsPanel(panelId, plot);
    this._autoScalePlotTimeOnly(plot);
    if (plot.heatmapDiv) Plotly.relayout(plot.heatmapDiv, { 'xaxis.autorange': true });
    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
};

proto._autoScaleCalendarHeatmapPanel = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div) return Promise.resolve();
    const timePromise = this._autoScalePlotTimeOnly(plot);
    const heatmapPromise = plot.heatmapDiv
        ? Plotly.relayout(plot.heatmapDiv, { 'xaxis.autorange': true })
        : Promise.resolve();
    return Promise.all([timePromise, heatmapPromise]);
};

proto._installCalendarHeatmapSplitterHandlers = function(panelId, plot) {
    const splitter = plot?.heatmapContainer?.querySelector('.heatmap-splitter');
    if (!splitter || splitter._heatmapBound) return;
    splitter._heatmapBound = true;
    let dragging = false;
    const applyFraction = (fraction) => {
        if (!plot.heatmapContainer) return;
        const state = this._ensureCalendarHeatmapState(plot);
        state.split = Math.max(0.2, Math.min(0.8, fraction));
        plot.heatmapContainer.style.setProperty('--heatmap-split', `${Math.round(state.split * 1000) / 10}%`);
        splitter.setAttribute('aria-valuemin', '20');
        splitter.setAttribute('aria-valuemax', '80');
        splitter.setAttribute('aria-valuenow', String(Math.round(state.split * 100)));
        this._applyCalendarHeatmapMinHeight(plot);
        if (plot.div) this._resizePlotlyDiv(plot.div);
        if (plot.heatmapDiv) this._resizePlotlyDiv(plot.heatmapDiv);
    };
    const applyPointer = (event) => {
        const state = this._ensureCalendarHeatmapState(plot);
        const area = plot.heatmapContainer?.querySelector('.heatmap-plot-area');
        const rect = area?.getBoundingClientRect();
        if (!rect?.width || !rect?.height) return;
        const fraction = state.layout === 'vertical'
            ? (event.clientY - rect.top) / rect.height
            : (event.clientX - rect.left) / rect.width;
        applyFraction(fraction);
    };
    splitter.addEventListener('mousedown', (event) => {
        dragging = true;
        event.preventDefault();
        document.body.classList.add('heatmap-split-dragging');
    });
    splitter.addEventListener('keydown', (event) => {
        const state = this._ensureCalendarHeatmapState(plot);
        const lowerKey = state.layout === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
        const upperKey = state.layout === 'vertical' ? 'ArrowDown' : 'ArrowRight';
        let next = state.split;
        if (event.key === lowerKey) next -= 0.02;
        else if (event.key === upperKey) next += 0.02;
        else if (event.key === 'Home') next = 0.2;
        else if (event.key === 'End') next = 0.8;
        else return;
        event.preventDefault();
        applyFraction(next);
    });
    const onMove = event => { if (dragging) applyPointer(event); };
    const onUp = () => {
        dragging = false;
        document.body.classList.remove('heatmap-split-dragging');
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._calendarHeatmapSplitterDocListeners = { move: onMove, up: onUp };
    applyFraction(this._ensureCalendarHeatmapState(plot).split);
    void panelId;
};

proto._markCalendarHeatmapDirty = function(panelId, message = text('heatmapDirty')) {
    const plot = this.plots.get(panelId);
    if (!plot || plot.mode !== 'heatmap') return;
    this._ensureCalendarHeatmapState(plot).dirty = true;
    this._syncCalendarHeatmapDirtyUi(plot);
    this._setCalendarHeatmapStatus(plot, message, 'dirty');
};

proto._syncCalendarHeatmapDirtyUi = function(plot) {
    const state = this._ensureCalendarHeatmapState(plot);
    const button = plot?.heatmapContainer?.querySelector('.heatmap-refresh-btn');
    if (button) {
        button.hidden = !state.dirty;
        button.disabled = !state.dirty;
    }
};

proto._refreshDirtyCalendarHeatmap = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    this._ensureCalendarHeatmapState(plot).dirty = false;
    this._syncCalendarHeatmapDirtyUi(plot);
    this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true });
};

proto._calendarHeatmapOptionsPanel = function(plot) {
    return plot?.heatmapOptionsEl || plot?.heatmapContainer?.querySelector('.heatmap-options') || null;
};

proto._renderCalendarHeatmapOptionsPanel = function(panelId, plot) {
    const state = this._ensureCalendarHeatmapState(plot);
    const options = this._calendarHeatmapOptionsPanel(plot);
    if (!options) return;
    options.innerHTML = '';
    const message = document.createElement('div');
    message.className = 'fft-message heatmap-message';
    message.hidden = true;
    options.appendChild(message);
    this._syncCalendarHeatmapMessage(plot);

    const section = (label, tooltip = '') => {
        const heading = document.createElement('div');
        heading.className = 'heatmap-options-subtitle';
        heading.textContent = label;
        if (tooltip) heading.title = tooltip;
        options.appendChild(heading);
    };
    const row = (labelText, control, tooltip = '') => {
        const label = document.createElement('label');
        label.className = 'heatmap-option-row';
        if (tooltip) label.title = tooltip;
        const span = document.createElement('span');
        span.textContent = labelText;
        label.append(span, control);
        options.appendChild(label);
        return label;
    };
    const segmented = (items, current, onPick, classes = {}) => {
        const { wrapperClass = 'heatmap-segmented', buttonClass = 'heatmap-segmented-btn' } = classes;
        const wrapper = document.createElement('div');
        wrapper.className = wrapperClass;
        const buttons = [];
        for (const item of items) {
            const button = document.createElement('button');
            button.type = 'button';
            if (buttonClass) button.className = buttonClass;
            button.textContent = item.label;
            if (item.title) button.title = item.title;
            const active = item.value === current;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
            button.addEventListener('click', () => {
                buttons.forEach(candidate => {
                    const selected = candidate === button;
                    candidate.classList.toggle('active', selected);
                    candidate.setAttribute('aria-pressed', String(selected));
                });
                onPick(item.value);
            });
            buttons.push(button);
            wrapper.appendChild(button);
        }
        return wrapper;
    };
    const numberInput = (value, onChange) => {
        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.className = 'heatmap-number-input';
        input.value = value == null ? '' : String(value);
        input.addEventListener('change', () => onChange(input.value));
        return input;
    };
    const checkbox = (checked, onChange, { disabled = false } = {}) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!checked;
        input.disabled = disabled;
        input.addEventListener('change', () => onChange(input.checked));
        return input;
    };
    const select = (items, current, onChange) => {
        const element = document.createElement('select');
        element.className = 'heatmap-select';
        for (const item of items) {
            const option = document.createElement('option');
            option.value = item.value;
            option.textContent = item.label;
            if (item.title) option.title = item.title;
            option.selected = item.value === current;
            element.appendChild(option);
        }
        element.addEventListener('change', () => onChange(element.value));
        return element;
    };

    // The shared range block (analysis-range-methods.js), as every analysis
    // has it. This mode is calendar-only, so its bounds are always instants.
    const domain = this._calendarHeatmapDomain(plot);
    const activeRange = this._activeCalendarHeatmapRange(plot);
    const writeBound = (key, value) => {
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        state[key] = value;
        this._updateCalendarHeatmapSelectionShapes(panelId, plot);
    };
    options.appendChild(this._buildAnalysisRangeSection({
        prefix: 'heatmap',
        rangeFull: state.rangeFull,
        lo: activeRange[0],
        hi: activeRange[1],
        domain,
        calendar: true,
        onMode: (full) => this._setCalendarHeatmapRangeMode(panelId, full),
        onType: (key, value) => {
            writeBound(key, value);
            this._scheduleCalendarHeatmapRecompute(panelId);
        },
        onSlide: (key, value) => writeBound(key, value),
        onCommit: () => this._scheduleCalendarHeatmapRecompute(panelId, { immediate: true }),
    }));

    section(text('heatmapGeometry'), text('heatmapGeometryTooltip'));
    options.appendChild(segmented([
        { value: 'week-day', label: text('heatmapWeekDay'), title: text('heatmapWeekDayTooltip') },
        { value: 'day-hour', label: text('heatmapDayHour'), title: text('heatmapDayHourTooltip') },
    ], state.calendarMode, (mode) => this._setCalendarHeatmapOptions(panelId, { calendarMode: mode })));

    // How tall one row of a Day x hour grid is. A week's rows are its seven
    // days, so the control only belongs to the other geometry.
    if (state.calendarMode === 'day-hour') {
        const gridStepMs = this._calendarHeatmapGridRowStepMs(plot, state);
        const autoLabel = state.rowStepMode === 'auto'
            ? `${text('heatmapRowStepAuto')} (${formatCalendarHeatmapRowStep(gridStepMs)})`
            : text('heatmapRowStepAuto');
        const presets = [1, 2, 3, 4, 6, 8, 12, 24].map(hours => ({
            value: String(hours * 60),
            label: formatCalendarHeatmapRowStep(hours * CALENDAR_HEATMAP_HOUR_MS),
        }));
        const fixedMinutes = this._calendarHeatmapRowStepMs(state) == null
            ? 60
            : normalizeCalendarHeatmapRowStepMs(state.rowStepMinutes * CALENDAR_HEATMAP_MINUTE_MS) / CALENDAR_HEATMAP_MINUTE_MS;
        const isPreset = presets.some(item => Number(item.value) === fixedMinutes);
        const current = state.rowStepMode === 'auto'
            ? 'auto'
            : (isPreset ? String(fixedMinutes) : 'custom');
        const rowStepSelect = select([
            { value: 'auto', label: autoLabel, title: text('heatmapRowStepAutoTooltip') },
            ...presets,
            { value: 'custom', label: text('heatmapRowStepCustom'), title: text('heatmapRowStepCustomTooltip') },
        ], current, (value) => {
            const patch = value === 'auto' ? { rowStepMode: 'auto' }
                : value === 'custom' ? { rowStepMode: 'fixed' }
                    : { rowStepMode: 'fixed', rowStepMinutes: Number(value) };
            // "Custom" on a height already fixed changes nothing but the panel.
            if (!this._setCalendarHeatmapOptions(panelId, patch)) this._renderCalendarHeatmapOptionsPanel(panelId, plot);
        });
        rowStepSelect.dataset.heatmapRowStep = 'true';
        row(text('heatmapRowStep'), rowStepSelect, text('heatmapRowStepTooltip'));
        if (current === 'custom') {
            // Only a height that divides the day tiles it, so a typed value is
            // snapped to the nearest one that does and written back: the box
            // never says one thing while the grid draws another.
            const minutesInput = numberInput(fixedMinutes, (value) => {
                this._setCalendarHeatmapOptions(panelId, { rowStepMinutes: value });
                minutesInput.value = String(state.rowStepMinutes);
            });
            minutesInput.min = '1';
            minutesInput.step = '1';
            minutesInput.dataset.heatmapRowStepMinutes = 'true';
            row(text('heatmapRowStepMinutes'), minutesInput, text('heatmapRowStepMinutesTooltip'));
        }
        const rowHint = document.createElement('p');
        rowHint.className = 'heatmap-help heatmap-row-step-hint';
        rowHint.textContent = text('heatmapRowStepHelp');
        options.appendChild(rowHint);
    }

    section(text('heatmapAggregation'), text('heatmapAggregationTooltip'));
    const aggregationHint = document.createElement('p');
    aggregationHint.className = 'heatmap-help heatmap-aggregation-hint';
    aggregationHint.textContent = text(aggregationTooltipKey[state.aggregation]);
    row(text('heatmapAggregation'), select([
        { value: 'mean', label: text('heatmapMean'), title: text('heatmapMeanTooltip') },
        { value: 'min', label: text('heatmapMin'), title: text('heatmapMinTooltip') },
        { value: 'max', label: text('heatmapMax'), title: text('heatmapMaxTooltip') },
        { value: 'sum', label: text('heatmapSum'), title: text('heatmapSumTooltip') },
        { value: 'count', label: text('heatmapCount'), title: text('heatmapCountTooltip') },
        { value: 'integral', label: text('heatmapIntegral'), title: text('heatmapIntegralTooltip') },
    ], state.aggregation, (aggregation) => {
        if (!this._setCalendarHeatmapOptions(panelId, { aggregation })) return;
        aggregationHint.textContent = text(aggregationTooltipKey[state.aggregation]);
        // The bottom help is not re-rendered on a restyle, so refresh it here.
        const samplingHelp = options.querySelector('.heatmap-sampling-help');
        if (samplingHelp) samplingHelp.textContent = text(state.aggregation === 'integral' ? 'heatmapIntegralHelp' : 'heatmapSamplingHelp');
    }), text('heatmapAggregationTooltip'));
    options.appendChild(aggregationHint);
    const zone = document.createElement('input');
    zone.type = 'text';
    zone.className = 'heatmap-text-input';
    zone.value = 'UTC';
    zone.disabled = true;
    row(text('heatmapTimeZone'), zone, text('heatmapTimeZoneTooltip'));

    section(text('heatmapColor'));
    row(text('heatmapPalette'), select([
        { value: 'Viridis', label: 'Viridis' },
        { value: 'Cividis', label: 'Cividis' },
        { value: 'RdBu', label: 'RdBu' },
    ], state.colorScale, (colorScale) => this._setCalendarHeatmapOptions(panelId, { colorScale })), text('heatmapPaletteTooltip'));
    row(text('heatmapReversePalette'), checkbox(state.reverseColorScale, (checked) => {
        this._setCalendarHeatmapOptions(panelId, { reverseColorScale: checked });
    }), text('heatmapReversePaletteTooltip'));
    // A shared color range only means something when there is a second Heatmap
    // to compare against, so the control is inert with a single visible signal.
    const sharedRangeAvailable = this._calendarHeatmapSharedRangeAvailable(plot);
    if (!sharedRangeAvailable && state.sharedColorRange) state.sharedColorRange = false;
    const sharedRangeRow = row(text('heatmapSharedRange'), checkbox(state.sharedColorRange, (checked) => {
        this._setCalendarHeatmapOptions(panelId, { sharedColorRange: checked });
    }, { disabled: !sharedRangeAvailable }), sharedRangeAvailable
        ? text('heatmapSharedRangeTooltip')
        : text('heatmapSharedRangeDisabled'));
    sharedRangeRow.classList.toggle('heatmap-option-row-disabled', !sharedRangeAvailable);

    section(text('heatmapColorRange'), text('heatmapColorRangeTooltip'));
    options.appendChild(segmented([
        { value: 'auto', label: text('heatmapRangeAuto'), title: text('heatmapRangeAutoTooltip') },
        { value: 'manual', label: text('heatmapRangeManual'), title: text('heatmapRangeManualTooltip') },
    ], state.colorRangeMode, (mode) => this._setCalendarHeatmapOptions(panelId, { colorRangeMode: mode })));
    if (state.colorRangeMode === 'manual') {
        row(text('heatmapColorMin'), numberInput(state.colorMin, (value) => this._setCalendarHeatmapOptions(panelId, { colorMin: value })), text('heatmapColorMinTooltip'));
        row(text('heatmapColorMax'), numberInput(state.colorMax, (value) => this._setCalendarHeatmapOptions(panelId, { colorMax: value })), text('heatmapColorMaxTooltip'));
    }

    const help = document.createElement('p');
    help.className = 'heatmap-help heatmap-sampling-help';
    // The Integral weighs by time, not by sample count, so the sample-weight
    // note would contradict it; show the integral-specific help instead.
    help.textContent = text(state.aggregation === 'integral' ? 'heatmapIntegralHelp' : 'heatmapSamplingHelp');
    options.appendChild(help);
    const summary = document.createElement('div');
    summary.className = 'heatmap-summary';
    summary.setAttribute('aria-live', 'polite');
    options.appendChild(summary);
    this._syncCalendarHeatmapSummary(plot);
};

proto._syncCalendarHeatmapOptionsPanel = function(plot) {
    const options = this._calendarHeatmapOptionsPanel(plot);
    if (!options) return;
    const state = this._ensureCalendarHeatmapState(plot);
    const [lower, upper] = this._activeCalendarHeatmapRange(plot);
    this._syncAnalysisRangeSection(options, {
        prefix: 'heatmap',
        rangeFull: state.rangeFull,
        lo: lower,
        hi: upper,
        domain: this._calendarHeatmapDomain(plot),
        calendar: true,
    });
    this._syncCalendarHeatmapRowStepControl(plot, state);
};

/**
 * Keep the row-height control telling the truth.
 *
 * Two things move it without a click: a recompute, which is when an automatic
 * height becomes known ("Auto (3 h)"), and Cancel, which puts back the
 * settings of the result on screen — including a height the cancelled run had
 * changed. The first only rewrites one label; the second can need the whole
 * control back (a custom height brings its minutes box with it), and only
 * then is the panel rebuilt, so nothing is torn out from under a user who is
 * typing in it.
 */
proto._syncCalendarHeatmapRowStepControl = function(plot, state = this._ensureCalendarHeatmapState(plot)) {
    const options = this._calendarHeatmapOptionsPanel(plot);
    const control = options?.querySelector('[data-heatmap-row-step]');
    if (!options) return;
    const panelId = this._panelIdForPlot?.(plot);
    if (!control) {
        // The geometry changed under the panel (Week x day has no such row).
        if (state.calendarMode === 'day-hour' && panelId) this._renderCalendarHeatmapOptionsPanel(panelId, plot);
        return;
    }
    if (state.calendarMode !== 'day-hour') {
        if (panelId) this._renderCalendarHeatmapOptionsPanel(panelId, plot);
        return;
    }
    const fixedMs = this._calendarHeatmapRowStepMs(state);
    const expected = fixedMs == null
        ? 'auto'
        : String(fixedMs / CALENDAR_HEATMAP_MINUTE_MS);
    const hasOption = [...control.options].some(option => option.value === expected);
    if (control.value !== (hasOption ? expected : 'custom')) {
        if (panelId) this._renderCalendarHeatmapOptionsPanel(panelId, plot);
        return;
    }
    const minutesInput = options.querySelector('[data-heatmap-row-step-minutes]');
    if (minutesInput && fixedMs != null) {
        const minutes = String(fixedMs / CALENDAR_HEATMAP_MINUTE_MS);
        if (minutesInput.value !== minutes) minutesInput.value = minutes;
    }
    const autoOption = [...control.options].find(option => option.value === 'auto');
    if (!autoOption) return;
    autoOption.textContent = state.rowStepMode === 'auto'
        ? `${text('heatmapRowStepAuto')} (${formatCalendarHeatmapRowStep(this._calendarHeatmapGridRowStepMs(plot, state))})`
        : text('heatmapRowStepAuto');
};

proto._syncCalendarHeatmapSummary = function(plot) {
    const summary = this._calendarHeatmapOptionsPanel(plot)?.querySelector('.heatmap-summary');
    if (!summary) return;
    const models = plot._calendarHeatmapModels || [];
    if (!models.length) {
        summary.textContent = '';
        return;
    }
    summary.textContent = models.map(({ trace, grid }) => {
        const stats = grid.stats || {};
        const nScope = stats.nScope ?? grid.accumulators?.reduce((total, cell) => total + (cell.nScope || 0), 0) ?? 0;
        const nFinite = stats.nFinite ?? grid.accumulators?.reduce((total, cell) => total + (cell.nFinite || 0), 0) ?? 0;
        const nInvalid = stats.nInvalid ?? Math.max(0, nScope - nFinite);
        return `${this._traceName(trace.varName, trace.fileId)}: ${nFinite} ${text('heatmapFinite')}, ${nInvalid} ${text('heatmapInvalid')}`;
    }).join('\n');
};

proto._cleanupCalendarHeatmapChart = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot) return;
    if (plot._calendarHeatmapSelectionDocListeners) {
        document.removeEventListener('mousemove', plot._calendarHeatmapSelectionDocListeners.move);
        document.removeEventListener('mouseup', plot._calendarHeatmapSelectionDocListeners.up);
        plot._calendarHeatmapSelectionDocListeners = null;
    }
    if (plot._calendarHeatmapSplitterDocListeners) {
        document.removeEventListener('mousemove', plot._calendarHeatmapSplitterDocListeners.move);
        document.removeEventListener('mouseup', plot._calendarHeatmapSplitterDocListeners.up);
        plot._calendarHeatmapSplitterDocListeners = null;
    }
    clearTimeout(plot._calendarHeatmapRecomputeTimer);
    plot._calendarHeatmapRecomputeTimer = null;
    plot._calendarHeatmapToken = (plot._calendarHeatmapToken || 0) + 1;
    plot._calendarHeatmapHandlerTimeDiv = null;
    plot._calendarHeatmapHandlerAnalysisDiv = null;
    plot._calendarHeatmapSelectionDiv = null;
    plot._calendarHeatmapModels = [];
    document.body.classList.remove(
        'heatmap-selection-dragging',
        'heatmap-selection-moving',
        'heatmap-split-dragging',
    );
    void panelId;
};

// PlotManager's public integration contract intentionally uses short Heatmap
// names. Keep the longer calendar-prefixed implementations private aliases so
// future calendar visualizations do not collide with Plotly's trace type name.
proto._defaultHeatmapState = function() {
    return this._defaultCalendarHeatmapState();
};
proto._normalizeHeatmapState = function(raw = {}) {
    return this._normalizeCalendarHeatmapState(raw);
};
proto._ensureHeatmapState = function(plot) {
    return this._ensureCalendarHeatmapState(plot);
};
proto._addHeatmapTrace = function(panelId, varName, panelEl, plot) {
    return this._addCalendarHeatmapTrace(panelId, varName, panelEl, plot);
};
proto._createHeatmapChart = function(panelId, panelEl) {
    return this._createCalendarHeatmapChart(panelId, panelEl);
};
proto._autoScaleHeatmapPanel = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div) return Promise.resolve();
    const timePromise = this._autoScalePlotTimeOnly(plot);
    const heatmapPromise = plot.heatmapDiv
        ? Plotly.relayout(plot.heatmapDiv, { 'xaxis.autorange': true })
        : Promise.resolve();
    return Promise.all([timePromise, heatmapPromise]);
};

// Per-axis auto-fit for the heatmap pane. Only the horizontal (time) axis is
// fittable; the vertical axis is a fixed reversed categorical axis (weekday /
// hour) that always shows every row, so 'y' is a no-op (its button is hidden).
proto._autoScaleHeatmapAxis = function(plot, axis) {
    if (axis !== 'x' || !plot?.heatmapDiv) return Promise.resolve();
    return Plotly.relayout(plot.heatmapDiv, { 'xaxis.autorange': true });
};
proto._cleanupHeatmapChart = function(panelId, plot = this.plots.get(panelId)) {
    return this._cleanupCalendarHeatmapChart(panelId, plot);
};
proto._updateHeatmapSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
    return this._updateCalendarHeatmapSelectionShapes(panelId, plot);
};

}
