// The measurement cursors (A|B) on a file in memory-saving (lazy) mode.
//
// In memory a cursor reads the curve between the two rows around it. On a
// lazy file the arrays in memory are an overview and the curve drawn is the
// rows the last viewport query returned, thinned to the screen when zoomed
// out, so reading them gave a value that changed with the zoom (Codex
// re-audit M4). The cursor now reads the rows around it from the file
// (DuckDbSource.fetchSourceWindow), transformed as the panel transforms its
// rows (_transformFetchedPhaseTrajectory), and interpolates them with the very
// code the in-memory path uses, so both give the same numbers.
//
// While the rows are on their way the readout is drawn from the curve as
// drawn and marked provisional (≈). A newer position of the same cursor
// supersedes the request of an older one: its rows are dropped when they
// come. docs/any-size-files.md, "Cursores A|B".

// Rows read on each side of a cursor. Two are enough to interpolate; a few
// more let a small move of the cursor stay inside the window it has.
export const LAZY_CURSOR_CONTEXT_ROWS = 16;
// Wait this long after the last move before asking (a drag moves the cursor
// on every frame).
export const LAZY_CURSOR_DEBOUNCE_MS = 40;
// Windows kept per plot (A and B of the time view, on a trace or two).
const MAX_WINDOWS = 8;

