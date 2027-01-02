import { DEMO_MODE } from '../demo-mode.js';
import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import CsvParsingPreviewDialog from '../../ui/csv-parsing-preview-dialog.js';
import { csvSkippedRowCounts } from '../../parsers/csv-skipped-rows.js';
import { csvProfileWithoutScan } from '../../parsers/csv-column-types.js';
import {
    PYPSA_NETCDF_DESKTOP_EAGER_LIMIT_BYTES,
    PYPSA_NETCDF_WEB_EAGER_LIMIT_BYTES,
} from '../../parsers/pypsa-netcdf-limits.js';
import {
    PICKLE_DESKTOP_EAGER_LIMIT_BYTES,
    PICKLE_WEB_EAGER_LIMIT_BYTES,
} from '../../parsers/pickle-limits.js';
import {
    EXCEL_DESKTOP_EAGER_LIMIT_BYTES,
    EXCEL_WEB_EAGER_LIMIT_BYTES,
} from '../../parsers/excel-limits.js';
import {
    MATLAB_MAT_DESKTOP_EAGER_LIMIT_BYTES,
    MATLAB_MAT_WEB_EAGER_LIMIT_BYTES,
} from '../../parsers/matlab-mat-limits.js';
import {
    AUDIO_DESKTOP_DECODED_LIMIT_BYTES,
    AUDIO_WEB_DECODED_LIMIT_BYTES,
    decodedAudioBytes,
} from '../../parsers/audio-limits.js';

import WorkerPool, { canUseWorkers, spawnWorker } from '../../core/worker-pool.js';
import { APP_VERSION, BUILD_DATE, BUILD_SHA, GRIB_EXTENSIONS } from '../constants.js';
import { dataFromColumns } from '../incoming-columns.js';
import { checkDecodedAudioLimit, checkFullLoadLimit, checkLoadedNetcdfLimit } from '../file-size-limits.js';
import { describeLoadError, formatLoadErrorMessage, noRowsError } from '../load-error-messages.js';
import {
    SPREADSHEET_EXTENSIONS,
    TEXT_TABLE_EXTENSIONS,
    isAudioExtension,
    isMicroCapExtension,
    isSpreadsheetExtension,
    isTextTableExtension,
    mayBeTextTable,
} from '../text-file-formats.js';
import { MICROCAP_SNIFF_BYTES, looksLikeMicroCapText } from '../../parsers/microcap-sniff.js';
import { reloadNoticeSections } from '../../utils/reload-report.js';
import { repeatedTimestampSummary, repeatedTimestampsWorthSaying } from '../../utils/repeated-timestamps.js';
import { fitPopoverToViewport, popoverTopLimit } from '../../ui/popover-fit.js';

const LOCAL_API_BASE = '/__omv_local__';
const PARQUET_STRONG_HINT_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_GENERATED_TIME_ORIGIN = '2026-01-01T00:00:00';

// Size 1 on purpose. Parsing is memory-bound, not CPU-bound: two workers each
// decoding a 500 MB .mat would double the peak footprint against a browser tab
// ceiling of ~4 GB. Concurrent file drops queue instead.
let parsePool = null;
function getParsePool() {
    if (!canUseWorkers('parse')) return null;
    if (!parsePool) {
        parsePool = new WorkerPool(
            () => spawnWorker('parse', () => new Worker(new URL('../../workers/parse-worker.js', import.meta.url), { type: 'module' })),
            { name: 'parse', size: 1 },
        );
    }
    return parsePool;
}

// Every parser call goes through here: try the worker, fall back in-thread on
// anything that means "no worker available". A parse error from the worker is a
// real error and propagates — only transport failures fall back, otherwise a
// malformed file would be decoded twice before reporting.
async function parseOffThread(op, payload, transfer, inlineFallback) {
    const pool = getParsePool();
    if (!pool?.available) return inlineFallback();
    try {
        return await pool.run(op, payload, { transfer });
    } catch (err) {
        if (err?.workerUnavailable) return inlineFallback();
        throw err;
    }
}

// The worker receives its own copy: the app keeps entry.buffer alive for
// reloads, adjust-parsing and session save, so the original cannot be given
// away. postMessage would clone it anyway; slicing first and transferring makes
// the single copy explicit and lets the worker own its half outright.
function detachedCopy(buffer) {
    return buffer instanceof ArrayBuffer ? buffer.slice(0) : new Uint8Array(buffer).slice().buffer;
}

// The ceiling a reader is told to enforce on the file it is handed.
//
// Infinity in two cases that must look the same to the reader: the user saw the
// warning and chose to open the file anyway, and there is no limit configured
// to warn about (zero in Settings). The second one cannot be sent as zero. The
// pickle and netCDF readers take `options.maxFileBytes || DEFAULT`, so a zero
// would not switch their check off — it would put the default ceiling back,
// and refuse a file the app never asked about.
export function readerFileCeiling(limitBytes, options = {}) {
    return options.allowOversized || !(limitBytes > 0) ? Infinity : limitBytes;
}

// A sample of a converted sheet for the parsing preview. Cut at the last
// newline so the preview never has to reason about a half row, and bounded so
// a million-row sheet does not push its whole CSV form through the dialog.
//
// Its own constant rather than CSV_PREVIEW_SEGMENT_BYTES: that one is declared
// inside installFileMethods and is not visible from module scope out here.
const SPREADSHEET_PREVIEW_SAMPLE_BYTES = 2 * 1024 * 1024;

function spreadsheetPreviewSample(csvBuffer, maxBytes = SPREADSHEET_PREVIEW_SAMPLE_BYTES) {
    const bytes = new Uint8Array(csvBuffer);
    if (bytes.byteLength <= maxBytes) return csvBuffer;
    let end = maxBytes;
    while (end > 0 && bytes[end - 1] !== 0x0a) end--;
    return csvBuffer.slice(0, end || maxBytes);
}
let duckDbSourceClassPromise = null;
let netcdfParserClassPromise = null;
let pickleParserClassPromise = null;
let excelWorkbookModulePromise = null;
let matlabMatFileClassPromise = null;
let audioModulesPromise = null;

async function loadDuckDbSourceClass() {
    if (globalThis.__OMV_PORTABLE__ === true) return null;
    if (!duckDbSourceClassPromise) {
        duckDbSourceClassPromise = import('../../data/duckdb-source.js').then(module => module.default);
    }
    return duckDbSourceClassPromise;
}

function isTransientFileReadError(err) {
    const name = err?.name || '';
    const message = err?.message || '';
    return name === 'NotReadableError'
        || name === 'NotFoundError'
        || (name === 'TypeError' && /fetch|network|load failed|terminated/i.test(message));
}

// The data of a file just read, or an error when it has no rows. Readers that
// do not count their rows (null, undefined) are taken at their word.
function requireRows(data, filename) {
    if (data?.metadata?.numTimesteps !== 0) return data;
    Promise.resolve(data._duckdb?.source?.release?.(data)).catch(() => null);
    throw noRowsError(filename);
}

function waitForFileRetry(attempt) {
    return new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
}

function cloneCsvProfileForIpc(csvProfile) {
    if (!csvProfile) return null;
    return JSON.parse(JSON.stringify(csvProfile, (_key, value) =>
        typeof value === 'function' ? undefined : value
    ));
}

async function loadPypsaNetcdfParserClass() {
    if (!netcdfParserClassPromise) {
        netcdfParserClassPromise = import('../../parsers/netcdf-parser.js').then(module => module.default);
    }
    return netcdfParserClassPromise;
}

async function loadPickleParserClass() {
    if (!pickleParserClassPromise) {
        pickleParserClassPromise = import('../../parsers/pickle-parser.js').then(module => module.default);
    }
    return pickleParserClassPromise;
}

async function loadExcelWorkbookModule() {
    if (!excelWorkbookModulePromise) {
        excelWorkbookModulePromise = import('../../parsers/excel-workbook.js');
    }
    return excelWorkbookModulePromise;
}

async function loadMatlabMatFileClass() {
    if (!matlabMatFileClassPromise) {
        matlabMatFileClassPromise = import('../../parsers/matlab-mat-file.js').then(module => module.default);
    }
    return matlabMatFileClassPromise;
}

let microCapParserClassPromise = null;
async function loadMicroCapParserClass() {
    if (!microCapParserClassPromise) {
        microCapParserClassPromise = import('../../parsers/microcap-parser.js').then(module => module.default);
    }
    return microCapParserClassPromise;
}

async function loadAudioModules() {
    if (!audioModulesPromise) {
        audioModulesPromise = Promise.all([
            import('../../parsers/audio-decode.js'),
            import('../../parsers/audio-parser.js'),
        ]).then(([decode, parser]) => ({ decode, AudioParser: parser.default }));
    }
    return audioModulesPromise;
}

function resolveExcelSheetName(excelModule, workbook, preferredName = null) {
    if (preferredName && workbook?.Sheets?.[preferredName]) return preferredName;
    const names = excelModule.nonEmptySheetNames(workbook);
    if (!names.length) return null;
    if (preferredName) {
        console.warn(`[excel] sheet "${preferredName}" not found; falling back to "${names[0]}".`);
    }
    return names[0];
}

function csvProfileWithoutRowFilter(csvProfile) {
    const clone = cloneCsvProfileForIpc(csvProfile);
    if (!clone) return null;
    delete clone.rowFilter;
    delete clone.previewFilteredRows;
    return clone;
}

// The token a file load can be cancelled with. Every place that cancels still
// just sets `cancelled = true`; doing so also aborts the signal, which is what
// reaches into DuckDB and interrupts the query reading the file. A plain flag
// was only looked at between files, so Cancel waited for the file being read
// to finish first — tens of seconds on "Cancelling…" for a large CSV.
export function createLoadToken() {
    const controller = new AbortController();
    return {
        get cancelled() { return controller.signal.aborted; },
        set cancelled(value) { if (value) controller.abort(); },
        signal: controller.signal,
    };
}

export function installFileMethods(TargetClass) {
    const proto = TargetClass.prototype;
proto.loadFile = async function(file, options = {}) {
    let hideParquetOverlayAfterLoad = false;
    const isCancelled = () => options.loadToken?.cancelled === true;
    // Declared out here because the catch below names it: a `let` inside the
    // try is not in scope from the catch, so reading it there threw a
    // ReferenceError over the top of the real failure and the user was shown
    // nothing at all (#143). It has to outlive the block that assigns it.
    let currentFile = file;
    try {
        let extension;
        let buffer;
        let contentHash;
        let data;
        for (let attempt = 0; ; attempt++) {
            try {
                if (isCancelled()) return null;
                if ((!currentFile || attempt > 0) && options.fileHandle?.getFile) {
                    currentFile = await options.fileHandle.getFile();
                }
                if (!currentFile) throw new Error(i18n.t('invalidFile'));
                extension = this._fileExtension(currentFile.name);
                // A gridded netCDF file opens on its map and is read by parts,
                // so no size limit applies to it; anything else netCDF-like
                // (station series, PyPSA) goes on to the series reader.
                if (attempt === 0 && !options.matBuffer) {
                    const gridded = await this._maybeOpenGridded(currentFile, extension, options);
                    if (gridded) return gridded;
                }
                // Formats with no memory-saving path warn above their limit and
                // let the user decide. `allowOversized` then has to travel with
                // the request: the pickle and netCDF readers enforce the same
                // ceiling internally, so overriding here without telling them
                // would just fail again a moment later with a worse message.
                // A simulation result (.mat) past its limit opens in
                // memory-saving mode, copied by parts into the engine; one
                // that cannot be (not a trajectory, no room for the copy)
                // goes on to the question below, as every MAT file used to.
                if (extension === '.mat' && !options.matBuffer && !options.allowOversized) {
                    const lazyMat = await this._openLazyMat(currentFile, options);
                    if (isCancelled()) {
                        await lazyMat?._duckdb?.source?.release?.(lazyMat);
                        return null;
                    }
                    if (lazyMat) {
                        data = lazyMat;
                        buffer = null;
                        contentHash = this._fileFingerprint(currentFile);
                        break;
                    }
                }
                const overLimit = this._checkFullLoadLimit(currentFile, extension);
                if (overLimit && !options.allowOversized) {
                    if (!(await this._confirmOversizedFile(overLimit))) return null;
                    options = { ...options, allowOversized: true };
                }
                const preflight = await this._maybeConvertLargeCsvBeforeLoad(currentFile, { ...options, extension });
                if (preflight?.cancelled) return null;
                if (preflight?.csvProfile) {
                    options = {
                        ...options,
                        csvProfile: preflight.csvProfile,
                        skipLargeCsvPreflight: true,
                    };
                }
                if (preflight?.file) {
                    hideParquetOverlayAfterLoad = preflight.keepOverlayUntilLoaded === true;
                    currentFile = preflight.file;
                    options = {
                        ...options,
                        localPath: preflight.localPath || options.localPath,
                        skipLargeCsvPreflight: true,
                        temporaryParquetPath: preflight.temporaryParquetPath || options.temporaryParquetPath || '',
                    };
                    extension = this._fileExtension(currentFile.name);
                }
                let streamable = this._canParseFromFile(currentFile, extension);
                // A Micro-Cap numeric output saved as `.txt`/`.out` must not
                // be streamed to DuckDB as a delimited table; a 4 KB head
                // sample is enough to see its banner and take the eager path.
                if (streamable && await this._fileHeadLooksLikeMicroCap(currentFile)) streamable = false;
                buffer = options.matBuffer || (streamable ? null : await (currentFile.arrayBuffer ? currentFile.arrayBuffer() : this._readAsArrayBuffer(currentFile)));
                contentHash = buffer
                    ? await this._hashBuffer(buffer)
                    : this._fileFingerprint(currentFile);
                data = await this._parseResultBuffer(currentFile.name, buffer, currentFile, {
                    csvProfile: options.csvProfile || null,
                    columns: options.columns || null,
                    excelSheetName: options.excelSheetName || null,
                    excelCsvBuffer: options.excelCsvBuffer || null,
                    excelSheetNames: options.excelSheetNames || null,
                    matInspection: options.matInspection || null,
                    matSelection: options.matSelection || null,
                    allowOversized: options.allowOversized === true,
                    signal: options.loadToken?.signal || null,
                });
                if (isCancelled()) {
                    await data?._duckdb?.source?.release?.(data);
                    return null;
                }
                requireRows(data, currentFile.name);
                break;
            } catch (err) {
                if (isTransientFileReadError(err) && attempt < 4) {
                    await waitForFileRetry(attempt);
                    continue;
                }
                throw err;
            }
        }

        const fileId   = `f${this._nextFileId++}`;
        let baseName = this._fileBaseName(currentFile.name);
        if (options.excelAppendSheetName && data?.metadata?.excel?.sheetName) {
            baseName = `${baseName} — ${data.metadata.excel.sheetName}`;
        }
        const transform = this._defaultFileTransform();
        this.files.set(fileId, {
            file: currentFile,
            fileHandle: options.fileHandle || null,
            localPath: options.localPath || '',
            temporaryParquetPath: options.temporaryParquetPath || '',
            buffer,
            contentHash,
            name: baseName,
            extension,
            transform,
            excel: data?.metadata?.excel ? { ...data.metadata.excel, ...(options.excelWorkbook || {}) } : null,
            matlab: data?.metadata?.matlab ? { ...data.metadata.matlab } : null,
        });
        this._adoptExcelCsvCache(this.files.get(fileId), data);

        // PlotManager takes ownership of the data
        this.plotManager.addFile(fileId, baseName, data, transform, {
            deferRebuild: options.deferPlotRebuild === true,
        });

        if (!options.deferUi) {
            // Hide drop zone after first file
            document.getElementById('drop-zone').classList.remove('active');

            this._updateTopBar();
            this._renderFilesList();
            this._clearVariableSelection();
            this.renderVariablesTree(data.tree);
            this._updateActionButtons();
            if (this._gridded?.visibleFileId) await this._griddedLeaveMap();
        }
        if (hideParquetOverlayAfterLoad && !options.deferUi) {
            this._hideFileLoadingOverlay();
        }
        if (!options.deferUi) {
            await this._showDatetimeAxisWarningIfNeeded(fileId, data);
            this._showCsvSkippedRowsNotice(fileId, data);
            this._showSpreadsheetParquetHint(this.files.get(fileId));
        }

        return { fileId, data };
    } catch (err) {
        if (isCancelled()) return null;
        if (hideParquetOverlayAfterLoad && !options.deferUi) {
            this._hideFileLoadingOverlay();
        }
        console.error('Error loading file:', err);
        if (options.throwOnError) throw err;
        // In a batch of several files a failure is noted and the batch goes
        // on: one dialog per failure stopped every file after it until it was
        // closed. The batch says what happened at its end (loadFiles).
        if (typeof options.onLoadError === 'function') {
            options.onLoadError(err, currentFileNameForError(currentFile, file));
            return null;
        }
        await this._showLoadError(err, currentFileNameForError(currentFile, file));
        return null;
    }
};

function currentFileNameForError(currentFile, originalFile) {
    return currentFile?.name || originalFile?.name || '';
}

// One dialog for every way a load can end badly.
//
// The catch above always produced an app dialog, but its body was whatever the
// error happened to say — often a raw V8 string like "Cannot create a string
// longer than 0x1fffffe8 characters". describeLoadError maps the failures we
// can actually explain onto translated text and leaves the rest alone, and the
// original always stays available under "Technical details" so a bug report
// still carries the real message.
proto._showLoadError = async function(error, filename = '') {
    const described = describeLoadError(error);
    // The user's own cancellation is not a failure and gets no dialog.
    if (described.cancelled) return;

    const body = described.key
        ? formatLoadErrorMessage(i18n.t(described.key), { ...described.params, file: filename })
        : described.raw;

    await Modal.alert(i18n.t('errorLoading'), body, {
        // Only worth showing when it is not already the message.
        details: described.key ? described.raw : '',
        detailsLabel: i18n.t('errorDetailsLabel'),
    });
};

proto.loadFiles = async function(items = []) {
    // A project saved by the app is not a data file: it is opened as the menu
    // opens it, first, since it replaces the files that are open.
    const dataItems = await this._openProjectArchives(Array.from(items || []));
    if (!dataItems.length) return [];
    // Sheet selection happens before the loading overlay so the picker is not
    // stacked under it and the progress counter reflects the expanded count.
    const excelEntries = await this._expandExcelEntries(dataItems);
    const matEntries = await this._expandMatEntries(excelEntries);
    // netCDF: ZIP archives listed, non-data files explained, gridded files
    // opened (header only) and offered as one dataset when they belong together.
    // Opening one puts the overlay up already, with this batch's token so it
    // can be cancelled (_griddedShowOpening); the batch below reuses it, and
    // when nothing is left to load, or the opening was cancelled, it comes
    // down here.
    const loadToken = createLoadToken();
    let entries;
    try {
        entries = await this._expandNetcdfEntries(matEntries, loadToken);
    } catch (err) {
        this._hideFileLoadingOverlay();
        throw err;
    }
    if (loadToken.cancelled || !entries.length) {
        this._hideFileLoadingOverlay();
        return [];
    }

    const loaded = [];
    // Several files: a file that cannot be opened is noted, the next one is
    // opened, and a summary at the end says which opened and which did not.
    // One file keeps its own error dialog, and no summary.
    const batch = entries.length > 1;
    const failures = [];
    const opened = [];
    let preferredActiveId = null;
    this._showFileLoadingOverlay(entries.length, loadToken);
    await this._yieldToBrowser();
    try {
        for (let index = 0; index < entries.length; index++) {
            if (loadToken.cancelled) break;
            const item = entries[index];
            const fileHandle = item?.fileHandle || null;
            const file = item?.file || (fileHandle ? null : item);
            const localPath = item?.localPath || '';
            if (!file && !fileHandle) continue;
            this._updateFileLoadingOverlay(index + 1, entries.length, file?.name || fileHandle?.name || '', file?.size);
            const result = await this.loadFile(file, {
                fileHandle,
                localPath,
                deferUi: true,
                // How to read it, when who hands it over says so (incoming-data-methods.js).
                csvProfile: item?.csvProfile || null,
                // Its numbers, when the app that sent it had read them (incoming-columns.js).
                columns: item?.columns || null,
                excelSheetName: item?.excelSheetName || null,
                excelCsvBuffer: item?.excelCsvBuffer || null,
                excelSheetNames: item?.excelSheetNames || null,
                excelAppendSheetName: item?.excelAppendSheetName === true,
                excelWorkbook: item?.excelWorkbook || null,
                matBuffer: item?.matBuffer || null,
                matInspection: item?.matInspection || null,
                matSelection: item?.matSelection || null,
                griddedOpen: item?.griddedOpen || null,
                netcdfProbed: item?.netcdfProbed === true,
                netcdfAsSeries: item?.netcdfAsSeries === true,
                loadToken,
                onLoadError: batch ? (error, name) => failures.push({ error, name: name || file?.name || fileHandle?.name || '' }) : undefined,
            });
            if (result) {
                opened.push(file?.name || fileHandle?.name || this.files.get(result.fileId)?.name || '');
                loaded.push(result);
                // A later file in the batch takes the active place as usual;
                // the rest of a workbook's sheets do not.
                if (item?.excelActivate) preferredActiveId = result.fileId;
                else if (!item?.excelWorkbook) preferredActiveId = null;
            }
            if (loadToken.cancelled) break;
            await this._yieldToBrowser();
        }

        if (preferredActiveId && this.files.has(preferredActiveId)) {
            this.plotManager.setActiveFile(preferredActiveId);
        }
        if (loaded.length) {
            document.getElementById('drop-zone').classList.remove('active');
            this._updateTopBar();
            this._renderFilesList();
            this._clearVariableSelection();
            const activeData = this.plotManager.files.get(this.plotManager.activeFileId)?.data;
            this.renderVariablesTree(activeData?.tree || null);
            this._updateActionButtons();
        }
    } finally {
        this._hideFileLoadingOverlay(loadToken);
        // Both of these exist so that one file is not asked about twice inside
        // a single load — the over-limit question is put from two places, and
        // the conversion offer would otherwise come back mid-batch. Neither is
        // a preference. Kept for the session they became one: open a file whole,
        // change your mind, and the app would not ask again, so there was no way
        // back to memory-saving mode short of reloading the page.
        this._oversizedApproved?.clear();
        this._largeCsvRawApproved?.clear();
    }

    // The last gridded dataset of the batch opens on its map. A batch with no
    // map in it is now the active file: the app leaves the map of a file
    // loaded before, which keeps its tab, for a tab of plots.
    const lastGridded = [...loaded].reverse().find(result => result.gridded);
    if (lastGridded) this._openGriddedMap(lastGridded.fileId);
    else if (loaded.length && this._gridded?.visibleFileId) await this._griddedLeaveMap();

    for (const result of loaded) {
        if (result.gridded) continue;
        await this._showDatetimeAxisWarningIfNeeded(result.fileId, result.data);
        this._showCsvSkippedRowsNotice(result.fileId, result.data);
        if (result.data?._duckdb) this._showLazyFileNotice(result.fileId, result.data);
        else if (result.data?.metadata?.wholeReason) this._showLazyFileNotice(result.fileId, result.data, { whole: true });
        this._showNetcdfPartialLoadNotice(result.fileId);
    }

    if (batch && !loadToken.cancelled) await this._showLoadSummary(opened, failures);

    return loaded;
};

// The end of a batch of several files in which some could not be opened: which
// opened, and which did not with the reason each gave. A batch with no failure
// says nothing: the files are in the list.
proto._showLoadSummary = async function(opened, failures) {
    const real = failures
        .map(f => ({ ...f, described: describeLoadError(f.error) }))
        .filter(f => !f.described.cancelled);
    if (!real.length) return;
    const esc = (text) => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const total = opened.length + real.length;
    const failedItems = real.map(f => {
        const reason = f.described.key
            ? formatLoadErrorMessage(i18n.t(f.described.key), { ...f.described.params, file: f.name })
            : f.described.raw;
        return `<li><b>${esc(f.name)}</b><br><span class="load-summary-reason">${esc(reason)}</span></li>`;
    }).join('');
    const openedItems = opened.map(name => `<li>${esc(name)}</li>`).join('');
    const body = `<div class="load-summary">`
        + `<p>${esc(i18n.t('loadSummaryIntro').replace('{ok}', String(opened.length)).replace('{total}', String(total)))}</p>`
        + `<div class="load-summary-heading">${esc(i18n.t('loadSummaryFailed').replace('{n}', String(real.length)))}</div>`
        + `<ul class="load-summary-list load-summary-failed">${failedItems}</ul>`
        + (opened.length
            ? `<div class="load-summary-heading">${esc(i18n.t('loadSummaryOpened').replace('{n}', String(opened.length)))}</div>`
                + `<ul class="load-summary-list load-summary-opened">${openedItems}</ul>`
            : '')
        + `</div>`;
    await Modal.alert(i18n.t('loadSummaryTitle'), body, { html: true, className: 'load-summary-modal' });
};

// Expands each spreadsheet in a load batch into one entry per selected sheet.
// The parsed workbook rides along on the entry so loadFile does not re-read
// the zip per sheet; it is dropped once the batch finishes (never stored).
proto._expandExcelEntries = async function(entries) {
    const expanded = [];
    // The loading overlay covers the read + SheetJS decode (synchronous and
    // potentially seconds long) but must be hidden while a modal is open.
    // Preparing a spreadsheet is a minute of waiting on a large one, and it ran
    // under the same overlay as the load with the cancel hint hidden — so
    // Escape did nothing and did not claim to, and the hint only appeared once
    // this phase was over. It gets its own token: the same key, working from
    // the first second rather than the last.
    const prepToken = { cancelled: false };
    let overlayShown = false;
    const showBusy = async (file) => {
        this._showFileLoadingOverlay(1, prepToken);
        this._updateFileLoadingOverlay(1, 1, file?.name || '', file?.size);
        overlayShown = true;
        await this._waitForNextPaint();
    };
    const hideBusy = () => {
        if (!overlayShown) return;
        this._hideFileLoadingOverlay();
        overlayShown = false;
    };
    for (const item of entries) {
        const fileHandle = item?.fileHandle || null;
        let file = item?.file || (fileHandle ? null : item);
        const sourceName = file?.name || fileHandle?.name || '';
        const extension = this._fileExtension(sourceName);
        if (!this._isExcelExtension(extension)) {
            expanded.push(item);
            continue;
        }
        try {
            if (!file && fileHandle?.getFile) file = await fileHandle.getFile();
            if (!file) continue;
            if (!(await this._confirmOversizedFile(this._checkFullLoadLimit(file, extension)))) continue;
            await showBusy(file);
            const rawBuffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
            // Decoded in the worker, not here. This used to read the workbook
            // on the main thread purely to find out what its sheets were —
            // about a minute of a frozen tab for a 126 MB file, and Firefox
            // offering to stop the page. The same call brings back the first
            // data sheet already serialized, so the common one-sheet workbook
            // is decoded once in total.
            if (prepToken.cancelled) break;
            const converted = await this._convertExcelBufferToCsv(rawBuffer, null);
            if (prepToken.cancelled) break;
            const sheets = converted?.sheets || [];
            const nonEmpty = sheets.filter(sheet => !sheet.empty);
            if (!nonEmpty.length) {
                hideBusy();
                // A sheet the reader could not build looks exactly like an
                // empty one from here — no range, no cells — so a 126 MB
                // workbook full of numbers was announced as having no data in
                // it. It has data; this runtime could not hold it.
                const unreadable = converted?.unreadable || [];
                if (unreadable.length) {
                    const err = new Error(`Sheet "${unreadable[0]}" could not be built: out of memory`);
                    err.code = 'EXCEL_SHEET_UNREADABLE';
                    this._showLoadError(err, file.name);
                    continue;
                }
                await Modal.alert(
                    i18n.t('excelSheetPickerTitle'),
                    i18n.t('excelNoDataSheets').replace('{file}', file.name),
                    { icon: 'XLS' },
                );
                continue;
            }
            // A workbook with more than one sheet of data asks which to open
            // (all of them, unless switched off) and stays one item in the
            // files list, with every sheet listed under it: the open ones to
            // switch between, the others to open later from there.
            let selected = [converted.sheetName || nonEmpty[0].name];
            if (nonEmpty.length > 1) {
                hideBusy();
                const { default: ExcelSheetPickerDialog } = await import('../../ui/excel-sheet-picker-dialog.js');
                const picked = await ExcelSheetPickerDialog.open({ fileName: file.name, sheets });
                if (!picked || !picked.length) continue;
                selected = picked;
            }
            const workbook = nonEmpty.length > 1
                ? { workbookKey: this._newExcelWorkbookKey(), sheets: this._excelSheetInventory(sheets) }
                : null;
            selected.forEach((sheetName, index) => {
                expanded.push({
                    file,
                    fileHandle,
                    localPath: item?.localPath || '',
                    excelSheetName: sheetName,
                    // The sheet that came back with the inventory is already
                    // serialized; carrying it forward is what keeps the usual
                    // workbook down to one decode. Any other sheet is decoded
                    // again, in the worker.
                    excelCsvBuffer: sheetName === converted.sheetName ? converted.csvBuffer : null,
                    excelSheetNames: sheets.map(sheet => sheet.name),
                    excelAppendSheetName: !!workbook,
                    excelWorkbook: workbook,
                    // The workbook opens on its first chosen sheet, not its last.
                    excelActivate: !!workbook && index === 0,
                });
            });
        } catch (err) {
            hideBusy();
            console.error('Error preparing Excel file:', err);
            await Modal.alert(i18n.t('errorLoading'), err?.message || String(err), { icon: 'XLS' });
        }
    }
    // When entries follow, loadFiles takes over the same overlay (reused by
    // _showFileLoadingOverlay); otherwise nothing else will hide it.
    if (!expanded.length) hideBusy();
    return expanded;
};

// MATLAB files are inspected before the loading batch begins. Simulation
// results keep the legacy direct path; general MAT containers expose a
// spreadsheet-like catalog so the user controls which arrays are imported.
proto._expandMatEntries = async function(entries) {
    const expanded = [];
    for (const item of entries || []) {
        const fileHandle = item?.fileHandle || null;
        let file = item?.file || (fileHandle ? null : item);
        const sourceName = file?.name || fileHandle?.name || '';
        if (this._fileExtension(sourceName) !== '.mat') {
            expanded.push(item);
            continue;
        }
        try {
            if (!file && fileHandle?.getFile) file = await fileHandle.getFile();
            if (!file) continue;
            // A simulation result past its limit is opened by parts, in
            // memory-saving mode (loadFile): it is neither asked about nor
            // read whole here.
            if (await this._lazyMatReader(file)) {
                expanded.push({ ...(item?.file || item?.fileHandle ? item : {}), file, fileHandle });
                continue;
            }
            if (!(await this._confirmOversizedFile(this._checkFullLoadLimit(file, '.mat')))) continue;
            this._showFileLoadingOverlay(1);
            this._updateFileLoadingOverlay(1, 1, file.name || '', file.size);
            await this._waitForNextPaint();
            const buffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
            const Parser = await loadMatlabMatFileClass();
            const parser = new Parser(this.parser);
            const inspection = await parser.inspect(buffer, file.name);
            this._hideFileLoadingOverlay();
            let selection = null;
            if (inspection.kind === 'general') {
                const { default: MatVariablePickerDialog } = await import('../../ui/mat-variable-picker-dialog.js');
                selection = await MatVariablePickerDialog.open({
                    fileName: file.name,
                    version: inspection.version,
                    entries: inspection.entries,
                });
                if (!selection?.selectedIds?.length) continue;
            }
            expanded.push({
                ...(item?.file || item?.fileHandle ? item : {}),
                file,
                fileHandle,
                matBuffer: buffer,
                matInspection: inspection,
                matSelection: selection,
            });
        } catch (err) {
            this._hideFileLoadingOverlay();
            console.error('Error inspecting MAT file:', err);
            // MAT_FILE_TOO_LARGE is gone — an oversized file is a question now,
            // not an error — but the wider dialog is still the right shape for
            // the long messages the MAT reader can produce.
            await Modal.alert(i18n.t('errorLoading'), err?.message || String(err), {
                icon: 'MAT',
                className: 'modal-dialog-mat-too-large',
            });
        }
    }
    return expanded;
};

/**
 * How often this file's datetime column repeats an instant, or null when it has
 * no datetime column. The parsers count it while they read the rows; this
 * recounts only when they did not (an older session, a path that hands over
 * metadata alone).
 */
proto._repeatedDatetimeSummary = function(data) {
    const metadata = data?.metadata || {};
    const counted = metadata.datetimeRepeats;
    if (counted && Number.isFinite(Number(counted.repeated))) return counted;
    if (metadata.timeKind !== 'datetime') return null;
    const timeVar = metadata.timeName ? data?.variables?.[metadata.timeName] : null;
    if (timeVar?.timeKind === 'datetime' && timeVar.data?.length) {
        return repeatedTimestampSummary(timeVar.data);
    }
    // A lazy file keeps its rows in the engine, so the ends are all there is to
    // read: a column that starts and finishes at the same instant never advances.
    const samples = Number(metadata.numTimesteps);
    const start = Number(metadata.timeStart);
    const end = Number(metadata.timeEnd);
    if (samples >= 2 && Number.isFinite(start) && start === end) {
        return { samples, repeated: samples - 1, longestRun: samples };
    }
    return null;
};

proto._showDatetimeAxisWarningIfNeeded = async function(fileId, data) {
    const summary = this._repeatedDatetimeSummary(data);
    if (!repeatedTimestampsWorthSaying(summary)) return;
    if (!this._datetimeAxisWarningShownFileIds) this._datetimeAxisWarningShownFileIds = new Set();
    if (this._datetimeAxisWarningShownFileIds.has(fileId)) return;
    this._datetimeAxisWarningShownFileIds.add(fileId);
    const entry = this.files.get(fileId);
    const fileName = entry?.name || data?.filename || 'file';
    // The text marks the file name and the two counts with **…**, so the
    // figures the user came for stand out of the paragraph.
    const escapeHtml = (text) => String(text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const body = escapeHtml(i18n.t('datetimeAxisRepeatedDialogBody'))
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace('{file}', () => escapeHtml(fileName))
        .replace('{count}', i18n.formatNumber(summary.repeated))
        .replace('{run}', i18n.formatNumber(summary.longestRun));
    await Modal.alert(i18n.t('datetimeAxisRepeatedDialogTitle'), body, {
        icon: '⚠️',
        html: true,
        className: 'modal-dialog-wide',
    });
};

proto._yieldToBrowser = function() {
    return new Promise(resolve => setTimeout(resolve, 0));
};

// Resolves after the next frame is painted; needed before synchronous heavy
// work (e.g. spreadsheet decoding) so the overlay is actually visible. The
// timeout fallback covers hidden tabs, where rAF does not fire.
proto._waitForNextPaint = function() {
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(finish, 100);
        requestAnimationFrame(() => requestAnimationFrame(finish));
    });
};

