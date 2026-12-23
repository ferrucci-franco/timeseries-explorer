// Signals of the app, into Python: the panel's "Signals…" button.
//
// What is loaded is what is seen of a file — its crop, its time shift and
// display, its gain, its offset, each variable's sign — as a snapshot: it does
// not follow what the file becomes afterwards. In one of two forms
// (docs/python-scripting-scope-notes.md, section 5):
//
//   numpy    sig["name"] for each signal, t (seconds) and fs (Hz, or None
//            when the time step is not uniform);
//   pandas   df["name"], with the time as index (dates when the app shows a
//            calendar).
//
// The names are the app's, as they are: never renamed to make an identifier.
//
// Every row is loaded, in memory or in memory-saving mode: the columns come
// from PlotManager._seenColumns (src/plots/methods/seen-columns-methods.js),
// which reads a lazy file from the file itself, a chunk at a time, and each
// chunk crosses to the worker before the next is read. Python holds what it
// is given in memory, so there is a limit, said in the dialog and in the
// console: PYTHON_LOAD_MAX_VALUES numbers. It is a known gap of
// docs/any-size-files.md.
//
// While a load runs the panel's status counts the rows and its Stop button
// cancels the load — Python and its variables stay.
import i18n from '../../i18n/index.js';
import PythonLoadDialog from '../../ui/python-load-dialog.js';
import { readLocal, writeLocal } from '../demo-mode.js';

/**
 * The most numbers one load hands to Python: rows × (signals + the time).
 * 50 million doubles are 400 MB; Python holds them once, and twice over for
 * the moment a column is put together — inside what a browser gives a worker.
 */
export const PYTHON_LOAD_MAX_VALUES = 50_000_000;

const FORM_KEY = 'omv.python.loadForm';
/** The numbers a chunk carries, whatever the number of columns: about 8 MB. */
const CHUNK_VALUES = 1_048_576;

class LoadTooLargeError extends Error {
    constructor() {
        super('The selection is over what Python can be handed.');
        this.name = 'LoadTooLargeError';
    }
}

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), i18n.t(key));

function megabytes(values) {
    const mb = values * 8 / 1e6;
    return i18n.formatNumber(mb, { maximumFractionDigits: mb < 10 ? 1 : 0 });
}

/** A step or a rate, with the digits that tell it from its neighbours. */
function number(value) {
    return i18n.formatNumber(value, { maximumSignificantDigits: 6 });
}

