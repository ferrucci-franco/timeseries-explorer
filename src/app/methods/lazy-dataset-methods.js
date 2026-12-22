// Derived datasets of a file in memory-saving (lazy) mode, and the
// cross-correlation of one.
//
// A resample and a collapse of repeated timestamps give another axis, so they
// are files of their own (derived-dataset-methods.js). On a lazy file they are
// lazy files of their own: the kernel runs over the source a chunk at a time
// (src/data/chunk-executor.js, runDatasetJob) and writes its rows to a table
// (DuckDbSource.createDatasetTable), which is then adopted as a lazy dataset
// (adoptDatasetTable) — read by every lazy query, zoomed, exported and given
// data tools like a file. The grid is never held in memory; the sinks' budget
// holds the table. Editing, a reload of the source and a session restore run
// the job again, as they recompute an in-memory dataset.
//
// The cross-correlation is a transform of two whole series (an FFT of both):
// it is not a chunked tool and does not pretend to be one. On a lazy file the
// two columns are read into memory up to a budget (LAZY_XCORR_MAX_ROWS) and
// the in-memory kernel runs; a file with more rows is refused with the reason.
//
// What every tool reads first is the axis measured over the whole file —
// `_lazyRealAxisSteps`, the pass of _lazyAxisSteps over the file's time column
// whatever the kind the panel shows it in — for the span, the nominal step,
// the row count and the repeated stamps.

import i18n from '../../i18n/index.js';
import { runDatasetJob } from '../../data/chunk-executor.js';
import { streamColumns } from '../../data/column-stream.js';
import { createResampler, GRID_MULTIPLE_TOLERANCE, normalizeResampleParams, resampleGridLayout } from '../../compute/kernels/regrid.js';
import { doubleLiteral } from '../../data/lazy-tool-sql.js';
import { createCollapser, normalizeCollapseAggregate } from '../../compute/kernels/collapse-repeats.js';
import { DataToolError } from '../../compute/kernels/shared.js';
import { treeForDerivedData } from '../../parsers/csv-tree-grouping.js';

// How many rows a cross-correlation reads into memory: two columns of 8 M
// doubles are 128 MB, the order of what the FFT already holds.
export const LAZY_XCORR_MAX_ROWS = 8_000_000;
// The CSV a dataset writes to disk is built in memory; past this many cells
// it is not a file anyone wants written from a browser tab.
const LAZY_DATASET_CSV_MAX_CELLS = 60_000_000;