// The way out of a busy overlay, as a button.
//
// The Parquet conversion overlay has had one since it was written, and the
// reason it gives applies word for word to every other job that blocks the
// app: "Work that runs for tens of seconds behind a modal with no exit reads
// as a hang, and Escape alone is not discoverable — the user has no reason to
// guess it applies here." File loading only ever got the Escape hint, which is
// what #47 is about. This is that button, in one place, so the two overlays
// cannot drift apart.
//
// `onCancel` runs at most once: a second click while the first is still
// unwinding would cancel something that is already cancelled, and the label
// has to say that the request was heard even though the work has not stopped
// yet.
proto._buildOverlayCancelButton = function(onCancel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'file-loading-cancel';
    button.className = 'modal-btn modal-btn-cancel example-loading-cancel';
    button.textContent = i18n.t('cancel');
    let fired = false;
    button.addEventListener('click', () => {
        if (fired) return;
        fired = true;
        button.disabled = true;
        button.textContent = i18n.t('cancellingConversion');
        onCancel();
    });
    return button;
};

// The same overlay, for work that is not a file being read.
//
// Building a large CSV runs for a minute on the main thread with nothing on
// screen (#132), which is the same problem the loading overlay already solves
// — so it is the same overlay, with its own words and its own cancel token,
// rather than a second spinner that looks almost but not quite like it.
//
// Returns a handle: `progress` relabels the second line, `close` takes it down.
// The caller owns the token and decides what cancelling means.
proto._showBusyOverlay = function({ title, hint = '', token = null } = {}) {
    document.getElementById('file-loading-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'file-loading-overlay';
    overlay.className = 'example-loading-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-live', 'assertive');

    const dialog = document.createElement('div');
    dialog.className = 'example-loading-dialog';
    const spinner = document.createElement('div');
    spinner.className = 'example-loading-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const titleEl = document.createElement('div');
    titleEl.className = 'example-loading-title';
    titleEl.id = 'file-loading-title';
    titleEl.textContent = title || '';
    const hintEl = document.createElement('div');
    hintEl.className = 'example-loading-hint';
    hintEl.id = 'file-loading-hint';
    hintEl.textContent = hint;
    dialog.append(spinner, titleEl, hintEl);

    let onKey = null;
    if (token) {
        const cancel = this._buildOverlayCancelButton(() => {
            token.cancelled = true;
            titleEl.textContent = i18n.t('cancellingConversion');
            if (onKey) document.removeEventListener('keydown', onKey, true);
        });
        const escapeHint = document.createElement('div');
        escapeHint.className = 'example-loading-hint';
        escapeHint.id = 'file-loading-cancel-hint';
        escapeHint.textContent = i18n.t('loadingFilesCancelHint');
        dialog.append(cancel, escapeHint);
        // Escape goes through the button, so one press cannot cancel the work
        // while leaving the label reading "Cancel".
        onKey = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            cancel.click();
        };
        document.addEventListener('keydown', onKey, true);
    }

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('show'));

    return {
        progress(text) {
            // Silent once cancelled: the title says so, and a progress line
            // still counting underneath it reads as the work carrying on.
            if (token?.cancelled) return;
            hintEl.textContent = text;
        },
        close() {
            if (onKey) document.removeEventListener('keydown', onKey, true);
            overlay.classList.remove('show');
            setTimeout(() => overlay.remove(), 220);
        },
    };
};

proto._showFileLoadingOverlay = function(total = 1, loadToken = null) {
    const existing = document.getElementById('file-loading-overlay');
    if (existing?.classList.contains('show')) {
        // Already visible (e.g. shown during spreadsheet preparation): reuse
        // it so chained show calls do not re-trigger the fade-in.
        this._updateFileLoadingOverlay(0, total, '');
        const cancelHint = document.getElementById('file-loading-cancel-hint');
        if (cancelHint) cancelHint.hidden = !loadToken;
        // A reused overlay may have been shown without a way out, or with one
        // belonging to work that has since finished. Rebuild it for this job.
        this._syncFileLoadingCancelButton(existing, loadToken);
        this._installFileLoadingCancellation(loadToken);
        return;
    }
    existing?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'file-loading-overlay';
    overlay.className = 'example-loading-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-live', 'assertive');

    const dialog = document.createElement('div');
    dialog.className = 'example-loading-dialog';
    const spinner = document.createElement('div');
    spinner.className = 'example-loading-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const title = document.createElement('div');
    title.className = 'example-loading-title';
    title.id = 'file-loading-title';
    const hint = document.createElement('div');
    hint.className = 'example-loading-hint';
    hint.id = 'file-loading-hint';
    const cancelHint = document.createElement('div');
    cancelHint.className = 'example-loading-hint';
    cancelHint.id = 'file-loading-cancel-hint';
    cancelHint.textContent = i18n.t('loadingFilesCancelHint');

    dialog.append(spinner, title, hint, cancelHint);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    this._updateFileLoadingOverlay(0, total, '');
    this._syncFileLoadingCancelButton(overlay, loadToken);
    this._installFileLoadingCancellation(loadToken);
    if (!loadToken) {
        cancelHint.hidden = true;
    }
    requestAnimationFrame(() => overlay.classList.add('show'));
    overlay.tabIndex = -1;
    overlay.focus({ preventScroll: true });
};

// Adds, replaces or removes the overlay's Cancel button to match the job it is
// showing. Work with no token cannot be cancelled and gets no button: a button
// that does nothing is worse than none, since it invites a second click and
// then a third.
proto._syncFileLoadingCancelButton = function(overlay, loadToken) {
    overlay.querySelector('#file-loading-cancel')?.remove();
    if (!loadToken) return;
    const dialog = overlay.querySelector('.example-loading-dialog');
    if (!dialog) return;
    // Above the Escape hint, which now reads as a footnote to the button
    // rather than as the only way out.
    const hint = dialog.querySelector('#file-loading-cancel-hint');
    const place = node => (hint ? dialog.insertBefore(node, hint) : dialog.append(node));
    place(this._buildOverlayCancelButton(() => {
        loadToken.cancelled = true;
        // Deliberately NOT hiding the overlay here, unlike the Escape handler:
        // the loop checks the token between files and takes the overlay down
        // itself, and a window with no overlay and a file still being parsed
        // behind it is the very confusion this button exists to end. The
        // disabled "Cancelling…" label is what says the click was heard.
        this._updateFileLoadingOverlayCancelling();
    }));
};

// Once cancelled there is no count left to report — the current file finishes
// or aborts and the loop stops — so the line that was counting says what is
// happening instead.
proto._updateFileLoadingOverlayCancelling = function() {
    const title = document.getElementById('file-loading-title');
    if (title) title.textContent = i18n.t('cancellingConversion');
    const cancelHint = document.getElementById('file-loading-cancel-hint');
    if (cancelHint) cancelHint.hidden = true;
};

proto._installFileLoadingCancellation = function(loadToken) {
    if (!loadToken) return;
    if (this._fileLoadingEscHandler) {
        document.removeEventListener('keydown', this._fileLoadingEscHandler, true);
    }
    this._fileLoadingToken = loadToken;
    this._fileLoadingEscHandler = (event) => {
        if (event.key !== 'Escape' || this._fileLoadingToken !== loadToken) return;
        event.preventDefault();
        event.stopPropagation();
        loadToken.cancelled = true;
        this._hideFileLoadingOverlay(loadToken);
    };
    document.addEventListener('keydown', this._fileLoadingEscHandler, true);

};

proto._updateFileLoadingOverlay = function(current, total, filename = '', size = null) {
    // Cancelled: the overlay now says so, and the loop's next progress report
    // would put the count back over it for the last file it was already on.
    if (this._fileLoadingToken?.cancelled) return;
    const title = document.getElementById('file-loading-title');
    const hint = document.getElementById('file-loading-hint');
    if (title) {
        title.textContent = i18n.t('loadingFiles')
            .replace('{current}', String(Math.min(current, total)))
            .replace('{total}', String(total));
    }
    if (hint) {
        const sizeLabel = this._formatFileSize(size);
        const fileLabel = sizeLabel ? `${filename} (${sizeLabel})` : filename;
        hint.textContent = filename
            ? i18n.t('loadingFilesCurrent').replace('{file}', fileLabel)
            : i18n.t('loadingFilesPreparing');
    }
};

proto._formatFileSize = function(size) {
    // Unknown (a file opened from a handle has no size until it is read):
    // nothing, rather than Number(null), which reads as "0 B".
    if (size === null || size === undefined || size === '') return '';
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    const units = ['B', 'kB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    const decimals = unitIndex === 0 ? 0 : (value >= 100 ? 0 : value >= 10 ? 1 : 2);
    return `${value.toFixed(decimals)} ${units[unitIndex]}`;
};

proto._hideFileLoadingOverlay = function(loadToken = null) {
    if (loadToken && this._fileLoadingToken && this._fileLoadingToken !== loadToken) return;
    if (this._fileLoadingEscHandler) {
        document.removeEventListener('keydown', this._fileLoadingEscHandler, true);
        this._fileLoadingEscHandler = null;
    }
    this._fileLoadingToken = null;
    const overlay = document.getElementById('file-loading-overlay');
    if (!overlay) return;
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 220);
};

proto._showLazyFileNotice = function(fileId, data = null, { whole = false } = {}) {
    const entry = this.files.get(fileId);
    if (!entry) return;
    const noticeId = `lazy-file-notice-${fileId}`;
    document.getElementById(noticeId)?.remove();

    const notice = document.createElement('div');
    notice.id = noticeId;
    notice.className = 'dismissible-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');

    const content = document.createElement('div');
    content.className = 'dismissible-notice-content';
    const title = document.createElement('div');
    title.className = 'dismissible-notice-title';
    title.textContent = i18n.t(whole ? 'wholeFileNoticeTitle' : 'lazyFileNoticeTitle');
    const body = document.createElement('div');
    body.className = 'dismissible-notice-body';
    // A file can be here for two reasons, and they call for different advice:
    // over the limit is a setting; not fitting whole is this machine.
    // Or a third: over the limit, but in a form the memory-saving mode cannot read.
    const bodyKey = whole ? (data?.metadata?.wholeReason === 'encoding' ? 'wholeFileNoticeBodyEncoding' : 'wholeFileNoticeBodyFormat')
        : data?.metadata?.lazyReason === 'memory' ? 'lazyFileNoticeBodyMemory' : 'lazyFileNoticeBody';
    body.textContent = i18n.t(bodyKey).replace('{file}', this._fileDisplayName(entry));
    const actions = document.createElement('div');
    actions.className = 'dismissible-notice-actions';
    // Dismiss first, and styled as the primary action. With "Open Settings"
    // alone the notice reads as a demand: nothing here needs changing, and the
    // × in the corner is not an obvious answer to a message about a limit.
    const understood = document.createElement('button');
    understood.type = 'button';
    understood.className = 'dismissible-notice-action primary';
    understood.textContent = i18n.t('lazyFileNoticeUnderstood');
    understood.addEventListener('click', () => notice.remove());

    const settings = document.createElement('button');
    settings.type = 'button';
    settings.className = 'dismissible-notice-action';
    settings.textContent = i18n.t('lazyFileNoticeSettings');
    settings.addEventListener('click', () => {
        notice.remove();
        this.showDisplaySettings();
    });
    actions.append(understood, settings);
    content.append(title, body, actions);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dismissible-notice-close';
    close.textContent = '×';
    close.title = i18n.t('closeFile');
    close.addEventListener('click', () => notice.remove());
    notice.append(content, close);
    document.body.appendChild(notice);
    requestAnimationFrame(() => notice.classList.add('show'));
};

/**
 * A gridded netCDF variable too large to expand in full loads a thinned subset
 * of its spatial points. That has to be said out loud.
 *
 * It used to be said only in the file-type tooltip, as a count. Someone who
 * does not hover sees a variable that looks complete and is not, and the tree
 * gives nothing away — the slices that did load carry ordinary coordinate
 * labels, so a subset of a field is indistinguishable from the field. The
 * notice is modelled on the memory-saving one above: same class of message, a
 * file that loaded but not the way its contents would lead you to assume.
 */
proto._csvSkippedRowsText = function(counts) {
    const parts = [];
    if (counts.columnCount) parts.push(i18n.t('csvSkippedRowsColumnCount').replace('{count}', i18n.formatNumber(counts.columnCount)));
    if (counts.invalidTime) parts.push(i18n.t('csvSkippedRowsInvalidTime').replace('{count}', i18n.formatNumber(counts.invalidTime)));
    if (counts.malformed) parts.push(i18n.t('csvSkippedRowsMalformed').replace('{count}', i18n.formatNumber(counts.malformed)));
    return parts.join(' · ');
};

proto._showCsvSkippedRowsNotice = function(fileId, data = null) {
    const entry = this.files.get(fileId);
    const metadata = (data || this.plotManager.files.get(fileId)?.data)?.metadata;
    const counts = csvSkippedRowCounts(metadata);
    if (!entry || !counts || metadata?.csvProfile?.profileSource === 'user') return;
    const noticeId = `csv-skipped-rows-notice-${fileId}`;
    document.getElementById(noticeId)?.remove();

    const notice = document.createElement('div');
    notice.id = noticeId;
    notice.className = 'dismissible-notice csv-skipped-rows-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    const content = document.createElement('div');
    content.className = 'dismissible-notice-content';
    const title = document.createElement('div');
    title.className = 'dismissible-notice-title';
    title.textContent = i18n.t('csvSkippedRowsTitle').replace('{count}', i18n.formatNumber(counts.total));
    const body = document.createElement('div');
    body.className = 'dismissible-notice-body';
    body.textContent = i18n.t('csvSkippedRowsBody')
        .replace('{file}', this._fileDisplayName(entry))
        .replace('{details}', this._csvSkippedRowsText(counts));

    const actions = document.createElement('div');
    actions.className = 'dismissible-notice-actions';
    const understood = document.createElement('button');
    understood.type = 'button';
    understood.className = 'dismissible-notice-action';
    understood.textContent = i18n.t('lazyFileNoticeUnderstood');
    understood.addEventListener('click', () => notice.remove());
    const adjust = document.createElement('button');
    adjust.type = 'button';
    adjust.className = 'dismissible-notice-action primary csv-skipped-rows-adjust';
    adjust.textContent = i18n.t('csvPreviewAction');
    adjust.addEventListener('click', () => {
        notice.remove();
        this.adjustCsvParsing(fileId);
    });
    actions.append(understood, adjust);
    content.append(title, body, actions);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dismissible-notice-close';
    close.textContent = '×';
    close.title = i18n.t('dismiss');
    close.setAttribute('aria-label', i18n.t('dismiss'));
    close.addEventListener('click', () => notice.remove());
    notice.append(content, close);
    document.body.appendChild(notice);
    requestAnimationFrame(() => notice.classList.add('show'));
};

proto._showNetcdfPartialLoadNotice = function(fileId) {
    const entry = this.files.get(fileId);
    const partial = this.plotManager.files.get(fileId)?.data?.metadata?.partialVariables || [];
    if (!entry || !partial.length) return;
    const noticeId = `netcdf-partial-notice-${fileId}`;
    document.getElementById(noticeId)?.remove();

    const notice = document.createElement('div');
    notice.id = noticeId;
    notice.className = 'dismissible-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');

    const content = document.createElement('div');
    content.className = 'dismissible-notice-content';
    const title = document.createElement('div');
    title.className = 'dismissible-notice-title';
    title.textContent = i18n.t('netcdfPartialNoticeTitle');
    const body = document.createElement('div');
    body.className = 'dismissible-notice-body';
    body.textContent = i18n.t('netcdfPartialNoticeBody')
        .replace('{count}', String(partial.length))
        .replace('{file}', this._fileDisplayName(entry));

    const actions = document.createElement('div');
    actions.className = 'dismissible-notice-actions';
    const understood = document.createElement('button');
    understood.type = 'button';
    understood.className = 'dismissible-notice-action primary';
    understood.textContent = i18n.t('lazyFileNoticeUnderstood');
    understood.addEventListener('click', () => notice.remove());
    const details = document.createElement('button');
    details.type = 'button';
    details.className = 'dismissible-notice-action';
    details.textContent = i18n.t('netcdfPartialNoticeDetails');
    details.addEventListener('click', () => {
        notice.remove();
        this._showNetcdfPartialLoadDetails(fileId);
    });
    actions.append(understood, details);
    content.append(title, body, actions);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dismissible-notice-close';
    close.textContent = '×';
    close.title = i18n.t('closeFile');
    close.addEventListener('click', () => notice.remove());
    notice.append(content, close);
    document.body.appendChild(notice);
    requestAnimationFrame(() => notice.classList.add('show'));
};

// Which variables, and exactly how much of each. The per-axis counts are the
// point: "1,352 of 84,096 slices" says a subset was taken, "8 of 8 level x 13
// of 73 lat x 13 of 144 lon" says which subset, and that is the difference
// between a sample someone can reason about and one they cannot.
proto._showNetcdfPartialLoadDetails = async function(fileId) {
    const partial = this.plotManager.files.get(fileId)?.data?.metadata?.partialVariables || [];
    if (!partial.length) return;

    // Variables on one grid get one allowance, so a file lists the same three
    // lines over and over: ERA-40 repeated them seventeen times, ECHAM would
    // have repeated them a hundred and twenty-seven. Grouped by what was
    // actually taken, both collapse to one or two entries that can be read.
    const groups = new Map();
    for (const item of partial) {
        const axes = (item.sampledAxes || [])
            .map(axis => i18n.t('netcdfPartialAxis')
                .replace('{kept}', i18n.formatNumber(axis.kept))
                .replace('{size}', i18n.formatNumber(axis.size))
                .replace('{dimension}', axis.dimension))
            .join(' × ');
        const key = `${item.generatedSeriesCount}|${item.availableSeriesCount}|${axes}`;
        if (!groups.has(key)) groups.set(key, { item, axes, names: [] });
        groups.get(key).names.push(item.name);
    }

    const blocks = [...groups.values()].map(({ item, axes, names }) => {
        const counts = i18n.t(names.length > 1 ? 'netcdfPartialCountsEach' : 'netcdfPartialCounts')
            .replace('{loaded}', i18n.formatNumber(Number(item.generatedSeriesCount)))
            .replace('{available}', i18n.formatNumber(Number(item.availableSeriesCount)));
        // No indent under the names: .modal-message is white-space: pre-line,
        // which keeps the newlines and eats the leading spaces. The blank line
        // between groups is what separates them.
        return [names.join(', '), counts, axes].filter(Boolean).join('\n');
    });

    await Modal.alert(
        i18n.t('netcdfPartialDetailsTitle'),
        `${i18n.t('netcdfPartialDetailsIntro')}\n\n${blocks.join('\n\n')}\n\n${i18n.t('netcdfPartialDetailsCaveat')}`,
        // The list is as long as the file makes it, so the dialog caps its own
        // height and scrolls the list alone — an alert sized to its content ran
        // 2,000 px tall on ERA-40 and pushed its own Close button off-screen.
        { icon: '🌐', className: 'modal-dialog-netcdf-partial' },
    );
};

/**
 * Reloading a file the app built has nothing to read, and said so through a
 * native alert reading "No buffer available" — a message about an internal
 * field, raised at the bottom of a parse path, that tells the reader nothing
 * about why. Caught up front instead, where the reason is still known and the
 * way forward can be named.
 */
proto._refuseReloadOfInMemoryFile = async function(entry) {
    if (!this._isInMemoryFile(entry)) return false;
    const next = entry.savedCopyName
        ? i18n.t('fileInMemoryReloadSaved').replace('{saved}', entry.savedCopyName)
        : i18n.t('fileInMemoryReloadUnsaved');
    await Modal.alert(
        i18n.t('fileInMemoryReloadTitle'),
        `${i18n.t('fileInMemoryReloadBody').replace('{name}', this._fileDisplayName(entry))}\n\n${next}`,
        { icon: '🔄' },
    );
    this._updateTopBar?.();
    return true;
};

proto.reloadActiveFile = async function() {
    const id = this.plotManager.activeFileId;
    if (!id) return;
    const entry = this.files.get(id);
    if (!entry) return;
    // A gridded dataset is reopened on its map, not reparsed as series.
    if (entry.gridded) {
        await this._griddedReload(id);
        return;
    }
    // Reloading a derived dataset means computing it again from its source's
    // current data — the one thing a file with no bytes behind it CAN reload.
    if (this._isDerivedDataset?.(entry)) {
        this._showFileLoadingOverlay(1);
        this._updateFileLoadingOverlay(1, 1, this._fileDisplayName(entry));
        const failures = [];
        try {
            await this._waitForNextPaint();
            await this._recomputeDerivedDataset(id, { silent: true, failures });
        } finally {
            this._hideFileLoadingOverlay();
        }
        if (failures.length) this._reportReloadOutcome([], failures);
        return;
    }
    // A dataset of Python variables takes their values as they are now.
    if (entry.python) {
        await this._pythonRefreshPlots?.({ only: id });
        return;
    }
    // A generated dataset is made again from its recipe and its formulas: the
    // same values, to the last bit.
    if (this._generatedRecipe?.(entry)) {
        this._regenerateGeneratedDataset(id);
        await this._recomputeDerivedDatasetsOf?.(id, { silent: true });
        return;
    }
    if (await this._refuseReloadOfInMemoryFile(entry)) return;
    if (await this._refuseReloadOfReceivedFile?.(entry)) return;

    // Re-reading and re-parsing a large file takes seconds, and a silent
    // Reload button reads as a broken one (#56). Same overlay as the initial
    // load; modals this path can open (over-limit confirm, re-pick) stack
    // above it.
    this._showFileLoadingOverlay(1);
    this._updateFileLoadingOverlay(1, 1, this._fileDisplayName(entry), entry.file?.size || entry.buffer?.byteLength);
    let droppedTraces = null;
    // A dataset that can no longer be computed from the file must not stop the
    // reload to ask about it: the overlay is up, it cannot be cancelled, and
    // the question has no answer that changes anything. Collected here, said
    // after the overlay is down (#50).
    const datasetFailures = [];
    try {
        await this._waitForNextPaint();
        const streamable = this._canParseFromFile(entry.file, entry.extension) || this._isLazyIngestedFile(id);
        const latestFile = streamable ? await this._readLatestFileForStreamableReload(entry) : null;
        const buffer = streamable ? null : await this._readLatestBuffer(entry);
        const contentHash = streamable ? this._fileFingerprint(latestFile || entry.file) : await this._hashBuffer(buffer);

        const data = await this._parseResultBuffer(this._fileDisplayName(entry), buffer, latestFile || entry.file, {
            csvProfile: this._storedCsvProfileForReparse(id),
            excelSheetName: entry.excel?.sheetName || null,
            matSelection: entry.matlab || null,
        });
        requireRows(data, this._fileDisplayName(entry));
        if (data?.metadata?.excel) entry.excel = { ...entry.excel, ...data.metadata.excel };
        if (data?.metadata?.matlab) entry.matlab = { ...data.metadata.matlab };
        this._reapplyDerivedVariables(id, data);
        this._reapplyDataToolVariables?.(id, data);

        entry.buffer = buffer;
        entry.contentHash = contentHash;
        this._adoptExcelCsvCache(entry, data);
        const dropped = this.plotManager.updateFileData(id, data);
        // A dataset derived from this file was computed from the rows that were
        // just replaced; it follows the source, as the derived variables did.
        await this._recomputeDerivedDatasetsOf?.(id, { deferUi: true, silent: true, failures: datasetFailures });
        this._updateTopBar();
        this._clearVariableSelection();
        this.renderVariablesTree(data.tree);
        this._renderFilesList();
        // A signal that disappeared from the file is worth a sentence. Said
        // after the overlay is down, so the dialog is not behind it.
        droppedTraces = dropped;
    } finally {
        this._hideFileLoadingOverlay();
    }
    this._reportReloadOutcome(droppedTraces, datasetFailures);
};

// What the reload changed under the user, listed once and only once there is
// nothing left running. Same shape as the overlay summary: one name per line,
// because a row of comma-separated variable names is unreadable exactly when
// there are several.
proto._reportReloadOutcome = function(dropped, failures) {
    const sections = reloadNoticeSections({ dropped: dropped || [], failures: failures || [] });
    if (!sections.length) return;
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
    const body = sections.map((section) => {
        if (section.kind === 'dropped') {
            return `<p>${escape(i18n.t('reloadDroppedTracesBody'))}</p>`
                + `<ul>${section.items.map(name => `<li>${escape(name)}</li>`).join('')}</ul>`;
        }
        return `<p>${escape(i18n.t('reloadDatasetsStaleBody'))}</p>`
            + `<ul>${section.items.map(({ name, reason }) => `<li>${escape(name)}${reason ? ` — ${escape(reason)}` : ''}</li>`).join('')}</ul>`;
    }).join('');
    // Named after what changed the panels when anything did; otherwise after
    // the datasets, which are then all there is to report.
    const title = sections[0].kind === 'dropped'
        ? i18n.t('reloadDroppedTracesTitle')
        : i18n.t('derivedDatasetRecomputeFailedTitle');
    // Wide: two lists of names read as two lists only when they are
    // left-aligned and spaced, which is what that class is for.
    Modal.alert(title, body, { html: true, icon: '⚠', className: 'modal-dialog-wide' });
};

proto.adjustMatlabArrays = async function(fileId) {
    const entry = this.files.get(fileId);
    const currentData = this.plotManager.files.get(fileId)?.data;
    const currentSelection = currentData?.metadata?.matlab || entry?.matlab || null;
    if (!entry || currentData?.metadata?.source !== 'matlab' || !Array.isArray(currentSelection?.selectedIds)) return;

    let loading = false;
    try {
        this._showFileLoadingOverlay(1);
        loading = true;
        this._updateFileLoadingOverlay(1, 1, this._fileDisplayName(entry), entry.file?.size || entry.buffer?.byteLength);
        await this._waitForNextPaint();

        const buffer = entry.buffer || await this._readLatestBuffer(entry);
        const Parser = await loadMatlabMatFileClass();
        const parser = new Parser(this.parser);
        const inspection = await parser.inspect(buffer, this._fileDisplayName(entry));
        this._hideFileLoadingOverlay();
        loading = false;
        if (inspection.kind !== 'general') return;

        const { default: MatVariablePickerDialog } = await import('../../ui/mat-variable-picker-dialog.js');
        const selection = await MatVariablePickerDialog.open({
            fileName: this._fileDisplayName(entry),
            version: inspection.version,
            entries: inspection.entries,
            initialSelection: currentSelection,
        });
        if (!selection?.selectedIds?.length) return;

        this._showFileLoadingOverlay(1);
        loading = true;
        this._updateFileLoadingOverlay(1, 1, this._fileDisplayName(entry), buffer.byteLength);
        await this._waitForNextPaint();
        const data = await parser.parse(buffer, this._fileDisplayName(entry), { inspection, selection });
        this._reapplyDerivedVariables(fileId, data);
        this._reapplyDataToolVariables?.(fileId, data);

        entry.buffer = buffer;
        entry.matlab = data?.metadata?.matlab ? { ...data.metadata.matlab } : { ...selection };
        this.plotManager.updateFileData(fileId, data);
        if (fileId === this.activeFileId) {
            this._clearVariableSelection();
            this.renderVariablesTree(data.tree);
        }
        this._renderFilesList();
        this._updateActionButtons();
        await this._showDatetimeAxisWarningIfNeeded(fileId, data);
    } catch (err) {
        if (err?.name === 'AbortError') return;
        console.error('Error updating MATLAB array selection:', err);
        await Modal.alert(i18n.t('errorLoading'), err?.message || String(err), { icon: 'MAT' });
    } finally {
        if (loading) this._hideFileLoadingOverlay();
    }
};

proto.reloadActiveFileAsNewVersion = async function() {
    const sourceId = this.plotManager.activeFileId;
    if (!sourceId) return;
    const source = this.files.get(sourceId);
    if (!source) return;
    if (source.gridded) {
        await this._griddedReload(sourceId);
        return;
    }
    if (await this._refuseReloadOfInMemoryFile(source)) return;
    if (await this._refuseReloadOfReceivedFile?.(source)) return;

    const name = this._nextVersionName(source.name);
    // Same silent-Reload complaint as reloadActiveFile (#56), with one more
    // wrinkle: this path ends in a modal either way (unchanged notice or
    // new-version notice), so the overlay is dropped before each of them
    // rather than lingering underneath.
    let loading = false;
    try {
        this._showFileLoadingOverlay(1);
        loading = true;
        this._updateFileLoadingOverlay(1, 1, this._fileDisplayName(source), source.file?.size || source.buffer?.byteLength);
        await this._waitForNextPaint();
        const streamable = this._canParseFromFile(source.file, source.extension) || this._isLazyIngestedFile(sourceId);
        const latestFile = streamable ? await this._readLatestFileForStreamableReload(source) : null;
        const buffer = streamable ? null : await this._readLatestBuffer(source);
        const contentHash = streamable ? this._fileFingerprint(latestFile || source.file) : await this._hashBuffer(buffer);
        const sourceHash = source.contentHash || (source.buffer ? await this._hashBuffer(source.buffer) : '');
        if (!source.contentHash && sourceHash) source.contentHash = sourceHash;
        const currentProfile = this.plotManager.files.get(sourceId)?.data?.metadata?.csvProfile || null;
        const hasCsvRowFilter = currentProfile?.profileSource === 'user' && currentProfile?.rowFilter?.enabled;
        if (sourceHash && contentHash === sourceHash && !hasCsvRowFilter) {
            this._hideFileLoadingOverlay();
            loading = false;
            await Modal.alert(i18n.t('reloadAsNewVersion'), i18n.t('reloadUnchangedNoVersion'), { icon: '🔄' });
            this._updateTopBar();
            return;
        }

        const storedProfile = this._storedCsvProfileForReparse(sourceId);
        const reloadProfile = hasCsvRowFilter ? csvProfileWithoutRowFilter(storedProfile) : storedProfile;
        const data = await this._parseResultBuffer(this._fileDisplayName(source), buffer, latestFile || source.file, {
            csvProfile: reloadProfile,
            excelSheetName: source.excel?.sheetName || null,
            matSelection: source.matlab || null,
        });
        requireRows(data, this._fileDisplayName(source));

        const fileId = `f${this._nextFileId++}`;
        this._copyDerivedDefinitions(sourceId, fileId);
        this._reapplyDerivedVariables(fileId, data);
        this._copyDataToolDefinitions?.(sourceId, fileId);
        this._reapplyDataToolVariables?.(fileId, data);
        this.files.set(fileId, {
            file: latestFile || source.file,
            fileHandle: source.fileHandle || null,
            localPath: source.localPath || '',
            buffer,
            contentHash,
            name,
            extension: source.extension || '.mat',
            transform: this._normalizeFileTransform(source.transform),
            excel: data?.metadata?.excel ? { ...source.excel, ...data.metadata.excel } : (source.excel ? { ...source.excel } : null),
            matlab: data?.metadata?.matlab ? { ...data.metadata.matlab } : (source.matlab ? { ...source.matlab } : null),
        });
        this._adoptExcelCsvCache(this.files.get(fileId), data);
        this.plotManager.addFile(fileId, name, data, this.files.get(fileId).transform);
        this.plotManager.setActiveFile(fileId);

        document.getElementById('drop-zone').classList.remove('active');
        this._updateTopBar();
        this._renderFilesList();
        this._clearVariableSelection();
        this.renderVariablesTree(data.tree);
        this._updateActionButtons();
        this._hideFileLoadingOverlay();
        loading = false;
        await this._notifyNewVersionLoaded(name);
    } finally {
        if (loading) this._hideFileLoadingOverlay();
    }
};

/**
 * Counterpart to the "file has not changed" notice: say so when a version WAS
 * created, since the only other sign is a new row in the file list. Muted for
 * the rest of the page's life once the user ticks the box — deliberately not
 * persisted, so a reload of the app brings the notice back.
 */
proto._notifyNewVersionLoaded = async function(name) {
    if (this._newVersionNoticeMuted) return;
    const result = await Modal.alert(
        i18n.t('reloadNewVersionTitle'),
        i18n.t('reloadNewVersionBody'),
        {
            icon: '🔄',
            className: 'modal-dialog-version-notice',
            highlightText: name,
            // Same glyph as the panel toolbar's overlay button (see
            // _buildPanelToolbar in plots/methods/interaction-methods.js): two
            // versions loaded is exactly when overlaying them becomes useful.
            tip: { glyph: '⧉', text: i18n.t('reloadNewVersionOverlayTip') },
            checkboxLabel: i18n.t('dontShowAgainThisSession'),
        },
    );
    if (result?.checked) this._newVersionNoticeMuted = true;
};

proto._readLatestFileForStreamableReload = async function(entry) {
    if (entry.localPath) {
        const file = await this._readLocalResultPath(entry.localPath);
        entry.file = file;
        entry.extension = this._fileExtension(file.name);
        return file;
    }

    if (entry.fileHandle?.getFile) {
        try {
            const file = await entry.fileHandle.getFile();
            entry.file = file;
            entry.extension = this._fileExtension(file.name);
            return file;
        } catch (err) {
            console.warn('Could not read latest file handle; falling back to stored file snapshot.', err);
        }
    }

    if (this._shouldReselectFileForReload(entry)) {
        const file = await this._promptForReloadReselect(entry);
        if (!file) {
            const err = new Error('File selection cancelled');
            err.name = 'AbortError';
            throw err;
        }
        entry.file = file;
        entry.fileHandle = null;
        entry.extension = this._fileExtension(file.name);
        return file;
    }

    if (!entry.file) throw new Error('No file available');
    return entry.file;
};

