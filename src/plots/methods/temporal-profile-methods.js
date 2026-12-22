import i18n from '../../i18n/index.js';
import { createAnalysisSide } from '../analysis-side.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import { appendCopyButton } from '../../ui/copy-button.js';
import { blockText } from '../../utils/clipboard.js';
import Plotly from '../../vendor/plotly.js';
import { HOVER_READOUT_TOKEN } from '../../utils/hover-readout.js';
import { traceColorHex } from '../trace-style.js';
import {
    AXIS_TICK_LABEL_WIDTH_PX,
    AXIS_TICK_LABEL_WIDTH_SHORT_PX,
    fitAxisTicks,
} from '../../utils/axis-ticks.js';
import {
    buildTemporalProfile,
    inferTemporalProfileStepMs,
    TEMPORAL_PROFILE_DEFAULT_RESOLUTION_MINUTES,
    TEMPORAL_PROFILE_MAX_BINS,
    TEMPORAL_PROFILE_PERIODS,
} from '../../utils/temporal-profile.js';

const PROFILE_LAYOUTS = new Set(['horizontal', 'vertical']);
const PROFILE_RENDER_MODES = new Set(['columns', 'line', 'line-band']);
const PROFILE_CATEGORIES = ['workday', 'saturday', 'sunday'];
const PROFILE_WEEKEND_CATEGORIES = ['workday', 'weekend'];
const PROFILE_RECOMPUTE_DEBOUNCE_MS = 150;
const PROFILE_BAR_OPACITY = 0.68;
// By day type a signal has one curve per type of day, all of its colour: the
// first type (workdays) is drawn plain, the others dashed or, in columns, in a
// lighter fill of the same outline.
const PROFILE_CATEGORY_DASHES = ['solid', 'dash', 'dot'];
const PROFILE_CATEGORY_FILLS = [1, 0.5, 0.15];
const PROFILE_RESOLUTION_PRESETS = [1440, 60, 30, 15, 5, 1];
const PROFILE_PERIOD_DURATION_MINUTES = Object.freeze({
    day: 24 * 60,
    week: 7 * 24 * 60,
    month: 31 * 24 * 60,
    year: 366 * 24 * 60,
});
// Multi-year has no resolution control: its bins are the calendar years the
// recording spans and its sub-period is the UTC day.
const PROFILE_FIXED_BIN_PERIODS = new Set(['multi-year']);

function resolutionPresetsForPeriod(period) {
    return period === 'day'
        ? PROFILE_RESOLUTION_PRESETS.filter(minutes => minutes < 1440)
        : PROFILE_RESOLUTION_PRESETS;
}

// The geometry arguments the kernel and the lazy query both take, so the two
// paths cannot be asked for different bins.
function profileGeometryArgs(state) {
    if (state.period === 'multi-year') return { period: state.period, resolutionMinutes: null, resolutionUnit: 'year' };
    return {
        period: state.period,
        resolutionMinutes: state.period === 'year' ? 1440 : state.resolutionByPeriod[state.period],
        resolutionUnit: state.period === 'year' && state.yearResolution === 'month' ? 'month' : 'minute',
    };
}

// The x window a period's bins naturally occupy, in hours. Folded periods start
// at 0; multi-year bins sit on the real timeline, so the window comes from the
// bins themselves.
function profileAxisWindow(period, models = []) {
    if (period !== 'multi-year') {
        const xMax = period === 'day' ? 24 : period === 'week' ? 168 : period === 'month' ? 31 * 24 : 366 * 24;
        return [0, xMax];
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const model of models) {
        for (const category of model?.result?.categories || []) {
            for (const bin of category.bins) {
                if (Number.isFinite(bin.startHours)) lo = Math.min(lo, bin.startHours);
                if (Number.isFinite(bin.endHours)) hi = Math.max(hi, bin.endHours);
            }
        }
    }
    return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : null;
}

const fallbackText = {
    temporalProfileMode: 'Temporal profile',
    temporalProfileModeLabel: 'Profile',
    temporalProfileDrop: 'Drop one or more calendar signals for the temporal profile',
    temporalProfileCalendarRequired: 'Temporal Profile requires Calendar time mode.',
    temporalProfileLazyDerivedUnsupported: 'this signal exists only on the overview of a large file (it has no exact source in the file), so it is left out',
    temporalProfileCalculating: 'Calculating exact profile…',
    temporalProfileNoFinite: 'no finite values in range',
    temporalProfileWarningSeePanel: 'Warning: see message in the Profile side panel',
    temporalProfileTimeScope: 'Range',
    temporalProfileAll: 'All',
    temporalProfileSelection: 'Selection',
    temporalProfileStart: 'Start',
    temporalProfileEnd: 'End',
    temporalProfilePeriod: 'Period',
    temporalProfileDay: 'Day',
    temporalProfileWeek: 'Week',
    temporalProfileMonth: 'Month',
    temporalProfileYear: 'Year',
    temporalProfileMultiYear: 'Multi-year',
    temporalProfileMultiYearTip: 'One bin per calendar year of the record, laid out along the real timeline instead of folded onto a template. Each year carries the mean of its daily means, and ±1σ measures how much the days inside that year differed. For an annual total — accumulated rainfall, yearly energy — use the Integral analysis with Group by set to Year.',
    temporalProfileResolutionYearly: '1 year (per calendar year)',
    temporalProfileXAxisMultiYear: 'Calendar year [UTC]',
    temporalProfileCategories: 'Day categories',
    temporalProfileDayGrouping: 'Day grouping',
    temporalProfileAllDays: 'All days',
    temporalProfileByDayType: 'By day type',
    temporalProfileWorkdays: 'Workdays',
    temporalProfileWeekends: 'Weekends',
    temporalProfileWeekendHandling: 'Weekend handling',
    temporalProfileWeekendSeparate: 'Separate Saturday / Sunday',
    temporalProfileWeekendCombined: 'Combine weekend',
    temporalProfileSaturdays: 'Saturdays',
    temporalProfileSundays: 'Sundays',
    temporalProfileResolution: 'Resolution',
    temporalProfileDataStep: 'Data timestep',
    temporalProfileCustom: 'Custom',
    temporalProfileMinutes: 'minutes',
    temporalProfileTooManyBins: `Resolution produces too many bins (maximum ${TEMPORAL_PROFILE_MAX_BINS})`,
    temporalProfileDisplay: 'Display',
    temporalProfileColumns: 'Columns',
    temporalProfileSideBySide: 'Side-by-side bars',
    temporalProfileLine: 'Mean line',
    temporalProfileLineBand: 'Mean + standard deviation',
    temporalProfileDiscardDay: 'Discard incomplete days',
    temporalProfileDiscardWeek: 'Discard incomplete weeks',
    temporalProfileDiscardMonth: 'Discard incomplete months',
    temporalProfileDiscardYear: 'Discard incomplete years',
    temporalProfileDiscardTip: 'Discard a whole period when it contains NaN, a detected time gap, or is cut by the selected range.',
    temporalProfileMean: 'Mean',
    temporalProfileStd: 'Standard deviation',
    temporalProfileCoverage: 'Coverage',
    temporalProfilePeriods: 'periods',
    temporalProfileInvalid: 'invalid',
    temporalProfileGaps: 'periods with gaps',
    temporalProfileDiscarded: 'discarded',
    temporalProfilePartial: 'partial',
    temporalProfileSummary: 'Coverage summary',
    temporalProfileNoCategories: 'Enable at least one day category.',
    temporalProfileMixedUnits: 'traces have different units',
    temporalProfileReset: 'Reset',
    temporalProfileResetTip: 'Reset time scope and temporal-profile view',
    temporalProfileOptions: 'Options',
    temporalProfileHideTime: 'Hide time series',
    temporalProfileShowTime: 'Show time series',
    temporalProfileXAxisDay: 'Time of day [UTC]',
    temporalProfileXAxisWeek: 'Time of week [UTC]',
    temporalProfileXAxisMonth: 'Day of month [UTC]',
    temporalProfileXAxisYear: 'Time of year [UTC]',
};

function text(key) {
    const translated = i18n.t(key);
    return translated && translated !== key ? translated : (fallbackText[key] || key);
}

function escapeText(value) {
    return String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function finiteOrNull(value) {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function hasFinite(value) {
    return value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value));
}