export function installLazyDatasetMethods(TargetClass) {
    const proto = TargetClass.prototype;

// ─── The axis, measured over the whole file ─────────────────────────────────

// How many rows the lazy queries serve: the count the loader has (Parquet), or
// one COUNT over the file, kept with the axis statistics.
proto._lazyRowCount = async function(data, { signal } = {}) {
    const meta = data?._duckdb;
    if (!meta) return Number(data?.metadata?.numTimesteps) || 0;
    const known = Number(meta.totalRows);
    if (Number.isFinite(known) && known > 0 && !meta.appendRows) return known;
    const source = meta.source;
    if (source.timeValueSql(data)) return (await this._lazyRealAxisSteps(data, { signal })).rows;
    const key = this._lazyRealAxisKey(data, 'rows');
    if (!this._lazyAxisStepCache) this._lazyAxisStepCache = new Map();
    const cached = this._lazyAxisStepCache.get(key);
    if (cached) return cached.rows;
    const { n } = await source.aggregateOver(source.passSql(data, [], 'TRUE'), 'COUNT(*)::BIGINT AS n', { signal });
    this._lazyAxisStepCache.set(key, { rows: n });
    return n;
};

/**
 * detectRegularSampling over a lazy file's whole time axis: whether every step
 * is a whole multiple of the median one, which "Complete missing timestamps"
 * promises, with the gaps, the missing samples and the repeated stamps it
 * would fill and collapse. The same verdict, step for step: the steps in the
 * file's order (LAG), the first one that is not finite or goes back deciding
 * which of the two is reported, the exact median of the positive finite
 * steps, and each step's multiple rounded as Math.round rounds a non-negative
 * number (DuckDB's round, half away from zero). Two passes and the median's;
 * cached per file like the axis's other measurements.
 */
proto._lazyRegularSampling = async function(data, { signal } = {}) {
    const blank = (reason) => ({ ok: false, step: NaN, gaps: 0, missing: 0, repeats: 0, reason });
    const source = data._duckdb.source;
    const timeSql = source.timeValueSql(data);
    if (!timeSql) return blank('noTimeAxis');
    if (!this._lazyAxisStepCache) this._lazyAxisStepCache = new Map();
    const key = this._lazyRealAxisKey(data, 'regular');
    const cached = this._lazyAxisStepCache.get(key);
    if (cached) return cached;
    const from = `(SELECT t, t - LAG(t) OVER () AS dt, ROW_NUMBER() OVER () AS i FROM (SELECT (${timeSql})::DOUBLE AS t FROM ${source._fromSql(data, [])} WHERE ${timeSql} IS NOT NULL))`;
    const pass = (value = 'NULL') => ({ from, valid: 'TRUE', value });
    const verdict = await (async () => {
        const counts = await source.aggregateOver(pass(), [
            'COUNT(*)::BIGINT AS n',
            'MIN(i) FILTER (WHERE i > 1 AND NOT COALESCE(isfinite(dt), FALSE))::BIGINT AS first_bad',
            'MIN(i) FILTER (WHERE dt < 0)::BIGINT AS first_back',
            'COUNT(*) FILTER (WHERE dt > 0 AND isfinite(dt))::BIGINT AS pos',
        ].join(', '), { signal });
        if (!(counts.n >= 3)) return blank('tooFewSamples');
        const bad = Number.isFinite(counts.first_bad) ? counts.first_bad : Infinity;
        const back = Number.isFinite(counts.first_back) ? counts.first_back : Infinity;
        if (bad < back) return blank('notNumeric');
        if (back < Infinity) return blank('nonMonotonic');
        if (!(counts.pos > 0)) return blank('noStep');
        const mid = counts.pos >> 1;
        const ranks = counts.pos % 2 ? [mid] : [mid - 1, mid];
        const { values } = await source.exactOrderStatisticsOver(pass('CASE WHEN dt > 0 AND isfinite(dt) THEN dt END'), ranks, { signal });
        const step = counts.pos % 2 ? values.get(mid) : (values.get(mid - 1) + values.get(mid)) / 2;
        if (!Number.isFinite(step) || step <= 0) return blank('noStep');
        const s = doubleLiteral(step);
        const band = doubleLiteral(step * GRID_MULTIPLE_TOLERANCE);
        const m = `round(dt / ${s})`;
        const steps = await source.aggregateOver(pass(), [
            `COUNT(*) FILTER (WHERE i > 1 AND abs(dt - ${m} * ${s}) > ${band})::BIGINT AS irregular`,
            `COUNT(*) FILTER (WHERE i > 1 AND ${m} = 0)::BIGINT AS repeats`,
            `COUNT(*) FILTER (WHERE i > 1 AND ${m} > 1)::BIGINT AS gaps`,
            `COALESCE(SUM(${m} - 1) FILTER (WHERE i > 1 AND ${m} > 1), 0)::DOUBLE AS missing`,
        ].join(', '), { signal });
        if (steps.irregular > 0) return blank('irregularStep');
        return { ok: true, step, gaps: steps.gaps, missing: steps.missing, repeats: steps.repeats, reason: null };
    })();
    this._lazyAxisStepCache.set(key, verdict);
    return verdict;
};

// The same, for a panel that cannot wait: the verdict when there is one;
// otherwise null, with the passes started and the panel synced again after.
proto._lazyRegularSamplingNow = function(data) {
    const key = this._lazyRealAxisKey(data, 'regular');
    const cached = this._lazyAxisStepCache?.get(key);
    if (cached) return cached;
    if (!this._lazyAxisStepRuns) this._lazyAxisStepRuns = new Map();
    if (!this._lazyAxisStepRuns.has(key)) {
        const run = this._lazyRegularSampling(data)
            .then(() => this._syncDataTools?.())
            .catch(err => console.warn('[duckdb] could not judge the sampling:', err?.message || err))
            .finally(() => this._lazyAxisStepRuns.delete(key));
        this._lazyAxisStepRuns.set(key, run);
    }
    return null;
};

proto._lazyRealAxisKey = function(data, what) {
    const meta = data._duckdb;
    return JSON.stringify([meta.tableName, Number(meta.appendRows) || 0, what, meta.source.timeValueSql(data)]);
};

// detectSamplingGaps over the file's time column, whatever kind the panel reads
// the axis in: `{ timed, generated, rows, medianDt, hasNominalStep, reason,
// count, totalMissing, usableAxis, repeats, nonFinite }`. A generated axis
// (row numbers) is `timed: false` with the rows counted. Measured once per
// file: a reload is a new table, rows appended live a new count.
proto._lazyRealAxisSteps = async function(data, { signal } = {}) {
    const meta = data._duckdb;
    const source = meta.source;
    const timeSql = source.timeValueSql(data);
    if (!this._lazyAxisStepCache) this._lazyAxisStepCache = new Map();
    const key = this._lazyRealAxisKey(data, 'axis');
    const cached = this._lazyAxisStepCache.get(key);
    if (cached) return cached;
    let steps;
    if (!timeSql) {
        const rows = await this._lazyRowCount(data, { signal });
        steps = { timed: false, generated: true, rows, medianDt: NaN, hasNominalStep: false, reason: 'noTimeAxis', count: 0, totalMissing: 0, usableAxis: true, repeats: 0, nonFinite: 0 };
    } else if (this._lazyToolTimeAxis(data).timeSql === timeSql) {
        // The pass the filter, the integral and the fill read (_lazyAxisSteps):
        // made once per file whichever tool asks first — 35 s on 20 M rows.
        steps = { ...await this._lazyAxisSteps(data, { signal }), timed: true, generated: false };
    } else {
        steps = { timed: true, generated: false, ...await this._lazyStepStats(data, timeSql, [], { signal }) };
    }
    this._lazyAxisStepCache.set(key, steps);
    while (this._lazyAxisStepCache.size > 16) this._lazyAxisStepCache.delete(this._lazyAxisStepCache.keys().next().value);
    return steps;
};

// The same, for a panel that cannot wait: the measurement when there is one;
// otherwise null, with the measurement started in the background and the
// panel synced again when it is in.
proto._lazyRealAxisStepsNow = function(data) {
    const key = this._lazyRealAxisKey(data, 'axis');
    const cached = this._lazyAxisStepCache?.get(key);
    if (cached) return cached;
    if (!this._lazyAxisStepRuns) this._lazyAxisStepRuns = new Map();
    if (!this._lazyAxisStepRuns.has(key)) {
        const run = this._lazyRealAxisSteps(data)
            .then(() => this._syncDataTools?.())
            .catch(err => console.warn('[duckdb] could not measure the time axis:', err?.message || err))
            .finally(() => this._lazyAxisStepRuns.delete(key));
        this._lazyAxisStepRuns.set(key, run);
    }
    return null;
};

// What the resampler and the collapse read of a lazy file's axis, for the
// panel's summary: null while it is being measured.
// `{ rows, span, first, last, sourceStep, gaps, repeats, steps }`.
proto._lazyDatasetAxisNow = function(data) {
    const steps = this._lazyRealAxisStepsNow(data);
    return steps ? this._lazyDatasetAxisFrom(data, steps) : null;
};

proto._lazyDatasetAxisFrom = function(data, steps) {
    const rows = Number(steps.rows) || 0;
    // The ends of the axis: MIN and MAX over the file (the loader's), the
    // first and last row of a monotonic axis; row numbers for a generated one.
    const first = steps.generated ? 0 : Number(data.metadata?.timeStart);
    const last = steps.generated ? Math.max(0, rows - 1) : Number(data.metadata?.timeEnd);
    return {
        rows,
        first,
        last,
        span: last - first,
        sourceStep: steps.generated ? 1 : steps.medianDt,
        gaps: steps.hasNominalStep && steps.count > 0 ? { count: steps.count, missing: steps.totalMissing } : null,
        repeats: steps.repeats || 0,
        steps,
    };
};

// ─── The job ────────────────────────────────────────────────────────────────

/**
 * Run a kernel over the whole source into a new dataset table, behind an
 * overlay with progress and Cancel. Returns `{ dataset, rows, written }`, or
 * null when it was cancelled (the table is dropped then). Anything else that
 * stops it is thrown, with a message for the panel.
 */
proto._runLazyDatasetJob = async function(data, { name, sourceNames, timeColumn, columns, estimatedRows, kernel, keepPart = null }, { signal = null, overlayDelayMs = 0 } = {}) {
    const source = data._duckdb.source;
    // The same dataset of the same file, kept from an earlier session (the
    // database on disk; DuckDbSource.keepResult): adopted, not run again.
    const keepKey = keepPart ? source.keptResultKey?.(data, keepPart) : null;
    if (keepKey) {
        const kept = await source.findKeptResult(data, keepKey);
        if (kept?.sink?.dataset) {
            return { dataset: kept.sink, rows: kept.record.rows, written: kept.record.written, report: kept.record.report ?? null, keepKey, reused: true };
        }
    }
    const budgetBytes = this._lazySinkBudgetBytes();
    if (budgetBytes !== null) source.sinkBudgetBytes = budgetBytes;
    // With the database on disk, what the browser still grants it.
    await source.refreshDiskBudget?.();
    // Refused before reading anything when the size of the result is known
    // (a resample's grid); otherwise the writer stops at the budget.
    if (Number.isFinite(estimatedRows) && estimatedRows > 0) {
        const budget = source.sinkBudget();
        if (budget.used + source.sinkBytesFor(estimatedRows, columns.length) > budget.limit) {
            throw new Error(this._lazySinkErrorMessage(name, { code: 'SINK_BUDGET', ...budget }));
        }
    }
    const controller = new AbortController();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener?.('abort', () => controller.abort(), { once: true });
    const token = {
        get cancelled() { return controller.signal.aborted; },
        set cancelled(value) { if (value) controller.abort(); },
    };
    let overlay = null;
    const openOverlay = () => {
        overlay = this._showBusyOverlay?.({ title: i18n.t('dataToolSinkRunning').replace('{name}', name), token }) || null;
    };
    const overlayTimer = overlayDelayMs > 0 ? setTimeout(openOverlay, overlayDelayMs) : null;
    if (!overlayTimer) openOverlay();
    const progress = ({ rows: done, totalRows: total }) => {
        overlay?.progress(total
            ? i18n.t('csvExportProgress')
                .replace('{done}', i18n.formatNumber(Math.min(done, total)))
                .replace('{total}', i18n.formatNumber(total))
            : i18n.t('csvExportProgressRows').replace('{done}', i18n.formatNumber(done)));
    };
    try {
        const dataset = await source.createDatasetTable(data, { timeColumn, columns, ...(keepKey ? { table: source.keptResultTable(keepKey) } : {}) });
        const writer = source.openDatasetWriter(data, dataset);
        const { rows, written } = await runDatasetJob({ data, sourceNames, kernel, writer, signal: controller.signal, onProgress: progress });
        const report = kernel.report?.() ?? null;
        if (keepKey) {
            await source.keepResult(data, keepKey, dataset, { rows, written, report })
                .catch(err => console.warn('[duckdb] could not keep a dataset:', err?.message || err));
        }
        return { dataset, rows, written, report, keepKey };
    } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') return null;
        throw new Error(this._lazySinkErrorMessage(name, err));
    } finally {
        if (overlayTimer) clearTimeout(overlayTimer);
        overlay?.close();
    }
};

