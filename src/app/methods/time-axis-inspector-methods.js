import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { TIME_AXIS_VARIABLE_KINDS } from './derived-methods.js';
import {
    computeTimeAxisDiagnostics,
    finalizeTimeAxisDiagnostics,
    mergeTimeAxisSteps,
} from '../../data/time-axis-diagnostics.js';
import { formatSamplingRate, formatTimeValue, pickTimeUnit } from '../../utils/time-unit-format.js';
import { timeAxisViewsDiffer } from '../../utils/time-axis-transform-view.js';

// ─── Time-axis inspector ──────────────────────────────────────────────────────
// One dialog, three doors: the button in the file's "Time axis" panel, the clock
// button on the time-axis row in the tree, and dragging the time axis onto a
// plot. All three do exactly the same thing, which is why the drag no longer
// plots anything — a gesture must not mean something different from a button.
//
// The dialog has two halves:
//   · the diagnostic — is this series equidistant, and if not, where does it
//     break? Exact, even for lazy files (a DuckDB pass over the whole column).
//   · the checkboxes — materialize the sample index and/or the Δt signal as
//     derived variables. Those come from the loaded overview on lazy files, so
//     the trace is indicative while the numbers above it are not.
//
// Nothing is ever computed on its own: a lazy diagnostic runs only when the user
// opens the dialog, because DuckDB serializes queries on one connection and a
// full-column scan started from a sidebar re-render would stall pan and zoom.

// A stable number per time vector, handed out on first sight and never reused.
//
// Two different time vectors can agree on their name, their kind and their
// length — reloading a re-run simulation is exactly that case — so a key built
// from those three alone cannot tell them apart, and the panel went on showing
// the verdict of the file that had just been replaced (#67). Object identity is
// what actually distinguishes them; the WeakMap turns it into something a key
// can carry, without writing a marker onto the array or holding it alive.
const timeVectorIds = new WeakMap();
let lastTimeVectorId = 0;
function timeVectorId(values) {
    if (!values || typeof values !== 'object') return 0;
    let id = timeVectorIds.get(values);
    if (id === undefined) {
        id = ++lastTimeVectorId;
        timeVectorIds.set(values, id);
    }
    return id;
}