function rgba(color, alpha) {
    const hex = traceColorHex(color);
    if (!hex) return `rgba(100,116,139,${alpha})`;
    const value = Number.parseInt(hex.slice(1), 16);
    return `rgba(${value >> 16},${(value >> 8) & 255},${value & 255},${alpha})`;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

function profileTraceKey(trace) {
    return `${trace.fileId}\u0000${trace.varName}`;
}

function profileCategoryLabel(id) {
    if (id === 'workday') return text('temporalProfileWorkdays');
    if (id === 'weekend') return text('temporalProfileWeekends');
    if (id === 'saturday') return text('temporalProfileSaturdays');
    if (id === 'sunday') return text('temporalProfileSundays');
    return '';
}

function temporalProfileCategoryIds(state) {
    if (state?.dayGrouping !== 'day-type') return ['all'];
    return state?.combineWeekends ? PROFILE_WEEKEND_CATEGORIES : PROFILE_CATEGORIES;
}

function localizedWeekdays() {
    if (i18n.currentLang === 'es') return ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
    if (i18n.currentLang === 'fr') return ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
    if (i18n.currentLang === 'zh') return ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    if (i18n.currentLang === 'it') return ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
    return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
}

function localizedMonths() {
    const locale = i18n.currentLang === 'es' ? 'es' : i18n.currentLang === 'fr' ? 'fr' : i18n.currentLang === 'it' ? 'it' : i18n.currentLang === 'zh' ? 'zh' : 'en';
    const labels = {
        en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
        fr: ['jan', 'fév', 'mar', 'avr', 'mai', 'juin', 'juil', 'aoû', 'sep', 'oct', 'nov', 'déc'],
        zh: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
        it: ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'],
    };
    return labels[locale];
}

function resolutionLabel(minutes) {
    const rounded = Math.round(Number(minutes) * 1e6) / 1e6;
    if (rounded === 1440) return `1 ${text('temporalProfileDay').toLowerCase()}`;
    if (rounded === 60) return '1 h';
    return `${rounded} min`;
}

function resolutionBelowStep(resolutionMinutes, stepMinutes) {
    if (!Number.isFinite(stepMinutes) || stepMinutes <= 0) return false;
    const tolerance = Math.max(1e-9, stepMinutes * 1e-6);
    return Number(resolutionMinutes) < stepMinutes - tolerance;
}

function traceIsLazy(manager, trace) {
    return !!manager.files.get(trace.fileId)?.data?._duckdb;
}

export function installPlotTemporalProfileMethods(TargetClass) {
    const proto = TargetClass.prototype;

proto._defaultTemporalProfileState = function() {
    return {
        layout: 'vertical',
        split: 0.5,
        timeSeriesHidden: false,
        optionsVisible: true,
        rangeFull: true,
        autoRangeLimited: false,
        x1: null,
        x2: null,
        period: 'day',
        resolutionByPeriod: { ...TEMPORAL_PROFILE_DEFAULT_RESOLUTION_MINUTES },
        customResolutionByPeriod: { day: false, week: false, month: false, year: false },
        renderMode: 'line-band',
        groupedBars: false,
        dayGrouping: 'all',
        yearResolution: 'day',
        workdays: true,
        weekends: true,
        combineWeekends: false,
        saturdays: true,
        sundays: true,
        discardIncomplete: false,
        warnings: [],
    };
};

proto._normalizeTemporalProfileState = function(raw = {}) {
    const defaults = this._defaultTemporalProfileState();
    const split = Number(raw.split);
    const sourceResolutions = raw.resolutionByPeriod || {};
    const resolutionByPeriod = {};
    const customResolutionByPeriod = {};
    for (const period of TEMPORAL_PROFILE_PERIODS) {
        const number = Number(sourceResolutions[period]);
        resolutionByPeriod[period] = Number.isFinite(number) && number > 0
            ? number
            : defaults.resolutionByPeriod[period];
        customResolutionByPeriod[period] = raw.customResolutionByPeriod?.[period] === true;
    }
    // The former "1 day" preset collapses an intraday profile to one bin.
    // Preserve 1440 only when it came from an explicit custom value.
    if (!customResolutionByPeriod.day && resolutionByPeriod.day === 1440) {
        resolutionByPeriod.day = defaults.resolutionByPeriod.day;
    }
    return {
        ...defaults,
        ...raw,
        layout: PROFILE_LAYOUTS.has(raw.layout) ? raw.layout : defaults.layout,
        split: Number.isFinite(split) ? Math.max(0.2, Math.min(0.8, split)) : defaults.split,
        timeSeriesHidden: raw.timeSeriesHidden === true,
        optionsVisible: raw.optionsVisible !== false,
        rangeFull: raw.rangeFull !== undefined ? !!raw.rangeFull : !(hasFinite(raw.x1) || hasFinite(raw.x2)),
        autoRangeLimited: raw.autoRangeLimited === true,
        x1: finiteOrNull(raw.x1),
        x2: finiteOrNull(raw.x2),
        period: TEMPORAL_PROFILE_PERIODS.has(raw.period) ? raw.period : defaults.period,
        resolutionByPeriod,
        customResolutionByPeriod,
        renderMode: PROFILE_RENDER_MODES.has(raw.renderMode) ? raw.renderMode : defaults.renderMode,
        groupedBars: raw.groupedBars === true,
        dayGrouping: raw.dayGrouping === 'day-type' ? 'day-type' : defaults.dayGrouping,
        yearResolution: raw.yearResolution === 'month' ? 'month' : 'day',
        workdays: raw.workdays !== false,
        weekends: raw.weekends !== false,
        combineWeekends: raw.combineWeekends === true,
        saturdays: raw.saturdays !== false,
        sundays: raw.sundays !== false,
        discardIncomplete: raw.discardIncomplete === true,
        warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 20) : [],
    };
};

proto._ensureTemporalProfileState = function(plot) {
    if (!plot) return this._defaultTemporalProfileState();
    const current = plot.temporalProfile;
    const normalized = this._normalizeTemporalProfileState(current || {});
    if (current && typeof current === 'object' && !Array.isArray(current)) {
        // Controls keep a reference to this object. Preserve its identity across
        // recomputes so their event handlers always update the live state.
        Object.assign(current, normalized);
        return current;
    }
    plot.temporalProfile = normalized;
    return normalized;
};

proto._invalidateTemporalProfileForDataChange = function(plot, fileId = null) {
    if (!plot || plot.mode !== 'temporal-profile') return;
    clearTimeout(plot._temporalProfileRecomputeTimer);
    plot._temporalProfileRecomputeTimer = null;
    plot._temporalProfileToken = (plot._temporalProfileToken || 0) + 1;
    const state = this._ensureTemporalProfileState(plot);
    state.warnings = [];
    plot._temporalProfileModels = [];
    if (fileId && plot._temporalProfileLazyStepMs instanceof Map) {
        plot._temporalProfileLazyStepMs.delete(fileId);
    } else {
        plot._temporalProfileLazyStepMs = null;
    }
    this._setTemporalProfileComputing?.(plot, false);
    this._setTemporalProfileStatus?.(plot, '', 'muted');
};

proto._addTemporalProfileTrace = function(panelId, varName, panelEl, plot) {
    if (plot.traces.find(trace => trace.varName === varName && trace.fileId === this.activeFileId)) return;
    if (!this._canAddTraceWithFileTime(plot, this.activeFileId)) return;
    plot.traces.push({
        varName,
        color: this._nextTraceColor(plot.traces),
        fileId: this.activeFileId,
        axis: 'y',
    });
    this._ensureTemporalProfileState(plot);
    if (!plot.div) this._createTemporalProfileChart(panelId, panelEl);
    else {
        this._refreshTemporalProfileTimePlot(panelId, plot, { preserveView: true, preserveY: false });
        this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
    }
};

proto._createTemporalProfileChart = function(panelId, panelEl) {
    const plot = this.plots.get(panelId);
    if (!this._hasContent(plot)) return;
    const state = this._ensureTemporalProfileState(plot);
    this._autoLimitAnalysisRange(plot, state, 'temporal-profile', { initial: true });
    const restoreView = plot._pendingViewRestore || null;
    delete plot._pendingViewRestore;
    // Opening an analysis shows the whole signal, or the window around the
    // range it cut for itself — never whatever zoom the previous mode happened
    // to be sitting at. A saved session view outranks both.
    if (!this._consumeSessionViewRestore(plot)) state.autoRangeFocusPending = true;
    if (restoreView?.temporalProfileView) plot._temporalProfilePendingView = restoreView.temporalProfileView;

    const placeholder = panelEl.querySelector('.layout-panel-placeholder');
    if (placeholder) placeholder.style.display = 'none';
    panelEl.querySelector('.temporal-profile-container')?.remove();

    const container = document.createElement('div');
    container.className = `hist-container temporal-profile-container hist-layout-${state.layout}${state.timeSeriesHidden ? ' hist-time-series-hidden' : ''}`;
    container.style.setProperty('--hist-split', `${Math.round(state.split * 1000) / 10}%`);
    const topbar = document.createElement('div');
    topbar.className = 'hist-topbar';
    const makeButton = (className, label, title, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.title = title;
        button.addEventListener('click', event => { event.stopPropagation(); onClick(); });
        return button;
    };
    const layoutGroup = document.createElement('div');
    layoutGroup.className = 'hist-topbar-group';
    const timeButton = makeButton('hist-tool-btn hist-time-series-btn',
        state.timeSeriesHidden ? text('temporalProfileShowTime') : text('temporalProfileHideTime'),
        state.timeSeriesHidden ? text('temporalProfileShowTime') : text('temporalProfileHideTime'),
        () => this._toggleTemporalProfileTimeSeries(panelId));
    timeButton.classList.toggle('active', state.timeSeriesHidden);
    timeButton.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    layoutGroup.append(
        makeButton('hist-tool-btn', 'V/H', i18n.t('fftLayoutToggle'), () => {
            const current = this._ensureTemporalProfileState(plot).layout;
            this._setTemporalProfileLayout(panelId, current === 'horizontal' ? 'vertical' : 'horizontal');
        }),
        timeButton,
    );
    const actionGroup = document.createElement('div');
    actionGroup.className = 'hist-topbar-group';
    const optionsButton = makeButton('hist-tool-btn hist-options-btn', text('temporalProfileOptions'), text('temporalProfileOptions'), () => this._toggleTemporalProfileOptions(panelId));
    optionsButton.classList.toggle('active', state.optionsVisible);
    optionsButton.setAttribute('aria-pressed', String(state.optionsVisible));
    actionGroup.append(
        makeButton('hist-tool-btn', text('temporalProfileReset'), text('temporalProfileResetTip'), () => this._resetTemporalProfileView(panelId)),
        optionsButton,
    );
    const status = document.createElement('span');
    status.className = 'hist-status';
    status.setAttribute('aria-live', 'polite');
    topbar.append(layoutGroup, actionGroup, status);

    const workspace = document.createElement('div');
    workspace.className = 'hist-workspace';
    const plotArea = document.createElement('div');
    plotArea.className = 'hist-plot-area';
    const timePane = document.createElement('div');
    timePane.className = 'hist-pane hist-time-pane';
    const analysisPane = document.createElement('div');
    analysisPane.className = 'hist-pane hist-hist-pane';
    const splitter = document.createElement('div');
    splitter.className = 'hist-splitter';
    splitter.setAttribute('role', 'separator');
    const timeDiv = document.createElement('div');
    timeDiv.className = 'plotly-container plotly-mode-profile-time';
    const profileDiv = document.createElement('div');
    profileDiv.className = 'plotly-container plotly-mode-profile-analysis';
    timePane.appendChild(timeDiv);
    analysisPane.appendChild(profileDiv);
    plotArea.append(timePane, splitter, analysisPane);
    const options = document.createElement('aside');
    options.className = 'hist-options fft-options temporal-profile-options';
    options.hidden = !state.optionsVisible;
    // The rail takes no width of its own, so the border between the plot
    // and the options keeps the one it has; the pill hangs off it.
    workspace.append(plotArea, createEdgeToggle({
        side: 'right',
        collapsed: !state.optionsVisible,
        hideKey: 'edgeHideOptions',
        showKey: 'edgeShowOptions',
        onToggle: () => this._toggleTemporalProfileOptions(panelId),
    }), createAnalysisSide(topbar, options));
    container.append(workspace);
    panelEl.appendChild(container);

    plot.temporalProfileContainer = container;
    plot.temporalProfileDiv = profileDiv;
    // Kept by reference: the phone layout lends this panel to its Analyze
    // sheet, where a lookup inside the container would no longer find it.
    plot.temporalProfileOptionsEl = options;
    plot.div = timeDiv;
    this._renderTemporalProfileOptionsPanel(panelId, plot);
    // Show progress from the very first empty frame. The exact lazy query starts
    // after Plotly initializes both panes, which can itself take long enough to
    // leave an apparently blank/unresponsive analysis pane without this early
    // indicator. The pill is a sibling of the Plotly div, so newPlot cannot
    // remove it.
    const initialLazyProfile = (plot.traces || []).some(trace => (
        traceIsLazy(this, trace) && this._fftTimeKind(trace.fileId) === 'datetime'
    ));
    if (initialLazyProfile) {
        this._setTemporalProfileStatus(plot, text('temporalProfileCalculating'), 'loading');
        this._setTemporalProfileComputing(plot, true);
        container.setAttribute('aria-busy', 'true');
    }
    const config = this._getPlotlyConfig();
    Promise.all([
        Plotly.newPlot(timeDiv, this._buildTemporalProfileTimeTraces(plot), this._buildTemporalProfileTimeLayout(plot), config),
        Plotly.newPlot(profileDiv, [], this._buildTemporalProfileLayout(plot), config),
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
        this._installTemporalProfilePlotHandlers(panelId, plot);
        this._installCursorHandlers?.(panelId, plot);
        this._installTemporalProfileSelectionHandlers(panelId, plot);
        this._installTemporalProfileSplitterHandlers(panelId, plot);
        this._installWheelPan(panelId, plot, timeDiv, { finalize: xRange => this._onRelayout(panelId, { 'xaxis.range': xRange }) });
        this._installWheelPan(panelId, plot, profileDiv);
        this._installRightButtonPan(panelId, plot, timeDiv, { finalize: xRange => this._onRelayout(panelId, { 'xaxis.range': xRange }) });
        this._installRightButtonPan(panelId, plot, profileDiv);
        this._syncCursorDisplay?.(panelId, plot);
        this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
        let timer;
        const observer = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(() => { this._resizePlotlyDiv(timeDiv); this._resizePlotlyDiv(profileDiv); }, 50);
        });
        observer.observe(panelEl);
        plot.resizeObserver = observer;
    });
};