// What a cancelled job throws to the commit paths, which drop it silently.
function cancelledError() {
    const err = new Error('Job cancelled');
    err.cancelled = true;
    return err;
}

// ─── The resample ───────────────────────────────────────────────────────────

/**
 * A resampled dataset of a lazy file, from its recipe. What
 * _computeResampleDataset returns for a file in memory, with the dataset a
 * lazy file of its own.
 */
proto._computeLazyResampleDataset = async function(sourceFileId, sourceData, recipe, name = recipe.name || '') {
    const source = sourceData._duckdb.source;
    const time = this._resampleTimeContext(sourceData);
    const names = this._resampleTargetNames(sourceData, recipe.sourceName || '');
    if (!names.length) {
        const err = new Error('No variables to resample');
        err.code = 'outlierNoVariables';
        throw err;
    }
    const params = normalizeResampleParams(recipe.params || {});
    // What runResample refuses over an array.
    if (params.gridMode === 'calendar' && time.kind !== 'datetime') throw new DataToolError('dataToolResampleCalendarNotDatetime');
    const gridParams = this._resampleGridParams(params, time.kind);
    const steps = await this._lazyRealAxisSteps(sourceData);
    // What resampleSourceAxis refuses over an array.
    if (steps.timed && steps.nonFinite > 0) throw new DataToolError('dataToolResampleTimeInvalid');
    if (steps.timed && steps.reason === 'nonMonotonic') throw new DataToolError('dataToolResampleTimeNotAscending');
    const axis = this._lazyDatasetAxisFrom(sourceData, steps);
    if (axis.rows < 2) throw new DataToolError('dataToolResampleTooShort');
    const layout = resampleGridLayout(axis.first, axis.last, gridParams, axis.sourceStep, { maxPoints: Infinity });
    const resampler = createResampler(layout, { ...gridParams, sourceStep: axis.sourceStep }, { columns: names.length });
    const timeName = time.name || 'time';
    const run = await this._runLazyDatasetJob(sourceData, {
        name: name || 'resample',
        sourceNames: names,
        timeColumn: timeName,
        columns: names,
        estimatedRows: layout.count,
        kernel: {
            push: chunk => resampler.push(chunk.x, names.map(n => chunk.yByVar.get(n))),
            flush: () => resampler.flush(),
            report: () => resampler.report(),
        },
        keepPart: JSON.stringify(['resample', names.map(n => source._valueExpressionSql(sourceData.variables[n], n, { castDouble: true })), time.kind, timeName, gridParams, axis]),
    });
    if (!run) throw cancelledError();
    const report = run.report || resampler.report();
    const adopted = await source.adoptDatasetTable(sourceData, run.dataset, {
        timeName,
        timeKind: time.kind === 'datetime' ? 'datetime' : 'numeric',
        overviewPoints: sourceData._duckdb.overviewPoints || 10000,
    });
    // A kept dataset is told again by its key: what is computed over it can
    // be kept in turn.
    if (run.keepKey && adopted?._duckdb) {
        adopted._duckdb.fingerprint = run.keepKey;
        adopted._duckdb.readKey = '';
    }
    const scale = this._resampleAxisScale(time.kind);
    const data = this._buildLazyDatasetData(sourceData, time, adopted, names, 'resample', {
        resample: {
            method: params.method,
            gridMode: params.gridMode,
            gapPolicy: params.gapPolicy,
            step: layout.step / scale,
            sourceKind: time.kind,
            ...(params.gridMode === 'calendar' ? { period: params.period } : {}),
        },
    });
    return {
        data,
        resampled: {
            grid: null,
            columns: null,
            step: layout.step,
            sourceStep: axis.sourceStep,
            emptyCounts: report.emptyCounts,
            bridgedCounts: report.bridgedCounts,
            gapLeftCounts: report.gapLeftCounts,
        },
        names,
    };
};

