import i18n from '../../i18n/index.js';
import { getCalendarDateTickFormat } from '../plotly-locale.js';
import { visualPairForRange } from '../../compute/kernels/resample.js';
import { hoverAxisResolution, hoverNumberFormat } from '../../utils/hover-precision.js';
import { HOVER_READOUT_TOKEN } from '../../utils/hover-readout.js';
import { distinguishingParameterNames, runParameterLabel } from '../../utils/run-parameters.js';
import { countDistinctPositions, sampleMarkersVisible, SAMPLE_POSITION_SCAN_LIMIT } from '../../utils/sample-markers.js';
import { quoteIdent, rowIndexWindow } from '../../data/lazy-tool-sql.js';

const DEFAULT_GENERATED_TIME_ORIGIN = '2026-01-01T00:00:00';

// How long an analysis may block the UI thread before its range is cut down to
// an initial fast preview.
const ANALYSIS_AUTO_LIMIT_BUDGET_MS = 5000;

// Shortening the analysed range without moving the view leaves the selection
// drawn a few pixels wide: on a ten-minute signal the automatic 5.9 s block
// came out 5.9 px across a 596 px axis. Both green edges then sit inside the
// same 12 px grab tolerance (histogram-methods.js), so neither can be picked
// up and dragging starts a new selection instead — the range control becomes
// unusable at exactly the moment the app decides the range for the user.
//
// So the view follows the range. The padding sets how much context stays
// around the selection; at 4x the selection occupies a quarter of the axis,
// which on any real panel width is far above the minimum below.
const ANALYSIS_FOCUS_PADDING = 4;
// A selection narrower than this many pixels is not draggable. Four times the
// 12 px edge tolerance, so the two edges are separated by two clear tolerance
// windows with room to spare.
const ANALYSIS_MIN_SELECTION_PX = 48;

// Plotly picks a date axis' tick step (dtick, in ms) from the visible span, so
// the format follows it: below a minute between ticks the labels need their
// seconds, below a second their fraction — or every tick reads the same
// "08:00". A step of a minute or more matches no stop and keeps `tickformat`.
const CALENDAR_SUBMINUTE_TICK_STOPS = [
    { dtickrange: [null, 0.9999], fraction: '.%6f' },
    { dtickrange: [1, 9.9999], fraction: '.%3f' },
    { dtickrange: [10, 99.9999], fraction: '.%2f' },
    { dtickrange: [100, 999.9999], fraction: '.%1f' },
    { dtickrange: [1000, 59999.9999], fraction: '' },
];

export function getCalendarTimeFormats(mode = '24h', language = 'en') {
    const useAmPm = mode === 'ampm' || mode === 'calendar-ampm';
    const tickformat = useAmPm ? '%-I:%M %p' : '%H:%M';
    const hoverformat = useAmPm ? '%-I:%M:%S %p' : '%H:%M:%S';
    const dateLine = `\n${getCalendarDateTickFormat(language)}`;
    return {
        tickformat,
        // Plotly treats the text after \n as a secondary date label, keeping
        // the day visible when it changes without making locale the clock source.
        tickformatWithDate: `${tickformat}${dateLine}`,
        tickformatstops: CALENDAR_SUBMINUTE_TICK_STOPS.map(({ dtickrange, fraction }) => ({
            dtickrange: [...dtickrange],
            value: `${useAmPm ? `%-I:%M:%S${fraction} %p` : `%H:%M:%S${fraction}`}${dateLine}`,
        })),
        hoverformat,
        traceHoverformat: `%Y-%m-%d ${hoverformat}`,
    };
}

function finiteAxisExtent(input) {
    let min = Infinity;
    let max = -Infinity;
    const visit = (value) => {
        const isIterableView = ArrayBuffer.isView(value)
            && typeof value?.[Symbol.iterator] === 'function';
        if (Array.isArray(value) || isIterableView) {
            for (const item of value) visit(item);
            return;
        }
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return;
        if (numeric < min) min = numeric;
        if (numeric > max) max = numeric;
    };
    visit(input ?? []);
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

function parseGeneratedTimeOriginMs(value) {
    const raw = String(value || '').trim();
    const text = (raw || DEFAULT_GENERATED_TIME_ORIGIN).replace(' ', 'T');
    const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return Date.UTC(2026, 0, 1, 0, 0, 0);
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);
    const ms = Date.UTC(year, month - 1, day, hour, minute, second);
    const d = new Date(ms);
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day
        || d.getUTCHours() !== hour || d.getUTCMinutes() !== minute || d.getUTCSeconds() !== second) {
        return Date.UTC(2026, 0, 1, 0, 0, 0);
    }
    return ms;
}

export function expandedAxisRangeForExtent(currentRange, extent, padding = 0.05) {
    if (!Array.isArray(currentRange) || currentRange.length < 2 || !extent) return null;
    const first = Number(currentRange[0]);
    const second = Number(currentRange[1]);
    const extentMin = Number(extent.min);
    const extentMax = Number(extent.max);
    if (![first, second, extentMin, extentMax].every(Number.isFinite)) return null;
    const reversed = first > second;
    const currentMin = Math.min(first, second);
    const currentMax = Math.max(first, second);
    if (extentMin >= currentMin && extentMax <= currentMax) return null;
    const unionMin = Math.min(currentMin, extentMin);
    const unionMax = Math.max(currentMax, extentMax);
    const pad = Math.max((unionMax - unionMin) * Math.max(0, Number(padding) || 0), 1e-9);
    const nextMin = extentMin < currentMin ? extentMin - pad : currentMin;
    const nextMax = extentMax > currentMax ? extentMax + pad : currentMax;
    return reversed ? [nextMax, nextMin] : [nextMin, nextMax];
}

export function installPlotDataMethods(TargetClass) {
    const proto = TargetClass.prototype;
    const PlotManager = TargetClass;

    if (!proto._variableLabel) {
        proto._variableLabel = function(varName, fileId = this.activeFileId) {
            if (!varName) return '';
            const d = fileId ? this.files.get(fileId)?.data : null;
            const v = d?.variables?.[varName];
            return v?.displayName || varName;
        };
    }

    // The unit a variable's description carries ("[V]"), '' when it has none.
    proto._variableUnit = function(fileId, varName) {
        const description = this.files.get(fileId)?.data?.variables?.[varName]?.description;
        return description ? this._extractUnit(description) : '';
    };

    if (!proto._phaseTraceName) {
        proto._phaseTraceName = function(plot, pt) {
            const label = plot.mode === 'phase3d'
                ? `${this._variableLabel(pt.x, pt.fileId)} / ${this._variableLabel(pt.y, pt.fileId)} / ${this._variableLabel(pt.z, pt.fileId)}`
                : `${this._variableLabel(pt.x, pt.fileId)} vs ${this._variableLabel(pt.y, pt.fileId)}`;
            return this._traceName(label, pt.fileId);
        };
    }

proto._normalizeFileTransform = function(transform = null) {
    const t = transform || {};
    const finiteOrZero = (value) => {
        const n = Number(value);
        return Number.isFinite(n) ? n : 0;
    };
    const valueOrNull = (value) => {
        if (value === '' || value === null || value === undefined) return null;
        return value;
    };
    const mode = (() => {
        if (t.timeDisplayMode === 'calendar') return 'calendar';
        if (t.timeDisplayMode === 'elapsedDateTime' || t.timeDisplayMode === 'elapsedDatetime') return 'elapsedDateTime';
        if (t.timeDisplayMode === 'elapsedSeconds' || t.timeDisplayMode === 'elapsed') return 'elapsedSeconds';
        if (t.timeDisplayMode === 'index') return 'index';
        return null;
    })();
    return {
        timeDisplayMode: mode,
        calendarTimeFormat: t.calendarTimeFormat === 'ampm'
            ? 'ampm'
            : (t.calendarTimeFormat === '24h' ? '24h' : null),
        timeShift: t.timeShift === '' || t.timeShift === null || t.timeShift === undefined ? 0 : t.timeShift,
        timeStepMode: ['index', 'seconds', '1minute', '10minutes', '15minutes', '30minutes', '1hour', '1day', 'custom'].includes(t.timeStepMode) ? t.timeStepMode : null,
        customTimeStep: t.customTimeStep === null || t.customTimeStep === undefined ? '' : String(t.customTimeStep),
        timeStepOriginMode: ['elapsed', 'elapsed-seconds', 'calendar'].includes(t.timeStepOriginMode) ? t.timeStepOriginMode : null,
        timeStepOriginDate: t.timeStepOriginDate === null || t.timeStepOriginDate === undefined ? '' : String(t.timeStepOriginDate),
        numericTimeDisplay: ['seconds', 'duration', 'calendar'].includes(t.numericTimeDisplay) ? t.numericTimeDisplay : null,
        gain: (() => {
            const n = Number(t.gain);
            return Number.isFinite(n) ? n : 1;
        })(),
        yOffset: finiteOrZero(t.yOffset),
        cropStart: valueOrNull(t.cropStart),
        cropEnd: valueOrNull(t.cropEnd),
    };
};

proto._isFileTransformActive = function(transform) {
    const t = this._normalizeFileTransform(transform);
    return t.timeDisplayMode !== null || t.calendarTimeFormat !== null || t.timeShift !== 0 || t.timeStepMode !== null || t.customTimeStep !== '' || t.timeStepOriginMode !== null || (t.timeStepOriginMode === 'calendar' && t.timeStepOriginDate !== '') || t.numericTimeDisplay !== null || t.gain !== 1 || t.yOffset !== 0 || t.cropStart !== null || t.cropEnd !== null;
};

proto._fileTransform = function(fileId) {
    return this._normalizeFileTransform(this.files.get(fileId)?.transform);
};

proto._transformCache = function(fileId) {
    const entry = this.files.get(fileId);
    if (!entry) return null;
    if (!entry._transformCache) entry._transformCache = { indexData: null, series: new Map() };
    return entry._transformCache;
};

proto._timeKind = function(fileId) {
    return this._timeAxisModel(fileId).legacyKind;
};

proto._isGeneratedIndexTime = function(fileId, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    const transformMode = this._fileTransform(fileId).timeDisplayMode;
    if (transformMode === 'index') return true;
    if (t?.timeSourceStrategy === 'index-column') return false;
    if (t?.timeSourceStrategy === 'generated-index') return true;
    if (t?.timeKind === 'datetime' && transformMode) return false;
    return t?.timeKind === 'index'
        || (t?.timeKind === 'datetime' && t?.timeDisplayMode === 'index');
};

proto._isGeneratedDurationTime = function(fileId, timeVar = null) {
    // The "Seconds (numeric)" show-as (originMode 'elapsed-seconds') is a stepped
    // index too, but is rendered as a plain linear number of seconds rather than
    // hh:mm:ss, so it is deliberately excluded from the duration path here — this
    // one exclusion turns off duration formatting everywhere that gates on it.
    return this._isGeneratedIndexTime(fileId, timeVar)
        && this._indexTimeStepMode(fileId) !== 'index'
        && this._fileTransform(fileId).timeStepOriginMode !== 'elapsed-seconds';
};

proto._isGeneratedFromDetectedTime = function(fileId, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    const transform = this._fileTransform(fileId);
    return this._isGeneratedIndexTime(fileId, t)
        && t?.timeKind === 'datetime'
        && (transform.timeDisplayMode === 'index'
            || (!transform.timeDisplayMode && t?.timeDisplayMode === 'index'));
};

proto._isGeneratedCalendarTime = function(fileId, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    const stepSeconds = this._indexTimeStepSeconds(fileId);
    return this._isGeneratedDurationTime(fileId, t)
        && Number.isFinite(stepSeconds)
        && stepSeconds > 0
        && this._fileTransform(fileId).timeStepOriginMode === 'calendar';
};

// A generated (reindexed) axis stepped by a real Δt, but shown as a plain linear
// number of seconds (row × Δt) rather than hh:mm:ss — the value-preserving
// "Seconds (numeric)" show-as, and the native format of a .mat time vector.
proto._isGeneratedSecondsTime = function(fileId, timeVar = null) {
    return this._isGeneratedIndexTime(fileId, timeVar)
        && this._indexTimeStepMode(fileId) !== 'index'
        && this._fileTransform(fileId).timeStepOriginMode === 'elapsed-seconds';
};

// A real numeric time vector shown as a duration (hh:mm:ss) instead of a plain
// number of seconds. Value-preserving: the axis just formats the same seconds.
proto._isNumericDurationAxis = function(fileId, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    if (this._isGeneratedIndexTime(fileId, t) || t?.timeKind === 'datetime') return false;
    return this._fileTransform(fileId).numericTimeDisplay === 'duration';
};

// A real numeric (seconds) time vector the user promoted to an absolute calendar
// by assigning an origin date D: absolute time = D + rawSeconds·1000. Unlike the
// reindex→Calendar path (row×Δt from D), this preserves the file's own seconds.
proto._isNumericCalendarAxis = function(fileId, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    if (this._isGeneratedIndexTime(fileId, t) || t?.timeKind === 'datetime') return false;
    return this._fileTransform(fileId).numericTimeDisplay === 'calendar';
};

proto._isHighResolutionGeneratedCalendarTime = function(fileId, timeVar = null) {
    return this._isGeneratedCalendarTime(fileId, timeVar)
        && this._indexTimeStepSeconds(fileId) < 0.001;
};

proto._indexTimeStepMode = function(fileId) {
    const transform = this._fileTransform(fileId);
    const timeVar = this._getTimeVar(fileId);
    if (timeVar?.timeKind === 'datetime'
        && transform.timeDisplayMode
        && transform.timeDisplayMode !== 'index') {
        return null;
    }
    if (transform.timeDisplayMode !== 'index'
        && timeVar?.timeKind !== 'index'
        && !(timeVar?.timeKind === 'datetime' && timeVar?.timeDisplayMode === 'index')) {
        return null;
    }
    return transform.timeStepMode || timeVar.timeStepMode || 'index';
};

proto._indexTimeStepSeconds = function(fileId) {
    const mode = this._indexTimeStepMode(fileId);
    if (mode === 'seconds') return 1;
    if (mode === '1minute') return 60;
    if (mode === '10minutes') return 600;
    if (mode === '15minutes') return 900;
    if (mode === '30minutes') return 1800;
    if (mode === '1hour') return 3600;
    if (mode === '1day') return 86400;
    if (mode === 'custom') {
        const seconds = this._parseDurationMs(this._fileTransform(fileId).customTimeStep) / 1000;
        return Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
    }
    return 1;
};

proto._indexTimeStepLabel = function(fileId) {
    const mode = this._indexTimeStepMode(fileId);
    if (mode === 'index') return 'index';
    if (mode === 'seconds') return '1 s';
    if (mode === '1minute') return '1 min';
    if (mode === '10minutes') return '10 min';
    if (mode === '15minutes') return '15 min';
    if (mode === '30minutes') return '30 min';
    if (mode === '1hour') return '1 h';
    if (mode === '1day') return '1 d';
    if (mode === 'custom') {
        const raw = String(this._fileTransform(fileId).customTimeStep || '').trim();
        return raw || 'custom';
    }
    return '1 s';
};

proto._timeDisplayMode = function(fileId) {
    return this._timeAxisModel(fileId).legacyDisplayMode;
};

proto._timeDisplayModeForVar = function(fileId, timeVar = null) {
    if (this._isGeneratedIndexTime(fileId, timeVar)) return this._isGeneratedCalendarTime(fileId, timeVar) ? 'calendar' : 'index';
    if (timeVar?.timeKind !== 'datetime') return this._isNumericCalendarAxis(fileId, timeVar) ? 'calendar' : 'numeric';
    const transform = this._fileTransform(fileId);
    return transform.timeDisplayMode || timeVar.timeDisplayMode || 'calendar';
};

// ── Canonical time-axis model (single source of truth) ──────────────────────
// Computed directly from the raw primitives (the abscissa variable, the file
// transform, and the generated-index/-calendar detectors) WITHOUT calling
// _timeKind / _timeDisplayMode / _timeUnitLabel — those are now thin wrappers
// over this function (`legacyKind` / `legacyDisplayMode` / `unit`). It reduces
// every axis to {semantic, storageEncoding, display, unit}. The NEW canonical
// fields (semantic, renderSignature) are not yet consumed by the overlay guard
// or transform menu; see docs/time-axis-unification-design.md (v4).
proto._timeAxisModel = function(fileId) {
    const timeVar = this._getTimeVar(fileId);
    const transform = this._fileTransform(fileId);
    const isGeneratedIndex = this._isGeneratedIndexTime(fileId, timeVar);
    const isGeneratedCalendar = this._isGeneratedCalendarTime(fileId, timeVar);
    const indexStepMode = this._indexTimeStepMode(fileId);
    const highResGeneratedCalendar = this._isHighResolutionGeneratedCalendarTime(fileId, timeVar);
    const isGeneratedSeconds = isGeneratedIndex && indexStepMode !== 'index' && transform.timeStepOriginMode === 'elapsed-seconds';
    // A real numeric time vector (its own seconds) that the user chose to show as a
    // duration (hh:mm:ss) instead of a plain number — value-preserving, no /1000.
    const isNumericDuration = !isGeneratedIndex && timeVar?.timeKind !== 'datetime' && transform.numericTimeDisplay === 'duration';
    // The same numeric seconds promoted to an ABSOLUTE calendar via an origin date
    // (value-preserving: epoch-ms = originMs + rawSeconds·1000).
    const isNumericCalendar = !isGeneratedIndex && timeVar?.timeKind !== 'datetime' && transform.numericTimeDisplay === 'calendar';

    // Legacy time kind (inlined from the former _timeKind).
    const kind = (isGeneratedCalendar || timeVar?.timeKind === 'datetime' || isNumericCalendar) ? 'datetime' : 'numeric';

    // Legacy display mode (inlined from the former _timeDisplayMode).
    let displayMode;
    if (isGeneratedIndex) displayMode = isGeneratedCalendar ? 'calendar' : 'index';
    else if (timeVar?.timeKind !== 'datetime') displayMode = isNumericCalendar ? 'calendar' : 'numeric';
    else displayMode = transform.timeDisplayMode || timeVar.timeDisplayMode || 'calendar';

    // Axis unit label (inlined from the former _timeUnitLabel, using local state).
    let unit;
    if (isGeneratedCalendar) unit = 'datetime';
    else if (isGeneratedIndex) unit = indexStepMode === 'index' ? 'index' : (isGeneratedSeconds ? 's' : 'duration');
    else if (displayMode === 'calendar') unit = 'datetime';
    else if (displayMode === 'elapsedDateTime') unit = 'duration';
    else if (displayMode === 'elapsedSeconds') unit = 's';
    else if (isNumericDuration) unit = 'duration';
    else unit = timeVar ? this._extractUnit(timeVar.description) : 's';

    let semantic;
    let storageEncoding;
    if (isGeneratedCalendar) {
        semantic = 'absolute'; storageEncoding = 'row-count';
    } else if (isGeneratedIndex) {
        // A generated index is row-driven (stored values discarded). A PURE index
        // (0,1,2…) is a count axis; a stepped index (row × Δt) is elapsed seconds
        // shown as seconds/duration. Checked before the datetime case.
        semantic = indexStepMode === 'index' ? 'count' : 'elapsed';
        storageEncoding = 'row-count';
    } else if (kind === 'datetime') {
        semantic = 'absolute'; storageEncoding = 'epoch-ms';
    } else {
        // Product decision ("float time = seconds"): a numeric time axis is taken
        // as elapsed seconds, so it shares a render signature with a datetime shown
        // as Elapsed (seconds) and the two can overlay. (Diverges from the v4 doc's
        // conservative 'unknown'; a Unix-epoch/coordinate column would need an
        // explicit interpretation override to opt out — a follow-up.)
        semantic = 'elapsed'; storageEncoding = 'raw-number';
    }

    // Canonical display reflects the RENDERED axis (so overlay compatibility is
    // correct): a stepped generated index shows seconds/duration (both are
    // elapsed-seconds); only a PURE index (0,1,2…) is a count axis.
    let display;
    if (isGeneratedCalendar) display = 'calendar';
    else if (isGeneratedIndex) display = indexStepMode === 'index' ? 'index' : (isGeneratedSeconds ? 'seconds' : 'duration');
    else if (isNumericDuration) display = 'duration';
    else display = ({ calendar: 'calendar', elapsedDateTime: 'duration', elapsedSeconds: 'seconds', numeric: 'seconds' })[displayMode] || 'seconds';

    return {
        semantic,
        storageEncoding,
        display,
        unit,
        calendarId: semantic === 'absolute' ? 'gregorian' : 'none',
        indexStepMode,
        highResGeneratedCalendar,
        // Legacy shadow — consumed by the _timeKind/_timeDisplayMode wrappers.
        legacyKind: kind,
        legacyDisplayMode: displayMode,
    };
};

// FFT/analysis-mode time classifier ('index' | 'datetime' | 'numeric'), expressed
// through the canonical model. This is the single implementation that _fftTimeKind
// delegates to; it reproduces the original fft-methods.js logic exactly (proven by
// scripts/test-time-axis-readers.mjs), so analysis-mode gating is unchanged.
proto._canonicalFftKind = function(fileId) {
    const model = this._timeAxisModel(fileId);
    if (model.storageEncoding === 'row-count' && model.indexStepMode === 'index') return 'index';
    if (model.display === 'calendar' && !model.highResGeneratedCalendar) return 'datetime';
    return 'numeric';
};

// Coordinate-sharing signature: two traces can share one Plotly x-axis iff their
// renderSignature is identical. `raw` compares by unit token (unitless = ''), so
// two generic-numeric axes with the same unit stay overlay-compatible (v4 §4.1).
proto._renderSignature = function(fileId) {
    const model = this._timeAxisModel(fileId);
    switch (model.display) {
        case 'calendar': return 'date';
        case 'duration':
        case 'seconds':  return 'linear:elapsed-seconds';
        case 'index':    return 'linear:count';
        default:         return `linear:raw:${model.unit || ''}`;
    }
};

// Per-operation capability predicates, independent of renderSignature (v4 §4.2).
// Sampling-based capabilities (monotonic/uniform/Hz) are added in later phases.
proto._operationCapabilities = function(fileId) {
    const model = this._timeAxisModel(fileId);
    const hasGregorianCalendar = model.semantic === 'absolute' && model.calendarId === 'gregorian';
    const hasElapsed = model.semantic === 'absolute' || model.semantic === 'elapsed';
    const hasPhysicalTimeUnit = hasElapsed;
    // Sampling shape (design §4.2, Phase-4 mode contracts). Computed from the
    // transformed time vector; FFT needs monotonic+uniform, and Hz additionally
    // needs a physical unit. null = unknown (a lazy reservoir-sampled overview has
    // no truthful spacing, so we do NOT claim uniformity for it).
    const { isMonotonic, isUniform } = this._timeSamplingRegularity(fileId);
    const supportsFrequencyHz = hasPhysicalTimeUnit && isMonotonic === true && isUniform === true;
    return { hasGregorianCalendar, hasElapsed, hasPhysicalTimeUnit, isMonotonic, isUniform, supportsFrequencyHz };
};

// Monotonicity + uniformity of the (transformed) time vector. Returns booleans,
// or null when there is no truthful series to measure (a lazy overview sample,
// or fewer than 3 points). Uniform = every positive step is within 0.1% of the
// median step; monotonic = every step is strictly positive.
proto._timeSamplingRegularity = function(fileId) {
    const truthful = typeof this._hasTruthfulGapSeries === 'function'
        ? this._hasTruthfulGapSeries(fileId)
        : true;
    if (!truthful) return { isMonotonic: null, isUniform: null };
    const times = this._getTransformedTimeData(fileId);
    const n = times?.length || 0;
    if (n < 3) return { isMonotonic: n >= 2 ? times[1] > times[0] : null, isUniform: null };
    let monotonic = true;
    const deltas = [];
    for (let i = 1; i < n; i++) {
        const dt = times[i] - times[i - 1];
        if (!(dt > 0)) monotonic = false;
        if (Number.isFinite(dt) && dt > 0) deltas.push(dt);
    }
    if (deltas.length < 2) return { isMonotonic: monotonic, isUniform: null };
    deltas.sort((a, b) => a - b);
    const mid = deltas.length >> 1;
    const medianDt = deltas.length % 2 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
    const tol = Math.abs(medianDt) * 1e-3;
    const isUniform = monotonic && (deltas[deltas.length - 1] - deltas[0]) <= tol;
    return { isMonotonic: monotonic, isUniform };
};

// Panel-level time-axis resolution. Given the fileIds of a panel's visible time
// traces, decide the single axis the panel must render. Pure and order-
// independent (works on the SET of trace signatures/displays, never their
// insertion order). Wired into the renderers (_buildTimeLayout / _buildTimeTrace
// / _buildPhase3DLayout / _timeAxisTitleForVar) so duration-vs-seconds is a panel
// consensus; the overlay guard itself compares _renderSignature directly.
// See docs/time-axis-unification-design.md (v4 §5).
proto._resolvePanelTimeAxis = function(fileIds = []) {
    const ids = (fileIds || []).filter(Boolean);
    const base = { alignmentPolicy: 'per-series-zero', referenceOriginMs: null };
    if (!ids.length) {
        return { compatible: true, effectiveDisplay: null, effectiveUnit: null, ...base };
    }
    const signatures = new Set(ids.map(id => this._renderSignature(id)));
    if (signatures.size !== 1) {
        return { compatible: false, effectiveDisplay: null, effectiveUnit: null, ...base };
    }
    const signature = [...signatures][0];
    if (signature === 'date') {
        return { compatible: true, effectiveDisplay: 'calendar', effectiveUnit: null, ...base };
    }
    if (signature === 'linear:elapsed-seconds') {
        // duration only if EVERY trace prefers duration; any seconds ⇒ seconds
        // (plain linear, negative-safe, scientific default). Order-independent.
        const allDuration = ids.every(id => this._timeAxisModel(id).display === 'duration');
        return { compatible: true, effectiveDisplay: allDuration ? 'duration' : 'seconds', effectiveUnit: 's', ...base };
    }
    if (signature === 'linear:count') {
        return { compatible: true, effectiveDisplay: 'index', effectiveUnit: 'count', ...base };
    }
    // linear:raw:<unit> — identical unit across traces is guaranteed by the single signature.
    return { compatible: true, effectiveDisplay: 'raw', effectiveUnit: this._timeAxisModel(ids[0]).unit, ...base };
};

proto._calendarTimeFormat = function(fileId, timeVar = null) {
    const transform = this._fileTransform(fileId);
    return transform.calendarTimeFormat || timeVar?.calendarTimeFormat || '24h';
};

proto._calendarTimeFormats = function(fileId, timeVar = null) {
    return getCalendarTimeFormats(this._calendarTimeFormat(fileId, timeVar), this.language);
};

proto._calendarTickFormat = function(fileId, timeVar = null) {
    return this._calendarTimeFormats(fileId, timeVar).traceHoverformat;
};

proto._calendarAxisConfig = function(fileId, timeVar = null, rangeOrValues = null) {
    if (this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)) {
        return this._highResolutionCalendarAxisConfig(fileId, timeVar, rangeOrValues);
    }
    const formats = this._calendarTimeFormats(fileId, timeVar);
    return {
        type: 'date',
        tickformat: formats.tickformatWithDate,
        tickformatstops: formats.tickformatstops,
        hoverformat: formats.hoverformat,
    };
};