proto._buildTemporalProfileTimeTraces = function(plot) {
    const state = this._ensureTemporalProfileState(plot);
    const visualRange = state.autoRangeWarning ? this._activeTemporalProfileRange(plot) : null;
    return plot.traces.map((trace, index) => this._buildTimeTrace(trace, visualRange, plot, index)).filter(Boolean);
};

proto._buildTemporalProfileTimeLayout = function(plot) {
    const layout = this._buildTimeLayout(plot);
    layout.shapes = this._temporalProfileSelectionShapes(plot);
    layout.margin = { ...(layout.margin || {}), t: 8 };
    layout.hovermode = false;
    return layout;
};

proto._refreshTemporalProfileTimePlot = function(panelId, plot = this.plots.get(panelId), options = {}) {
    if (!plot?.div || plot.mode !== 'temporal-profile') return Promise.resolve();
    const xRange = options.preserveView ? plot.div._fullLayout?.xaxis?.range : null;
    // preserveY === false leaves Y on autorange so it takes in a signal added or
    // dropped; X keeps the zoom.
    const yRange = options.preserveView && options.preserveY !== false ? plot.div._fullLayout?.yaxis?.range : null;
    const layout = this._buildTemporalProfileTimeLayout(plot);
    if (Array.isArray(xRange)) layout.xaxis = { ...(layout.xaxis || {}), range: xRange, autorange: false };
    if (Array.isArray(yRange)) layout.yaxis = { ...(layout.yaxis || {}), range: yRange, autorange: false };
    return Plotly.react(plot.div, this._buildTemporalProfileTimeTraces(plot), layout, this._getPlotlyConfig()).then(() => {
        this._installLegendHoverHint(plot.div);
        this._installTemporalProfileSelectionHandlers(panelId, plot);
        this._refreshTimeseriesVisuals(panelId, plot);
    });
};

proto._installTemporalProfilePlotHandlers = function(panelId, plot) {
    if (!plot?.div || !plot?.temporalProfileDiv) return;
    if (plot._temporalProfileHandlerTimeDiv === plot.div
        && plot._temporalProfileHandlerAnalysisDiv === plot.temporalProfileDiv) return;
    plot._temporalProfileHandlerTimeDiv = plot.div;
    plot._temporalProfileHandlerAnalysisDiv = plot.temporalProfileDiv;
    const bindLegend = (div) => {
        let lastShift = false;
        div.addEventListener('mousedown', event => { lastShift = !!event.shiftKey; }, { capture: true });
        div.addEventListener('contextmenu', event => {
            if (this._handleTemporalProfileLegendContextMenu(panelId, plot, div, event)) return;
            event.preventDefault();
        });
        div.on('plotly_legendclick', eventData => {
            if (eventData.event?.button !== undefined && eventData.event.button !== 0) {
                lastShift = false;
                return false;
            }
            const data = eventData.data?.[eventData.curveNumber];
            const key = data?.meta?.temporalProfileTraceKey;
            const name = data?.name;
            this._handleTemporalProfileLegendClick(panelId, plot, key, name, !!(eventData.event?.shiftKey || lastShift));
            lastShift = false;
            return false;
        });
        div.on('plotly_legenddoubleclick', () => false);
        div.on('plotly_afterplot', () => this._installLegendHoverHint(div));
    };
    bindLegend(plot.div);
    bindLegend(plot.temporalProfileDiv);
    plot.div.on('plotly_relayout', eventData => this._onRelayout(panelId, eventData));
    plot.div.on('plotly_doubleclick', () => { this._autoScalePlotTimeOnly(plot); return false; });
    plot.temporalProfileDiv.on('plotly_doubleclick', () => {
        // Let Plotly finish dispatching its double-click before applying our
        // fixed calendar-domain reset. Relayout inside this callback can race
        // Plotly's own double-click autorange transaction.
        setTimeout(() => {
            if (this.plots.get(panelId) === plot) this._resetTemporalProfileAnalysisView(plot);
        }, 0);
        return false;
    });
};