// ─── The collapse ───────────────────────────────────────────────────────────

/** A lazy file with one row per instant, from its recipe (see _computeCollapseDataset). */
proto._computeLazyCollapseDataset = async function(sourceFileId, sourceData, recipe, name = recipe.name || '') {
    const source = sourceData._duckdb.source;
    const time = this._resampleTimeContext(sourceData);
    const names = this._resampleTargetNames(sourceData, recipe?.sourceName || '');
    if (!names.length) {
        const err = new Error('No variables to collapse');
        err.code = 'outlierNoVariables';
        throw err;
    }
    if (time.kind === 'index' || !source.timeValueSql(sourceData)) throw new DataToolError('dataToolCollapseNoTimeAxis');
    const steps = await this._lazyRealAxisSteps(sourceData);
    const aggregate = normalizeCollapseAggregate(recipe?.params?.aggregate);
    const collapser = createCollapser({ aggregate }, { columns: names.length });
    const timeName = time.name || 'time';
    const run = await this._runLazyDatasetJob(sourceData, {
        name: name || 'collapse',
        sourceNames: names,
        timeColumn: timeName,
        columns: names,
        estimatedRows: Math.max(0, (Number(steps.rows) || 0) - (Number(steps.repeats) || 0)),
        kernel: {
            push: chunk => collapser.push(chunk.x, names.map(n => chunk.yByVar.get(n))),
            flush: () => collapser.flush(),
            report: () => collapser.report(),
        },
        keepPart: JSON.stringify(['collapse', names.map(n => source._valueExpressionSql(sourceData.variables[n], n, { castDouble: true })), time.kind, timeName, aggregate]),
    });
    if (!run) throw cancelledError();
    const report = run.report || collapser.report();
    const adopted = await source.adoptDatasetTable(sourceData, run.dataset, {
        timeName,
        timeKind: time.kind === 'datetime' ? 'datetime' : 'numeric',
        overviewPoints: sourceData._duckdb.overviewPoints || 10000,
    });
    // A kept dataset is told again by its key: what is computed over it can
    // be kept in turn.
    if (run.keepKey && adopted?._duckdb) {
        adopted._duckdb.fingerprint = run.keepKey;
        adopted._duckdb.readKey = '';
    }
    const groups = report.groups;
    const data = this._buildLazyDatasetData(sourceData, time, adopted, names, 'collapse', {
        // One row per instant is the point, so the copy has nothing left to
        // repeat — and the notice must not fire again on the result.
        datetimeRepeats: { samples: groups, repeated: 0, longestRun: groups ? 1 : 0 },
        collapse: { aggregate, collapsed: report.collapsed, sourceRows: report.rows },
    });
    return { data, result: { groups, collapsed: report.collapsed, aggregate }, names };
};