proto._timeAxisRelayoutUpdate = function(axisConfig = {}, axisPath = 'xaxis') {
    const update = {};
    for (const key of ['type', 'tickmode', 'tickvals', 'ticktext', 'tickformat', 'tickformatstops', 'hoverformat']) {
        if (axisConfig[key] !== undefined) update[`${axisPath}.${key}`] = axisConfig[key];
    }
    return update;
};

proto._isCalendarTime = function(fileId) {
    return this._timeDisplayMode(fileId) === 'calendar';
};

proto._isCalendarTimeForVar = function(fileId, timeVar = null) {
    return this._timeDisplayModeForVar(fileId, timeVar) === 'calendar';
};

proto._timeOriginMsForVar = function(fileId, timeVar = null) {
    const entry = this.files.get(fileId);
    const t = timeVar || this._getTimeVar(fileId);
    const transform = this._fileTransform(fileId);
    if (this._isGeneratedDurationTime(fileId, t) && transform.timeStepOriginMode === 'calendar') {
        return parseGeneratedTimeOriginMs(transform.timeStepOriginDate);
    }
    // Numeric axis promoted to a calendar shares the reindex origin-date field.
    if (this._isNumericCalendarAxis(fileId, t)) {
        return parseGeneratedTimeOriginMs(transform.timeStepOriginDate);
    }
    const candidates = [
        t?.timeOriginMs,
        entry?.data?.metadata?.timeOriginMs,
        entry?.data?.metadata?.timeStart,
        t?.data?.[0],
    ];
    for (const candidate of candidates) {
        const value = Number(candidate);
        if (Number.isFinite(value)) return value;
    }
    return 0;
};

proto._timeOriginMs = function(fileId) {
    return this._timeOriginMsForVar(fileId);
};

proto._timeDisplayValue = function(fileId, rawTime) {
    if (this._isElapsedTime(fileId)) {
        return (rawTime - this._timeOriginMs(fileId)) / 1000;
    }
    return rawTime;
};

proto._timeDisplayValueForVar = function(fileId, rawTime, timeVar = null) {
    return this._timeDisplayMapperForVar(fileId, timeVar)(rawTime);
};

// _timeDisplayValueForVar as a function of the raw time alone, with every
// decision about the file's axis taken once. A loop over millions of rows read
// from a lazy file (_transformFetchedPhaseTrajectory) asked those questions
// again for each row, and the asking cost more than the arithmetic: about half
// a microsecond a row, seconds of main thread for a large lazy FFT (#174). The
// arithmetic is the same expressions in the same order, so a row maps to the
// same number either way.
proto._timeDisplayMapperForVar = function(fileId, timeVar = null) {
    if (this._isGeneratedIndexTime(fileId, timeVar)) {
        return this._generatedIndexDisplayMapper(fileId, timeVar);
    }
    if (this._isNumericCalendarAxis(fileId, timeVar)) {
        // Value-preserving promotion: the raw value is seconds from the origin.
        const originMs = this._timeOriginMsForVar(fileId, timeVar);
        return rawTime => originMs + Number(rawTime) * 1000;
    }
    if (this._isElapsedTimeForVar(fileId, timeVar)) {
        const originMs = this._timeOriginMsForVar(fileId, timeVar);
        return rawTime => (rawTime - originMs) / 1000;
    }
    return rawTime => rawTime;
};

proto._generatedIndexDisplayTime = function(fileId, rowIndex, timeVar = null) {
    return this._generatedIndexDisplayMapper(fileId, timeVar)(rowIndex);
};

// _generatedIndexDisplayTime with its decisions taken once (see
// _timeDisplayMapperForVar).
proto._generatedIndexDisplayMapper = function(fileId, timeVar = null) {
    const mode = this._indexTimeStepMode(fileId);
    if (mode !== 'index' && this._isGeneratedCalendarTime(fileId, timeVar)) {
        const step = this._indexTimeStepSeconds(fileId);
        if (this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)) {
            return (rowIndex) => {
                const row = Number(rowIndex);
                return Number.isFinite(row) ? row * step : NaN;
            };
        }
        const originMs = this._timeOriginMsForVar(fileId, timeVar);
        return (rowIndex) => {
            const row = Number(rowIndex);
            return Number.isFinite(row) ? originMs + row * step * 1000 : NaN;
        };
    }
    if (mode === 'index') {
        return (rowIndex) => {
            const row = Number(rowIndex);
            return Number.isFinite(row) ? row : NaN;
        };
    }
    const step = this._indexTimeStepSeconds(fileId);
    return (rowIndex) => {
        const row = Number(rowIndex);
        return Number.isFinite(row) ? row * step : NaN;
    };
};

// The calendar axis of a lazy file as the panel shows it, in epoch ms, as SQL
// over the file's rows: what the exact calendar analyses (heatmap, temporal
// profile) bucket by in DuckDB instead of reading the rows. Mirrors
// _timeDisplayValueForVar, operation for operation, for the axes shown as a
// calendar: a datetime column shown as calendar dates; a generated axis stepped
// from an origin date (origin + row × Δt; the row a window over the file's rows,
// numbered as streamColumns numbers them); a numeric axis promoted to a
// calendar (origin + seconds × 1000). Returns { sql, windows } — the windows
// the SQL reads, for the query's FROM — or null when the axis is not shown as a
// calendar (a plain index, elapsed time, numeric seconds).
proto._lazyCalendarTimeSql = function(fileId) {
    const data = this.files.get(fileId)?.data;
    const source = data?._duckdb?.source;
    if (!source) return null;
    const literal = (value) => `(${String(Number(value))})::DOUBLE`;
    const timeVar = this._getTimeVar(fileId);
    if (this._isGeneratedIndexTime(fileId, timeVar)) {
        if (!this._isGeneratedCalendarTime(fileId, timeVar)) return null;
        const row = rowIndexWindow();
        const step = this._indexTimeStepSeconds(fileId);
        // _generatedIndexDisplayTime: row × Δt in seconds when the step is
        // below a millisecond, otherwise the origin plus row × Δt × 1000.
        const sql = this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)
            ? `(${quoteIdent(row.column)} * ${literal(step)})`
            : `(${literal(this._timeOriginMsForVar(fileId, timeVar))} + ((${quoteIdent(row.column)} * ${literal(step)}) * 1000))`;
        return { sql, windows: [row] };
    }
    const raw = source.timeValueSql?.(data);
    if (!raw) return null;
    if (this._isNumericCalendarAxis(fileId, timeVar)) {
        return { sql: `(${literal(this._timeOriginMsForVar(fileId, timeVar))} + (${raw}) * 1000)`, windows: [] };
    }
    if (timeVar?.timeKind !== 'datetime' || this._timeDisplayModeForVar(fileId, timeVar) !== 'calendar') return null;
    return { sql: raw, windows: [] };
};