proto._handleTemporalProfileLegendClick = function(panelId, plot, key, name, shiftClick = false) {
    let trace = key
        ? plot.traces.find(candidate => profileTraceKey(candidate) === key)
        : plot.traces.find(candidate => this._traceName(candidate.varName, candidate.fileId) === name);
    if (!trace) return;
    if (shiftClick) {
        this._removeTemporalProfileTraceFromLegend(panelId, plot, trace);
        return;
    }
    trace.visible = trace.visible === 'legendonly' ? true : 'legendonly';
    this._refreshTemporalProfileTimePlot(panelId, plot, { preserveView: true });
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._handleTemporalProfileLegendContextMenu = function(panelId, plot, div, event) {
    const fullTrace = this._legendFullTraceFromContextEvent?.(div, event);
    const key = fullTrace?.meta?.temporalProfileTraceKey;
    const name = fullTrace?.name;
    const trace = key
        ? (plot.traces || []).find(candidate => profileTraceKey(candidate) === key)
        : (plot.traces || []).find(candidate => this._traceName(candidate.varName, candidate.fileId) === name);
    if (!trace) return false;
    event.preventDefault();
    event.stopPropagation();
    this._showLegendTraceMenu(event, trace, {
        onShow: () => this._setTemporalProfileLegendSelection(panelId, plot, trace, 'show'),
        onHide: () => this._setTemporalProfileLegendSelection(panelId, plot, trace, 'hide'),
        onOnly: () => this._setTemporalProfileLegendSelection(panelId, plot, trace, 'only'),
        onRemove: () => this._removeTemporalProfileTraceFromLegend(panelId, plot, trace),
    });
    return true;
};

proto._setTemporalProfileLegendSelection = function(panelId, plot, selectedTrace, action) {
    for (const trace of plot.traces || []) {
        let visible = trace.visible === 'legendonly' || trace.visible === false ? 'legendonly' : true;
        if (action === 'show' && trace === selectedTrace) visible = true;
        if (action === 'hide' && trace === selectedTrace) visible = 'legendonly';
        if (action === 'only') visible = trace === selectedTrace ? true : 'legendonly';
        trace.visible = visible;
    }
    this._refreshTemporalProfileTimePlot(panelId, plot, { preserveView: true });
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._removeTemporalProfileTraceFromLegend = function(panelId, plot, trace) {
    const index = (plot.traces || []).indexOf(trace);
    if (index >= 0) plot.traces.splice(index, 1);
    if (!plot.traces.length) {
        this._clearPanel(panelId);
        return;
    }
    // Updated in place, as adding one is: a rebuild re-opened the analysis on
    // the whole signal and lost the user's zoom. X stays; Y refits to the
    // signals left; the drawer is rendered again for the signals it lists.
    this._refreshTemporalProfileTimePlot(panelId, plot, { preserveView: true, preserveY: false });
    this._renderTemporalProfileOptionsPanel(panelId, plot);
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._temporalProfileUnit = function(trace) {
    const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
    return variable ? this._extractUnit(variable.description) : '';
};

proto._temporalProfileCategoryEnabled = function(state, categoryId) {
    if (categoryId === 'workday') return state.workdays;
    if (categoryId === 'weekend') return state.weekends;
    if (categoryId === 'saturday') return state.saturdays;
    if (categoryId === 'sunday') return state.sundays;
    return true;
};

proto._temporalProfileHasCalendarTrace = function(plot) {
    return (plot?.traces || []).some(trace => this._fftTimeKind(trace.fileId) === 'datetime');
};

proto._temporalProfileDataStepMinutes = function(plot) {
    let minimum = null;
    for (const trace of plot?.traces || []) {
        if (!this._isVisible(trace) || this._fftTimeKind(trace.fileId) !== 'datetime') continue;
        const stepMs = traceIsLazy(this, trace)
            ? plot?._temporalProfileLazyStepMs?.get(trace.fileId)
            : inferTemporalProfileStepMs(this._getTransformedTimeDataForVariable(trace.fileId, trace.varName) || []);
        if (!Number.isFinite(stepMs) || stepMs <= 0) continue;
        const stepMinutes = stepMs / 60_000;
        minimum = minimum == null ? stepMinutes : Math.max(minimum, stepMinutes);
    }
    return minimum == null ? null : Math.round(minimum * 1e6) / 1e6;
};

proto._temporalProfileMinimumResolutionMinutes = function(plot, period = this._ensureTemporalProfileState(plot).period) {
    const dataStep = this._temporalProfileDataStepMinutes(plot);
    if (PROFILE_FIXED_BIN_PERIODS.has(period)) return Math.round((dataStep || 0) * 1e6) / 1e6;
    const binLimitMinimum = PROFILE_PERIOD_DURATION_MINUTES[period] / TEMPORAL_PROFILE_MAX_BINS;
    const minimum = Math.max(dataStep || 0, binLimitMinimum || 0);
    return Math.round(minimum * 1e6) / 1e6;
};

const PROFILE_FLAGS = ['workdays', 'weekends', 'saturdays', 'sundays', 'groupedBars', 'discardIncomplete'];

// The settings the options panel changes, each as its control does: the panel
// calls this, and so does a command (src/ai/commands.js). Each recomputes; a
// choice that shows other fields rebuilds the panel. `resolutionMinutes` is
// the bin width of the period being set (or the current one), kept no finer
// than the data's step; a preset width is a preset unless `customResolution`.
// A value the control would not take is ignored, as there. Returns whether
// anything changed.
proto._setTemporalProfileOptions = function(panelId, patch = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return false;
    const state = this._ensureTemporalProfileState(plot);
    let changed = false;
    let rebuild = false;
    const set = (key, value) => {
        if (state[key] === value) return false;
        state[key] = value;
        changed = true;
        return true;
    };
    // The period first: a resolution in the same patch is that period's.
    const keys = Object.keys(patch).sort((a, b) => (b === 'period') - (a === 'period'));
    for (const key of keys) {
        const value = patch[key];
        if (key === 'period' && TEMPORAL_PROFILE_PERIODS.has(value)) {
            if (set('period', value)) rebuild = true;
        } else if (key === 'dayGrouping' && (value === 'all' || value === 'day-type')) {
            if (set('dayGrouping', value)) rebuild = true;
        } else if (key === 'combineWeekends' && typeof value === 'boolean') {
            if (!set('combineWeekends', value)) continue;
            if (value) state.weekends = state.saturdays || state.sundays;
            rebuild = true;
        } else if (PROFILE_FLAGS.includes(key) && typeof value === 'boolean') {
            set(key, value);
        } else if (key === 'yearResolution' && (value === 'day' || value === 'month')) {
            set('yearResolution', value);
        } else if (key === 'renderMode' && PROFILE_RENDER_MODES.has(value)) {
            if (set('renderMode', value)) rebuild = true;
        } else if (key === 'resolutionMinutes') {
            const period = state.period;
            const number = Number(value);
            if (period === 'year' || period === 'multi-year' || !(Number.isFinite(number) && number > 0)) continue;
            const minimum = this._temporalProfileMinimumResolutionMinutes(plot, period);
            const resolution = resolutionBelowStep(number, minimum) ? minimum : number;
            const custom = patch.customResolution === true || !resolutionPresetsForPeriod(period).includes(resolution);
            if (state.resolutionByPeriod[period] !== resolution) {
                state.resolutionByPeriod[period] = resolution;
                changed = true;
            }
            if (state.customResolutionByPeriod[period] !== custom) {
                state.customResolutionByPeriod[period] = custom;
                changed = rebuild = true;
            }
        }
    }
    if (!changed) return false;
    if (rebuild) this._renderTemporalProfileOptionsPanel(panelId, plot);
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
    return true;
};

// The range the profile reads, as the range section sets it: the whole signal,
// or [x1, x2] (milliseconds since 1970), kept inside the signal.
proto._setTemporalProfileRange = function(panelId, { full = true, x1 = null, x2 = null } = {}) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    if (full) {
        this._setTemporalProfileRangeMode(panelId, true);
        return;
    }
    const state = this._ensureTemporalProfileState(plot);
    const domain = this._temporalProfileDomain(plot);
    const clamp = (value) => (domain ? Math.max(domain.min, Math.min(domain.max, value)) : value);
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = false;
    state.x1 = clamp(Math.min(x1, x2));
    state.x2 = clamp(Math.max(x1, x2));
    this._updateTemporalProfileSelectionShapes(panelId, plot);
    this._renderTemporalProfileOptionsPanel(panelId, plot);
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._scheduleTemporalProfileRecompute = function(panelId, options = {}) {
    const plot = this.plots.get(panelId);
    if (!plot?.temporalProfileDiv || plot.mode !== 'temporal-profile') return;
    clearTimeout(plot._temporalProfileRecomputeTimer);
    plot._temporalProfileRecomputeTimer = null;
    // A lazy file's query in flight answers settings that have just changed:
    // stop it now, so the new one does not queue behind it on DuckDB (#384).
    // What it drew stays on screen until the new result replaces it.
    this._abortAnalysisRun(plot, '_temporalProfileRunAbort');
    this._abortAnalysisRun(plot, '_temporalProfileEagerAbort');
    const run = () => {
        plot._temporalProfileRecomputeTimer = null; // fired: no longer waiting (_analysisBusy)
        const state = this._ensureTemporalProfileState(plot);
        const adjusted = this._autoLimitAnalysisRange(plot, state, 'temporal-profile');
        if (adjusted) this._updateTemporalProfileSelectionShapes(panelId, plot);
        this._setTemporalProfileStatus(plot, text('temporalProfileCalculating'), 'loading');
        this._setTemporalProfileComputing(plot, true);
        plot.temporalProfileContainer?.setAttribute('aria-busy', 'true');
        this._runAnalysisAfterPaint(
            plot,
            '_temporalProfileRecomputeRun',
            () => plot.mode === 'temporal-profile' && !!plot.temporalProfileDiv,
            () => this._recomputeTemporalProfile(panelId, plot),
        );
    };
    if (options.immediate) run();
    else plot._temporalProfileRecomputeTimer = setTimeout(run, PROFILE_RECOMPUTE_DEBOUNCE_MS);
};

proto._temporalProfileSeriesForTrace = function(trace, range = null) {
    const times = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName) || [];
    const values = this._getTransformedVariableData(trace.fileId, trace.varName) || [];
    const length = Math.min(times.length || 0, values.length || 0);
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

proto._recomputeTemporalProfile = async function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.temporalProfileDiv || plot.mode !== 'temporal-profile') return;
    const token = (plot._temporalProfileToken || 0) + 1;
    plot._temporalProfileToken = token;
    // A lazy file whose axis is the row number must be counted before its
    // domain can be told; counted once, then this pass runs again.
    const uncounted = [...new Set((plot.traces || []).filter(trace => traceIsLazy(this, trace)).map(trace => trace.fileId))]
        .filter(fileId => this._needsLazyRowCount(fileId));
    if (uncounted.length) {
        this._setTemporalProfileStatus(plot, text('temporalProfileCalculating'), 'loading');
        await Promise.all(uncounted.map(fileId => this._ensureLazyRowCount(fileId)));
        if (plot._temporalProfileToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'temporal-profile') return;
        return this._recomputeTemporalProfile(panelId, plot);
    }
    const state = this._ensureTemporalProfileState(plot);
    const range = state.rangeFull ? null : this._activeTemporalProfileRange(plot);
    const dataStep = this._temporalProfileDataStepMinutes(plot);
    const minimumResolution = this._temporalProfileMinimumResolutionMinutes(plot, state.period);
    plot._temporalProfileMinimumResolutionMinutes = minimumResolution;
    if (PROFILE_FIXED_BIN_PERIODS.has(state.period)) {
        // Nothing to reconcile: the bins are calendar years whatever the step is.
    } else if (state.period === 'year' && state.yearResolution === 'day' && resolutionBelowStep(1440, dataStep)) {
        state.yearResolution = 'month';
        this._renderTemporalProfileOptionsPanel(panelId, plot);
    } else if (state.period !== 'year' && resolutionBelowStep(state.resolutionByPeriod[state.period], minimumResolution)) {
        const matchingPreset = resolutionPresetsForPeriod(state.period).find(value => !resolutionBelowStep(value, minimumResolution)
            && Math.abs(value - minimumResolution) <= Math.max(1e-9, minimumResolution * 1e-6));
        state.resolutionByPeriod[state.period] = matchingPreset ?? minimumResolution;
        state.customResolutionByPeriod[state.period] = matchingPreset == null;
        this._renderTemporalProfileOptionsPanel(panelId, plot);
    }
    const warnings = state.autoRangeWarning ? [state.autoRangeWarning] : [];
    const models = [];
    const lazyByFile = new Map();
    const visibleDayCategories = temporalProfileCategoryIds(state).filter(id => this._temporalProfileCategoryEnabled(state, id));
    if (state.period === 'day' && state.dayGrouping === 'day-type' && !visibleDayCategories.length) warnings.push(text('temporalProfileNoCategories'));

    // The eager binning is the range-dependent cost the auto-limit reconsider
    // measures; nothing around it scales with the sample count.
    // A trace of many rows is binned on the compute worker (the same kernel),
    // so the page and the Cancel button stay free; this run's signal stops it,
    // and so does a newer run.
    const eagerSignal = this._analysisRunSignal(plot, '_temporalProfileEagerAbort');
    let measured;
    try {
      measured = await this._measureAnalysisKernelAsync(panelId, plot, async () => {
        for (let traceIndex = 0; traceIndex < (plot.traces || []).length; traceIndex++) {
            const trace = plot.traces[traceIndex];
            const name = this._traceName(trace.varName, trace.fileId);
            if (this._fftTimeKind(trace.fileId) !== 'datetime') {
                if (this._isVisible(trace)) warnings.push(`${name}: ${text('temporalProfileCalendarRequired')}`);
                continue;
            }
            if (traceIsLazy(this, trace)) {
                if (!lazyByFile.has(trace.fileId)) lazyByFile.set(trace.fileId, []);
                lazyByFile.get(trace.fileId).push({ trace, traceIndex, name });
                continue;
            }
            const span = this._analysisSpan(trace, range);
            const result = await this._analysisKernelOnRows({
                op: 'analysis:temporalProfile',
                kernel: buildTemporalProfile,
                sources: [span.times, span.values],
                start: span.start,
                end: span.end,
                signal: eagerSignal,
                payload: ([times, values]) => ({
                    times,
                    values,
                    ...profileGeometryArgs(state),
                    dayGrouping: state.dayGrouping,
                    combineWeekends: state.combineWeekends,
                    // The arrays are already cut to the selection (binary bounds),
                    // so the kernel drops nothing; the bounds tell it which periods
                    // the selection cuts, as the lazy query is told — a day the
                    // selection enters at 07:30 is partial in both modes.
                    rangeStart: range ? range[0] : null,
                    rangeEnd: range ? range[1] : null,
                    discardIncomplete: state.discardIncomplete,
                }),
            });
            if (!result.ok) {
                const message = result.reason === 'tooManyBins' ? text('temporalProfileTooManyBins') : result.reason;
                warnings.push(`${name}: ${message}`);
                continue;
            }
            if (!result.stats.nFinite && this._isVisible(trace)) warnings.push(`${name}: ${text('temporalProfileNoFinite')}`);
            models.push({ trace, traceIndex, name, unit: this._temporalProfileUnit(trace), result });
        }
      }, warnings);
    } catch (error) {
        // Stopped: Cancel, or a newer run that takes over.
        if (error?.name === 'AbortError') return;
        throw error;
    } finally {
        this._settleAnalysisRun(plot, '_temporalProfileEagerAbort', eagerSignal);
    }
    if (plot._temporalProfileToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'temporal-profile') return;
    // The measurement widened the range and rescheduled; this pass is stale.
    if (measured.superseded) return;
    if (lazyByFile.size) {
        this._setTemporalProfileStatus(plot, text('temporalProfileCalculating'), 'loading');
        this._setTemporalProfileComputing(plot, true);
        plot.temporalProfileContainer?.setAttribute('aria-busy', 'true');
        // Every row of each lazy file, aggregated in DuckDB by the axis the
        // panel shows (_lazyCalendarTimeSql) with the file's transforms; a
        // signal with SQL over the file (a column, a data tool's output, a
        // formula) is exact, one that exists only on the overview is left out.
        // This run's signal: a newer run aborts it, and so does Cancel.
        const signal = this._analysisRunSignal(plot, '_temporalProfileRunAbort');
        const jobs = [...lazyByFile.entries()].map(async ([fileId, entries]) => {
            const data = this.files.get(fileId)?.data;
            const source = data?._duckdb?.source;
            const timeSql = this._lazyCalendarTimeSql(fileId);
            if (!source?.getTemporalProfileAggregates || !timeSql) return { fileId, entries, unsupported: true };
            const transform = this._fileTransform(fileId);
            const timeShiftMs = this._parseTimeShift(fileId, transform.timeShift) || 0;
            const cropStart = this._parseTimeBoundary(fileId, transform.cropStart);
            const cropEnd = this._parseTimeBoundary(fileId, transform.cropEnd);
            const cropRange = cropStart != null || cropEnd != null
                ? [cropStart ?? -Infinity, cropEnd ?? Infinity]
                : null;
            const transforms = {};
            for (const entry of entries) {
                const sign = this.isVariableSignInverted?.(fileId, entry.trace.varName) ? -1 : 1;
                transforms[entry.trace.varName] = { gain: transform.gain * sign, yOffset: transform.yOffset };
            }
            try {
                const result = await source.getTemporalProfileAggregates(data, entries.map(entry => entry.trace.varName), {
                    ...profileGeometryArgs(state),
                    dayGrouping: state.dayGrouping,
                    combineWeekends: state.combineWeekends,
                    discardIncomplete: state.discardIncomplete,
                    timeShiftMs,
                    cropRange,
                    selectionRange: state.rangeFull ? null : range,
                    transforms,
                    timeSql,
                    signal,
                });
                return { fileId, entries, result };
            } catch (error) {
                if (error?.name === 'AbortError') return { fileId, entries, aborted: true, foreign: this._isForeignAbort(error, signal) };
                console.warn('[temporal-profile] lazy query failed:', error);
                return { fileId, entries, error };
            }
        });
        let settled;
        try {
            settled = await Promise.all(jobs);
        } finally {
            this._settleAnalysisRun(plot, '_temporalProfileRunAbort', signal);
        }
        // Stopped: Cancel (its token is gone), or a newer run that takes over.
        // Either way, what is on screen stays.
        if (signal?.aborted) return;
        // An abort this run did not ask for (a query stopped by someone else):
        // it starts again.
        if (settled.some(job => job.foreign) && plot._temporalProfileToken === token) {
            plot._temporalProfileToken += 1;
            this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
            return;
        }
        if (plot._temporalProfileToken !== token || this.plots.get(panelId) !== plot || plot.mode !== 'temporal-profile') return;
        if (!plot._temporalProfileLazyStepMs) plot._temporalProfileLazyStepMs = new Map();
        for (const job of settled) {
            if (job.unsupported) {
                for (const entry of job.entries) if (this._isVisible(entry.trace)) warnings.push(`${entry.name}: ${text('temporalProfileCalendarRequired')}`);
                continue;
            }
            if (job.error || !job.result?.ok) {
                const reason = job.error?.message
                    || ({ notDatetime: text('temporalProfileCalendarRequired'), tooManyBins: text('temporalProfileTooManyBins') })[job.result?.reason]
                    || job.result?.reason
                    || text('temporalProfileNoFinite');
                for (const entry of job.entries) if (this._isVisible(entry.trace)) warnings.push(`${entry.name}: ${reason}`);
                continue;
            }
            if (Number.isFinite(job.result.medianStepMs) && job.result.medianStepMs > 0) {
                plot._temporalProfileLazyStepMs.set(job.fileId, job.result.medianStepMs);
            }
            for (const blockedName of job.result.blocked || []) {
                const entry = job.entries.find(candidate => candidate.trace.varName === blockedName);
                if (entry && this._isVisible(entry.trace)) warnings.push(`${entry.name}: ${text('temporalProfileLazyDerivedUnsupported')}`);
            }
            const resultByVariable = new Map((job.result.traces || []).map(item => [item.varName, item.result]));
            for (const entry of job.entries) {
                const result = resultByVariable.get(entry.trace.varName);
                if (!result) continue;
                if (!result.stats.nFinite && this._isVisible(entry.trace)) warnings.push(`${entry.name}: ${text('temporalProfileNoFinite')}`);
                models.push({ ...entry, unit: this._temporalProfileUnit(entry.trace), result });
            }
        }
        // The true timestep is known only after the first exact lazy query.
        // Normalize a restored/custom resolution once, then recompute using it.
        const refreshedStep = this._temporalProfileDataStepMinutes(plot);
        const refreshedMinimum = this._temporalProfileMinimumResolutionMinutes(plot, state.period);
        let resolutionChanged = false;
        if (PROFILE_FIXED_BIN_PERIODS.has(state.period)) {
            // Calendar-year bins: no resolution to reconcile.
        } else if (state.period === 'year' && state.yearResolution === 'day' && resolutionBelowStep(1440, refreshedStep)) {
            state.yearResolution = 'month';
            resolutionChanged = true;
        } else if (state.period !== 'year' && resolutionBelowStep(state.resolutionByPeriod[state.period], refreshedMinimum)) {
            const matchingPreset = resolutionPresetsForPeriod(state.period).find(value => !resolutionBelowStep(value, refreshedMinimum)
                && Math.abs(value - refreshedMinimum) <= Math.max(1e-9, refreshedMinimum * 1e-6));
            state.resolutionByPeriod[state.period] = matchingPreset ?? refreshedMinimum;
            state.customResolutionByPeriod[state.period] = matchingPreset == null;
            resolutionChanged = true;
        }
        if (resolutionChanged) {
            this._setTemporalProfileComputing(plot, false);
            plot.temporalProfileContainer?.setAttribute('aria-busy', 'false');
            this._renderTemporalProfileOptionsPanel(panelId, plot);
            this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
            return;
        }
        this._renderTemporalProfileOptionsPanel(panelId, plot);
    }
    if (plot._temporalProfileToken !== token) return;
    this._setTemporalProfileComputing(plot, false);
    plot.temporalProfileContainer?.setAttribute('aria-busy', 'false');
    models.sort((a, b) => a.traceIndex - b.traceIndex);
    const visibleUnits = new Set(models.filter(model => this._isVisible(model.trace)).map(model => model.unit).filter(Boolean));
    if (visibleUnits.size > 1) warnings.push(text('temporalProfileMixedUnits'));
    plot._temporalProfileModels = models;
    state.warnings = warnings;
    const built = this._buildTemporalProfileTraces(plot, models);
    Plotly.react(plot.temporalProfileDiv, built.traces, built.layout, this._getPlotlyConfig()).then(() => {
        this._installLegendHoverHint(plot.temporalProfileDiv);
        this._syncTemporalProfileSummary(plot);
    });
    const bins = models[0]?.result?.binCount;
    const ready = bins ? `${bins} bins · UTC` : '';
    this._setTemporalProfileStatus(plot, warnings.length ? warnings.join(' | ') : ready, warnings.length ? 'warning' : 'ready');
};

proto._buildTemporalProfileTraces = function(plot, models = []) {
    const state = this._ensureTemporalProfileState(plot);
    const traces = [];
    const visibleUnits = new Set(models.filter(model => this._isVisible(model.trace)).map(model => model.unit).filter(Boolean));
    const mixedUnits = visibleUnits.size > 1;
    for (const model of models) {
        const categories = model.result.categories.filter(category => this._temporalProfileCategoryEnabled(state, category.id));
        categories.forEach((category) => {
            const categoryIndex = state.period === 'day' ? temporalProfileCategoryIds(state).indexOf(category.id) : 0;
            // The colour the signal has in the time series above.
            const color = model.trace.color;
            const categoryLabel = profileCategoryLabel(category.id);
            const name = categoryLabel ? `${model.name} · ${categoryLabel}` : model.name;
            const x = category.bins.map(bin => bin.centerHours);
            const y = category.bins.map(bin => bin.mean);
            const years = model.result.binYears || null;
            const customdata = category.bins.map((bin, index) => [bin.std, bin.nPeriods, bin.nExpectedPeriods, bin.coverage, bin.nInvalidSamples, bin.nGapPeriods, years?.[index] ?? null]);
            const meta = { temporalProfileTraceKey: profileTraceKey(model.trace) };
            const visible = model.trace.visible ?? true;
            // Multi-year x values are epoch hours, which say nothing on their
            // own; the bin's year does, so the hover reads that instead.
            const abscissa = model.result.absoluteBins
                ? `${text('temporalProfileYear')} = %{customdata[6]}`
                : 'x = %{x:.4g}';
            // Mean and standard deviation are written by the readout
            // (utils/hover-readout.js), in the signal's unit: "7.213 mV".
            const hoverReadout = {
                lines: [
                    { label: escapeText(text('temporalProfileMean')), source: 'y', unit: model.unit || '' },
                    { label: escapeText(text('temporalProfileStd')), source: 'customdata', index: 0, unit: model.unit || '' },
                ],
                fallback: `${escapeText(text('temporalProfileMean'))} = %{y:.4~g}<br>${escapeText(text('temporalProfileStd'))} = %{customdata[0]:.4~g}`,
            };
            const hovertemplate = `<b>%{fullData.name}</b><br>${abscissa}<br>${HOVER_READOUT_TOKEN}<br>${text('temporalProfileCoverage')} = %{customdata[1]}/%{customdata[2]} (%{customdata[3]:.1%})<br>${text('temporalProfileInvalid')} = %{customdata[4]}<br>${text('temporalProfileGaps')} = %{customdata[5]}<extra></extra>`;
            if (state.renderMode === 'columns') {
                const barTrace = {
                    type: 'bar', x, y,
                    name, visible, meta,
                    marker: {
                        color: categoryIndex > 0 ? rgba(color, PROFILE_CATEGORY_FILLS[categoryIndex]) : color,
                        opacity: PROFILE_BAR_OPACITY,
                        line: { color, width: 1 },
                    },
                    customdata, hovertemplate,
                    _hoverReadout: hoverReadout,
                };
                // Overlay fills the complete calendar bin. In group mode the
                // width must be omitted so Plotly can divide and offset the
                // available bin width automatically between visible traces.
                if (!state.groupedBars) barTrace.width = category.bins.map(bin => bin.endHours - bin.startHours);
                traces.push(barTrace);
                return;
            }
            if (state.renderMode === 'line-band') {
                let segmentX = [];
                let lower = [];
                let upper = [];
                const flushBand = () => {
                    if (segmentX.length < 2) {
                        segmentX = [];
                        lower = [];
                        upper = [];
                        return;
                    }
                    traces.push({ type: 'scatter', mode: 'lines', x: segmentX, y: lower, line: { width: 0 }, hoverinfo: 'skip', showlegend: false, visible, meta, connectgaps: false });
                    traces.push({ type: 'scatter', mode: 'lines', x: segmentX, y: upper, line: { width: 0 }, fill: 'tonexty', fillcolor: rgba(color, 0.18), hoverinfo: 'skip', showlegend: false, visible, meta, connectgaps: false });
                    segmentX = [];
                    lower = [];
                    upper = [];
                };
                category.bins.forEach((bin, index) => {
                    const mean = Number(bin.mean);
                    const std = Number(bin.std);
                    if (!Number.isFinite(mean) || !Number.isFinite(std)) {
                        flushBand();
                        return;
                    }
                    segmentX.push(x[index]);
                    lower.push(mean - std);
                    upper.push(mean + std);
                });
                flushBand();
            }
            traces.push({
                type: 'scatter', mode: 'lines', x, y,
                name, visible, meta,
                line: { color, width: 2, dash: PROFILE_CATEGORY_DASHES[categoryIndex] || 'solid' },
                customdata, hovertemplate,
                _hoverReadout: hoverReadout,
                connectgaps: false,
            });
        });
    }
    const layout = this._buildTemporalProfileLayout(plot, { mixedUnits, unit: mixedUnits ? '' : [...visibleUnits][0] || '' }, models);
    return { traces, layout };
};

proto._buildTemporalProfileLayout = function(plot, units = {}, models = []) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const state = this._ensureTemporalProfileState(plot);
    const unitSuffix = units.unit ? ` [${units.unit}]` : '';
    const layout = {
        paper_bgcolor: bg,
        plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: this.legendPosition !== 'hidden',
        // In the order of the signals, as the time series above: Plotly turns
        // the legend round when a trace fills down to the one before it, which
        // is how the band of the standard deviation is drawn.
        legend: { ...this._legendConfig(legendBg, gridColor), traceorder: 'normal' },
        barmode: state.groupedBars ? 'group' : 'overlay',
        bargap: state.groupedBars ? 0.08 : 0,
        bargroupgap: state.groupedBars ? 0.04 : 0,
        xaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false },
        yaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false, title: { text: `${text('temporalProfileMean')}${unitSuffix}`, font: { size: 10 } } },
        margin: { l: 62, r: 18, t: 8, b: 52 },
        autosize: true,
        hovermode: 'closest',
        uirevision: `temporal-profile-${state.period}-${state.period === 'year' ? state.yearResolution : state.resolutionByPeriod[state.period]}`,
    };
    // Every label the axis names has to fit the pane it is drawn in: 31 days
    // of a month, or a tick per year over a long record, run into each other
    // on a narrow panel otherwise (src/utils/axis-ticks.js).
    const axisWidthPx = Math.max(0, (plot?.temporalProfileDiv?.clientWidth || 0) - layout.margin.l - layout.margin.r);
    const namedTicks = (values, labels, labelPx = AXIS_TICK_LABEL_WIDTH_PX) => {
        const fitted = fitAxisTicks(values, labels, { sizePx: axisWidthPx, labelPx, fallbackCapacity: 12 });
        return { tickmode: 'array', tickvals: fitted.tickvals, ticktext: fitted.ticktext };
    };
    if (state.period === 'multi-year') {
        // One tick per year, at the middle of the year's bin. The bins are
        // epoch hours, so the ticks have to be read off the bins themselves —
        // there is no fixed template to label.
        const reference = models.find(model => model?.result?.binYears?.length);
        const years = reference?.result?.binYears || [];
        const bins = reference?.result?.categories?.[0]?.bins || [];
        const axisWindow = profileAxisWindow('multi-year', models);
        Object.assign(layout.xaxis, {
            ...namedTicks(bins.map(bin => bin.centerHours), years.map(String), AXIS_TICK_LABEL_WIDTH_SHORT_PX),
            title: { text: text('temporalProfileXAxisMultiYear'), font: { size: 10 } },
        });
        if (axisWindow) layout.xaxis.range = axisWindow;
    } else if (state.period === 'day') {
        const ticks = Array.from({ length: 13 }, (_, index) => index * 2);
        Object.assign(layout.xaxis, { range: [0, 24], ...namedTicks(ticks, ticks.map(hour => `${String(hour).padStart(2, '0')}:00`)), title: { text: text('temporalProfileXAxisDay'), font: { size: 10 } } });
    } else if (state.period === 'week') {
        const weekdays = localizedWeekdays();
        Object.assign(layout.xaxis, { range: [0, 168], ...namedTicks(weekdays.map((_, index) => index * 24 + 12), weekdays), title: { text: text('temporalProfileXAxisWeek'), font: { size: 10 } } });
    } else if (state.period === 'month') {
        const days = Array.from({ length: 31 }, (_, index) => index + 1);
        Object.assign(layout.xaxis, { range: [0, 31 * 24], ...namedTicks(days.map(day => (day - 0.5) * 24), days.map(String), AXIS_TICK_LABEL_WIDTH_SHORT_PX), title: { text: text('temporalProfileXAxisMonth'), font: { size: 10 } } });
    } else {
        const monthStarts = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
        const monthLengths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        Object.assign(layout.xaxis, {
            range: [0, 366 * 24],
            ...namedTicks(monthStarts.map((start, index) => (start + monthLengths[index] / 2) * 24), localizedMonths()),
            title: { text: text('temporalProfileXAxisYear'), font: { size: 10 } },
        });
    }
    const pending = plot?._temporalProfilePendingView;
    plot._temporalProfilePendingView = null;
    if (Array.isArray(pending?.xRange)) layout.xaxis = { ...layout.xaxis, range: pending.xRange.slice(), autorange: false };
    if (Array.isArray(pending?.yRange)) layout.yaxis = { ...layout.yaxis, range: pending.yRange.slice(), autorange: false };
    return layout;
};