// ─── The dataset as a file ──────────────────────────────────────────────────

// The adopted table dressed as _buildResampledData / _buildCollapsedData dress
// a dataset in memory: the source's labels, interpolation and units on each
// variable, its parameters copied through, the metadata of the tool, and the
// source's folders in the tree. The variables keep what makes them lazy
// (`_duckdbCol`), and the dataset keeps its `_duckdb`.
proto._buildLazyDatasetData = function(sourceData, time, adopted, names, tool, extraMetadata = {}) {
    const kind = time.kind;
    const timeName = time.name || 'time';
    const variables = {};
    const abscissa = adopted.variables[adopted.metadata.timeName] || Object.values(adopted.variables).find(v => v.kind === 'abscissa');
    abscissa.name = timeName;
    abscissa.description = time.variable?.description || abscissa.description || '';
    abscissa.source = tool;
    if (kind === 'datetime') {
        abscissa.timeKind = 'datetime';
        abscissa.timeDisplayMode = 'calendar';
        abscissa.description = abscissa.description || '[datetime]';
    } else if (kind === 'index' && tool === 'resample') {
        // A resampled index axis is no longer a row count: the values are
        // fractional row positions, published as the plain numbers they hold.
        abscissa.description = abscissa.description || '[sample]';
    }
    variables[timeName] = abscissa;
    for (const name of names) {
        const variable = adopted.variables[name];
        const source = sourceData.variables[name];
        if (!variable) continue;
        variables[name] = {
            ...variable,
            name,
            displayName: source?.displayName || name,
            description: source?.description || '',
            kind: 'variable',
            dataType: this.parser._detectDataType(variable.data, 'variable'),
            isConstant: this.parser._isConstantValues(variable.data),
            interpolation: source?.interpolation || 'linear',
            negate: false,
            source: tool,
        };
    }
    // Parameters are constants: they have no sampling to change.
    for (const [name, variable] of Object.entries(sourceData.variables || {})) {
        if (variable?.kind !== 'parameter' || variables[name]) continue;
        variables[name] = { ...variable, source: tool };
    }
    const first = Number(adopted.metadata.timeStart);
    const metadata = {
        ...adopted.metadata,
        numVariables: Object.keys(variables).length,
        numParams: Object.values(variables).filter(v => v.kind === 'parameter').length,
        numTimevarying: names.length,
        timeName,
        timeKind: kind === 'datetime' ? 'datetime' : 'numeric',
        timeDisplayMode: kind === 'datetime' ? 'calendar' : 'numeric',
        timeOriginMs: kind === 'datetime' && Number.isFinite(first) ? first : 0,
        ...extraMetadata,
    };
    const data = {
        filename: '',
        metadata,
        variables,
        tree: treeForDerivedData(sourceData, metadata, variables, vars => this.parser._buildTree(vars)),
        _duckdb: adopted._duckdb,
    };
    return data;
};

