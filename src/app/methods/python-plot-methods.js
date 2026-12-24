// Python variables, onto the plots: a variable dragged from the Python panel's
// list to a panel (docs/python-scripting-scope-notes.md, sections 6 and 7).
//
// A Python variable is only its values. Its X axis is decided when it is
// dragged, and belongs to that trace in that plot:
//
//   a numpy array        the dialog "X axis for …" asks, every time: an array
//                        of the same length, the time of an open file with as
//                        many rows, or the row numbers;
//   a column of df, a    its index — dates, or the time the app loaded — with
//   Series               no question; any other numeric index opens the same
//                        dialog with the index chosen;
//   a signal of `sig`    the time the app loaded with it.
//
// The class of the axis is decided by what the axis IS, not asked: the `t`
// the app loaded is time of the file's class; dates are a calendar; the row
// numbers are an index; any other array is an axis of its own, named after
// the variable (`f`, `tsim`) and drawn like the lag axis of a
// cross-correlation — unless the dialog's box says it is time in seconds.
//
// What is drawn lives in a dataset the app makes for each axis, "Python · f":
// a file entry like a generated dataset, in memory, with
//
//     entry.python = { key, axis, seconds, variables: [{ name, source }], stale }
//
// `axis` and each `source` are how the values are asked of Python again, so
// the same drag again — or Run, or the row's Reload — refreshes them in place.
//
// The time of an open file is an axis too, without loading anything into
// Python: `axis` is then { kind: 'file', fileId, fileName }, and its values
// are read by the app from the file as it is seen — its crop, its time shift
// and display — every row, in memory or in memory-saving mode
// (PlotManager._seenColumns). Python is asked for the variables alone.
//
// They are SNAPSHOTS. Nothing is computed again by itself when the file the
// signals were loaded from changes (a crop, a shift, a reload): the datasets
// are marked out of date, and the panel offers to load the signals again and
// run the script. A dataset over a file's time is out of date when that file
// changes, and Refresh reads the time again. The values are never written to a view or a project: the
// script is, and it is run again by the user.
import i18n from '../../i18n/index.js';
import PythonAxisDialog from '../../ui/python-axis-dialog.js';
import { pythonVariableExpression, pythonVariableLabel } from '../../python/python-drag.js';

/**
 * The most numbers one drag brings from Python: rows × (the variables of the
 * dataset + the axis). 100 million doubles are 800 MB, which the page keeps
 * while the dataset is open. Twice what a load may hand over
 * (PYTHON_LOAD_MAX_VALUES): there Python holds each column twice for a moment,
 * here the arrays it already has are copied straight to the page.
 */
export const PYTHON_PLOT_MAX_VALUES = 100_000_000;

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), i18n.t(key));

/**
 * Whether an entry of the list of variables can be dragged to a plot: an
 * array, a Series, a column. What cannot be drawn after all (complex numbers,
 * a matrix, text) is told why when it is dropped.
 */
export function pythonDraggable(item, column = null) {
    if (!item) return false;
    if (column != null) return item.kind === 'frame' || item.kind === 'signals';
    return item.kind === 'array' || item.kind === 'series';
}

/** Whether an entry of the list of variables can be drawn as a signal. */
export function pythonPlottable(item, column = null) {
    if (!item) return false;
    if (column != null) {
        if (item.kind !== 'frame' && item.kind !== 'signals') return false;
        return !!item.columns?.find(entry => entry.name === column)?.numeric;
    }
    if (item.kind === 'array') return !!item.numeric && Number.isInteger(item.length);
    if (item.kind === 'series') return !!item.numeric;
    return false;
}

/** Whether the axis is the row numbers themselves: 0, 1, 2… */
function isRowIndex(axis) {
    for (let i = 0; i < axis.length; i++) if (axis[i] !== i) return false;
    return true;
}

function sameValues(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        // NaN is where a NaN was: the same hole.
        if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
    }
    return true;
}

// A column of a dataset comes from Python ({ name, column }) or, to be paired
// with one that does, from an open file ({ name, fileId }).
const sameSource = (a, b) => a.name === b.name && (a.column ?? null) === (b.column ?? null) && (a.fileId ?? null) === (b.fileId ?? null);

function abortError() {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    return error;
}

/** The rows of a file's time read at once: about 2 MB. */
const TIME_CHUNK_ROWS = 262144;