// The time extent of a lazy file as the panel shows it, transformed as its
// rows are (_transformFetchedPhaseTrajectory on the first and last row): the
// overview in memory is a sample of the rows and may not reach the ends the
// file does, and on an axis generated from the row number its positions are
// not the file's. Null when it cannot be told (a generated axis with no row
// count). What the histogram, heatmap and temporal profile take as the domain
// of a lazy trace.
proto._lazyTimeExtent = function(fileId) {
    const data = this.files.get(fileId)?.data;
    const meta = data?._duckdb;
    if (!meta) return null;
    const start = Number(data.metadata?.timeStart);
    const end = Number(data.metadata?.timeEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    const rows = Number(meta.totalRows);
    const rowIndex = Float64Array.from([0, Number.isFinite(rows) && rows > 0 ? rows - 1 : NaN]);
    const transformed = this._transformFetchedPhaseTrajectory(fileId, Float64Array.from([start, end]), rowIndex, new Map(), []);
    return transformed.time.length ? transformed.time : null;
};

// The same ends over every row of the file, also with a crop: a crop leaves
// the file's first and last rows out, and _lazyTimeExtent then has nothing to
// say. The first and last time inside the crop are read from the file and
// transformed as its rows are. An empty array when no row is inside the crop.
proto._lazyTimeExtentExact = async function(fileId, { signal = null } = {}) {
    const data = this.files.get(fileId)?.data;
    if (!data?._duckdb) return null;
    const range = this._phaseSourceTimeRange(fileId);
    if (!range) return this._lazyTimeExtent(fileId);
    const ends = await data._duckdb.source.timeExtentOver?.(data, range, { signal });
    if (!ends) return this._lazyTimeExtent(fileId);
    if (!ends.every(Number.isFinite)) return [];
    const transformed = this._transformFetchedPhaseTrajectory(fileId, Float64Array.from(ends), Float64Array.from([0, 0]), new Map(), []);
    return transformed.time.length ? transformed.time : [];
};

// A lazy file with a time column of its own, shown against its row number
// ("Row index"), is read in row mode (DuckDbSource.enterRowAxis): its queries
// name rows, as for a file with no time column, so every row is where an
// in-memory file puts it, however irregular its time. A file not in row mode
// would place its rows by their time, in proportion — right only when the
// time steps evenly.
proto._wantsLazyRowAxis = function(fileId) {
    const data = this.files.get(fileId)?.data;
    const meta = data?._duckdb;
    if (!meta?.source?.enterRowAxis) return false;
    if (meta.generatedTime && !meta.rowAxis) return false;
    return this._isGeneratedIndexTime(fileId, this._getTimeVar(fileId));
};

// Enter or leave row mode to match the file's axis. Leaving is immediate (the
// caller redraws next); entering reads the overview again, then redraws the
// panels that show the file. Returns the promise of an entry, else null.
proto._syncLazyRowAxis = function(fileId, { viewFor = null } = {}) {
    const entry = this.files.get(fileId);
    const data = entry?.data;
    const meta = data?._duckdb;
    if (!meta?.source?.enterRowAxis) return null;
    const want = this._wantsLazyRowAxis(fileId);
    if (!want) {
        if (meta.source.leaveRowAxis(data)) entry._transformCache = null;
        return null;
    }
    if (meta.rowAxis) return null;
    if (meta._rowAxisEntering) return meta._rowAxisEntering;
    const entering = meta.source.enterRowAxis(data)
        .then(async (changed) => {
            if (!changed || this.files.get(fileId)?.data !== data) return false;
            if (!this._wantsLazyRowAxis(fileId)) {
                if (meta.source.leaveRowAxis(data)) entry._transformCache = null;
                return false;
            }
            entry._transformCache = null;
            entry.dataEpoch = (entry.dataEpoch || 0) + 1;
            const epoch = entry.dataEpoch;
            const panels = [...(this.plots || [])].filter(([, plot]) => (plot.traces || []).some(t => t.fileId === fileId)
                || (plot.phaseTraces || []).some(t => t.fileId === fileId)
                || plot.stateSlots?.fileId === fileId);
            const views = await Promise.all(panels.map(async ([panelId, plot]) => {
                const captured = this._capturePlotView(plot);
                return viewFor ? viewFor(panelId, captured) : captured;
            }));
            if (this.files.get(fileId)?.data !== data || entry.dataEpoch !== epoch || !meta.rowAxis) return true;
            panels.forEach(([panelId, plot], i) => {
                this._dropLazyCursorRows?.(plot);
                this._rebuildPanel(panelId, { restoreView: views[i] });
            });
            return true;
        })
        .catch((err) => {
            console.warn('[duckdb] could not read the file by row number:', err?.message || err);
            return false;
        })
        .finally(() => { if (meta._rowAxisEntering === entering) meta._rowAxisEntering = null; });
    meta._rowAxisEntering = entering;
    return entering;
};

// Whether a lazy file's rows must be counted before its axis can be placed: a
// CSV opened as a view is not counted when it loads (one more scan of the
// file), and an axis generated from the row number needs the count to put the
// overview's samples and the file's last row where they are.
proto._needsLazyRowCount = function(fileId) {
    const data = this.files.get(fileId)?.data;
    const meta = data?._duckdb;
    if (!meta) return false;
    const rows = Number(meta.totalRows);
    if (Number.isFinite(rows) && rows > 0) return false;
    return this._isGeneratedIndexTime(fileId);
};

// Count the rows of a lazy file once (COUNT over the rows every lazy query
// serves) and keep the count in its metadata; the transform cache is dropped so
// the overview's row positions are recomputed from it. Resolves to the count,
// or null when it cannot be had. One count at a time per file.
proto._ensureLazyRowCount = function(fileId) {
    const entry = this.files.get(fileId);
    const data = entry?.data;
    const meta = data?._duckdb;
    if (!meta) return Promise.resolve(null);
    const known = Number(meta.totalRows);
    if (Number.isFinite(known) && known > 0) return Promise.resolve(known);
    if (!meta._rowCountPromise) {
        const source = meta.source;
        meta._rowCountPromise = Promise.resolve()
            .then(() => source.aggregateOver(source.passSql(data, [], 'TRUE'), 'COUNT(*)::BIGINT AS n'))
            .then(({ n }) => {
                if (!Number.isFinite(n) || n <= 0) return null;
                if (this.files.get(fileId)?.data === data) {
                    meta.totalRows = n;
                    entry._transformCache = null;
                }
                return n;
            })
            .catch(() => null)
            .finally(() => { meta._rowCountPromise = null; });
    }
    return meta._rowCountPromise;
};

proto._approxRowIndexFromSourceTime = function(fileId, rawTime, fallbackIndex = null) {
    const fallback = Number(fallbackIndex);
    const raw = Number(rawTime);
    const entry = this.files.get(fileId);
    const totalRows = Number(entry?.data?._duckdb?.totalRows);
    const start = Number(entry?.data?.metadata?.timeStart);
    const end = Number(entry?.data?.metadata?.timeEnd);
    if (Number.isFinite(raw)
        && Number.isFinite(totalRows)
        && totalRows > 1
        && Number.isFinite(start)
        && Number.isFinite(end)
        && end > start) {
        const ratio = (raw - start) / (end - start);
        return Math.max(0, Math.min(totalRows - 1, ratio * (totalRows - 1)));
    }
    if (Number.isFinite(fallback)) return fallback;
    return raw;
};

proto._displayTimeForFetchedSourceTime = function(fileId, rawTime, fallbackIndex = null, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    const transform = this._fileTransform(fileId);
    let displayTime;
    if (this._isGeneratedIndexTime(fileId, t)) {
        const rowIndex = t?.timeKind === 'datetime' && !this.files.get(fileId)?.data?._duckdb?.generatedTime
            ? this._approxRowIndexFromSourceTime(fileId, rawTime, fallbackIndex)
            : rawTime;
        displayTime = this._generatedIndexDisplayTime(fileId, rowIndex, t);
    } else {
        displayTime = this._timeDisplayValueForVar(fileId, rawTime, t);
    }
    const shift = this._parseTimeShift(fileId, transform.timeShift);
    return Number.isFinite(displayTime) ? displayTime + shift : displayTime;
};

proto._sourceRangeForDisplayRange = function(fileId, displayRange, timeVar = null) {
    const t = timeVar || this._getTimeVar(fileId);
    const entry = this.files.get(fileId);
    const rawValues = (displayRange || []).map(value => Number(value));
    if (rawValues.length < 2 || !rawValues.every(Number.isFinite)) return null;

    const transform = this._fileTransform(fileId);
    const shift = this._parseTimeShift(fileId, transform.timeShift);
    const values = rawValues.map(value => value - shift);

    if (this._isGeneratedIndexTime(fileId, t)) {
        const dataStart = Number(entry?.data?.metadata?.timeStart);
        const dataEnd = Number(entry?.data?.metadata?.timeEnd);
        const totalRows = Number(entry?.data?._duckdb?.totalRows);
        const stepSeconds = this._indexTimeStepSeconds(fileId);
        const mode = this._indexTimeStepMode(fileId);
        const displayToRow = value => {
            if (mode === 'index') return value;
            if (this._isGeneratedCalendarTime(fileId, t) && !this._isHighResolutionGeneratedCalendarTime(fileId, t)) {
                const originMs = this._timeOriginMsForVar(fileId, t);
                return (value - originMs) / (stepSeconds * 1000);
            }
            return value / stepSeconds;
        };
        // A file with no time column of its own: what is stored as a row's
        // time IS its row number (the projection writes ROW_NUMBER() over
        // every row), so the row the display value names is the stored time,
        // with no ratio in between. The ratio below is over the first and the
        // last row the overview happens to hold, which turned the whole plot
        // into the file's first few hundred rows (#413).
        if (entry?.data?._duckdb?.generatedTime) {
            const rowValues = values.map(displayToRow);
            if (rowValues.every(Number.isFinite)) {
                const last = Number.isFinite(totalRows) && totalRows > 0 ? totalRows - 1 : Infinity;
                return rowValues.map(row => Math.max(0, Math.min(last, row)));
            }
        }
        if (Number.isFinite(dataStart)
            && Number.isFinite(dataEnd)
            && dataEnd > dataStart
            && Number.isFinite(totalRows)
            && totalRows > 1) {
            const rowValues = values.map(displayToRow);
            if (rowValues.every(Number.isFinite)) {
                const sourceValues = rowValues.map(row => {
                    const clamped = Math.max(0, Math.min(totalRows - 1, row));
                    return dataStart + (clamped / (totalRows - 1)) * (dataEnd - dataStart);
                });
                return sourceValues;
            }
        }
        if (Number.isFinite(dataStart) && Number.isFinite(dataEnd) && dataEnd >= dataStart) {
            return [dataStart, dataEnd];
        }
        return values;
    }

    if (this._isElapsedTimeForVar(fileId, t)) {
        const originMs = this._timeOriginMsForVar(fileId, t);
        return values.map(value => originMs + value * 1000);
    }
    return values;
};

proto._isElapsedTime = function(fileId) {
    const mode = this._timeDisplayMode(fileId);
    return mode === 'elapsedDateTime' || mode === 'elapsedSeconds';
};

proto._isElapsedTimeForVar = function(fileId, timeVar = null) {
    const mode = this._timeDisplayModeForVar(fileId, timeVar);
    return mode === 'elapsedDateTime' || mode === 'elapsedSeconds';
};

// `fileChecked`: the caller has already asked the questions that are about
// the file, not the sample (calendar axis, not high resolution) and the value
// is finite. _plotlyTimeArray asks them once per array; asked per point they
// cost more than the strings.
proto._plotlyTimeValue = function(fileId, value, timeVar = null, fileChecked = false) {
    if (!fileChecked) {
        if (this._timeDisplayModeForVar(fileId, timeVar) !== 'calendar') return value;
        if (!Number.isFinite(value)) return value;
        if (this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)) return value;
    }
    // ISO-8601 stops at three decimals, so on a signal sampled faster than
    // 1 kHz whole groups of samples stringify to the same instant: a 44.1 kHz
    // recording promoted to a calendar put 663 drawn points onto 16 timestamps,
    // and Plotly drew the vertical span of each millisecond instead of the
    // waveform. Plotly parses more decimals than the standard prints, and reads
    // the string as the same wall clock either way, so the extra digits cost
    // nothing and no displayed time moves.
    if (value === Math.floor(value)) return new Date(value).toISOString();
    const totalMicroseconds = Math.round(value * 1000);
    const baseMs = Math.floor(totalMicroseconds / 1000);
    const microseconds = totalMicroseconds - baseMs * 1000;
    return `${new Date(baseMs).toISOString().slice(0, -1)}${String(microseconds).padStart(3, '0')}`;
};

proto._plotlyTimeArray = function(fileId, values, timeVar = null) {
    if (this._timeDisplayModeForVar(fileId, timeVar) !== 'calendar') return values;
    if (this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)) return Array.from(values || []);
    return Array.from(values || [], value => (Number.isFinite(value)
        ? this._plotlyTimeValue(fileId, value, timeVar, true)
        : value));
};

proto._elapsedDateTimeAxisConfig = function(rangeOrValues, fileId = null) {
    const extent = finiteAxisExtent(rangeOrValues);
    if (!extent) return {};
    let { min, max } = extent;
    if (min > max) [min, max] = [max, min];
    if (min === max) {
        min -= 1;
        max += 1;
    }
    const tickvals = this._durationTickValues(min, max);
    return {
        type: 'linear',
        tickmode: 'array',
        tickvals,
        ticktext: tickvals.map(value => this._formatElapsedDateTime(value, this._durationFractionDigits(fileId))),
    };
};

proto._highResolutionCalendarAxisConfig = function(fileId, timeVar = null, rangeOrValues = null) {
    const extent = finiteAxisExtent(rangeOrValues);
    if (!extent) return { type: 'linear' };
    let { min, max } = extent;
    if (min > max) [min, max] = [max, min];
    if (min === max) {
        min -= 1;
        max += 1;
    }
    const spanSeconds = Math.max(max - min, 1e-9);
    const relativeTicks = this._durationTickValues(0, spanSeconds);
    const tickvals = relativeTicks.map(value => min + value);
    return {
        type: 'linear',
        tickmode: 'array',
        tickvals,
        // The clock over the date, as on every date axis: on one line the
        // label is too long to lie level (utils/date-axis-fit.js).
        ticktext: tickvals.map(value => this._formatGeneratedCalendarDateTime(fileId, value, timeVar)
            .replace(/^(\S+) (.+?)( UTC)$/, '$2<br>$1$3')),
    };
};

proto._durationTickValues = function(min, max, maxTicks = 7) {
    const span = Math.max(Math.abs(max - min), 1e-9);
    const steps = [
        1e-9, 2e-9, 5e-9, 1e-8, 2e-8, 5e-8,
        1e-7, 2e-7, 5e-7, 1e-6, 2e-6, 5e-6,
        1e-5, 2e-5, 5e-5, 1e-4, 2e-4, 5e-4,
        0.001, 0.002, 0.005, 0.01, 0.02, 0.05,
        0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30,
        60, 120, 300, 600, 900, 1800,
        3600, 7200, 10800, 21600, 43200,
        86400, 172800, 604800, 1209600, 2592000, 7776000, 31536000,
    ];
    const step = steps.find(candidate => span / candidate <= maxTicks) || steps[steps.length - 1];
    const ticks = [];
    let value = Math.ceil(min / step) * step;
    const epsilon = step * 1e-9;
    while (value <= max + epsilon && ticks.length < 20) {
        ticks.push(Number(value.toPrecision(12)));
        value += step;
    }
    if (!ticks.length) ticks.push(min, max);
    return ticks;
};

proto._durationFractionDigits = function(fileId = null) {
    if (!fileId || !this._isGeneratedDurationTime(fileId)) return 3;
    const stepSeconds = this._indexTimeStepSeconds(fileId);
    if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) return 3;
    if (stepSeconds < 1e-6) return 9;
    if (stepSeconds < 1e-3) return 6;
    return 3;
};

proto._formatElapsedDateTime = function(value, fractionDigits = 3) {
    if (!Number.isFinite(value)) return this._formatHTMLNumber(value);
    const sign = value < 0 ? '-' : '';
    const digits = Math.max(0, Math.min(9, Number.isFinite(Number(fractionDigits)) ? Math.trunc(Number(fractionDigits)) : 3));
    const scale = 10 ** digits;
    let seconds = Math.round(Math.abs(value) * scale) / scale;
    const days = Math.floor(seconds / 86400);
    seconds -= days * 86400;
    const hours = Math.floor(seconds / 3600);
    seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60);
    seconds -= minutes * 60;
    const wholeSeconds = Math.floor(seconds);
    let fractionInt = Math.round((seconds - wholeSeconds) * scale);
    const pad = n => String(n).padStart(2, '0');
    const secText = digits > 0 && fractionInt > 0
        ? `${pad(wholeSeconds)}.${String(fractionInt).padStart(digits, '0')}`
        : pad(wholeSeconds);
    const timeText = `${pad(hours)}:${pad(minutes)}:${secText}`;
    return `${sign}${days ? `${days} d ` : ''}${timeText}`;
};

proto._parseTimeBoundary = function(fileId, value) {
    if (value === '' || value === null || value === undefined) return null;
    if (this._isCalendarTime(fileId)) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
        const ms = Date.parse(String(value));
        if (this._isHighResolutionGeneratedCalendarTime(fileId)) {
            return Number.isFinite(ms) ? (ms - this._timeOriginMsForVar(fileId)) / 1000 : null;
        }
        return Number.isFinite(ms) ? ms : null;
    }
    if (this._timeDisplayMode(fileId) === 'elapsedDateTime' || this._timeDisplayMode(fileId) === 'elapsedSeconds') {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
        const ms = this._parseDurationMs(value);
        return Number.isFinite(ms) ? ms / 1000 : null;
    }
    if (this._isGeneratedDurationTime(fileId)) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
        const ms = this._parseDurationMs(value);
        return Number.isFinite(ms) ? ms / 1000 : null;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

proto._parseDurationMs = function(value) {
    if (value === '' || value === null || value === undefined) return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const raw = String(value).trim();
    if (!raw) return 0;
    const numeric = Number(raw);
    if (Number.isFinite(numeric)) return numeric;
    const clockMatch = raw.match(/^([+-])?\s*(?:(\d+(?:\.\d+)?)\s*d(?:ays?)?\s*)?(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/i);
    if (clockMatch) {
        const sign = clockMatch[1] === '-' ? -1 : 1;
        const days = Number(clockMatch[2] || 0);
        const hours = Number(clockMatch[3]);
        const minutes = Number(clockMatch[4]);
        const seconds = Number(clockMatch[5] || 0);
        if ([days, hours, minutes, seconds].every(Number.isFinite)) {
            return sign * (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
        }
    }
    const match = raw.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(ps|picoseconds?|ns|nanoseconds?|us|microseconds?|ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days|y|yr|yrs|year|years|w|week|weeks)?$/i);
    if (!match) return 0;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) return 0;
    const unit = (match[2] || 'ms').toLowerCase();
    if (unit.startsWith('p')) return amount / 1e9;
    if (unit.startsWith('n')) return amount / 1e6;
    if (unit === 'us' || unit.startsWith('micro')) return amount / 1000;
    if (unit.startsWith('y')) return amount * 365.25 * 24 * 60 * 60 * 1000;
    if (unit.startsWith('w')) return amount * 7 * 24 * 60 * 60 * 1000;
    if (unit.startsWith('d')) return amount * 24 * 60 * 60 * 1000;
    if (unit.startsWith('h')) return amount * 60 * 60 * 1000;
    if (unit === 'm' || unit.startsWith('min')) return amount * 60 * 1000;
    if (unit.startsWith('s')) return amount * 1000;
    return amount;
};