proto._setTemporalProfileStatus = function(plot, message, kind = 'muted') {
    // A result on screen: its settings noted for Cancel (the pill is driven
    // by _setTemporalProfileComputing).
    this._noteAnalysisStatus?.(plot, kind, { pill: false });
    const status = plot?.temporalProfileContainer?.querySelector('.hist-status');
    if (status) {
        status.textContent = kind === 'warning' && message
            ? text('temporalProfileWarningSeePanel')
            : (message || '');
        status.className = `hist-status hist-status-${kind}`;
        status.title = message || '';
    }
    plot._temporalProfileStatusMessage = message || '';
    plot._temporalProfileStatusKind = kind;
    this._syncTemporalProfileMessage(plot);
};

// Same non-blocking calculation pill as lazy FFT. It lives above the analysis
// pane and has pointer-events:none, so the previous profile remains fully
// pannable/zoomable until the replacement is ready.
proto._setTemporalProfileComputing = function(plot, loading) {
    // The shared pill (analysis-busy-methods.js), with its Cancel button.
    this._setAnalysisComputing(plot, loading, { label: text('temporalProfileCalculating'), className: 'temporal-profile-computing-indicator' });
};

proto._syncTemporalProfileMessage = function(plot) {
    const box = this._temporalProfileOptionsPanel(plot)?.querySelector('.temporal-profile-message');
    if (!box) return;
    const message = plot._temporalProfileStatusMessage || '';
    const kind = plot._temporalProfileStatusKind || 'muted';
    const show = !!message && kind === 'warning';
    box.hidden = !show;
    box.textContent = show ? message : '';
    box.className = `fft-message temporal-profile-message fft-message-${kind}`;
};