export function installPythonPlotMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /** [fileId, entry] of every dataset made of Python variables. */
        _pythonDatasets() {
            return [...(this.files || [])].filter(([, entry]) => !!entry?.python);
        },

        _pythonIsDataset(entryOrId) {
            const entry = typeof entryOrId === 'string' ? this.files.get(entryOrId) : entryOrId;
            return !!entry?.python;
        },

        // ─── The axis ─────────────────────────────────────────────────────

        /**
         * The X axes a variable can be drawn over, as the dialog lists them,
         * and the one it comes with chosen. `fixed` when what the variable is
         * decides it (a signal of `sig`, an index of dates or of the loaded
         * time) and nothing is asked; `error` when it cannot be drawn.
         * @returns {{ fixed?: object, error?: 'index-text', options?: object[], preselected?: string }}
         */
        _pythonAxisOptions(item, source) {
            if (item.kind === 'signals') return { fixed: { axis: { kind: 'loaded' }, seconds: false } };
            const index = item.kind === 'frame' || item.kind === 'series' ? item.index : null;
            if (index) {
                if (index.kind === 'other') return { error: 'index-text' };
                // Dates, or the time the app loaded: nothing to ask.
                if (index.kind === 'datetime' || index.loaded) return { fixed: { axis: { kind: 'index', of: item.name }, seconds: false } };
            }
            const list = this._pythonEngine().variables || [];
            const loadedFile = this._pythonLoaded?.numpy?.fileName || '';
            const options = [];
            if (index) {
                options.push({
                    id: 'index',
                    label: index.name || fill('pythonAxisIndexOf', { name: item.name }),
                    note: i18n.t('pythonAxisNoteIndex'),
                    canBeSeconds: true,
                    recipe: { kind: 'index', of: item.name },
                });
            }
            for (const other of list) {
                if (other.kind !== 'array' || other.name === item.name || !Number.isInteger(other.length) || other.length !== item.length) continue;
                if (!other.numeric && !other.datetime) continue;
                options.push({
                    id: `variable:${other.name}`,
                    label: other.name,
                    note: other.loadedTime ? fill('pythonAxisNoteLoaded', { file: loadedFile }) : other.datetime ? i18n.t('pythonAxisNoteDates') : '',
                    hint: other.loadedTime ? i18n.t('pythonAxisHintLoaded') : other.datetime ? i18n.t('pythonAxisHintDates') : '',
                    canBeSeconds: !other.loadedTime && !other.datetime,
                    loadedTime: !!other.loadedTime,
                    recipe: { kind: 'variable', name: other.name },
                });
            }
            // The time of each open file that has as many rows as the variable
            // has values: nothing of it needs to be in Python.
            // The file whose time is already there as the loaded `t` is not
            // listed twice.
            const loadedFrom = options.some(option => option.loadedTime) ? this._pythonLoaded?.numpy?.fileId : null;
            const files = this._pythonAxisFiles(item.length).filter(file => file.id !== loadedFrom);
            for (const file of files) {
                options.push({
                    id: `file:${file.id}`,
                    label: file.timeName,
                    note: fill('pythonAxisNoteFile', { file: file.name }),
                    hint: i18n.t(file.rowsExact ? 'pythonAxisHintFile' : 'pythonAxisHintFileCount'),
                    canBeSeconds: false,
                    fileId: file.id,
                    recipe: { kind: 'file', fileId: file.id, fileName: file.name },
                });
            }
            options.push({
                id: 'rows',
                label: i18n.t('pythonAxisRows'),
                hint: i18n.t('pythonAxisHintRows'),
                canBeSeconds: false,
                recipe: { kind: 'rows' },
            });
            // What is most likely meant comes chosen: the index, the time the
            // app loaded, the time of a file of that very length.
            const sameLength = files.find(file => file.rowsExact);
            const preselected = index ? 'index'
                : (options.find(option => option.loadedTime)?.id || (sameLength ? `file:${sameLength.id}` : 'rows'));
            return { options, preselected };
        },

        /** What a picked option of the axes means: the array the app loaded as `t` is the loaded time, under any name. */
        _pythonAxisSpecOf(option, seconds = false) {
            if (option.loadedTime) return { axis: { kind: 'loaded' }, seconds: false };
            return { axis: option.recipe, seconds: !!(seconds && option.canBeSeconds) };
        },

        /**
         * What a variable is drawn over: decided by what it is, or asked.
         * @returns {Promise<{ axis: object, seconds: boolean } | null>} null: called off, or said why not
         */
        async _pythonChooseAxis(item, source) {
            const expression = pythonVariableExpression(source);
            const choice = this._pythonAxisOptions(item, source);
            if (choice.error === 'index-text') {
                this._pythonAppend('error', `${fill('pythonPlotIndexText', { name: expression })}\n`);
                return null;
            }
            if (choice.fixed) return choice.fixed;
            const picked = await PythonAxisDialog.open({ name: expression, options: choice.options, preselected: choice.preselected });
            if (!picked) return null;
            return this._pythonAxisSpecOf(picked.option, picked.seconds);
        },

        /**
         * The open files whose time can be the X axis of `length` values: as
         * many rows, as the file is seen (with its crop). A Python dataset is
         * not one of them. For a file in memory-saving mode with a crop the
         * rows are not counted until they are read: it is offered while it
         * may fit (`rowsExact` false), and held to the count when drawn.
         * @returns {{ id: string, name: string, timeName: string, timeKind: string, rows: number, rowsExact: boolean }[]}
         */
        _pythonAxisFiles(length) {
            const files = [];
            if (!Number.isInteger(length) || length <= 0) return files;
            for (const [id, entry] of this.files || []) {
                if (entry?.python) continue;
                const info = this.plotManager._seenColumnsInfo(id);
                if (!info || !(info.rowsExact ? info.rows === length : info.rows >= length)) continue;
                files.push({
                    id,
                    name: this._fileDisplayName?.(entry) || entry.name || String(id),
                    timeName: info.timeName,
                    timeKind: info.timeKind,
                    rows: info.rows,
                    rowsExact: info.rowsExact,
                });
            }
            return files;
        },

        /** The dataset an axis belongs to: the same axis, the same dataset. */
        _pythonAxisKey(spec, rows) {
            const axis = spec.axis;
            if (axis.kind === 'loaded') return 'loaded';
            if (axis.kind === 'file') return `file:${axis.fileId}`;
            if (axis.kind === 'rows') return `rows:${rows}`;
            const mode = spec.seconds ? 's' : 'x';
            if (axis.kind === 'index') return `index:${axis.of}:${mode}`;
            return `variable:${axis.name}:${mode}`;
        },

        /**
         * The class of an axis as Python handed it over.
         * @returns {{ kind: 'calendar'|'seconds'|'index'|'other', name: string }}
         */
        _pythonAxisClass(spec, info, axis) {
            // The time of a file — the one the signals were loaded from, or an
            // open one read by the app — is of that file's class.
            const record = info.file || (info.loaded ? this._pythonLoaded?.[info.loaded] : null);
            const own = info.label || spec.axis.name || (spec.axis.of ? `${spec.axis.of}.index` : '');
            // Two files may both call their time "time": the dataset says whose.
            const of = info.file ? { of: info.file.fileName } : {};
            if (info.dates) return { kind: 'calendar', name: record?.timeName || own || 'time', ...of };
            if (record) {
                if (record.timeKind !== 'index') return { kind: 'seconds', name: record.timeName || own || 't', unit: '', ...of };
                // The rows of an index file: an index while they are 0, 1, 2…;
                // a piece of them is an axis of its own.
                return isRowIndex(axis) ? { kind: 'index', name: 'index', ...of } : { kind: 'other', name: record.timeName || own || 'index', ...of };
            }
            if (spec.axis.kind === 'rows') return { kind: 'index', name: 'index' };
            return spec.seconds ? { kind: 'seconds', name: own || 't', unit: 's' } : { kind: 'other', name: own || 'x' };
        },

        /** The name of the dataset an axis gets: "Python · f". */
        _pythonDatasetName(spec, cls) {
            const label = this._pythonAxisLabel(cls);
            const base = fill('pythonDatasetName', { axis: spec.seconds ? `${label} (s)` : label });
            const taken = new Set([...this.files.values()].map(entry => entry.name));
            if (!taken.has(base)) return base;
            for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
        },

        /** What an axis is called: its name, and the file whose time it is. */
        _pythonAxisLabel(cls) {
            const label = cls.kind === 'index' ? i18n.t('pythonDatasetIndex') : cls.name;
            return cls.of ? `${label} (${cls.of})` : label;
        },

        // ─── The data ─────────────────────────────────────────────────────

        _pythonBuildData(cls, axis, columns, label) {
            const names = new Set(columns.map(column => column.name));
            let timeName = cls.name;
            while (names.has(timeName)) timeName = `${timeName}_`;
            const calendar = cls.kind === 'calendar';
            const index = cls.kind === 'index';
            const abscissa = {
                name: timeName,
                data: axis,
                description: calendar ? '[datetime]' : index ? '[index]' : cls.unit ? `[${cls.unit}]` : '',
                kind: 'abscissa',
                dataType: 'real',
                isConstant: false,
                interpolation: 'linear',
                negate: false,
                source: 'python',
            };
            if (calendar) Object.assign(abscissa, { timeKind: 'datetime', timeDisplayMode: 'calendar', timeOriginMs: axis[0] });
            if (index) Object.assign(abscissa, { timeKind: 'index', timeDisplayMode: 'index', timeStepMode: 'index' });
            const variables = { [timeName]: abscissa };
            for (const column of columns) {
                variables[column.name] = {
                    name: column.name,
                    data: column.values,
                    description: column.description || '',
                    kind: 'variable',
                    dataType: 'real',
                    isConstant: this.parser._isConstantValues(column.values),
                    interpolation: 'linear',
                    negate: false,
                    source: 'python',
                };
            }
            const metadata = {
                numVariables: Object.keys(variables).length,
                numParams: 0,
                numTimevarying: columns.length,
                numTimesteps: axis.length,
                timeStart: axis[0],
                timeEnd: axis[axis.length - 1],
                timeName,
                timeKind: calendar ? 'datetime' : index ? 'index' : 'numeric',
                timeDisplayMode: calendar ? 'calendar' : index ? 'index' : 'numeric',
                timeOriginMs: calendar ? axis[0] : 0,
                source: 'python',
                // An axis that is not time (a frequency, another run's clock):
                // the panel drawing it does not tie its X to the time panels
                // (`_hasIndependentAxis` in the plot manager).
                ...(cls.kind === 'other' ? { independentAxis: true } : {}),
                python: { axis: label, axisClass: cls.kind },
            };
            return { filename: '', metadata, variables, tree: this.parser._buildTree(variables) };
        },

        /**
         * Asks Python for an axis and the variables on it.
         * @returns {Promise<{ info: object, axis: Float64Array, values: (Float64Array|null)[] } | { failed: string }>}
         */
        async _pythonFetch(spec, sources) {
            const ask = spec.axis.kind === 'file'
                ? wanted => this._pythonFetchOverFile(spec, wanted)
                : wanted => this._pythonAsk(spec, spec.axis, wanted);
            const own = sources.filter(source => !source.fileId);
            const fetched = await ask(own);
            if (fetched.failed || own.length === sources.length) return fetched;
            // The columns that are signals of a file, read again from it.
            const loadedFrom = this._pythonLoadedFrom(fetched.info);
            const items = [];
            const values = [];
            const signatures = [];
            let next = 0;
            for (const source of sources) {
                if (!source.fileId) {
                    items.push(fetched.info.items[next]);
                    values.push(fetched.values[next++]);
                    signatures.push(null);
                    continue;
                }
                let read;
                try {
                    read = await this._pythonFileColumns(source.fileId, [source.name], fetched.axis.length);
                } catch (err) {
                    const file = this._pythonFileLabel(source.fileId);
                    return { failed: err?.name === 'AbortError' ? fill('pythonPlotFileCancelled', { file }) : fill('pythonPlotFileFailed', { file, detail: String(err?.message || err) }) };
                }
                const matches = read && this._pythonRowsMatch({ axis: spec.axis, loadedFrom, time: fetched.axis }, source.fileId, read);
                items.push(matches ? { ok: true } : { ok: false, code: read ? 'length' : 'missing', length: read?.rows });
                values.push(matches ? read.values[0] : null);
                signatures.push(matches ? read.signature : null);
            }
            return { ...fetched, info: { ...fetched.info, items }, values, signatures };
        },

        /** The file whose signals Python was given, when the axis is their time. */
        _pythonLoadedFrom(info) {
            return (info.loaded && this._pythonLoaded?.[info.loaded]?.fileId) || null;
        },

        _pythonFileLabel(fileId) {
            const entry = this.files.get(fileId);
            return entry ? (this._fileDisplayName?.(entry) || entry.name || String(fileId)) : String(fileId);
        },

        // ─── A pair of a file's signal and a Python variable ──────────────

        /**
         * Whether row i of a dataset is row i of a file: its axis is the time
         * of that file, or the row numbers, or the very same times.
         */
        _pythonRowsMatch({ axis, loadedFrom, time, stale = false }, fileId, read) {
            if (read.rows !== time.length || !read.time) return false;
            if (axis.kind === 'rows') return true;
            if (!stale && (loadedFrom === fileId || (axis.kind === 'file' && axis.fileId === fileId))) return true;
            return sameValues(time, read.time);
        },

        /**
         * Signals of an open file as they are seen: every row, read from the
         * file itself when it is in memory-saving mode. Stop cancels a long
         * read. Past `maxRows` nothing is kept.
         * @returns {Promise<{ time: Float64Array|null, values: Float64Array[], rows: number, signature: object } | null>}
         *   null: the file is closed, or a name is not a signal of numbers over its time
         */
        async _pythonFileColumns(fileId, names, maxRows) {
            const manager = this.plotManager;
            const seen = this.files.get(fileId)?.python ? null : manager._seenColumnsInfo(fileId);
            if (!seen || !names.every(name => seen.variables.some(variable => variable.name === name && !variable.reason))) return null;
            const signature = { fileId, names, ...this._pythonSourceSignature(fileId, names) };
            const time = new Float64Array(maxRows);
            const values = names.map(() => new Float64Array(maxRows));
            let rows = 0;
            await this._pythonReading(fileId, seen.rowsExact ? seen.rows : 0, async (signal, onRows) => {
                for await (const chunk of manager._seenColumns(fileId, names, { signal, chunkRows: TIME_CHUNK_ROWS })) {
                    if (rows + chunk.time.length <= maxRows) {
                        time.set(chunk.time, rows);
                        names.forEach((name, position) => values[position].set(chunk.values.get(name), rows));
                    }
                    rows += chunk.time.length;
                    onRows(rows);
                    if (rows > maxRows) break;
                }
                if (signal.aborted) throw abortError();
            });
            return { time: rows === maxRows ? time : null, values, rows, signature };
        },

        /** A read of a file the panel's state counts the rows of, and its Stop cancels. */
        async _pythonReading(fileId, total, read) {
            const panel = this._pythonPanel;
            const controller = new AbortController();
            const load = { controller, rows: 0, total, fileName: this._pythonFileLabel(fileId), reading: true };
            if (panel) {
                panel.load = load;
                this._pythonSyncState();
            }
            try {
                return await read(controller.signal, rows => {
                    load.rows = rows;
                    this._pythonSyncState();
                });
            } finally {
                if (panel?.load === load) panel.load = null;
                this._pythonSyncState();
            }
        },

        /**
         * The signals of a pair, one side of a file and the other of a Python
         * dataset (the plot manager's hook): the file's are copied into the
         * dataset when their rows are the same, and the pair is drawn there,
         * like any other. They follow the file as the dataset's axis does:
         * marked out of date when it changes, read again by Refresh.
         * @param {{ names: string[], fileId: string, other: { name: string, fileId: string } }} pair
         * @returns {Promise<{ names: string[], name: string, fileId: string } | null>} null: they cannot be paired
         */
        async _pythonJoinPair({ names, fileId, other }) {
            const startedInPython = this._pythonIsDataset(fileId);
            if (startedInPython === this._pythonIsDataset(other.fileId)) return null;
            const datasetId = startedInPython ? fileId : other.fileId;
            const sourceId = startedInPython ? other.fileId : fileId;
            const wanted = startedInPython ? [other.name] : names;
            const held = () => this.plotManager.files.get(datasetId)?.data;
            const axisOf = data => data.variables[data.metadata.timeName].data;
            if (!held()) return null;
            let read;
            try {
                read = await this._pythonFileColumns(sourceId, wanted, axisOf(held()).length);
            } catch (err) {
                if (err?.name !== 'AbortError') console.error('[python] pair:', err);
                return null;
            }
            // As they are now: either may have changed during a long read.
            const entry = this.files.get(datasetId);
            const data = held();
            if (!read || !entry?.python || !data) return null;
            const recipe = entry.python;
            if (!this._pythonRowsMatch({ axis: recipe.axis, loadedFrom: recipe.loadedFrom, time: axisOf(data), stale: recipe.stale }, sourceId, read)) return null;
            const variables = [...recipe.variables];
            const columns = Object.values(data.variables)
                .filter(variable => variable.source === 'python' && variable.kind !== 'abscissa')
                .map(variable => ({ name: variable.name, values: variable.data, description: variable.description }));
            if ((columns.length + wanted.length + 1) * read.rows > this._pythonPlotLimit()) return null;
            const taken = new Set(Object.keys(data.variables));
            const placed = wanted.map((name, position) => {
                const source = { name, column: null, fileId: sourceId };
                const at = variables.findIndex(variable => sameSource(variable.source, source));
                let own = at >= 0 ? variables[at].name : name;
                if (at < 0) for (let n = 2; taken.has(own); n++) own = `${name} (${n})`;
                taken.add(own);
                const variable = { name: own, source, signature: read.signature };
                const column = { name: own, values: read.values[position], description: this._pythonFileUnit(source) };
                if (at >= 0) {
                    variables[at] = variable;
                    columns[columns.findIndex(entry => entry.name === own)] = column;
                } else {
                    variables.push(variable);
                    columns.push(column);
                }
                return own;
            });
            const { metadata } = data;
            const unit = /^\[(.*)\]$/.exec(data.variables[metadata.timeName].description || '')?.[1] || '';
            const cls = { kind: metadata.python.axisClass, name: metadata.timeName, unit };
            entry.python = { ...recipe, variables };
            this._pythonReplaceData(datasetId, this._pythonBuildData(cls, axisOf(data), columns, recipe.label));
            return startedInPython
                ? { names, name: placed[0], fileId: datasetId }
                : { names: placed, name: other.name, fileId: datasetId };
        },

        /** The description (with the unit) of a file's signal copied into a dataset. */
        _pythonFileUnit(source) {
            return this.plotManager.files.get(source.fileId)?.data?.variables?.[source.name]?.description || '';
        },

        /** The most numbers a drag brings; a test lowers it to see what is said past it. */
        _pythonPlotLimit() {
            return Number(this._pythonPlotMaxValuesForTest) > 0 ? Number(this._pythonPlotMaxValuesForTest) : PYTHON_PLOT_MAX_VALUES;
        },

        /** The question itself: `axis` is what Python is asked for. */
        async _pythonAsk(spec, axis, sources) {
            let answer;
            try {
                answer = await this._pythonEngine().fetch({ axis, items: sources, maxValues: this._pythonPlotLimit() });
            } catch (err) {
                return { failed: this._pythonErrorText(err) };
            }
            if (!answer.ok) return { failed: String(answer.error?.message || '').trim().split('\n').pop() || '?' };
            const info = answer.info || {};
            if (!info.ok) return { failed: this._pythonAxisFailure(spec, info) };
            const values = [];
            let next = 1;
            for (const entry of info.items) values.push(entry.ok ? answer.arrays[next++] : null);
            return { info, axis: answer.arrays[0], values };
        },

        /**
         * The time of an open file, as it is seen: every row, read from the
         * file itself when it is in memory-saving mode — never its overview.
         * The panel's state counts the rows while a long read runs, and Stop
         * cancels it.
         * @param {string} fileId
         * @param {{ signal?: AbortSignal, onRows?: (rows: number) => void, maxRows?: number }} [options]
         *   past `maxRows` the rows are counted and no longer kept (`time` is null)
         * @returns {Promise<{ time: Float64Array|null, rows: number, sound: boolean }>}
         *   `sound`: every value is a number and none goes back
         */
        async _pythonFileTime(fileId, { signal = null, onRows = null, maxRows = Infinity } = {}) {
            const chunks = [];
            let rows = 0;
            let sound = true;
            let last = -Infinity;
            for await (const chunk of this.plotManager._seenColumns(fileId, [], { signal, chunkRows: TIME_CHUNK_ROWS })) {
                const time = chunk.time;
                for (let i = 0; sound && i < time.length; i++) {
                    const value = time[i];
                    // Not finite, or before the one above it.
                    if (!(value >= last) || value === Infinity) sound = false;
                    last = value;
                }
                rows += time.length;
                if (rows <= maxRows) chunks.push(time);
                else chunks.length = 0;
                onRows?.(rows);
            }
            if (signal?.aborted) throw abortError();
            if (rows > maxRows) return { time: null, rows, sound };
            const time = new Float64Array(rows);
            let at = 0;
            for (const chunk of chunks) {
                time.set(chunk, at);
                at += chunk.length;
            }
            return { time, rows, sound };
        },

        /**
         * An axis that is the time of an open file, and the variables on it.
         * The rows of the file decide: a variable of another length is left
         * out and says so, as over any other axis.
         */
        async _pythonFetchOverFile(spec, sources) {
            const { fileId } = spec.axis;
            const entry = this.files.get(fileId);
            const seen = entry && !entry.python ? this.plotManager._seenColumnsInfo(fileId) : null;
            const fileName = entry ? (this._fileDisplayName?.(entry) || entry.name || String(fileId)) : (spec.axis.fileName || String(fileId));
            if (!seen) return { failed: fill('pythonPlotFileClosed', { file: fileName }) };
            const limit = this._pythonPlotLimit();
            const perRow = sources.length + 1;
            // What the file shows now: a later change of it marks the dataset
            // out of date.
            const signature = this._pythonTimeSignature(fileId);
            const read = () => this._pythonReading(fileId, seen.rowsExact ? seen.rows : 0, (signal, onRows) => (
                this._pythonFileTime(fileId, { signal, onRows, maxRows: Math.floor(limit / perRow) })));
            const tooLarge = rows => ({ failed: fill('pythonPlotTooLarge', { rows: i18n.formatNumber(rows), limit: i18n.formatNumber(limit) }) });
            let timeRead = null;
            let fetched = null;
            try {
                // A cropped file in memory-saving mode is counted by reading it.
                if (!seen.rowsExact) timeRead = await read();
                const rows = timeRead ? timeRead.rows : seen.rows;
                if (rows * perRow > limit) return tooLarge(rows);
                fetched = await this._pythonAsk(spec, { kind: 'rows', rows }, sources);
                if (fetched.failed) return fetched;
                // With no variable of that length there is nothing to read
                // the time for: each says its own length.
                if (!timeRead && fetched.values.some(Boolean)) {
                    timeRead = await read();
                    // The file changed between the count and the read.
                    if (timeRead.rows !== rows) return { failed: fill('pythonPlotFileChanged', { file: fileName }) };
                }
            } catch (err) {
                if (err?.name === 'AbortError') return { failed: fill('pythonPlotFileCancelled', { file: fileName }) };
                return { failed: fill('pythonPlotFileFailed', { file: fileName, detail: String(err?.message || err) }) };
            }
            if (timeRead && !timeRead.time) return tooLarge(timeRead.rows);
            if (timeRead && !timeRead.sound) return { failed: fill('pythonPlotFileAxisBad', { file: fileName }) };
            const info = {
                ...fetched.info,
                dates: seen.timeKind === 'calendar',
                label: null,
                loaded: null,
                file: { fileName, timeName: seen.timeName, timeKind: seen.timeKind },
            };
            return { info, axis: timeRead ? timeRead.time : fetched.axis, values: fetched.values, signature };
        },

        /** Why an axis could not be had, in words. */
        _pythonAxisFailure(spec, info) {
            const name = spec.axis.kind === 'index' ? fill('pythonAxisIndexOf', { name: spec.axis.of })
                : spec.axis.kind === 'variable' ? spec.axis.name
                    : 't';
            const key = {
                'axis-missing': 'pythonPlotAxisMissing',
                'axis-text': 'pythonPlotAxisText',
                'axis-shape': 'pythonPlotAxisShape',
                'axis-complex': 'pythonPlotAxisText',
                'axis-holes': 'pythonPlotAxisHoles',
                'axis-order': 'pythonPlotAxisOrder',
                'too-large': 'pythonPlotTooLarge',
            }[info.code] || 'pythonPlotAxisMissing';
            return fill(key, {
                name,
                rows: i18n.formatNumber(info.rows || 0),
                limit: i18n.formatNumber(this._pythonPlotLimit()),
            });
        },

        /** Why a variable could not be drawn, in words. */
        _pythonItemFailure(source, entry, rows) {
            const key = {
                missing: 'pythonPlotMissing',
                shape: 'pythonPlotShape',
                complex: 'pythonPlotComplex',
                text: 'pythonPlotText',
                dates: 'pythonPlotDates',
                length: 'pythonPlotLength',
            }[entry?.code] || 'pythonPlotMissing';
            return fill(key, {
                name: pythonVariableExpression(source),
                length: i18n.formatNumber(entry?.length || 0),
                rows: i18n.formatNumber(rows || 0),
            });
        },

        // ─── The drop ─────────────────────────────────────────────────────

        /**
         * A Python variable dropped on a panel (the plot manager's hook), or
         * drawn by an assistant's plot_python_variable (src/ai/commands.js),
         * which gives the X axis (`axisSpec`, from _pythonAxisOptions) so no
         * dialog asks it.
         * @param {{ name: string, column: string|null }} source
         * @param {{ axis?: 'y'|'y2', axisSpec?: { axis: object, seconds: boolean } | null }} [options]
         * @returns {Promise<{ ok: true, fileId: string, name: string } | { ok: false, reason: string }>}
         */
        async _pythonPlotVariable(panelId, panelEl, source, { axis: side = 'y', axisSpec = null } = {}) {
            const panel = this._pythonEnsurePanel();
            const engine = this._pythonEngine();
            const expression = pythonVariableExpression(source);
            // One thing at a time for Python.
            if (panel.plotting) return { ok: false, reason: 'busy' };
            if (engine.state !== 'ready' || panel.load) {
                this._pythonAppend('info', `${i18n.t('pythonPlotBusy')}\n`);
                return { ok: false, reason: 'busy' };
            }
            const item = (engine.variables || []).find(entry => entry.name === source.name);
            if (!pythonPlottable(item, source.column)) {
                const why = this._pythonWhyNotASignal(item, source);
                this._pythonAppend('error', `${fill(why.key, { name: expression })}\n`);
                return { ok: false, reason: why.reason };
            }
            panel.plotting = true;
            try {
                // An X axis already chosen (an assistant's command) is not asked.
                const spec = axisSpec || await this._pythonChooseAxis(item, source);
                if (!spec) return { ok: false, reason: 'cancelled' };
                const key = this._pythonAxisKey(spec, item.length);
                const existing = this._pythonDatasets().find(([, entry]) => entry.python.key === key);
                const kept = existing ? existing[1].python.variables.filter(variable => !sameSource(variable.source, source)) : [];
                const name = existing?.[1].python.variables.find(variable => sameSource(variable.source, source))?.name
                    || this._pythonTraceName(source, kept);
                const wanted = [...kept, { name, source }];
                const fetched = await this._pythonFetch(spec, wanted.map(variable => variable.source));
                if (fetched.failed) {
                    this._pythonAppend('error', `${fetched.failed}\n`);
                    return { ok: false, reason: 'axis' };
                }
                const mine = wanted.length - 1;
                if (!fetched.values[mine]) {
                    this._pythonAppend('error', `${this._pythonItemFailure(source, fetched.info.items[mine], fetched.info.rows)}\n`);
                    return { ok: false, reason: fetched.info.items[mine]?.code || 'missing' };
                }
                if (!fetched.info.rows) {
                    this._pythonAppend('error', `${fill('pythonPlotEmpty', { name: expression })}\n`);
                    return { ok: false, reason: 'empty' };
                }
                const fileId = this._pythonAdoptFetch(existing?.[0] || null, key, spec, wanted, fetched);
                const dataset = this.files.get(fileId);
                const drawn = dataset.python.variables.find(variable => sameSource(variable.source, source))?.name;
                const live = document.querySelector(`.layout-panel[data-id="${panelId}"]`) || panelEl;
                if (drawn && live?.isConnected) {
                    await this.plotManager._handleVariableDrop(panelId, [drawn], live, { axis: side, fileId });
                }
                return { ok: true, fileId, name: drawn };
            } finally {
                panel.plotting = false;
            }
        },

        /** Why an entry of the list of variables is not a signal. */
        _pythonWhyNotASignal(item, source) {
            if (!item) return { key: 'pythonPlotMissing', reason: 'missing' };
            const dtype = String(source.column != null
                ? item.columns?.find(entry => entry.name === source.column)?.dtype || ''
                : item.dtype || '');
            if (/^complex/.test(dtype)) return { key: 'pythonPlotComplex', reason: 'complex' };
            if (item.datetime || /^datetime64/.test(dtype)) return { key: 'pythonPlotDates', reason: 'dates' };
            if (item.kind === 'array' && item.numeric && !Number.isInteger(item.length)) return { key: 'pythonPlotShape', reason: 'shape' };
            if ((item.kind === 'array' || item.kind === 'series') && !item.numeric) return { key: 'pythonPlotText', reason: 'text' };
            if (source.column != null && (item.kind === 'frame' || item.kind === 'signals')) return { key: 'pythonPlotText', reason: 'text' };
            return { key: 'pythonPlotNotASignal', reason: 'not-a-signal' };
        },

        /** The name a Python variable has in its dataset: its own, or `df.column`. */
        _pythonTraceName(source, others) {
            const taken = new Set(others.map(variable => variable.name));
            const base = pythonVariableLabel(source);
            if (!taken.has(base)) return base;
            for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
        },

        /**
         * Makes, or rewrites in place, the dataset of an axis from what Python
         * handed over. A variable that could not come is left out, and said.
         * @returns {string} the dataset's file id
         */
        _pythonAdoptFetch(fileId, key, spec, wanted, fetched) {
            const { info, axis, values } = fetched;
            const columns = [];
            const variables = [];
            wanted.forEach((variable, position) => {
                if (values[position]) {
                    const signature = fetched.signatures?.[position];
                    columns.push({ name: variable.name, values: values[position], description: variable.source.fileId ? this._pythonFileUnit(variable.source) : '' });
                    variables.push(signature ? { ...variable, signature } : variable);
                } else {
                    this._pythonAppend('info', `${this._pythonItemFailure(variable.source, info.items[position], info.rows)} ${i18n.t('pythonPlotLeftOut')}\n`);
                }
            });
            const cls = this._pythonAxisClass(spec, info, axis);
            const stale = this._pythonSourcesChanged();
            const record = {
                key,
                axis: spec.axis,
                loadedFrom: this._pythonLoadedFrom(info),
                seconds: !!spec.seconds,
                variables,
                stale,
                staleWhy: stale ? 'loaded' : '',
                // Of the file whose time is the axis, as it was read.
                signature: fetched.signature || null,
            };
            const existing = fileId ? this.files.get(fileId) : null;
            if (existing) {
                const data = this._pythonBuildData(cls, axis, columns, existing.python.label);
                existing.python = { ...record, label: existing.python.label };
                this._pythonReplaceData(fileId, data);
                return fileId;
            }
            const label = this._pythonAxisLabel(cls);
            const data = this._pythonBuildData(cls, axis, columns, label);
            const id = `f${this._nextFileId++}`;
            const transform = this._defaultFileTransform();
            this.files.set(id, {
                file: null,
                fileHandle: null,
                localPath: '',
                temporaryParquetPath: '',
                buffer: null,
                contentHash: '',
                name: this._pythonDatasetName(spec, cls),
                // No extension: it was never a file. Saved from its row, it is a CSV.
                extension: '',
                transform,
                excel: null,
                matlab: null,
                python: { ...record, label },
                syntheticBytes: () => this._resampleCsvBytes(this.plotManager.files.get(id)?.data),
            });
            // The file the user is working on stays the active one; with no
            // file open, the dataset is the first.
            const previousActive = this.plotManager.activeFileId;
            const second = this.plotManager.files.size === 1;
            this.plotManager.addFile(id, this.files.get(id).name, data, transform, { deferRebuild: true });
            if (previousActive && this.plotManager.files.has(previousActive)) {
                this.plotManager.setActiveFile(previousActive);
                // A second file: the legends now say which file a trace is of.
                if (second) this.plotManager._rebuildAllPanels?.({ preserveView: true });
                this._renderFilesList?.();
            } else {
                if (typeof document !== 'undefined') document.getElementById('drop-zone')?.classList.remove('active');
                this.setActiveFile(id);
            }
            this._updateActionButtons?.();
            return id;
        },

        /** A dataset's new values, unless they are the ones it held. */
        _pythonReplaceData(fileId, data) {
            if (!this._pythonSameData(this.plotManager.files.get(fileId)?.data, data)) {
                // The formulas written on the dataset, and what the Data Tools
                // made of it, are computed again on the new values.
                this._reapplyDerivedVariables?.(fileId, data);
                this._reapplyDataToolVariables?.(fileId, data);
                this.files.get(fileId).savedCopyName = '';
                this.plotManager.updateFileData(fileId, data);
                if (this.activeFileId === fileId) this.renderVariablesTree(data.tree);
            }
            this._renderFilesList?.();
        },

        /** Whether a dataset rebuilt from Python holds exactly what it held. */
        _pythonSameData(before, after) {
            if (!before || !after) return false;
            const a = before.metadata || {};
            const b = after.metadata || {};
            if (a.timeName !== b.timeName || a.timeKind !== b.timeKind || !!a.independentAxis !== !!b.independentAxis) return false;
            const own = data => Object.values(data.variables).filter(variable => variable.source === 'python');
            const mine = own(before);
            const theirs = own(after);
            if (mine.length !== theirs.length) return false;
            return theirs.every(variable => {
                const other = before.variables[variable.name];
                return other?.source === 'python' && other.kind === variable.kind && sameValues(other.data, variable.data);
            });
        },

        // ─── Refreshing ───────────────────────────────────────────────────

        /**
         * The values of every Python dataset, asked again (after Run, from the
         * panel's button, from a dataset row's Reload). A dataset whose axis
         * or variables are no longer there stays as it was, and says so.
         * @param {{ only?: string, quiet?: boolean }} [options] `only`: one dataset's file id
         * @returns {Promise<{ refreshed: number, kept: number }>}
         */
        async _pythonRefreshPlots({ only = null, quiet = false } = {}) {
            const panel = this._pythonPanel;
            const datasets = this._pythonDatasets().filter(([fileId]) => !only || fileId === only);
            const outcome = { refreshed: 0, kept: 0 };
            if (!panel || !datasets.length || panel.plotting) return outcome;
            const engine = this._pythonEngine();
            if (engine.state !== 'ready' || panel.load) {
                if (!quiet) this._pythonAppend('info', `${i18n.t(engine.state === 'off' ? 'pythonRefreshOff' : 'pythonPlotBusy')}\n`);
                return outcome;
            }
            panel.plotting = true;
            try {
                for (const [fileId, entry] of datasets) {
                    if (!this.files.has(fileId)) continue;
                    const recipe = entry.python;
                    const spec = { axis: recipe.axis, seconds: recipe.seconds };
                    const fetched = await this._pythonFetch(spec, recipe.variables.map(variable => variable.source));
                    if (!this.files.has(fileId)) continue;
                    const none = !fetched.failed && (!fetched.info.rows
                        || !fetched.values.some((values, position) => values && !recipe.variables[position].source.fileId));
                    if (fetched.failed || none) {
                        outcome.kept++;
                        const at = recipe.variables.findIndex(variable => !variable.source.fileId);
                        const first = recipe.variables[at].source;
                        const why = fetched.failed || (fetched.info.rows
                            ? this._pythonItemFailure(first, fetched.info.items[at], fetched.info.rows)
                            : fill('pythonPlotEmpty', { name: pythonVariableExpression(first) }));
                        this._pythonAppend('info', `${fill('pythonRefreshKept', { dataset: entry.name, why })}\n`);
                        continue;
                    }
                    const key = recipe.axis.kind === 'rows' ? this._pythonAxisKey(spec, fetched.info.rows) : recipe.key;
                    this._pythonAdoptFetch(fileId, key, spec, recipe.variables, fetched);
                    outcome.refreshed++;
                }
            } finally {
                panel.plotting = false;
            }
            this._pythonSyncPlots();
            return outcome;
        },

        // ─── Out of date ──────────────────────────────────────────────────

        /**
         * What the signals handed to Python were read from, as a mark that
         * changes when what is seen of them does: the file's data read again,
         * a variable's values replaced, the file's transform, a sign.
         */
        _pythonSourceSignature(fileId, names) {
            const held = this.plotManager.files.get(fileId);
            if (!held) return null;
            const variables = held.data?.variables || {};
            return {
                data: held.data,
                arrays: names.map(name => variables[name]?.data || null),
                transform: JSON.stringify(held.transform || null),
                inverted: names.filter(name => held.invertedVariables?.has(name)).join('\n'),
            };
        },

        /** Whether a file the signals were loaded from is no longer what Python was given. */
        _pythonSourcesChanged() {
            return Object.values(this._pythonLoaded || {})
                .some(record => record?.signature && this._pythonSourceChanged(record.fileId, record.names, record.signature));
        },

        _pythonSourceChanged(fileId, names, then) {
            const now = this._pythonSourceSignature(fileId, names);
            // A file that was closed changed nothing in what was read of it.
            if (!now) return false;
            return now.data !== then.data || now.transform !== then.transform || now.inverted !== then.inverted
                || now.arrays.some((array, position) => array !== then.arrays[position]);
        },

        /**
         * What the time of a file is read from, as a mark that changes when
         * what is seen of it does: the file read again or grown, its crop, its
         * time shift, how its time is displayed.
         */
        _pythonTimeSignature(fileId) {
            const manager = this.plotManager;
            const held = manager.files.get(fileId);
            if (!held?.data) return null;
            return {
                time: manager._getTimeVar(fileId)?.data || null,
                source: held.data._duckdb?.source || null,
                rows: Number(held.data._duckdb?.totalRows ?? 0),
                kind: manager._seenTimeKind(fileId),
                // A gain or an offset moves the values, not the time.
                transform: JSON.stringify(Object.entries(held.transform || {}).filter(([part]) => part !== 'gain' && part !== 'yOffset')),
            };
        },

        /** Whether the file whose time is a dataset's axis is no longer what was read. */
        _pythonAxisFileChanged(recipe) {
            // A signal of a file copied beside the Python variables, too.
            if (recipe?.variables?.some(({ signature }) => signature && this._pythonSourceChanged(signature.fileId, signature.names, signature))) return true;
            const then = recipe?.axis?.kind === 'file' ? recipe.signature : null;
            if (!then) return false;
            const now = this._pythonTimeSignature(recipe.axis.fileId);
            // A file that was closed changed nothing in what was read.
            if (!now) return false;
            return ['time', 'source', 'rows', 'kind', 'transform'].some(part => now[part] !== then[part]);
        },

        /**
         * Marks the Python datasets out of date when a file the signals came
         * from changed — all of them: any variable may be made of those
         * signals — and the dataset drawn over a file's time when that file
         * changed. Called wherever the list of files is drawn again, which
         * every such change does.
         */
        _pythonCheckStale() {
            const datasets = this._pythonDatasets?.() || [];
            let changed = false;
            const loaded = datasets.length > 0 && this._pythonSourcesChanged();
            for (const [, entry] of datasets) {
                const why = loaded ? 'loaded' : this._pythonAxisFileChanged(entry.python) ? 'axis' : '';
                if (!why) continue;
                if (!entry.python.stale || (why === 'loaded' && entry.python.staleWhy !== 'loaded')) {
                    entry.python.stale = true;
                    entry.python.staleWhy = why;
                    changed = true;
                }
            }
            this._pythonSyncPlots();
            if (changed) this._pythonMarkRows();
            return changed;
        },

        /**
         * The badge of each Python dataset's row, set in place: the list of
         * files is not drawn again for it, which would take the focus off a
         * field of a file's transform panel while it is being typed in.
         */
        _pythonMarkRows() {
            if (typeof document === 'undefined') return;
            for (const [fileId, entry] of this._pythonDatasets()) {
                for (const row of document.querySelectorAll('#files-list .file-entry')) {
                    if (row.dataset.fileId !== fileId) continue;
                    const badge = row.querySelector('.file-entry-type:not(.file-entry-derived):not(.file-entry-memory)');
                    if (!badge) continue;
                    const label = this._fileTypeLabel(entry, fileId);
                    badge.textContent = label;
                    badge.title = this._fileTypeTooltip(entry, fileId, label);
                    badge.classList.toggle('file-entry-type-warning', this._fileTypeHasWarnings(entry, fileId));
                }
            }
        },

        /** The panel's two controls about plots: Refresh, and the out-of-date notice. */
        _pythonSyncPlots() {
            const panel = this._pythonPanel;
            if (!panel?.refreshButton) return;
            const datasets = this._pythonDatasets();
            panel.refreshButton.hidden = datasets.length === 0;
            const stale = datasets.filter(([, entry]) => entry.python.stale);
            panel.staleNotice.hidden = stale.length === 0;
            // What it says and offers: the signals loaded again and the
            // script run — or, when only the time of a file moved, the plots
            // refreshed.
            const why = stale.some(([, entry]) => entry.python.staleWhy !== 'axis') ? 'loaded' : 'axis';
            if (stale.length && panel.staleNotice.dataset.why !== why) {
                panel.staleNotice.dataset.why = why;
                const say = (node, key) => {
                    node.dataset.text = key;
                    node.textContent = i18n.t(key);
                };
                say(panel.staleNotice.querySelector('.python-stale-text'), why === 'axis' ? 'pythonStaleNoticeAxis' : 'pythonStaleNotice');
                say(panel.staleButton, why === 'axis' ? 'pythonRefresh' : 'pythonStaleReload');
            }
        },

        /**
         * "Load again and run": the signals Python was given are read again as
         * the files show them now, the editor's script runs, and the plots
         * take the new values.
         */
        async _pythonReloadAndRun() {
            const panel = this._pythonPanel;
            if (!panel || panel.load || panel.reloading) return;
            // Only the time of a file moved: nothing to load again or to run.
            if (!panel.staleNotice.hidden && panel.staleNotice.dataset.why === 'axis') {
                await this._pythonRefreshPlots();
                return;
            }
            if (this._pythonEngine().state !== 'ready') {
                this._pythonAppend('info', `${i18n.t('pythonPlotBusy')}\n`);
                return;
            }
            panel.reloading = true;
            try {
                // The numpy form last: it is the one a script reads most.
                const records = ['pandas', 'numpy'].map(form => this._pythonLoaded?.[form]).filter(Boolean);
                for (const record of records) {
                    if (!this.files.has(record.fileId)) continue;
                    const answer = await this._pythonLoadFile(record.fileId, record.names, record.form);
                    if (!answer.ok) return;
                }
                if (panel.code.value.trim()) await this._pythonRunScript();
                else await this._pythonRefreshPlots();
            } finally {
                panel.reloading = false;
            }
        },

        /** What a Python dataset's badge says under the pointer. */
        _pythonDatasetTooltip(entry) {
            const recipe = entry?.python;
            if (!recipe) return '';
            const lines = [
                fill('pythonDatasetTooltip', { axis: recipe.label || '' }),
                recipe.variables.map(variable => pythonVariableExpression(variable.source)).join(', '),
                i18n.t('pythonDatasetSnapshot'),
            ];
            if (recipe.stale) lines.push(i18n.t(recipe.staleWhy === 'axis' ? 'pythonStaleTooltipAxis' : 'pythonStaleTooltip'));
            return lines.filter(Boolean).join('\n');
        },

        // ─── Sessions ─────────────────────────────────────────────────────

        /**
         * A view or a project holds the script, never the values of Python's
         * variables: the Python datasets are left out of it, with the traces
         * drawn from them.
         */
        _pythonStripSession(snapshot) {
            const ids = new Set(this._pythonDatasets().map(([fileId]) => fileId));
            const strip = plots => {
                for (const plot of plots || []) {
                    for (const list of ['traces', 'phaseTraces']) {
                        if (Array.isArray(plot[list])) plot[list] = plot[list].filter(trace => !ids.has(trace?.fileId));
                    }
                    if (plot.phasePending && ids.has(plot.phasePending.fileId)) plot.phasePending = { x: null, y: null, z: null, fileId: null };
                }
            };
            if (ids.size) {
                strip(snapshot.plots);
                for (const item of snapshot.tabs?.items || []) strip(item?.plots);
                if (ids.has(snapshot.activeFileId)) snapshot.activeFileId = snapshot.files[0]?.id || null;
            }
            const script = this._pythonPanel ? this._pythonPanel.code.value : '';
            if (script.trim()) snapshot.python = { script, scriptName: this._pythonPanel.scriptName || '' };
            return snapshot;
        },

        /** The script of a view or a project, put back in the editor. It is not run. */
        _pythonRestoreSession(session) {
            const saved = session?.python;
            if (!saved || typeof saved.script !== 'string' || !saved.script.trim()) return false;
            this._pythonSetScript?.(saved.script, typeof saved.scriptName === 'string' ? saved.scriptName : '');
            return true;
        },
    });
}