proto._parseTimeShift = function(fileId, value) {
    if (this._isHighResolutionGeneratedCalendarTime(fileId)) return this._parseDurationMs(value) / 1000;
    if (this._isCalendarTime(fileId)) return this._parseDurationMs(value);
    if (this._timeDisplayMode(fileId) === 'elapsedDateTime' || this._timeDisplayMode(fileId) === 'elapsedSeconds' || this._isGeneratedDurationTime(fileId)) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
        return this._parseDurationMs(value) / 1000;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

proto._timeAxisTitle = function(fileId, fallback = 'Time') {
    const timeVar = this._getTimeVar(fileId);
    return this._timeAxisTitleForVar(fileId, timeVar, fallback);
};

proto._timeAxisTitleForVar = function(fileId, timeVar = null, fallback = 'Time', effectiveDisplay = null) {
    const name = timeVar?.displayName || timeVar?.name || fallback;
    if (timeVar?.timeSourceStrategy === 'index-column') return name;
    // An axis of its own that names no unit (a frequency handed over from
    // Python) is not seconds: its name alone, not "f [s]".
    if (fileId && this._hasIndependentAxis(fileId) && !this._extractUnit(timeVar?.description || '')) return name;
    // A mixed panel resolves duration + seconds ⇒ seconds (consensus). When the
    // shared axis is downgraded to seconds the title must drop the primary's
    // duration (hh:mm:ss) caption so title, ticks and hover stay in agreement.
    const forceSeconds = effectiveDisplay === 'seconds';
    if (this._isGeneratedIndexTime(fileId, timeVar)) {
        // The per-file Δt (the "step") is deliberately left OUT of the axis title:
        // the title labels a shared axis, and overlaying two reindexed traces with
        // different steps would make any single Δt caption misleading.
        const mode = this._indexTimeStepMode(fileId);
        if (mode !== 'index' && this._isGeneratedCalendarTime(fileId, timeVar)) {
            return 'datetime';
        }
        if (mode !== 'index' && (forceSeconds || this._isGeneratedSecondsTime(fileId, timeVar))) {
            return 'seconds';
        }
        return mode === 'index' ? 'index' : 'duration [hh:mm:ss]';
    }
    const mode = this._timeDisplayModeForVar(fileId, timeVar);
    if (mode === 'calendar') return `${name} [datetime, ${this._calendarTimeFormat(fileId, timeVar) === 'ampm' ? 'AM/PM' : '24h'}]`;
    if (mode === 'elapsedDateTime' && timeVar?.timeKind === 'datetime') {
        return forceSeconds ? `${name} elapsed [s]` : `${name} elapsed [d hh:mm:ss]`;
    }
    if (mode === 'elapsedSeconds' && timeVar?.timeKind === 'datetime') {
        return `${name} elapsed [s]`;
    }
    if (!forceSeconds && this._isNumericDurationAxis(fileId, timeVar)) return `${name} [d hh:mm:ss]`;
    const unit = (mode === 'elapsedSeconds' || forceSeconds) ? 's' : (timeVar ? this._extractUnit(timeVar.description) : 's');
    return unit ? `${name} [${unit}]` : name;
};

proto._timeUnitLabel = function(fileId) {
    return this._timeAxisModel(fileId).unit;
};

proto._calendarFractionDigits = function(fileId) {
    if (!this._isHighResolutionGeneratedCalendarTime(fileId)) return 3;
    const stepSeconds = this._indexTimeStepSeconds(fileId);
    if (stepSeconds < 1e-6) return 9;
    if (stepSeconds < 1e-3) return 6;
    return 3;
};

proto._formatCalendarDateTime = function(fileId, value, timeVar = null, calendarTimeFormat = null) {
    if (!Number.isFinite(value)) return this._formatHTMLNumber(value);
    const digits = this._calendarFractionDigits(fileId);
    let secondMs = Math.floor(value / 1000) * 1000;
    let fraction = (value - secondMs) / 1000;
    const scale = 10 ** digits;
    let fractionInt = Math.round(fraction * scale);
    if (fractionInt >= scale) {
        secondMs += 1000;
        fractionInt = 0;
    }
    const d = new Date(secondMs);
    if (!Number.isFinite(d.getTime())) return this._formatHTMLNumber(value);
    const pad2 = n => String(n).padStart(2, '0');
    const year = d.getUTCFullYear();
    const month = pad2(d.getUTCMonth() + 1);
    const day = pad2(d.getUTCDate());
    const minute = pad2(d.getUTCMinutes());
    const second = pad2(d.getUTCSeconds());
    const fractionText = digits > 0 ? `.${String(fractionInt).padStart(digits, '0')}` : '';
    if ((calendarTimeFormat || this._calendarTimeFormat(fileId, timeVar)) === 'ampm') {
        const h24 = d.getUTCHours();
        const suffix = h24 >= 12 ? 'PM' : 'AM';
        const h12 = h24 % 12 || 12;
        return `${year}-${month}-${day} ${h12}:${minute}:${second}${fractionText} ${suffix} UTC`;
    }
    return `${year}-${month}-${day} ${pad2(d.getUTCHours())}:${minute}:${second}${fractionText} UTC`;
};

proto._formatGeneratedCalendarDateTime = function(fileId, value, timeVar = null, calendarTimeFormat = null) {
    if (!this._isHighResolutionGeneratedCalendarTime(fileId, timeVar)) {
        return this._formatCalendarDateTime(fileId, value, timeVar, calendarTimeFormat);
    }
    if (!Number.isFinite(value)) return this._formatHTMLNumber(value);
    const originMs = this._timeOriginMsForVar(fileId, timeVar);
    const baseSecondMs = Math.floor(originMs / 1000) * 1000;
    let offsetSeconds = ((originMs - baseSecondMs) / 1000) + value;
    let wholeOffsetSeconds = Math.floor(offsetSeconds);
    let fractional = offsetSeconds - wholeOffsetSeconds;
    const digits = this._calendarFractionDigits(fileId);
    const scale = 10 ** digits;
    let fractionInt = Math.round(fractional * scale);
    if (fractionInt >= scale) {
        wholeOffsetSeconds += 1;
        fractionInt = 0;
    }
    const d = new Date(baseSecondMs + wholeOffsetSeconds * 1000);
    if (!Number.isFinite(d.getTime())) return this._formatHTMLNumber(value);
    const pad2 = n => String(n).padStart(2, '0');
    const year = d.getUTCFullYear();
    const month = pad2(d.getUTCMonth() + 1);
    const day = pad2(d.getUTCDate());
    const minute = pad2(d.getUTCMinutes());
    const second = pad2(d.getUTCSeconds());
    const fractionText = digits > 0 ? `.${String(fractionInt).padStart(digits, '0')}` : '';
    if ((calendarTimeFormat || this._calendarTimeFormat(fileId, timeVar)) === 'ampm') {
        const h24 = d.getUTCHours();
        const suffix = h24 >= 12 ? 'PM' : 'AM';
        const h12 = h24 % 12 || 12;
        return `${year}-${month}-${day} ${h12}:${minute}:${second}${fractionText} ${suffix} UTC`;
    }
    return `${year}-${month}-${day} ${pad2(d.getUTCHours())}:${minute}:${second}${fractionText} UTC`;
};

proto._formatTimeValue = function(fileId, value) {
    if (!Number.isFinite(value)) return this._formatHTMLNumber(value);
    if (this._isGeneratedCalendarTime(fileId)) return this._formatGeneratedCalendarDateTime(fileId, value);
    if (this._isGeneratedDurationTime(fileId)) return this._formatElapsedDateTime(value, this._durationFractionDigits(fileId));
    if (this._timeDisplayMode(fileId) === 'elapsedDateTime') return this._formatElapsedDateTime(value);
    if (!this._isCalendarTime(fileId)) return this._formatHTMLNumber(value);
    const d = new Date(value);
    if (!Number.isFinite(d.getTime())) return this._formatHTMLNumber(value);
    const pad2 = n => String(n).padStart(2, '0');
    const year = d.getUTCFullYear();
    const month = pad2(d.getUTCMonth() + 1);
    const day = pad2(d.getUTCDate());
    const minute = pad2(d.getUTCMinutes());
    const second = pad2(d.getUTCSeconds());
    if (this._calendarTimeFormat(fileId) === 'ampm') {
        const h24 = d.getUTCHours();
        const suffix = h24 >= 12 ? 'PM' : 'AM';
        const h12 = h24 % 12 || 12;
        return `${year}-${month}-${day} ${h12}:${minute}:${second} ${suffix} UTC`;
    }
    return `${year}-${month}-${day} ${pad2(d.getUTCHours())}:${minute}:${second} UTC`;
};

// How a file's time values are written to a CSV, decided once: a function for
// a finite value, or null when the value goes out as the number it is. The
// answer depends only on the file (its axis and transform), and working it out
// is several lookups deep — asked once per sample, as it used to be, it cost
// tens of millions of lookups on an audio channel and froze the window for
// half a minute before the export's progress could even appear.
proto._timeExportFormatter = function(fileId) {
    if (this._isGeneratedCalendarTime(fileId)) {
        const timeVar = this._getTimeVar(fileId);
        const calendarTimeFormat = this._calendarTimeFormat(fileId, timeVar);
        return value => this._formatGeneratedCalendarDateTime(fileId, value, timeVar, calendarTimeFormat);
    }
    if (this._isGeneratedDurationTime(fileId)) {
        const digits = this._durationFractionDigits(fileId);
        return value => this._formatElapsedDateTime(value, digits);
    }
    if (this._timeDisplayMode(fileId) === 'elapsedDateTime') return value => this._formatElapsedDateTime(value);
    if (!this._isCalendarTime(fileId)) return null;
    return value => new Date(value).toISOString();
};

proto._formatTimeForExport = function(fileId, value) {
    if (!Number.isFinite(value)) return value;
    const format = this._timeExportFormatter(fileId);
    return format ? format(value) : value;
};

// Formatted times come back as a plain array of strings (never written into a
// typed array, where a string would turn into NaN); a non-finite value goes out
// as it is, as it always has. Times that go out as numbers are handed back
// untouched: the CSV writer only reads them, and copying millions of samples
// into a new array was most of what was left of the wait.
proto._formatTimeColumnForExport = function(fileId, values) {
    const format = this._timeExportFormatter(fileId);
    if (!format) return values || [];
    return Array.from(values || [], value => (Number.isFinite(value) ? format(value) : value));
};

proto._formatDuration = function(value, unit = 's') {
    if (!Number.isFinite(value)) return this._formatHTMLNumber(value);
    let seconds = value;
    const normalized = String(unit || '').trim().toLowerCase();
    if (normalized === 'datetime' || normalized === 'ms' || normalized.startsWith('millisecond')) seconds = value / 1000;
    const sign = seconds < 0 ? '-' : '';
    seconds = Math.abs(seconds);
    const days = Math.floor(seconds / 86400);
    seconds -= days * 86400;
    const hours = Math.floor(seconds / 3600);
    seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60);
    seconds -= minutes * 60;
    const parts = [];
    if (days) parts.push(`${days} d`);
    if (hours) parts.push(`${hours} h`);
    if (minutes) parts.push(`${minutes} min`);
    if (seconds || !parts.length) parts.push(`${Number(seconds.toFixed(6))} s`);
    return sign + parts.join(' ');
};

proto._primaryTimeFileId = function(plot) {
    if (!plot) return this.activeFileId;
    if (plot.mode === 'timeseries') return plot.traces?.[0]?.fileId || this.activeFileId;
    if (plot.mode === 'fft') return plot.traces?.[0]?.fileId || this.activeFileId;
    if (plot.mode === 'histogram') return plot.traces?.[0]?.fileId || this.activeFileId;
    if (plot.mode === 'heatmap') return plot.traces?.[0]?.fileId || this.activeFileId;
    if (plot.mode === 'temporal-profile') return plot.traces?.[0]?.fileId || this.activeFileId;
    if (plot.mode === 'phase2d' || plot.mode === 'phase2dt' || plot.mode === 'phase3d') {
        return plot.phaseTraces?.[0]?.fileId || this.activeFileId;
    }
    if (plot.mode === 'state-anim') return plot.stateSlots?.fileId || this.activeFileId;
    return this.activeFileId;
};

/**
 * Does this file's abscissa stand on its own, rather than on the record's
 * clock? A cross-correlation's `lag` does: it is a duration in seconds, so it
 * looks like elapsed time and would otherwise pass every compatibility test,
 * but its zero is "no shift", not the start of the file. Marked by the tool
 * that builds the dataset (`metadata.independentAxis`); `metadata.xcorr` is
 * accepted too, so a dataset stored before the flag existed is still known.
 */
proto._hasIndependentAxis = function(fileId) {
    const metadata = this.files.get(fileId)?.data?.metadata;
    return !!(metadata?.independentAxis || metadata?.xcorr);
};

/**
 * Does the PANEL stand on an axis of its own? Only when everything it draws
 * does. A panel showing signals keeps its place in the time link even if a
 * correlation was dropped next to them: the link moves the panel's time axis,
 * which is what its signals are on, and the lag trace simply rides along —
 * whoever put the two together asked for exactly that. A panel that draws
 * nothing but correlations has no business in the link.
 */
proto._plotAxisIsIndependent = function(plot) {
    let any = false;
    for (const trace of plot?.traces || []) {
        if (!trace?.fileId) continue;
        if (!this._hasIndependentAxis(trace.fileId)) return false;
        any = true;
    }
    return any;
};

/**
 * The file whose clock the panel is linked by: the first trace that is ON that
 * clock, so a correlation sitting among signals does not get to name the
 * panel's time display mode.
 */
proto._linkTimeFileId = function(plot) {
    for (const trace of plot?.traces || []) {
        if (trace?.fileId && !this._hasIndependentAxis(trace.fileId)) return trace.fileId;
    }
    return this._primaryTimeFileId(plot);
};

proto._mapTimeValueBetweenFiles = function(sourceFileId, targetFileId, xValue) {
    if (!Number.isFinite(xValue)) return NaN;
    if (!sourceFileId || !targetFileId || sourceFileId === targetFileId) return xValue;

    const sourceMode = this._timeDisplayMode(sourceFileId);
    const targetMode = this._timeDisplayMode(targetFileId);
    if (sourceMode === targetMode) return xValue;
    if ((sourceMode === 'elapsedDateTime' || sourceMode === 'elapsedSeconds')
        && (targetMode === 'elapsedDateTime' || targetMode === 'elapsedSeconds')) return xValue;

    const sourceKind = this._timeKind(sourceFileId);
    const targetKind = this._timeKind(targetFileId);
    if (sourceKind !== 'datetime' || targetKind !== 'datetime') return NaN;

    const sourceOrigin = this._timeOriginMs(sourceFileId);
    const targetOrigin = this._timeOriginMs(targetFileId);
    if (sourceMode === 'calendar' && (targetMode === 'elapsedDateTime' || targetMode === 'elapsedSeconds')) return (xValue - targetOrigin) / 1000;
    if ((sourceMode === 'elapsedDateTime' || sourceMode === 'elapsedSeconds') && targetMode === 'calendar') return sourceOrigin + xValue * 1000;
    return NaN;
};

proto._getTransformIndexData = function(fileId) {
    const cache = this._transformCache(fileId);
    if (cache?.indexData) return cache.indexData;

    const timeVar = this._getTimeVar(fileId);
    const rawTimes = timeVar?.data || [];
    const transform = this._fileTransform(fileId);
    const generatedIndex = this._isGeneratedIndexTime(fileId, timeVar);
    const generatedFromDetectedTime = this._isGeneratedFromDetectedTime(fileId, timeVar);
    const numericCalendar = this._isNumericCalendarAxis(fileId, timeVar);
    const cropStart = this._parseTimeBoundary(fileId, transform.cropStart);
    const cropEnd = this._parseTimeBoundary(fileId, transform.cropEnd);
    const timeShift = this._parseTimeShift(fileId, transform.timeShift);
    const cropped = cropStart !== null || cropEnd !== null;

    let result;
    if (!rawTimes.length) {
        result = { indexes: null, times: [] };
    } else if (timeShift === 0 && !cropped && !this._isElapsedTimeForVar(fileId, timeVar) && !generatedIndex && !numericCalendar) {
        result = { indexes: null, times: rawTimes };
    } else {
        let lo = cropStart ?? -Infinity;
        let hi = cropEnd ?? Infinity;
        if (lo > hi) [lo, hi] = [hi, lo];

        // This loop runs once per sample, so everything that does not vary per
        // sample has to be lifted out of it. Promoting a ten-minute 44.1 kHz
        // recording (26.46M samples) to a calendar axis took 29 s — long enough
        // for the browser to offer to stop the page — and _timeDisplayValueForVar
        // measured 1.75 µs per call, which is 46 s of the total on its own. It
        // re-derives the axis mode and origin for every sample even though both
        // are fixed for the whole file.
        //
        // Lifted as a kind plus an origin rather than as generic affine
        // coefficients so the arithmetic below stays character-for-character the
        // expression the function used: (raw - origin) / 1000 and
        // origin / 1000 - raw / 1000 do not round identically.
        const DISPLAY_PASSTHROUGH = 0;
        const DISPLAY_NUMERIC_CALENDAR = 1;
        const DISPLAY_ELAPSED = 2;
        let displayKind = DISPLAY_PASSTHROUGH;
        let displayOriginMs = 0;
        if (!generatedIndex) {
            if (numericCalendar) {
                displayKind = DISPLAY_NUMERIC_CALENDAR;
                displayOriginMs = this._timeOriginMsForVar(fileId, timeVar);
            } else if (this._isElapsedTimeForVar(fileId, timeVar)) {
                displayKind = DISPLAY_ELAPSED;
                displayOriginMs = this._timeOriginMsForVar(fileId, timeVar);
            }
        }

        // Without a crop nothing is dropped, so the output length is known up
        // front and both outputs can be filled in place instead of grown. The
        // fast path above already hands callers a Float64Array, so a typed
        // `times` changes no type expectation.
        const keepIndexes = cropped || displayKind === DISPLAY_ELAPSED || generatedIndex;
        const total = rawTimes.length;
        // And when the row map is about to be discarded, do not build it at
        // all. It stays a plain Array where it IS kept, because a consumer maps
        // it to floats and a typed one would truncate them.
        const indexes = keepIndexes ? (cropped ? [] : new Array(total)) : null;
        const times = cropped ? [] : new Float64Array(total);
        const generatedCalendar = generatedIndex && this._isGeneratedCalendarTime(fileId, timeVar);
        const highResolutionCalendar = generatedCalendar && this._isHighResolutionGeneratedCalendarTime(fileId, timeVar);
        const generatedCalendarOrigin = generatedCalendar ? this._timeOriginMsForVar(fileId, timeVar) : 0;
        const generatedStepMode = generatedIndex ? this._indexTimeStepMode(fileId) : null;
        const generatedStepSeconds = generatedIndex ? this._indexTimeStepSeconds(fileId) : 0;
        // A file with no time column of its own, in memory-saving mode: the
        // arrays here are a sample of the file, and the row each sample came
        // from is the value stored as its time — that is what the projection
        // writes (_generatedIndexProjectionSql: ROW_NUMBER() OVER () - 1 over
        // every row). The loop counter is the file's row only when every row
        // is in memory, where the two are equal; on a lazy file it numbered
        // the sample instead, so a 50 000-row file drew an axis of 0…299 and
        // every range on it named the file's first 300 rows (#413).
        const storedRowIsTime = generatedIndex && !!this.files.get(fileId)?.data?._duckdb?.generatedTime;
        for (let i = 0; i < total; i++) {
            const rawTime = rawTimes[i];
            // Row that drives a generated index: a DETECTED datetime axis can be
            // irregular/downsampled, so map source time → approximate row; a numeric
            // axis shown as an index uses the loop counter (its raw value is
            // seconds, not a row, so it must NOT be fed to the index formatter).
            // A lazy file in row mode (enterRowAxis) holds the row as its time,
            // as one with no time column does: that comes first.
            const generatedRow = storedRowIsTime ? Number(rawTime)
                : generatedFromDetectedTime && timeVar?.timeKind === 'datetime'
                    ? this._approxRowIndexFromSourceTime(fileId, rawTime, i)
                    : i;
            const displayTime = generatedIndex
                ? (generatedStepMode === 'index'
                    ? generatedRow
                    : generatedCalendar
                        ? (highResolutionCalendar
                            ? generatedRow * generatedStepSeconds
                            : generatedCalendarOrigin + generatedRow * generatedStepSeconds * 1000)
                        : generatedRow * generatedStepSeconds)
                : displayKind === DISPLAY_NUMERIC_CALENDAR
                    // Value-preserving promotion: the raw value is seconds from
                    // the origin. Mirrors _timeDisplayValueForVar exactly.
                    ? displayOriginMs + Number(rawTime) * 1000
                    : displayKind === DISPLAY_ELAPSED
                        ? (rawTime - displayOriginMs) / 1000
                        : rawTime;
            if (!cropped) {
                times[i] = displayTime + timeShift;
                if (indexes) indexes[i] = i;
            } else if (displayTime >= lo && displayTime <= hi) {
                times.push(displayTime + timeShift);
                indexes.push(i);
            }
        }
        result = { indexes, times };
    }

    if (cache) cache.indexData = result;
    return result;
};

proto._getTransformedTimeData = function(fileId = this.activeFileId) {
    return this._getTransformIndexData(fileId).times;
};

proto._getTransformIndexDataForVariable = function(fileId, varName) {
    const base = this._getTransformIndexData(fileId);
    const variable = this.files.get(fileId)?.data?.variables?.[varName];
    if (!variable?.independentIndex || variable.kind === 'parameter') return base;
    const length = Math.max(0, Number(variable.data?.length) || 0);
    if (!base.indexes) return { indexes: null, times: base.times.slice(0, length) };
    const indexes = [];
    const times = [];
    for (let position = 0; position < base.indexes.length; position++) {
        const sourceIndex = base.indexes[position];
        if (sourceIndex >= length) continue;
        indexes.push(sourceIndex);
        times.push(base.times[position]);
    }
    return { indexes, times };
};

proto._getTransformedTimeDataForVariable = function(fileId, varName) {
    return this._getTransformIndexDataForVariable(fileId, varName).times;
};

proto._getTransformedVariableData = function(fileId, varName, options = {}) {
    const includeYOffset = options.includeYOffset !== false;
    const d = this.files.get(fileId)?.data;
    const variable = d?.variables?.[varName];
    if (!variable) return [];
    if (variable.kind === 'abscissa') return this._getTransformedTimeData(fileId);

    const transform = this._fileTransform(fileId);
    const sign = this.isVariableSignInverted?.(fileId, varName) ? -1 : 1;
    const gain = transform.gain * sign;
    const yOffset = includeYOffset ? transform.yOffset : 0;
    const indexData = this._getTransformIndexDataForVariable(fileId, varName);
    const cache = this._transformCache(fileId);
    const cacheKey = `${varName}\u0000${includeYOffset ? 'y' : 'n'}\u0000${gain}`;
    // Keyed by name, but only good for the array it was computed from: a
    // variable recomputed, or removed and created again under the same name,
    // holds a new one, and must not be served the old values.
    const cached = cache?.series.get(cacheKey);
    if (cached && cached.source === variable.data && cached.length === variable.data?.length) return cached.values;

    const transformValue = (value) => Number.isFinite(value) ? value * gain + yOffset : value;

    let values;
    if (variable.kind === 'parameter') {
        const base = Number(variable.data?.[0]);
        const value = transformValue(base);
        const n = Math.max(1, indexData.times.length);
        values = new Array(n).fill(value);
    } else if (!indexData.indexes && gain === 1 && yOffset === 0) {
        values = variable.data;
    } else if (!indexData.indexes) {
        values = variable.data.map(transformValue);
    } else {
        values = indexData.indexes.map(i => transformValue(variable.data[i]));
    }

    if (cache) cache.series.set(cacheKey, { source: variable.data, length: variable.data?.length, values });
    return values;
};

proto._pickIndexed = function(values, indexes) {
    if (!Array.isArray(indexes) || !indexes.length) return values;
    const picked = new Array(indexes.length);
    for (let i = 0; i < indexes.length; i++) picked[i] = values[indexes[i]];
    return picked;
};

proto._downsampleStrideIndexes = function(length, target) {
    if (!Number.isFinite(length) || length <= 0) return [];
    if (target == null || length <= target) return Array.from({ length }, (_, i) => i);
    const last = length - 1;
    const indexes = [0];
    const innerTarget = Math.max(0, target - 2);
    for (let i = 1; i <= innerTarget; i++) {
        const idx = Math.round((i * last) / (innerTarget + 1));
        if (idx > indexes[indexes.length - 1] && idx < last) indexes.push(idx);
    }
    if (indexes[indexes.length - 1] !== last) indexes.push(last);
    return indexes;
};