// Temporal selection intentionally mirrors FFT, Heatmap and Histogram: the
// same green region, draggable handles, All/Selection control and UTC inputs.
proto._temporalProfileDomain = function(plot) {
    const arrays = [];
    for (const trace of plot?.traces || []) {
        const values = this._getTransformedTimeDataForVariable(trace.fileId, trace.varName);
        if (values?.length) arrays.push(values);
        // A lazy file's overview is a sample of its rows: its ends are the
        // file's, read from the metadata (and from the row count, for an axis
        // generated from the row number).
        if (traceIsLazy(this, trace)) {
            const extent = this._lazyTimeExtent?.(trace.fileId);
            if (extent?.length) arrays.push(extent);
        }
    }
    const extent = this._finiteSortedExtent(arrays);
    return extent ? { min: extent.min, max: extent.max } : null;
};

proto._activeTemporalProfileRange = function(plot) {
    const state = this._ensureTemporalProfileState(plot);
    const domain = this._temporalProfileDomain(plot);
    if (state.rangeFull) {
        if (domain && Number.isFinite(domain.min) && Number.isFinite(domain.max)) return [domain.min, domain.max];
        return [0, 1];
    }
    let lo = hasFinite(state.x1) ? Number(state.x1) : NaN;
    let hi = hasFinite(state.x2) ? Number(state.x2) : NaN;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    if (lo > hi) [lo, hi] = [hi, lo];
    if (domain) {
        lo = Math.max(domain.min, Math.min(domain.max, lo));
        hi = Math.max(domain.min, Math.min(domain.max, hi));
    }
    return [lo, hi];
};

proto._temporalProfileSelectionShapes = function(plot) {
    if (this._ensureTemporalProfileState(plot).rangeFull) return [];
    const [lo, hi] = this._activeTemporalProfileRange(plot);
    const firstTrace = plot.traces?.[0];
    const timeVar = firstTrace ? this._getTimeVar(firstTrace.fileId) : null;
    const x0 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, lo, timeVar) : lo;
    const x1 = firstTrace ? this._plotlyTimeValue(firstTrace.fileId, hi, timeVar) : hi;
    const color = '#43a047';
    return [
        { type: 'rect', xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: 'rgba(67,160,71,0.14)', line: { width: 0 }, layer: 'below' },
        { type: 'line', xref: 'x', yref: 'paper', x0, x1: x0, y0: 0, y1: 1, line: { color, width: 2 } },
        { type: 'line', xref: 'x', yref: 'paper', x0: x1, x1, y0: 0, y1: 1, line: { color, width: 2 } },
    ];
};

proto._updateTemporalProfileSelectionShapes = function(panelId, plot = this.plots.get(panelId)) {
    // `_fullLayout` is Plotly still owning this div: a relayout on one it
    // has already torn down throws inside Plotly (#399, as in the FFT).
    if (!plot?.div?._fullLayout || plot.mode !== 'temporal-profile') return;
    Plotly.relayout(plot.div, { shapes: this._temporalProfileSelectionShapes(plot) });
    this._syncTemporalProfileOptionsPanel(plot);
};

