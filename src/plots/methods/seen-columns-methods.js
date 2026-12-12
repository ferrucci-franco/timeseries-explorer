// The columns of a file as they are seen: with its crop, its time shift and
// display, its gain, its offset and each variable's sign applied. Every row,
// a chunk at a time, whether the file is in memory or in memory-saving mode.
//
//   for await (const { time, values, rows } of manager._seenColumns(fileId, names, { signal })) { … }
//
// It is what a consumer outside the plots reads when it wants "what the user
// is looking at" — Python's `sig`, `t` and `df` are filled from it
// (src/app/methods/python-load-methods.js).
//
//   · a file in memory goes through the pipeline the plots draw from
//     (_getTransformedTimeData, _getTransformedVariableData);
//   · a lazy file is read from the file itself (streamColumns), never from
//     the overview in memory, and each chunk goes through the transform the
//     lazy analyses use for rows read from the file
//     (_transformFetchedPhaseTrajectory).
// scripts/test-lazy-python-load.mjs checks that both give the same numbers.
//
// Every chunk owns its arrays (Float64Array, copies): a caller may hand their
// buffers to a worker.
import { streamColumns } from '../../data/column-stream.js';

const CHUNK_ROWS = 262144;

function abortError() {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    return error;
}

function copyRows(source, from, to) {
    const out = new Float64Array(to - from);
    const end = Math.min(to, source?.length || 0);
    // A column shorter than the time has no value below its last row.
    if (end < to) out.fill(NaN, Math.max(0, end - from));
    if (ArrayBuffer.isView(source)) {
        if (end > from) out.set(source.subarray(from, end));
    } else {
        for (let i = from; i < end; i++) {
            const value = source[i];
            out[i - from] = value === null || value === undefined || value === '' ? NaN : Number(value);
        }
    }
    return out;
}

export function installPlotSeenColumnsMethods(PlotManager) {
    const proto = PlotManager.prototype;

    /**
     * What a file's time is once displayed, for whoever takes its values out
     * of the app:
     *   'calendar'  the values are milliseconds since 1970 (UTC);
     *   'index'     the values count rows (0, 1, 2…);
     *   'seconds'   anything else: seconds, as the axis shows them.
     */
    proto._seenTimeKind = function(fileId) {
        const model = this._timeAxisModel(fileId);
        if (model.display === 'calendar' && !model.highResGeneratedCalendar) return 'calendar';
        if (model.display === 'index') return 'index';
        return 'seconds';
    };

    /**
     * The variables of a file that can be read as columns of numbers over the
     * file's time, and what stands in the way for the others.
     * @returns {{
     *   timeName: string, timeKind: 'calendar'|'index'|'seconds', lazy: boolean,
     *   rows: number, rowsExact: boolean,
     *   variables: { name: string, unit: string, reason: ''|'text'|'own-index'|'no-source' }[],
     * }}
     *   `rows` is exact for a file in memory. For a lazy file it is the file's
     *   row count, before any crop (`rowsExact` false when a crop is set or the
     *   count is not known).
     */
    proto._seenColumnsInfo = function(fileId) {
        const entry = this.files.get(fileId);
        const data = entry?.data;
        if (!data) return null;
        const lazy = !!data._duckdb;
        const timeVar = this._getTimeVar(fileId);
        const variables = [];
        for (const [name, variable] of Object.entries(data.variables || {})) {
            if (variable.kind === 'abscissa') continue;
            let reason = '';
            if (variable.dataType === 'string') reason = 'text';
            else if (variable.independentIndex && variable.kind !== 'parameter') reason = 'own-index';
            else if (lazy && !data._duckdb.source?.hasSqlValue?.(variable)) reason = 'no-source';
            variables.push({ name, unit: this._extractUnit?.(variable.description) || '', reason });
        }
        const transform = this._fileTransform(fileId);
        const cropped = transform.cropStart !== null || transform.cropEnd !== null;
        let rows;
        let rowsExact;
        if (lazy) {
            const total = Number(data._duckdb.totalRows ?? data.metadata?.numTimesteps);
            rows = Number.isFinite(total) && total > 0 ? total : 0;
            rowsExact = rows > 0 && !cropped;
        } else {
            rows = this._getTransformedTimeData(fileId).length;
            rowsExact = true;
        }
        return {
            timeName: timeVar?.name || data.metadata?.timeName || 'time',
            timeKind: this._seenTimeKind(fileId),
            lazy,
            rows,
            rowsExact,
            variables,
        };
    };

    /**
     * Every row of `varNames` as seen, in the file's order.
     * @param {string} fileId
     * @param {string[]} varNames variables with no `reason` in _seenColumnsInfo
     * @param {{ signal?: AbortSignal, chunkRows?: number }} [options]
     * @yields {{ time: Float64Array, values: Map<string, Float64Array>, rows: number }}
     */
    proto._seenColumns = async function* (fileId, varNames, { signal = null, chunkRows = CHUNK_ROWS } = {}) {
        const data = this.files.get(fileId)?.data;
        if (!data) return;
        const names = [...new Set(varNames || [])].filter(name => data.variables?.[name] && data.variables[name].kind !== 'abscissa');
        const step = Math.max(1, Math.round(Number(chunkRows) || CHUNK_ROWS));

        if (data._duckdb) {
            // A file needs one column to be read at all; with none asked for,
            // any one carries the rows whose time is wanted.
            const carrier = names.length ? [] : Object.keys(data.variables || {})
                .filter(name => data.variables[name].kind !== 'abscissa' && data._duckdb.source?.hasSqlValue?.(data.variables[name]))
                .slice(0, 1);
            for await (const chunk of streamColumns(data, names.length ? names : carrier, { signal, chunkRows: step })) {
                if (signal?.aborted) throw abortError();
                // The file row of each value: a generated time axis is built
                // from it. The stream is the whole file, in order.
                const rowIndex = new Float64Array(chunk.x.length);
                for (let i = 0; i < rowIndex.length; i++) rowIndex[i] = chunk.rowStart + i;
                const transformed = this._transformFetchedPhaseTrajectory(fileId, chunk.x, rowIndex, chunk.yByVar, names);
                const rows = transformed.time.length;
                if (!rows) continue;
                yield { time: transformed.time, values: transformed.valuesByVar, rows };
            }
            return;
        }

        const time = this._getTransformedTimeData(fileId);
        const columns = names.map(name => this._getTransformedVariableData(fileId, name));
        const length = time.length;
        for (let from = 0; from < length; from += step) {
            if (signal?.aborted) throw abortError();
            const to = Math.min(length, from + step);
            const values = new Map();
            names.forEach((name, index) => values.set(name, copyRows(columns[index], from, to)));
            yield { time: copyRows(time, from, to), values, rows: to - from };
            // A turn of the event loop between chunks, as a lazy file gives by
            // waiting on its engine.
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    };
}