proto._downsampleTimeseries = function(xValues, yValues, target = PlotManager.VISUAL_MAX_POINTS_TIMESERIES) {
    const n = Math.min(xValues?.length || 0, yValues?.length || 0);
    // Returning the originals (not copies) when nothing needs dropping is the
    // pre-existing contract; callers rely on it to avoid a pointless copy.
    if (n <= target || n <= 2) return { x: xValues, y: yValues };
    return visualPairForRange(xValues, yValues, 0, n, target);
};

proto._lowerBound = function(sortedValues, target) {
    let lo = 0;
    let hi = sortedValues.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sortedValues[mid] < target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
};

proto._upperBound = function(sortedValues, target) {
    let lo = 0;
    let hi = sortedValues.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sortedValues[mid] <= target) lo = mid + 1;
        else hi = mid;
    }
    return lo;
};

/**
 * The present samples of a mostly-empty series, as compact arrays.
 *
 * Min/max bucket decimation is the wrong reduction here. It emits two points per
 * bucket regardless of how many are present, so a run of sixty inserted samples
 * inside a 20 000-sample trace comes back as a handful — and the trace exists to
 * show WHERE those samples are. Collecting the finite ones instead keeps every
 * position, and there are few of them by construction, so nothing is sent to
 * Plotly that a full-length array of NaN would have carried for nothing.
 *
 * Only if the present samples themselves exceed the visual budget is a stride
 * applied, which is the honest reduction for a scatter of positions.
 */
proto._buildSparseVisualData = function(timeData, values) {
    const n = Math.min(timeData?.length || 0, values?.length || 0);
    const x = [];
    const y = [];
    for (let i = 0; i < n; i++) {
        const value = values[i];
        if (!Number.isFinite(value)) continue;
        x.push(timeData[i]);
        y.push(value);
    }
    const target = this.timeseriesVisualMaxPoints;
    if (target == null || x.length <= target) return { x, y };
    const stride = Math.ceil(x.length / target);
    const thinnedX = [];
    const thinnedY = [];
    for (let i = 0; i < x.length; i += stride) {
        thinnedX.push(x[i]);
        thinnedY.push(y[i]);
    }
    return { x: thinnedX, y: thinnedY };
};

// Stairs are not a special case here, and used to be: a trace drawn with
// shape 'hv' skipped this function entirely and handed Plotly every sample it
// had, on the first draw and again on every zoom. Plotly draws 'hv' by
// expanding each point into two segments, so the same two million samples took
// about three times what the linear trace beside it took — which is exactly
// how it read to the user.
//
// A staircase says something a straight line does not only when one sample
// interval is wide enough on screen to show the horizontal run and the
// vertical jump apart. That needs a few pixels per sample, and by then the
// visible window holds far fewer samples than the budget, so it is copied out
// whole: the steps are exact, to the sample. Above it, a drawn segment is
// under a pixel wide and what reaches the screen is the min/max envelope of
// each pixel column — the same reduction, at no worse fidelity, than the
// linear traces beside it have always been given. The lazy DuckDB path has
// decimated stepped traces this way all along; this was the eager path's own
// exception.
//
// The result also carries `sampleWindow: { exact, visibleCount, visiblePositions }`
// for the Samples toggle: `exact` is read off what this function actually
// produced (the window came back at full length, so nothing was decimated),
// `visibleCount` is how many samples lie inside the visible range and
// `visiblePositions` how many distinct instants they sit at. Dots are drawn
// only on an exact window — the same one that makes stairs exact — and their
// room on screen is judged by positions (see countDistinctPositions).
proto._buildTimeseriesVisualData = function(timeData, values, visibleRange = null) {
    const n = Math.min(timeData?.length || 0, values?.length || 0);
    const withWindow = (visual, windowLength, visibleStart, visibleEnd) => {
        const exact = Math.max(visual.x?.length || 0, visual.y?.length || 0) === windowLength;
        const visibleCount = Math.max(0, visibleEnd - visibleStart);
        // Positions are only worth counting where dots could be drawn, and the
        // scan is bounded: an exact window is at most the visual budget, except
        // with downsampling off, where the row count stands in past the limit.
        const visiblePositions = exact && visibleCount <= SAMPLE_POSITION_SCAN_LIMIT
            ? countDistinctPositions(timeData, visibleStart, visibleEnd)
            : visibleCount;
        visual.sampleWindow = { exact, visibleCount, visiblePositions };
        return visual;
    };
    if (n <= 0) return withWindow({ x: timeData || [], y: values || [] }, 0, 0, 0);
    const target = this.timeseriesVisualMaxPoints;
    if (!visibleRange || visibleRange[0] == null || visibleRange[1] == null) {
        const visual = target == null
            ? { x: timeData, y: values }
            : this._downsampleTimeseries(timeData, values, target);
        return withWindow({ x: visual.x, y: visual.y }, n, 0, n);
    }

    let [minX, maxX] = visibleRange.map(value => {
        if (typeof this._coerceAxisValue === 'function') return this._coerceAxisValue(value);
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
    });
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
        const visual = target == null
            ? { x: timeData, y: values }
            : this._downsampleTimeseries(timeData, values, target);
        return withWindow({ x: visual.x, y: visual.y }, n, 0, n);
    }
    if (minX > maxX) [minX, maxX] = [maxX, minX];
    const visibleStart = this._lowerBound(timeData, minX);
    const visibleEnd = Math.max(visibleStart, Math.min(n, this._upperBound(timeData, maxX)));
    if (target == null) return withWindow({ x: timeData, y: values }, n, visibleStart, visibleEnd);
    const start = Math.max(0, visibleStart - 1);
    const end = Math.min(n, visibleEnd + 1);
    if (end - start <= 0) return withWindow({ x: timeData, y: values }, n, visibleStart, visibleEnd);

    // Decimate straight out of the source over [start, end). This used to slice
    // both arrays first, which on a zoomed-in multi-million-point trace copied
    // millions of elements per relayout event just to keep 2000 of them.
    return withWindow(visualPairForRange(timeData, values, start, end, target), end - start, visibleStart, visibleEnd);
};

proto._buildPhaseVisualSeries = function(seriesList) {
    const target = this.phaseVisualMaxPoints;
    if (target == null) return seriesList;
    const length = Math.min(...seriesList.map(series => series?.length || 0));
    if (!Number.isFinite(length) || length <= 0 || length <= target) return seriesList;
    const indexes = this._downsampleStrideIndexes(length, target);
    return seriesList.map(series => this._pickIndexed(series, indexes));
};

proto._isLazyPhaseFile = function(fileId) {
    return !!this.files.get(fileId)?.data?._duckdb;
};

proto._phaseTraceVariables = function(plot, pt) {
    if (!pt) return [];
    if (plot?.mode === 'phase3d') return [pt.x, pt.y, pt.z].filter(Boolean);
    return [pt.x, pt.y].filter(Boolean);
};

proto._phaseTargetInfo = function() {
    const configured = this.phaseVisualMaxPoints;
    if (Number.isFinite(configured) && configured > 0) {
        return { limit: Math.max(2, Math.round(configured)), capped: false };
    }
    const max = typeof this._maxPhaseDownsamplingMenuLimit === 'function'
        ? this._maxPhaseDownsamplingMenuLimit()
        : PlotManager.MAX_MENU_VISUAL_POINTS;
    return { limit: Math.max(2, max), capped: true };
};

proto._phaseTraceCacheKey = function(plot, pt, targetInfo = this._phaseTargetInfo()) {
    const fileId = pt?.fileId;
    const entry = this.files.get(fileId);
    const meta = entry?.data?._duckdb;
    const vars = this._phaseTraceVariables(plot, pt).join('\u001f');
    const transform = this._normalizeFileTransform(entry?.transform);
    const version = [
        Number(meta?.appendRows) || 0,
        Number(meta?.appendBytes) || 0,
        Number(meta?.totalRows) || '',
    ].join('\u001f');
    return [
        plot?.mode || '',
        fileId || '',
        vars,
        targetInfo.limit,
        targetInfo.capped ? 'capped' : 'exact',
        JSON.stringify(transform),
        version,
    ].join('\u001e');
};

proto._phaseCachedTrajectory = function(plot, pt, targetInfo = this._phaseTargetInfo()) {
    if (!this._isLazyPhaseFile(pt?.fileId)) return null;
    const key = this._phaseTraceCacheKey(plot, pt, targetInfo);
    const cached = pt?._lazyPhaseCache;
    return cached?.key === key ? cached : null;
};

proto._phaseVisualDataForTrace = function(plot, pt, targetInfo = this._phaseTargetInfo()) {
    const d = this.files.get(pt.fileId)?.data;
    if (!d) return null;
    const vars = this._phaseTraceVariables(plot, pt);
    if (!vars.every(name => d.variables?.[name])) return null;

    if (this._isLazyPhaseFile(pt.fileId)) {
        const cached = this._phaseCachedTrajectory(plot, pt, targetInfo);
        if (!cached) {
            const empty = new Float64Array(0);
            return plot.mode === 'phase3d'
                ? { time: empty, x: empty, y: empty, z: empty, lazyPending: true }
                : { time: empty, x: empty, y: empty, lazyPending: true };
        }
        return cached.visual;
    }

    if (plot.mode === 'phase2dt') {
        const timeVar = this._getTimeVar(pt.fileId);
        const [time, x, y] = this._buildPhaseVisualSeries([
            timeVar ? this._getTransformedTimeDataForVariable(pt.fileId, pt.x) : [],
            this._getTransformedVariableData(pt.fileId, pt.x),
            this._getTransformedVariableData(pt.fileId, pt.y),
        ]);
        return { time, x, y };
    }
    if (plot.mode === 'phase3d') {
        const [x, y, z] = this._buildPhaseVisualSeries([
            this._getTransformedVariableData(pt.fileId, pt.x),
            this._getTransformedVariableData(pt.fileId, pt.y),
            this._getTransformedVariableData(pt.fileId, pt.z),
        ]);
        return { x, y, z };
    }
    const [x, y] = this._buildPhaseVisualSeries([
        this._getTransformedVariableData(pt.fileId, pt.x),
        this._getTransformedVariableData(pt.fileId, pt.y),
    ]);
    return { x, y };
};

