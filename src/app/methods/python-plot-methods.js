// Python variables, onto the plots: a variable dragged from the Python panel's
// list to a panel (docs/python-scripting-scope-notes.md, sections 6 and 7).
//
// A Python variable is only its values. Its X axis is decided when it is
// dragged, and belongs to that trace in that plot:
//
//   a numpy array        the dialog "X axis for …" asks, every time: an array
//                        of the same length, or the row numbers;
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
// They are SNAPSHOTS. Nothing is computed again by itself when the file the
// signals were loaded from changes (a crop, a shift, a reload): the datasets
// are marked out of date, and the panel offers to load the signals again and
// run the script. The values are never written to a view or a project: the
// script is, and it is run again by the user.
import i18n from '../../i18n/index.js';
import PythonAxisDialog from '../../ui/python-axis-dialog.js';
import { pythonVariableExpression, pythonVariableLabel } from '../../python/python-drag.js';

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

const sameSource = (a, b) => a.name === b.name && (a.column ?? null) === (b.column ?? null);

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
         * What a variable is drawn over: decided by what it is, or asked.
         * @returns {Promise<{ axis: object, seconds: boolean } | null>} null: called off, or said why not
         */
        async _pythonChooseAxis(item, source) {
            const expression = pythonVariableExpression(source);
            if (item.kind === 'signals') return { axis: { kind: 'loaded' }, seconds: false };
            const index = item.kind === 'frame' || item.kind === 'series' ? item.index : null;
            if (index) {
                if (index.kind === 'other') {
                    this._pythonAppend('error', `${fill('pythonPlotIndexText', { name: expression })}\n`);
                    return null;
                }
                // Dates, or the time the app loaded: nothing to ask.
                if (index.kind === 'datetime' || index.loaded) return { axis: { kind: 'index', of: item.name }, seconds: false };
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
            options.push({
                id: 'rows',
                label: i18n.t('pythonAxisRows'),
                hint: i18n.t('pythonAxisHintRows'),
                canBeSeconds: false,
                recipe: { kind: 'rows' },
            });
            const preselected = index ? 'index' : (options.find(option => option.loadedTime)?.id || 'rows');
            const picked = await PythonAxisDialog.open({ name: expression, options, preselected });
            if (!picked) return null;
            // The array the app loaded as `t` is the loaded time, under any
            // name: one dataset with the signals of `sig`.
            if (picked.option.loadedTime) return { axis: { kind: 'loaded' }, seconds: false };
            return { axis: picked.option.recipe, seconds: !!picked.seconds };
        },

        /** The dataset an axis belongs to: the same axis, the same dataset. */
        _pythonAxisKey(spec, rows) {
            const axis = spec.axis;
            if (axis.kind === 'loaded') return 'loaded';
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
            const record = info.loaded ? this._pythonLoaded?.[info.loaded] : null;
            const own = info.label || spec.axis.name || (spec.axis.of ? `${spec.axis.of}.index` : '');
            if (info.dates) return { kind: 'calendar', name: record?.timeName || own || 'time' };
            if (record) {
                if (record.timeKind !== 'index') return { kind: 'seconds', name: record.timeName || own || 't', unit: '' };
                // The rows of an index file: an index while they are 0, 1, 2…;
                // a piece of them is an axis of its own.
                return isRowIndex(axis) ? { kind: 'index', name: 'index' } : { kind: 'other', name: record.timeName || own || 'index' };
            }
            if (spec.axis.kind === 'rows') return { kind: 'index', name: 'index' };
            return spec.seconds ? { kind: 'seconds', name: own || 't', unit: 's' } : { kind: 'other', name: own || 'x' };
        },

        /** The name of the dataset an axis gets: "Python · f". */
        _pythonDatasetName(spec, cls) {
            const label = cls.kind === 'index' ? i18n.t('pythonDatasetIndex') : cls.name;
            const base = fill('pythonDatasetName', { axis: spec.seconds ? `${label} (s)` : label });
            const taken = new Set([...this.files.values()].map(entry => entry.name));
            if (!taken.has(base)) return base;
            for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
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
                    description: '',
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
            let answer;
            try {
                answer = await this._pythonEngine().fetch({ axis: spec.axis, items: sources, maxValues: this._pythonLoadLimit() });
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
                limit: i18n.formatNumber(this._pythonLoadLimit()),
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
         * A Python variable dropped on a panel (the plot manager's hook).
         * @param {{ name: string, column: string|null }} source
         */
        async _pythonPlotVariable(panelId, panelEl, source, { axis: side = 'y' } = {}) {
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
                const spec = await this._pythonChooseAxis(item, source);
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
                    columns.push({ name: variable.name, values: values[position] });
                    variables.push(variable);
                } else {
                    this._pythonAppend('info', `${this._pythonItemFailure(variable.source, info.items[position], info.rows)} ${i18n.t('pythonPlotLeftOut')}\n`);
                }
            });
            const cls = this._pythonAxisClass(spec, info, axis);
            const stale = this._pythonSourcesChanged();
            const record = { key, axis: spec.axis, seconds: !!spec.seconds, variables, stale };
            const existing = fileId ? this.files.get(fileId) : null;
            if (existing) {
                const data = this._pythonBuildData(cls, axis, columns, existing.python.label);
                const before = this.plotManager.files.get(fileId)?.data;
                existing.python = { ...record, label: existing.python.label };
                if (this._pythonSameData(before, data)) {
                    this._renderFilesList?.();
                    return fileId;
                }
                // The formulas written on the dataset, and what the Data Tools
                // made of it, are computed again on the new values.
                this._reapplyDerivedVariables?.(fileId, data);
                this._reapplyDataToolVariables?.(fileId, data);
                existing.savedCopyName = '';
                this.plotManager.updateFileData(fileId, data);
                if (this.activeFileId === fileId) this.renderVariablesTree(data.tree);
                this._renderFilesList?.();
                return fileId;
            }
            const label = cls.kind === 'index' ? i18n.t('pythonDatasetIndex') : cls.name;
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
                    const none = !fetched.failed && (!fetched.info.rows || !fetched.values.some(Boolean));
                    if (fetched.failed || none) {
                        outcome.kept++;
                        const first = recipe.variables[0].source;
                        const why = fetched.failed || (fetched.info.rows
                            ? this._pythonItemFailure(first, fetched.info.items[0], fetched.info.rows)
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
            for (const record of Object.values(this._pythonLoaded || {})) {
                if (!record?.signature) continue;
                const now = this._pythonSourceSignature(record.fileId, record.names);
                const then = record.signature;
                // A file that was closed changed nothing in what was loaded.
                if (!now) continue;
                if (now.data !== then.data || now.transform !== then.transform || now.inverted !== then.inverted) return true;
                if (now.arrays.some((array, position) => array !== then.arrays[position])) return true;
            }
            return false;
        },

        /**
         * Marks the Python datasets out of date when a file the signals came
         * from changed. Called wherever the list of files is drawn again,
         * which every such change does.
         */
        _pythonCheckStale() {
            const datasets = this._pythonDatasets?.() || [];
            let changed = false;
            if (datasets.length && this._pythonSourcesChanged()) {
                for (const [, entry] of datasets) {
                    if (!entry.python.stale) {
                        entry.python.stale = true;
                        changed = true;
                    }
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
            const stale = datasets.some(([, entry]) => entry.python.stale);
            panel.staleNotice.hidden = !stale;
        },

        /**
         * "Load again and run": the signals Python was given are read again as
         * the files show them now, the editor's script runs, and the plots
         * take the new values.
         */
        async _pythonReloadAndRun() {
            const panel = this._pythonPanel;
            if (!panel || panel.load || panel.reloading) return;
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
            if (recipe.stale) lines.push(i18n.t('pythonStaleTooltip'));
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