// The CSV a lazy dataset writes to disk: every row, read from its table.
// The same CSV as a Blob, built as the exact CSV export builds its own: read a
// chunk at a time, the text gathered into parts that go to a Blob every 32 MB —
// a Blob's bytes live with the browser, outside the JavaScript heap, and can go
// to disk — so a dataset of any length is written out ("Save as file") with no
// more than a few chunks of text held at once. `onRows` is told the rows so far.
proto._lazyDatasetCsvBlob = async function(data, { onRows = null, signal = null } = {}) {
    const timeName = data?.metadata?.timeName;
    const abscissa = data?.variables?.[timeName];
    const names = Object.entries(data?.variables || {})
        .filter(([name, variable]) => name !== timeName && variable?.kind !== 'parameter' && data._duckdb?.source?.hasSqlValue(variable))
        .map(([name]) => name);
    const rows = Number(data?._duckdb?.totalRows) || 0;
    if (!abscissa || !rows) throw new Error('Dataset is empty');
    const isDatetime = data.metadata?.timeKind === 'datetime';
    const header = (name, variable) => {
        const unit = (String(variable?.description || '').match(/\[([^\]]+)\]/) || [])[1] || '';
        return unit ? `${name} [${unit}]` : name;
    };
    const cell = value => (Number.isFinite(value) ? String(value) : '');
    const quote = text => (/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    const SPILL_CHARS = 32 * 1024 * 1024;
    const spilled = [];
    let parts = [`${[header(timeName, abscissa), ...names.map(name => header(name, data.variables[name]))].map(quote).join(',')}\n`];
    let chars = parts[0].length;
    let done = 0;
    for await (const chunk of streamColumns(data, names, { signal })) {
        const columns = names.map(name => chunk.yByVar.get(name));
        const lines = [];
        for (let r = 0; r < chunk.x.length; r++) {
            const t = chunk.x[r];
            let line = isDatetime ? (Number.isFinite(t) ? new Date(t).toISOString() : '') : cell(t);
            for (const column of columns) line += `,${cell(column[r])}`;
            lines.push(line);
        }
        const text = `${lines.join('\n')}\n`;
        parts.push(text);
        chars += text.length;
        if (chars >= SPILL_CHARS) {
            spilled.push(new Blob(parts));
            parts = [];
            chars = 0;
        }
        done += chunk.x.length;
        onRows?.(done);
    }
    return new Blob([...spilled, ...parts], { type: 'text/csv;charset=utf-8;' });
};