proto._readLatestBuffer = async function(entry) {
    if (entry.localPath) {
        const file = await this._readLocalResultPath(entry.localPath);
        const buffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
        entry.file = file;
        entry.extension = this._fileExtension(file.name);
        return buffer;
    }

    if (entry.fileHandle?.getFile) {
        let file = null;
        try {
            file = await entry.fileHandle.getFile();
        } catch (err) {
            console.warn('Could not read latest file handle; falling back to stored file snapshot.', err);
        }
        if (file) {
            // A reload re-reads whatever is on disk now. If the file has grown
            // past its format's limit since it was opened, that is a new
            // decision — the memo key includes size and mtime, so an unchanged
            // file never asks twice.
            const overLimit = this._checkFullLoadLimit(file, this._fileExtension(file.name));
            if (overLimit && !(await this._confirmOversizedFile(overLimit, file))) {
                const err = new Error('File load cancelled');
                err.name = 'AbortError';
                throw err;
            }
            try {
                const buffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
                entry.file = file;
                entry.extension = this._fileExtension(file.name);
                return buffer;
            } catch (err) {
                console.warn('Could not read latest file handle; falling back to stored file snapshot.', err);
            }
        }
    }

    if (this._shouldReselectFileForReload(entry)) {
        const file = await this._promptForReloadReselect(entry);
        if (!file) {
            const err = new Error('File selection cancelled');
            err.name = 'AbortError';
            throw err;
        }

        entry.file = file;
        entry.fileHandle = null;
        entry.extension = this._fileExtension(file.name);
        return file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file);
    }

    // In Firefox the File object is refreshed on re-read. In Chromium it may
    // be a snapshot, so the FileSystemFileHandle path above is preferred.
    let buffer;
    if (entry.file?.arrayBuffer) {
        try {
            buffer = await entry.file.arrayBuffer();
        } catch (err) {
            // Falling back to the load-time snapshot means the Reload reports
            // success while re-parsing the OLD bytes. The two branches above say
            // so; this one used to swallow it silently.
            console.warn('Could not re-read the file; falling back to the stored snapshot.', err);
        }
    }
    if (!buffer) buffer = entry.buffer;
    if (!buffer) throw new Error('No buffer available');
    return buffer;
};

proto._shouldReselectFileForReload = function(entry) {
    return !entry.fileHandle && this._isChromeOrEdge();
};

proto._isChromeOrEdge = function() {
    const brands = navigator.userAgentData?.brands?.map(b => b.brand).join(' ') || '';
    if (/\b(Google Chrome|Microsoft Edge)\b/.test(brands)) return true;

    const ua = navigator.userAgent || '';
    return /\bEdg\//.test(ua) || (
        /\bChrome\//.test(ua) &&
        !/\b(Firefox|FxiOS|OPR|Opera|SamsungBrowser)\b/.test(ua)
    );
};

proto._promptForReloadReselect = function(entry) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';

        const modal = document.createElement('div');
        modal.className = 'modal-dialog modal-dialog-alert';

        const content = document.createElement('div');
        content.className = 'modal-content';

        const icon = document.createElement('div');
        icon.className = 'modal-icon';
        icon.textContent = '🔄';
        content.appendChild(icon);

        const title = document.createElement('div');
        title.className = 'modal-title';
        title.textContent = i18n.t('reloadReselectTitle');
        content.appendChild(title);

        const message = document.createElement('div');
        message.className = 'modal-message';
        message.style.whiteSpace = 'pre-line';
        message.textContent = i18n.t('reloadReselectBody').replace('{file}', this._fileDisplayName(entry));
        content.appendChild(message);

        const input = document.createElement('input');
        input.type = 'file';
        input.style.display = 'none';
        document.body.appendChild(input);

        const buttons = document.createElement('div');
        buttons.className = 'modal-buttons';

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'modal-btn modal-btn-cancel';
        cancelBtn.textContent = i18n.t('cancel');

        const selectBtn = document.createElement('button');
        selectBtn.className = 'modal-btn modal-btn-confirm';
        selectBtn.textContent = i18n.t('reloadReselectSelect');

        buttons.append(cancelBtn, selectBtn);
        content.appendChild(buttons);
        modal.appendChild(content);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        let settled = false;
        const finish = (file = null) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', escHandler);
            window.removeEventListener('focus', focusHandler);
            input.remove();
            Modal.close(overlay);
            resolve(file);
        };

        const focusHandler = () => {
            setTimeout(() => {
                if (!settled && !input.files?.length) finish(null);
            }, 350);
        };

        const escHandler = (e) => {
            if (e.key === 'Escape') finish(null);
        };

        cancelBtn.addEventListener('click', () => finish(null));
        selectBtn.addEventListener('click', () => {
            window.addEventListener('focus', focusHandler);
            input.click();
        });
        input.addEventListener('change', () => finish(input.files?.[0] || null));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) finish(null);
        });
        document.addEventListener('keydown', escHandler);

        setTimeout(() => selectBtn.focus(), 100);
        requestAnimationFrame(() => overlay.classList.add('show'));
    });
};

proto._canUseFileSystemPicker = function() {
    return typeof window !== 'undefined' &&
        window.location?.protocol !== 'file:' &&
        window.isSecureContext !== false &&
        typeof window.showOpenFilePicker === 'function';
};

proto._pickResultFilesWithHandles = async function(options = {}) {
    const handles = await window.showOpenFilePicker({
        multiple: options.multiple !== false,
    });

    const picked = [];
    for (const fileHandle of handles) {
        picked.push({ file: null, fileHandle });
    }
    return picked;
};

proto._getFileHandleSnapshot = async function(fileHandle) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fileHandle.getFile();
        } catch (err) {
            if (isTransientFileReadError(err) && attempt < 4) {
                await waitForFileRetry(attempt);
                continue;
            }
            throw err;
        }
    }
};

function normalizeBlobSliceRange(size, start = 0, end = size) {
    const total = Math.max(0, Math.floor(Number(size) || 0));
    const normalizeIndex = (value, fallback) => {
        if (value === undefined || value === null) return fallback;
        let index = Math.trunc(Number(value));
        if (!Number.isFinite(index)) index = 0;
        if (index < 0) index = Math.max(total + index, 0);
        return Math.min(Math.max(index, 0), total);
    };
    const normalizedStart = normalizeIndex(start, 0);
    const normalizedEnd = Math.max(normalizedStart, normalizeIndex(end, total));
    return { start: normalizedStart, end: normalizedEnd, size: normalizedEnd - normalizedStart };
}

proto._isDesktopStreamablePath = function(filePath) {
    const extension = this._fileExtension(filePath);
    return extension === '.csv' || extension === '.parquet';
};

proto._isPypsaNetcdfExtension = function(extension) {
    // netCDF4 is HDF5: a plain HDF5 file (.h5, from h5py or a logger) opens
    // with the same reader, its groups as folders of series.
    return ['.nc', '.nc4', '.netcdf', '.cdf', '.h5', '.hdf5', '.he5'].includes(extension);
};

// What the desktop fetches from its local server rather than through IPC:
// the files the map reads by parts.
proto._isDesktopFetchedByPartsExtension = function(extension) {
    return this._isPypsaNetcdfExtension(extension) || GRIB_EXTENSIONS.includes(extension) || extension === '.zip';
};

proto._isPickleExtension = function(extension) {
    return extension === '.pkl' || extension === '.pickle';
};

proto._pypsaNetcdfEagerLimitBytes = function() {
    const fallback = this.capabilities?.isDesktop
        ? PYPSA_NETCDF_DESKTOP_EAGER_LIMIT_BYTES
        : PYPSA_NETCDF_WEB_EAGER_LIMIT_BYTES;
    return this._optionalLimitBytes('pypsaNetcdfFullLoadMb', fallback);
};

// Resolves the configured limit for one of the eager-only formats. Kept as the
// single place that knows about desktop/web defaults, so file-size-limits.js
// can stay free of capabilities and Settings.
proto._fullLoadLimitBytesFor = function(limitKey) {
    switch (limitKey) {
        case 'matlabFullLoadMb': return this._matlabEagerLimitBytes();
        case 'excelFullLoadMb': return this._excelEagerLimitBytes();
        case 'pickleFullLoadMb': return this._pickleEagerLimitBytes();
        case 'pypsaNetcdfFullLoadMb': return this._pypsaNetcdfEagerLimitBytes();
        default: return 0;
    }
};

// Verdict only — no dialog, no throw. Null means "nothing to warn about".
proto._checkFullLoadLimit = function(file, extension = this._fileExtension(file?.name || '')) {
    // Read by parts, a netCDF file is judged by what it loads, once that is known.
    if (this._canParseNetcdfByParts(file, extension)) return null;
    return checkFullLoadLimit(file, extension, key => this._fullLoadLimitBytesFor(key));
};

// Identity of one decision: this file, at this size, as of this timestamp. A
// file that changed on disk is a new decision.
proto._oversizedDecisionKey = function(file) {
    return [file?.name || '', Number(file?.size) || 0, Number(file?.lastModified) || 0].join('\u0000');
};

// Ask before loading a file bigger than its format's limit.
//
// This used to be a hard refusal. It is a warning now because the only failure
// it can actually prevent — a renderer out-of-memory crash — is largely
// contained since parsing moved into a worker: the worker dies, the tab
// survives, and the error surfaces normally. Refusing outright took a decision
// away from the user that the machine in front of them may well be able to make.
//
// The answer is remembered per file for the length of one load, because this
// question is asked from two places: here, and again before the desktop reader
// pulls the bytes in. Asking twice for one file would read as a bug. It is
// forgotten as soon as that load ends — remembered for the session, it became
// a preference nobody chose: open a file whole, change your mind, and there was
// no way back to memory-saving mode short of reloading the page. This is NOT a "don't
// ask again" affordance — there is deliberately no way to silence the warning
// for a format or for future files, because a dialog people learn to dismiss
// has stopped being a safety signal.
proto._confirmOversizedFile = async function(verdict, file = null) {
    if (!verdict) return true;
    this._oversizedApproved ||= new Set();
    const key = this._oversizedDecisionKey(file || { name: verdict.name, size: verdict.sizeBytes });
    if (this._oversizedApproved.has(key)) return true;

    const body = i18n.t(verdict.bodyKey || 'fileOverLimitBody')
        .replace('{file}', verdict.name)
        .replace('{size}', this._formatFileSize(verdict.sizeBytes))
        .replace('{limit}', this._formatFileSize(verdict.limitBytes))
        .replace('{format}', i18n.t(verdict.formatLabelKey))
        .replace('{setting}', i18n.t(verdict.settingLabelKey));

    const choice = await Modal.choice(body, {
        title: i18n.t(verdict.titleKey || 'fileOverLimitTitle'),
        icon: '⚠️',
        className: 'modal-dialog-wide',
        // Loading a file over the limit can take minutes and a lot of memory.
        // A stray click beside the dialog is not consent to that: only Cancel
        // or Escape dismiss it.
        requireChoice: true,
        choices: [
            { value: 'cancel', text: i18n.t('cancel'), className: 'modal-btn-cancel', autoFocus: true },
            { value: 'load', text: i18n.t('fileOverLimitLoadAnyway'), className: 'modal-btn-confirm' },
        ],
    });
    if (choice !== 'load') return false;
    this._oversizedApproved.add(key);
    return true;
};

proto._pickleEagerLimitBytes = function() {
    const fallback = this.capabilities?.isDesktop
        ? PICKLE_DESKTOP_EAGER_LIMIT_BYTES
        : PICKLE_WEB_EAGER_LIMIT_BYTES;
    return this._optionalLimitBytes('pickleFullLoadMb', fallback);
};

proto._isExcelExtension = function(extension) {
    return extension === '.xlsx'
        || extension === '.xlsm'
        || extension === '.xls'
        || extension === '.ods';
};

proto._excelEagerLimitBytes = function() {
    const fallback = this.capabilities?.isDesktop
        ? EXCEL_DESKTOP_EAGER_LIMIT_BYTES
        : EXCEL_WEB_EAGER_LIMIT_BYTES;
    return this._optionalLimitBytes('excelFullLoadMb', fallback);
};

proto._createDesktopLocalHttpFile = function(filePath, info) {
    const name = info?.name || String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'results.csv';
    const size = Math.max(0, Number(info?.size) || 0);
    const lastModified = Number(info?.lastModified) || Date.now();
    const type = info?.type || 'application/octet-stream';
    const origin = globalThis.location?.origin || '';
    const base = origin || '';
    const localUrl = `${base}${LOCAL_API_BASE}/file?path=${encodeURIComponent(filePath)}`;

    const readRange = async (start, end) => {
        const range = normalizeBlobSliceRange(size, start, end);
        if (range.size <= 0) return new ArrayBuffer(0);
        const response = await fetch(localUrl, {
            cache: 'no-store',
            headers: {
                Range: `bytes=${range.start}-${range.end - 1}`,
            },
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(detail || i18n.t('errorLoading'));
        }
        if (response.status !== 206 && range.size !== size) {
            throw new Error('Local file server did not honor the requested byte range.');
        }
        return response.arrayBuffer();
    };

    // Blob-like on purpose, but intentionally minimal: current consumers need
    // metadata plus slice().arrayBuffer()/text(), not a real Blob instance.
    return {
        name,
        size,
        lastModified,
        type,
        localPath: filePath,
        localUrl,
        __omvLocalHttpFile: true,
        slice(start = 0, end = size, sliceType = '') {
            const range = normalizeBlobSliceRange(size, start, end);
            return {
                size: range.size,
                type: sliceType || type,
                arrayBuffer: () => readRange(range.start, range.end),
                text: async () => new TextDecoder('utf-8').decode(await readRange(range.start, range.end)),
            };
        },
        arrayBuffer: () => readRange(0, size),
    };
};

proto._readLocalResultPath = async function(filePath, { signal = null } = {}) {
    const desktopStat = globalThis.omvDesktop?.statFile;
    if (
        this.capabilities?.isDesktop
        && this._isDesktopStreamablePath(filePath)
        && typeof desktopStat === 'function'
    ) {
        try {
            const result = await desktopStat({ path: filePath });
            if (result?.ok === false) {
                const err = new Error(result.message || i18n.t('errorLoading'));
                err.name = result.name || 'Error';
                err.code = result.code || '';
                throw err;
            }
            return this._createDesktopLocalHttpFile(filePath, result);
        } catch (err) {
            const wrapped = new Error(err?.message || i18n.t('errorLoading'));
            wrapped.name = err?.name === 'Error' ? 'NotReadableError' : (err?.name || 'NotReadableError');
            wrapped.code = err?.code || '';
            throw wrapped;
        }
    }

    // netCDF, GRIB and the CDS ZIP on the desktop: fetched from the local
    // server as a Blob, which the browser keeps on disk past its memory
    // budget, instead of through IPC into one buffer. A gridded file is then
    // read by parts from that Blob, so a multi-GB ERA5 month opens without the
    // full-load question; a series file still gets the question, from
    // loadFile, before it is read whole.
    if (this.capabilities?.isDesktop && this._isDesktopFetchedByPartsExtension(this._fileExtension(filePath))) {
        try {
            const origin = globalThis.location?.origin || '';
            const response = await fetch(`${origin}${LOCAL_API_BASE}/file?path=${encodeURIComponent(filePath)}`, { cache: 'no-store', signal });
            if (response.ok) {
                const blob = await response.blob();
                const name = String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'dataset.nc';
                const lastModified = Number(response.headers.get('x-omv-last-modified')) || Date.now();
                const type = this._isPypsaNetcdfExtension(this._fileExtension(filePath)) ? 'application/x-netcdf' : 'application/octet-stream';
                return new File([blob], name, { lastModified, type });
            }
        } catch (err) {
            // Cancelled, not failed: no second read through IPC.
            if (signal?.aborted) throw err;
            console.warn('[netcdf] local fetch failed, reading through IPC instead:', err?.message || err);
        }
    }

    const desktopReader = globalThis.omvDesktop?.readFile;
    if (this.capabilities?.isDesktop && typeof desktopReader === 'function') {
        try {
            if (typeof desktopStat === 'function') {
                const statResult = await desktopStat({ path: filePath });
                if (statResult?.ok === false) {
                    const err = new Error(statResult.message || i18n.t('errorLoading'));
                    err.name = statResult.name || 'Error';
                    err.code = statResult.code || '';
                    throw err;
                }
                // Ask BEFORE pulling the bytes in. loadFile warns too, but by
                // then the whole file is already in memory — which on the file
                // sizes this warning exists for is the crash we are trying to
                // avoid. The answer is memoized, so only one of the two asks.
                const overLimit = this._checkFullLoadLimit(statResult, this._fileExtension(filePath));
                if (overLimit && !(await this._confirmOversizedFile(overLimit, statResult))) {
                    const err = new Error('File load cancelled');
                    err.name = 'AbortError';
                    throw err;
                }
            }
            const result = await desktopReader({ path: filePath });
            if (result?.ok === false) {
                const err = new Error(result.message || i18n.t('errorLoading'));
                err.name = result.name || 'Error';
                err.code = result.code || '';
                throw err;
            }
            const bytes = result?.bytes;
            if (!bytes) throw new Error(i18n.t('errorLoading'));
            const name = result.name || String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'results.csv';
            return new File([bytes], name, {
                lastModified: Number(result.lastModified) || Date.now(),
                type: result.type || 'application/octet-stream',
            });
        } catch (err) {
            const wrapped = new Error(err?.message || i18n.t('errorLoading'));
            wrapped.name = err?.name === 'Error' ? 'NotReadableError' : (err?.name || 'NotReadableError');
            wrapped.code = err?.code || '';
            throw wrapped;
        }
    }

    const localUrl = `${LOCAL_API_BASE}/file?path=${encodeURIComponent(filePath)}`;
    const extension = this._fileExtension(filePath);
    const name = String(filePath).split(/[\\/]/).filter(Boolean).pop() || 'results.csv';
    if (this._isPypsaNetcdfExtension(extension) || this._isPickleExtension(extension) || this._isExcelExtension(extension)) {
        let headResponse = null;
        try {
            headResponse = await fetch(localUrl, { method: 'HEAD', cache: 'no-store' });
        } catch (_) {
            headResponse = null;
        }
        if (headResponse?.ok) {
            const size = Number(headResponse.headers.get('content-length') || 0);
            const statLike = { name, size };
            // Same reason as the desktop reader above: the fetch that follows
            // materializes the whole file, so the question has to come first.
            const overLimit = this._checkFullLoadLimit(statLike, extension);
            if (overLimit && !(await this._confirmOversizedFile(overLimit, statLike))) {
                const err = new Error('File load cancelled');
                err.name = 'AbortError';
                throw err;
            }
        }
    }

    const response = await fetch(localUrl, { cache: 'no-store' });
    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(detail || i18n.t('errorLoading'));
    }
    const blob = await response.blob();
    const lastModified = Number(response.headers.get('x-omv-last-modified')) || Date.now();
    return new File([blob], name, { lastModified, type: response.headers.get('content-type') || 'application/octet-stream' });
};
// Opens files of this computer by path (the desktop): the Open dialog's
// choice, or the AI assistant's open_file. Resolves to what loadFiles
// loaded, or null when the copy was cancelled.
proto._openLocalPaths = async function(paths) {
    const picked = [];
    // netCDF, GRIB and the CDS ZIP are copied whole from the local
    // server before anything else (_readLocalResultPath), which on a
    // large file is the longest wait of the open: the overlay goes up
    // for it, and Cancel or Escape stops the copy where it is.
    const copyToken = createLoadToken();
    try {
        for (const [index, localPath] of paths.entries()) {
            if (copyToken.cancelled) return null;
            if (this._isDesktopFetchedByPartsExtension(this._fileExtension(localPath))) {
                this._showFileLoadingOverlay(paths.length, copyToken);
                this._updateFileLoadingOverlay(index + 1, paths.length, String(localPath).split(/[\\/]/).filter(Boolean).pop() || '');
                await this._waitForNextPaint();
            }
            const file = await this._readLocalResultPath(localPath, { signal: copyToken.signal });
            picked.push({ file, fileHandle: null, localPath });
        }
    } catch (err) {
        if (copyToken.cancelled) return null;
        throw err;
    } finally {
        // Down before loadFiles: a sheet or variable picker it may
        // open first would otherwise share Escape with this overlay.
        this._hideFileLoadingOverlay();
    }
    return this.loadFiles(picked);
};

proto._openResultFilesFromUser = async function() {
    const desktopPicker = globalThis.omvDesktop?.selectFilePaths;
    if (this.capabilities?.isDesktop && typeof desktopPicker === 'function') {
        try {
            const paths = await desktopPicker({ title: 'Select result files' });
            if (!paths?.length) return;
            await this._openLocalPaths(paths);
            return;
        } catch (err) {
            this._hideFileLoadingOverlay();
            console.warn('Desktop file picker failed; using browser file picker fallback.', err);
        }
    }

    if (this._canUseFileSystemPicker()) {
        try {
            const picked = await this._pickResultFilesWithHandles({ multiple: true });
            await this.loadFiles(picked);
            return;
        } catch (err) {
            if (err?.name === 'AbortError') return;
            console.warn('File System Access picker failed; using file input fallback.', err);
        }
    }

    document.getElementById('file-input').click();
};

proto._getDroppedResultFiles = async function(dataTransfer) {
    const picked = [];
    const items = Array.from(dataTransfer?.items || []);
    const canReadDroppedHandles = items.some(item => (
        item.kind === 'file' && typeof item.getAsFileSystemHandle === 'function'
    ));

    if (canReadDroppedHandles) {
        for (const item of items) {
            if (item.kind !== 'file' || typeof item.getAsFileSystemHandle !== 'function') continue;
            try {
                const fileHandle = await item.getAsFileSystemHandle();
                if (fileHandle?.kind !== 'file') continue;
                const file = await this._getFileHandleSnapshot(fileHandle);
                picked.push({ file, fileHandle });
            } catch (err) {
                console.warn('Could not read dropped file handle.', err);
            }
        }

        if (picked.length) return picked;
    }

    return Array.from(dataTransfer?.files || [])
        .map(file => ({ file, fileHandle: null }));
};

proto._fileExtension = function(filename) {
    const match = String(filename || '').toLowerCase().match(/\.[^.]+$/);
    return match ? match[0] : '';
};

proto._fileBaseName = function(filename) {
    return String(filename || 'results').replace(/\.[^.]+$/i, '');
};

proto._fileDisplayName = function(entry) {
    return `${entry?.name || ''}${entry?.extension ?? '.mat'}`;
};

/**
 * What hovering a file in the list says.
 *
 * The name alone repeated what was already on screen. Two files called
 * results.csv from different folders were indistinguishable, and the size —
 * the thing that decides whether a file opens whole or in memory-saving mode —
 * was nowhere in the list at all.
 *
 * The full path is only known when the desktop version opened the file. A
 * browser is never told where a file came from — if it were, any web page
 * could read your folder layout by asking for one file — so claiming a path
 * there would be inventing it.
 *
 * The one thing a browser does hand over is a path RELATIVE to a folder the
 * user picked as a whole, and only for that kind of selection. It is shown
 * when it is there, which is better than a name repeated twice.
 */
proto._fileEntryTooltip = function(entry) {
    const name = this._fileDisplayName(entry);
    const size = Number(entry?.file?.size);
    const lines = [Number.isFinite(size) && size > 0
        ? `${name} (${this._formatBytes(size)})`
        : name];
    const path = String(entry?.localPath || entry?.file?.webkitRelativePath || '').trim();
    if (path && path !== name) lines.push(path);
    // Where a loaded file shows its size and path, a built one has neither — an
    // absence the reader has no way to notice. Name it.
    if (this._isInMemoryFile(entry)) lines.push(i18n.t('fileInMemoryTooltip'));
    return lines.join('\n');
};

proto._parseResultBuffer = async function(filename, buffer, file = null, options = {}) {
    const extension = this._fileExtension(filename);
    if (extension === '.parquet') return this._parseParquetResult(filename, file, options);
    if (this._isPypsaNetcdfExtension(extension)) return this._parsePypsaNetcdfResultBuffer(filename, buffer, options, file);
    if (this._isPickleExtension(extension)) return this._parsePickleResultBuffer(filename, buffer, options);
    if (this._isExcelExtension(extension)) return this._parseExcelResultBuffer(filename, buffer, options);
    if (isAudioExtension(extension)) return this._parseAudioResultBuffer(filename, buffer, options);
    if (extension === '.mat') {
        // No bytes: a result open in memory-saving mode, being reloaded. It is
        // read by parts again; if it no longer opens that way, whole.
        if (!buffer && file) {
            const lazyMat = await this._openLazyMat(file, options);
            if (lazyMat) return lazyMat;
            buffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
        }
        return this._parseMatlabResultBuffer(filename, buffer, options);
    }
    if (isMicroCapExtension(extension)) return this._parseMicroCapResultBuffer(filename, buffer, options);
    // Micro-Cap output renamed to a text extension: when the bytes are here
    // (loadFile sniffs the head of streamable text files and reads them whole
    // on a match), route by content before the CSV path claims them.
    if (buffer && mayBeTextTable(extension) && this._looksLikeMicroCapBuffer(buffer)) {
        return this._parseMicroCapResultBuffer(filename, buffer, options);
    }
    // Routed by extension, not by sniffing the bytes: a known text file may
    // have been left unread on purpose (see _canParseFromFile) so DuckDB can
    // stream it, and there would be no buffer here to sniff.
    if (isTextTableExtension(extension)) return this._parseCsvResultBuffer(filename, buffer, file, options);
    if (this._looksLikePickleBuffer(buffer)) throw new Error(i18n.t('pickleLooksLikeUnsupportedExtension'));
    if (this._looksLikeTextBuffer(buffer)) return this._parseCsvResultBuffer(filename, buffer, file, options);
    throw new Error(i18n.t('invalidFile'));
};

// ─── A simulation result in memory-saving mode ──────────────────────────────
//
// An OpenModelica / Dymola result (.mat, MAT v4 trajectory) larger than the
// MAT full-load limit is not held in memory: its time steps are read a block
// at a time (parsers/mat-v4-stream.js) and copied into the engine
// (data/columnar-ingest.js), and it opens as any file in memory-saving mode.
// Other MAT files (MATLAB's own, issue #396) are still loaded whole.

// The reader for a file that opens that way, or null: under the limit, no
// engine, or not a trajectory this reader takes.
proto._lazyMatReader = async function(file) {
    if (!file || typeof file.slice !== 'function') return null;
    if (!this._checkFullLoadLimit(file, '.mat')) return null;
    if (!this._canUseDuckDb()) return null;
    // Asked twice for one file (before the batch, and when it is loaded): the
    // headers are read once.
    this._lazyMatReaders ||= new WeakMap();
    if (!this._lazyMatReaders.has(file)) {
        this._lazyMatReaders.set(file, (async () => {
            try {
                const { openMatV4Trajectory } = await import('../../parsers/mat-v4-stream.js');
                return await openMatV4Trajectory(file, { parser: this.parser });
            } catch (err) {
                // A file this reader cannot make sense of (cut short, say) is
                // left to the in-memory path, which reports what is wrong with it.
                console.warn('[mat] not read by parts:', err?.message || err);
                return null;
            }
        })());
    }
    return this._lazyMatReaders.get(file);
};

// Whether a loaded file is one that was copied into the engine to open in
// memory-saving mode — a MAT v4 trajectory, a netCDF — rather than one the
// engine reads where it lies (a CSV, a Parquet). On a reload its File is read
// again by parts, not as a buffer.
proto._isLazyIngestedFile = function(fileId) {
    const data = this.plotManager?.files?.get(fileId)?.data;
    return !!data?._duckdb && !!data?.metadata?.ingest?.format;
};

proto._openLazyMat = async function(file, options = {}) {
    const reader = await this._lazyMatReader(file);
    if (!reader) return null;
    return this._openLazyColumnar(file, reader, { ...options, kind: 'mat' });
};

// A columnar reader copied into the engine and adopted as a memory-saving
// (lazy) dataset: a MAT v4 trajectory read on this thread, a netCDF read by a
// worker. Null when there is no room, the engine failed on the way, or the
// load was cancelled — and then the file can still be loaded whole, if the
// user says so.
proto._openLazyColumnar = async function(file, reader, options = {}) {
    const kind = options.kind || 'file';
    const signal = options.loadToken?.signal || options.signal || null;
    try {
        const source = await this._getDuckDbSource();
        await source.init();
        await source.refreshDiskBudget?.();
        // No room for the copy: said by the question the in-memory path asks.
        const needed = source.sinkBytesFor(reader.rows, reader.columns);
        if (needed > source.sinkBudget().available) {
            console.warn(`[${kind}] no room to open in memory-saving mode:`, file?.name);
            return null;
        }
        const { ingestColumnarReader } = await import('../../data/columnar-ingest.js');
        let shown = -1;
        const data = await ingestColumnarReader(source, reader, {
            signal,
            parser: this.parser,
            onProgress: (done, total) => {
                const percent = total > 0 ? Math.floor((100 * done) / total) : 100;
                if (percent === shown) return;
                shown = percent;
                this._updateFileLoadingOverlayProgress(i18n.t('lazyIngestCopying').replace('{percent}', String(percent)));
            },
        });
        this._updateFileLoadingOverlayProgress('');
        return data;
    } catch (err) {
        this._updateFileLoadingOverlayProgress('');
        if (err?.name === 'AbortError' || signal?.aborted) return null;
        console.warn(`[${kind}] could not open in memory-saving mode:`, err?.message || err);
        return null;
    }
};

// ─── A netCDF in memory-saving mode ─────────────────────────────────────────
//
// When a netCDF's series would not fit in memory, they are copied into the
// engine a block at a time instead and the file opens as a lazy dataset —
// every analysis, data tool and export then reads every row of it. The file
// itself is read in the parse worker, which is the only place it can be read
// by parts (src/data/netcdf-columns-client.js).
//
// Called where that limit is found (_parseNetcdfFileByParts), because a netCDF
// is judged by what its series would load and not by the size of the file.
// Null means "open it the way it was always opened": no engine, no worker, a
// file this reader does not take (a PyPSA network, a variable that cannot be
// sliced), or no room in the engine for the copy.
proto._openLazyNetcdf = async function(filename, file, options = {}) {
    if (!file || typeof file.slice !== 'function') return null;
    if (!this._canUseDuckDb()) return null;
    const pool = getParsePool();
    if (!pool) return null;
    this._lazyColumnarSeq = (this._lazyColumnarSeq || 0) + 1;
    const id = `netcdf_${this._lazyColumnarSeq}`;
    const request = (op, payload) => pool.run(op, payload);
    let description = null;
    try {
        description = await request('netcdf-columns:open', { id, file, filename });
    } catch (err) {
        // A file the reader cannot make sense of is left to the in-memory
        // path, which reports what is wrong with it.
        console.warn('[netcdf] not read by parts into the engine:', err?.message || err);
        return null;
    }
    if (!description) return null;
    try {
        const { netcdfColumnarReader } = await import('../../data/netcdf-columns-client.js');
        return await this._openLazyColumnar(file, netcdfColumnarReader(description, { id, request }), {
            ...options,
            kind: 'netcdf',
        });
    } finally {
        // The reader holds the file open in the worker: closed whether the
        // copy finished, failed or was cancelled.
        try {
            await request('netcdf-columns:close', { id });
        } catch (_) { /* the worker is gone, and with it the reader */ }
    }
};

// A line under the loading overlay's file name, for work that has a measure.
proto._updateFileLoadingOverlayProgress = function(text = '') {
    if (this._fileLoadingToken?.cancelled) return;
    const hint = document.getElementById('file-loading-hint');
    if (!hint) return;
    let line = document.getElementById('file-loading-progress');
    if (!text) {
        line?.remove();
        return;
    }
    if (!line) {
        line = document.createElement('div');
        line.className = 'example-loading-hint';
        line.id = 'file-loading-progress';
        hint.after(line);
    }
    line.textContent = text;
};

proto._matlabEagerLimitBytes = function() {
    const fallback = this.capabilities?.isDesktop
        ? MATLAB_MAT_DESKTOP_EAGER_LIMIT_BYTES
        : MATLAB_MAT_WEB_EAGER_LIMIT_BYTES;
    return this._optionalLimitBytes('matlabFullLoadMb', fallback);
};

proto._parseMatlabResultBuffer = async function(filename, buffer, options = {}) {
    const inspection = options.matInspection || null;
    const selection = options.matSelection || null;
    const workerBuffer = detachedCopy(buffer);
    return parseOffThread(
        'parse:mat',
        { filename, buffer: workerBuffer, inspection, selection },
        [workerBuffer],
        async () => {
            const Parser = await loadMatlabMatFileClass();
            const parser = new Parser(this.parser);
            return parser.parse(buffer, filename, { inspection, selection });
        },
    );
};

proto._parseMicroCapResultBuffer = async function(filename, buffer, _options = {}) {
    const workerBuffer = detachedCopy(buffer);
    return parseOffThread(
        'parse:microcap',
        { filename, buffer: workerBuffer },
        [workerBuffer],
        async () => {
            const Parser = await loadMicroCapParserClass();
            const parser = new Parser(this.parser);
            return parser.parse(buffer, filename);
        },
    );
};

proto._parsePypsaNetcdfResultBuffer = async function(filename, buffer, options = {}, file = null) {
    if (!buffer && file && this._canParseNetcdfByParts(file)) {
        try {
            return await this._parseNetcdfFileByParts(filename, file, options);
        } catch (err) {
            // The browser refused the worker after all (a portable page on
            // file:// where Blob workers are blocked): read the file whole.
            if (!err?.workerUnavailable) throw err;
            buffer = await file.arrayBuffer();
        }
    }
    // The reader enforces a ceiling of its own, so both "the user chose to
    // proceed" and "there is no limit" have to reach it — see readerFileCeiling
    // for why neither can travel as the number the app holds.
    const maxFileBytes = readerFileCeiling(this._pypsaNetcdfEagerLimitBytes(), options);
    const workerBuffer = detachedCopy(buffer);
    try {
        return await this._parseNetcdfOffThread(filename, buffer, workerBuffer, maxFileBytes);
    } catch (err) {
        // What the file turned out to be (ZIP, GRIB, an error page...), said in
        // the user's language with what to do about it.
        if (err?.containerKind && typeof this._griddedContainerMessage === 'function') {
            throw new Error(this._griddedContainerMessage(err.containerKind, filename));
        }
        throw err;
    }
};