proto._phaseSourceTimeRange = function(fileId) {
    const entry = this.files.get(fileId);
    if (!entry?.data?._duckdb) return null;
    const transform = this._fileTransform(fileId);
    if (transform.cropStart === null && transform.cropEnd === null) return null;
    const timeVar = this._getTimeVar(fileId);
    if (!timeVar) return null;
    if (this._isGeneratedIndexTime(fileId, timeVar)) return null;
    let lo = this._parseTimeBoundary(fileId, transform.cropStart);
    let hi = this._parseTimeBoundary(fileId, transform.cropEnd);
    if (lo === null && hi === null) return null;
    const dataStart = Number(entry.data.metadata?.timeStart);
    const dataEnd = Number(entry.data.metadata?.timeEnd);
    if (lo === null) lo = Number.isFinite(dataStart) ? dataStart : -Infinity;
    if (hi === null) hi = Number.isFinite(dataEnd) ? dataEnd : Infinity;
    if (this._isElapsedTimeForVar(fileId, timeVar)) {
        const originMs = this._timeOriginMsForVar(fileId, timeVar);
        lo = Number.isFinite(lo) ? originMs + lo * 1000 : lo;
        hi = Number.isFinite(hi) ? originMs + hi * 1000 : hi;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    if (lo > hi) [lo, hi] = [hi, lo];
    return [lo, hi];
};

// `options.plain`: Map(column → signal) of columns that are not a signal's own
// values but ones read beside them (a derivative, for the state animation):
// they take the gain and the sign of `signal`, and no y offset.
proto._transformFetchedPhaseTrajectory = function(fileId, rawTime, rowIndex, rawByVar, varNames, options = {}) {
    const timeVar = this._getTimeVar(fileId);
    const transform = this._fileTransform(fileId);
    const generatedIndex = this._isGeneratedIndexTime(fileId, timeVar);
    const generatedFromDetectedTime = this._isGeneratedFromDetectedTime(fileId, timeVar);
    const cropStart = this._parseTimeBoundary(fileId, transform.cropStart);
    const cropEnd = this._parseTimeBoundary(fileId, transform.cropEnd);
    const timeShift = this._parseTimeShift(fileId, transform.timeShift);
    const cropped = cropStart !== null || cropEnd !== null;
    let lo = cropStart ?? -Infinity;
    let hi = cropEnd ?? Infinity;
    if (lo > hi) [lo, hi] = [hi, lo];

    const yOffset = transform.yOffset;
    const n = rawTime?.length || 0;
    // Preallocate typed arrays and fill by index (subarray at the end for any
    // dropped rows). Pushing into regular JS arrays and Float64Array.from-ing
    // afterwards holds ~3x the memory — enough to OOM the browser on a
    // multi-million-row lazy FFT fetch. `k` counts kept rows.
    const outTime = new Float64Array(n);
    // A text column (read for an export) keeps its text: no gain, no sign.
    const variables = this.files.get(fileId)?.data?.variables || {};
    const outCols = varNames.map(name => {
        const text = variables[name]?.dataType === 'string';
        const plain = options.plain?.has(name);
        return {
            name, text, src: rawByVar?.get(name) || null, dst: text ? new Array(n) : new Float64Array(n),
            signName: plain ? options.plain.get(name) : name,
            offset: plain ? 0 : yOffset,
        };
    });
    let k = 0;
    const generatedCalendar = generatedFromDetectedTime && this._isGeneratedCalendarTime(fileId, timeVar);
    const highResolutionCalendar = generatedCalendar && this._isHighResolutionGeneratedCalendarTime(fileId, timeVar);
    const generatedCalendarOrigin = generatedCalendar ? this._timeOriginMsForVar(fileId, timeVar) : 0;
    // Everything that is the same for every row is asked once, here, not per
    // row: on a multi-million-row lazy read the per-row questions cost seconds
    // of main thread (#174). Same expressions, same order, same numbers.
    let displayTimeOf;
    if (generatedFromDetectedTime) {
        const indexMode = this._indexTimeStepMode(fileId) === 'index';
        const step = indexMode ? NaN : this._indexTimeStepSeconds(fileId);
        displayTimeOf = indexMode
            ? (rn) => rn
            : generatedCalendar
                ? (highResolutionCalendar
                    ? (rn) => rn * step
                    : (rn) => generatedCalendarOrigin + rn * step * 1000)
                : (rn) => rn * step;
    }
    const displayRaw = generatedFromDetectedTime ? null : this._timeDisplayMapperForVar(fileId, timeVar);
    const gain = transform.gain;
    for (const col of outCols) {
        col.sign = this.isVariableSignInverted?.(fileId, col.signName) ? -1 : 1;
    }
    const numericCols = outCols.filter(col => !col.text);
    const textCols = outCols.filter(col => col.text);
    for (let i = 0; i < n; i++) {
        const displayTime = generatedFromDetectedTime
            ? displayTimeOf(Number(rowIndex?.[i]))
            : displayRaw(Number(rawTime[i]));
        if (!Number.isFinite(displayTime)) continue;
        if (cropped && (displayTime < lo || displayTime > hi)) continue;
        outTime[k] = displayTime + timeShift;
        for (let c = 0; c < numericCols.length; c++) {
            const col = numericCols[c];
            const value = col.src ? Number(col.src[i]) : NaN;
            col.dst[k] = Number.isFinite(value) ? value * gain * col.sign + col.offset : value;
        }
        for (let c = 0; c < textCols.length; c++) {
            const col = textCols[c];
            col.dst[k] = col.src ? col.src[i] ?? '' : '';
        }
        k++;
    }
    const trim = (arr) => (k === n ? arr : arr.slice(0, k));
    return {
        time: trim(outTime),
        valuesByVar: new Map(outCols.map(col => [col.name, trim(col.dst)])),
    };
};

// ─── Trace / layout builders ───────────────────────────────────

proto._buildPlotData = function(plot) {
    switch (plot.mode) {
        case 'phase2d':    return { traces: this._buildPhase2DTraces(plot),  layout: this._buildPhase2DLayout(plot)  };
        case 'phase2dt':   return { traces: this._buildPhase2DtTraces(plot), layout: this._buildPhase3DLayout(plot, true)  };
        case 'phase3d':    return { traces: this._buildPhase3DTraces(plot),  layout: this._buildPhase3DLayout(plot, false) };
        case 'state-anim': return { traces: this._buildStateAnimTraces(plot), layout: this._buildStateAnimLayout(plot) };
        default: {
            // A time-series trace breaks across its own NaN runs (always) and its
            // file's gaps (while Gaps is on); see _traceBreakIntervals.
            const tsMode = plot.mode === 'timeseries';
            const traces = plot.traces
                .map((t, idx) => {
                    if (tsMode && this._isStateBandTrace?.(t)) return this._buildStateBandTrace(t, null, plot);
                    const breaks = tsMode ? this._traceBreakIntervals(plot, t) : null;
                    const built = this._buildTimeTrace(t, null, plot, idx, breaks ? { attachSourceX: true } : {});
                    if (built && breaks) this._applyLineBreaks(built, breaks);
                    return built;
                })
                .filter(Boolean);
            return { traces, layout: this._buildTimeLayout(plot) };
        }
    }
};

// ── Timeseries ──
proto._timeseriesStackAttrs = function(plot, traceIndex = 0) {
    if (!plot?.timeseriesStacked || plot?.timeseriesY2Enabled) return {};
    return {
        stackgroup: 'timeseries-stack',
        // Each trace is min/max-downsampled independently, so their rendered
        // x coordinates do not necessarily match. Inferring zero at the other
        // traces' x positions creates false vertical drops in oscillatory
        // signals. Interpolation preserves the continuous stacked envelope;
        // explicit zero-padding below still handles genuinely disjoint support.
        stackgaps: 'interpolate',
        // The first CURVE fills to zero; a state band ahead of it in the list
        // is not in the stack.
        fill: (plot.traces || []).slice(0, traceIndex).some(t => !this._isStateBandTrace?.(t)) ? 'tonexty' : 'tozeroy',
    };
};

proto._traceYAxis = function(traceState, plot = null) {
    return plot?.timeseriesY2Enabled && traceState?.axis === 'y2' ? 'y2' : 'y';
};

proto._timeseriesTraceSupport = function(traceState) {
    if (!traceState) return null;
    const timeData = this._getTransformedTimeDataForVariable(traceState.fileId, traceState.varName);
    const values = this._getTransformedVariableData(traceState.fileId, traceState.varName);
    const n = Math.min(timeData?.length || 0, values?.length || 0);
    if (!n) return null;

    const hasFinitePoint = (index) =>
        Number.isFinite(Number(timeData[index])) && Number.isFinite(Number(values[index]));
    let first = -1;
    let last = -1;
    for (let i = 0; i < n; i++) {
        if (hasFinitePoint(i)) {
            first = i;
            break;
        }
    }
    for (let i = n - 1; i >= 0; i--) {
        if (hasFinitePoint(i)) {
            last = i;
            break;
        }
    }
    if (first < 0 || last < 0) return null;
    return {
        startX: Number(timeData[first]),
        endX: Number(timeData[last]),
        startY: Number(values[first]),
        endY: Number(values[last]),
    };
};

proto._timeseriesStackPaddingEpsilon = function(boundaries, visual) {
    const values = [];
    for (const value of boundaries || []) {
        const n = Number(value);
        if (Number.isFinite(n)) values.push(n);
    }
    for (const value of visual?.x || []) {
        const n = Number(value);
        if (Number.isFinite(n)) values.push(n);
    }
    if (!values.length) return 1e-9;
    values.sort((a, b) => a - b);
    let minGap = Infinity;
    for (let i = 1; i < values.length; i++) {
        const gap = values[i] - values[i - 1];
        if (gap > 0 && gap < minGap) minGap = gap;
    }
    const span = values[values.length - 1] - values[0];
    const scale = Number.isFinite(minGap) ? minGap : (span > 0 ? span : Math.max(1, Math.abs(values[0])));
    const ulpGuard = Number.EPSILON * Math.max(1, Math.abs(values[0]), Math.abs(values[values.length - 1])) * 16;
    return Math.max(scale * 1e-9, ulpGuard, 1e-12);
};

proto._timeseriesStackBoundaryTimes = function(plot) {
    if (!plot?.timeseriesStacked) return [];
    const boundaries = new Set();
    for (const trace of plot.traces || []) {
        if (!this._isVisible(trace)) continue;
        if (this._isStateBandTrace?.(trace)) continue;
        const support = this._timeseriesTraceSupport(trace);
        if (!support) continue;
        boundaries.add(support.startX);
        boundaries.add(support.endX);
    }
    return [...boundaries].filter(Number.isFinite).sort((a, b) => a - b);
};

proto._applyTimeseriesStackZeroPadding = function(plot, traceState, visual) {
    if (!plot?.timeseriesStacked || !visual?.x?.length || !visual?.y?.length) return visual;
    const support = this._timeseriesTraceSupport(traceState);
    if (!support) return visual;
    const boundaries = this._timeseriesStackBoundaryTimes(plot);
    if (!boundaries.length) return visual;
    const epsilon = this._timeseriesStackPaddingEpsilon(boundaries, visual);

    const points = [];
    const addPoint = (x, y, order = 1) => {
        const xn = Number(x);
        const yn = Number(y);
        if (!Number.isFinite(xn) || !Number.isFinite(yn)) return;
        points.push({ x: xn, y: yn, order });
    };

    for (let i = 0; i < Math.min(visual.x.length, visual.y.length); i++) {
        addPoint(visual.x[i], visual.y[i], 1);
    }

    addPoint(support.startX, support.startY, 1);
    addPoint(support.endX, support.endY, 1);

    const previousBoundary = [...boundaries].reverse().find(x => x < support.startX);
    const nextBoundary = boundaries.find(x => x > support.endX);
    const supportSpan = support.endX - support.startX;
    const boundedOffset = (neighborGap) => {
        const limits = [epsilon];
        if (Number.isFinite(neighborGap) && neighborGap > 0) limits.push(neighborGap / 4);
        if (Number.isFinite(supportSpan) && supportSpan > 0) limits.push(supportSpan / 4);
        return Math.max(0, Math.min(...limits.filter(value => Number.isFinite(value) && value > 0)));
    };

    if (Number.isFinite(previousBoundary)) {
        const offset = boundedOffset(support.startX - previousBoundary);
        addPoint(support.startX - offset, 0, 0);
    }
    if (Number.isFinite(nextBoundary)) {
        const offset = boundedOffset(nextBoundary - support.endX);
        addPoint(support.endX + offset, 0, 2);
    }

    for (const x of boundaries) {
        if (x < support.startX || x > support.endX) addPoint(x, 0, 1);
    }

    points.sort((a, b) => (a.x - b.x) || (a.order - b.order));

    const outX = [];
    const outY = [];
    for (const point of points) {
        const last = outX.length - 1;
        if (last >= 0 && outX[last] === point.x && outY[last] === point.y) continue;
        outX.push(point.x);
        outY.push(point.y);
    }
    return { x: outX, y: outY };
};

// Which variables are drawn as stairs unless the trace overrides it. Booleans,
// because a level holds until it flips; and the time-axis sample index, because
// between two samples there is no fractional sample — a ramp would invent one,
// while a step shows a repeated timestamp as the vertical jump it really is.
// Shared with _traceIsStepped so the drawing and the legend menu cannot disagree.
proto._variableDefaultsToStairs = function(variable) {
    if (!variable) return false;
    if (variable.dataType === 'boolean') return true;
    // A rate held over the interval it was measured on (a Data tool): each
    // value stands until the next, which is what stairs draw.
    if (variable.heldSteps === true) return true;
    return variable.timeAxisIndex === true && (variable.timeAxisKind || 'index') === 'index';
};

// ── Telling one run from another ─────────────────────────────────────────────
/**
 * A file's parameters: the values that are fixed for the whole run.
 *
 * Two shapes reach this. An OpenModelica result marks them `parameter`;
 * a CSV cannot, so a column that never changes is one — which is how a
 * sweep recorded as CSV columns (Kp, Ki, Kd repeated on every row) is
 * read the same way as the .mat it came from.
 */
proto._fileParameters = function(fileId) {
    const variables = this.files.get(fileId)?.data?.variables || {};
    const out = {};
    for (const [name, variable] of Object.entries(variables)) {
        if (variable?.kind === 'abscissa') continue;
        if (variable?.kind !== 'parameter' && variable?.isConstant !== true) continue;
        const value = variable.data?.[0];
        if (value === undefined) continue;
        out[name] = value;
    }
    return out;
};

// Recomputed when the set of loaded files changes, not per hover: the
// answer is about the files, and a hover template is built per trace.
proto._distinguishingParameterNames = function() {
    // `!== false` rather than a truthiness test: a harness that installs this
    // mixin without the PlotManager class has no flag at all, and the feature
    // is on by default.
    if (this.hoverRunParameters === false || this.files.size < 2) return [];
    const signature = [...this.files.keys()].join('\u0000');
    if (this._runParameterCache?.signature === signature) return this._runParameterCache.names;
    const names = distinguishingParameterNames(
        [...this.files.keys()].map(fileId => ({ fileId, parameters: this._fileParameters(fileId) })),
    );
    this._runParameterCache = { signature, names };
    return names;
};

/** `Kp=2.5 · Ki=0.1` for one file, or '' when there is nothing to say. */
proto._runParameterLabel = function(fileId) {
    const names = this._distinguishingParameterNames();
    if (!names.length) return '';
    // Short, because this rides along in a hover: five significant digits
    // is the app's own reading of "enough to tell two runs apart".
    return runParameterLabel(names, this._fileParameters(fileId),
        value => (Number.isFinite(Number(value)) ? String(Number(Number(value).toPrecision(5))) : String(value)));
};

proto._buildTimeTrace = function(t, visibleRange = null, plot = null, traceIndex = 0, options = {}) {
    const fileData = this.files.get(t.fileId)?.data;
    if (!fileData) return null;
    const variable = fileData.variables[t.varName];
    if (!variable) return null;
    // A text column is a state band (state-band-methods.js), drawn on a time
    // series only.
    if (this._isStateBandVariable?.(variable)) {
        return plot?.mode === 'timeseries' ? this._buildStateBandTrace(t, visibleRange, plot) : null;
    }
    const timeVar  = this._getTimeVar(t.fileId);
    const timeData = this._getTransformedTimeDataForVariable(t.fileId, t.varName);
    const values   = this._getTransformedVariableData(t.fileId, t.varName);
    // The hover's TIME format follows the panel axis (the primary trace's file), so
    // a secondary trace sharing that axis — e.g. a numeric seconds trace under a
    // Duration axis — reads in the axis format, not its own file's default. The
    // plotted x values (timeData/plotX below) stay the trace's own.
    const primaryTimeTrace = plot?.traces?.[0] || t;
    const primaryTimeVar = this._getTimeVar(primaryTimeTrace.fileId);
    const timeMode = this._timeDisplayModeForVar(primaryTimeTrace.fileId, primaryTimeVar);
    const generatedIndexAxis = this._isGeneratedIndexTime(primaryTimeTrace.fileId, primaryTimeVar);
    const generatedCalendarAxis = this._isGeneratedCalendarTime(primaryTimeTrace.fileId, primaryTimeVar);
    const highResolutionCalendarAxis = this._isHighResolutionGeneratedCalendarTime(primaryTimeTrace.fileId, primaryTimeVar);
    // Duration vs seconds is a PANEL consensus (order-independent), so the hover's
    // time format matches the shared axis: duration only when every overlaid trace
    // is duration; any seconds trace ⇒ this hover reads in plain seconds too.
    const durationAxis = this._resolvePanelTimeAxis(
        (plot?.traces || [t]).map(tr => tr.fileId),
    ).effectiveDisplay === 'duration';
    const timeUnit = generatedIndexAxis
        ? (generatedCalendarAxis ? 'datetime' : (durationAxis ? 'duration' : 'index'))
        : (timeMode === 'calendar'
            ? 'datetime'
            : (durationAxis ? 'duration' : (timeMode === 'elapsedSeconds' ? 's' : (primaryTimeVar ? this._extractUnit(primaryTimeVar.description) : 's'))));
    const unit     = this._extractUnit(variable.description);
    const name     = this._traceName(t.varName, t.fileId);
    // A long name wraps to the plot's width on its way to Plotly
    // (utils/plot-text-fit.js, src/vendor/plotly.js), as in every plot.
    const hoverName = this._escapeHTML(this._traceName(t.varName, t.fileId, { units: false }));
    // What tells this run from the others on the panel. Empty unless two files
    // are loaded and something actually differs between them, so an ordinary
    // single-file hover is unchanged (#51).
    const runParams = this._runParameterLabel(t.fileId);
    const runSuffix = runParams ? `<br><i>${this._escapeHTML(runParams)}</i>` : '';
    const hoverTimeUnit = this._escapeHTML(timeUnit);
    const primaryCalendarTimeFormat = this._calendarTimeFormat(primaryTimeTrace.fileId, primaryTimeVar);
    const calendarHoverFormat = this._calendarTickFormat(primaryTimeTrace.fileId, primaryTimeVar);
    const durationFractionDigits = this._durationFractionDigits(t.fileId);
    const stackAttrs = this._timeseriesStackAttrs(plot, traceIndex);
    const yaxis = this._traceYAxis(t, plot);
    // A numeric time axis is written by the readout (utils/hover-readout.js):
    // "627.4 µs", with the digits the axis resolution needs so two samples
    // never read the same. A calendar, a duration or a row index keeps its own
    // format — those are not quantities with a unit to prefix.
    const numericTimeReadout = !highResolutionCalendarAxis && timeMode !== 'calendar'
        && !durationAxis && timeUnit !== 'index';
    const hoverX = highResolutionCalendarAxis
        ? `<b>Time</b> = %{customdata}<br>`
        : timeMode === 'calendar'
        ? `<b>Time</b> = %{x|${calendarHoverFormat}}<br>`
        : (durationAxis
            ? `<b>Elapsed</b> = %{customdata}<br>`
            : (numericTimeReadout
                ? ''
                // Digits from the axis itself, not a constant: four of them
                // turn sample 12345 of an index axis into "1.234e+4".
                : `<b>Time [${hoverTimeUnit}]</b> = %{x:${hoverNumberFormat(timeData)}}<br>`));
    const valueUnitText = unit ? ` ${this._escapeHTML(unit)}` : '';
    const hoverReadout = {
        lines: [
            ...(numericTimeReadout
                ? [{ label: '<b>Time</b>', source: 'x', unit: timeUnit, resolution: hoverAxisResolution(timeData, fileData._duckdb?.totalRows) }]
                : []),
            { label: `<b>${hoverName}</b>`, source: 'y', unit },
        ],
        fallback: `${numericTimeReadout ? `<b>Time</b> = %{x:${hoverNumberFormat(timeData)}}${timeUnit ? ` ${hoverTimeUnit}` : ''}<br>` : ''}`
            + `<b>${hoverName}</b> = %{y:.4~g}${valueUnitText}`,
    };

    if (variable.kind === 'parameter') {
        const tStart = timeData.length ? timeData[0] : 0;
        const tEnd   = timeData.length ? timeData[timeData.length - 1] : 1;
        const yValue = values.length ? values[0] : variable.data[0];
        return {
            x: this._plotlyTimeArray(t.fileId, [tStart, tEnd], timeVar), y: [yValue, yValue],
            name, type: 'scatter', mode: 'lines',
            visible: t.visible ?? true,
            yaxis,
            line: { color: t.color, width: 1.5, dash: 'dash' },
            ...stackAttrs,
            hovertemplate: `${hoverX}${HOVER_READOUT_TOKEN}${runSuffix}<extra></extra>`,
            _hoverReadout: hoverReadout,
            ...(highResolutionCalendarAxis
                ? { customdata: [tStart, tEnd].map(value => this._formatGeneratedCalendarDateTime(
                    t.fileId,
                    value,
                    timeVar,
                    primaryCalendarTimeFormat,
                )) }
                : durationAxis
                    ? { customdata: [tStart, tEnd].map(value => this._formatElapsedDateTime(value, durationFractionDigits)) }
                    : {}),
        };
    }
    // Per-trace line shape overrides the default, set from the legend context
    // menu for discrete-looking real variables.
    const isStep = t.lineShape ? t.lineShape === 'hv' : this._variableDefaultsToStairs(variable);
    // A series of events (the interarrival time between edges, a Data tool) is
    // NaN everywhere but at the events: each of them is a lone sample that a
    // line never draws, so it is drawn as dots, reduced like the markers-only
    // trace below.
    const eventSamples = !t.markersOnly && !!variable.eventSamples;
    const sparse = !!t.markersOnly || eventSamples;
    // A markers-only trace (the data-tool preview of the samples a fill would add)
    // is mostly NaN by construction, and min/max bucket decimation would throw
    // away the few points that ARE there — losing exactly the positions the trace
    // exists to show. It gets its own reduction, over the present samples only.
    const fullVisualCacheable = !visibleRange
        && !sparse
        && !plot?.timeseriesStacked;
    const cachedFullVisual = fullVisualCacheable
        && t._fullVisualCache?.timeData === timeData
        && t._fullVisualCache?.values === values
        && t._fullVisualCache?.target === this.timeseriesVisualMaxPoints
        ? t._fullVisualCache.visual
        : null;
    const baseVisual = sparse
        ? this._buildSparseVisualData(timeData, values)
        : (cachedFullVisual || this._buildTimeseriesVisualData(timeData, values, visibleRange));
    if (fullVisualCacheable && !cachedFullVisual) {
        // Mode changes preserve trace state. Reuse the already computed
        // full-series screen overview when entering FFT instead of rescanning a
        // multi-GB decoded signal merely to draw the same 2,000-point envelope.
        // Non-enumerable: session serialization must never walk the source
        // typed arrays retained only as cache identity guards.
        Object.defineProperty(t, '_fullVisualCache', {
            configurable: true,
            writable: true,
            value: {
                timeData,
                values,
                target: this.timeseriesVisualMaxPoints,
                visual: baseVisual,
            },
        });
    }
    const visual = this._applyTimeseriesStackZeroPadding(plot, t, baseVisual);
    const showSampleDots = this._timeseriesSampleMarkersShown(plot, t, baseVisual);
    // Repeated toggle on top of Samples: rings on the dots that share an instant.
    const repeatedDecoration = showSampleDots && plot?.showRepeated && this._repeatedSampleDecoration
        ? this._repeatedSampleDecoration(t, this._repeatedRunLengthsForPoints(timeData, baseVisual.x))
        : null;
    // WebGL earns its keep when there are a lot of points ON SCREEN, and what
    // reaches Plotly is the decimated trace — ~2,000 points for the visible
    // window, whatever the file holds. Judging by the SOURCE length instead
    // built a GL context per redraw to draw a couple of thousand points: on a
    // minute of audio a CPU profile put a live preview's whole cost there,
    // outside JavaScript, and forcing the same redraw through SVG took it from
    // 3.5 s to 0.2 s. With the visual limit turned off (or set above the
    // threshold) the full series really is drawn, and GL is chosen again.
    // Step traces stay on the SVG path. scattergl does accept 'hv' — it draws
    // it by doubling the points — but every downsampling limit the menu offers
    // (2k…10k) keeps a trace under the GL threshold anyway, so this decides
    // only the "no downsampling" case, which is not this function's problem.
    const drawnPoints = Math.max(visual.x?.length || 0, visual.y?.length || 0);
    const useGL = !isStep && drawnPoints >= PlotManager.GL_POINT_THRESHOLD;
    const plotX = this._plotlyTimeArray(t.fileId, visual.x, timeVar);
    const customdata = highResolutionCalendarAxis
        ? Array.from(visual.x || [], value => this._formatGeneratedCalendarDateTime(
            t.fileId,
            value,
            timeVar,
            primaryCalendarTimeFormat,
        ))
        : durationAxis
        ? Array.from(visual.x || [], value => this._formatElapsedDateTime(value, durationFractionDigits))
        : undefined;
    const line = useGL
        ? { color: t.color, width: 1.5 }
        : { color: t.color, width: 1.5, shape: isStep ? 'hv' : 'linear' };
    // Set only by the data-tool preview, which draws a curve that does not exist
    // yet and must not read as a real trace.
    if (t.dash) line.dash = t.dash;
    if (t.markersOnly) {
        return {
            x: plotX, y: visual.y,
            name, type: 'scatter', mode: 'markers',
            visible: t.visible ?? true,
            yaxis,
            // Open circles: they sit ON the original curve without hiding the
            // sample underneath, which is the comparison being invited.
            marker: { color: t.color, size: 7, symbol: 'circle-open', line: { color: t.color, width: 1.6 } },
            ...(customdata ? { customdata } : {}),
            hovertemplate: `${hoverX}${HOVER_READOUT_TOKEN}${runSuffix}<extra></extra>`,
            _hoverReadout: hoverReadout,
        };
    }
    if (eventSamples) {
        return {
            x: plotX, y: visual.y,
            name, type: useGL ? 'scattergl' : 'scatter', mode: 'markers',
            visible: t.visible ?? true,
            yaxis,
            marker: { color: t.color, size: 5 },
            ...stackAttrs,
            ...(customdata ? { customdata } : {}),
            hovertemplate: `${hoverX}${HOVER_READOUT_TOKEN}${runSuffix}<extra></extra>`,
            _hoverReadout: hoverReadout,
        };
    }
    return {
        x: plotX, y: visual.y,
        name, type: plot?.timeseriesStacked ? 'scatter' : (useGL ? 'scattergl' : 'scatter'),
        mode: showSampleDots ? 'lines+markers' : 'lines',
        visible: t.visible ?? true,
        yaxis,
        line,
        // Carried whenever the Samples toggle is on, dots or not, so the zoom
        // restyle can switch `mode` alone and every trace has a marker to show.
        ...(this._timeseriesSamplesEnabled(plot)
            ? { marker: repeatedDecoration?.marker || this._timeseriesSampleMarker(t) }
            : {}),
        ...(repeatedDecoration ? { text: repeatedDecoration.text } : {}),
        ...stackAttrs,
        ...(customdata ? { customdata } : {}),
        // Numeric, pre-Plotly x aligned 1:1 with y — the FFT pane uses it to
        // locate sampling gaps for line breaks, then strips it before Plotly
        // sees the trace. Never emitted in timeseries mode.
        ...(options.attachSourceX ? { __srcX: visual.x } : {}),
        hovertemplate: `${hoverX}${HOVER_READOUT_TOKEN}${repeatedDecoration ? '%{text}' : ''}${runSuffix}<extra></extra>`,
        _hoverReadout: hoverReadout,
    };
};

// ── Samples toggle (docs/sample-markers-design.md) ──
// Whether the panel asks for sample dots at all. Stacked panels do not: the
// drawn y there is cumulative, so a dot would not sit on the sample.
proto._timeseriesSamplesEnabled = function(plot) {
    return plot?.mode === 'timeseries' && !!plot.showSamples && !plot.timeseriesStacked;
};

// Whether trace `t` can ever carry dots. A lazy (DuckDB) file does when its
// signal can be read from the file: zoomed in, the window comes back as its
// rows (see _lazyCacheResult). One that exists only over the overview in
// memory has no rows to mark. A markers-only preview has its own markers,
// and a parameter is a constant drawn as two points, not samples.
proto._timeseriesSampleMarkersEligible = function(plot, t) {
    if (!this._timeseriesSamplesEnabled(plot) || !t || t.markersOnly) return false;
    const data = this.files.get(t.fileId)?.data;
    if (!data) return false;
    const variable = data.variables?.[t.varName];
    if (data._duckdb) {
        const source = data._duckdb.source;
        const readable = source?.hasSqlValue
            ? source.hasSqlValue(variable)
            : !!(variable?._duckdbCol || variable?._duckdbExpr);
        if (!readable) return false;
    }
    if (this._isStateBandVariable?.(variable)) return false;
    // A series of events is drawn as dots already.
    if (variable?.eventSamples) return false;
    return variable?.kind !== 'parameter';
};

// Decide, and remember, whether `t` shows dots for the window `visual` was
// built from. The previous answer is kept per trace (a WeakMap, so it never
// reaches a session file) because the threshold has hysteresis.
proto._timeseriesSampleMarkersShown = function(plot, t, visual) {
    if (!this._timeseriesSampleMarkersEligible(plot, t)) {
        plot?._sampleMarkerState?.delete(t);
        return false;
    }
    if (!plot._sampleMarkerState) plot._sampleMarkerState = new WeakMap();
    // A lazy trace is first drawn from the overview in memory, a sample of
    // the file that can look "exact" over a narrow window: only rows read
    // from the file count.
    const lazy = !!this.files.get(t.fileId)?.data?._duckdb;
    const shown = sampleMarkersVisible({
        exact: !!visual?.sampleWindow?.exact && (!lazy || !!visual.sampleWindow.fromFile),
        visiblePositions: visual?.sampleWindow?.visiblePositions,
        plotWidthPx: plot.div?._fullLayout?.xaxis?._length,
        wasShown: plot._sampleMarkerState.get(t) === true,
        minPxOn: PlotManager.SAMPLE_MARKERS_MIN_PX_ON,
        minPxOff: PlotManager.SAMPLE_MARKERS_MIN_PX_OFF,
    });
    plot._sampleMarkerState.set(t, shown);
    return shown;
};

proto._timeseriesSampleMarker = function(t) {
    return { color: t.color, size: PlotManager.SAMPLE_MARKER_SIZE };
};

/**
 * The title of a time pane's Y axis: the one curve drawn against it names it,
 * with its unit; several curves, or none, leave it blank — their names are in
 * the legend.
 *
 * A state band has its own lane, not a Y axis, so it does not count for the
 * "one curve names the axis" rule.
 */
proto._timeseriesAxisTitle = function(plot, axis = 'y') {
    const curves = (plot?.traces || []).filter(trace => (
        !this._isStateBandTrace?.(trace) && this._traceYAxis(trace, plot) === axis
    ));
    if (curves.length !== 1) return '';
    const trace = curves[0];
    const variable = this.files.get(trace.fileId)?.data?.variables?.[trace.varName];
    const unit = variable ? this._extractUnit(variable.description) : '';
    const label = this._variableLabel(trace.varName, trace.fileId);
    // A title too long for its axis is shortened on its way to Plotly
    // (utils/plot-text-fit.js), as in every plot.
    return unit ? `${label} [${unit}]` : label;
};

/**
 * What a chart's axis titles have to become, as a relayout update, or an empty
 * object when they already say the right thing.
 *
 * A rename relabels the curves in place instead of rebuilding the panel
 * (relabelTimeseriesTraces), and the Y axis carries the name of the one curve
 * drawn against it: without this the axis would keep the old name while the
 * legend shows the new one.
 */
proto._timeseriesAxisTitleUpdate = function(plot, div = plot?.div) {
    const layout = div?._fullLayout;
    if (!layout) return {};
    const update = {};
    for (const [axis, key] of [['y', 'yaxis'], ['y2', 'yaxis2']]) {
        if (!layout[key]) continue;
        if (axis === 'y2' && !plot?.timeseriesY2Enabled) continue;
        const wanted = this._timeseriesAxisTitle(plot, axis);
        const shown = layout[key].title?.text ?? '';
        if (shown !== wanted) update[`${key}.title.text`] = wanted;
    }
    return update;
};

proto._buildTimeLayout = function(plot, options = {}) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const margin = this._marginConfig();
    margin.b += 6;
    const firstTrace = plot.traces[0];
    const firstFileId = firstTrace?.fileId || this.activeFileId;
    const firstTimeVar = firstFileId ? this._getTimeVar(firstFileId) : this._getTimeVar();
    const firstTimeMode = this._timeDisplayModeForVar(firstFileId, firstTimeVar);
    const generatedCalendarAxis = this._isGeneratedCalendarTime(firstFileId, firstTimeVar);
    // Duration vs seconds is a PANEL consensus (order-independent): the shared axis
    // renders as duration (hh:mm:ss) only when EVERY overlaid trace is duration; any
    // seconds trace ⇒ plain linear seconds. Replaces the old "primary trace wins".
    const visibleFileIds = plot.traces.filter(t => this._isVisible(t)).map(t => t.fileId);
    const panelDisplay = this._resolvePanelTimeAxis(
        visibleFileIds.length ? visibleFileIds : plot.traces.map(t => t.fileId),
    ).effectiveDisplay;
    const timeTitle = this._timeAxisTitleForVar(firstFileId, firstTimeVar, 'Time', panelDisplay);
    // Analysis views can render a deliberately bounded slice of a multi-GB
    // signal. Reusing the normal layout must not then rescan every source time
    // merely to rediscover the x extent: the caller already knows that slice.
    const boundedTimeRange = Array.isArray(options.timeRange)
        && options.timeRange.length >= 2
        && options.timeRange.every(value => Number.isFinite(Number(value)))
        ? options.timeRange.map(Number)
        : null;
    const timeExtentInput = boundedTimeRange
        ? boundedTimeRange
        : plot.traces.map(t => this._getTransformedTimeDataForVariable(t.fileId, t.varName));
    const xAxisMode = firstTimeMode === 'calendar' || generatedCalendarAxis
        ? this._calendarAxisConfig(firstFileId, firstTimeVar, timeExtentInput)
        : (panelDisplay === 'duration'
            ? this._elapsedDateTimeAxisConfig(timeExtentInput, firstFileId)
            : { type: 'linear' });
    const xExtent = boundedTimeRange
        ? this._finiteExtent([boundedTimeRange])
        : this._finiteExtent(plot.traces
            .filter(t => this._isVisible(t))
            .map(t => this._getTransformedTimeDataForVariable(t.fileId, t.varName)), { cache: true });
    const xRange = xExtent ? this._exactRange(xExtent.min, xExtent.max) : null;
    const xRangeConfig = xRange
        ? {
            range: firstTimeMode === 'calendar' || generatedCalendarAxis
                ? this._plotlyTimeArray(firstFileId, xRange, firstTimeVar)
                : xRange,
            autorange: false,
        }
        : {};
    const yTitle = this._timeseriesAxisTitle(plot, 'y');
    const y2Title = plot.timeseriesY2Enabled ? this._timeseriesAxisTitle(plot, 'y2') : '';
    // Log Y is a time-series view setting. The analysis modes (and the 2D
    // fit's time pane) draw their time pane through this builder too, linear.
    const timeLogY = plot.mode === 'timeseries' && !!this._axisIsLog?.(plot, 'y');
    const timeLogY2 = plot.mode === 'timeseries' && !!this._axisIsLog?.(plot, 'y2');
    if (plot.timeseriesY2Enabled) margin.r = Math.max(margin.r || 0, 56);

    const layout = {
        paper_bgcolor: bg, plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: true,
        xaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false,
                 ...xAxisMode,
                 ...xRangeConfig,
                 title: { text: timeTitle, font: { size: 10 } } },
        yaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false,
                 type: timeLogY ? 'log' : 'linear',
                 title: yTitle ? { text: yTitle, font: { size: 10 } } : { text: '' } },
        legend: this._legendConfig(legendBg, gridColor),
        margin,
        autosize:  true,
        hovermode: this.hoverProximity ? 'closest' : 'x',
    };
    if (plot.timeseriesY2Enabled) {
        layout.yaxis2 = {
            overlaying: 'y',
            side: 'right',
            showgrid: false,
            linecolor: gridColor,
            tickcolor: gridColor,
            zeroline: false,
            type: timeLogY2 ? 'log' : 'linear',
            title: y2Title ? { text: y2Title, font: { size: 10 } } : { text: '' },
        };
    }
    // Gap bands (timeseries only; the FFT/histogram/heatmap panes that also
    // call this builder set their own shapes afterward). The NaN/Inf strip and
    // the Repeated bars need the laid-out axis, so the refresh that follows the
    // first draw adds them.
    if (plot.mode === 'timeseries' && plot.showGaps) {
        const { items, overflow } = this._gapBandItemsForView(plot, null);
        if (!overflow) layout.shapes = this._adaptiveGapBandShapes(plot, items);
    }
    // State bands: their lanes under the curves (no band: layout unchanged).
    if (plot.mode === 'timeseries') this._applyStateBandLayout?.(plot, layout);
    return layout;
};