// The CSV as bytes, for what needs them whole (a project session writing the
// dataset out): held to a size an array can take.
proto._lazyDatasetCsvBytes = async function(data) {
    const timeName = data?.metadata?.timeName;
    const names = Object.entries(data?.variables || {})
        .filter(([name, variable]) => name !== timeName && variable?.kind !== 'parameter' && data._duckdb?.source?.hasSqlValue(variable));
    const rows = Number(data?._duckdb?.totalRows) || 0;
    if (rows * (names.length + 1) > LAZY_DATASET_CSV_MAX_CELLS) throw new Error('Dataset is too large to serialize');
    return new Uint8Array(await (await this._lazyDatasetCsvBlob(data)).arrayBuffer());
};

// ─── The cross-correlation ──────────────────────────────────────────────────

// The rows of a lazy file when the loader already knows them (no query), else
// 0: what the cross-correlation's budget is checked against before the axis is
// measured at all.
proto._lazyKnownRows = function(data) {
    const meta = data?._duckdb;
    if (!meta) return 0;
    // `totalRows` is exact (a view over a CSV leaves it unset); the scan's
    // count of the rows with a time, in the metadata, is a floor of the file's
    // rows — enough to know a file is past a budget.
    const total = Number(meta.totalRows);
    const scanned = Number(data.metadata?.numTimesteps);
    const exact = !meta.appendRows && Number.isFinite(total) && total > 0 ? total : 0;
    return Math.max(exact, Number.isFinite(scanned) && scanned > 0 ? scanned : 0);
};

const lazyXcorrTooLarge = (length) => ({
    ok: false, code: 'dataToolXcorrLazyTooLarge', kind: 'numeric', unit: '', dt: NaN, length, tooLarge: true,
});

// _xcorrAxis for a lazy file, from the axis measured over the whole file: the
// panel's version returns a "measuring" refusal until that is in. A file past
// the row budget is refused at once, before the axis is measured: the four
// queries that measure it (14 s on 10 M rows) would only end in that refusal.
proto._lazyXcorrAxis = function(data) {
    const known = this._lazyKnownRows(data);
    if (known > LAZY_XCORR_MAX_ROWS) return lazyXcorrTooLarge(known);
    const steps = this._lazyXcorrAxisStepsNow(data);
    if (!steps) return { ok: false, code: 'dataToolLazyMeasuringAxis', kind: 'numeric', unit: '', dt: NaN, length: 0, measuring: true };
    return this._lazyXcorrAxisFrom(data, steps);
};