// The worker reads the File by parts and first works out what its series
// would hold. Above the limit it says so before reading any, and the question
// is the one asked of every format over its limit, about that size; a yes
// reads the file again, unbounded.
proto._parseNetcdfFileByParts = async function(filename, file, options = {}) {
    const run = maxLoadBytes => getParsePool().run('parse:netcdf', { filename, file, maxLoadBytes });
    try {
        try {
            return await run(readerFileCeiling(this._pypsaNetcdfEagerLimitBytes(), options));
        } catch (err) {
            if (err?.code !== 'NETCDF_OVER_LIMIT') throw err;
            // Its series do not fit in memory. They do fit in the engine: the
            // file opens in memory-saving mode and every analysis, data tool
            // and export reads every row of it. The question below is only for
            // when that cannot be done — no engine, a file this reader does
            // not take, no room for the copy — and then it is the question
            // every format over its limit asks.
            const lazy = await this._openLazyNetcdf(filename, file, options);
            if (lazy) return lazy;
            const verdict = checkLoadedNetcdfLimit(filename, err.loadedBytes, err.limitBytes);
            if (!verdict || !(await this._confirmOversizedFile(verdict, { name: filename, size: verdict.sizeBytes }))) {
                const cancelled = new Error('netCDF load cancelled');
                cancelled.name = 'AbortError';
                throw cancelled;
            }
            return await run(Infinity);
        }
    } catch (err) {
        if (err?.containerKind && typeof this._griddedContainerMessage === 'function') {
            throw new Error(this._griddedContainerMessage(err.containerKind, filename));
        }
        throw err;
    }
};

proto._parseNetcdfOffThread = function(filename, buffer, workerBuffer, maxFileBytes) {
    return parseOffThread(
        'parse:netcdf',
        { filename, buffer: workerBuffer, maxFileBytes },
        [workerBuffer],
        async () => {
            const Parser = await loadPypsaNetcdfParserClass();
            const parser = new Parser(this.parser);
            return parser.parse(buffer, filename, { maxFileBytes });
        },
    );
};

// Spreadsheets are not parsed directly: the selected sheet is serialized to
// deterministic CSV text and fed to the CSV pipeline, so header/time
// detection, profiles and the parsing-preview dialog all apply unchanged.
proto._parseExcelResultBuffer = async function(filename, buffer, options = {}) {
    // Decoding the workbook and serializing the sheet is the expensive half, so
    // both happen in the worker. The sheet-picker step usually did the work
    // already — it has to decode to know what the sheets are — and hands the
    // serialized sheet over rather than making this decode the same workbook a
    // second time.
    const ready = options.excelCsvBuffer;
    const converted = ready ? null : await this._convertExcelBufferToCsv(buffer, options.excelSheetName || null);

    let csvBuffer;
    let sheetName;
    let sheetNames;
    if (converted) {
        ({ csvBuffer, sheetName, sheetNames } = converted);
    } else {
        csvBuffer = ready;
        sheetName = options.excelSheetName || '';
        sheetNames = options.excelSheetNames || (sheetName ? [sheetName] : []);
    }
    if (!sheetName) {
        throw new Error(i18n.t('excelNoDataSheets').replace('{file}', filename));
    }
    // file = null on purpose: it keeps the converted buffer out of the DuckDB
    // lazy path and the Parquet hints, while still using the parser worker.
    const data = await this._parseCsvResultBuffer(filename, csvBuffer, null, {
        csvProfile: options.csvProfile || null,
    });
    data.metadata.excel = { sheetName, sheetNames };
    // Non-enumerable so it never leaks into session snapshots; the caller
    // moves it onto the file entry via _adoptExcelCsvCache.
    Object.defineProperty(data, '_excelCsvBuffer', {
        value: csvBuffer,
        configurable: true,
        writable: true,
        enumerable: false,
    });
    return data;
};

// Re-derives the CSV view of an Excel-origin entry (adjust-parsing, session
// profile restore). Any caller that re-parses an entry with entry.excel set
// must go through this instead of feeding raw workbook bytes to the CSV path.
// The converted CSV is cached on the entry: decoding a large workbook takes
// tens of seconds of blocked main thread, so it must happen at most once per
// workbook version (the cache is keyed on the raw-buffer identity + sheet).
proto._convertExcelEntryToCsvBuffer = async function(entry, { sheetName = null } = {}) {
    const preferredName = sheetName || entry.excel?.sheetName || null;
    const rawBuffer = entry.buffer || await this._readLatestBuffer(entry);
    if (this._hasExcelCsvCache(entry, rawBuffer, preferredName)) {
        return {
            csvBuffer: entry.excelCsvBuffer,
            rawBuffer,
            sheetName: entry.excelCsvSheetName,
            sheetNames: entry.excel?.sheetNames || null,
        };
    }
    const converted = await this._convertExcelBufferToCsv(rawBuffer, preferredName);
    if (!converted?.sheetName) {
        throw new Error(i18n.t('excelNoDataSheets').replace('{file}', this._fileDisplayName(entry)));
    }
    entry.excelCsvBuffer = converted.csvBuffer;
    entry.excelCsvSheetName = converted.sheetName;
    entry.excelCsvSourceBuffer = rawBuffer;
    return {
        csvBuffer: converted.csvBuffer,
        rawBuffer,
        sheetName: converted.sheetName,
        sheetNames: converted.sheetNames,
    };
};

proto._hasExcelCsvCache = function(entry, rawBuffer = entry?.buffer, preferredName = entry?.excel?.sheetName || null) {
    return !!(entry?.excelCsvBuffer
        && entry.excelCsvSourceBuffer === rawBuffer
        && (!preferredName || entry.excelCsvSheetName === preferredName));
};

// Workbook bytes -> { csvBuffer, sheetName, sheetNames }, off-thread when a
// worker is available. Returns null only when the workbook has no usable sheet.
proto._convertExcelBufferToCsv = async function(buffer, preferredSheet = null) {
    const workerBuffer = detachedCopy(buffer);
    const converted = await parseOffThread(
        'parse:excelToCsv',
        { buffer: workerBuffer, preferredSheet },
        [workerBuffer],
        async () => {
            const excel = await loadExcelWorkbookModule();
            const workbook = excel.readWorkbook(await excel.loadXlsxModule(), buffer);
            const unreadable = excel.unreadableSheetNames(workbook);
            const resolved = resolveExcelSheetName(excel, workbook, preferredSheet);
            const sheetName = resolved && !unreadable.includes(resolved) ? resolved : '';
            return {
                csvBuffer: sheetName ? excel.csvTextToBuffer(excel.sheetToCsvText(workbook, sheetName)) : null,
                sheetName,
                sheets: excel.listSheets(workbook),
                unreadable,
                sheetNames: excel.listSheets(workbook).map(sheet => sheet.name),
            };
        },
    );
    return converted?.sheetName ? converted : { ...converted, sheetName: '' };
};

// _parseExcelResultBuffer stashes the converted CSV on the parsed data so
// callers that own a file entry can adopt it into the entry-level cache.
proto._adoptExcelCsvCache = function(entry, data) {
    if (!entry || !data?._excelCsvBuffer) return;
    entry.excelCsvBuffer = data._excelCsvBuffer;
    entry.excelCsvSheetName = data.metadata?.excel?.sheetName || null;
    entry.excelCsvSourceBuffer = entry.buffer || null;
    delete data._excelCsvBuffer;
};

proto._parsePickleResultBuffer = async function(filename, buffer, options = {}) {
    // Same as _parsePypsaNetcdfResultBuffer: the reader enforces the same
    // ceiling, so the app's answer has to reach it in the reader's own terms.
    const maxFileBytes = readerFileCeiling(this._pickleEagerLimitBytes(), options);
    const workerBuffer = detachedCopy(buffer);
    try {
        return await parseOffThread(
            'parse:pickle',
            { filename, buffer: workerBuffer, maxFileBytes },
            [workerBuffer],
            async () => {
                const Parser = await loadPickleParserClass();
                const parser = new Parser(this.parser);
                return parser.parse(buffer, filename, { maxFileBytes });
            },
        );
    } catch (err) {
        if (err?.code === 'PICKLE_COMPRESSED_UNSUPPORTED') {
            throw new Error(i18n.t('pickleCompressedUnsupported')
                .replace('{format}', err.format || 'unknown'));
        }
        if (err?.code === 'PICKLE_UNSUPPORTED_OBJECT') {
            throw new Error(i18n.t('pickleUnsupportedObject')
                .replace('{type}', err.type || err.message || 'unknown'));
        }
        throw err;
    }
};

proto._audioDecodedLimitBytes = function() {
    const fallback = this.capabilities?.isDesktop
        ? AUDIO_DESKTOP_DECODED_LIMIT_BYTES
        : AUDIO_WEB_DECODED_LIMIT_BYTES;
    return this._optionalLimitBytes('audioFullLoadMb', fallback);
};

// A recording, read as one signal per channel on a time axis in seconds.
//
// The only format the app decodes on the main thread. Web Audio does not exist
// inside a Worker, and shipping our own MP3/AAC/Opus decoders to get around
// that would add megabytes to duplicate what every browser already has. The
// expensive part — the codec — runs on the browser's own thread anyway; what is
// left here is a copy loop.
//
// Decoding and building the columns are two steps because the question in
// between can only be asked there. A 4 MB voice memo can decode into 300 MB of
// samples, so the size that matters is known only once the audio exists and
// before it is copied into Float64 columns. That is also why audio does not go
// through _checkFullLoadLimit, which reads the file size before the file is
// read at all.
proto._parseAudioResultBuffer = async function(filename, buffer, options = {}) {
    const { decode, AudioParser } = await loadAudioModules();

    let decoded;
    try {
        decoded = await decode.decodeAudioFile(buffer);
    } catch (err) {
        throw translateAudioError(err, filename);
    }

    if (!options.allowOversized) {
        const verdict = checkDecodedAudioLimit(
            filename,
            decodedAudioBytes(decoded.frames, decoded.channels.length),
            this._audioDecodedLimitBytes(),
        );
        if (verdict && !(await this._confirmOversizedFile(verdict, { name: filename, size: verdict.sizeBytes }))) {
            const cancelled = new Error('Audio load cancelled');
            cancelled.name = 'AbortError';
            throw cancelled;
        }
    }

    const parser = new AudioParser(this.parser);
    try {
        return parser.parse(decoded, filename);
    } catch (err) {
        throw translateAudioError(err, filename);
    }
};

// The decoder reports what went wrong by code; this turns the ones we can
// explain into advice. Anything else keeps its own message, which is more
// honest than inventing a reason.
function translateAudioError(err, filename) {
    const replace = (key, extra = {}) => {
        let text = i18n.t(key);
        for (const [name, value] of Object.entries({ file: filename, ...extra })) {
            text = text.split(`{${name}}`).join(String(value));
        }
        const translated = new Error(text);
        translated.code = err?.code || '';
        return translated;
    };
    switch (err?.code) {
        case 'AUDIO_UNRECOGNIZED': return replace('audioUnrecognized');
        case 'AUDIO_CODEC_UNAVAILABLE': return replace('audioCodecUnavailable', { format: err.format || 'unknown' });
        case 'AUDIO_NO_AUDIO_TRACK': return replace('audioNoAudioTrack');
        case 'AUDIO_NO_DECODER': return replace('audioNoDecoder');
        case 'AUDIO_EMPTY': return replace('audioEmpty');
        case 'AUDIO_DECODE_FAILED': return replace('audioDecodeFailed', { format: err.format || 'audio' });
        default: return err;
    }
}

// Files bigger than this threshold (bytes) trigger DuckDB lazy mode: the
// in-memory copy holds a downsampled overview, and zoom queries hit DuckDB.
const DUCKDB_LAZY_THRESHOLD_BYTES = 300 * 1024 * 1024;
const PARQUET_LAZY_THRESHOLD_BYTES = 100 * 1024 * 1024;
// CSV files larger than this should ideally be pre-converted to Parquet
// (`node bench/csv-to-parquet.mjs file.csv`) — the WASM heap ceiling makes
// the raw CSV path risky above this size.
const PARQUET_HINT_THRESHOLD_BYTES = 500 * 1024 * 1024;
// Above this size the legacy JS parser is unsafe: it decodes the whole file
// into one string and can OOM the browser tab before throwing cleanly.
const LEGACY_CSV_FALLBACK_MAX_BYTES = 450 * 1024 * 1024;
const CSV_PREVIEW_SEGMENT_BYTES = 2 * 1024 * 1024;
const MB_BYTES = 1024 * 1024;

proto._advancedSettingMb = function(key, fallbackMb) {
    const raw = Number(this.advancedSettings?.[key]);
    return Number.isFinite(raw) && raw > 0 ? raw : fallbackMb;
};

proto._advancedSettingBytes = function(key, fallbackBytes) {
    const fallbackMb = fallbackBytes / MB_BYTES;
    return Math.round(this._advancedSettingMb(key, fallbackMb) * MB_BYTES);
};

// A limit the user may switch off. Zero in Settings means "no limit", which
// _advancedSettingBytes cannot say: it reads zero as "unset" and hands back the
// runtime default, so the limit came straight back the moment someone tried
// to turn it off. Every size limit resolves through here. For the formats
// that warn, zero means never ask; for CSV and Parquet, which switch modes at
// their limit, it means load whole whatever the size (_loadWholeOrLazy).
proto._optionalLimitBytes = function(key, fallbackBytes) {
    if (this.advancedSettings?.[key] === 0) return 0;
    return this._advancedSettingBytes(key, fallbackBytes);
};

proto._csvFullLoadLimitBytes = function() {
    return this._optionalLimitBytes('csvFullLoadMb', DUCKDB_LAZY_THRESHOLD_BYTES);
};

proto._parquetFullLoadLimitBytes = function() {
    return this._optionalLimitBytes('parquetFullLoadMb', PARQUET_LAZY_THRESHOLD_BYTES);
};

// Whole below the limit, memory-saving mode at or above it, and whole at any
// size when the limit is 0. A whole load that runs out of memory is retried in
// memory-saving mode instead of failing: at 0 that is what "whole while it
// fits" means, and under any limit it rescues a file this machine cannot hold
// after all. Anything else that goes wrong is not a question of size and is
// thrown as it came.
//
// `parse(lazy)` runs one attempt. The retry marks the result, so the notice
// can say why this file is in memory-saving mode.
proto._loadWholeOrLazy = async function(parse, { size = 0, limitBytes = 0 } = {}) {
    if (limitBytes > 0 && size >= limitBytes) return parse(true);
    try {
        return await parse(false);
    } catch (err) {
        if (!isMemoryError(err)) throw err;
        console.warn('[duckdb] the whole file did not fit in memory; opening it in memory-saving mode:', err?.message || err);
        const data = await parse(true);
        if (data?.metadata) data.metadata.lazyReason = 'memory';
        return data;
    }
};

function isMemoryError(err) {
    const key = describeLoadError(err).key;
    return key === 'loadErrorQueryEngineMemory' || key === 'loadErrorOutOfMemory';
}

proto._csvCompactHintBytes = function() {
    return this._advancedSettingBytes('csvCompactHintMb', PARQUET_HINT_THRESHOLD_BYTES);
};

// Can this file be handed to the reader as a file, instead of being read into
// an ArrayBuffer first?
//
// This gated on `.csv` alone, so every other text file was fully buffered
// before parsing: a 600 MB `.txt` reserved 600 MB of memory before DuckDB —
// which can stream it — ever saw it. That undid most of the benefit of the
// memory-saving path for exactly the files that need it.
//
// KNOWN text extensions only, deliberately. An unrecognised extension still
// has to be read so _parseResultBuffer can sniff its bytes and decide what it
// is; skipping the read would leave nothing to sniff.
proto._canParseFromFile = function(file, extension = this._fileExtension(file?.name || '')) {
    if (this._canParseNetcdfByParts(file, extension)) return true;
    return !!file
        && (isTextTableExtension(extension) || extension === '.parquet')
        && this._canUseDuckDb();
};

// A netCDF file of series (stations, PyPSA) goes to the parse worker as the
// File itself and is read there by parts, never copied whole: its size no
// longer matters, only the series it loads (see _parsePypsaNetcdfResultBuffer).
proto._canParseNetcdfByParts = function(file, extension = this._fileExtension(file?.name || '')) {
    return !!file && this._isPypsaNetcdfExtension(extension) && canUseWorkers('parse');
};

proto._fileFingerprint = function(file) {
    if (!file) return '';
    return [
        'file',
        file.name || '',
        file.size ?? '',
        file.lastModified ?? '',
        file.type || '',
    ].join(':');
};

proto._readFileSampleBuffer = async function(file, bytes = 1024 * 1024) {
    if (!file) return null;
    const blob = typeof file.slice === 'function' ? file.slice(0, bytes) : file;
    return blob.arrayBuffer ? blob.arrayBuffer() : this._readAsArrayBuffer(blob);
};

proto._looksLikeMicroCapBuffer = function(buffer) {
    if (!buffer) return false;
    const bytes = buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer, 0, Math.min(buffer.byteLength, MICROCAP_SNIFF_BYTES))
        : new Uint8Array(buffer.buffer || buffer, buffer.byteOffset || 0, Math.min(buffer.byteLength ?? 0, MICROCAP_SNIFF_BYTES));
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return looksLikeMicroCapText(head);
};

proto._fileHeadLooksLikeMicroCap = async function(file) {
    try {
        const head = await this._readFileSampleBuffer(file, MICROCAP_SNIFF_BYTES);
        return this._looksLikeMicroCapBuffer(head);
    } catch {
        return false;
    }
};

proto._readCsvPreviewSegment = async function(file, region = 'start', bytes = CSV_PREVIEW_SEGMENT_BYTES) {
    if (!file) return null;
    const requestedBytes = Math.max(64 * 1024, Number(bytes) || CSV_PREVIEW_SEGMENT_BYTES);
    const totalSize = Math.max(0, Number(file.size || 0));
    const cappedBytes = totalSize > 0 ? Math.min(requestedBytes, totalSize) : requestedBytes;
    let offset = 0;
    if (region === 'middle' && totalSize > cappedBytes) {
        offset = Math.max(0, Math.floor((totalSize - cappedBytes) / 2));
    } else if (region === 'end' && totalSize > cappedBytes) {
        offset = Math.max(0, totalSize - cappedBytes);
    }
    const end = totalSize > 0 ? Math.min(totalSize, offset + cappedBytes) : undefined;
    const blob = typeof file.slice === 'function' ? file.slice(offset, end) : file;
    const buffer = blob.arrayBuffer ? await blob.arrayBuffer() : await this._readAsArrayBuffer(blob);
    return {
        id: region,
        buffer,
        offset,
        bytes: requestedBytes,
        totalSize,
        truncated: totalSize > 0 && buffer.byteLength < totalSize,
    };
};

proto._readCsvPreviewSegments = async function(file, options = {}) {
    const bytes = Number(options.bytes) || CSV_PREVIEW_SEGMENT_BYTES;
    if (!file) return [];
    const segments = [];
    const segment = await this._readCsvPreviewSegment(file, 'start', bytes);
    if (segment?.buffer) segments.push(segment);
    return segments;
};

proto._inspectCsvSample = async function(file, buffer = null) {
    const sampleBuffer = buffer || await this._readFileSampleBuffer(file);
    return this.csvParser.inspectSample(sampleBuffer, { maxRows: 700 });
};

proto._largeCsvDecisionKey = function(file, filename = '') {
    return this._fileFingerprint(file) || `${filename || file?.name || 'csv'}:${file?.size || 0}`;
};

proto._shouldOfferLargeCsvPreflight = function(file, options = {}) {
    if (options.skipLargeCsvPreflight) return false;
    const extension = options.extension || this._fileExtension(file?.name || '');
    // Micro-Cap numeric output is not a delimited table; converting it to
    // Parquet would only pickle the banner prose.
    if (isMicroCapExtension(extension)) return false;
    // Any delimited text, not just `.csv`. The reader never checked the
    // extension — it parses whatever sniffs as text — but this offer did, so a
    // 900 MB `.txt` measurement log was left with no way to convert it.
    // `mayBeTextTable` also lets unknown extensions through, since refusing
    // them is exactly what made people rename files to get here.
    if (!mayBeTextTable(extension)) return false;
    if (!file) return false;
    if (Number(file.size || 0) < this._csvCompactHintBytes()) return false;
    // Asking BEFORE the load is the whole point: afterwards the user has
    // already waited for the slow path they were being offered a way out of.
    // This used to require the desktop build, so in the browser the offer
    // arrived only once the file was open — too late to be an offer.
    if (!this._canConvertTextFileToParquet(file)) return false;
    const key = this._largeCsvDecisionKey(file);
    return !this._largeCsvRawApproved?.has(key);
};

// The native converter writes to a real path, so it needs one.
proto._canConvertTextFileNatively = function(file) {
    return typeof globalThis.omvDesktop?.convertToParquet === 'function'
        && !!file?.localPath
        && !!this.capabilities?.isDesktop;
};

// Either converter: native, or the in-browser engine.
proto._canConvertTextFileToParquet = function(file) {
    return this._canConvertTextFileNatively(file) || (!!file && this._canUseDuckDb());
};

proto._defaultParquetOutputPath = function(file) {
    const source = file?.localPath || file?.name || 'results.csv';
    return String(source).replace(/\.[^.\\/]+$/i, '') + '.parquet';
};

// In-browser conversion of a text file, behind the same blocking overlay the
// desktop route uses. Blocking on purpose: a conversion of a 563 MB file takes
// tens of seconds, and showing that as a dismissible corner notice raises a
// question the interface then refuses to answer — does closing it cancel?
//
// Returns null when the user cancels. Cancellation is genuine here: the engine
// is told to stop and the output is never read back, so nothing is written.
proto._convertTextFileToParquetBytes = async function(file, csvProfile) {
    const controller = new AbortController();
    const started = Date.now();
    this._showParquetConversionOverlay(file?.name || '', { onCancel: () => controller.abort() });
    const timer = setInterval(() => this._updateParquetConversionOverlay(started), 1000);
    try {
        const source = await this._getDuckDbSource();
        const bytes = await source.convertCsvFileToParquet(file, {
            csvProfile,
            compression: 'zstd',
            signal: controller.signal,
        });
        this._setParquetConversionOverlayLoading();
        return bytes;
    } catch (err) {
        if (err?.cancelled) return null;
        throw err;
    } finally {
        clearInterval(timer);
    }
};

// Loops on purpose. Cancelling a conversion undoes the conversion, not the
// decision that led to it: the user lands back on the same choices and can
// pick a different one — including opening the file as it is. Dropping them
// straight into the slow load they were trying to avoid, or into an empty
// workspace after a 30-second wait, would both be answers nobody asked for.
proto._maybeConvertLargeCsvBeforeLoad = async function(file, options = {}) {
    for (;;) {
        const outcome = await this._offerLargeTextConversion(file, options);
        if (outcome !== RETRY_CONVERSION_OFFER) return outcome;
    }
};

const RETRY_CONVERSION_OFFER = Symbol('retry-conversion-offer');
const CANCELLED = Symbol('conversion-cancelled');

proto._offerLargeTextConversion = async function(file, options = {}) {
    if (!this._shouldOfferLargeCsvPreflight(file, options)) return null;
    // A large Micro-Cap output renamed `.txt`/`.out` is not a table either;
    // converting it would only produce garbage, so it skips the offer too.
    if (await this._fileHeadLooksLikeMicroCap(file)) return null;

    let csvProfile = options.csvProfile || null;
    try {
        csvProfile ||= await this._inspectCsvSample(file);
    } catch (err) {
        console.warn('[csv] could not inspect sample before Parquet preflight:', err?.message || err);
    }

    const mb = (Number(file.size || 0) / (1024 * 1024)).toFixed(0);
    let choice = await Modal.choice(
        i18n.t('largeCsvPreflightBody')
            .replace('{file}', file.name || 'results.csv')
            .replace('{size}', `${mb} MB`),
        {
            title: i18n.t('largeCsvPreflightTitle'),
            icon: 'CSV',
            className: 'modal-dialog-large-csv',
            choices: [
                {
                    value: 'review',
                    text: i18n.t('csvPreviewReviewStructure'),
                    className: 'modal-btn-confirm',
                    autoFocus: true,
                },
                {
                    value: 'save',
                    text: i18n.t('largeCsvPreflightSave'),
                    className: 'modal-btn-confirm modal-btn-secondary-confirm',
                },
                // A temporary Parquet is a file the desktop build creates,
                // tracks and deletes on exit. The browser has nowhere to put
                // one, so offering it there would be a button that cannot
                // keep its promise.
                ...(this._canConvertTextFileNatively(file) ? [{
                    value: 'temporary',
                    text: i18n.t('largeCsvPreflightTemporary'),
                    className: 'modal-btn-confirm modal-btn-secondary-confirm',
                }] : []),
                {
                    value: 'raw',
                    text: i18n.t('largeCsvPreflightRaw'),
                    className: 'modal-btn-cancel',
                },
                // Opening the file as it is and not opening it at all are two
                // different answers, and only one of them had a button. The
                // other was reachable by clicking beside the dialog, which is
                // not a way to ask for anything.
                {
                    value: 'cancel',
                    text: i18n.t('cancel'),
                    className: 'modal-btn-cancel',
                },
            ],
            requireChoice: true,
        }
    );

    if (!choice || choice === 'cancel') return { cancelled: true };
    if (choice === 'review') {
        const reviewedProfile = await this._openCsvParsingPreviewForFileObject(file, {
            csvProfile,
            title: file.name || 'results.csv',
        });
        if (!reviewedProfile) return { cancelled: true };
        csvProfile = reviewedProfile;
        choice = await Modal.choice(
            i18n.t('csvPreviewReviewedPreflightBody'),
            {
                title: i18n.t('largeCsvPreflightTitle'),
                icon: 'CSV',
                className: 'modal-dialog-large-csv',
                choices: [
                    {
                        value: 'save',
                        text: i18n.t('largeCsvPreflightSave'),
                        className: 'modal-btn-confirm',
                        autoFocus: true,
                    },
                    // Same condition as the first dialog. The browser has
                    // nowhere to put a temporary file, and this copy of the
                    // offer had lost the check: the button appeared, and then
                    // quietly asked where to save instead.
                    ...(this._canConvertTextFileNatively(file) ? [{
                        value: 'temporary',
                        text: i18n.t('largeCsvPreflightTemporary'),
                        className: 'modal-btn-confirm modal-btn-secondary-confirm',
                    }] : []),
                    {
                        value: 'raw',
                        text: i18n.t('largeCsvPreflightRaw'),
                        className: 'modal-btn-cancel',
                    },
                    {
                        value: 'cancel',
                        text: i18n.t('cancel'),
                        className: 'modal-btn-cancel',
                    },
                ],
                requireChoice: true,
            }
        );
        if (!choice || choice === 'cancel') return { cancelled: true };
    }
    if (choice === 'raw') {
        this._largeCsvRawApproved ||= new Set();
        this._largeCsvRawApproved.add(this._largeCsvDecisionKey(file));
        return csvProfile?.profileSource === 'user' ? { csvProfile } : null;
    }

    const result = await this._runTextFileParquetConversion(file, {
        csvProfile,
        temporary: choice === 'temporary',
        keepOverlayUntilLoaded: true,
        confirmDownload: true,
    });
    if (result.cancelled) {
        // Backing out of the destination dialog is a decision about the whole
        // load; cancelling the conversion only undoes the conversion, and the
        // choices come back.
        if (result.at === 'destination') {
            // Said out loud. Silence after a cancelled save dialog looks the
            // same as a file that failed to open for some other reason.
            await Modal.alert(
                i18n.t('parquetDestinationCancelledTitle'),
                i18n.t('parquetDestinationCancelledBody'),
                { icon: 'ℹ️' },
            );
            return { cancelled: true };
        }
        if (result.stillRunning) {
            await Modal.alert(
                i18n.t('parquetConversionCancelledTitle'),
                i18n.t('parquetConversionCancelledBody'),
                { icon: 'ℹ️' },
            );
        }
        return RETRY_CONVERSION_OFFER;
    }
    return {
        file: result.file,
        localPath: result.localPath,
        temporaryParquetPath: result.temporary ? result.localPath : '',
        keepOverlayUntilLoaded: true,
    };
};

/**
 * Convert one text file to Parquet, and hand back what came out.
 *
 * Everything above this is about deciding WHETHER to convert; this is the
 * conversion itself, and it is deliberately the only copy. The offer shown
 * before a large file loads and the converter in the menu are two ways of
 * arriving at the same work, and a second copy of it would drift — which is
 * exactly what happened to the "temporary" button, whose runtime check existed
 * in one dialog and had been lost from the other.
 *
 * @returns {Promise<
 *     {file: File, localPath: string, temporary: boolean, saved: boolean}
 *   | {cancelled: true, at: 'destination'|'conversion', stillRunning?: boolean}
 * >}
 */
proto._runTextFileParquetConversion = async function(file, options = {}) {
    const csvProfile = options.csvProfile || null;
    const temporary = options.temporary === true;
    const keepOverlayUntilLoaded = options.keepOverlayUntilLoaded === true;
    // Set by the routes that go on to open the file. There, a browser with no
    // save dialog would otherwise show nothing until its own download prompt,
    // long after the decision was made and the waiting was done.
    const confirmDownload = options.confirmDownload === true;

    // In the browser there is no path to write to and no temp store to manage,
    // so the conversion happens in memory and the result is handed back through
    // the save dialog.
    if (!this._canConvertTextFileNatively(file)) {
        const name = `${this._fileBaseName(file.name || 'data')}.parquet`;
        // Destination first, exactly as the desktop route does, and for a
        // reason the desktop route never had to think about: a save dialog only
        // opens right after a click. Asked here it works, because the click
        // that chose to convert is a moment old. Asked after a conversion that
        // takes tens of seconds it is refused — and everything that grew out of
        // working around that refusal is gone with it.
        const destination = await this._pickBrowserParquetDestination(name, { confirmDownload });
        if (destination === null) return { cancelled: true, at: 'destination' };

        const parquetBytes = await this._convertTextFileToParquetBytes(file, csvProfile);
        if (!parquetBytes) {
            // Genuinely cancelled: the engine was stopped and nothing was read
            // back. The overlay has to go with it — it was left standing behind
            // whatever dialog came next.
            this._hideFileLoadingOverlay();
            await this._abandonBrowserDestination(destination);
            return { cancelled: true, at: 'conversion', stillRunning: false };
        }
        const saved = await this._writeToBrowserDestination(destination, parquetBytes, name);
        if (!keepOverlayUntilLoaded) this._hideFileLoadingOverlay();
        return {
            file: new File([parquetBytes], name, { type: 'application/octet-stream' }),
            localPath: '',
            temporary: false,
            saved,
        };
    }

    let outputPath = '';
    if (!temporary) {
        const picker = globalThis.omvDesktop?.selectParquetOutputPath;
        if (typeof picker !== 'function') throw new Error(i18n.t('parquetConversionUnavailable'));
        outputPath = await picker({
            title: i18n.t('largeCsvPreflightSaveDialogTitle'),
            defaultPath: this._defaultParquetOutputPath(file),
        });
        if (!outputPath) return { cancelled: true, at: 'destination' };
    }

    const parquetFile = await this._convertCsvFileToParquetFile(file, {
        csvProfile,
        outputPath,
        temporary,
        keepOverlayUntilLoaded,
    });
    // The native conversion cannot be interrupted, only stopped waiting for, so
    // the work is still finishing somewhere.
    if (!parquetFile) return { cancelled: true, at: 'conversion', stillRunning: true };
    return {
        file: parquetFile,
        localPath: parquetFile.localPath || '',
        temporary,
        saved: 'saved',
    };
};

/**
 * Where the browser should put a converted file, decided before converting.
 *
 * Returns a handle to write to, the string 'download' when this browser gives
 * pages no save dialog at all — Firefox, Safari — or null when the user backs
 * out. The distinction is settled here, once, so that nothing downstream has
 * to reason about what the browser can or cannot confirm.
 */
proto._pickBrowserParquetDestination = async function(filename, { confirmDownload = false } = {}) {
    const picker = globalThis.showSaveFilePicker;
    if (typeof picker !== 'function') {
        // Firefox and Safari give a page no save dialog, so "choose where this
        // goes" shows nothing at all and the conversion starts unannounced —
        // the first dialog the user sees is Firefox's own download prompt,
        // after the wait, and cancelling it is something this page is never
        // told about. Where the conversion leads to opening a file, say all of
        // that up front instead, so there is something to cancel while
        // cancelling still means anything.
        if (!confirmDownload) return 'download';
        const go = await Modal.confirm(
            i18n.t('parquetNoSaveDialogBody').replace('{file}', filename),
            {
                title: i18n.t('parquetNoSaveDialogTitle'),
                icon: '⬇',
                confirmText: i18n.t('parquetNoSaveDialogConfirm'),
                cancelText: i18n.t('cancel'),
            },
        );
        return go ? 'download' : null;
    }
    try {
        return await picker({
            suggestedName: filename,
            types: [{ description: 'Parquet', accept: { 'application/octet-stream': ['.parquet'] } }],
        });
    } catch (err) {
        if (err?.name === 'AbortError') return null;
        // No dialog, no chosen destination: the download is what is left.
        console.warn('[parquet] save dialog unavailable; the file will be downloaded', err);
        return 'download';
    }
};

/** @returns {Promise<'saved'|'downloaded'>} */
proto._writeToBrowserDestination = async function(destination, bytes, filename) {
    if (destination && destination !== 'download') {
        const writable = await destination.createWritable();
        await writable.write(new Blob([bytes], { type: 'application/octet-stream' }));
        await writable.close();
        return 'saved';
    }
    return this._downloadBytes(bytes, filename);
};