export function installTimeAxisInspectorMethods(TargetClass) {
    const proto = TargetClass.prototype;

// Cache key: the diagnostic describes the axis AFTER the file transform, so a
// crop, a shift or a reindex invalidates it. Live-appended rows do too, through
// the length — and a reload that keeps the same row count, through the identity
// of the array itself.
proto._timeAxisDiagnosticsKey = function(fileId) {
    const entry = this.plotManager.files.get(fileId);
    const data = entry?.data;
    if (!data) return null;
    const transform = entry.transform || {};
    const timeVar = this._getActiveTimeVar(data);
    return JSON.stringify([
        fileId,
        timeVar?.name || '',
        timeVar?.timeKind || '',
        timeVar?.data?.length || 0,
        timeVectorId(timeVar?.data),
        transform.timeDisplayMode || '',
        transform.timeStepMode || '',
        transform.customTimeStep || '',
        transform.cropStart ?? null,
        transform.cropEnd ?? null,
        transform.timeShift ?? 0,
    ]);
};

proto._cachedTimeAxisDiagnostics = function(fileId) {
    const key = this._timeAxisDiagnosticsKey(fileId);
    if (!key) return null;
    const cached = this.timeAxisDiagnosticsCache?.get(fileId);
    return cached && cached.key === key ? cached.value : null;
};

// Returns the stored object, which is NOT the one passed in: it carries the
// import-repair fields added below. Callers must use the return value, or they
// hand the caller-supplied object to the UI and the cache disagrees with what
// was just rendered.
proto._storeTimeAxisDiagnostics = function(fileId, value) {
    const enriched = this._withImportRepairs(fileId, value);
    const key = this._timeAxisDiagnosticsKey(fileId);
    if (!key) return enriched;
    if (!this.timeAxisDiagnosticsCache) this.timeAxisDiagnosticsCache = new Map();
    this.timeAxisDiagnosticsCache.set(fileId, { key, value: enriched });
    return enriched;
};

// The diagnostics are computed from the time vector alone, so they can only
// describe the data AS LOADED. That is a problem for one specific repair: the
// CSV reader sorts rows chronologically on import, so a file that arrived out
// of order is reported — truthfully — as having no time going backwards, and
// the reader takes that to mean the file was in order. Carrying the parser's
// count alongside separates "it is fine now" from "it was fine".
//
// Three states, following the `backwards: null` convention already used here:
//
//   number     the reader sorted and counted the rows it had to move.
//   null       the reader delivers rows in time order but cannot say whether
//              the file was already in that order — the SQL reader asks the
//              engine for a sorted result and never sees the file's own order,
//              so the question is unanswerable rather than answered "none".
//   undefined  the source does not reorder anything (a .mat, a NetCDF), so the
//              row is omitted: there is nothing to report, not zero to report.
proto._withImportRepairs = function(fileId, value) {
    if (!value || typeof value !== 'object') return value;
    const data = this.plotManager.files.get(fileId)?.data;
    const reordered = data?.metadata?.reorderedRows;
    if (Number.isFinite(reordered)) return { ...value, reorderedRows: reordered };
    if (data?.metadata?.backend === 'duckdb' || data?._duckdb) {
        return { ...value, reorderedRows: null };
    }
    return value;
};

// Eager files: one in-memory pass, cheap enough to run inline and cache.
proto._computeEagerTimeAxisDiagnostics = function(fileId) {
    const data = this.plotManager.files.get(fileId)?.data;
    const timeVar = data ? this._getActiveTimeVar(data) : null;
    if (!timeVar?.data?.length) return null;
    const diagnostics = computeTimeAxisDiagnostics(timeVar.data, this._timeAxisSecondsScale(timeVar));
    return this._storeTimeAxisDiagnostics(fileId, diagnostics);
};

// ─── The axis the plots actually draw ─────────────────────────────────────────
// Everything above measures the file's own time column. That is the right thing
// to measure — it is the data — but it is not what the plots draw once the file
// carries a time-axis transform, and a reindex does not just relabel that axis,
// it replaces it: the stored timestamps are discarded and the axis steps by row.
// Reporting the stored column alone made the dialog look frozen after a reindex
// (#107). So the transformed axis gets measured too, and gets its own block
// whenever the two disagree.

// The values the transform feeds to Plotly are not always in the stored column's
// units, so the scale cannot be reused: a reindex to a plain row index is a
// count, a generated calendar is epoch-ms (except the high-resolution one, which
// stays in seconds), and everything else is seconds. Read off the canonical
// model rather than re-deriving the branches of _getTransformIndexData.
//
// It is the RENDERED axis that decides, not the stored column: a datetime file
// shown as elapsed time, or reindexed with a step, is drawn in seconds even
// though its column is a date. Asking the stored kind ("datetime") read those
// seconds as milliseconds, and an 11 ms step was reported as 11 µs, 1 h as 3.6 s.
proto._transformedTimeAxisScale = function(fileId) {
    const model = this.plotManager._timeAxisModel(fileId);
    if (model.semantic === 'count') return { secondsPerUnit: 1, unitless: true };
    if (model.display === 'calendar' && !model.highResGeneratedCalendar) {
        return { secondsPerUnit: 1e-3, unitless: false };
    }
    return { secondsPerUnit: 1, unitless: false };
};

// The stored-column key plus the three transform fields it leaves out because
// they cannot change the stored column — but they do change the axis built from
// it: the origin of a generated calendar, and the numeric show-as.
proto._transformedTimeAxisKey = function(fileId) {
    const base = this._timeAxisDiagnosticsKey(fileId);
    if (!base) return null;
    const transform = this.plotManager._fileTransform(fileId);
    return JSON.stringify([
        base,
        transform.timeStepOriginMode || '',
        transform.timeStepOriginDate || '',
        transform.numericTimeDisplay || '',
    ]);
};

// Lazy files are deliberately excluded: their stored-column verdict comes from a
// full-column DuckDB scan while _getTransformedTimeData works off the loaded
// overview, and putting an exact block next to an indicative one invites the
// reader to compare two things that are not comparable.
proto._transformedTimeAxisDiagnostics = function(fileId) {
    const entry = this.plotManager.files.get(fileId);
    const data = entry?.data;
    if (!data || data._duckdb) return null;
    const transform = this.plotManager._fileTransform(fileId);
    if (!this.plotManager._isFileTransformActive(transform)) return null;

    const key = this._transformedTimeAxisKey(fileId);
    if (!key) return null;
    const cached = this.transformedTimeAxisCache?.get(fileId);
    if (cached && cached.key === key) return cached.value;

    const times = this.plotManager._getTransformedTimeData(fileId);
    const value = times?.length
        ? computeTimeAxisDiagnostics(times, this._transformedTimeAxisScale(fileId))
        : null;
    if (!this.transformedTimeAxisCache) this.transformedTimeAxisCache = new Map();
    this.transformedTimeAxisCache.set(fileId, { key, value });
    return value;
};

// The pair the panel and the dialog both render: the stored column, and the
// transformed axis only when it would not be recognised from the stored one.
proto._timeAxisDiagnosticsPair = function(fileId, stored = null) {
    const source = stored || this._timeAxisDiagnosticsForPanel(fileId);
    const transformed = this._transformedTimeAxisDiagnostics(fileId);
    return timeAxisViewsDiffer(source, transformed)
        ? { source, transformed }
        : { source, transformed: null };
};

// What the file's panel shows without asking for anything: the eager verdict,
// or a lazy one only once the user has opened the inspector at least once.
proto._timeAxisDiagnosticsForPanel = function(fileId) {
    const cached = this._cachedTimeAxisDiagnostics(fileId);
    if (cached) return cached;
    const data = this.plotManager.files.get(fileId)?.data;
    if (!data || data._duckdb) return null;
    return this._computeEagerTimeAxisDiagnostics(fileId);
};

// Lazy files: phase 1 (no sort) lands first and is reported through onPartial;
// phase 2 (ORDER BY, the expensive half) completes the verdict. Both share the
// abort signal, so cancelling keeps whatever phase 1 already produced.
proto._computeLazyTimeAxisDiagnostics = async function(fileId, { signal, onPartial } = {}) {
    const data = this.plotManager.files.get(fileId)?.data;
    const source = data?._duckdb?.source;
    if (!source?.getTimeAxisSummary) return null;
    const scale = this._timeAxisSecondsScale(this._getActiveTimeVar(data));

    const raw = await source.getTimeAxisSummary(data, { signal });
    const partial = this._withImportRepairs(fileId, finalizeTimeAxisDiagnostics(raw, scale));
    onPartial?.(partial);

    // Nothing to hand over: phase 2 takes the median itself and derives both the
    // coincidence and the gap threshold from it.
    const steps = await source.getTimeAxisSteps(data, { signal });
    const complete = finalizeTimeAxisDiagnostics(mergeTimeAxisSteps(raw, steps), scale);
    return this._storeTimeAxisDiagnostics(fileId, complete);
};

// ─── Formatting ───────────────────────────────────────────────────────────────

// Ties a short value in the table to the footnote that explains it. Lives here
// rather than inside the translated strings so the two ends cannot drift apart,
// and so translators are handed plain sentences without markup to preserve.
const TIME_AXIS_FOOTNOTE_MARK = '*';

// The seconds ladder and the six-significant-digit rule moved to
// src/utils/time-unit-format.js when a second caller appeared: the Recording
// details of an audio file quote the same sampling step, and the two have to
// agree to the digit. These stay as methods because the panel code and the
// tests reach them through `this`.
proto._timeAxisUnit = function(values, unitless = false) {
    return pickTimeUnit(values, unitless);
};

proto._formatTimeAxisValue = function(value, unit) {
    return formatTimeValue(value, unit);
};

// A span is a duration, not a magnitude: nobody reads "70.9896 d". Past a minute
// it gets the app's compound duration form ("70 d 23 h 45 min") — the same one
// the measurement cursor uses for Δx — and below that the single-unit ladder,
// where "20 s" or "100 µs" already reads naturally.
proto._formatTimeAxisSpan = function(value, unitless = false) {
    if (!Number.isFinite(value)) return '—';
    if (!unitless && Math.abs(value) >= 60 && this.plotManager?._formatDuration) {
        return this.plotManager._formatDuration(value, 's');
    }
    return this._formatTimeAxisValue(value, this._timeAxisUnit([value], unitless));
};

// "1 repeated time" / "3 repeated times", for the anomalies that are non-zero.
// Listing "0 gaps" is noise: absence of a problem does not need a number.
proto._timeAxisAnomalyPhrases = function(diagnostics) {
    const phrases = [];
    const add = (count, oneKey, manyKey) => {
        if (!count) return;
        phrases.push(count === 1
            ? i18n.t(oneKey)
            : i18n.t(manyKey).replace('{n}', String(count)));
    };
    add(diagnostics.repeated, 'timeAxisCountRepeatedOne', 'timeAxisCountRepeatedMany');
    add(diagnostics.gaps, 'timeAxisCountGapsOne', 'timeAxisCountGapsMany');
    add(diagnostics.backwards, 'timeAxisCountBackwardsOne', 'timeAxisCountBackwardsMany');
    // Not an anomaly of the loaded axis — that one is clean — but of the file it
    // came from. It belongs here because this line is the only verdict most
    // users read, and "equidistant" alone would hide that rows had to be moved.
    // `add` skips null, which is what we want: "cannot be determined" is worth a
    // row in the detail panel but would be noise appended to every summary.
    add(diagnostics.reorderedRows, 'timeAxisCountReorderedOne', 'timeAxisCountReorderedMany');
    return phrases;
};

// The one-line verdict under the panel button.
proto._timeAxisSummaryLine = function(diagnostics) {
    if (!diagnostics) return '';
    const n = diagnostics.nSamples;
    if (!n) return i18n.t('timeAxisSummaryEmpty');
    const unitless = diagnostics.unitless;

    if (diagnostics.verdict === null) {
        return i18n.t('timeAxisSummaryPartial')
            .replace('{n}', String(n))
            .replace('{span}', this._formatTimeAxisSpan(diagnostics.span, unitless));
    }

    const uniform = diagnostics.verdict !== 'irregular';
    const unit = this._timeAxisUnit(
        uniform ? [diagnostics.dtMean] : [diagnostics.dtMin, diagnostics.dtMax],
        unitless,
    );
    const step = uniform
        ? this._formatTimeAxisValue(diagnostics.dtMean, unit)
        : `${this._formatTimeAxisValue(diagnostics.dtMin, unit)}–${this._formatTimeAxisValue(diagnostics.dtMax, unit)}`;
    const anomalies = this._timeAxisAnomalyPhrases(diagnostics);
    if (!anomalies.length) {
        return i18n.t('timeAxisSummaryEquidistant')
            .replace('{n}', String(n))
            .replace('{dt}', step);
    }
    return i18n.t('timeAxisSummaryAnomalies')
        .replace('{n}', String(n))
        .replace('{dt}', step)
        .replace('{anomalies}', anomalies.join(', '));
};

// What the file's "Time axis" panel prints under the inspect button. One line
// while the plots draw the stored column; two once a transform has made them
// different, because a single unlabelled line then answers the wrong question.
proto._timeAxisPanelSummaryLines = function(fileId) {
    const { source, transformed } = this._timeAxisDiagnosticsPair(fileId);
    const stored = this._timeAxisSummaryLine(source);
    if (!transformed) return stored ? [stored] : [];
    const plotted = this._timeAxisSummaryLine(transformed);
    const lines = [];
    if (stored) lines.push(i18n.t('timeAxisSummaryStoredPrefix').replace('{summary}', stored));
    if (plotted) lines.push(i18n.t('timeAxisSummaryPlottedPrefix').replace('{summary}', plotted));
    return lines;
};

// ─── The dialog ───────────────────────────────────────────────────────────────

proto._renderTimeAxisDiagnosticsBlock = function(container, diagnostics, state = {}) {
    container.textContent = '';

    if (state.heading) {
        const heading = document.createElement('div');
        heading.className = 'modal-section-title';
        heading.textContent = state.heading;
        container.appendChild(heading);
    }

    if (state.status === 'pending' || state.status === 'cancelled' || state.status === 'error') {
        const notice = document.createElement('div');
        notice.className = `time-axis-diag-notice time-axis-diag-notice-${state.status}`;
        const label = document.createElement('span');
        label.textContent = state.status === 'pending' ? i18n.t('timeAxisSummaryComputing')
            : state.status === 'cancelled' ? i18n.t('timeAxisDiagCancelled')
                : i18n.t('timeAxisDiagFailed');
        notice.appendChild(label);
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'time-axis-diag-action';
        action.textContent = state.status === 'pending' ? i18n.t('cancel') : i18n.t('timeAxisDiagRetry');
        action.addEventListener('click', () => {
            if (state.status === 'pending') state.onCancel?.();
            else state.onRetry?.();
        });
        notice.appendChild(action);
        container.appendChild(notice);
    }

    if (!diagnostics) return;
    const unitless = diagnostics.unitless;
    const unknown = '—';
    const stepUnit = this._timeAxisUnit(
        [diagnostics.dtMin, diagnostics.dtMedian, diagnostics.dtMean, diagnostics.dtMax], unitless);
    const step = value => this._formatTimeAxisValue(value, stepUnit);

    const rows = [[i18n.t('timeAxisDiagSamples'), String(diagnostics.nSamples)]];
    rows.push([i18n.t('timeAxisDiagSpan'), this._formatTimeAxisSpan(diagnostics.span, unitless)]);
    if (diagnostics.verdict === null) {
        rows.push([i18n.t('timeAxisDiagStep'), unknown]);
    } else if (diagnostics.verdict === 'irregular') {
        // Median rather than mean in the middle. On the shape this row exists to
        // describe — a nominal step with a few holes punched in it — the mean
        // lands between the two extremes and names no step the file actually has,
        // while the median names the one most of the samples were written at.
        rows.push([i18n.t('timeAxisDiagStep'),
            `${step(diagnostics.dtMin)} / ${step(diagnostics.dtMedian)} / ${step(diagnostics.dtMax)}`]);
    } else {
        // Uniform: three identical numbers say less than one — and here the mean
        // is the better of the two, being the span divided by the step count
        // rather than one measured interval, so it carries no float noise.
        rows.push([i18n.t('timeAxisDiagStepConstant'), step(diagnostics.dtMean)]);
        // Its rate, 1/Δt. Only here: an irregular series has no one rate (its
        // row says min / median / max instead), and a row-index axis counts
        // rows, not seconds, so it has no hertz either.
        if (!unitless) rows.push([i18n.t('timeAxisDiagRate'), formatSamplingRate(diagnostics.dtMean)]);
    }
    rows.push([i18n.t('timeAxisDiagRepeated'), String(diagnostics.repeated)]);
    rows.push([i18n.t('timeAxisDiagGaps'), diagnostics.gaps === null ? unknown : String(diagnostics.gaps)]);

    // Registers an explanation and returns the marker that points at it. The
    // same text registered twice returns the same marker: on a file whose rows
    // arrive sorted, "time going backwards" and "rows reordered" are both
    // unanswerable for one reason, and printing it twice would be noise.
    const footnotes = [];
    const footnote = (text) => {
        let index = footnotes.indexOf(text);
        if (index < 0) index = footnotes.push(text) - 1;
        return TIME_AXIS_FOOTNOTE_MARK.repeat(index + 1);
    };
    const sortedOrderNote = () => footnote(i18n.t('timeAxisDiagSortedOrderNote'));

    // The value column hugs its content, so anything longer than a number here
    // squeezes the labels and wraps every row. Both unanswerable values are a
    // short word plus a marker; the sentence lives under the table.
    rows.push([i18n.t('timeAxisDiagBackwards'), diagnostics.backwards === null
        ? i18n.t('timeAxisDiagNotChecked') + sortedOrderNote()
        : String(diagnostics.backwards)]);
    // Only for sources that sort on import; see _withImportRepairs. Rendered
    // right under "time going backwards" because it is the answer to the
    // question that row raises when it reads zero on a file you know was messy.
    if (diagnostics.reorderedRows !== undefined) {
        rows.push([i18n.t('timeAxisDiagReordered'), diagnostics.reorderedRows === null
            ? i18n.t('timeAxisDiagReorderedUnknown') + sortedOrderNote()
            : String(diagnostics.reorderedRows)]);
    }

    const table = document.createElement('div');
    table.className = 'time-axis-diag-grid';
    for (const [label, value] of rows) {
        const key = document.createElement('span');
        key.className = 'time-axis-diag-key';
        key.textContent = label;
        const val = document.createElement('span');
        val.className = 'time-axis-diag-value';
        val.textContent = value;
        table.append(key, val);
    }
    container.appendChild(table);

    const verdict = document.createElement('div');
    verdict.className = 'time-axis-diag-verdict';
    if (diagnostics.verdict === 'equidistant') {
        verdict.classList.add('ok');
        verdict.textContent = i18n.t('timeAxisDiagVerdictEquidistant');
    } else if (diagnostics.verdict === 'equidistantRepeats') {
        verdict.classList.add('ok');
        verdict.textContent = i18n.t('timeAxisDiagVerdictEquidistantRepeats')
            .replace('{anomalies}', this._timeAxisAnomalyPhrases(diagnostics).join(', '));
    } else if (diagnostics.verdict === 'irregular') {
        verdict.classList.add('warn');
        verdict.textContent = i18n.t('timeAxisDiagVerdictIrregular');
    } else {
        verdict.textContent = i18n.t('timeAxisDiagVerdictUnknown');
    }
    container.appendChild(verdict);

    // The Δt figures skip the repeated timestamps; say so rather than letting
    // the reader wonder why the minimum is not zero.
    if (diagnostics.repeated > 0 && diagnostics.verdict !== null) {
        const note = document.createElement('div');
        note.className = 'time-axis-diag-footnote';
        note.textContent = i18n.t('timeAxisDiagExcludesRepeated');
        container.appendChild(note);
    }
    // Why those rows cannot answer. Without it the value reads as a defect
    // rather than as a property of how this file is read. Markers are assigned
    // in the order the values were built, so each note is findable from the
    // value that raised it.
    footnotes.forEach((text, index) => {
        const note = document.createElement('div');
        note.className = 'time-axis-diag-footnote';
        note.textContent = TIME_AXIS_FOOTNOTE_MARK.repeat(index + 1) + text;
        container.appendChild(note);
    });
};

/**
 * Open the inspector for a file. Creates the ticked derived variables; never
 * plots. Returns the names it created or reused.
 */
proto._openTimeAxisInspector = async function(fileId) {
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!data) return [];
    const timeVar = this._getActiveTimeVar(data);
    if (!timeVar?.data?.length) return [];
    const timeVarName = timeVar.name || 'time';
    const isLazy = !!data._duckdb;

    const block = document.createElement('div');
    block.className = 'time-axis-diag';
    let diagnostics = this._cachedTimeAxisDiagnostics(fileId);
    let controller = null;

    const heading = i18n.t('timeAxisDiagHeading').replace('{time}', timeVarName);
    const storedHeading = i18n.t('timeAxisDiagHeadingStored').replace('{time}', timeVarName);
    // Two <div>s inside the block the modal was handed, so the lazy path can keep
    // re-rendering the first one without losing the second.
    const render = (state = {}, value = diagnostics) => {
        block.textContent = '';
        const transformed = this._transformedTimeAxisDiagnostics(fileId);
        const showBoth = timeAxisViewsDiffer(value, transformed);

        const stored = document.createElement('div');
        stored.className = 'time-axis-diag-section';
        block.appendChild(stored);
        this._renderTimeAxisDiagnosticsBlock(stored, value, {
            heading: showBoth ? storedHeading : heading,
            ...state,
        });
        if (!showBoth) return;

        const plotted = document.createElement('div');
        plotted.className = 'time-axis-diag-section';
        block.appendChild(plotted);
        this._renderTimeAxisDiagnosticsBlock(plotted, transformed, {
            heading: i18n.t('timeAxisDiagHeadingPlotted'),
        });
        const note = document.createElement('div');
        note.className = 'time-axis-diag-footnote';
        note.textContent = i18n.t('timeAxisDiagPlottedNote');
        plotted.appendChild(note);
    };

    const runLazyDiagnostics = () => {
        controller?.abort();
        controller = new AbortController();
        const signal = controller.signal;
        const pending = { status: 'pending', onCancel: () => controller?.abort() };
        render(pending);
        this._computeLazyTimeAxisDiagnostics(fileId, {
            signal,
            onPartial: (partial) => {
                if (signal.aborted) return;
                diagnostics = partial;
                render(pending);
            },
        }).then((complete) => {
            if (signal.aborted) return;
            if (!complete && !diagnostics) {
                // A DuckDB-backed file whose source cannot answer (older source
                // object): say so rather than showing an empty block.
                render({ status: 'error', onRetry: runLazyDiagnostics }, null);
                return;
            }
            if (complete) diagnostics = complete;
            render();
            // The panel's inline verdict can now read this from the cache.
            this._renderFilesList?.();
        }).catch((err) => {
            if (signal.aborted || err?.name === 'AbortError') {
                render({ status: 'cancelled', onRetry: runLazyDiagnostics });
                return;
            }
            console.warn('[time-axis] diagnostics failed:', err);
            render({ status: 'error', onRetry: runLazyDiagnostics });
        });
    };

    if (isLazy && !diagnostics) {
        runLazyDiagnostics();
    } else {
        if (!diagnostics) diagnostics = this._computeEagerTimeAxisDiagnostics(fileId);
        render();
    }

    const existing = new Map(TIME_AXIS_VARIABLE_KINDS
        .map(kind => [kind, this._findTimeAxisEntry(fileId, kind)]));
    const items = TIME_AXIS_VARIABLE_KINDS.map((kind) => {
        const entry = existing.get(kind);
        return {
            value: kind,
            label: i18n.t(kind === 'index' ? 'timeAxisOptionIndexLabel' : 'timeAxisOptionDeltaLabel'),
            code: entry?.name || this._timeAxisVariableName(fileId, data, kind),
            note: entry ? i18n.t('timeAxisOptionExists') : '',
            description: i18n.t(kind === 'index' ? 'timeAxisOptionIndexHelp' : 'timeAxisOptionDeltaHelp')
                .replaceAll('{time}', timeVarName),
            checked: false,
        };
    });

    const escapeHtml = text => String(text).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
    // There is no derived copy of the time values on purpose: the formula engine
    // already takes the axis as an operand, so the dialog points there instead.
    const hint = i18n.t('timeAxisInspectHint')
        .replace('{time}', `<code>${escapeHtml(timeVarName)}</code>`);
    const body = `<p>${i18n.t('timeAxisInspectBody').replaceAll('{time}', escapeHtml(timeVarName))}</p>`
        + (isLazy ? `<p class="time-axis-diag-lazy-note">${i18n.t('timeAxisInspectLazyNote')}</p>` : '');

    let selection = null;
    try {
        selection = await Modal.checklist(
            body,
            {
                title: i18n.t('timeAxisInspectTitle')
                    .replace('{file}', this._fileDisplayName?.(this.files?.get(fileId)) || ''),
                icon: '🕐',
                className: 'modal-dialog-wide modal-dialog-time-axis',
                html: true,
                bodyElement: block,
                items,
                listTitle: i18n.t('timeAxisSignalsHeading'),
                listFooterHtml: `${i18n.t('timeAxisSignalsLead')} ${hint}`,
                confirmText: i18n.t('timeAxisInspectCreate'),
                cancelText: i18n.t('helpClose'),
            },
        );
    } finally {
        // An abandoned dialog must never leave a full-column scan holding the
        // single DuckDB connection hostage.
        controller?.abort();
    }

    const kinds = Array.isArray(selection)
        ? selection.filter(kind => TIME_AXIS_VARIABLE_KINDS.includes(kind))
        : [];
    const created = [];
    for (const kind of kinds) {
        // Each creation re-renders the tree and any panel already using the name.
        const name = await this._materializeTimeAxisVariable(fileId, data, kind);
        if (name) created.push(name);
    }
    return created;
};

}