// ── Phase 2D ──
// Whether a 2D pair trace of `len` points should render with WebGL. Marker
// displays use WebGL for any non-empty trace because SVG creates one DOM node
// per point; line-only displays stay SVG until the usual large-trace threshold.
proto._phase2dUseGL = function(len, showMarkers) {
    const pointCount = len || 0;
    if (showMarkers) return pointCount > 0;
    return pointCount >= PlotManager.GL_POINT_THRESHOLD;
};

proto._buildPhase2DTraces = function(plot) {
    // Display mode (Lines / Points / Lines+points) and marker options come from
    // the phase2d state (TODO 10); default to the legacy line trajectory.
    const state = this._ensurePhase2dState ? this._ensurePhase2dState(plot) : null;
    const mode = this._phase2dPlotlyMode ? this._phase2dPlotlyMode(state) : 'lines';
    const showMarkers = this._phase2dShowsMarkers ? this._phase2dShowsMarkers(state) : false;
    const traces = plot.phaseTraces.map(pt => {
        // In an active Selección the scatter shows only the selected window
        // (range-limited visual); otherwise the normal downsampled trajectory.
        const visual = (this._phase2dRangeLimitedVisual
            ? this._phase2dRangeLimitedVisual(plot, pt) : null)
            || this._phaseVisualDataForTrace(plot, pt);
        if (!visual) return null;
        const len = Math.max(visual.x?.length || 0, visual.y?.length || 0);
        const useGL = this._phase2dUseGL(len, showMarkers);
        const name = this._phaseTraceName(plot, pt);
        const trace = {
            x: visual.x, y: visual.y,
            name,
            type: useGL ? 'scattergl' : 'scatter', mode,
            visible: pt.visible ?? true,
            line: { color: pt.color, width: 1.5 },
            ...this._phaseHoverReadout(pt, name, [[pt.x, 'x'], [pt.y, 'y']]),
        };
        if (showMarkers) {
            trace.marker = { color: pt.color, size: state?.markerSize ?? 4, opacity: state?.markerOpacity ?? 0.65 };
        }
        return trace;
    }).filter(Boolean);
    // Fit curves (TODO 10): appended AFTER the data traces and BEFORE the origin
    // cross, so the trace order is [data…, fit…, origin]. Callers that map a
    // plot trace index back to a phaseTraces index must account for these.
    if (state?.fitEnabled && this._buildPhase2dFitCurveTraces) {
        for (const fitTrace of this._buildPhase2dFitCurveTraces(plot)) traces.push(fitTrace);
    }
    // A log axis has no 0, so the origin cross has nowhere to sit. It stays in
    // the data (callers count it as the last trace) but is not drawn.
    const origin = this._originCross2D();
    if (this._axisIsLog?.(plot, 'x') || this._axisIsLog?.(plot, 'y')) origin.visible = false;
    traces.push(origin);
    return traces;
};

/** Small cross marker at (0,0) used as origin indicator for 2D plots. */
proto._originCross2D = function() {
    const { fontColor } = this._colors();
    // 'cross-thin-open' is a thin + glyph; size controls overall length,
    // marker.line.width controls stroke thickness. Color follows theme.
    return {
        x: [0], y: [0], type: 'scatter', mode: 'markers',
        marker: { symbol: 'cross-thin-open', size: 20, color: fontColor,
                  line: { color: fontColor, width: 1.2 } },
        showlegend: false, hoverinfo: 'skip', name: '__origin__',
    };
};

proto._buildPhase2DLayout = function(plot) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const first = plot.phaseTraces[0] || {};
    const multiTrace = plot.phaseTraces.length > 1;
    const xu = this._varUnit(first.x, first.fileId);
    const yu = this._varUnit(first.y, first.fileId);
    const xLabel = this._variableLabel(first.x, first.fileId);
    const yLabel = this._variableLabel(first.y, first.fileId);
    const xArrays = [];
    const yArrays = [];
    for (const pt of plot.phaseTraces) {
        if (!this._isVisible(pt)) continue;
        const visual = this._phaseVisualDataForTrace(plot, pt);
        if (!visual) continue;
        xArrays.push(visual.x);
        yArrays.push(visual.y);
    }
    const xLog = this._axisIsLog(plot, 'x');
    const yLog = this._axisIsLog(plot, 'y');
    const xExtent = this._extentInAxisUnits(this._finiteExtent(xArrays, { positive: xLog }), xLog);
    const yExtent = this._extentInAxisUnits(this._finiteExtent(yArrays, { positive: yLog }), yLog);
    const xRangeConfig = xExtent ? { range: this._padAxisRange(xExtent, xLog), autorange: false } : {};
    const yRangeConfig = yExtent ? { range: this._padAxisRange(yExtent, yLog), autorange: false } : {};
    return {
        paper_bgcolor: bg, plot_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: true,
        legend: this._legendConfig(legendBg, gridColor),
        xaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false,
                 type: xLog ? 'log' : 'linear',
                 ...xRangeConfig,
                 title: { text: multiTrace ? 'x' : (xu ? `${xLabel} [${xu}]` : (xLabel || 'X')), font: { size: 10 } } },
        yaxis: { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor, zeroline: false,
                 type: yLog ? 'log' : 'linear',
                 ...yRangeConfig,
                 title: { text: multiTrace ? 'y' : (yu ? `${yLabel} [${yu}]` : (yLabel || 'Y')), font: { size: 10 } },
                 ...(plot.equalAspect2D ? { scaleanchor: 'x', scaleratio: 1 } : {}) },
        margin: { l: 60, r: 15, t: 10, b: 50 },
        autosize: true, hovermode: 'closest',
    };
};

// ── Phase 2D+t: x=var1, y=time, z=var2 ──
proto._phase2DtHighResolutionTimeCustomData = function(plot, pt, timeValues) {
    const timeVar = this._getTimeVar(pt.fileId);
    if (!this._isHighResolutionGeneratedCalendarTime(pt.fileId, timeVar)) return null;
    const primary = plot?.phaseTraces?.[0] || pt;
    const primaryTimeVar = this._getTimeVar(primary.fileId);
    const calendarTimeFormat = this._calendarTimeFormat(primary.fileId, primaryTimeVar);
    return Array.from(timeValues || [], value => this._formatGeneratedCalendarDateTime(
        pt.fileId,
        value,
        timeVar,
        calendarTimeFormat,
    ));
};

proto._buildPhase2DtTraces = function(plot) {
    return plot.phaseTraces.map(pt => {
        const d = this.files.get(pt.fileId)?.data;
        const timeVar = this._getTimeVar(pt.fileId);
        if (!d) return null;
        const visual = this._phaseVisualDataForTrace(plot, pt);
        if (!visual) return null;
        const name = this._phaseTraceName(plot, pt);
        const customdata = this._phase2DtHighResolutionTimeCustomData(plot, pt, visual.time);
        const highResolutionHover = {
            ...(customdata ? { customdata } : {}),
            ...this._phaseHoverReadout(pt, name, [[pt.x, 'y'], [pt.y, 'z']], { withTime: true, highResolutionTime: !!customdata }),
        };
        return {
            x: this._plotlyTimeArray(pt.fileId, visual.time, timeVar),
            y: visual.x,
            z: visual.y,
            name,
            ...this._phase3dDisplayProps(plot, pt.color),
            visible: pt.visible ?? true,
            ...highResolutionHover,
        };
    }).filter(Boolean);
};

// ── Phase 3D ──
proto._buildPhase3DTraces = function(plot) {
    return plot.phaseTraces.map(pt => {
        const visual = this._phaseVisualDataForTrace(plot, pt);
        if (!visual) return null;
        const name = this._phaseTraceName(plot, pt);
        return {
            x: visual.x,
            y: visual.y,
            z: visual.z,
            name,
            ...this._phase3dDisplayProps(plot, pt.color),
            visible: pt.visible ?? true,
            ...this._phaseHoverReadout(pt, name, [[pt.x, 'x'], [pt.y, 'y'], [pt.z, 'z']]),
        };
    }).filter(Boolean);
};

// Self-contained so the phase builders keep working on a bare harness.
const escapeReadoutHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

// The hover of a phase trace: one line per variable, written by the readout
// (utils/hover-readout.js) with the variable's unit — "7.213 mV", as on a time
// series. `axes` pairs each variable with the Plotly coordinate it is drawn on.
// A 2D+t trace also reads its time, on the X coordinate: as the calendar
// string it carries when `highResolutionTime`, as Plotly's own date reading on
// a calendar axis, and through the readout on a numeric one.
proto._phaseHoverReadout = function(pt, name, axes, { withTime = false, highResolutionTime = false } = {}) {
    const fileData = this.files.get(pt.fileId)?.data;
    const lines = axes.map(([varName, source]) => ({
        label: `<b>${escapeReadoutHtml(this._variableLabel(varName, pt.fileId))}</b>`,
        source,
        unit: this._extractUnit(fileData?.variables?.[varName]?.description || ''),
    }));
    let timePrefix = '';
    let timeFallback = '';
    if (withTime) {
        const timeVar = this._getTimeVar(pt.fileId);
        const timeMode = this._timeDisplayModeForVar(pt.fileId, timeVar);
        const numeric = !highResolutionTime
            && timeMode !== 'calendar'
            && timeMode !== 'elapsedDateTime'
            && !this._isGeneratedIndexTime(pt.fileId, timeVar)
            && !this._isGeneratedDurationTime(pt.fileId, timeVar);
        if (highResolutionTime) {
            timePrefix = '<b>Time</b> = %{customdata}<br>';
        } else if (numeric) {
            const timeUnit = timeMode === 'elapsedSeconds' ? 's' : (timeVar ? this._extractUnit(timeVar.description) : 's');
            const timeData = this._getTransformedTimeDataForVariable(pt.fileId, pt.x);
            lines.unshift({
                label: '<b>Time</b>',
                source: 'x',
                unit: timeUnit,
                resolution: hoverAxisResolution(timeData, fileData?._duckdb?.totalRows),
            });
            timeFallback = `<b>Time</b> = %{x}${timeUnit ? ` ${escapeReadoutHtml(timeUnit)}` : ''}<br>`;
        } else {
            timePrefix = '<b>Time</b> = %{x}<br>';
        }
    }
    const unitText = unit => (unit ? ` ${escapeReadoutHtml(unit)}` : '');
    const fallback = timeFallback + lines
        .filter(line => line.label !== '<b>Time</b>')
        .map(line => `${line.label} = %{${line.source}:.4~g}${unitText(line.unit)}`)
        .join('<br>');
    return {
        hovertemplate: `${timePrefix}${HOVER_READOUT_TOKEN}<extra>${escapeReadoutHtml(name)}</extra>`,
        _hoverReadout: { lines, fallback },
    };
};