// Accepting the save dialog creates the file, so a conversion cancelled after
// that point leaves an empty one behind under a name the user chose. Removing
// it is best effort: not every browser allows it, and a stray empty file is a
// smaller problem than refusing to let the conversion be cancelled.
proto._abandonBrowserDestination = async function(destination) {
    if (!destination || destination === 'download') return;
    try { await destination.remove?.(); } catch (_) { /* left behind, and empty */ }
};

proto._showParquetConversionOverlay = function(filename, { onCancel = null } = {}) {
    document.getElementById('file-loading-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'file-loading-overlay';
    overlay.className = 'example-loading-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const dialog = document.createElement('div');
    dialog.className = 'example-loading-dialog';

    const spinner = document.createElement('div');
    spinner.className = 'example-loading-spinner';

    const title = document.createElement('div');
    title.id = 'file-loading-title';
    title.className = 'example-loading-title';
    title.textContent = i18n.t('convertingToParquet');

    const hint = document.createElement('div');
    hint.id = 'file-loading-hint';
    hint.className = 'example-loading-hint';
    hint.dataset.filename = filename || '';

    dialog.append(spinner, title, hint);

    // A visible way out. Work that runs for tens of seconds behind a modal with
    // no exit reads as a hang, and Escape alone is not discoverable — the user
    // has no reason to guess it applies here.
    if (typeof onCancel === 'function') {
        const cancel = this._buildOverlayCancelButton(() => {
            document.removeEventListener('keydown', onKey);
            onCancel();
        });
        // Escape reaches the same button rather than the callback, so the
        // label changes either way and neither route can fire twice.
        const onKey = (event) => { if (event.key === 'Escape') cancel.click(); };
        document.addEventListener('keydown', onKey);
        overlay.addEventListener('omv:overlay-removed', () => document.removeEventListener('keydown', onKey), { once: true });
        dialog.append(cancel);
    }

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('show'));
};

proto._updateParquetConversionOverlay = function(startedAt) {
    const hint = document.getElementById('file-loading-hint');
    if (!hint) return;
    const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    hint.textContent = i18n.t('parquetConversionInProgress').replace('{seconds}', String(seconds));
};

proto._setParquetConversionOverlayLoading = function() {
    const hint = document.getElementById('file-loading-hint');
    if (hint) hint.textContent = i18n.t('parquetConversionComplete');
};

proto._convertCsvFileToParquetFile = async function(file, options = {}) {
    if (!file?.localPath) throw new Error(i18n.t('parquetConversionDesktopOnly'));
    const converter = globalThis.omvDesktop?.convertToParquet;
    if (typeof converter !== 'function') throw new Error(i18n.t('parquetConversionUnavailable'));

    // Cancelling the native conversion means stopping waiting for it. There is
    // no channel to interrupt the process doing the work, and the file it is
    // writing was explicitly asked for at a path the user chose, so deleting it
    // afterwards would be worse than leaving it: we cannot tell a half-written
    // file from a finished one. The overlay says so rather than implying the
    // work vanished.
    const cancelController = new AbortController();
    const started = Date.now();
    this._showParquetConversionOverlay(file.name, { onCancel: () => cancelController.abort() });
    this._updateParquetConversionOverlay(started);
    let timer = setInterval(() => this._updateParquetConversionOverlay(started), 1000);
    let handedOffToLoad = false;
    try {
        const conversion = converter({
            path: file.localPath,
            outputPath: options.outputPath || '',
            temporary: options.temporary === true,
            csvProfile: cloneCsvProfileForIpc(options.csvProfile),
            compression: 'zstd',
        });
        const cancelled = new Promise((resolve) => {
            cancelController.signal.addEventListener('abort', () => resolve(CANCELLED), { once: true });
        });
        const result = await Promise.race([conversion, cancelled]);
        if (result === CANCELLED) {
            // The work continues in the background; say so rather than let the
            // user assume it was undone.
            conversion.catch(() => null);
            return null;
        }
        if (result?.ok === false) throw new Error(result.message || i18n.t('parquetConversionFailed'));
        if (!result?.outputPath) throw new Error(i18n.t('parquetConversionFailed'));
        clearInterval(timer);
        timer = null;
        this._setParquetConversionOverlayLoading();
        const parquetFile = await this._readLocalResultPath(result.outputPath);
        handedOffToLoad = true;
        return parquetFile;
    } finally {
        if (timer) clearInterval(timer);
        if (!options.keepOverlayUntilLoaded || !handedOffToLoad) {
            this._hideFileLoadingOverlay();
        }
    }
};

proto._quoteCommandPath = function(path) {
    return `"${String(path || '').replace(/"/g, '\\"')}"`;
};

// ─── Convert to Parquet, without opening anything ─────────────────────────
//
// Until now the conversion existed only as an offer that appears when a large
// file is about to be opened. Nobody could find it, try it on something small,
// or use it on a file they were not about to open — the feature was invisible
// until the moment it was least convenient to learn about.
//
// Same steps and same dialogs, reached from the menu instead. What is missing
// is the way out: "open it as it is" makes no sense to somebody who came here
// to convert. So does "convert to a temporary file", which exists to make one
// open faster and is deleted on exit — the opposite of what this is for.

const CONVERTIBLE_EXTENSIONS = Object.freeze([
    ...TEXT_TABLE_EXTENSIONS,
    ...SPREADSHEET_EXTENSIONS,
]);

// `given`: a file already in hand (an AI assistant's, by its path); without
// it the user picks one.
proto.convertFileToParquet = async function(given = null) {
    let file = given;
    try {
        if (!file) file = await this._pickFileToConvert();
    } catch (err) {
        if (err?.name === 'AbortError') return;
        console.error('Could not pick a file to convert:', err);
        this._showLoadError(err, '');
        return;
    }
    if (!file) return;

    const extension = this._fileExtension(file.name || '');
    const spreadsheet = isSpreadsheetExtension(extension);
    // .mat, .pkl and .nc have no converter. Saying so is the point — a menu
    // entry that quietly does nothing is worse than one that explains itself.
    if (!spreadsheet && !mayBeTextTable(extension)) {
        await Modal.alert(
            i18n.t('convertToParquetTitle'),
            i18n.t('convertToParquetUnsupported').replace('{file}', file.name || ''),
            { icon: 'CSV' },
        );
        return;
    }
    if (!this._canConvertTextFileToParquet(file)) {
        await Modal.alert(i18n.t('convertToParquetTitle'), i18n.t('parquetConversionUnavailable'), { icon: 'CSV' });
        return;
    }

    try {
        if (spreadsheet) await this._convertSpreadsheetFromMenu(file);
        else await this._convertTextFileFromMenu(file);
    } catch (err) {
        // Backing out is not a failure and has nothing to report.
        if (err?.cancelled) {
            this._hideFileLoadingOverlay();
            return;
        }
        console.error('Convert to Parquet failed:', err);
        this._hideFileLoadingOverlay();
        this._showLoadError(err, file.name || '');
    }
};

// One file. Converting several would mean either asking about the parsing of
// each one, or applying one answer to files that do not share a structure.
// Opening files for reading stays multi-select; this is a different question.
proto._pickFileToConvert = async function() {
    const bare = CONVERTIBLE_EXTENSIONS.map(extension => extension.replace(/^\./, ''));
    const desktopPicker = globalThis.omvDesktop?.selectFilePath;
    if (this.capabilities?.isDesktop && typeof desktopPicker === 'function') {
        const path = await desktopPicker({
            title: i18n.t('convertToParquetPickTitle'),
            filters: [
                { name: 'Convertible files', extensions: bare },
                { name: 'All files', extensions: ['*'] },
            ],
        });
        return path ? await this._readLocalResultPath(path) : null;
    }

    if (typeof globalThis.showOpenFilePicker === 'function') {
        try {
            const [handle] = await globalThis.showOpenFilePicker({
                multiple: false,
                types: [{
                    description: 'Convertible files',
                    accept: { '*/*': CONVERTIBLE_EXTENSIONS.slice() },
                }],
            });
            return handle ? await this._getFileHandleSnapshot(handle) : null;
        } catch (err) {
            if (err?.name === 'AbortError') return null;
            console.warn('Convert picker failed; using the file input fallback.', err);
        }
    }

    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = CONVERTIBLE_EXTENSIONS.join(',');
        input.style.display = 'none';
        const finish = (value) => { input.remove(); resolve(value); };
        input.addEventListener('change', () => finish(input.files?.[0] || null), { once: true });
        input.addEventListener('cancel', () => finish(null), { once: true });
        document.body.appendChild(input);
        input.click();
    });
};

proto._convertTextFileFromMenu = async function(file) {
    let csvProfile = null;
    try {
        csvProfile = await this._inspectCsvSample(file);
    } catch (err) {
        console.warn('[csv] could not inspect sample before converting:', err?.message || err);
    }

    for (;;) {
        const choice = await this._askHowToConvert(file.name || '', file.size, csvProfile);
        if (choice !== 'review' && choice !== 'convert') return;
        if (choice === 'review') {
            const reviewed = await this._openCsvParsingPreviewForFileObject(file, {
                csvProfile,
                title: file.name || '',
                // From the menu, confirming the preview starts the conversion.
                applyLabel: 'csvPreviewApplyAndConvert',
            });
            // Backing out of the preview is not backing out of converting.
            if (!reviewed) continue;
            csvProfile = reviewed;
        }
        const result = await this._runTextFileParquetConversion(file, { csvProfile });
        if (await this._conversionWasCancelled(result)) continue;
        await this._reportConversionDone(result);
        return;
    }
};

proto._convertSpreadsheetFromMenu = async function(file) {
    // Decoding the workbook is the expensive half — tens of seconds for a large
    // one — and it happens before any question can be asked, because the
    // questions are about the sheet's contents.
    const rawBuffer = await this._withDecodingOverlay(file, () => (
        file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file)
    ));
    let converted = await this._withDecodingOverlay(file, () => this._convertExcelBufferToCsv(rawBuffer, null));
    if (!converted?.sheetName) {
        await Modal.alert(
            i18n.t('excelSheetPickerTitle'),
            i18n.t('excelNoDataSheets').replace('{file}', file.name || ''),
            { icon: 'XLS' },
        );
        return;
    }

    const sheetNames = converted.sheetNames || [];
    if (sheetNames.length > 1) {
        const { default: ExcelSheetPickerDialog } = await import('../../ui/excel-sheet-picker-dialog.js');
        const picked = await ExcelSheetPickerDialog.open({
            fileName: file.name || '',
            sheets: sheetNames.map(name => ({ name })),
            single: true,
            confirmLabel: 'convertToParquetRun',
        });
        if (!picked?.length) return;
        if (picked[0] !== converted.sheetName) {
            converted = await this._withDecodingOverlay(file, () => this._convertExcelBufferToCsv(rawBuffer, picked[0]));
        }
    }

    const csvBuffer = converted.csvBuffer;
    const sheetName = converted.sheetName;
    let csvProfile = null;
    try {
        csvProfile = await this._inspectCsvSample(null, spreadsheetPreviewSample(csvBuffer));
    } catch (err) {
        console.warn('[csv] could not inspect the sheet before converting:', err?.message || err);
    }

    for (;;) {
        const choice = await this._askHowToConvert(file.name || '', file.size, csvProfile, sheetName);
        if (choice !== 'review' && choice !== 'convert') return;
        if (choice === 'review') {
            const reviewed = await this._openCsvParsingPreviewForFileObject(null, {
                sampleBuffer: spreadsheetPreviewSample(csvBuffer),
                csvProfile,
                title: file.name || sheetName,
                applyLabel: 'csvPreviewApplyAndConvert',
            });
            if (!reviewed) continue;
            csvProfile = reviewed;
        }
        const result = await this._runSpreadsheetParquetConversion(csvBuffer, {
            csvProfile,
            sheetName,
            parquetName: this._spreadsheetParquetName({ file }, sheetName),
            displayName: file.name || '',
            defaultOutputPath: this._defaultParquetOutputPath({ localPath: file.localPath, name: file.name }),
        });
        if (await this._conversionWasCancelled(result)) continue;
        await this._reportConversionDone(result);
        return;
    }
};

// Decoding a workbook is the long, silent half of converting a spreadsheet —
// a 126 MB .xlsx takes about a minute — and it ran behind an overlay with no
// way out at all. It cannot be interrupted mid-decode: the worker has no check
// points to stop at. What the button does is stop waiting and drop the result,
// which is the difference between a minute of your time and a minute of a
// background thread's.
proto._withDecodingOverlay = async function(file, work) {
    const controller = new AbortController();
    this._showParquetConversionOverlay(file?.name || '', { onCancel: () => controller.abort() });
    const abandoned = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => {
            const err = new Error('Decoding cancelled');
            err.cancelled = true;
            reject(err);
        }, { once: true });
    });
    try {
        return await Promise.race([work(controller.signal), abandoned]);
    } finally {
        this._hideFileLoadingOverlay();
    }
};

proto._askHowToConvert = function(filename, size, csvProfile = null, sheetName = '') {
    const reviewed = csvProfile?.profileSource === 'user';
    const body = (reviewed ? i18n.t('convertToParquetReviewedBody') : i18n.t('convertToParquetBody'))
        .replace('{file}', filename)
        .replace('{size}', this._formatBytes(Number(size) || 0))
        .replace('{sheet}', sheetName || '');
    return Modal.choice(body, {
        title: i18n.t('convertToParquetTitle'),
        icon: 'CSV',
        className: 'modal-dialog-large-csv',
        choices: [
            {
                value: 'review',
                text: i18n.t('csvPreviewReviewStructure'),
                className: 'modal-btn-confirm',
                autoFocus: true,
            },
            {
                value: 'convert',
                text: i18n.t('convertToParquetRun'),
                className: 'modal-btn-confirm modal-btn-secondary-confirm',
            },
            {
                value: 'cancel',
                text: i18n.t('cancel'),
                className: 'modal-btn-cancel',
            },
        ],
    });
};

// Cancelling the conversion undoes the conversion, not the decision to
// convert: the caller loops back to the choices. Says so first when the work
// is still finishing in the background, which is the case the desktop
// converter cannot interrupt.
proto._conversionWasCancelled = async function(result) {
    if (!result?.cancelled) return false;
    if (result.stillRunning) {
        await Modal.alert(
            i18n.t('parquetConversionCancelledTitle'),
            i18n.t('parquetConversionCancelledBody'),
            { icon: 'ℹ️' },
        );
    }
    return true;
};

/**
 * Say what was produced, and stop there.
 *
 * The converter used to end by offering to open the result, which sounds
 * helpful and was the source of every problem this feature had. Opening the
 * file was the one thing that worked whether or not it had been written, so
 * the offer papered over a save that had failed, been cancelled, or been
 * handed to a download nobody could vouch for.
 *
 * Nothing is opened now. Somebody who wanted the file will open it the normal
 * way; somebody who cancelled gets nothing, which is what cancelling means.
 * The copy in memory is dropped either way.
 */
proto._reportConversionDone = async function(result) {
    const body = (result.saved === 'downloaded'
        ? i18n.t('convertToParquetDownloadedBody')
        : i18n.t('convertToParquetDoneBody'))
        .replace('{file}', result.localPath || result.file?.name || '')
        .replace('{size}', this._formatBytes(Number(result.file?.size) || 0));
    await Modal.alert(i18n.t('convertToParquetDoneTitle'), body, { icon: '✅' });
};

// ─── Spreadsheet → Parquet ────────────────────────────────────────────────
//
// A spreadsheet is decoded from scratch on every open, and that decode is the
// single most expensive thing the app does: a 126 MB .xlsx measures ~68 s, every
// time. The app already turns the chosen sheet into CSV text on load, so the
// expensive half of a Parquet conversion has been paid for by the time the file
// is on screen — converting from there costs seconds and makes every later open
// near-instant.
//
// Offered after the load rather than before it, deliberately. Before, we would
// have nothing to convert yet (the workbook has to be decoded first), and the
// user would be answering a question about a file they have not seen.

// Below this the decode is quick enough that interrupting to offer a
// conversion costs more attention than it saves: a 4 MB sheet is a few seconds,
// an 18 MB one is about fourteen, and a 126 MB one about sixty-eight.
const SPREADSHEET_PARQUET_HINT_BYTES = 4 * 1024 * 1024;

// Writing Parquet never actually needed the desktop build. The native
// converter is used when it is there because it also writes the file to a real
// path; in the browser DuckDB-WASM does the same conversion in memory and the
// result is handed to the user through the save dialog instead. Gating this on
// isDesktop meant the one runtime with the LOWER spreadsheet limit — the
// browser — was also the one with no way out of it.
proto._canConvertSpreadsheetToParquet = function(entry) {
    if (!entry || !this._isExcelExtension(entry.extension)) return false;
    if (Number(entry.file?.size || 0) < SPREADSHEET_PARQUET_HINT_BYTES) return false;
    return typeof globalThis.omvDesktop?.convertToParquet === 'function' || this._canUseDuckDb();
};

// The CSV form of the sheet: from the load-time cache when it is still valid,
// re-derived from the workbook otherwise.
proto._spreadsheetCsvBytes = async function(entry) {
    if (this._hasExcelCsvCache(entry)) return entry.excelCsvBuffer;
    const converted = await this._convertExcelEntryToCsvBuffer(entry);
    return converted.csvBuffer;
};

// Non-blocking offer after a spreadsheet loads. Shown once per file per
// session; dismissing it is a normal outcome, so it never returns.
proto._showSpreadsheetParquetHint = function(entry) {
    if (!this._canConvertSpreadsheetToParquet(entry)) return;
    if (typeof document === 'undefined') return;

    const key = this._oversizedDecisionKey(entry.file || {});
    this._spreadsheetHintsShown ||= new Set();
    if (this._spreadsheetHintsShown.has(key)) return;
    this._spreadsheetHintsShown.add(key);

    document.getElementById('spreadsheet-parquet-hint')?.remove();
    const filename = entry.file?.name || entry.name || '';

    const notice = document.createElement('div');
    notice.id = 'spreadsheet-parquet-hint';
    notice.className = 'dismissible-notice large-csv-parquet-hint';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');

    const content = document.createElement('div');
    content.className = 'dismissible-notice-content';

    const title = document.createElement('div');
    title.className = 'dismissible-notice-title';
    title.textContent = i18n.t('spreadsheetParquetHintTitle');

    const body = document.createElement('div');
    body.className = 'dismissible-notice-body';
    body.textContent = i18n.t('spreadsheetParquetHintBody').replace('{file}', filename);

    const actions = document.createElement('div');
    actions.className = 'dismissible-notice-actions';

    const convert = document.createElement('button');
    convert.type = 'button';
    convert.className = 'dismissible-notice-action primary';
    convert.textContent = i18n.t('spreadsheetParquetHintConvert');

    const status = document.createElement('div');
    status.className = 'dismissible-notice-status';
    status.hidden = true;

    convert.addEventListener('click', async () => {
        convert.disabled = true;
        status.hidden = false;
        status.classList.remove('error', 'success');
        status.textContent = i18n.t('convertingToParquet');
        try {
            const parquetFile = await this._convertSpreadsheetEntryToParquet(entry, { temporary: false });
            if (!parquetFile) { convert.disabled = false; status.hidden = true; return; }
            status.classList.add('success');
            status.textContent = i18n.t('parquetConversionComplete');
            await this.loadFile(parquetFile, { localPath: parquetFile.localPath });
            notice.remove();
        } catch (err) {
            this._hideFileLoadingOverlay();
            convert.disabled = false;
            status.classList.add('error');
            status.textContent = err?.message || String(err);
        }
    });

    actions.append(convert, status);
    content.append(title, body, actions);

    const close = document.createElement('button');
    close.className = 'dismissible-notice-close';
    close.type = 'button';
    close.title = i18n.t('dismiss');
    close.setAttribute('aria-label', i18n.t('dismiss'));
    close.textContent = '×';
    close.addEventListener('click', () => notice.remove());

    notice.append(content, close);
    document.body.appendChild(notice);
    requestAnimationFrame(() => notice.classList.add('show'));
};

// "microgrid-demo.xlsx" + sheet "Registro" -> "microgrid-demo - Registro.parquet".
// The sheet name is part of it because one workbook can produce several.
proto._spreadsheetParquetName = function(entry, sheetName) {
    const base = this._fileBaseName(entry.file?.name || entry.name || 'spreadsheet');
    const suffix = sheetName && sheetName !== base ? ` - ${sheetName}` : '';
    return `${base}${suffix}`.replace(/[\\/:*?"<>|]/g, '_') + '.parquet';
};

/**
 * Hand bytes to the browser as a download.
 *
 * Always 'downloaded', and that word is the whole point: what happens next is
 * between the browser and the user. It may land in the downloads folder, it
 * may open a dialog they cancel, and this page is never told. Nothing that
 * depends on the file existing may be chained onto this.
 *
 * @returns {'downloaded'}
 */
proto._downloadBytes = function(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    return 'downloaded';
};

proto._convertSpreadsheetEntryToParquet = async function(entry, { temporary = false } = {}) {
    const csvBuffer = await this._spreadsheetCsvBytes(entry);
    const sheetName = entry.excelCsvSheetName || entry.excel?.sheetName || 'sheet';

    // Show the parsing before committing to it, exactly as the text-file route
    // does. The sheet has already been turned into CSV, so the questions are
    // the same ones: which row is the header, which column is time, how numbers
    // are written. Converting without asking would bake a wrong answer into a
    // file that then looks authoritative.
    const reviewed = await this._openCsvParsingPreviewForFileObject(null, {
        sampleBuffer: spreadsheetPreviewSample(csvBuffer),
        csvProfile: entry.data?.metadata?.csvProfile || null,
        title: entry.file?.name || entry.name || sheetName,
    });
    if (!reviewed) return null;   // backed out of the preview

    const result = await this._runSpreadsheetParquetConversion(csvBuffer, {
        csvProfile: reviewed,
        sheetName,
        parquetName: this._spreadsheetParquetName(entry, sheetName),
        displayName: entry.file?.name || entry.name || '',
        defaultOutputPath: this._defaultParquetOutputPath({
            localPath: entry.localPath,
            name: entry.file?.name || `${entry.name || 'sheet'}.xlsx`,
        }),
        temporary,
        keepOverlayUntilLoaded: true,
        confirmDownload: true,
    });
    if (result.cancelled && result.at === 'destination') {
        await Modal.alert(
            i18n.t('parquetDestinationCancelledTitle'),
            i18n.t('parquetDestinationCancelledBody'),
            { icon: 'ℹ️' },
        );
    }
    return result.cancelled ? null : result.file;
};

/**
 * Convert a sheet — already turned into CSV text — to Parquet.
 *
 * The counterpart of _runTextFileParquetConversion, and the only copy for the
 * same reason. A sheet has no path on disk of its own: it exists as bytes, so
 * the desktop route hands the bytes over to be staged rather than pointing at
 * a file.
 *
 * @returns {Promise<
 *     {file: File, localPath: string, temporary: boolean, saved: boolean}
 *   | {cancelled: true, at: 'destination'|'conversion', stillRunning?: boolean}
 * >}
 */
proto._runSpreadsheetParquetConversion = async function(csvBuffer, options = {}) {
    const converter = globalThis.omvDesktop?.convertToParquet;
    const inBrowser = typeof converter !== 'function';
    if (inBrowser && !this._canUseDuckDb()) throw new Error(i18n.t('parquetConversionUnavailable'));

    const csvProfile = options.csvProfile || null;
    const sheetName = options.sheetName || 'sheet';
    const parquetName = options.parquetName || 'sheet.parquet';
    const displayName = options.displayName || '';
    const temporary = options.temporary === true;
    const keepOverlay = options.keepOverlayUntilLoaded === true;

    if (inBrowser) {
        // Destination first, for the same reason as the text route: the save
        // dialog only opens while the click that led here is fresh.
        const destination = await this._pickBrowserParquetDestination(parquetName, {
            confirmDownload: options.confirmDownload === true,
        });
        if (destination === null) return { cancelled: true, at: 'destination' };

        // Cancellable, like the text route. A sheet of the same size takes the
        // same tens of seconds, and there was no way out of this one.
        const controller = new AbortController();
        const started = Date.now();
        this._showParquetConversionOverlay(displayName, { onCancel: () => controller.abort() });
        const timer = setInterval(() => this._updateParquetConversionOverlay(started), 1000);
        try {
            const source = await this._getDuckDbSource();
            const parquetBytes = await source.convertCsvBufferToParquet(csvBuffer, {
                csvProfile,
                compression: 'zstd',
                signal: controller.signal,
            });
            this._setParquetConversionOverlayLoading();
            const saved = await this._writeToBrowserDestination(destination, parquetBytes, parquetName);
            if (!keepOverlay) this._hideFileLoadingOverlay();
            return {
                file: new File([parquetBytes], parquetName, { type: 'application/octet-stream' }),
                localPath: '',
                temporary: false,
                saved,
            };
        } catch (err) {
            if (!err?.cancelled) throw err;
            this._hideFileLoadingOverlay();
            await this._abandonBrowserDestination(destination);
            return { cancelled: true, at: 'conversion', stillRunning: false };
        } finally {
            clearInterval(timer);
        }
    }

    let outputPath = '';
    if (!temporary) {
        const picker = globalThis.omvDesktop?.selectParquetOutputPath;
        if (typeof picker !== 'function') throw new Error(i18n.t('parquetConversionUnavailable'));
        outputPath = await picker({
            title: i18n.t('largeCsvPreflightSaveDialogTitle'),
            defaultPath: options.defaultOutputPath || '',
        });
        if (!outputPath) return { cancelled: true, at: 'destination' };
    }

    const started = Date.now();
    this._showParquetConversionOverlay(displayName);
    const timer = setInterval(() => this._updateParquetConversionOverlay(started), 1000);
    try {
        // `bytes` rather than `path`: the sheet only exists as CSV text in
        // memory. The main process stages it, converts, and removes the stage.
        // An explicit outputPath or `temporary` is required — without a real
        // source path there is no sensible place to put the result next to.
        const result = await converter({
            bytes: new Uint8Array(csvBuffer),
            sourceName: `${sheetName}.csv`,
            csvProfile: cloneCsvProfileForIpc(csvProfile),
            outputPath,
            temporary,
            compression: 'zstd',
        });
        if (result?.ok === false) throw new Error(result.message || i18n.t('parquetConversionFailed'));
        if (!result?.outputPath) throw new Error(i18n.t('parquetConversionFailed'));
        this._setParquetConversionOverlayLoading();
        const file = await this._readLocalResultPath(result.outputPath);
        if (!keepOverlay) this._hideFileLoadingOverlay();
        return { file, localPath: file?.localPath || result.outputPath, temporary, saved: 'saved' };
    } finally {
        clearInterval(timer);
    }
};

proto._showLargeCsvParquetHint = function(filename, fileSize, file = null, csvProfile = null) {
    const key = this._largeCsvDecisionKey(file, filename);
    if (this._largeCsvRawApproved?.has(key)) return;
    this._largeCsvParquetHintsShown ||= new Set();
    if (this._largeCsvParquetHintsShown.has(key)) return;
    this._largeCsvParquetHintsShown.add(key);

    // Two ways to convert: the native converter, which needs a real path, and
    // the in-browser engine, which does not. Requiring the first meant the
    // browser only ever got a command to copy into a terminal — for a feature
    // it is perfectly capable of performing.
    const canConvertNatively = typeof globalThis.omvDesktop?.convertToParquet === 'function'
        && !!file?.localPath
        && !!this.capabilities?.isDesktop;
    const canConvertInApp = canConvertNatively || (!!file && this._canUseDuckDb());
    const commandPath = file?.localPath || filename;
    const command = `node bench/csv-to-parquet.mjs ${this._quoteCommandPath(commandPath)}`;
    const mb = Number.isFinite(fileSize) ? (fileSize / (1024 * 1024)).toFixed(0) : '?';
    const strong = Number(fileSize) >= PARQUET_STRONG_HINT_BYTES;
    console.warn(`[duckdb] "${filename}" is ${mb} MB — consider converting to Parquet for faster loads:`
        + `\n  ${command}\n  Then load the resulting .parquet directly.`);

    if (typeof document === 'undefined') return;
    document.getElementById('large-csv-parquet-hint')?.remove();

    const notice = document.createElement('div');
    notice.id = 'large-csv-parquet-hint';
    notice.className = 'dismissible-notice large-csv-parquet-hint';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');

    const content = document.createElement('div');
    content.className = 'dismissible-notice-content';

    const title = document.createElement('div');
    title.className = 'dismissible-notice-title';
    title.textContent = i18n.t(strong ? 'largeCsvParquetHintTitleStrong' : 'largeCsvParquetHintTitle');

    const body = document.createElement('div');
    body.className = 'dismissible-notice-body';
    body.textContent = i18n.t(strong ? 'largeCsvParquetHintBodyStrong' : 'largeCsvParquetHintBody')
        .replace('{file}', filename)
        .replace('{size}', `${mb} MB`);

    content.append(title, body);

    // The command line is the fallback for when the app cannot do it itself.
    // Showing it next to a button that does the same thing is noise, and it
    // reads as though the button were somehow the lesser option.
    if (!canConvertInApp) {
        const code = document.createElement('code');
        code.className = 'dismissible-notice-code';
        code.textContent = command;
        content.append(code);
    }

    if (canConvertInApp) {
        const actions = document.createElement('div');
        actions.className = 'dismissible-notice-actions';

        const convert = document.createElement('button');
        convert.type = 'button';
        convert.className = 'dismissible-notice-action primary';
        convert.textContent = i18n.t('convertToParquetAndLoad');

        const status = document.createElement('div');
        status.className = 'dismissible-notice-status';
        status.hidden = true;

        convert.addEventListener('click', () => {
            this._convertLargeCsvNoticeToParquet({
                filename,
                file,
                csvProfile,
                button: convert,
                status,
                notice,
            }).catch(err => {
                status.hidden = false;
                status.classList.add('error');
                status.textContent = err?.message || i18n.t('parquetConversionFailed');
                convert.disabled = false;
                convert.textContent = i18n.t('retry');
            });
        });

        actions.append(convert);
        content.append(actions, status);
    }

    const close = document.createElement('button');
    close.className = 'dismissible-notice-close';
    close.type = 'button';
    close.title = i18n.t('dismiss');
    close.setAttribute('aria-label', i18n.t('dismiss'));
    close.textContent = '×';
    close.addEventListener('click', () => notice.remove());

    notice.append(content, close);
    document.body.appendChild(notice);
    requestAnimationFrame(() => notice.classList.add('show'));
};

proto._convertLargeCsvNoticeToParquet = async function({ filename, file, csvProfile, button, status, notice }) {
    const converter = globalThis.omvDesktop?.convertToParquet;
    const nativePath = typeof converter === 'function' && file?.localPath && this.capabilities?.isDesktop;
    if (!nativePath && !this._canUseDuckDb()) throw new Error(i18n.t('parquetConversionUnavailable'));

    // Show the parsing before committing to it. This was the one route that
    // converted blind: the blocking dialog leads with "Review structure", but
    // this button — the easiest one to click — went straight to the converter
    // with whatever the auto-detection had guessed. A conversion of a
    // misparsed file is worse than no conversion, because the result looks
    // authoritative and the mistake is baked in.
    const reviewed = await this._openCsvParsingPreviewForFileObject(file, {
        csvProfile,
        title: filename || file.name || '',
    });
    if (!reviewed) return;   // backed out of the preview
    csvProfile = reviewed;

    // The notice goes away the moment work starts. Leaving a corner card with
    // a close button next to a running conversion asks the user a question the
    // interface cannot answer — closing it cancelled nothing, and there was no
    // way to tell. The blocking overlay is the honest shape for work that takes
    // tens of seconds.
    button.disabled = true;
    status.hidden = true;
    notice?.remove();

    try {
        if (!nativePath) {
            // Destination first, so the save dialog opens while the click that
            // led here still counts. DuckDB then reads the File in slices, so a
            // 500 MB CSV never has to exist as one 500 MB buffer.
            const name = `${this._fileBaseName(filename || file.name || 'data')}.parquet`;
            const destination = await this._pickBrowserParquetDestination(name, { confirmDownload: true });
            if (destination === null) {
                await Modal.alert(
                    i18n.t('parquetDestinationCancelledTitle'),
                    i18n.t('parquetDestinationCancelledBody'),
                    { icon: 'ℹ️' },
                );
                return;
            }
            const parquetBytes = await this._convertTextFileToParquetBytes(file, csvProfile);
            if (!parquetBytes) {   // cancelled
                this._hideFileLoadingOverlay();
                await this._abandonBrowserDestination(destination);
                return;
            }
            await this._writeToBrowserDestination(destination, parquetBytes, name);
            await this.loadFile(new File([parquetBytes], name, { type: 'application/octet-stream' }));
            return;
        }

        const started = Date.now();
        this._showParquetConversionOverlay(filename || file.name || '');
        const timer = setInterval(() => this._updateParquetConversionOverlay(started), 1000);
        try {
            const result = await converter({
                path: file.localPath,
                csvProfile: cloneCsvProfileForIpc(csvProfile),
                compression: 'zstd',
            });
            if (result?.ok === false) throw new Error(result.message || i18n.t('parquetConversionFailed'));
            if (!result?.outputPath) throw new Error(i18n.t('parquetConversionFailed'));

            this._setParquetConversionOverlayLoading();
            const parquetFile = await this._readLocalResultPath(result.outputPath);
            await this.loadFile(parquetFile, { localPath: result.outputPath });
        } finally {
            clearInterval(timer);
        }
    } finally {
        this._hideFileLoadingOverlay();
    }
};

proto._parseParquetResult = async function(filename, file, { signal = null } = {}) {
    if (!file) throw new Error(`Parquet files must be loaded via a File handle (got buffer-only for ${filename}).`);
    if (!this._canUseDuckDb()) throw new Error(`Parquet support requires DuckDB-WASM (current page does not allow Workers).`);
    const source = await this._getDuckDbSource();
    const data = await this._loadWholeOrLazy(
        lazy => source.parseParquetFile(file, filename, { lazy, signal }),
        { size: file.size ?? 0, limitBytes: this._parquetFullLoadLimitBytes() },
    );
    data.filename = filename;
    return data;
};

proto._parseCsvResultBuffer = async function(filename, buffer, file = null, options = {}) {
    const fileSize = file?.size ?? (buffer?.byteLength || 0);
    const legacyFallbackUnsafe = fileSize >= LEGACY_CSV_FALLBACK_MAX_BYTES;
    let csvProfile = options.csvProfile ? cloneCsvProfileForIpc(options.csvProfile) : null;
    // Past the limit, a file that reaches the JS parser opens whole: the
    // memory-saving mode cannot read it (columns aligned with spaces, a text
    // that is not UTF-8). Marked, so the user and an assistant are told why
    // it is in memory (issue #587), never silently.
    let wholeReason = null;
    const attachCsvProfile = data => {
        requireRows(data, filename);
        if (data?.metadata && csvProfile) data.metadata.csvProfile = csvProfile;
        if (data?.metadata && wholeReason && !data._duckdb) data.metadata.wholeReason = wholeReason;
        return data;
    };

    if (!csvProfile) {
        try {
            if (file || buffer) csvProfile = await this._inspectCsvSample(file, buffer);
        } catch (err) {
            console.warn('[csv] could not inspect sample for live-update profile:', err?.message || err);
        }
    }

    // Another app sent the file with its numbers already read: the text is not
    // read again, if they are the file's. Past the memory-saving limit the
    // file opens in that mode, as it does when picked by hand.
    if (options.columns && file && !options.csvProfile && csvProfile) {
        const limit = this._csvFullLoadLimitBytes();
        if (!(limit > 0 && fileSize >= limit)) {
            const data = await dataFromColumns(this.csvParser, file, csvProfile, options.columns);
            if (data) {
                data.filename = filename;
                return attachCsvProfile(data);
            }
            console.warn('[csv] the columns sent with the file are not used; reading the file.');
        }
    }

    // Hint the user toward Parquet for very large CSVs. Non-blocking — the
    // parse still proceeds.
    if (file && fileSize >= this._csvCompactHintBytes()) {
        this._showLargeCsvParquetHint(filename, fileSize, file, csvProfile);
    }
    // Try DuckDB-WASM first when available — it bypasses the ~512 MB string
    // ceiling of the legacy parser and returns typed-array columns.
    const duckDbCsvCompatible = !csvProfile?.encoding || csvProfile.encoding === 'utf-8';
    if (file && this._canUseDuckDb() && duckDbCsvCompatible) {
        try {
            const source = await this._getDuckDbSource();
            const data = await this._loadWholeOrLazy(
                lazy => source.parseCsvFile(file, filename, { lazy, csvProfile, signal: options.signal || null }),
                { size: file.size ?? 0, limitBytes: this._csvFullLoadLimitBytes() },
            );
            data.filename = filename;
            return attachCsvProfile(data);
        } catch (err) {
            // Cancelled, not failed: reading the file again with the legacy
            // parser is the opposite of what was asked.
            if (options.signal?.aborted) throw err;
            if (legacyFallbackUnsafe) {
                throw this._largeCsvDuckDbError(filename, fileSize, err);
            }
            console.warn('[duckdb] falling back to legacy CSV parser:', err?.message || err);
            // fall through to legacy path
        }
    } else if (file && this._canUseDuckDb() && !duckDbCsvCompatible) {
        console.warn(`[duckdb] skipping CSV path for ${filename}: ${csvProfile.encoding} text is handled by the legacy parser.`);
    }
    if (legacyFallbackUnsafe) {
        throw this._largeCsvDuckDbError(filename, fileSize, null);
    }
    const limitBytes = this._csvFullLoadLimitBytes();
    if (limitBytes > 0 && fileSize >= limitBytes) {
        wholeReason = file && this._canUseDuckDb() && !duckDbCsvCompatible ? 'encoding' : 'format';
    }
    if (!buffer && file) {
        buffer = await (file.arrayBuffer ? file.arrayBuffer() : this._readAsArrayBuffer(file));
        if (!csvProfile) {
            try { csvProfile = await this._inspectCsvSample(file, buffer); } catch (_) {}
        }
    }
    if (!this._canUseParserWorker()) {
        return attachCsvProfile(csvProfile?.profileSource === 'user'
            ? await this.csvParser.parseWithProfile(buffer, csvProfile)
            : await this.csvParser.parse(buffer));
    }
    try {
        return attachCsvProfile(await this._parseCsvInWorker(filename, buffer, csvProfile?.profileSource === 'user' ? csvProfile : null));
    } catch (err) {
        if (err?.workerUnavailable) {
            return attachCsvProfile(csvProfile?.profileSource === 'user'
                ? await this.csvParser.parseWithProfile(buffer, csvProfile)
                : await this.csvParser.parse(buffer));
        }
        throw err;
    }
};

proto._largeCsvDuckDbError = function(filename, size, cause = null) {
    const mb = Number.isFinite(size) ? (size / (1024 * 1024)).toFixed(0) : '?';
    const detail = cause?.message ? ` DuckDB reported: ${cause.message}` : '';
    return new Error(
        `Large CSV "${filename}" (${mb} MB) cannot be opened with the legacy parser without risking browser out-of-memory.${detail}`
        + ` Convert it once with: node bench/csv-to-parquet.mjs "${filename}", then load the .parquet file.`
    );
};

proto._canUseParserWorker = function() {
    return typeof window !== 'undefined'
        && typeof Worker !== 'undefined'
        && window.location?.protocol !== 'file:';
};

proto._canUseDuckDb = function() {
    if (globalThis.__OMV_PORTABLE__ === true) return false;
    // The guide's frame: see src/app/demo-mode.js.
    if (DEMO_MODE) return false;
    if (this._duckdbDisabled) return false;
    if (typeof window === 'undefined') return false;
    if (typeof Worker === 'undefined') return false;
    if (typeof WebAssembly === 'undefined') return false;
    // Workers under file:// fail on most browsers; reuse the same guard.
    if (window.location?.protocol === 'file:') return false;
    try {
        if (window.localStorage?.getItem('omv_disable_duckdb') === '1') return false;
    } catch (_) { /* ignore */ }
    return true;
};

proto._getDuckDbSource = async function() {
    if (!this._duckdbSource) {
        const DuckDbSource = await loadDuckDbSourceClass();
        if (!DuckDbSource) throw new Error('DuckDB source unavailable in this build.');
        this._duckdbSource = new DuckDbSource(this.parser);
    }
    // Read when the engine starts: a change in Settings takes effect then.
    this._duckdbSource.storagePreference = this.advancedSettings?.lazyResultsStorage === 'memory' ? 'memory' : 'disk';
    // Results kept from one session to the next are this build's only: a
    // kernel an update changed must not be served what the last one computed.
    this._duckdbSource.keptResultsVersion = `${APP_VERSION}+${BUILD_SHA}+${BUILD_DATE}`;
    return this._duckdbSource;
};

// CSV now goes through the same pool as every other format. The bespoke
// worker lifecycle this replaced (spawn, pending map, error teardown, manual
// fallback detection) lives in src/core/worker-pool.js.
proto._parseCsvInWorker = function(filename, buffer, csvProfile = null) {
    const workerBuffer = detachedCopy(buffer);
    return parseOffThread(
        'parse:csv',
        { filename, buffer: workerBuffer, csvProfile: cloneCsvProfileForIpc(csvProfile) },
        [workerBuffer],
        () => {
            const unavailable = new Error('Parser worker unavailable');
            unavailable.workerUnavailable = true;
            throw unavailable;
        },
    );
};

proto._looksLikeTextBuffer = function(buffer) {
    if (typeof buffer === 'string') return true;
    const bytes = new Uint8Array(buffer || new ArrayBuffer(0));
    if (!bytes.length) return true;

    const sampleLength = Math.min(bytes.length, 8192);
    let suspiciousControls = 0;
    for (let i = 0; i < sampleLength; i++) {
        const b = bytes[i];
        if (b === 0) return false;
        const isCommonWhitespace = b === 9 || b === 10 || b === 12 || b === 13;
        if (b < 32 && !isCommonWhitespace) suspiciousControls++;
    }

    if (suspiciousControls / sampleLength > 0.01) return false;

    if (typeof TextDecoder !== 'undefined') {
        try {
            new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, sampleLength));
            return true;
        } catch (_) {
            return suspiciousControls === 0;
        }
    }

    return true;
};