proto._installTemporalProfileSelectionHandlers = function(panelId, plot) {
    if (!plot?.div || plot._temporalProfileSelectionDiv === plot.div) return;
    plot._temporalProfileSelectionDiv = plot.div;
    let dragging = null;
    const hitTest = (event) => {
        if (this._ensureTemporalProfileState(plot).rangeFull) return null;
        if (!this._eventInsidePlotArea(plot.div, event)) return null;
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x)) return null;
        const domain = this._temporalProfileDomain(plot);
        if (!domain) return null;
        const [lo, hi] = this._activeTemporalProfileRange(plot);
        const axis = plot.div._fullLayout?.xaxis;
        const span = Math.abs(this._coerceAxisValue(axis?.range?.[1]) - this._coerceAxisValue(axis?.range?.[0])) || Math.abs(hi - lo) || 1;
        const tolerance = Math.max((12 / (axis?._length || 1)) * span, span * 1e-6);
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
        const [lo, hi] = this._activeTemporalProfileRange(plot);
        dragging = { hit, startX: x, startLo: lo, startHi: hi };
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        document.body.classList.add('fft-selection-dragging');
        document.body.classList.toggle('fft-selection-moving', hit === 'move');
    };
    plot.div.addEventListener('mousedown', onDown, true);
    const onMove = (event) => {
        if (!dragging || !plot.div) return;
        const domain = this._temporalProfileDomain(plot);
        const x = this._eventToXValue(plot.div, event);
        if (!Number.isFinite(x) || !domain) return;
        const state = this._ensureTemporalProfileState(plot);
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
        this._updateTemporalProfileSelectionShapes(panelId, plot);
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = null;
        document.body.classList.remove('fft-selection-dragging', 'fft-selection-moving');
        if (plot.div) setCursorHint(null);
        this._scheduleTemporalProfileRecompute(panelId);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._temporalProfileSelectionDocListeners = { move: onMove, up: onUp };
    // A finger drags the same band: see _alsoDragWithTouch (#110).
    this._alsoDragWithTouch(plot.div, plot, '_temporalProfileSelectionTouchDiv', { hitTest, onDown, onMove, onUp });
};

proto._setTemporalProfileRangeMode = function(panelId, full) {
    const plot = this.plots.get(panelId);
    if (!plot) return;
    const state = this._ensureTemporalProfileState(plot);
    if (state.rangeFull === full) return;
    state.autoRangeWarning = null;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.rangeFull = full;
    if (!full) {
        const axis = plot.div?._fullLayout?.xaxis;
        const domain = this._temporalProfileDomain(plot);
        let lo = this._coerceAxisValue(axis?.range?.[0]);
        let hi = this._coerceAxisValue(axis?.range?.[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = domain?.min; hi = domain?.max; }
        if (domain) {
            lo = Math.max(domain.min, Math.min(domain.max, lo));
            hi = Math.max(domain.min, Math.min(domain.max, hi));
        }
        if (lo > hi) [lo, hi] = [hi, lo];
        state.x1 = lo;
        state.x2 = hi;
    }
    this._updateTemporalProfileSelectionShapes(panelId, plot);
    this._renderTemporalProfileOptionsPanel(panelId, plot);
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._setTemporalProfileLayout = function(panelId, layout) {
    const plot = this.plots.get(panelId);
    if (!plot?.temporalProfileContainer || !PROFILE_LAYOUTS.has(layout)) return;
    this._ensureTemporalProfileState(plot).layout = layout;
    plot.temporalProfileContainer.classList.toggle('hist-layout-horizontal', layout === 'horizontal');
    plot.temporalProfileContainer.classList.toggle('hist-layout-vertical', layout === 'vertical');
    this._resizePlotlyDiv(plot.div);
    this._resizePlotlyDiv(plot.temporalProfileDiv);
};

proto._toggleTemporalProfileTimeSeries = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.temporalProfileContainer) return;
    const state = this._ensureTemporalProfileState(plot);
    state.timeSeriesHidden = !state.timeSeriesHidden;
    plot.temporalProfileContainer.classList.toggle('hist-time-series-hidden', state.timeSeriesHidden);
    const button = plot.temporalProfileContainer.querySelector('.hist-time-series-btn');
    if (button) {
        button.textContent = state.timeSeriesHidden ? text('temporalProfileShowTime') : text('temporalProfileHideTime');
        button.title = button.textContent;
        button.classList.toggle('active', state.timeSeriesHidden);
        button.setAttribute('aria-pressed', String(state.timeSeriesHidden));
    }
    if (!state.timeSeriesHidden && plot.div) {
        this._resizePlotlyDiv(plot.div);
        this._refreshPanelDomOverlays(plot);
    }
    if (plot.temporalProfileDiv) this._resizePlotlyDiv(plot.temporalProfileDiv);
    // The analysis pane's floating fit buttons go when it is the only pane
    // left: the toolbar's are then its own.
    this._refreshAnalysisFitButtons(plot);
};

proto._toggleTemporalProfileOptions = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.temporalProfileContainer) return;
    const state = this._ensureTemporalProfileState(plot);
    state.optionsVisible = !state.optionsVisible;
    syncEdgeToggle(plot.temporalProfileContainer, !state.optionsVisible);
    const options = this._temporalProfileOptionsPanel(plot);
    if (options) options.hidden = !state.optionsVisible;
    const button = plot.temporalProfileContainer.querySelector('.hist-options-btn');
    if (button) {
        button.classList.toggle('active', state.optionsVisible);
        button.setAttribute('aria-pressed', String(state.optionsVisible));
    }
    this._resizePlotlyDiv(plot.div);
    this._resizePlotlyDiv(plot.temporalProfileDiv);
};

proto._resetTemporalProfileView = function(panelId) {
    const plot = this.plots.get(panelId);
    if (!plot?.div) return;
    const state = this._ensureTemporalProfileState(plot);
    state.rangeFull = true;
    state.autoRangeLimited = false;
    state.rangeByUser = true;
    state.autoRangeWarning = null;
    state.x1 = null;
    state.x2 = null;
    this._updateTemporalProfileSelectionShapes(panelId, plot);
    this._renderTemporalProfileOptionsPanel(panelId, plot);
    this._autoScalePlotTimeOnly(plot);
    this._resetTemporalProfileAnalysisView(plot);
    this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
};

proto._resetTemporalProfileAnalysisView = function(plot) {
    if (!plot?.temporalProfileDiv) return Promise.resolve();
    const period = this._ensureTemporalProfileState(plot).period;
    const axisWindow = profileAxisWindow(period, plot._temporalProfileModels || []);
    if (!axisWindow) return Plotly.relayout(plot.temporalProfileDiv, { 'xaxis.autorange': true, 'yaxis.autorange': true });
    return Plotly.relayout(plot.temporalProfileDiv, {
        'xaxis.range': axisWindow,
        'xaxis.autorange': false,
        'yaxis.autorange': true,
    });
};

proto._autoScaleTemporalProfilePanel = function(panelId, plot = this.plots.get(panelId)) {
    if (!plot?.div) return Promise.resolve();
    return Promise.all([
        this._autoScalePlotTimeOnly(plot),
        this._resetTemporalProfileAnalysisView(plot),
    ]);
};

// Per-axis auto-fit for the profile pane. X resets to the natural period window
// (0…24h / 168h / …); Y fits the aggregated values in view.
proto._autoScaleTemporalProfileAxis = function(plot, axis) {
    if (!plot?.temporalProfileDiv) return Promise.resolve();
    if (axis !== 'x') return Plotly.relayout(plot.temporalProfileDiv, { 'yaxis.autorange': true });
    const period = this._ensureTemporalProfileState(plot).period;
    const axisWindow = profileAxisWindow(period, plot._temporalProfileModels || []);
    if (!axisWindow) return Plotly.relayout(plot.temporalProfileDiv, { 'xaxis.autorange': true });
    return Plotly.relayout(plot.temporalProfileDiv, { 'xaxis.range': axisWindow, 'xaxis.autorange': false });
};