export function installPlotCursorLazyMethods(TargetClass) {
    const proto = TargetClass.prototype;

    proto._isLazyCursorTrace = function(view, trace) {
        return !!(!view?.isSpectrum && trace && this.files.get(trace.fileId)?.data?._duckdb?.source?.fetchSourceWindow);
    };

    // What a window of rows depends on besides the cursor's position: the
    // trace, the file's transform and the variable's definition (a derived
    // signal redefined, the sign inverted). A window read under another key
    // is never used.
    proto._lazyCursorRowsKey = function(trace) {
        const data = this.files.get(trace.fileId)?.data;
        const variable = data?.variables?.[trace.varName];
        return JSON.stringify([
            trace.fileId,
            trace.varName,
            this._fileTransform(trace.fileId),
            !!this.isVariableSignInverted?.(trace.fileId, trace.varName),
            variable?._duckdbCol || null,
            variable?._duckdbExpr || null,
            data?._duckdb?.tableName || null,
            data?._duckdb?.totalRows ?? null,
        ]);
    };

    proto._lazyCursorState = function(plot) {
        if (!plot._lazyCursorRows) plot._lazyCursorRows = { windows: [], pending: new Map(), timers: new Map(), tokens: new Map() };
        return plot._lazyCursorRows;
    };

    // A window covers x when x lies between two of its rows, or past its
    // first (last) row where that row is the first (last) the file has.
    const covers = (entry, x) => {
        const times = entry.times;
        const n = times.length;
        if (!n || !Number.isFinite(x)) return false;
        const lo = times[0];
        const hi = times[n - 1];
        return (x >= lo || entry.atStart) && (x <= hi || entry.atEnd);
    };

    /**
     * The rows read from the file around x for this trace, or null when none
     * cover it yet. { times, values } in the panel's coordinates.
     */
    proto._lazyCursorRowsAt = function(plot, trace, x) {
        const state = plot?._lazyCursorRows;
        if (!state?.windows.length) return null;
        const key = this._lazyCursorRowsKey(trace);
        for (const entry of state.windows) {
            if (entry.key === key && covers(entry, x)) return entry;
        }
        return null;
    };

    // Whether the rows at x were asked for and could not be read.
    proto._lazyCursorRowsFailedAt = function(plot, trace, x) {
        const windows = plot?._lazyCursorRows?.windows;
        if (!windows?.length) return false;
        const key = this._lazyCursorRowsKey(trace);
        return windows.some(entry => entry.key === key && entry.failedAt === x);
    };

    /**
     * The series a cursor at x reads on a lazy trace: the file's rows around
     * it when they are here, else the curve as drawn, marked provisional, and
     * a request for the rows (`which` names the cursor whose older request
     * the new one replaces; none for a read that only draws).
     */
    proto._lazyCursorSeries = function(view, trace, x, which = null) {
        const rows = this._lazyCursorRowsAt(view.plot, trace, x);
        if (rows) return { times: rows.times, values: rows.values, from: 'file' };
        const failed = this._lazyCursorRowsFailedAt(view.plot, trace, x);
        if (which && Number.isFinite(x) && !failed) this._requestLazyCursorRows(view, which, trace, x);
        const drawn = this._traceInterpolationSeries(view.plot, trace);
        return drawn ? { ...drawn, from: 'drawn', provisional: true, failed } : null;
    };

    proto._requestLazyCursorRows = function(view, which, trace, x, retries = 0) {
        const plot = view.plot;
        const state = this._lazyCursorState(plot);
        const slot = `${view.id}\u0000${which}`;
        const key = this._lazyCursorRowsKey(trace);
        const pending = state.pending.get(slot);
        if (pending && pending.key === key && pending.x === x) return pending.promise;
        // A newer position replaces the request of the older one.
        clearTimeout(state.timers.get(slot));
        pending?.controller?.abort();
        pending?.resolve(false);
        const token = (state.tokens.get(slot) || 0) + 1;
        state.tokens.set(slot, token);
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        const controller = new AbortController();
        state.pending.set(slot, { key, x, promise, controller, resolve: (value) => resolve(value) });
        const run = async () => {
            state.timers.delete(slot);
            let entry = null;
            let interrupted = false;
            try {
                entry = await this._fetchLazyCursorRows(trace, x, { signal: controller.signal });
            } catch (err) {
                // An abort this request did not ask for (another query of
                // the file cancelled the active one): ask again.
                interrupted = err?.name === 'AbortError' && !controller.signal.aborted;
                if (err?.name !== 'AbortError') console.warn('[duckdb] cursor rows query failed; reading the drawn curve:', err?.message || err);
            }
            if (state.tokens.get(slot) !== token) { resolve(false); return; }
            if (interrupted && (retries || 0) < 3) {
                state.pending.delete(slot);
                resolve(await this._requestLazyCursorRows(view, which, trace, x, (retries || 0) + 1));
                return;
            }
            state.pending.delete(slot);
            if (entry && this._lazyCursorRowsKey(trace) === key) {
                entry.key = key;
                state.windows = [entry, ...state.windows.filter(w => w !== entry)].slice(0, MAX_WINDOWS);
                if (plot.div?.isConnected !== false) this._syncCursorDisplay(view.panelId, plot);
            } else if (!entry) {
                // Nothing to read (the query failed or the transform keeps no
                // row near x): the readout stays on the drawn curve, but stops
                // asking for this position.
                state.windows = [{ key, times: new Float64Array(0), values: new Float64Array(0), failedAt: x }, ...state.windows].slice(0, MAX_WINDOWS);
            }
            resolve(!!entry);
        };
        state.timers.set(slot, setTimeout(run, LAZY_CURSOR_DEBOUNCE_MS));
        return promise;
    };

    /**
     * The rows of a lazy trace around display time x: the last
     * LAZY_CURSOR_CONTEXT_ROWS at or before it and as many after, read from
     * the file and transformed as the panel's rows are. Null when the
     * transform keeps none of them.
     */
    proto._fetchLazyCursorRows = async function(trace, x, { signal = null } = {}) {
        const fileId = trace.fileId;
        const data = this.files.get(fileId)?.data;
        const source = data?._duckdb?.source;
        if (!source?.fetchSourceWindow) return null;
        const timeVar = this._getTimeVar(fileId);
        const sourceX = this._sourceRangeForDisplayRange(fileId, [x, x], timeVar)?.[0];
        if (!Number.isFinite(sourceX)) return null;
        const context = LAZY_CURSOR_CONTEXT_ROWS;
        const chunk = await source.fetchSourceWindow(data, trace.varName, sourceX, 'next', 2 * context, context, { signal });
        const rawTimes = chunk?.times;
        if (!rawTimes?.length) return null;
        let before = 0;
        for (let i = 0; i < rawTimes.length; i++) if (rawTimes[i] <= sourceX) before++;
        const after = rawTimes.length - before;
        const generated = !!data._duckdb.generatedTime;
        const transformed = this._transformFetchedPhaseTrajectory(
            fileId, rawTimes, generated ? rawTimes : null, new Map([[trace.varName, chunk.values]]), [trace.varName],
        );
        const times = transformed.time;
        const values = transformed.valuesByVar.get(trace.varName);
        if (!times?.length || !values?.length) return null;
        return {
            times,
            values,
            // Fewer rows than asked on a side: the file ends there.
            atStart: before < context,
            atEnd: after < context,
            from: 'file',
        };
    };

    /**
     * How far a lazy trace reaches on the panel: its file's first and last
     * rows, transformed. With a crop those rows are left out, and the first
     * and last rows inside it are read from the file (once per transform);
     * until they are here, null (the caller then uses the overview's ends).
     */
    proto._lazyCursorExtent = function(view, trace) {
        const extent = this._lazyTimeExtent?.(trace.fileId);
        if (extent?.length === 2) return extent;
        const plot = view.plot;
        const state = this._lazyCursorState(plot);
        if (!state.extents) state.extents = new Map();
        const key = this._lazyCursorRowsKey(trace);
        const known = state.extents.get(key);
        if (known) return known.extent;
        const entry = { extent: null };
        state.extents.set(key, entry);
        this._fetchLazyCursorEnds(trace).then((exact) => {
            if (exact?.length !== 2 || !exact.every(Number.isFinite)) return;
            entry.extent = exact;
            if (plot._lazyCursorRows !== state) return;
            // Cursors past the new ends come back inside them.
            const cursors = this._viewCursors(view);
            for (const which of ['a', 'b']) {
                if (Number.isFinite(cursors[which])) cursors[which] = this._clampCursorX(view, which, cursors[which]);
            }
            this._syncCursorDisplay(view.panelId, plot);
        }).catch(() => { /* the overview's ends stay */ });
        return null;
    };

    /**
     * The first and last rows of a lazy trace as the panel shows them, read
     * from the file at its ends or at the crop's: the rows just inside each
     * end, transformed as the panel's are (so a crop keeps the first row in
     * it). Null when the transform places none.
     */
    proto._fetchLazyCursorEnds = async function(trace, { signal = null } = {}) {
        const fileId = trace.fileId;
        const data = this.files.get(fileId)?.data;
        const meta = data?._duckdb;
        const source = meta?.source;
        if (!source?.fetchSourceWindow) return null;
        const timeVar = this._getTimeVar(fileId);
        const transform = this._fileTransform(fileId);
        const shift = this._parseTimeShift(fileId, transform.timeShift);
        // The crop is in the panel's time before the shift; the source time
        // of a panel time comes from the same mapping the viewport uses.
        const sourceOf = (bound) => {
            const value = this._parseTimeBoundary(fileId, bound);
            if (value === null || !Number.isFinite(value)) return null;
            return this._sourceRangeForDisplayRange(fileId, [value + shift, value + shift], timeVar)?.[0] ?? null;
        };
        const lastRow = Number(meta.totalRows) - 1;
        const fileStart = meta.generatedTime ? 0 : Number(data.metadata?.timeStart);
        const fileEnd = meta.generatedTime ? lastRow : Number(data.metadata?.timeEnd);
        let lo = sourceOf(transform.cropStart) ?? fileStart;
        let hi = sourceOf(transform.cropEnd) ?? fileEnd;
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        if (lo > hi) [lo, hi] = [hi, lo];
        const generated = !!meta.generatedTime;
        const displayed = async (from, direction) => {
            // A few rows on each side of the end: the transform's mapping of
            // the crop to rows may round either way.
            const chunk = await source.fetchSourceWindow(data, trace.varName, from, direction, 2 * LAZY_CURSOR_CONTEXT_ROWS, LAZY_CURSOR_CONTEXT_ROWS, { signal });
            if (!chunk?.times?.length) return null;
            const transformed = this._transformFetchedPhaseTrajectory(
                fileId, chunk.times, generated ? chunk.times : null, new Map([[trace.varName, chunk.values]]), [trace.varName],
            );
            return transformed.time.length ? transformed.time : null;
        };
        const head = await displayed(lo, 'next');
        const tail = await displayed(hi, 'prev');
        if (!head || !tail) return null;
        const start = head[0];
        const end = tail[tail.length - 1];
        return Number.isFinite(start) && Number.isFinite(end) && start <= end ? [start, end] : null;
    };

    /** Whether the lazy cursors of a view read the file (all rows here). */
    proto._lazyCursorReadsFile = function(view) {
        const cursors = this._viewCursors(view);
        for (const which of ['a', 'b']) {
            const trace = this._resolveCursorTrace(view, which);
            if (!this._isLazyCursorTrace(view, trace)) continue;
            const rows = this._lazyCursorRowsAt(view.plot, trace, cursors[which]);
            if (!rows) return false;
        }
        return true;
    };

    /**
     * Wait until the cursors of a lazy view read the file (the AI's
     * get_cursors and set_cursors report figures, not a provisional value).
     * Returns whether they do.
     */
    proto._settleLazyCursorRows = async function(panelId, which = 'time', { signal = null } = {}) {
        const view = this._cursorViewFor(panelId, which);
        if (!view || view.isSpectrum) return true;
        const cursors = this._viewCursors(view);
        if (!cursors.enabled) return true;
        // A file entering row mode (its axis just became the row number) is
        // read by row once it is in: until then its rows have no place.
        const entering = [...new Set(['a', 'b'].map(name => this._resolveCursorTrace(view, name)?.fileId))]
            .map(fileId => this.files.get(fileId)?.data?._duckdb?._rowAxisEntering)
            .filter(Boolean);
        if (entering.length) await Promise.all(entering);
        const waits = [];
        for (const name of ['a', 'b']) {
            const trace = this._resolveCursorTrace(view, name);
            if (!this._isLazyCursorTrace(view, trace)) continue;
            if (this._lazyCursorRowsAt(view.plot, trace, cursors[name])) continue;
            waits.push(this._requestLazyCursorRows(view, name, trace, cursors[name]));
        }
        if (waits.length) {
            const aborted = signal ? new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })) : null;
            await Promise.race([Promise.all(waits), ...(aborted ? [aborted] : [])]);
            if (signal?.aborted) return false;
            this._syncCursorDisplay(panelId, view.plot);
        }
        return this._lazyCursorReadsFile(view);
    };

    /** Drop a plot's windows (the file's data or transform changed). */
    proto._dropLazyCursorRows = function(plot) {
        const state = plot?._lazyCursorRows;
        if (!state) return;
        for (const timer of state.timers.values()) clearTimeout(timer);
        for (const pending of state.pending.values()) {
            pending.controller?.abort();
            pending.resolve?.(false);
        }
        plot._lazyCursorRows = null;
    };
}