/** `2024-03-09 22:15:00` (UTC, as the app's calendar axis reads). */
function dateText(ms) {
    const date = new Date(ms);
    if (!Number.isFinite(date.getTime())) return '';
    const iso = date.toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, ms % 1000 ? 23 : 19)}`;
}

export function installPythonLoadMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /** The most numbers a load hands over; a test lowers it to see what is said past it. */
        _pythonLoadLimit() {
            return Number(this._pythonLoadMaxValuesForTest) > 0 ? Number(this._pythonLoadMaxValuesForTest) : PYTHON_LOAD_MAX_VALUES;
        },

        /** What the dialog needs to know of every open file. */
        _pythonLoadFiles() {
            const files = [];
            for (const [id, entry] of this.files || []) {
                const info = this.plotManager._seenColumnsInfo(id);
                if (!info || !info.variables.length) continue;
                files.push({ id, name: this._fileDisplayName?.(entry) || entry.name || String(id), ...info });
            }
            return files;
        },

        /** The panel's button: asks what to load, then loads it. */
        async _pythonLoadSignals() {
            const panel = this._pythonPanel;
            if (!panel || panel.load || panel.loadDialogOpen) return;
            const files = this._pythonLoadFiles();
            if (!files.length) {
                this._pythonAppend('info', `${i18n.t('pythonLoadNoFile')}\n`);
                return;
            }
            panel.loadDialogOpen = true;
            let picked = null;
            try {
                picked = await PythonLoadDialog.open({
                    files,
                    activeId: this.activeFileId,
                    form: readLocal(FORM_KEY) === 'pandas' ? 'pandas' : 'numpy',
                    maxValues: this._pythonLoadLimit(),
                    remembered: this._pythonLoadRemembered || new Map(),
                });
            } finally {
                panel.loadDialogOpen = false;
            }
            if (!picked) return;
            writeLocal(FORM_KEY, picked.form);
            if (!this._pythonLoadRemembered) this._pythonLoadRemembered = new Map();
            this._pythonLoadRemembered.set(picked.fileId, picked.names);
            await this._pythonLoadFile(picked.fileId, picked.names, picked.form);
            panel.input.focus();
        },

        /**
         * Loads `names` of a file into Python, as seen, and says in the
         * console what there is now.
         * @param {string} fileId
         * @param {string[]} names
         * @param {'numpy'|'pandas'} form
         * @returns {Promise<{ ok: boolean, reason?: string, info?: object }>}
         */
        async _pythonLoadFile(fileId, names, form = 'numpy') {
            const panel = this._pythonEnsurePanel();
            if (panel.load) return { ok: false, reason: 'busy' };
            const manager = this.plotManager;
            const entry = this.files.get(fileId);
            const seen = manager._seenColumnsInfo(fileId);
            if (!entry || !seen) return { ok: false, reason: 'no-file' };
            const loadable = new Set(seen.variables.filter(variable => !variable.reason).map(variable => variable.name));
            const wanted = [...new Set(names || [])].filter(name => loadable.has(name));
            if (!wanted.length) return { ok: false, reason: 'nothing' };
            const pandas = form === 'pandas';
            const fileName = this._fileDisplayName?.(entry) || entry.name || String(fileId);
            const engine = this._pythonEngine();

            // What the file shows now: a later change of it marks what Python
            // made of these signals as out of date (python-plot-methods.js).
            const signature = this._pythonSourceSignature?.(fileId, wanted) || null;
            const controller = new AbortController();
            const load = { controller, rows: 0, total: seen.rowsExact ? seen.rows : 0, fileName };
            panel.load = load;
            this._pythonSyncState();
            const perRow = wanted.length + 1;
            const limit = this._pythonLoadLimit();
            const chunks = (async function* limited() {
                let values = 0;
                const chunkRows = Math.max(16384, Math.min(262144, Math.floor(CHUNK_VALUES / perRow)));
                for await (const chunk of manager._seenColumns(fileId, wanted, { signal: controller.signal, chunkRows })) {
                    values += chunk.rows * perRow;
                    if (values > limit) throw new LoadTooLargeError();
                    yield chunk;
                }
            })();
            try {
                const answer = await engine.load({
                    form: pandas ? 'pandas' : 'numpy',
                    names: wanted,
                    timeName: seen.timeName,
                    timeKind: seen.timeKind,
                    source: fileName,
                    hint: i18n.t('pythonLoadReadOnly'),
                }, chunks, {
                    signal: controller.signal,
                    onRows: rows => {
                        load.rows = rows;
                        this._pythonSyncState();
                    },
                    onOutput: chunk => {
                        if (chunk.stream === 'package' && /^Loading /.test(chunk.text)) this._pythonAppend('info', `${chunk.text}\n`);
                        else if (chunk.stream === 'stderr') this._pythonAppend('stderr', chunk.text);
                    },
                });
                if (!answer.ok) {
                    this._pythonAppend('error', answer.error?.message || '');
                    if (/MemoryError/.test(`${answer.error?.type} ${answer.error?.message}`)) {
                        this._pythonAppend('info', `${i18n.t('pythonLoadNoMemory')}\n`);
                    }
                    return { ok: false, reason: 'python' };
                }
                const info = answer.info || {};
                const record = { fileId, fileName, form: pandas ? 'pandas' : 'numpy', names: wanted, timeName: seen.timeName, timeKind: seen.timeKind, rows: info.rows || 0, start: info.start ?? null, fs: info.fs ?? null, signature };
                if (!this._pythonLoaded) this._pythonLoaded = {};
                this._pythonLoaded[record.form] = record;
                this._pythonLastLoadForm = record.form;
                this._pythonSayLoaded(record, info);
                return { ok: true, info };
            } catch (err) {
                if (err?.name === 'AbortError') {
                    this._pythonAppend('info', `${i18n.t('pythonLoadCancelled')}\n`);
                    return { ok: false, reason: 'cancelled' };
                }
                if (err instanceof LoadTooLargeError) {
                    this._pythonAppend('error', `${fill('pythonLoadTooLarge', { limit: megabytes(limit) })}\n`);
                    return { ok: false, reason: 'too-large' };
                }
                if (err?.code) {
                    this._pythonSayEngineError(err);
                    return { ok: false, reason: 'engine' };
                }
                this._pythonAppend('error', `${fill('pythonLoadFailed', { detail: String(err?.message || err) })}\n`);
                return { ok: false, reason: 'failed' };
            } finally {
                panel.load = null;
                this._pythonSyncState();
            }
        },

        /** What the console says once a load is in: what there is, and what to type. */
        _pythonSayLoaded(record, info) {
            const rows = i18n.formatNumber(record.rows);
            const example = JSON.stringify(record.names[0]);
            const lines = [];
            if (record.form === 'pandas') {
                lines.push(fill(record.names.length === 1 ? 'pythonLoadedPandasOne' : 'pythonLoadedPandas', { file: record.fileName, columns: i18n.formatNumber(record.names.length), rows, time: record.timeName }));
                lines.push(fill('pythonLoadedExample', { code: `df[${example}]` }));
            } else {
                lines.push(fill(record.names.length === 1 ? 'pythonLoadedNumpyOne' : 'pythonLoadedNumpy', { file: record.fileName, signals: i18n.formatNumber(record.names.length), rows }));
                if (record.timeKind === 'index') {
                    lines.push(i18n.t('pythonLoadedTimeIndex'));
                } else {
                    if (record.timeKind === 'calendar' && Number.isFinite(info.start)) {
                        lines.push(fill('pythonLoadedTimeCalendar', { date: dateText(info.start) }));
                    }
                    if (Number.isFinite(info.fs)) {
                        lines.push(fill('pythonLoadedFs', { fs: number(info.fs) }));
                    } else if (Number.isFinite(info.stepMin) && Number.isFinite(info.stepMax)) {
                        lines.push(fill('pythonLoadedNotUniform', { min: number(info.stepMin), max: number(info.stepMax) }));
                    } else {
                        lines.push(i18n.t('pythonLoadedFsUnknown'));
                    }
                }
                lines.push(fill('pythonLoadedExample', { code: `sig[${example}]` }));
            }
            if (!record.rows) lines.push(i18n.t('pythonLoadedNoRows'));
            // The other form's variables are still there, and may be another file's.
            const other = this._pythonLoaded?.[record.form === 'pandas' ? 'numpy' : 'pandas'];
            if (other && other.fileId !== record.fileId) {
                lines.push(fill(other.form === 'pandas' ? 'pythonLoadedOtherPandas' : 'pythonLoadedOtherNumpy', { file: other.fileName }));
            }
            this._pythonAppend('info', `${lines.join('\n')}\n`);
        },

        /**
         * What a drag of signals from the list of variables writes in the
         * editor or the console: `sig["name"]` — or `df["name"]` when the last
         * load was a pandas one — with the name as it is.
         */
        _pythonDroppedSignalsText(dataTransfer) {
            let names = [];
            try {
                const payload = JSON.parse(dataTransfer?.getData('application/x-openmodelica-variables') || 'null');
                if (payload?.type === 'variables' && Array.isArray(payload.names)) names = payload.names.filter(Boolean);
            } catch { /* not a drag of signals */ }
            const holder = this._pythonLastLoadForm === 'pandas' ? 'df' : 'sig';
            return names.map(name => `${holder}[${JSON.stringify(String(name))}]`).join(', ');
        },

        /** The status line of a load in progress. */
        _pythonLoadStatus(load) {
            if (load.controller.signal.aborted) return i18n.t('pythonStatusLoadCancelling');
            // `reading`: the time of a file, read for a plot (python-plot-methods.js).
            if (load.total > 0) {
                return fill(load.reading ? 'pythonStatusReadingPercent' : 'pythonStatusLoadingPercent', { percent: Math.min(100, Math.floor(100 * load.rows / load.total)) });
            }
            return fill(load.reading ? 'pythonStatusReadingRows' : 'pythonStatusLoadingRows', { rows: i18n.formatNumber(load.rows) });
        },
    });
}