proto._looksLikePickleBuffer = function(buffer) {
    const bytes = new Uint8Array(buffer || new ArrayBuffer(0));
    return bytes.length >= 2 && bytes[0] === 0x80 && bytes[1] >= 2 && bytes[1] <= 5;
};

proto._nextVersionName = function(name) {
    const base = String(name || 'results').replace(/\s+#\d+$/, '');
    let maxVersion = 1;
    for (const { name: existingName } of this.files.values()) {
        if (existingName === base) {
            maxVersion = Math.max(maxVersion, 1);
            continue;
        }
        const match = String(existingName).match(new RegExp(`^${this._escapeRegExp(base)}\\s+#(\\d+)$`));
        if (match) maxVersion = Math.max(maxVersion, Number(match[1]));
    }
    return `${base} #${maxVersion + 1}`;
};

proto._escapeRegExp = function(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

proto._hashBuffer = async function(buffer) {
    if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    }

    const bytes = new Uint8Array(buffer);
    let hash = 2166136261;
    for (let i = 0; i < bytes.length; i++) {
        hash ^= bytes[i];
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    return `fnv1a32:${bytes.length}:${hash.toString(16).padStart(8, '0')}`;
};

proto._copyDerivedDefinitions = function(sourceId, targetId) {
    const sourceDerived = this.derivedByFile.get(sourceId);
    if (!sourceDerived?.size) return;

    const targetDerived = new Map();
    for (const [name, entry] of sourceDerived) {
        targetDerived.set(name, {
            name,
            formula: entry.formula,
            ...(Number.isInteger(entry.seed) ? { seed: entry.seed } : {}),
            variable: null,
        });
    }
    this.derivedByFile.set(targetId, targetDerived);
};

proto.removeFile = async function(fileId, options = {}) {
    if (!this.files.has(fileId)) return;
    const fileEntry = this.files.get(fileId);

    // Datasets derived from this file go with it (there is nothing left to
    // recompute them from). One question covers them and the plots they are on;
    // a cascade closes without asking again.
    let confirmed = !!options.cascade || !!options.confirmed;
    let cascaded = false;
    // `derivedConfirmed`: the caller has already asked about the datasets too
    // (a command of an AI assistant names them in its own question).
    if (!options.cascade && this._derivedDatasetsUnder?.(fileId).length) {
        if (!options.derivedConfirmed && !(await this._confirmClosingDerivedDatasets(fileId))) return;
        await this._closeDerivedDatasetsUnder(fileId);
        confirmed = true;
        cascaded = true;
    }
    if (!confirmed && this.plotManager.hasTracesForFile(fileId)) {
        const ok = await Modal.confirm(i18n.t('closeFileWarning'), { icon: '⚠️' });
        if (!ok) return;
    }
    if (this._datasetEditing?.fileId === fileId) this._exitDerivedDatasetEditing?.();
    if (fileEntry?.gridded) this._griddedReleaseFile?.(fileId);

    // Remove plots first. This invalidates lazy-detail/FFT tokens immediately,
    // so the close button never waits behind a long query or transform.
    const pmEntry = this.plotManager.files.get(fileId);
    const lazyData = pmEntry?.data;
    // A cascaded close leaves the panels to the close that started it, which
    // rebuilds them all once its own file is gone.
    this.plotManager.removeFile(fileId, { deferRebuild: !!options.cascade, rebuildAll: cascaded });
    this.files.delete(fileId);
    // Its memory-saving notice, if still open, speaks of a file that is gone.
    document.getElementById(`lazy-file-notice-${fileId}`)?.remove();
    this.derivedByFile.delete(fileId);
    this._clearDataToolDefinitions?.(fileId);
    this._expandedFileTransforms.delete(fileId);
    this._clearVariableSelection();

    // Reflect the close synchronously before storage cleanup can block.
    const newActiveId = this.plotManager.activeFileId;
    if (newActiveId) {
        const d = this.plotManager.files.get(newActiveId)?.data;
        if (d?.tree) this.renderVariablesTree(d.tree);
        else this.renderVariablesTree(null);
    } else {
        this.renderVariablesTree(null);
        this._syncStartScreen();
    }
    if (!options.cascade) this._resetLayoutWhenNoFilesLeft();
    this._updateTopBar();
    this._renderFilesList();
    this._updateActionButtons();

    // Drop the DuckDB temp table + file handle after the visible UI is gone.
    // Safe no-op on eager / non-DuckDB data.
    if (lazyData?._duckdb?.source) {
        try { await lazyData._duckdb.source.release(lazyData); } catch (_) { /* ignore */ }
    }
    if (fileEntry?.temporaryParquetPath && typeof globalThis.omvDesktop?.deleteTemporaryParquet === 'function') {
        try {
            const result = await globalThis.omvDesktop.deleteTemporaryParquet({ path: fileEntry.temporaryParquetPath });
            if (result?.ok === false) console.warn('[parquet] could not delete temporary file:', result.message || result);
        } catch (err) {
            console.warn('[parquet] could not delete temporary file:', err?.message || err);
        }
    }

    await this._releaseQueryEngineIfIdle();
};

/**
 * Give the query engine's memory back once nothing is using it.
 *
 * DuckDB runs on WebAssembly, and a WebAssembly memory can only ever grow.
 * Once it has stretched to hold a large file it stays that size for the life
 * of the page: dropping the tables frees space *inside* it, and returns none
 * of it to the browser. Closing every file and then finding that the next one
 * will not open is what that looks like from the outside.
 *
 * Nothing was calling shutdown(), so the only way to get that memory back was
 * to reload the page. With no files left there is nothing to lose by tearing
 * the engine down; the next file that needs it pays about a second to start it
 * again, which is what opening the first file already costs.
 */
proto._releaseQueryEngineIfIdle = async function() {
    if (this.files.size > 0 || !this._duckdbSource) return;
    const source = this._duckdbSource;
    this._duckdbSource = null;
    try {
        await source.shutdown();
    } catch (err) {
        console.warn('[duckdb] could not shut the query engine down:', err?.message || err);
    }
};

proto.setActiveFile = function(fileId) {
    if (!this.files.has(fileId)) return;
    // The map belongs to its file, and keeps its tab: picking another file
    // goes to a tab of plots. Settled when the promise returned is.
    const settled = this._gridded?.visibleFileId && this._gridded.visibleFileId !== fileId
        ? this._griddedLeaveMap() : undefined;
    this.plotManager.setActiveFile(fileId);
    this._clearVariableSelection();
    const d = this.plotManager.files.get(fileId)?.data;
    if (d) this.renderVariablesTree(d.tree);
    this._updateActionButtons();
    this._updateTopBar();
    this._renderFilesList();
    return settled;
};

proto._updateTopBar = function() {
    // The active file is shown in the sidebar, so the top bar no longer mirrors
    // it. The phone layout has no sidebar on screen, so its app bar does.
    this._compactUpdateAppBar?.();
};

proto._updateActionButtons = function() {
    const hasFiles = this.files.size > 0;
    document.getElementById('reload-file').disabled  = !hasFiles;
    document.getElementById('auto-zoom').disabled    = !hasFiles;
    document.getElementById('clear-plots').disabled  = !hasFiles;
    // Nothing to reset while the app is empty (#49): every panel is already
    // blank, so the button only offered a confirmation with no work behind it.
    document.getElementById('reset-layout').disabled = !hasFiles;
    // A derived variable is a formula over a file's signals: with no file the
    // form could only be filled with names that do not exist. Its tooltip says
    // what is missing, and a form left open when the last file closes goes.
    const derivedButton = document.getElementById('derived-toggle');
    if (derivedButton) {
        derivedButton.disabled = !hasFiles;
        const titleKey = hasFiles ? 'derivedNewVariableTitle' : 'derivedNewVariableNeedsFile';
        derivedButton.setAttribute('data-i18n-title', titleKey);
        derivedButton.title = i18n.t(titleKey);
    }
    if (!hasFiles && document.getElementById('derived-form')?.classList.contains('collapsed') === false) {
        this._toggleDerivedForm?.(false);
    }
    // The data tools too: every one of them works on a file's signals. A tool
    // left open when the last file closes is put away with its draft.
    const toolSelect = document.getElementById('data-tool-select');
    if (toolSelect) {
        toolSelect.disabled = !hasFiles;
        if (hasFiles) {
            toolSelect.removeAttribute('data-i18n-title');
            toolSelect.removeAttribute('title');
        } else {
            toolSelect.setAttribute('data-i18n-title', 'dataToolNeedsFile');
            toolSelect.title = i18n.t('dataToolNeedsFile');
            if (toolSelect.value) {
                this._exitDataToolEditing?.();
                this._clearDataToolDraft?.();
                this._syncDataTools?.();
            }
        }
        this._syncDataToolGallery?.();
    }
    this._updateLiveUpdateTopBar?.();
    const reloadModeToggle = document.getElementById('reload-as-version-toggle');
    const reloadModeSwitch = document.getElementById('reload-as-version-switch');
    if (reloadModeToggle) reloadModeToggle.disabled = !hasFiles;
    if (reloadModeSwitch) reloadModeSwitch.classList.toggle('disabled', !hasFiles);
};

/**
 * Closing the last file takes the arrangement with it.
 *
 * A split grid only means something while there are signals to put in it: kept
 * across an empty app it hands the next file panels it never asked for, and
 * leaves 'Reset layout' -- now disabled -- as the only way back. Silent on
 * purpose: every panel is empty by the time we get here, so there is nothing
 * to confirm and nothing to lose.
 */
// The start screen covers the plots. It is there while there is nothing to
// plot: no file, and no Python panel, whose variables are drawn by dragging
// them onto a plot, which has to be in sight.
proto._syncStartScreen = function() {
    if (typeof document === 'undefined') return;
    const show = this.files.size === 0 && !this._pythonPanel?.open;
    document.getElementById('drop-zone')?.classList.toggle('active', show);
};

proto._resetLayoutWhenNoFilesLeft = function() {
    if (this.files.size > 0) return;
    if (this.layoutManager?.root?.type !== 'split') return;
    this.layoutManager.reset();
};

/**
 * A file the app built rather than read: it has bytes on demand and nothing on
 * disk behind them.
 *
 * The distinction matters because nothing else in the row shows it. A resampled
 * file looks exactly like a loaded one — same name, same variables, same plots —
 * and disappears when the tab closes.
 */
proto._isInMemoryFile = function(entryData) {
    return typeof entryData?.syntheticBytes === 'function'
        && !entryData.file
        && !entryData.buffer
        && !entryData.localPath;
};

/**
 * Write one of those files out.
 *
 * Two branches, the same pair the Parquet conversion already faces: a real save
 * dialog where the browser offers one (the user picks the path and the write is
 * confirmed), a download where it does not — Firefox, Safari. Either way the
 * badge stays: a copy on disk is not the same as this file being backed by one,
 * and reloading the app would still lose it.
 */
proto.saveInMemoryFile = async function(fileId, { download = false, fileName = null } = {}) {
    const entry = this.files.get(fileId);
    if (!this._isInMemoryFile(entry)) return false;

    const extension = entry.extension || '.csv';
    const base = this._safeFileName(this._fileBaseName(fileName || this._fileDisplayName(entry)));
    const filename = base.toLowerCase().endsWith(extension) ? base : `${base}${extension}`;

    try {
        // A lazy dataset reads its table a chunk at a time into a Blob (no
        // limit but the disk's), behind the busy overlay with its row count;
        // anything else gives its bytes.
        let blob;
        if (typeof entry.syntheticBlob === 'function') {
            const overlay = this._showBusyOverlay?.({ title: i18n.t('csvExportBuilding') }) || null;
            try {
                blob = await entry.syntheticBlob({
                    onRows: rows => overlay?.progress(i18n.t('csvExportProgressRows').replace('{done}', i18n.formatNumber(rows))),
                });
            } finally {
                overlay?.close();
            }
        } else {
            blob = new Blob([await entry.syntheticBytes()], { type: 'text/csv' });
        }
        // An assistant's call has no click to open a save dialog with (the
        // browser asks for one): the copy goes where downloads go.
        const picker = download ? null : globalThis.showSaveFilePicker;
        if (typeof picker === 'function') {
            let handle;
            try {
                handle = await picker({
                    suggestedName: filename,
                    types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
                });
            } catch (err) {
                // Backing out of the dialog is a decision, not a failure.
                if (err?.name === 'AbortError') return false;
                throw err;
            }
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            entry.savedCopyName = handle.name || filename;
        } else {
            this._downloadBlob(blob, filename);
            entry.savedCopyName = filename;
        }
    } catch (err) {
        await Modal.alert(
            i18n.t('fileInMemorySaveFailedTitle'),
            i18n.t('fileInMemorySaveFailed')
                .replace('{name}', filename)
                .replace('{error}', err?.message || String(err)),
            { icon: '⬇' },
        );
        return false;
    }

    // The tooltip is where the row says what it knows about the file, so that is
    // where "a copy went out" belongs.
    this._renderFilesList();
    return true;
};

proto._renderFilesList = function() {
    // Every change to what a file shows comes through here: what Python made
    // of a file that changed is marked out of date (python-plot-methods.js).
    this._pythonCheckStale?.();
    const list = document.getElementById('files-list');
    const count = document.getElementById('files-count');
    if (count) count.textContent = `(${this.files.size})`;
    list.innerHTML = '';
    // A derived dataset is drawn under its source, indented; only an orphan
    // (its source closed out from under it) stands on its own.
    const rendered = new Set();
    const renderWithDatasets = (fileId, entryData, depth, options = {}) => {
        if (rendered.has(fileId)) return;
        rendered.add(fileId);
        list.appendChild(this._renderFileListItem(fileId, entryData, depth, options));
        for (const [childId, childEntry] of this._derivedDatasetsOf?.(fileId) || []) {
            renderWithDatasets(childId, childEntry, depth + 1);
        }
    };
    // The sheets of one workbook are one item: the workbook, with its sheets
    // under it. Drawn where its first open sheet would have been.
    const renderedWorkbooks = new Set();
    for (const [fileId, entryData] of this.files) {
        const recipe = this._derivedDatasetRecipe?.(entryData);
        if (recipe && this.files.has(recipe.sourceFileId)) continue;
        const workbookKey = recipe ? null : this._excelWorkbookKeyOf(entryData);
        if (workbookKey) {
            if (renderedWorkbooks.has(workbookKey)) continue;
            renderedWorkbooks.add(workbookKey);
            this._renderExcelWorkbookGroup(list, workbookKey, renderWithDatasets);
            continue;
        }
        renderWithDatasets(fileId, entryData, 0);
    }
    // On a phone the time-axis panel is a page of its own, outside the list.
    this._compactRefreshTimeAxisPage?.();
    this._griddedSyncReturnButton?.();
};

// ── Workbooks with several sheets ───────────────────────────────────────────
//
// Each open sheet is still a dataset of its own (its plots, transforms and
// parsing profile belong to it), but the list shows the workbook once with
// its sheets under it. Every sheet with data is listed, open or not; picking
// one that is not open yet reads it then.

proto._newExcelWorkbookKey = function() {
    const random = globalThis.crypto?.randomUUID?.()
        || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `wb-${random}`;
};

proto._excelSheetInventory = function(sheets = []) {
    return (sheets || []).map(sheet => ({
        name: String(sheet?.name ?? ''),
        empty: !!sheet?.empty,
        hidden: !!sheet?.hidden,
        rowCount: Number.isFinite(sheet?.rowCount) ? sheet.rowCount : null,
        colCount: Number.isFinite(sheet?.colCount) ? sheet.colCount : null,
    }));
};

proto._excelWorkbookKeyOf = function(entry) {
    const excel = entry?.excel;
    return excel?.workbookKey && Array.isArray(excel.sheets) ? excel.workbookKey : null;
};

/** The open sheets of a workbook, in the order they were opened. */
proto._excelWorkbookMembers = function(workbookKey) {
    const members = [];
    if (!workbookKey) return members;
    for (const [fileId, entry] of this.files) {
        if (this._derivedDatasetRecipe?.(entry)) continue;
        if (this._excelWorkbookKeyOf(entry) === workbookKey) members.push([fileId, entry]);
    }
    return members;
};

proto._excelWorkbookBaseName = function(entry) {
    return this._fileBaseName(entry?.file?.name || '') || entry?.name || '';
};

// The sheet's own name in the list: the workbook's is on the row above. A
// second version of a sheet keeps whatever its name adds after the sheet.
proto._excelSheetRowLabel = function(entry) {
    const prefix = `${this._excelWorkbookBaseName(entry)} — `;
    const name = String(entry?.name || '');
    if (name.startsWith(prefix) && name.length > prefix.length) return name.slice(prefix.length);
    return entry?.excel?.sheetName || this._fileDisplayName(entry);
};

proto._renderExcelWorkbookGroup = function(list, workbookKey, renderWithDatasets) {
    const members = this._excelWorkbookMembers(workbookKey);
    if (!members.length) return;
    const [firstId, firstEntry] = members[0];
    // Every member carries the inventory taken when the workbook was opened;
    // the longest one wins should a reload have changed it.
    const inventory = members
        .map(([, entry]) => entry.excel.sheets)
        .reduce((best, sheets) => (sheets.length > best.length ? sheets : best), []);
    const memberIds = members.map(([id]) => id);
    const containsActive = memberIds.includes(this.activeFileId);
    const workbookName = `${this._excelWorkbookBaseName(firstEntry)}${firstEntry.extension || ''}`;

    // Header: the workbook itself.
    const headerItem = document.createElement('div');
    headerItem.className = 'file-list-item file-workbook-group';
    const header = document.createElement('div');
    header.className = 'file-entry file-workbook-header' + (containsActive ? ' contains-active' : '');
    header.dataset.workbookKey = workbookKey;

    const icon = document.createElement('span');
    icon.className = 'file-workbook-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg viewBox="0 0 24 24" focusable="false"><rect x="3.5" y="3.5" width="17" height="17" rx="2" fill="none" stroke-width="1.8"/><path d="M3.5 9h17M3.5 14.5h17M9.5 3.5v17" fill="none" stroke-width="1.6"/></svg>';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'file-entry-name';
    nameSpan.textContent = workbookName;
    nameSpan.title = this._fileEntryTooltip(firstEntry).replace(this._fileDisplayName(firstEntry), workbookName);
    nameSpan.addEventListener('click', () => {
        if (!containsActive) this.setActiveFile(firstId);
    });

    const sheetCount = inventory.filter(sheet => !sheet.empty).length;
    const countBadge = document.createElement('span');
    countBadge.className = 'file-entry-type file-workbook-sheet-count';
    countBadge.textContent = i18n.t('excelWorkbookSheetCount').replace('{count}', String(sheetCount));
    countBadge.title = i18n.t('excelWorkbookSheetCountTooltip')
        .replace('{open}', String(members.length))
        .replace('{count}', String(sheetCount));

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'file-entry-close';
    closeBtn.textContent = 'x';
    closeBtn.title = i18n.t('excelWorkbookClose');
    closeBtn.setAttribute('aria-label', i18n.t('excelWorkbookClose'));
    closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeExcelWorkbook(workbookKey);
    });

    header.append(icon, nameSpan, countBadge, closeBtn);
    headerItem.appendChild(header);
    list.appendChild(headerItem);

    // Sheets: open ones as full file rows, the others as a row that opens them.
    const bySheet = new Map();
    for (const [fileId, entry] of members) {
        const name = entry.excel?.sheetName || '';
        if (!bySheet.has(name)) bySheet.set(name, []);
        bySheet.get(name).push([fileId, entry]);
    }
    for (const sheet of inventory) {
        if (sheet.empty) continue;
        const open = bySheet.get(sheet.name);
        bySheet.delete(sheet.name);
        if (open?.length) {
            for (const [fileId, entry] of open) {
                renderWithDatasets(fileId, entry, 1, { label: this._excelSheetRowLabel(entry), sheet: true });
            }
        } else {
            list.appendChild(this._renderExcelUnopenedSheetRow(firstId, sheet));
        }
    }
    // A sheet the inventory does not know about (renamed in the file since,
    // say) is still open, and still listed.
    for (const open of bySheet.values()) {
        for (const [fileId, entry] of open) {
            renderWithDatasets(fileId, entry, 1, { label: this._excelSheetRowLabel(entry), sheet: true });
        }
    }
};

proto._renderExcelUnopenedSheetRow = function(anchorFileId, sheet) {
    const item = document.createElement('div');
    item.className = 'file-list-item file-list-item-derived file-list-item-sheet';
    item.style.setProperty('--file-depth', '1');

    const row = document.createElement('div');
    row.className = 'file-entry file-entry-sheet-unopened';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    const tooltip = [i18n.t('excelSheetOpenTooltip').replace('{sheet}', sheet.name)];
    if (Number.isFinite(sheet.rowCount) && Number.isFinite(sheet.colCount)) {
        tooltip.push(`${sheet.rowCount} × ${sheet.colCount}`);
    }
    row.title = tooltip.join('\n');

    const mark = document.createElement('span');
    mark.className = 'file-entry-derived-mark';
    mark.textContent = '↳';
    mark.setAttribute('aria-hidden', 'true');

    const nameSpan = document.createElement('span');
    nameSpan.className = 'file-entry-name';
    nameSpan.textContent = sheet.name;

    const hiddenBadge = document.createElement('span');
    hiddenBadge.className = 'file-entry-type file-entry-sheet-hidden';
    hiddenBadge.textContent = i18n.t('excelSheetHidden');
    hiddenBadge.hidden = !sheet.hidden;

    const openMark = document.createElement('span');
    openMark.className = 'file-entry-sheet-open';
    openMark.textContent = '+';
    openMark.setAttribute('aria-hidden', 'true');

    row.append(mark, nameSpan, hiddenBadge, openMark);
    const open = () => this.openExcelSheet(anchorFileId, sheet.name);
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
        }
    });
    item.appendChild(row);
    return item;
};

/**
 * Open another sheet of a workbook that is already in the list, and make it
 * the active dataset. A sheet already open is just made active.
 */
proto.openExcelSheet = async function(anchorFileId, sheetName) {
    const anchor = this.files.get(anchorFileId);
    const workbookKey = this._excelWorkbookKeyOf(anchor);
    if (!workbookKey || !sheetName) return null;
    const existing = this._excelWorkbookMembers(workbookKey)
        .find(([, entry]) => entry.excel?.sheetName === sheetName);
    if (existing) {
        this.setActiveFile(existing[0]);
        return { fileId: existing[0] };
    }
    if (this._excelSheetOpening) return null;
    this._excelSheetOpening = true;
    const loadToken = createLoadToken();
    const workbookName = `${this._excelWorkbookBaseName(anchor)}${anchor.extension || ''}`;
    try {
        this._showFileLoadingOverlay(1, loadToken);
        this._updateFileLoadingOverlay(1, 1, `${workbookName} — ${sheetName}`, anchor.file?.size);
        await this._waitForNextPaint();
        const result = await this.loadFile(anchor.file || null, {
            fileHandle: anchor.fileHandle || null,
            localPath: anchor.localPath || '',
            excelSheetName: sheetName,
            excelSheetNames: anchor.excel.sheetNames || null,
            excelAppendSheetName: true,
            excelWorkbook: { workbookKey, sheets: anchor.excel.sheets },
            // The workbook was let through the size check when it was opened.
            allowOversized: true,
            deferUi: true,
            loadToken,
        });
        if (!result?.fileId) return null;
        this.setActiveFile(result.fileId);
        this._hideFileLoadingOverlay(loadToken);
        await this._showDatetimeAxisWarningIfNeeded(result.fileId, result.data);
        return result;
    } finally {
        this._hideFileLoadingOverlay(loadToken);
        this._excelSheetOpening = false;
    }
};

/** Close every open sheet of a workbook, with one question for all of them. */
proto.closeExcelWorkbook = async function(workbookKey) {
    const ids = this._excelWorkbookMembers(workbookKey).map(([id]) => id);
    if (!ids.length) return;
    const plotted = ids.some(id => this.plotManager.hasTracesForFile(id));
    if (plotted && !(await Modal.confirm(i18n.t('closeFileWarning'), { icon: '⚠️' }))) return;
    for (const id of ids) {
        await this.removeFile(id, { confirmed: true });
    }
};