// The axis measurement for the panel, started in the background and stopped
// when the tool is left (_abortXcorrAxis): its queries carry the signal. A
// measurement another tool already has in flight is waited for, not repeated.
proto._lazyXcorrAxisStepsNow = function(data) {
    const key = this._lazyRealAxisKey(data, 'axis');
    const cached = this._lazyAxisStepCache?.get(key);
    if (cached) return cached;
    if (!this._lazyAxisStepRuns) this._lazyAxisStepRuns = new Map();
    if (this._lazyAxisStepRuns.has(key)) return null;
    const controller = new AbortController();
    const run = this._lazyRealAxisSteps(data, { signal: controller.signal })
        .then(() => this._syncDataTools?.())
        .catch(err => {
            if (controller.signal.aborted || err?.name === 'AbortError') return;
            console.warn('[duckdb] could not measure the time axis:', err?.message || err);
        })
        .finally(() => {
            if (this._lazyAxisStepRuns.get(key) === run) this._lazyAxisStepRuns.delete(key);
            if (this._xcorrAxisRun?.controller === controller) this._xcorrAxisRun = null;
        });
    this._lazyAxisStepRuns.set(key, run);
    this._xcorrAxisRun = { key, data, controller };
    return null;
};

// Leaving the tool (another tool picked, another file active) stops the
// measurement it started. `keep` is the file whose measurement stays wanted.
proto._abortXcorrAxis = function(keep = null) {
    const run = this._xcorrAxisRun;
    if (!run || (keep && run.data === keep)) return;
    this._xcorrAxisRun = null;
    this._lazyAxisStepRuns?.delete(run.key);
    run.controller.abort();
};

proto._lazyXcorrAxisAsync = async function(data, { signal } = {}) {
    const known = this._lazyKnownRows(data);
    if (known > LAZY_XCORR_MAX_ROWS) return lazyXcorrTooLarge(known);
    return this._lazyXcorrAxisFrom(data, await this._lazyRealAxisSteps(data, { signal }));
};

proto._lazyXcorrAxisFrom = function(data, steps) {
    const time = this._resampleTimeContext(data);
    const length = Number(steps.rows) || 0;
    if (length > LAZY_XCORR_MAX_ROWS) return lazyXcorrTooLarge(length);
    if (time.kind === 'index' || !steps.timed) {
        return { ok: true, code: '', kind: 'index', unit: i18n.t('dataToolResampleUnitSamples'), dt: 1, length };
    }
    if (!steps.hasNominalStep || !(steps.medianDt > 0)) {
        return {
            ok: false,
            code: steps.reason === 'nonMonotonic' ? 'dataToolXcorrBackwards' : 'dataToolXcorrIrregular',
            kind: time.kind, unit: '', dt: NaN, length,
        };
    }
    const unit = this._resampleUnitLabel(time.kind, time.variable);
    return { ok: true, code: '', kind: time.kind, unit, dt: steps.medianDt / this._resampleAxisScale(time.kind), length };
};

/**
 * The two columns of a lazy file, whole, for the cross-correlation — up to the
 * budget, past which the file is refused. Read behind an overlay with Cancel.
 * @returns {Promise<{ x: Float64Array, y: Float64Array }>}
 */
proto._computeLazyXcorrInputs = async function(data, xName, yName, rows) {
    if (!(Number(rows) > 0) || Number(rows) > LAZY_XCORR_MAX_ROWS) throw new DataToolError('dataToolXcorrLazyTooLarge');
    const names = xName === yName ? [xName] : [xName, yName];
    const x = new Float64Array(rows);
    const y = xName === yName ? x : new Float64Array(rows);
    const controller = new AbortController();
    const token = {
        get cancelled() { return controller.signal.aborted; },
        set cancelled(value) { if (value) controller.abort(); },
    };
    const overlay = this._showBusyOverlay?.({ title: i18n.t('dataToolLazyReading'), token }) || null;
    let at = 0;
    try {
        for await (const chunk of streamColumns(data, names, { signal: controller.signal })) {
            const n = chunk.x.length;
            if (at + n > rows) throw new DataToolError('dataToolXcorrLazyTooLarge');
            x.set(chunk.yByVar.get(xName), at);
            if (y !== x) y.set(chunk.yByVar.get(yName), at);
            at += n;
            overlay?.progress(i18n.t('csvExportProgress')
                .replace('{done}', i18n.formatNumber(Math.min(at, rows)))
                .replace('{total}', i18n.formatNumber(rows)));
            if (controller.signal.aborted) throw cancelledError();
        }
    } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') throw cancelledError();
        throw err;
    } finally {
        overlay?.close();
    }
    return { x: x.subarray(0, at), y: y === x ? x.subarray(0, at) : y.subarray(0, at) };
};

}