// Trace type/mode/line/marker for a 3D pair trace. 2D+t and 3D each keep
// their own Lines / Points / Lines+points display (see _pairDisplayState).
proto._phase3dDisplayProps = function(plot, color) {
    const state = this._pairDisplayState ? this._pairDisplayState(plot) : null;
    const mode = this._phase2dPlotlyMode ? this._phase2dPlotlyMode(state) : 'lines';
    const showMarkers = this._phase2dShowsMarkers ? this._phase2dShowsMarkers(state) : false;
    const props = { type: 'scatter3d', mode, line: { color, width: 3 } };
    if (showMarkers) {
        props.marker = { color, size: state?.markerSize ?? 4, opacity: state?.markerOpacity ?? 0.65 };
    }
    return props;
};

// The view a 3D chart opens with, and the one Home and a double click go back
// to. Plotly's own default is eye=(1.25,1.25,1.25), up=(0,0,1). phase2dt
// rotates it around the Z (up) axis so time (plotly X) reads from lower-right
// toward upper-left, var x (plotly Y) toward lower-left, var y up; the state
// animation stands a little further back.
proto._homeCamera3D = function(plot) {
    if (plot?.homeCamera) return plot.homeCamera;
    const center = { x: 0, y: 0, z: 0 };
    const up = { x: 0, y: 0, z: 1 };
    if (plot?.mode === 'state-anim') return { eye: { x: 1.5, y: 1.5, z: 1.2 }, center, up };
    if (plot?.mode === 'phase2dt') return { eye: { x: 1.25, y: -1.25, z: 1.25 }, center, up };
    return { eye: { x: 1.25, y: 1.25, z: 1.25 }, center, up };
};

proto._buildPhase3DLayout = function(plot, isTimez) {
    const { bg, gridColor, fontColor, legendBg } = this._colors();
    const first = plot.phaseTraces[0] || {};
    const firstTimeVar = this._getTimeVar(first.fileId);
    const firstTimeMode = this._timeDisplayModeForVar(first.fileId, firstTimeVar);
    // Duration vs seconds on the time axis is a PANEL consensus (order-independent),
    // matching the 2D timeseries path: duration only if every overlaid trace is.
    const phaseTimeFileIds = plot.phaseTraces.filter(pt => this._isVisible(pt)).map(pt => pt.fileId);
    const timePanelDisplay = isTimez
        ? this._resolvePanelTimeAxis(phaseTimeFileIds.length ? phaseTimeFileIds : plot.phaseTraces.map(pt => pt.fileId)).effectiveDisplay
        : null;
    const timeTitle = this._timeAxisTitleForVar(first.fileId, firstTimeVar, 'Time', timePanelDisplay);

    // phase2dt: plotly X=time,  Y=var x, Z=var y
    // phase3d:  plotly X=var x, Y=var y, Z=var z
    let xLabel, yLabel, zLabel;
    if (isTimez) {
        const yu = this._varUnit(first.x, first.fileId);
        const zu = this._varUnit(first.y, first.fileId);
        const yVarLabel = this._variableLabel(first.x, first.fileId);
        const zVarLabel = this._variableLabel(first.y, first.fileId);
        xLabel = timeTitle;
        yLabel = yu ? `${yVarLabel} [${yu}]` : (yVarLabel || 'x');
        zLabel = zu ? `${zVarLabel} [${zu}]` : (zVarLabel || 'y');
    } else {
        const xu = this._varUnit(first.x, first.fileId);
        const yu = this._varUnit(first.y, first.fileId);
        const zu = this._varUnit(first.z, first.fileId);
        const xVarLabel = this._variableLabel(first.x, first.fileId);
        const yVarLabel = this._variableLabel(first.y, first.fileId);
        const zVarLabel = this._variableLabel(first.z, first.fileId);
        xLabel = xu ? `${xVarLabel} [${xu}]` : (xVarLabel || 'X');
        yLabel = yu ? `${yVarLabel} [${yu}]` : (yVarLabel || 'Y');
        zLabel = zu ? `${zVarLabel} [${zu}]` : (zVarLabel || 'Z');
    }

    const multiTrace = plot.phaseTraces.length > 1;
    // Build explicit axis ranges that include 0 so the origin-anchored decoration
    // lines (red/green/blue) don't trigger autorange expansion when added.
    const xArrays = [], yArrays = [], zArrays = [];
    for (const pt of plot.phaseTraces) {
        if (!this._isVisible(pt)) continue;
        const d = this.files.get(pt.fileId)?.data;
        if (!d) continue;
        const visual = this._phaseVisualDataForTrace(plot, pt);
        if (!visual) continue;
        if (isTimez) {
            xArrays.push(visual.time || []);
            yArrays.push(visual.x || []);
            zArrays.push(visual.y || []);
        } else {
            xArrays.push(visual.x || []);
            yArrays.push(visual.y || []);
            zArrays.push(visual.z || []);
        }
    }
    const generatedCalendarAxis = this._isGeneratedCalendarTime(first.fileId, firstTimeVar);
    const calendarTimeAxis = isTimez && (firstTimeMode === 'calendar' || generatedCalendarAxis);
    const elapsedDateTimeAxis = isTimez && !calendarTimeAxis && timePanelDisplay === 'duration';
    const xExtent = calendarTimeAxis ? this._finiteExtent(xArrays) : null;
    let xRange = xExtent ? this._exactRange(xExtent.min, xExtent.max) : this._rangeIncluding0(xArrays);
    if (calendarTimeAxis && Array.isArray(xRange)) {
        const timeVar = this._getTimeVar(first.fileId);
        xRange = this._plotlyTimeArray(first.fileId, xRange, timeVar);
    }
    const timeAxisConfig = calendarTimeAxis
        ? this._calendarAxisConfig(first.fileId, firstTimeVar, xArrays)
        : (elapsedDateTimeAxis ? this._elapsedDateTimeAxisConfig(xArrays, first.fileId) : {});
    const yRange = this._rangeIncluding0(yArrays);
    const zRange = this._rangeIncluding0(zArrays);
    const axisStyle = { gridcolor: gridColor, linecolor: gridColor, tickcolor: gridColor,
                        backgroundcolor: bg, showbackground: true, zeroline: false,
                        autorange: false };
    // Bold axis-coloured titles match the red/green/blue arrows
    const xTitleFont = { color: '#e74c3c', size: 13, family: 'system-ui, sans-serif', weight: 700 };
    const yTitleFont = { color: '#2ecc71', size: 13, family: 'system-ui, sans-serif', weight: 700 };
    const zTitleFont = { color: '#3498db', size: 13, family: 'system-ui, sans-serif', weight: 700 };
    return {
        paper_bgcolor: bg,
        font: { color: fontColor, size: 11, family: 'system-ui, sans-serif' },
        showlegend: true,
        legend: this._legendConfig(legendBg, gridColor),
        scene: {
            xaxis: { ...axisStyle, range: xRange,
                     ...timeAxisConfig,
                     title: { text: (multiTrace && !isTimez) ? 'x' : xLabel, font: xTitleFont },
                     showspikes: true, spikecolor: '#e74c3c', spikethickness: 3, spikesides: false },
            yaxis: { ...axisStyle, range: yRange,
                     title: { text: multiTrace ? (isTimez ? 'x' : 'y') : yLabel, font: yTitleFont },
                     showspikes: true, spikecolor: '#2ecc71', spikethickness: 3, spikesides: false },
            zaxis: { ...axisStyle, range: zRange,
                     title: { text: multiTrace ? (isTimez ? 'y' : 'z') : zLabel, font: zTitleFont },
                     showspikes: true, spikecolor: '#3498db', spikethickness: 3, spikesides: false },
            camera: {
                // phase2dt opens turned so time reads from lower-right toward
                // upper-left (see _homeCamera3D).
                ...this._homeCamera3D(plot),
                projection: { type: plot.projection || 'orthographic' },
            },
            bgcolor: bg,
            aspectmode: 'cube',
        },
        margin:   { l: 0, r: 0, t: 10, b: 0 },
        autosize: true,
    };
};

// Time arrays used by range selectors are ordered and all range extraction
// below uses binary bounds. Their domain therefore comes from the first and
// last finite values; scanning every timestamp would make merely opening an
// analysis panel linear in multi-gigabyte inputs.
proto._finiteSortedExtent = function(arrays) {
    let min = Infinity;
    let max = -Infinity;
    for (const values of arrays || []) {
        let first = 0;
        let last = (values?.length || 0) - 1;
        while (first <= last && !Number.isFinite(Number(values[first]))) first++;
        while (last >= first && !Number.isFinite(Number(values[last]))) last--;
        if (first > last) continue;
        const a = Number(values[first]);
        const b = Number(values[last]);
        min = Math.min(min, a, b);
        max = Math.max(max, a, b);
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
};

proto._autoLimitAnalysisRange = function(plot, state, mode = plot?.mode, options = {}) {
    if (!plot || !state) return false;
    // The bounded range is an initial fast preview. Once the user changes or
    // expands the selector, recomputes must honor that explicit range even when
    // the estimate is slow.
    if (options.initial !== true) return false;
    // The same holds for every later BUILD of the panel, which also comes here
    // as "initial": the data read again, a Python dataset refreshed, a
    // transform, the mode left and entered again. The range the user set
    // (`rangeByUser`, noted by every range gesture and by Reset) is theirs: a
    // rebuild that cut it back to the preview undid a choice — Full, picked
    // because the whole signal was wanted — with nobody touching the controls.
    if (state.rangeByUser === true) return false;
    // Re-entering a mode whose range is STILL the automatic preview rebuilds
    // the pane with a fresh full-width view, which draws that range a few
    // pixels across again and puts both its edges back inside one grab
    // tolerance. The focus is owed on every build of the panel, not only on
    // the build that did the cutting.
    if (state.autoRangeLimited === true) state.autoRangeFocusPending = true;
    const source = plot.traces?.find(trace => this._isVisible(trace))
        || plot.phaseTraces?.find(trace => trace.visible !== false);
    const fileId = source?.fileId;
    const varName = source?.varName || source?.x;
    if (!fileId || !varName || this.files.get(fileId)?.data?._duckdb) return false;
    // Heatmap and Profile refuse a non-calendar axis outright. Shortening the
    // range there announces a fast first result the analysis will never
    // produce, and buries the one message that explains the empty pane.
    if ((mode === 'heatmap' || mode === 'temporal-profile')
        && this._fftTimeKind(fileId) !== 'datetime') return false;
    const times = this._getTransformedTimeDataForVariable(fileId, varName);
    const n = times?.length || 0;
    if (n < 2) return false;
    let selectionStart = 0;
    let selectionEnd = n;
    if (!state.rangeFull) {
        let lo = Number(state.x1);
        let hi = Number(state.x2);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
        if (lo > hi) [lo, hi] = [hi, lo];
        selectionStart = Math.max(0, Math.min(n, this._lowerBound(times, lo)));
        selectionEnd = Math.max(selectionStart, Math.min(n, this._upperBound(times, hi)));
    }
    const selectedCount = selectionEnd - selectionStart;
    if (selectedCount < 2) return false;
    const traceCount = Math.max(1,
        (plot.traces || []).filter(trace => this._isVisible(trace)).length
        || (plot.phaseTraces || []).filter(trace => trace.visible !== false).length);
    const factor = {
        phase2d: 12,
        correlation: 8,
        'temporal-profile': 6,
        heatmap: 5,
        histogram: 4,
        integral: 3,
    }[mode] || 3;
    const estimatedMs = (selectedCount * traceCount * factor) / 10000;
    const target = Math.min(262144, selectedCount);
    // Deliberately no "about N seconds". A kernel's per-point cost is not
    // constant — measured over this project's own histogram statistics it
    // ranges from 0.49 to 1.46 µs/point depending only on how many points it
    // is handed — so any figure derived from a small probe carries a threefold
    // error. What IS certain, and what the user actually needs, is how much of
    // the signal this result describes.
    const warningText = (samples, total) => i18n.t('analysisAutoRangeWarning')
        .replace('{samples}', i18n.formatNumber(samples))
        .replace('{total}', i18n.formatNumber(total));
    const needsLimit = estimatedMs > ANALYSIS_AUTO_LIMIT_BUDGET_MS
        || (state.autoRangeLimited === true && selectedCount > target);
    if (!needsLimit) {
        // Re-entering a mode whose range is still the automatic fast preview:
        // the selection no longer looks expensive precisely because it was
        // already cut. Restate why, or the panel silently describes a fraction
        // of the signal as if it were the whole of it. `selectedCount` is the
        // cut range by now, so the whole comes from what was recorded then.
        if (state.autoRangeLimited !== true || state.autoRangeWarning) return false;
        state.autoRangeWarning = warningText(
            Number(state.autoRangeSampleCount) || selectedCount,
            Number(state.autoRangeFullCount) || n,
        );
        if (Array.isArray(state.warnings)) state.warnings = [state.autoRangeWarning];
        return true;
    }
    let start = selectionStart;
    while (start < selectionEnd && !Number.isFinite(Number(times[start]))) start++;
    if (start >= selectionEnd - 1) return false;
    let end = Math.min(selectionEnd, start + target);
    while (end > start + 1 && !Number.isFinite(Number(times[end - 1]))) end--;
    if (end <= start + 1) return false;
    // What the range was before the cut, so a measurement that proves the cut
    // unnecessary can put it back exactly.
    state.autoRangePrevious = { rangeFull: !!state.rangeFull, x1: state.x1, x2: state.x2 };
    state.autoRangeFullCount = selectedCount;
    state.autoRangeSampleCount = end - start;
    state.autoRangeMeasured = false;
    state.rangeFull = false;
    state.autoRangeLimited = true;
    // The pane does not exist yet at this point, so the view cannot be moved
    // here; the panel applies this once it has drawn.
    state.autoRangeFocusPending = true;
    state.x1 = Number(times[start]);
    state.x2 = Number(times[end - 1]);
    state.autoRangeWarning = warningText(end - start, selectedCount);
    if (Array.isArray(state.warnings)) state.warnings = [state.autoRangeWarning];
    return true;
};

// The per-mode factors above are a guess made before anything has run, and a
// guess over kernels whose per-point cost differs by more than an order of
// magnitude is wrong in both directions: Curve Fit was told 32 s for work that
// takes under one, Integral was told 8 s for work that takes twenty.
//
// The bounded first pass is itself a measurement, and it is used for the one
// question a measurement can answer reliably here: was the cut needed at all?
// A small probe always runs at a WORSE per-point rate than a large one (JIT
// warm-up, allocation, cache) — measured on this project's own histogram
// statistics, 1.46 µs/point at 262k against 0.49 µs/point at 4.2M. Projecting
// from it therefore yields an upper bound, never an optimistic one. So when
// even the pessimistic projection fits the budget, the full range is provably
// affordable and is restored and recomputed. When it does not, nothing is
// claimed about the duration: the threefold spread makes any figure fiction,
// and the warning states the sample counts instead.
// Pure: the view window that keeps [x1, x2] draggable. Centred on the
// selection, `padding` times wider, clamped to the data domain — and when the
// clamp runs out of room on one side the window grows on the other, so the
// selection never ends up hugging an edge with less context than asked for.
proto._analysisFocusViewRange = function(x1, x2, domainMin, domainMax, padding = ANALYSIS_FOCUS_PADDING) {
    const lo = Math.min(Number(x1), Number(x2));
    const hi = Math.max(Number(x1), Number(x2));
    const min = Math.min(Number(domainMin), Number(domainMax));
    const max = Math.max(Number(domainMin), Number(domainMax));
    if (![lo, hi, min, max].every(Number.isFinite) || hi <= lo || max <= min) return null;
    const wanted = Math.min((hi - lo) * Math.max(1, padding), max - min);
    // Already wide enough relative to the domain: leave the view alone.
    if (wanted >= max - min) return [min, max];
    const centre = (lo + hi) / 2;
    let start = centre - wanted / 2;
    if (start < min) start = min;
    if (start + wanted > max) start = max - wanted;
    return [start, start + wanted];
};

proto._analysisStateForMode = function(plot, mode = plot?.mode) {
    switch (mode) {
        // FFT bounds its own range through _prepareFftAutoRange rather than
        // _autoLimitAnalysisRange, but it lands the user in the same unusable
        // geometry, so it shares the focus machinery.
        case 'fft': return this._ensureFftState?.(plot);
        case 'histogram': return this._ensureHistogramState?.(plot);
        case 'heatmap': return this._ensureCalendarHeatmapState?.(plot);
        case 'temporal-profile': return this._ensureTemporalProfileState?.(plot);
        case 'integral': return this._ensureIntegralState?.(plot);
        case 'correlation': return this._ensureCorrelationState?.(plot);
        case 'phase2d': return this._ensurePhase2dState?.(plot);
        default: return null;
    }
};

proto._rescheduleAnalysisRecompute = function(panelId, mode) {
    switch (mode) {
        case 'histogram': return this._scheduleHistogramRecompute?.(panelId, { immediate: true });
        case 'heatmap': return this._scheduleCalendarHeatmapRecompute?.(panelId, { immediate: true });
        case 'temporal-profile': return this._scheduleTemporalProfileRecompute?.(panelId, { immediate: true });
        case 'integral': return this._scheduleIntegralRecompute?.(panelId, { immediate: true });
        case 'curve-fit': return this._scheduleCurveFitRecompute?.(panelId, { immediate: true });
        case 'trend': return this._scheduleTrendRecompute?.(panelId, { immediate: true });
        case 'correlation': return this._scheduleCorrelationRecompute?.(panelId, { immediate: true });
        case 'phase2d': return this._schedulePhase2dFitRecompute?.(panelId, { immediate: true });
        default: return undefined;
    }
};

proto._reconsiderAutoLimitedRange = function(panelId, plot, elapsedMs) {
    const mode = plot?.mode;
    const state = this._analysisStateForMode(plot, mode);
    if (!state?.autoRangeLimited || state.autoRangeMeasured) return false;
    const sample = Number(state.autoRangeSampleCount) || 0;
    const full = Number(state.autoRangeFullCount) || 0;
    if (sample < 2 || full <= sample || !(elapsedMs >= 0)) return false;
    state.autoRangeMeasured = true;

    // A pass too short to time says nothing except "cheap"; treat it as the
    // timer's own resolution so the projection stays an upper bound.
    const measuredMs = Math.max(elapsedMs, 1);
    const projectedMs = (measuredMs / sample) * full;
    if (projectedMs > ANALYSIS_AUTO_LIMIT_BUDGET_MS) return false;

    // Even the pessimistic projection fits: the cut cost the user a partial
    // answer for nothing. Put the range back and recompute over all of it.
    const previous = state.autoRangePrevious || { rangeFull: true, x1: null, x2: null };
    state.rangeFull = previous.rangeFull;
    state.x1 = previous.x1;
    state.x2 = previous.x2;
    state.autoRangeLimited = false;
    state.autoRangeWarning = null;
    // The view was pulled in around the cut range; the range is whole again, so
    // the view has to open back up with it.
    state.autoRangeFocusPending = true;
    if (Array.isArray(state.warnings)) state.warnings = [];
    // The range changed with nobody touching the controls: the block would go
    // on showing *Selection* and the two sliders on the preview's block, a
    // panel saying one thing and drawing another (#387).
    this._syncAnalysisRangeControls?.(panelId, plot, mode);
    this._rescheduleAnalysisRecompute(panelId, mode);
    return true;
};

// ─── State Animation mode ────────────────────────────────────────

}