proto._installTemporalProfileSplitterHandlers = function(panelId, plot) {
    const splitter = plot?.temporalProfileContainer?.querySelector('.hist-splitter');
    if (!splitter || splitter._temporalProfileBound) return;
    splitter._temporalProfileBound = true;
    let dragging = false;
    const apply = (event) => {
        if (!plot.temporalProfileContainer) return;
        const state = this._ensureTemporalProfileState(plot);
        const area = plot.temporalProfileContainer.querySelector('.hist-plot-area');
        const rect = area?.getBoundingClientRect();
        if (!rect?.width || !rect?.height) return;
        const fraction = state.layout === 'vertical'
            ? (event.clientY - rect.top) / rect.height
            : (event.clientX - rect.left) / rect.width;
        state.split = Math.max(0.2, Math.min(0.8, fraction));
        plot.temporalProfileContainer.style.setProperty('--hist-split', `${Math.round(state.split * 1000) / 10}%`);
        this._resizePlotlyDiv(plot.div);
        this._resizePlotlyDiv(plot.temporalProfileDiv);
    };
    splitter.addEventListener('mousedown', event => { dragging = true; event.preventDefault(); document.body.classList.add('fft-split-dragging'); });
    const onMove = event => { if (dragging) apply(event); };
    const onUp = () => { dragging = false; document.body.classList.remove('fft-split-dragging'); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    plot._temporalProfileSplitterDocListeners = { move: onMove, up: onUp };
    void panelId;
};

proto._temporalProfileOptionsPanel = function(plot) {
    return plot?.temporalProfileOptionsEl || plot?.temporalProfileContainer?.querySelector('.hist-options') || null;
};

proto._renderTemporalProfileOptionsPanel = function(panelId, plot) {
    const state = this._ensureTemporalProfileState(plot);
    const options = this._temporalProfileOptionsPanel(plot);
    if (!options) return;
    options.innerHTML = '';
    const message = document.createElement('div');
    message.className = 'fft-message temporal-profile-message';
    message.hidden = true;
    options.appendChild(message);
    const section = (label) => {
        const title = document.createElement('div');
        title.className = 'fft-options-subtitle';
        title.textContent = label;
        options.appendChild(title);
    };
    const row = (labelText, control, tooltip = '', className = 'fft-option-row hist-option-row') => {
        const label = document.createElement('label');
        label.className = className;
        if (tooltip) label.title = tooltip;
        const span = document.createElement('span');
        span.textContent = labelText;
        label.append(span, control);
        options.appendChild(label);
        return label;
    };
    const segmented = (items, current, onPick, classes = {}) => {
        const { wrapperClass = 'hist-segmented', buttonClass = 'hist-seg-btn' } = classes;
        const wrap = document.createElement('div');
        wrap.className = wrapperClass;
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
                    const enabled = candidate === button;
                    candidate.classList.toggle('active', enabled);
                    candidate.setAttribute('aria-pressed', String(enabled));
                });
                onPick(item.value);
            });
            buttons.push(button);
            wrap.appendChild(button);
        }
        return wrap;
    };
    const checkbox = (checked, onChange) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'fft-checkbox';
        input.checked = checked;
        input.addEventListener('change', () => onChange(input.checked));
        return input;
    };

    // The shared range block (analysis-range-methods.js), as every analysis
    // has it. This mode is calendar-only, so its bounds are always instants.
    const domain = this._temporalProfileDomain(plot);
    const activeRange = this._activeTemporalProfileRange(plot);
    const writeBound = (key, value) => {
        let v = value;
        if (v !== null && domain) v = Math.max(domain.min, Math.min(domain.max, v));
        state.autoRangeWarning = null;
        state.autoRangeLimited = false;
        state.rangeByUser = true;
        state[key] = v;
        this._updateTemporalProfileSelectionShapes(panelId, plot);
    };
    options.appendChild(this._buildAnalysisRangeSection({
        prefix: 'profile',
        rangeFull: state.rangeFull,
        lo: activeRange[0],
        hi: activeRange[1],
        domain,
        calendar: true,
        onMode: (full) => this._setTemporalProfileRangeMode(panelId, full),
        onType: (key, value) => {
            writeBound(key, value);
            this._scheduleTemporalProfileRecompute(panelId);
        },
        onSlide: (key, value) => writeBound(key, value),
        onCommit: () => this._scheduleTemporalProfileRecompute(panelId),
    }));

    section(text('temporalProfilePeriod'));
    options.appendChild(segmented([
        { label: text('temporalProfileDay'), value: 'day' },
        { label: text('temporalProfileWeek'), value: 'week' },
        { label: text('temporalProfileMonth'), value: 'month' },
        { label: text('temporalProfileYear'), value: 'year' },
        { label: text('temporalProfileMultiYear'), value: 'multi-year', title: text('temporalProfileMultiYearTip') },
    ], state.period, period => this._setTemporalProfileOptions(panelId, { period })));
    if (state.period === 'day') {
        section(text('temporalProfileDayGrouping'));
        options.appendChild(segmented([
            { label: text('temporalProfileAllDays'), value: 'all' },
            { label: text('temporalProfileByDayType'), value: 'day-type' },
        ], state.dayGrouping, grouping => this._setTemporalProfileOptions(panelId, { dayGrouping: grouping })));
        if (state.dayGrouping === 'day-type') {
            const weekendSelect = document.createElement('select');
            weekendSelect.className = 'fft-select';
            weekendSelect.setAttribute('aria-label', text('temporalProfileWeekendHandling'));
            [
                ['separate', text('temporalProfileWeekendSeparate')],
                ['combined', text('temporalProfileWeekendCombined')],
            ].forEach(([value, label]) => {
                const option = document.createElement('option');
                option.value = value;
                option.textContent = label;
                weekendSelect.appendChild(option);
            });
            weekendSelect.value = state.combineWeekends ? 'combined' : 'separate';
            weekendSelect.addEventListener('change', () => {
                this._setTemporalProfileOptions(panelId, { combineWeekends: weekendSelect.value === 'combined' });
            });
            options.appendChild(weekendSelect);
            section(text('temporalProfileCategories'));
            const category = key => checkbox(state[key], checked => this._setTemporalProfileOptions(panelId, { [key]: checked }));
            row(text('temporalProfileWorkdays'), category('workdays'));
            if (state.combineWeekends) {
                row(text('temporalProfileWeekends'), category('weekends'));
            } else {
                row(text('temporalProfileSaturdays'), category('saturdays'));
                row(text('temporalProfileSundays'), category('sundays'));
            }
        }
    }

    section(text('temporalProfileResolution'));
    const currentResolution = state.resolutionByPeriod[state.period];
    const presets = resolutionPresetsForPeriod(state.period);
    const dataStep = this._temporalProfileDataStepMinutes(plot);
    const minimumResolution = this._temporalProfileMinimumResolutionMinutes(plot, state.period);
    if (Number.isFinite(dataStep) && dataStep > 0) {
        const stepValue = document.createElement('span');
        stepValue.className = 'hist-option-value';
        stepValue.textContent = resolutionLabel(dataStep);
        row(text('temporalProfileDataStep'), stepValue);
    }
    const select = document.createElement('select');
    select.className = 'fft-select';
    if (state.period === 'multi-year') {
        // There is nothing to choose: one bin per calendar year, averaged over
        // the days inside it. Saying so beats a disabled dropdown.
        const fixed = document.createElement('span');
        fixed.className = 'hist-option-value';
        fixed.textContent = text('temporalProfileResolutionYearly');
        row(text('temporalProfileResolution'), fixed, text('temporalProfileMultiYearTip'));
    } else if (state.period === 'year') {
        const dayOption = document.createElement('option');
        dayOption.value = 'day';
        dayOption.textContent = text('temporalProfileDay');
        dayOption.disabled = resolutionBelowStep(1440, dataStep);
        const monthOption = document.createElement('option');
        monthOption.value = 'month';
        monthOption.textContent = text('temporalProfileMonth');
        select.append(dayOption, monthOption);
        select.value = state.yearResolution;
        select.addEventListener('change', () => {
            this._setTemporalProfileOptions(panelId, { yearResolution: select.value === 'month' ? 'month' : 'day' });
        });
        row(text('temporalProfileResolution'), select);
    } else {
    for (const minutes of presets) {
        const option = document.createElement('option');
        option.value = String(minutes);
        option.textContent = resolutionLabel(minutes);
        option.disabled = resolutionBelowStep(minutes, minimumResolution);
        select.appendChild(option);
    }
    const customOption = document.createElement('option');
    customOption.value = 'custom';
    customOption.textContent = text('temporalProfileCustom');
    select.appendChild(customOption);
    select.value = state.customResolutionByPeriod[state.period]
        ? 'custom'
        : (presets.includes(currentResolution) ? String(currentResolution) : 'custom');
    select.addEventListener('change', () => {
        if (select.value === 'custom') {
            state.customResolutionByPeriod[state.period] = true;
            this._scheduleTemporalProfileRecompute(panelId, { immediate: true });
        } else {
            this._setTemporalProfileOptions(panelId, { resolutionMinutes: Number(select.value) });
        }
        this._renderTemporalProfileOptionsPanel(panelId, plot);
    });
    row(text('temporalProfileResolution'), select);
    if (select.value === 'custom') {
        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'fft-number-input';
        input.min = String(Number.isFinite(minimumResolution) && minimumResolution > 0 ? minimumResolution : 0.000001);
        input.step = 'any';
        input.value = String(currentResolution);
        input.addEventListener('change', () => {
            const number = Number(input.value);
            if (Number.isFinite(number) && number > 0) {
                this._setTemporalProfileOptions(panelId, { resolutionMinutes: number, customResolution: true });
                input.value = String(state.resolutionByPeriod[state.period]);
            }
        });
        row(text('temporalProfileMinutes'), input);
    }
    }

    section(text('temporalProfileDisplay'));
    options.appendChild(segmented([
        { label: text('temporalProfileColumns'), value: 'columns' },
        { label: text('temporalProfileLine'), value: 'line' },
        { label: `±1σ`, value: 'line-band' },
    ], state.renderMode, renderMode => this._setTemporalProfileOptions(panelId, { renderMode })));
    if (state.renderMode === 'columns') {
        row(text('temporalProfileSideBySide'), checkbox(state.groupedBars, checked => {
            this._setTemporalProfileOptions(panelId, { groupedBars: checked });
        }));
    }
    // The label names the period the checkbox actually discards. Multi-year
    // aggregates days, so what it drops is a day, not a year.
    const discardKey = state.period === 'day' || state.period === 'multi-year' ? 'temporalProfileDiscardDay'
        : state.period === 'week' ? 'temporalProfileDiscardWeek'
            : state.period === 'month' ? 'temporalProfileDiscardMonth'
                : 'temporalProfileDiscardYear';
    row(text(discardKey), checkbox(state.discardIncomplete, checked => {
        this._setTemporalProfileOptions(panelId, { discardIncomplete: checked });
    }), text('temporalProfileDiscardTip'));

    section(text('temporalProfileSummary'));
    appendCopyButton(options.lastElementChild, () => blockText(summary));
    const summary = document.createElement('div');
    summary.className = 'hist-summary temporal-profile-summary';
    options.appendChild(summary);
    this._syncTemporalProfileSummary(plot);
    const controlsDisabled = !this._temporalProfileHasCalendarTrace(plot);
    options.classList.toggle('temporal-profile-controls-disabled', controlsDisabled);
    options.setAttribute('aria-disabled', String(controlsDisabled));
    if (controlsDisabled) {
        options.querySelectorAll('button, input, select').forEach(control => { control.disabled = true; });
    }
    this._syncTemporalProfileMessage(plot);
};

proto._syncTemporalProfileOptionsPanel = function(plot) {
    const options = this._temporalProfileOptionsPanel(plot);
    if (!options) return;
    const [lo, hi] = this._activeTemporalProfileRange(plot);
    this._syncAnalysisRangeSection(options, {
        prefix: 'profile',
        rangeFull: this._ensureTemporalProfileState(plot).rangeFull,
        lo,
        hi,
        domain: this._temporalProfileDomain(plot),
        calendar: true,
    });
};

proto._syncTemporalProfileSummary = function(plot) {
    const box = this._temporalProfileOptionsPanel(plot)?.querySelector('.temporal-profile-summary');
    if (!box) return;
    const state = this._ensureTemporalProfileState(plot);
    const rows = [];
    for (const model of plot._temporalProfileModels || []) {
        if (!this._isVisible(model.trace)) continue;
        const categories = model.result.categories.filter(category => this._temporalProfileCategoryEnabled(state, category.id));
        for (const category of categories) {
            const expectedBins = category.bins.filter(bin => bin.nExpectedPeriods > 0);
            const coverages = expectedBins.map(bin => bin.coverage).filter(Number.isFinite);
            const minimumCoverage = coverages.length ? Math.min(...coverages) : null;
            const incompleteBins = expectedBins.filter(bin => (bin.coverage != null && bin.coverage < 1) || bin.nInvalidSamples || bin.nGapPeriods).length;
            const label = profileCategoryLabel(category.id);
            const title = label ? `${model.name} · ${label}` : model.name;
            const parts = [
                `${category.included}/${category.total} ${text('temporalProfilePeriods')}`,
                `${category.discarded} ${text('temporalProfileDiscarded')}`,
                `${category.partial} ${text('temporalProfilePartial')}`,
            ];
            if (minimumCoverage != null) parts.push(`${text('temporalProfileCoverage')}: ${(minimumCoverage * 100).toFixed(1)}% · ${incompleteBins} bins`);
            rows.push(`<div class="hist-summary-row"><strong>${escapeHtml(title)}</strong><br>${parts.join(' · ')}</div>`);
        }
    }
    box.innerHTML = rows.join('');
};

}