proto._renderFileListItem = function(fileId, entryData, depth = 0, options = {}) {
    {
        const item = document.createElement('div');
        item.className = 'file-list-item' + (depth > 0 ? ' file-list-item-derived' : '');
        if (depth > 0) item.style.setProperty('--file-depth', String(depth));
        const recipe = this._derivedDatasetRecipe?.(entryData);

        const entry = document.createElement('div');
        entry.className = 'file-entry' +
            (fileId === this.activeFileId ? ' active' : '') +
            (this._isFileTransformActive(entryData.transform) ? ' transformed' : '');
        entry.dataset.fileId = fileId;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'file-entry-name';
        nameSpan.textContent = options.label || this._fileDisplayName(entryData);
        nameSpan.title = this._fileEntryTooltip(entryData);
        nameSpan.addEventListener('click', () => this.setActiveFile(fileId));
        if (options.sheet) item.classList.add('file-list-item-sheet');

        // The mark that says "built from the file above": drawn ahead of the
        // name so the indentation reads as a relationship, not as a stray gap.
        const derivedMark = document.createElement('span');
        derivedMark.className = 'file-entry-derived-mark';
        derivedMark.textContent = '↳';
        derivedMark.setAttribute('aria-hidden', 'true');
        derivedMark.hidden = depth === 0;

        const derivedBadge = document.createElement('span');
        derivedBadge.className = 'file-entry-type file-entry-derived';
        derivedBadge.textContent = i18n.t('derivedDatasetBadge');
        derivedBadge.hidden = !recipe;
        if (recipe) {
            const sourceEntry = this.files.get(recipe.sourceFileId);
            derivedBadge.title = i18n.t('derivedDatasetTooltip')
                .replace('{source}', sourceEntry ? this._fileDisplayName(sourceEntry) : '?')
                .replace('{recipe}', this._derivedDatasetDescription?.(recipe) || recipe.tool);
        }
        derivedBadge.addEventListener('click', () => this.setActiveFile(fileId));

        // A dataset the app created: the badge says so, and what it was made
        // from — the axis, each signal's formula and its seed.
        const generatedRecipe = this._generatedRecipe?.(entryData);
        const generatedBadge = document.createElement('span');
        generatedBadge.className = 'file-entry-type file-entry-derived file-entry-generated';
        generatedBadge.textContent = i18n.t('generatedBadge');
        generatedBadge.hidden = !generatedRecipe;
        if (generatedRecipe) {
            generatedBadge.title = this._generatedTooltip(fileId);
            nameSpan.title = generatedBadge.title;
        }
        generatedBadge.addEventListener('click', () => this.setActiveFile(fileId));
        // The dataset opened again in the page that made it: its axis and its
        // signals, to change or to add to.
        const generatedEdit = document.createElement('button');
        generatedEdit.type = 'button';
        generatedEdit.className = 'file-entry-generated-edit';
        generatedEdit.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 20h4l10.5-10.5-4-4L4 16v4Z"/><path d="M13.5 6.5l4 4"/></svg>';
        generatedEdit.title = i18n.t('generatedEdit');
        generatedEdit.setAttribute('aria-label', i18n.t('generatedEdit'));
        generatedEdit.hidden = !generatedRecipe || generatedRecipe.family !== 'signals';
        generatedEdit.addEventListener('click', (e) => {
            e.stopPropagation();
            this.openCreateData({ fileId });
        });

        // The dataset as a link: whoever opens it gets these very numbers.
        const generatedLink = document.createElement('button');
        generatedLink.type = 'button';
        generatedLink.className = 'file-entry-generated-link';
        generatedLink.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
        generatedLink.title = i18n.t('shareLinkCopyTitle');
        generatedLink.setAttribute('aria-label', i18n.t('shareLinkCopy'));
        generatedLink.hidden = !generatedRecipe || generatedRecipe.family !== 'signals';
        generatedLink.addEventListener('click', (e) => {
            e.stopPropagation();
            this.copyGeneratedDatasetLink(fileId);
        });

        const typeLabel = this._fileTypeLabel(entryData, fileId);
        const typeBadge = document.createElement('span');
        typeBadge.className = 'file-entry-type';
        typeBadge.textContent = typeLabel;
        typeBadge.title = this._fileTypeTooltip(entryData, fileId, typeLabel);
        typeBadge.classList.toggle('file-entry-type-warning', this._fileTypeHasWarnings(entryData, fileId));
        typeBadge.hidden = !typeLabel;
        typeBadge.addEventListener('click', () => this.setActiveFile(fileId));

        // A file with no bytes on disk behind it says so, and offers the way out
        // right next to the statement.
        const inMemory = this._isInMemoryFile(entryData);
        const memoryBadge = document.createElement('span');
        memoryBadge.className = 'file-entry-type file-entry-memory';
        memoryBadge.textContent = i18n.t('fileInMemoryBadge');
        memoryBadge.title = entryData.savedCopyName
            ? `${i18n.t('fileInMemoryTooltip')}\n${i18n.t('fileInMemorySavedCopy').replace('{name}', entryData.savedCopyName)}`
            : i18n.t('fileInMemoryTooltip');
        // A derived dataset's badge already says it is computed (and its tooltip
        // that it is not on disk); two badges on a narrow row hid the name.
        // So does the badge of a dataset of Python variables.
        memoryBadge.hidden = !inMemory || !!recipe || !!generatedRecipe || !!entryData.python;
        memoryBadge.addEventListener('click', () => this.setActiveFile(fileId));

        // Drawn rather than typed: ⤓ as a glyph comes out hairline thin at this
        // size and disappears among the other controls, which is the opposite of
        // what a button resolving a warning should do.
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'file-entry-save';
        saveBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 3h4v7h4l-6 6.5L6 10h4V3Z"/><path d="M4.5 18.5h15V21h-15z"/></svg>';
        saveBtn.title = i18n.t('fileInMemorySaveTitle');
        saveBtn.setAttribute('aria-label', i18n.t('fileInMemorySaveTitle'));
        saveBtn.hidden = !inMemory;
        saveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.saveInMemoryFile(fileId);
        });

        const lazyIndicator = document.createElement('span');
        lazyIndicator.className = 'file-entry-lazy-indicator';
        lazyIndicator.textContent = '☘️';
        lazyIndicator.title = i18n.t('lazyFileIndicatorTooltip');
        lazyIndicator.setAttribute('role', 'img');
        lazyIndicator.setAttribute('aria-label', i18n.t('lazyFileIndicatorTooltip'));
        lazyIndicator.hidden = !this.plotManager.files.get(fileId)?.data?._duckdb;

        // A clock, not a gear: what the panel under it changes is the file's
        // TIME axis — shift it, scale it, reindex it. The caret says the
        // button opens something and which way it will go, and the pressed
        // state is a solid fill (see .file-entry-transform in content.css),
        // because a framed outline on an already highlighted row read as "not
        // pressed" and left no way back in sight. The phone layout names the
        // same action with the same clock (compact-methods.js).
        const transformBtn = document.createElement('button');
        transformBtn.type = 'button';
        transformBtn.className = 'file-entry-transform';
        transformBtn.innerHTML = '<svg class="file-entry-transform-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
            + '<circle cx="12" cy="12" r="8.6" fill="none" stroke-width="1.8"/>'
            + '<path d="M12 6.8V12l3.4 2.2" fill="none" stroke-width="1.8" stroke-linecap="round"/>'
            + '</svg>'
            + '<svg class="file-entry-transform-caret" viewBox="0 0 10 10" aria-hidden="true" focusable="false">'
            + '<path d="M1.6 3.4 5 6.8l3.4-3.4" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
            + '</svg>';
        this._syncFileTransformButton(transformBtn, this._expandedFileTransforms.has(fileId));
        transformBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._toggleFileTransformPanel(fileId);
        });

        const csvParsingBtn = document.createElement('button');
        csvParsingBtn.className = 'file-entry-csv-parsing';
        csvParsingBtn.textContent = '▦';
        csvParsingBtn.title = i18n.t('csvPreviewAction');
        csvParsingBtn.setAttribute('aria-label', i18n.t('csvPreviewAction'));
        // A computed dataset was never parsed: there is nothing to adjust, and
        // its curve is already on a panel.
        csvParsingBtn.hidden = !!recipe || !this._isCsvTextEntry(entryData, fileId);
        csvParsingBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.adjustCsvParsing(fileId);
        });

        const matArraysBtn = document.createElement('button');
        matArraysBtn.type = 'button';
        matArraysBtn.className = 'file-entry-mat-arrays';
        matArraysBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3.5" y="4" width="12" height="12" rx="1.5"/><path d="M7.5 4v12M11.5 4v12M3.5 8h12M3.5 12h12M19 13v8M15 17h8"/></svg>';
        matArraysBtn.title = i18n.t('matSelectArraysAction');
        matArraysBtn.setAttribute('aria-label', i18n.t('matSelectArraysAction'));
        matArraysBtn.hidden = this.plotManager.files.get(fileId)?.data?.metadata?.source !== 'matlab'
            || !Array.isArray(this.plotManager.files.get(fileId)?.data?.metadata?.matlab?.selectedIds);
        matArraysBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.adjustMatlabArrays(fileId);
        });

        const liveIndicator = document.createElement('span');
        liveIndicator.className = 'file-entry-live-indicator';
        liveIndicator.title = i18n.t('liveUpdateIndicator');
        liveIndicator.setAttribute('role', 'img');
        liveIndicator.setAttribute('aria-label', i18n.t('liveUpdateIndicator'));
        liveIndicator.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.75 10h-2.1A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h8V3l-3.35 3.35Z"/></svg>';

        // Phone layout only: the row's small buttons are gathered on one page.
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'file-entry-more';
        // Three drawn dots: the ⋯ character is a hairline at any size.
        moreBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/></svg>';
        moreBtn.title = i18n.t('compactFileActions');
        moreBtn.setAttribute('aria-label', i18n.t('compactFileActions'));
        moreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._compactOpenFileActions?.(fileId, entry);
        });

        // A gridded dataset reopens its map from here.
        const mapBtn = document.createElement('button');
        mapBtn.type = 'button';
        mapBtn.className = 'file-entry-map';
        mapBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5" fill="none" stroke-width="1.8"/><path d="M3.5 12h17M12 3.5c2.6 2.6 2.6 14.4 0 17M12 3.5c-2.6 2.6-2.6 14.4 0 17" fill="none" stroke-width="1.6"/></svg><span></span>';
        mapBtn.querySelector('span').textContent = i18n.t('griddedMapButton');
        mapBtn.title = i18n.t('griddedShowMap');
        mapBtn.setAttribute('aria-label', i18n.t('griddedShowMap'));
        mapBtn.hidden = !entryData.gridded;
        mapBtn.classList.toggle('active', !!entryData.gridded && this._gridded?.visibleFileId === fileId);
        mapBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this._gridded?.visibleFileId === fileId) {
                // Pressed here: no need to point at it.
                this._griddedCloseMap({ pointAtButton: false });
                return;
            }
            // On a phone the Data sheet covers half the map: it gives way.
            if (this._compact?.sheet) this._closeCompactSheet();
            this._openGriddedMap(fileId);
        });

        const closeBtn = document.createElement('button');
        closeBtn.className = 'file-entry-close';
        closeBtn.textContent = 'x';
        closeBtn.title = i18n.t('closeFile');
        closeBtn.addEventListener('click', (e) => { e.stopPropagation(); this.removeFile(fileId); });

        entry.appendChild(derivedMark);
        entry.appendChild(nameSpan);
        entry.appendChild(typeBadge);
        entry.appendChild(derivedBadge);
        entry.appendChild(generatedBadge);
        entry.appendChild(generatedEdit);
        entry.appendChild(generatedLink);
        entry.appendChild(memoryBadge);
        entry.appendChild(lazyIndicator);
        if (entryData.liveUpdate?.enabled) entry.appendChild(liveIndicator);
        // Ahead of the format-specific controls: it is about whether the file
        // exists at all, not about how it is read.
        entry.appendChild(saveBtn);
        entry.appendChild(csvParsingBtn);
        entry.appendChild(matArraysBtn);
        entry.appendChild(mapBtn);
        entry.appendChild(transformBtn);
        entry.appendChild(closeBtn);
        entry.appendChild(moreBtn);
        item.appendChild(entry);
        if (this._expandedFileTransforms.has(fileId) && !this._compactIsActive?.()) {
            item.appendChild(this._renderFileTransformPanel(fileId, entryData));
        }
        return item;
    }
};

proto._fileTypeLabel = function(_entry, fileId = null) {
    // Made of Python variables; out of date once a file they came from changed
    // (short: the dataset's name already says Python, and the row is narrow).
    if (_entry?.python) return i18n.t(_entry.python.stale ? 'fileTypePythonStale' : 'fileTypePython');
    const metadata = fileId ? this.plotManager.files.get(fileId)?.data?.metadata : null;
    if (metadata?.format === 'gridded-netcdf') return i18n.t('fileTypeGriddedNetcdf');
    if (metadata?.format === 'pypsa-netcdf' || metadata?.source === 'pypsa') {
        return i18n.t('fileTypePypsaNetcdf');
    }
    if (metadata?.format === 'generic-netcdf' || metadata?.source === 'netcdf') {
        return i18n.t('fileTypeGenericNetcdf');
    }
    if (metadata?.format === 'pandas-pickle' || metadata?.source === 'pandas') {
        return i18n.t('fileTypePandasPickle');
    }
    if (metadata?.format === 'audio' || metadata?.source === 'audio') {
        return i18n.t('fileTypeAudio')
            .replace('{format}', metadata.audio?.containerLabel || '?')
            .replace('{rate}', String(metadata.audio?.sampleRate || 0));
    }
    if (metadata?.source === 'matlab') {
        return i18n.t('fileTypeMatlab').replace('{version}', metadata.matVersion || '?');
    }
    if (metadata?.format === 'microcap' || metadata?.source === 'microcap') {
        return i18n.t('fileTypeMicroCap');
    }
    return '';
};

proto._fileTypeHasWarnings = function(_entry, fileId = null) {
    const metadata = fileId ? this.plotManager.files.get(fileId)?.data?.metadata : null;
    return !!_entry?.python?.stale
        || Number(metadata?.skippedDynamicCount || metadata?.skippedDynamic?.length || 0) > 0
        || Number(metadata?.partialVariablesCount || metadata?.partialVariables?.length || 0) > 0
        || Number(metadata?.skippedVariablesCount || metadata?.skippedVariables?.length || 0) > 0
        || Number(metadata?.skippedColumnsCount || metadata?.skippedColumns?.length || 0) > 0
        || Number(metadata?.precisionLossCount || metadata?.precisionWarnings?.length || 0) > 0
        || Number(metadata?.duplicateColumnCount || metadata?.duplicateColumns?.length || 0) > 0;
};

proto._fileTypeTooltip = function(_entry, fileId = null, fallback = '') {
    if (_entry?.python) return this._pythonDatasetTooltip?.(_entry) || fallback;
    const metadata = fileId ? this.plotManager.files.get(fileId)?.data?.metadata : null;
    const skipped = Number(metadata?.skippedDynamicCount || metadata?.skippedDynamic?.length || 0);
    if ((metadata?.format === 'pypsa-netcdf' || metadata?.source === 'pypsa') && skipped > 0) {
        return `${fallback}\n${i18n.t('fileTypePypsaSkippedDynamic').replace('{count}', String(skipped))}`;
    }
    if (metadata?.format === 'generic-netcdf' || metadata?.source === 'netcdf') {
        // Two different things, and folding them into one count said the wrong
        // one: a variable that could not be aligned is missing, a partially
        // loaded one is present and thinned.
        const skippedNetcdf = Number(metadata?.skippedVariablesCount || metadata?.skippedVariables?.length || 0);
        const partial = Number(metadata?.partialVariablesCount || metadata?.partialVariables?.length || 0);
        const lines = [fallback].filter(Boolean);
        if (partial > 0) lines.push(i18n.t('fileTypeNetcdfPartialVariables').replace('{count}', String(partial)));
        if (skippedNetcdf > 0) lines.push(i18n.t('fileTypeNetcdfSkippedVariables').replace('{count}', String(skippedNetcdf)));
        if (lines.length > 1) return lines.join('\n');
    }
    if (metadata?.format === 'pandas-pickle' || metadata?.source === 'pandas') {
        const lines = [fallback].filter(Boolean);
        const skippedColumns = Number(metadata?.skippedColumnsCount || metadata?.skippedColumns?.length || 0);
        const precision = Number(metadata?.precisionLossCount || metadata?.precisionWarnings?.length || 0);
        const duplicates = Number(metadata?.duplicateColumnCount || metadata?.duplicateColumns?.length || 0);
        if (skippedColumns > 0) lines.push(i18n.t('picklesSkippedColumns').replace('{count}', String(skippedColumns)));
        if (precision > 0) lines.push(i18n.t('picklePrecisionWarnings').replace('{count}', String(precision)));
        if (duplicates > 0) lines.push(i18n.t('pickleDuplicateColumns').replace('{count}', String(duplicates)));
        return lines.join('\n');
    }
    // The Micro-Cap badge is just the brand; the tooltip says what the file is.
    if (metadata?.format === 'microcap' || metadata?.source === 'microcap') {
        return i18n.t('fileTypeMicroCapTooltip');
    }
    return fallback;
};

/**
 * The stored parsing profile, ready to re-read the file with.
 *
 * One place, because there is one rule and it is easy to forget: a profile the
 * reader confirmed is worth keeping (its header row, its time axis, the types
 * it was told to use), but what a scan of the previous bytes found is not — and
 * a re-read happens exactly when those bytes may have changed. Every reload
 * asks for the profile here; nothing else may take it from the file's metadata
 * and hand it to a parse.
 */
proto._storedCsvProfileForReparse = function(fileId) {
    const stored = this.plotManager.files.get(fileId)?.data?.metadata?.csvProfile || null;
    return stored?.profileSource === 'user' ? csvProfileWithoutScan(stored) : null;
};

proto._defaultFileTransform = function() {
    return { timeDisplayMode: null, calendarTimeFormat: null, timeShift: 0, timeStepMode: null, customTimeStep: '', timeStepOriginMode: null, timeStepOriginDate: '', numericTimeDisplay: null, gain: 1, yOffset: 0, cropStart: null, cropEnd: null };
};

proto._openCsvParsingPreviewForFileObject = async function(file, options = {}) {
    const sampleSegments = options.sampleBuffer
        ? [{ id: 'start', buffer: options.sampleBuffer, offset: 0, bytes: options.sampleBuffer.byteLength || 0, totalSize: options.sampleBuffer.byteLength || 0 }]
        : await this._readCsvPreviewSegments(file, { bytes: CSV_PREVIEW_SEGMENT_BYTES });
    const sampleBuffer = sampleSegments[0]?.buffer;
    if (!sampleBuffer) throw new Error('No CSV sample available.');
    return CsvParsingPreviewDialog.open({
        parser: this.csvParser,
        sampleBuffer,
        sampleSegments,
        loadPreviewSegment: file
            ? (region, bytes) => this._readCsvPreviewSegment(file, region, bytes)
            : null,
        csvProfile: options.csvProfile || null,
        title: options.title || file?.name || '',
        applyLabel: options.applyLabel || '',
    });
};

proto._isCsvTextEntry = function(entry, fileId = null) {
    const extension = entry?.extension || this._fileExtension(entry?.file?.name || '');
    return extension === '.csv'
        || extension === '.txt'
        || (fileId && this.plotManager.files.get(fileId)?.data?.metadata?.csv === true);
};

proto.adjustCsvParsing = async function(fileId) {
    const entry = this.files.get(fileId);
    if (!entry || !this._isCsvTextEntry(entry, fileId)) return;
    // Nothing was parsed: the rows were computed from a recipe.
    if (this._isDerivedDataset?.(entry)) return;
    const displayName = this._fileDisplayName(entry);
    const plotEntry = this.plotManager.files.get(fileId);
    const currentProfile = plotEntry?.data?.metadata?.csvProfile || null;
    const isExcel = this._isExcelExtension(entry.extension);

    try {
        let previewFile = entry.file;
        let previewSampleBuffer = entry.file ? null : entry.buffer;
        if (isExcel) {
            // The dialog must see the converted CSV view, never workbook bytes.
            // Normally cached from the initial load; a miss means seconds of
            // synchronous workbook decoding, so give feedback first.
            const cached = this._hasExcelCsvCache(entry);
            if (!cached) {
                this._showFileLoadingOverlay(1);
                this._updateFileLoadingOverlay(1, 1, displayName, entry.file?.size);
                await this._waitForNextPaint();
            }
            let csvBuffer;
            try {
                ({ csvBuffer } = await this._convertExcelEntryToCsvBuffer(entry));
            } finally {
                if (!cached) this._hideFileLoadingOverlay();
            }
            previewFile = new File([csvBuffer], displayName.replace(/\.[^.]+$/, '.csv'));
            previewSampleBuffer = null;
        }
        const reviewedProfile = await this._openCsvParsingPreviewForFileObject(previewFile, {
            csvProfile: currentProfile,
            sampleBuffer: previewSampleBuffer,
            title: displayName,
        });
        if (!reviewedProfile) return;

        this._showFileLoadingOverlay(1);
        this._updateFileLoadingOverlay(1, 1, displayName, entry.file?.size);
        let data;
        if (isExcel) {
            // Reuses the cached CSV: re-reading the workbook from disk here
            // would block the UI for seconds again (the Reload button covers
            // picking up external file changes).
            const { csvBuffer, sheetName, sheetNames } = await this._convertExcelEntryToCsvBuffer(entry);
            data = await this._parseCsvResultBuffer(displayName, csvBuffer, null, { csvProfile: reviewedProfile });
            data.metadata.excel = { sheetName, sheetNames: sheetNames || entry.excel?.sheetNames || null };
            entry.excel = { ...entry.excel, ...data.metadata.excel };
            this._reapplyDerivedVariables(fileId, data);
            this._reapplyDataToolVariables?.(fileId, data);
            this.plotManager.updateFileData(fileId, data);
            this.plotManager.setActiveFile(fileId);
            this._clearVariableSelection();
            this.renderVariablesTree(data.tree);
            this._renderFilesList();
            this._updateActionButtons();
            await this._showDatetimeAxisWarningIfNeeded(fileId, data);
            return;
        }
        const streamable = this._canParseFromFile(entry.file, entry.extension);
        const latestFile = streamable ? await this._readLatestFileForStreamableReload(entry) : null;
        const buffer = streamable ? null : await this._readLatestBuffer(entry);
        const contentHash = buffer
            ? await this._hashBuffer(buffer)
            : this._fileFingerprint(latestFile || entry.file);
        data = await this._parseCsvResultBuffer(displayName, buffer, latestFile || entry.file, { csvProfile: reviewedProfile });
        this._reapplyDerivedVariables(fileId, data);
        this._reapplyDataToolVariables?.(fileId, data);
        if (latestFile) entry.file = latestFile;
        entry.buffer = buffer;
        entry.contentHash = contentHash;
        this.plotManager.updateFileData(fileId, data);
        this.plotManager.setActiveFile(fileId);
        this._clearVariableSelection();
        this.renderVariablesTree(data.tree);
        this._renderFilesList();
        this._updateActionButtons();
        await this._showDatetimeAxisWarningIfNeeded(fileId, data);
    } catch (err) {
        console.error('Error adjusting CSV parsing:', err);
        await Modal.alert(i18n.t('csvPreviewTitle'), err?.message || String(err), { icon: 'CSV' });
    } finally {
        this._hideFileLoadingOverlay();
    }
};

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

/**
 * The time-axis button, saying which of its two states it is in.
 *
 * Both halves of that: aria-expanded, which the stylesheet turns into a solid
 * fill and a flipped caret, and the tooltip, which stops offering to open a
 * panel that is already open and names the way out instead.
 */
proto._syncFileTransformButton = function(button, expanded) {
    if (!button) return;
    const label = expanded ? i18n.t('fileTransformClose') : i18n.t('fileTransformTitle');
    button.setAttribute('aria-expanded', String(!!expanded));
    button.title = label;
    button.setAttribute('aria-label', label);
};

proto._toggleFileTransformPanel = function(fileId) {
    if (this._expandedFileTransforms.has(fileId)) this._expandedFileTransforms.delete(fileId);
    else this._expandedFileTransforms.add(fileId);
    this._renderFilesList();
};

proto._renderFileTransformPanel = function(fileId, entryData) {
    // Drop any floating help popup left over from a previous render.
    document.querySelectorAll('.file-transform-help-popover').forEach(el => el.remove());
    const transform = this._normalizeFileTransform(entryData.transform);
    const timeVar = this.plotManager?._getTimeVar?.(fileId);
    const isDateTime = timeVar?.timeKind === 'datetime';
    const isIndexTime = timeVar?.timeKind === 'index';
    const isNumericTime = !isDateTime && !isIndexTime;
    const timeDisplayMode = isDateTime
        ? (transform.timeDisplayMode || timeVar.timeDisplayMode || 'calendar')
        : (isNumericTime && transform.timeDisplayMode === 'index' ? 'index' : 'numeric');
    const isIndexAxis = isIndexTime || timeDisplayMode === 'index';
    const indexStepMode = isIndexAxis ? (transform.timeStepMode || timeVar.timeStepMode || 'index') : null;
    let isGeneratedCalendarAxis = isIndexAxis
        && indexStepMode !== 'index'
        && transform.timeStepOriginMode === 'calendar';
    const calendarTimeFormat = transform.calendarTimeFormat || timeVar?.calendarTimeFormat || '24h';
    const panel = document.createElement('div');
    panel.className = 'file-transform-panel'
        + (fileId === this.activeFileId ? ' file-transform-panel-active' : '');
    // Tagged so a transform change can refresh the verdict lines inside it
    // without rebuilding the whole sidebar (_refreshTimeAxisSummary).
    panel.dataset.fileId = fileId;
    panel.addEventListener('click', e => e.stopPropagation());
    const skippedRows = csvSkippedRowCounts(this.plotManager.files.get(fileId)?.data?.metadata);
    if (skippedRows) {
        const skippedHint = document.createElement('div');
        skippedHint.className = 'file-transform-hint csv-skipped-rows-hint';
        skippedHint.textContent = i18n.t('csvSkippedRowsHint')
            .replace('{details}', this._csvSkippedRowsText(skippedRows));
        panel.appendChild(skippedHint);
    }

    // Yellow "?" help button that opens a FLOATING popup (not an in-flow box):
    // the popover is fixed-positioned and lives on <body> only while open, so it
    // overlays the UI near the button instead of pushing the menu around.
    // Shared factory for the small round popover buttons — the yellow "?" help and
    // the amber "⚠" warning both use it. The button toggles a FLOATING popover
    // (fixed-positioned, appended to <body> only while open, so it overlays the UI
    // near the button instead of pushing the menu around).
    const makeTransformPopover = ({ glyph, btnClass, title, bodyHtml }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = btnClass;
        btn.textContent = glyph;
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.setAttribute('aria-expanded', 'false');

        const popover = document.createElement('div');
        popover.className = 'fft-help-popover file-transform-help-popover';
        popover.hidden = true;
        popover.innerHTML = `<div class="file-transform-help-title">${title}</div>${bodyHtml}`;

        const positionPopover = () => {
            const rect = btn.getBoundingClientRect();
            const margin = 8;
            popover.style.maxHeight = '';
            const w = popover.offsetWidth;
            const h = popover.offsetHeight;
            let left = Math.min(rect.left, window.innerWidth - w - margin);
            left = Math.max(margin, left);
            // Below the button; above it only where it fits better there. What
            // does not fit either way scrolls inside the popover.
            const minTop = popoverTopLimit(margin);
            const below = window.innerHeight - margin - (rect.bottom + 6);
            const above = rect.top - 6 - minTop;
            let top = rect.bottom + 6;
            if (h > below && above > below) top = Math.max(minTop, rect.top - 6 - Math.min(h, above));
            popover.style.left = `${left}px`;
            popover.style.top = `${top}px`;
            fitPopoverToViewport(popover, { margin });
        };
        const onDocMouseDown = (event) => {
            if (!popover.contains(event.target) && event.target !== btn) close();
        };
        function close() {
            popover.hidden = true;
            popover.remove();
            btn.setAttribute('aria-expanded', 'false');
            document.removeEventListener('mousedown', onDocMouseDown, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('scroll', close, true);
        }
        // Stop the wrapping <label> from redirecting the click to the input.
        btn.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!popover.hidden) { close(); return; }
            document.body.appendChild(popover);
            popover.hidden = false;
            btn.setAttribute('aria-expanded', 'true');
            positionPopover();
            setTimeout(() => {
                document.addEventListener('mousedown', onDocMouseDown, true);
                window.addEventListener('resize', close);
                window.addEventListener('scroll', close, true);
            }, 0);
        });
        return { btn, popover };
    };
    const makeTransformHelp = (titleKey, bodyKey) => {
        const { btn, popover } = makeTransformPopover({
            glyph: '?',
            btnClass: 'fft-help-btn file-transform-help-btn',
            title: i18n.t(titleKey),
            bodyHtml: i18n.t(bodyKey),
        });
        return { helpBtn: btn, helpPopover: popover };
    };
    // Amber "⚠" next to "Create a row index vector": a static, general caption
    // (no per-file gap detection) spelling out the two assumptions of reindexing.
    const makeReindexWarning = () => makeTransformPopover({
        glyph: '⚠',
        btnClass: 'fft-help-btn file-transform-warning-btn',
        title: i18n.t('reindexWarnTitle'),
        bodyHtml: '<ul>'
            + `<li>${i18n.t('reindexWarnEquidistant')}</li>`
            + `<li>${i18n.t('reindexWarnGaps')}</li>`
            + '</ul>',
    }).btn;

    const makeInput = (key, label, value, placeholder = '0', options = {}) => {
        const wrap = document.createElement('label');
        wrap.className = 'file-transform-field';
        if (options.className) wrap.classList.add(options.className);
        if (options.title) wrap.title = options.title;

        const span = document.createElement('span');
        if (options.help) {
            span.className = 'file-transform-label-with-help';
            const labelText = document.createElement('span');
            labelText.textContent = label;
            if (options.title) labelText.title = options.title;
            const help = makeTransformHelp(options.help.titleKey, options.help.bodyKey);
            span.append(labelText, help.helpBtn);
        } else {
            span.textContent = label;
            if (options.title) span.title = options.title;
        }

        const input = document.createElement('input');
        input.type = options.type || 'number';
        if (options.step) input.step = options.step;
        if (options.lang) input.lang = options.lang;
        if (input.type === 'number') {
            input.step = options.step || 'any';
            input.inputMode = 'decimal';
        }
        input.placeholder = options.placeholder || placeholder;
        if (options.title) input.title = options.title;
        input.value = options.format ? options.format(value) : (value === null || value === undefined ? '' : String(value));
        const commitValue = () => {
            if (options.onCommit) options.onCommit(input.value, input);
            else this._updateFileTransform(fileId, { [key]: input.value });
        };
        let skipNextBlurCommit = false;
        if (options.updateOnChange !== false) input.addEventListener('change', commitValue);
        if (options.commitOnBlur) {
            input.addEventListener('blur', () => {
                if (skipNextBlurCommit) {
                    skipNextBlurCommit = false;
                    return;
                }
                commitValue();
            });
        }
        if (options.onInput) input.addEventListener('input', () => options.onInput(input));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                if (options.updateOnChange === false) {
                    commitValue();
                    if (options.commitOnBlur) {
                        skipNextBlurCommit = true;
                        input.blur();
                    }
                }
                else input.blur();
            }
        });

        wrap.append(span, input);
        wrap.input = input;
        return wrap;
    };

    const stepUnits = ['ps', 'ns', 'us', 'ms', 's', 'min', 'h', 'day', 'year'];
    // The same count the load-time notice used, kept for the panel's own hint:
    // the axis is the file's whatever it says, so this only explains what a
    // reader may be seeing in the curve (#154).
    // `entryData` is the app's file entry (bytes, name, transform); the parsed
    // data — where the count the parser made lives — hangs off plotManager.
    const datetimeRepeats = isDateTime
        ? this._repeatedDatetimeSummary(this.plotManager?.files?.get(fileId)?.data)
        : null;

    const makeCustomStepField = () => {
        const raw = String(transform.customTimeStep || '').trim();
        const match = raw.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(ps|ns|us|ms|s|min|h|day|year)?$/i);
        const wrap = document.createElement('label');
        // Full width so it sits right under the Mode selector; the value and the
        // unit dropdown share one line (see .file-transform-step-row). No help
        // button here — the unit dropdown is self-explanatory.
        wrap.className = 'file-transform-field file-transform-field-wide';
        wrap.title = i18n.t('indexCustomStepTooltip');

        const span = document.createElement('span');
        span.textContent = i18n.t('indexCustomStepLabel');
        span.title = i18n.t('indexCustomStepTooltip');

        const input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.inputMode = 'decimal';
        input.placeholder = '10';
        input.value = match ? match[1] : '';

        const select = document.createElement('select');
        const selectedUnit = match && stepUnits.includes(match[2]?.toLowerCase()) ? match[2].toLowerCase() : (match ? 'ms' : 's');
        select.innerHTML = stepUnits
            .map(unit => `<option value="${unit}"${unit === selectedUnit ? ' selected' : ''}>${unit}</option>`)
            .join('');

        const commit = () => {
            const value = String(input.value || '').trim();
            const customTimeStep = value ? `${value} ${select.value}` : '';
            this._updateFileTransform(fileId, { customTimeStep }, { autoscaleX: false });
        };
        input.addEventListener('change', commit);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') input.blur();
        });
        select.addEventListener('change', commit);

        const row = document.createElement('div');
        row.className = 'file-transform-step-row';
        row.append(input, select);
        wrap.append(span, row);
        wrap.input = input;
        return wrap;
    };

    const normalizeGeneratedOriginValue = (value) => {
        const raw = String(value || '').trim();
        const text = (raw || DEFAULT_GENERATED_TIME_ORIGIN).replace(' ', 'T');
        const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (!match) return { ok: false };
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const hour = Number(match[4]);
        const minute = Number(match[5]);
        const second = Number(match[6] || 0);
        if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute > 59 || second > 59) {
            return { ok: false };
        }
        const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
        if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day
            || d.getUTCHours() !== hour || d.getUTCMinutes() !== minute || d.getUTCSeconds() !== second) {
            return { ok: false };
        }
        return {
            ok: true,
            year,
            value: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
        };
    };
    const isLeapYear = year => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const leapYearText = (value) => {
        const parsed = normalizeGeneratedOriginValue(value);
        if (!parsed.ok) return `${i18n.t('indexTimeLeapYearLabel')}: -`;
        return `${i18n.t('indexTimeLeapYearLabel')}: ${isLeapYear(parsed.year) ? i18n.t('indexTimeLeapYearYes') : i18n.t('indexTimeLeapYearNo')}`;
    };

    // Unified Option B time-axis UI (Source × Format), for every file format.
    if (isDateTime) {
        // ── Option B: Source (File time / Row index) × Format ──────────────────
        const timeTitle = document.createElement('div');
        timeTitle.className = 'file-transform-title';
        timeTitle.textContent = i18n.t('timeAxisTitle');
        panel.append(timeTitle);

        const isRowIndex = timeDisplayMode === 'index';

        // Source: what drives the axis — the file's real time, or a row index.
        const sourceWrap = document.createElement('div');
        sourceWrap.className = 'file-transform-field file-transform-field-wide';
        sourceWrap.style.alignItems = 'stretch';
        sourceWrap.style.gap = '4px';
        sourceWrap.style.minWidth = '0';
        const sourceLabel = document.createElement('span');
        sourceLabel.textContent = i18n.t('timeAxisSource');
        const sourceRow = document.createElement('div');
        sourceRow.style.display = 'flex';
        sourceRow.style.flexDirection = 'column';
        sourceRow.style.gap = '7px';
        sourceRow.style.alignItems = 'stretch';
        sourceRow.style.width = '100%';
        const makeSourceRadio = (value, labelText, checked) => {
            const wrap = document.createElement('label');
            wrap.style.display = 'flex';
            wrap.style.alignItems = 'center';
            wrap.style.gap = '7px';
            wrap.style.width = '100%';
            wrap.style.cursor = 'pointer';
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = `time-source-${fileId}`;
            input.value = value;
            input.checked = checked;
            // Override the panel's `.file-transform-field input { width:100% }` rule,
            // which otherwise stretches the radio into a full-width bordered box.
            input.style.width = 'auto';
            input.style.minWidth = '0';
            input.style.margin = '0';
            input.style.padding = '0';
            input.style.border = 'none';
            input.style.background = 'none';
            input.style.flexShrink = '0';
            const span = document.createElement('span');
            span.textContent = labelText;
            span.style.flex = '1';
            span.style.minWidth = '0';
            span.style.lineHeight = '1.25';
            wrap.append(input, span);
            return { wrap, input };
        };
        const fileSrc = makeSourceRadio('values', i18n.t('timeAxisSourceFile'), !isRowIndex);
        const indexSrc = makeSourceRadio('index', i18n.t('timeAxisSourceIndex'), isRowIndex);
        fileSrc.input.addEventListener('change', () => {
            if (!fileSrc.input.checked) return;
            this._updateFileTransform(fileId, {
                timeDisplayMode: 'calendar', calendarTimeFormat: '24h',
                timeStepMode: null, customTimeStep: '', timeStepOriginMode: null,
                cropStart: null, cropEnd: null, timeShift: 0,
            }, { rerender: true, autoscaleX: false });
        });
        indexSrc.input.addEventListener('change', () => {
            if (!indexSrc.input.checked) return;
            this._updateFileTransform(fileId, {
                timeDisplayMode: 'index', calendarTimeFormat: null,
                cropStart: null, cropEnd: null, timeShift: 0,
            }, { rerender: true, autoscaleX: false });
        });
        // Append the ⚠ INSIDE the label's text span (not the flex wrap) so it sits
        // right after "Create a row index vector" instead of being pushed to the
        // far right, making clear the warning belongs to that option.
        (indexSrc.wrap.querySelector('span') || indexSrc.wrap).append(makeReindexWarning());
        sourceRow.append(fileSrc.wrap, indexSrc.wrap);
        sourceWrap.append(sourceLabel, sourceRow);
        panel.append(sourceWrap);

        // Format: pure display of the real time (only when Source = File time).
        // When Source = Row index, the Step ΔT + Show-as controls below (the
        // existing isIndexAxis block) take over.
        if (!isRowIndex) {
            const fmtWrap = document.createElement('label');
            fmtWrap.className = 'file-transform-field file-transform-field-wide';
            const fmtLabel = document.createElement('span');
            fmtLabel.textContent = i18n.t('timeAxisFormat');
            const fmtSelect = document.createElement('select');
            const selectedCalendarMode = timeDisplayMode === 'calendar'
                ? (calendarTimeFormat === 'ampm' ? 'calendar-ampm' : 'calendar-24h')
                : timeDisplayMode;
            fmtSelect.innerHTML = `
                <option value="calendar-24h"${selectedCalendarMode === 'calendar-24h' ? ' selected' : ''}>${i18n.t('timeAxisFormatCalendar24h')}</option>
                <option value="calendar-ampm"${selectedCalendarMode === 'calendar-ampm' ? ' selected' : ''}>${i18n.t('timeAxisFormatCalendarAmPm')}</option>
                <option value="elapsedDateTime"${timeDisplayMode === 'elapsedDateTime' ? ' selected' : ''}>${i18n.t('timeAxisFormatDuration')}</option>
                <option value="elapsedSeconds"${timeDisplayMode === 'elapsedSeconds' ? ' selected' : ''}>${i18n.t('timeAxisFormatSecondsNumeric')}</option>
            `;
            fmtSelect.addEventListener('change', () => {
                const selected = fmtSelect.value;
                const nextIsCalendar = selected === 'calendar-24h' || selected === 'calendar-ampm';
                const patch = {
                    timeDisplayMode: nextIsCalendar ? 'calendar' : selected,
                    calendarTimeFormat: nextIsCalendar ? (selected === 'calendar-ampm' ? 'ampm' : '24h') : null,
                    timeStepMode: null, customTimeStep: '', timeStepOriginMode: null,
                };
                if (!(timeDisplayMode === 'calendar' && nextIsCalendar)) {
                    patch.cropStart = null; patch.cropEnd = null; patch.timeShift = 0;
                }
                this._updateFileTransform(fileId, patch, { rerender: true });
            });
            fmtWrap.append(fmtLabel, fmtSelect);
            panel.append(fmtWrap);
        }

        if (repeatedTimestampsWorthSaying(datetimeRepeats)) {
            const repeatsHint = document.createElement('div');
            repeatsHint.className = 'file-transform-hint datetime-axis-warning-hint';
            repeatsHint.textContent = i18n.t('datetimeRepeatsHint')
                .replace('{count}', i18n.formatNumber(datetimeRepeats.repeated))
                .replace('{run}', i18n.formatNumber(datetimeRepeats.longestRun));
            panel.appendChild(repeatsHint);
        }
    } else if (isNumericTime) {
        // ── Option B for a numeric (float) time vector: Source × Format ────────
        // The file already carries its own seconds. Source = File time shows those
        // seconds either as a plain number or as a duration (hh:mm:ss); Source =
        // Row index discards them and generates a row-driven axis (shared Step +
        // Show-as controls in the isIndexAxis block below take over).
        const timeTitle = document.createElement('div');
        timeTitle.className = 'file-transform-title';
        timeTitle.textContent = i18n.t('timeAxisTitle');
        panel.append(timeTitle);

        const isRowIndex = timeDisplayMode === 'index';

        const sourceWrap = document.createElement('div');
        sourceWrap.className = 'file-transform-field file-transform-field-wide';
        sourceWrap.style.alignItems = 'stretch';
        sourceWrap.style.gap = '4px';
        sourceWrap.style.minWidth = '0';
        const sourceLabel = document.createElement('span');
        sourceLabel.textContent = i18n.t('timeAxisSource');
        const sourceRow = document.createElement('div');
        sourceRow.style.display = 'flex';
        sourceRow.style.flexDirection = 'column';
        sourceRow.style.gap = '7px';
        sourceRow.style.alignItems = 'stretch';
        sourceRow.style.width = '100%';
        const makeSourceRadio = (value, labelText, checked) => {
            const wrap = document.createElement('label');
            wrap.style.display = 'flex';
            wrap.style.alignItems = 'center';
            wrap.style.gap = '7px';
            wrap.style.width = '100%';
            wrap.style.cursor = 'pointer';
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = `time-source-${fileId}`;
            input.value = value;
            input.checked = checked;
            input.style.width = 'auto';
            input.style.minWidth = '0';
            input.style.margin = '0';
            input.style.padding = '0';
            input.style.border = 'none';
            input.style.background = 'none';
            input.style.flexShrink = '0';
            const span = document.createElement('span');
            span.textContent = labelText;
            span.style.flex = '1';
            span.style.minWidth = '0';
            span.style.lineHeight = '1.25';
            wrap.append(input, span);
            return { wrap, input };
        };
        const fileSrc = makeSourceRadio('values', i18n.t('timeAxisSourceFile'), !isRowIndex);
        const indexSrc = makeSourceRadio('index', i18n.t('timeAxisSourceIndex'), isRowIndex);
        fileSrc.input.addEventListener('change', () => {
            if (!fileSrc.input.checked) return;
            this._updateFileTransform(fileId, {
                timeDisplayMode: null,
                timeStepMode: null, customTimeStep: '', timeStepOriginMode: null,
                cropStart: null, cropEnd: null, timeShift: 0,
            }, { rerender: true, autoscaleX: false });
        });
        indexSrc.input.addEventListener('change', () => {
            if (!indexSrc.input.checked) return;
            this._updateFileTransform(fileId, {
                timeDisplayMode: 'index',
                cropStart: null, cropEnd: null, timeShift: 0,
            }, { rerender: true, autoscaleX: false });
        });
        // Append the ⚠ INSIDE the label's text span (not the flex wrap) so it sits
        // right after "Create a row index vector" instead of being pushed to the
        // far right, making clear the warning belongs to that option.
        (indexSrc.wrap.querySelector('span') || indexSrc.wrap).append(makeReindexWarning());
        sourceRow.append(fileSrc.wrap, indexSrc.wrap);
        sourceWrap.append(sourceLabel, sourceRow);
        panel.append(sourceWrap);

        // Format: value-preserving display of the file's own seconds.
        if (!isRowIndex) {
            const fmtWrap = document.createElement('label');
            fmtWrap.className = 'file-transform-field file-transform-field-wide';
            const fmtLabel = document.createElement('span');
            fmtLabel.textContent = i18n.t('timeAxisFormat');
            const fmtSelect = document.createElement('select');
            const numericDisplay = transform.numericTimeDisplay === 'duration' ? 'duration'
                : (transform.numericTimeDisplay === 'calendar' ? 'calendar' : 'seconds');
            fmtSelect.innerHTML = `
                <option value="seconds"${numericDisplay === 'seconds' ? ' selected' : ''}>${i18n.t('timeAxisFormatSecondsNumeric')}</option>
                <option value="duration"${numericDisplay === 'duration' ? ' selected' : ''}>${i18n.t('timeAxisFormatDuration')}</option>
                <option value="calendar"${numericDisplay === 'calendar' ? ' selected' : ''}>${i18n.t('timeAxisFormatCalendarFromDate')}</option>
            `;
            fmtSelect.addEventListener('change', () => {
                const selected = fmtSelect.value;
                const patch = { numericTimeDisplay: selected === 'seconds' ? null : selected };
                // Promoting to a calendar needs a valid origin; seed one if the
                // shared origin-date field is empty so the axis never lands on 1970.
                if (selected === 'calendar' && !String(transform.timeStepOriginDate || '').trim()) {
                    patch.timeStepOriginDate = DEFAULT_GENERATED_TIME_ORIGIN;
                }
                this._updateFileTransform(fileId, patch, { rerender: true });
            });
            fmtWrap.append(fmtLabel, fmtSelect);
            panel.append(fmtWrap);

            // Origin date for the value-preserving numeric → calendar promotion
            // (absolute time = origin + rawSeconds). Reuses the reindex origin-date
            // field and its validation.
            if (numericDisplay === 'calendar') {
                const originDateField = makeInput(
                    'timeStepOriginDate',
                    i18n.t('indexTimeOriginStartLabel'),
                    transform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN,
                    DEFAULT_GENERATED_TIME_ORIGIN,
                    {
                        type: 'datetime-local',
                        step: '1',
                        className: 'file-transform-field-wide',
                        updateOnChange: false,
                        commitOnBlur: true,
                        onInput: input => {
                            input.classList.remove('invalid');
                            const hint = originDateField.nextSibling;
                            if (hint?.classList?.contains('file-transform-leap-year')) {
                                hint.textContent = leapYearText(input.value);
                            }
                        },
                        onCommit: (value, input) => {
                            const parsed = normalizeGeneratedOriginValue(value);
                            input.classList.toggle('invalid', !parsed.ok);
                            if (!parsed.ok) return;
                            input.value = parsed.value;
                            const currentTransform = this.files.get(fileId)?.transform || {};
                            const current = normalizeGeneratedOriginValue(currentTransform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN);
                            if (current.ok && current.value === parsed.value) return;
                            this._updateFileTransform(fileId, {
                                timeStepOriginDate: parsed.value,
                                cropStart: null,
                                cropEnd: null,
                            }, { rerender: true });
                        },
                    },
                );
                originDateField.input.value = normalizeGeneratedOriginValue(transform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN).value || DEFAULT_GENERATED_TIME_ORIGIN;
                const leapHint = document.createElement('div');
                leapHint.className = 'file-transform-hint file-transform-leap-year';
                leapHint.textContent = leapYearText(originDateField.input.value);
                panel.append(originDateField, leapHint);
            }
        }
    }

    if (isIndexAxis) {
        const timeTitle = document.createElement('div');
        timeTitle.className = 'file-transform-title';
        timeTitle.textContent = i18n.t('indexTimeTitle');

        const stepWrap = document.createElement('label');
        stepWrap.className = 'file-transform-field';
        const stepLabel = document.createElement('span');
        stepLabel.textContent = i18n.t('timeAxisNewStep');
        const stepSelect = document.createElement('select');
        const stepMode = transform.timeStepMode || timeVar.timeStepMode || 'index';
        const opt = (val, text) => `<option value="${val}"${stepMode === val ? ' selected' : ''}>${text}</option>`;
        stepSelect.innerHTML = [
            opt('index', i18n.t('timeStepIndex')),
            opt('seconds', i18n.t('timeStep1Second')),
            opt('1minute', i18n.t('timeStep1Minute')),
            opt('10minutes', i18n.t('timeStep10Minutes')),
            opt('15minutes', i18n.t('timeStep15Minutes')),
            opt('30minutes', i18n.t('timeStep30Minutes')),
            opt('1hour', i18n.t('timeStep1Hour')),
            opt('1day', i18n.t('timeStep1Day')),
            opt('custom', i18n.t('timeStepCustom')),
        ].join('');
        stepSelect.addEventListener('change', () => {
            const nextStepMode = stepSelect.value;
            this._updateFileTransform(fileId, {
                timeStepMode: nextStepMode,
                timeStepOriginMode: nextStepMode === 'index' ? null : transform.timeStepOriginMode,
            }, { rerender: true, autoscaleX: false });
        });
        stepWrap.append(stepLabel, stepSelect);
        panel.append(timeTitle, stepWrap);

        if (stepMode === 'custom') {
            panel.append(makeCustomStepField());
        }

        if (stepMode !== 'index') {
            const originWrap = document.createElement('label');
            originWrap.className = 'file-transform-field file-transform-field-wide';
            const originLabel = document.createElement('span');
            const originSelect = document.createElement('select');
            const rawOrigin = transform.timeStepOriginMode;
            const originMode = rawOrigin === 'calendar' ? 'calendar'
                : (rawOrigin === 'elapsed-seconds' ? 'elapsed-seconds' : 'elapsed');
            // The reindexed axis is shown as Duration, Seconds (numeric), or a
            // Calendar from an origin date.
            originLabel.textContent = i18n.t('timeAxisShowAs');
            originSelect.innerHTML = `
                <option value="elapsed"${originMode === 'elapsed' ? ' selected' : ''}>${i18n.t('timeAxisFormatDuration')}</option>
                <option value="elapsed-seconds"${originMode === 'elapsed-seconds' ? ' selected' : ''}>${i18n.t('timeAxisFormatSecondsNumeric')}</option>
                <option value="calendar"${originMode === 'calendar' ? ' selected' : ''}>${i18n.t('timeAxisShowCalendar')}</option>
            `;
            originSelect.addEventListener('change', () => {
                const nextOriginMode = originSelect.value;
                const patch = {
                    timeStepOriginMode: nextOriginMode,
                    cropStart: null,
                    cropEnd: null,
                    timeShift: 0,
                };
                if (nextOriginMode === 'calendar' && !String(transform.timeStepOriginDate || '').trim()) {
                    patch.timeStepOriginDate = DEFAULT_GENERATED_TIME_ORIGIN;
                }
                // Row-index: never autoscale — setFileTransform remaps the view
                // through the source time so the data window stays put (#3).
                this._updateFileTransform(fileId, { ...patch }, { rerender: true, autoscaleX: false });
            });
            originWrap.append(originLabel, originSelect);
            panel.append(originWrap);

            if (originMode === 'calendar') {
                const originDateField = makeInput(
                    'timeStepOriginDate',
                    i18n.t('indexTimeOriginStartLabel'),
                    transform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN,
                    DEFAULT_GENERATED_TIME_ORIGIN,
                    {
                        type: 'datetime-local',
                        step: '1',
                        className: 'file-transform-field-wide',
                        updateOnChange: false,
                        commitOnBlur: true,
                        onInput: input => {
                            input.classList.remove('invalid');
                            const hint = originDateField.nextSibling;
                            if (hint?.classList?.contains('file-transform-leap-year')) {
                                hint.textContent = leapYearText(input.value);
                            }
                        },
                        onCommit: (value, input) => {
                            const parsed = normalizeGeneratedOriginValue(value);
                            input.classList.toggle('invalid', !parsed.ok);
                            if (!parsed.ok) return;
                            input.value = parsed.value;
                            const currentTransform = this.files.get(fileId)?.transform || {};
                            const current = normalizeGeneratedOriginValue(currentTransform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN);
                            if (current.ok && current.value === parsed.value) return;
                            this._updateFileTransform(fileId, {
                                timeStepOriginDate: parsed.value,
                                cropStart: null,
                                cropEnd: null,
                            }, { autoscaleX: false });
                        },
                    },
                );
                originDateField.input.value = normalizeGeneratedOriginValue(transform.timeStepOriginDate || DEFAULT_GENERATED_TIME_ORIGIN).value || DEFAULT_GENERATED_TIME_ORIGIN;
                const leapHint = document.createElement('div');
                leapHint.className = 'file-transform-hint file-transform-leap-year';
                leapHint.textContent = leapYearText(originDateField.input.value);
                panel.append(originDateField, leapHint);
            }
        }
    }

    // Time-axis inspector. Placed after all three axis-kind branches so it is one
    // call site for every format, and it closes the "Time axis" section: is this
    // series equidistant, and do I want the sample-index / Δt signals out of it?
    // The verdict line below the button is filled from the diagnostics cache —
    // eager files compute it inline, lazy files only after the dialog has run
    // once, because a full-column scan must never start from a sidebar render.
    {
        const inspectBtn = document.createElement('button');
        inspectBtn.type = 'button';
        inspectBtn.className = 'file-transform-wide-action';
        inspectBtn.textContent = `🕐 ${i18n.t('timeAxisInspectButton')}`;
        inspectBtn.addEventListener('click', () => { void this._openTimeAxisInspector(fileId); });
        panel.append(inspectBtn);

        // One line for the stored column, plus a second for the axis the plots
        // draw once a transform has made the two different — a reindexed file
        // otherwise advertises the sampling of a column nothing is drawing.
        this._appendTimeAxisSummaryLines(fileId, panel);
    }

    const pad2 = n => String(n).padStart(2, '0');
    const dateInputValue = (value) => {
        if (value === null || value === undefined || value === '') return '';
        const ms = Number.isFinite(Number(value)) ? Number(value) : Date.parse(String(value));
        if (!Number.isFinite(ms)) return '';
        const d = new Date(ms);
        const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        return `${date}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    };
    const normalizeCalendarCropValue = (value) => {
        const text = String(value || '').trim();
        if (!text) return { ok: true, value: null };
        const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (!match) return { ok: false };

        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        let hour = Number(match[4]);
        const minute = Number(match[5]);
        const second = Number(match[6] || 0);
        if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute > 59 || second > 59) {
            return { ok: false };
        }
        const d = new Date(year, month - 1, day, hour, minute, second);
        if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day
            || d.getHours() !== hour || d.getMinutes() !== minute || d.getSeconds() !== second) {
            return { ok: false };
        }
        return {
            ok: true,
            value: `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
        };
    };
    const parseDurationMsStrict = (value) => {
        if (value === '' || value === null || value === undefined) return 0;
        if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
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
            return [days, hours, minutes, seconds].every(Number.isFinite)
                ? sign * (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
                : NaN;
        }
        const match = raw.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(ps|picoseconds?|ns|nanoseconds?|us|microseconds?|ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days|y|yr|yrs|year|years|w|week|weeks)?$/i);
        if (!match) return NaN;
        const amount = Number(match[1]);
        if (!Number.isFinite(amount)) return NaN;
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
    const stepModeForAxis = indexStepMode;
    const isGeneratedDurationAxis = isIndexAxis && stepModeForAxis !== 'index';
    const usesDurationCrop = timeDisplayMode === 'elapsedDateTime' || timeDisplayMode === 'elapsedSeconds' || isGeneratedDurationAxis;
    const usesIndexCrop = isIndexAxis && stepModeForAxis === 'index';
    const cropTooltip = (() => {
        if ((isDateTime && timeDisplayMode === 'calendar') || isGeneratedCalendarAxis) return i18n.t('calendarCropTooltip');
        if (usesIndexCrop) return i18n.t('indexCropTooltip');
        if (usesDurationCrop) return timeDisplayMode === 'elapsedSeconds' ? i18n.t('secondsCropTooltip') : i18n.t('durationCropTooltip');
        return i18n.t('numericCropTooltip');
    })();
    const cropPlaceholders = (() => {
        if (usesIndexCrop) return { start: i18n.t('cropStartIndexPlaceholder'), end: i18n.t('cropEndIndexPlaceholder') };
        if (usesDurationCrop) return { start: i18n.t('cropStartDurationPlaceholder'), end: i18n.t('cropEndDurationPlaceholder') };
        return { start: i18n.t('cropStartNumericPlaceholder'), end: i18n.t('cropEndNumericPlaceholder') };
    })();
    let cropStartField = null;
    let cropEndField = null;
    let timeShiftField = null;
    let yOffsetField = null;
    let applyErrorLabel = null;
    const setApplyError = (message = '') => {
        if (applyErrorLabel) applyErrorLabel.textContent = message;
    };
    const setFieldInvalid = (field, invalid) => {
        field?.input?.classList.toggle('invalid', Boolean(invalid));
    };
    const validateCropField = (field) => {
        const input = field?.input;
        if (!input) return { ok: true, value: null };
        let parsed;
        if ((isDateTime && timeDisplayMode === 'calendar') || isGeneratedCalendarAxis) {
            const nativeInvalid = input.validity?.badInput || input.validity?.rangeOverflow || input.validity?.rangeUnderflow;
            parsed = nativeInvalid ? { ok: false } : normalizeCalendarCropValue(input.value);
            if (!parsed.ok) input.value = '';
        } else if (usesDurationCrop) {
            if (input.value === '' || input.value === null || input.value === undefined) parsed = { ok: true, value: null };
            else parsed = Number.isFinite(parseDurationMsStrict(input.value)) ? { ok: true, value: input.value } : { ok: false };
        } else {
            if (input.value === '' || input.value === null || input.value === undefined) parsed = { ok: true, value: null };
            else parsed = Number.isFinite(Number(input.value)) ? { ok: true, value: input.value } : { ok: false };
        }
        setFieldInvalid(field, !parsed.ok);
        return parsed;
    };
    const clearApplyErrorOnInput = (input) => {
        input.classList.remove('invalid');
        if (applyErrorLabel
            && !cropStartField?.input?.classList.contains('invalid')
            && !cropEndField?.input?.classList.contains('invalid')
            && !timeShiftField?.input?.classList.contains('invalid')
            && !yOffsetField?.input?.classList.contains('invalid')) {
            setApplyError('');
        }
    };
    const validateTimeShiftField = () => {
        if (!timeShiftField?.input) return { ok: true, value: 0 };
        const durationShift = (isDateTime && (timeDisplayMode === 'calendar' || timeDisplayMode === 'elapsedDateTime' || timeDisplayMode === 'elapsedSeconds')) || isGeneratedDurationAxis;
        const raw = timeShiftField.input.value;
        let parsed;
        if (raw === '' || raw === null || raw === undefined) parsed = { ok: true, value: 0 };
        else if (durationShift) parsed = Number.isFinite(parseDurationMsStrict(raw)) ? { ok: true, value: raw } : { ok: false };
        else parsed = Number.isFinite(Number(raw)) ? { ok: true, value: raw } : { ok: false };
        setFieldInvalid(timeShiftField, !parsed.ok);
        return parsed;
    };
    const validateYOffsetField = () => {
        const raw = yOffsetField?.input?.value;
        const parsed = (raw === '' || raw === null || raw === undefined)
            ? { ok: true, value: 0 }
            : (Number.isFinite(Number(raw)) ? { ok: true, value: raw } : { ok: false });
        setFieldInvalid(yOffsetField, !parsed.ok);
        return parsed;
    };
    const applyCropAndOffset = () => {
        const start = validateCropField(cropStartField);
        const end = validateCropField(cropEndField);
        const timeShift = validateTimeShiftField();
        const yOffset = validateYOffsetField();
        if (!start.ok || !end.ok || !timeShift.ok || !yOffset.ok) {
            setApplyError(i18n.t('invalidCropOffsetValue'));
            return;
        }
        setApplyError('');
        this._noteTransformButtonDone(fileId, 'apply');
        this._updateFileTransform(fileId, {
            cropStart: start.value,
            cropEnd: end.value,
            timeShift: timeShift.value,
            yOffset: yOffset.value,
        });
    };
    const isCalendarCrop = (isDateTime && timeDisplayMode === 'calendar') || isGeneratedCalendarAxis;
    const cropInputOptions = isCalendarCrop
        ? {
            type: 'datetime-local',
            step: '1',
            placeholder: '2022-08-01T13:30:00',
            format: dateInputValue,
            className: 'file-transform-field-wide',
            title: cropTooltip,
            updateOnChange: false,
            onInput: clearApplyErrorOnInput,
            onCommit: applyCropAndOffset,
        }
        : {
            type: 'text',
            title: cropTooltip,
            updateOnChange: false,
            onInput: clearApplyErrorOnInput,
            onCommit: applyCropAndOffset,
        };
    const durationShift = (isDateTime && (timeDisplayMode === 'calendar' || timeDisplayMode === 'elapsedDateTime' || timeDisplayMode === 'elapsedSeconds')) || isGeneratedDurationAxis;
    const shiftInputOptions = durationShift
        ? {
            type: 'text',
            title: (timeDisplayMode === 'calendar' || isGeneratedCalendarAxis) ? i18n.t('calendarOffsetTooltip') : i18n.t('durationOffsetTooltip'),
            help: { titleKey: 'timeShiftHelpTitle', bodyKey: 'timeShiftHelpBody' },
            placeholder: '0 h',
            updateOnChange: false,
            onInput: clearApplyErrorOnInput,
            onCommit: applyCropAndOffset,
            format: value => {
                if (value === null || value === undefined || value === '') return '';
                if (Number(value) === 0) return '0 h';
                return String(value);
            },
        }
        : {
            type: 'text',
            title: i18n.t('numericOffsetTooltip'),
            updateOnChange: false,
            onInput: clearApplyErrorOnInput,
            onCommit: applyCropAndOffset,
        };
    const yOffsetInputOptions = {
        type: 'text',
        title: i18n.t('yOffsetTooltip'),
        updateOnChange: false,
        onInput: clearApplyErrorOnInput,
        onCommit: applyCropAndOffset,
    };

    // Crop + Offset are grouped in one bordered box so it reads as one unit.
    const cropOffsetBox = document.createElement('div');
    cropOffsetBox.className = 'file-transform-box';

    const cropTitle = document.createElement('div');
    cropTitle.className = 'file-transform-title';
    cropTitle.textContent = i18n.t('fileCropTitle');
    const cropHint = document.createElement('div');
    cropHint.className = 'file-transform-hint';
    cropHint.textContent = i18n.t('cropUnitsHint');
    cropStartField = makeInput('cropStart', i18n.t('cropStartLabel'), transform.cropStart, cropPlaceholders.start, cropInputOptions);
    cropEndField = makeInput('cropEnd', i18n.t('cropEndLabel'), transform.cropEnd, cropPlaceholders.end, cropInputOptions);
    const offsetTitle = document.createElement('div');
    offsetTitle.className = 'file-transform-title';
    offsetTitle.textContent = i18n.t('fileOffsetTitle');
    timeShiftField = makeInput('timeShift', '\u0394t', transform.timeShift, durationShift ? '0 h' : '0', shiftInputOptions);
    yOffsetField = makeInput('yOffset', '\u0394y', transform.yOffset, '0', yOffsetInputOptions);

    // Error sits on its own full-width row ABOVE the buttons (not beside them).
    applyErrorLabel = document.createElement('div');
    applyErrorLabel.className = 'file-transform-error';
    const applyActions = document.createElement('div');
    applyActions.className = 'file-transform-actions file-transform-crop-actions';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.textContent = i18n.t('fileTransformApply');
    applyBtn.dataset.transformAction = 'apply';
    applyBtn.addEventListener('click', applyCropAndOffset);
    const resetCropBtn = document.createElement('button');
    resetCropBtn.type = 'button';
    resetCropBtn.textContent = i18n.t('fileTransformReset');
    resetCropBtn.dataset.transformAction = 'reset';
    resetCropBtn.addEventListener('click', () => {
        cropStartField.input.value = '';
        cropEndField.input.value = '';
        timeShiftField.input.value = durationShift ? '0 h' : '0';
        yOffsetField.input.value = '0';
        setFieldInvalid(cropStartField, false);
        setFieldInvalid(cropEndField, false);
        setFieldInvalid(timeShiftField, false);
        setFieldInvalid(yOffsetField, false);
        setApplyError('');
        this._noteTransformButtonDone(fileId, 'reset');
        this._resetFileCropAndOffsets(fileId);
    });
    applyActions.append(applyBtn, resetCropBtn);
    cropOffsetBox.append(cropTitle, cropHint, cropStartField, cropEndField, offsetTitle, timeShiftField, yOffsetField, applyErrorLabel, applyActions);
    panel.appendChild(cropOffsetBox);

    const gainTitle = document.createElement('div');
    gainTitle.className = 'file-transform-title';
    gainTitle.textContent = i18n.t('fileGainTitle');
    panel.append(
        gainTitle,
        makeInput('gain', 'Gain applied to all time-series', transform.gain, '1', { step: '0.1' }),
    );

    const actions = document.createElement('div');
    actions.className = 'file-transform-actions';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.textContent = i18n.t('fileTransformResetAll');
    resetBtn.dataset.transformAction = 'reset-all';
    resetBtn.addEventListener('click', () => {
        this._noteTransformButtonDone(fileId, 'reset-all');
        this._updateFileTransform(fileId, this._defaultFileTransform(), { rerender: true });
    });
    actions.appendChild(resetBtn);
    panel.appendChild(actions);

    this._markTransformButtonDone(panel, fileId);
    return panel;
};

// Apply, Reset and Reset all redraw the panel they sit in, so the button that
// was pressed is gone before its pressed look could show: the work was done
// and nothing on screen said so. The button that takes its place carries a
// short "done" mark (✓, green), and so does the same button if the panel is
// not redrawn.
const TRANSFORM_DONE_MS = 1400;

proto._noteTransformButtonDone = function(fileId, action) {
    this._transformButtonDone = { fileId, action, until: Date.now() + TRANSFORM_DONE_MS };
    // A panel left as it is (nothing changed, or redrawn later): mark it now
    // and once more after the redraw.
    const mark = () => document.querySelectorAll('.file-transform-panel')
        .forEach(panel => this._markTransformButtonDone(panel, fileId));
    mark();
    requestAnimationFrame(mark);
};

proto._markTransformButtonDone = function(panel, fileId) {
    const done = this._transformButtonDone;
    if (!done || done.fileId !== fileId || String(panel.dataset.fileId) !== String(fileId)) return;
    const left = done.until - Date.now();
    if (left <= 0) return;
    const button = panel.querySelector(`[data-transform-action="${done.action}"]`);
    if (!button || button.classList.contains('is-done')) return;
    button.classList.add('is-done');
    setTimeout(() => button.classList.remove('is-done'), left);
};

proto._resetFileCropAndOffsets = function(fileId) {
    this._updateFileTransform(fileId, {
        cropStart: null,
        cropEnd: null,
        timeShift: 0,
        yOffset: 0,
    });
};

// The verdict lines under the inspect button. Appended at the end of `parent`,
// or right after `anchor` when they are being replaced in an already-built panel.
proto._appendTimeAxisSummaryLines = function(fileId, parent, anchor = null) {
    let after = anchor;
    for (const summary of this._timeAxisPanelSummaryLines?.(fileId) || []) {
        const hint = document.createElement('div');
        hint.className = 'file-transform-hint file-transform-time-axis-summary';
        hint.textContent = summary;
        if (after) {
            after.after(hint);
            after = hint;
        } else {
            parent.append(hint);
        }
    }
};

// A transform change deliberately does NOT re-render the sidebar: the panel it
// came from is full of fields, and rebuilding it would take the focus out of the
// one being typed into. But the verdict lines ARE about the transform — after a
// reindex they were the only thing in the panel still describing the old axis
// (#107) — so they are the one part replaced in place.
proto._refreshTimeAxisSummary = function(fileId) {
    const panel = [...document.querySelectorAll('#files-list .file-transform-panel, .compact-page-time-axis .file-transform-panel')]
        .find(node => node.dataset.fileId === fileId);
    const button = panel?.querySelector('.file-transform-wide-action');
    if (!button) return;
    for (const stale of panel.querySelectorAll('.file-transform-time-axis-summary')) stale.remove();
    this._appendTimeAxisSummaryLines(fileId, panel, button);
};

proto._updateFileTransform = function(fileId, patch, options = {}) {
    const entry = this.files.get(fileId);
    if (!entry) return;
    const previousTransform = entry.transform;
    entry.transform = this._normalizeFileTransform({ ...entry.transform, ...patch });
    const applied = this.plotManager.setFileTransform(fileId, entry.transform, { autoscaleX: options.autoscaleX === true, force: options.force });
    if (applied === false) {
        // Rejected (would break an overlay): keep the app copy in sync with the
        // reverted plot state and re-render so the controls snap back.
        entry.transform = previousTransform;
        this._renderFilesList();
        return;
    }
    // What Python made of this file's signals is now out of date.
    this._pythonCheckStale?.();
    if (options.rerender) this._renderFilesList();
    else {
        const isActive = this._isFileTransformActive(entry.transform);
        for (const row of document.querySelectorAll('#files-list .file-entry')) {
            if (row.dataset.fileId === fileId) row.classList.toggle('transformed', isActive);
        }
        this._refreshTimeAxisSummary(fileId);
    }
};

}
