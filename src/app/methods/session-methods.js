import { strFromU8, strToU8, unzipSync, zipSync } from '../../../node_modules/fflate/esm/browser.js';
import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import SessionFileRemapDialog from '../../ui/session-file-remap-dialog.js';
import { APP_VERSION, RESULT_FILE_EXTENSIONS } from '../constants.js';
import { csvProfileWithoutScan } from '../../parsers/csv-column-types.js';
import { extractZipEntry, listZipEntries } from '../../gridded/zip-reader.js';

const SESSION_FORMAT = 'openmodelica-viewer-session';
const SESSION_VERSION = 1;

export function installSessionMethods(TargetClass) {
    const proto = TargetClass.prototype;

// `fileName`: a name of the caller's (the AI assistant's save_view); the
// default otherwise. Returns the name saved under, or nothing.
proto.saveViewSession = async function({ fileName = '' } = {}) {
    if (!this.files.size) {
        await Modal.alert(i18n.t('sessionNoFilesTitle'), i18n.t('sessionNoFilesBody'), { icon: 'JSON' });
        return;
    }

    const session = this._createSessionSnapshot({ includeData: false });
    const json = `${JSON.stringify(session, null, 2)}\n`;
    const name = fileName || this._defaultSessionFileName('view', 'json');
    this._downloadBlob(new Blob([json], { type: 'application/json' }), name);
    return name;
};

/** The files a complete project cannot copy: those in memory-saving mode, by name. */
proto._projectLazyFileNames = function() {
    const names = [];
    for (const [fileId, entry] of this.files) {
        if (this.plotManager.files.get(fileId)?.data?._duckdb) names.push(this._fileDisplayName(entry));
    }
    return names;
};

proto.saveProjectSession = async function({ fileName = '' } = {}) {
    if (!this.files.size) {
        await Modal.alert(i18n.t('sessionNoFilesTitle'), i18n.t('sessionNoFilesBody'), { icon: 'ZIP' });
        return false;
    }

    const lazyFiles = this._projectLazyFileNames();
    if (lazyFiles.length) {
        // A complete project copies every source file into the archive. A file
        // in memory-saving mode is one that does not fit in memory, so its copy
        // would be a second file of that size, zipped in memory — and "raise
        // the limit and reload" is advice nobody with such a file can follow.
        // What keeps the work on it is the view: the workspace as definitions,
        // reopened on the same file. So the dialog offers that, in one press.
        const list = lazyFiles
            .map(name => `<li title="${this._escapeSessionHTML(name)}">${this._escapeSessionHTML(name)}</li>`)
            .join('');
        const body = `
            <div class="session-missing-intro">${this._escapeSessionHTML(i18n.t('sessionProjectLazyFilesBody'))}</div>
            <ul class="session-missing-files">${list}</ul>
            <div class="session-missing-intro">${this._escapeSessionHTML(i18n.t('sessionProjectLazyFilesViewHint'))}</div>
        `;
        const saveView = await Modal.confirm(body, {
            title: i18n.t('sessionProjectLazyFilesTitle'),
            icon: 'ZIP',
            html: true,
            className: 'modal-dialog-session-missing',
            confirmText: i18n.t('extraSaveViewJson'),
        });
        if (saveView) await this.saveViewSession({ fileName: fileName ? fileName.replace(/\.zip$/i, '.json') : '' });
        return false;
    }

    const session = this._createSessionSnapshot({ includeData: true });
    const zipEntries = {
        'session.json': strToU8(`${JSON.stringify(session, null, 2)}\n`),
    };

    try {
        for (const fileMeta of session.files) {
            // Made again from its recipe when the project is opened.
            if (fileMeta.generated) continue;
            const entry = this.files.get(fileMeta.id);
            if (!entry || !fileMeta.archivePath) throw new Error(fileMeta.displayName || fileMeta.name || 'file');
            const members = fileMeta.gridded?.files || [];
            if (members.length) {
                // A dataset of several files has no `entry.file`: each member
                // is read from the list the dataset was opened with.
                for (let index = 0; index < members.length; index++) {
                    zipEntries[members[index].archivePath] = await this._readProjectEntryBytes(entry, entry.gridded?.files?.[index] || null);
                }
                continue;
            }
            zipEntries[fileMeta.archivePath] = await this._readProjectEntryBytes(entry);
        }
    } catch (err) {
        const fileName = err?.projectFileName || err?.message || i18n.t('file');
        await Modal.alert(
            i18n.t('sessionProjectReadFailedTitle'),
            i18n.t('sessionProjectReadFailedBody').replace('{file}', fileName),
            { icon: 'ZIP', className: 'modal-dialog-session-missing' },
        );
        return false;
    }

    const zipped = zipSync(zipEntries, { level: 6 });
    this._downloadBlob(new Blob([zipped], { type: 'application/zip' }), fileName || this._defaultSessionFileName('project', 'zip'));
    return true;
};

proto._readProjectEntryBytes = async function(entry, member = null) {
    const toBytes = value => {
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return null;
    };

    try {
        // One named file of a dataset made of several (gridded netCDF).
        if (member) {
            const bytes = toBytes(await (member.arrayBuffer ? member.arrayBuffer() : this._readAsArrayBuffer(member)));
            if (bytes) return bytes;
            throw new Error(`Could not read ${member.name || 'a file of the dataset'}`);
        }
        // Rows Live Update appended are in the data but not in the file read
        // when it was opened: the archive takes the file up to where Live
        // Update stopped reading. Only while the data on screen is the one it
        // read into — after a Reload the data is the whole file again.
        const liveData = this._liveUpdateDataOf?.(entry);
        if (entry?.liveUpdate?.hasAppliedAppend && (!liveData || entry.liveUpdate.cursorData === liveData)) {
            const file = await this._readLiveUpdateFile(entry);
            const parsedEnd = Number(entry.liveUpdate.lastParsedOffset);
            if (!Number.isFinite(parsedEnd) || parsedEnd <= 0 || Number(file?.size) < parsedEnd) {
                throw new Error('Live Update source no longer matches the displayed data');
            }
            const visibleFile = typeof file.slice === 'function' ? file.slice(0, parsedEnd) : file;
            const liveBytes = toBytes(await (visibleFile.arrayBuffer
                ? visibleFile.arrayBuffer()
                : this._readAsArrayBuffer(visibleFile)));
            if (!liveBytes) throw new Error('Could not read Live Update source');
            return liveBytes;
        }

        let bytes = toBytes(entry?.buffer);
        if (!bytes && entry?.file?.arrayBuffer) bytes = toBytes(await entry.file.arrayBuffer());
        // A resampled dataset was computed, never read: it has no bytes until it
        // is asked for them. Serializing lazily keeps a multi-million-sample grid
        // out of memory until a project save actually needs it.
        if (!bytes && typeof entry?.syntheticBytes === 'function') bytes = toBytes(await entry.syntheticBytes());
        if (!bytes) bytes = toBytes(await this._readLatestBuffer(entry));
        if (bytes) return bytes;
    } catch (err) {
        const wrapped = new Error(this._fileDisplayName(entry));
        wrapped.projectFileName = this._fileDisplayName(entry);
        wrapped.cause = err;
        throw wrapped;
    }
    const error = new Error(this._fileDisplayName(entry));
    error.projectFileName = this._fileDisplayName(entry);
    throw error;
};

proto.openSessionOrProjectFromUser = function() {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,.zip';
        input.style.display = 'none';
        document.body.appendChild(input);

        const cleanup = () => input.remove();
        input.addEventListener('change', async () => {
            const file = input.files?.[0] || null;
            cleanup();
            if (!file) { resolve(false); return; }
            try {
                const loaded = await this.loadSessionOrProjectFile(file);
                resolve(loaded !== false);
            } catch (err) {
                reject(err);
            }
        }, { once: true });

        input.click();
    });
};

// Whether a file is a project this app saved: a .zip whose session.json says
// so. Only the archive's directory and that entry are read, so a large ZIP of
// data costs nothing here.
proto._isProjectArchive = async function(file) {
    if (!file || this._fileExtension(file.name) !== '.zip') return false;
    try {
        const entry = (await listZipEntries(file)).find(item => item.name === 'session.json');
        if (!entry) return false;
        return JSON.parse(await (await extractZipEntry(file, entry)).text())?.format === SESSION_FORMAT;
    } catch {
        return false;
    }
};

// The projects among the files a user dropped or picked are opened as
// Menu > Load view/project opens them, confirmation and errors included; the
// other files are handed back, to be loaded as data.
proto._openProjectArchives = async function(items) {
    const rest = [];
    const projects = [];
    for (const item of items) {
        const name = (item?.file || item?.fileHandle || item)?.name;
        if (this._fileExtension(name) !== '.zip') {
            rest.push(item);
            continue;
        }
        const file = item.file || (item.fileHandle ? await this._getFileHandleSnapshot(item.fileHandle) : item);
        if (await this._isProjectArchive(file)) projects.push(file);
        else rest.push(item);
    }
    for (const file of projects) {
        try {
            await this.loadSessionOrProjectFile(file);
        } catch (err) {
            if (err?.name === 'AbortError') continue;
            console.error('Load session failed:', err);
            await Modal.alert(i18n.t('sessionLoadFailedTitle'), err?.message || String(err), { icon: '📂' });
        }
    }
    return rest;
};

// A session or a project being loaded, counted while it is: the version
// check reads this (_versionCheckBusy).
//
// A project load closes the files that are open before it opens the ones it
// brings, and a silent one shows no overlay — so for a moment nothing else
// about the app says it is busy. A build deployed in that moment would reload
// the page and the load would be gone (#394).
proto._withSessionLoad = async function(run) {
    this._sessionLoadDepth = (this._sessionLoadDepth || 0) + 1;
    try {
        return await run();
    } finally {
        this._sessionLoadDepth = Math.max(0, (this._sessionLoadDepth || 1) - 1);
    }
};

proto.loadSessionOrProjectFile = async function(file, options = {}) {
    return this._withSessionLoad(() => this._loadSessionOrProjectFile(file, options));
};

proto._loadSessionOrProjectFile = async function(file, options = {}) {
    const extension = this._fileExtension(file.name);
    if (extension === '.json') {
        const text = await file.text();
        const session = this._parseSessionJson(text);
        const previousSession = this._createSessionSnapshot({ includeData: false, rollback: true });
        try {
            return await this._applySessionSnapshot(session, { source: 'view' });
        } catch (err) {
            const previousMap = new Map((previousSession.files || []).map(meta => [meta.id, meta.id]));
            await this._applySessionSnapshot(previousSession, {
                source: 'view',
                fileMap: previousMap,
                silent: true,
            });
            throw err;
        }
    }

    if (extension === '.zip') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const entries = unzipSync(bytes);
        const sessionBytes = entries['session.json'];
        if (!sessionBytes) throw new Error(i18n.t('sessionZipMissing'));
        const session = this._parseSessionJson(strFromU8(sessionBytes));
        const transaction = await this._loadProjectDataFromZip(session, entries, options);
        try {
            const applied = await this._applySessionSnapshot(session, {
                source: 'project',
                fileMap: transaction.fileMap,
                silent: !!options.silent,
                preserveTheme: !!options.preserveTheme,
            });
            if (!applied) {
                await this._rollbackProjectTransaction(transaction);
                return false;
            }
            await this._finalizeProjectTransaction(transaction);
        } catch (err) {
            await this._rollbackProjectTransaction(transaction);
            throw err;
        }
        return true;
    }

    throw new Error(i18n.t('sessionUnsupportedFile'));
};

proto._createSessionSnapshot = function(options = {}) {
    // A draft preview is a transient drawing. Taking it down before the snapshot
    // is what keeps its placeholder trace out of the saved panels.
    this._clearDataToolPreview?.();
    const includeData = !!options.includeData;
    const files = [];
    const usedArchiveNames = new Set();

    for (const [fileId, entry] of this.files) {
        // What Python computed is not saved: the script is, below, and the
        // user runs it again (python-plot-methods.js). A snapshot taken to
        // come back to (`rollback`) keeps everything that is open.
        if (entry?.python && !options.rollback) continue;
        // A derived dataset is saved as its recipe, under the file it was
        // computed from (see derivedDatasets below) — never as its rows. Only an
        // orphan, whose source is gone, is saved as the plain file it now is.
        const recipe = this._derivedDatasetRecipe?.(entry);
        if (recipe && this.files.has(recipe.sourceFileId)) continue;
        const displayName = this._fileDisplayName(entry);
        // A gridded dataset can stand on several files — months joined along
        // time, the entries of a CDS ZIP — and then has no single file of its
        // own. Every one of them goes into the archive; the first is also the
        // entry's `archivePath`, so everything that reads one file still works.
        const griddedFiles = entry.gridded
            ? entry.gridded.files.map(file => ({
                name: file.name || displayName,
                ...(includeData ? { archivePath: `data/${this._uniqueArchiveName(file.name || displayName, usedArchiveNames)}` } : {}),
            }))
            : null;
        // A generated dataset is saved as its recipe (and its formulas, with
        // the derived variables below) in a view and in a project alike: it
        // has no bytes, and is made again to the same values.
        const generated = this._serializeGenerated?.(entry) || null;
        const archivePath = includeData && !generated
            ? (griddedFiles?.length ? griddedFiles[0].archivePath : `data/${this._uniqueArchiveName(displayName, usedArchiveNames)}`)
            : null;
        const data = this.plotManager.files.get(fileId)?.data;
        // The reader's own choices, not what a scan of this morning's bytes
        // found: the file may have grown by the time the project is reopened.
        const csvProfile = data?.metadata?.csvProfile?.profileSource === 'user'
            ? this._cloneSerializable(csvProfileWithoutScan(data.metadata.csvProfile))
            : null;
        const derived = [...(this.derivedByFile.get(fileId) || new Map()).values()]
            .map(item => item.timeAxisIndex
                ? { name: item.name, timeAxisIndex: true, timeAxisKind: item.timeAxisKind || 'index' }
                : {
                    name: item.name,
                    formula: item.formula,
                    // What rand() and randn() draw from: with it the same
                    // noise comes back (src/expr/noise.js).
                    ...(Number.isInteger(item.seed) ? { seed: item.seed } : {}),
                });
        const dataTools = typeof this._serializeDataToolDefinitions === 'function'
            ? this._serializeDataToolDefinitions(fileId)
            : [];
        const invertedVariables = [...(this.plotManager.files.get(fileId)?.invertedVariables || [])];
        const gapSettings = this.plotManager.files.get(fileId)?.gapSettings;

        files.push({
            id: fileId,
            name: entry.name,
            extension: entry.extension,
            displayName,
            contentHash: entry.contentHash || '',
            transform: this._normalizeFileTransform(entry.transform),
            csvProfile,
            excel: entry.excel ? this._cloneSerializable(entry.excel) : null,
            matlab: entry.matlab ? this._cloneSerializable(entry.matlab) : null,
            // The data-tool preview placeholder is a drawing, not a variable: it
            // must never be written into a saved session.
            variableNames: data
                ? Object.entries(data.variables || {}).filter(([, v]) => !v?.previewOnly).map(([name]) => name)
                : [],
            derived,
            dataTools,
            invertedVariables,
            // Units set from a dashboard card (plots/methods/dashboard-methods.js).
            unitOverrides: this.plotManager.getUnitOverrides?.(fileId) || {},
            gapSettings: gapSettings ? this._cloneSerializable(gapSettings) : null,
            transformPanelExpanded: !!this._expandedFileTransforms?.has(fileId),
            archivePath,
            ...(generated ? { generated } : {}),
            // The map of a gridded dataset: the files it was opened from, how
            // they were joined, the places extracted on it and what it was
            // showing (gridded-methods.js).
            gridded: entry.gridded
                ? {
                    files: griddedFiles,
                    options: this._cloneSerializable(entry.gridded.options || {}),
                    view: this._griddedSessionState?.(fileId) || null,
                }
                : null,
            derivedDatasets: (this._derivedDatasetsOf?.(fileId) || [])
                .map(([datasetId]) => this._serializeDerivedDataset(datasetId))
                .filter(Boolean),
        });
    }

    const snapshot = {
        format: SESSION_FORMAT,
        version: SESSION_VERSION,
        appVersion: APP_VERSION,
        kind: includeData ? 'project' : 'view',
        savedAt: new Date().toISOString(),
        settings: this._captureSessionSettings(),
        files,
        activeFileId: this.activeFileId || null,
        layout: this._cloneSerializable(this.layoutManager.root),
        plots: this._capturePlotSessions(),
        // The tabs (tab-methods.js); the one on screen is the layout and
        // plots above.
        tabs: this._captureTabsForSession?.() || null,
    };
    // The Python script goes in; the traces drawn from Python's variables,
    // whose values are not saved, come out.
    return options.rollback ? snapshot : (this._pythonStripSession?.(snapshot) || snapshot);
};

proto._captureSessionSettings = function() {
    const sidebar = typeof document !== 'undefined' ? document.getElementById('sidebar') : null;
    const topBar = typeof document !== 'undefined' ? document.querySelector('.top-bar') : null;
    return {
        theme: this.theme,
        language: this.language,
        showDescriptions: !!this.showDescriptions,
        showPointCounts: this.showPointCounts !== false,
        numericVariablesOnly: !!this.numericVariablesOnly,
        sortAlphabetical: !!this.sortAlphabetical,
        scrollablePlotArea: !!this.scrollablePlotArea,
        mouseWheelZoom: !!this.mouseWheelZoom,
        // The scrollable plot area turned the wheel zoom off: turning it off gives the zoom back.
        wheelZoomOffByScroll: !!(this.scrollablePlotArea && this._wheelZoomOffByScroll),
        sliderWheel: !!this.sliderWheel,
        legendUnits: !!this.legendUnits,
        reloadAsNewVersionMode: !!this.reloadAsNewVersionMode,
        syncAxes: !!this.plotManager.syncAxes,
        syncHover: !!this.plotManager.syncHover,
        hoverInfoCorner: this.plotManager.hoverInfoCorner,
        hoverProximity: !!this.plotManager.hoverProximity,
        hoverRunParameters: this.plotManager.hoverRunParameters !== false,
        legendPosition: this.plotManager.legendPosition,
        legendOverlayCorner: this.plotManager.legendOverlayCorner,
        timeseriesVisualMaxPoints: this.plotManager.timeseriesVisualMaxPoints,
        phaseVisualMaxPoints: this.plotManager.phaseVisualMaxPoints,
        liveViewDefaults: this._cloneSerializable(this.plotManager.liveViewDefaults || {}),
        advancedSettings: this._cloneSerializable(this.advancedSettings || {}),
        variableFilterText: this._filterText || '',
        sidebarHidden: !!sidebar?.classList.contains('hidden'),
        sidebarWidth: sidebar?.style.width || '',
        topBarHidden: !!topBar?.classList.contains('hidden'),
    };
};

// `source`: the panel states to capture; those on screen unless a tab off
// screen hands its own (tab-methods.js).
proto._capturePlotSessions = function(source = this.plotManager.plots) {
    const plots = [];
    for (const [panelId, plot] of source) {
        plots.push({
            panelId,
            mode: plot.mode,
            traces: plot.traces.map(t => this._sessionTrace(t)),
            phaseTraces: plot.phaseTraces.map(t => this._sessionTrace(t)),
            phasePending: this._cloneSerializable(plot.phasePending),
            stateSlots: this._cloneSerializable(plot.stateSlots),
            stateAnimDim: plot.stateAnimDim || 2,
            stateConfig: this._cloneSerializable(plot.stateConfig),
            fft: this._cloneSerializable(plot.fft || this.plotManager._defaultFftState?.()),
            histogram: this._cloneSerializable(plot.histogram || this.plotManager._defaultHistogramState?.()),
            heatmap: this._cloneSerializable(plot.heatmap || this.plotManager._defaultCalendarHeatmapState?.()),
            temporalProfile: this._cloneSerializable(plot.temporalProfile || this.plotManager._defaultTemporalProfileState?.()),
            integral: this._cloneSerializable(plot.integral || this.plotManager._defaultIntegralState?.()),
            curveFit: this._cloneSerializable(plot.curveFit || this.plotManager._defaultCurveFitState?.()),
            trend: this._cloneSerializable(plot.trend || this.plotManager._defaultTrendState?.()),
            correlation: this._cloneSerializable(plot.correlation || this.plotManager._defaultCorrelationState?.()),
            phase2d: this._cloneSerializable(plot.phase2d || this.plotManager._defaultPhase2dState?.()),
            pairDisplay3D: this._cloneSerializable(plot.pairDisplay3D || {}),
            projection: plot.projection || 'orthographic',
            equalAspect2D: !!plot.equalAspect2D,
            liveView: this._cloneSerializable(plot.liveView || this.plotManager._defaultLiveViewPolicy(plot.mode)),
            cursors: this._cloneSerializable(plot.cursors || this.plotManager._defaultCursors()),
            cursorsSpectrum: this._cloneSerializable(plot.cursorsSpectrum || this.plotManager._defaultCursors()),
            showCameraOverlay: !!plot.showCameraOverlay,
            homeCamera: this._cloneSerializable(plot.homeCamera),
            animFrame: plot.animFrame || 0,
            animSpeed: plot.animSpeed || 1,
            animPlaying: !!plot.animPlaying,
            timeseriesStacked: !!plot.timeseriesStacked,
            timeseriesY2Enabled: !!plot.timeseriesY2Enabled,
            timeseriesYLog: !!plot.timeseriesYLog,
            timeseriesY2Log: !!plot.timeseriesY2Log,
            phase2dXLog: !!plot.phase2dXLog,
            phase2dYLog: !!plot.phase2dYLog,
            showNaN: !!plot.showNaN,
            showGaps: !!plot.showGaps,
            showSamples: !!plot.showSamples,
            showRepeated: !!plot.showRepeated,
            dashboard: this._cloneSerializable(plot.dashboard || this.plotManager._defaultDashboardState?.() || null),
            modeViews: this._cloneSerializable(plot._modeViews || {}),
            view: this.plotManager._capturePlotView(plot),
        });
    }
    return plots;
};

proto._parseSessionJson = function(text) {
    let session;
    try {
        session = JSON.parse(text);
    } catch {
        throw new Error(i18n.t('sessionInvalidFile'));
    }
    if (session?.format !== SESSION_FORMAT || session.version !== SESSION_VERSION) {
        throw new Error(i18n.t('sessionInvalidFile'));
    }
    return session;
};

proto._loadProjectDataFromZip = async function(session, entries, options = {}) {
    for (const fileMeta of session.files || []) {
        if (fileMeta.generated) continue;
        if (!fileMeta.archivePath) throw new Error(i18n.t('sessionMissingProjectData').replace('{file}', fileMeta.displayName || fileMeta.name || 'file'));
        const paths = fileMeta.gridded?.files?.length
            ? fileMeta.gridded.files.map(member => member.archivePath)
            : [fileMeta.archivePath];
        for (const path of paths) {
            if (!path || !entries[path]) throw new Error(i18n.t('sessionMissingProjectData').replace('{file}', fileMeta.displayName || fileMeta.name || path || fileMeta.archivePath));
        }
    }

    if (!options.replaceConfirmed && (this.files.size || this.plotManager.hasAnyTraces())) {
        const ok = await Modal.confirm(i18n.t('sessionProjectReplaceWarning'), { icon: 'ZIP' });
        if (!ok) {
            const err = new Error('Project load cancelled');
            err.name = 'AbortError';
            throw err;
        }
    }

    const previousActiveFileId = this.activeFileId;
    const previousSession = this._createSessionSnapshot({ includeData: false, rollback: true });
    const previousFiles = [...this.files.entries()];
    const previousPlotFiles = [...this.plotManager.files.entries()];
    const previousDerivedByFile = [...this.derivedByFile.entries()];
    const previousDataToolsByFile = [...(this.dataToolVariablesByFile || new Map()).entries()];
    const previousAdvancedSettings = this._cloneSerializable(this.advancedSettings || {});
    if (session.settings?.advancedSettings && this._normalizeAdvancedSettings) {
        this.advancedSettings = this._normalizeAdvancedSettings(session.settings.advancedSettings);
    }

    const stagedIds = [];
    const fileMap = new Map();
    try {
        for (const fileMeta of session.files || []) {
            if (fileMeta.generated) {
                // No bytes in the archive: the dataset is its recipe.
                const fileId = this._registerGeneratedDataset(fileMeta.generated, fileMeta.name, { deferUi: true });
                stagedIds.push(fileId);
                fileMap.set(fileMeta.id, fileId);
                continue;
            }
            const displayName = fileMeta.displayName || `${fileMeta.name || 'results'}${fileMeta.extension || '.mat'}`;
            // A gridded dataset comes back from all of its files at once, and
            // joined as it was: `griddedFiles` is what the map was built on.
            const members = (fileMeta.gridded?.files || [])
                .map(member => new File([entries[member.archivePath]], member.name || displayName));
            const file = members[0] || new File([entries[fileMeta.archivePath]], displayName);
            // The archived bytes of an Excel entry are the raw workbook; restore
            // the recorded sheet directly so the sheet picker never re-appears.
            const result = await this.loadFile(file, {
                excelSheetName: fileMeta.excel?.sheetName || null,
                // Sheets of one workbook come back grouped under it, as saved.
                excelWorkbook: fileMeta.excel?.workbookKey
                    ? { workbookKey: fileMeta.excel.workbookKey, sheets: fileMeta.excel.sheets || [] }
                    : null,
                matSelection: fileMeta.matlab || null,
                griddedFiles: members.length ? members : null,
                griddedOptions: fileMeta.gridded?.options || null,
                griddedTitle: fileMeta.name || '',
                deferUi: true,
                deferPlotRebuild: true,
                throwOnError: true,
            });
            if (!result?.fileId) throw new Error(i18n.t('sessionMissingProjectData').replace('{file}', file.name));
            stagedIds.push(result.fileId);
            fileMap.set(fileMeta.id, result.fileId);
        }
    } catch (err) {
        await this._discardStagedProjectFiles(stagedIds, previousActiveFileId);
        this.advancedSettings = previousAdvancedSettings;
        this.plotManager.setRelayoutRefreshMode?.(previousAdvancedSettings.panZoomRefreshMode || 'auto');
        throw err;
    }

    await this._commitStagedProjectFiles(stagedIds);
    return {
        fileMap,
        stagedIds,
        previousSession,
        previousFiles,
        previousPlotFiles,
        previousDerivedByFile,
        previousDataToolsByFile,
        previousActiveFileId,
        previousAdvancedSettings,
    };
};

proto._discardStagedProjectFiles = async function(stagedIds, previousActiveFileId = null) {
    for (const fileId of stagedIds || []) {
        const data = this.plotManager.files.get(fileId)?.data;
        try { await data?._duckdb?.source?.release?.(data); } catch (_) {}
        this.files.delete(fileId);
        this.plotManager.files.delete(fileId);
    }
    this.plotManager.activeFileId = previousActiveFileId && this.files.has(previousActiveFileId)
        ? previousActiveFileId
        : (this.files.keys().next().value || null);
};

proto._commitStagedProjectFiles = async function(stagedIds) {
    const stagedSet = new Set(stagedIds || []);
    const stagedFiles = [...stagedSet].map(fileId => [fileId, this.files.get(fileId)]);
    const stagedPlotFiles = [...stagedSet].map(fileId => [fileId, this.plotManager.files.get(fileId)]);

    this._resetWorkspaceForSession();
    for (const [fileId, entry] of stagedFiles) if (entry) this.files.set(fileId, entry);
    for (const [fileId, entry] of stagedPlotFiles) if (entry) this.plotManager.files.set(fileId, entry);
    this.plotManager.activeFileId = stagedIds?.[0] || null;
};

proto._finalizeProjectTransaction = async function(transaction) {
    for (const [, plotEntry] of transaction?.previousPlotFiles || []) {
        try { await plotEntry?.data?._duckdb?.source?.release?.(plotEntry.data); } catch (_) {}
    }
};

proto._rollbackProjectTransaction = async function(transaction) {
    for (const [, plotEntry] of this.plotManager.files) {
        try { await plotEntry?.data?._duckdb?.source?.release?.(plotEntry.data); } catch (_) {}
    }
    this._resetWorkspaceForSession();
    for (const [fileId, entry] of transaction?.previousFiles || []) this.files.set(fileId, entry);
    for (const [fileId, entry] of transaction?.previousPlotFiles || []) this.plotManager.files.set(fileId, entry);
    for (const [fileId, definitions] of transaction?.previousDerivedByFile || []) this.derivedByFile.set(fileId, definitions);
    for (const [fileId, definitions] of transaction?.previousDataToolsByFile || []) this.dataToolVariablesByFile.set(fileId, definitions);
    this.plotManager.activeFileId = transaction?.previousActiveFileId || null;
    this.advancedSettings = this._cloneSerializable(transaction?.previousAdvancedSettings || {});
    const previousMap = new Map((transaction?.previousSession?.files || []).map(meta => [meta.id, meta.id]));
    await this._applySessionSnapshot(transaction.previousSession, {
        source: 'view',
        fileMap: previousMap,
        silent: true,
    });
};

proto._applySessionSnapshot = async function(session, options = {}) {
    const givenMap = options.fileMap instanceof Map;
    const fileMap = givenMap ? options.fileMap : this._matchSessionFiles(session);
    // A view needs no file for a generated dataset: it is made again from the
    // recipe the view holds (generated-dataset-methods.js).
    const regenerated = givenMap ? [] : (this._restoreGeneratedFiles?.(session, fileMap) || []);
    const dropRegenerated = () => { for (const fileId of regenerated) this._discardGeneratedFile?.(fileId); };
    // The files the user stood in for the ones the view was saved with: their
    // signals are not required to all be there, and the view's own CSV
    // parsing applies to them whatever their content.
    const userMappedFileIds = new Set();
    let missing = this._missingSessionFiles(session, fileMap);
    const toConfirm = givenMap ? [] : this._sessionFilesToConfirm(session, fileMap);
    const remapCandidates = toConfirm.length ? this._sessionRemapCandidates(session, fileMap, toConfirm) : [];
    if (remapCandidates.length) {
        const picks = await this._promptSessionFileRemap(session, fileMap, remapCandidates, toConfirm);
        if (!picks) { dropRegenerated(); return false; }
        for (const meta of toConfirm) {
            if (picks.has(meta.id)) {
                fileMap.set(meta.id, picks.get(meta.id));
                userMappedFileIds.add(picks.get(meta.id));
            } else {
                // Left unassigned: the panels that plot from it come back empty.
                fileMap.delete(meta.id);
            }
        }
        missing = [];
    }
    if (missing.length) {
        const list = missing
            .map(item => `<li title="${this._escapeSessionHTML(item)}">${this._escapeSessionHTML(item)}</li>`)
            .join('');
        const body = `
            <div class="session-missing-intro">${this._escapeSessionHTML(i18n.t('sessionMissingFilesBody'))}</div>
            <ul class="session-missing-files">${list}</ul>
        `;
        await Modal.alert(i18n.t('sessionMissingFilesTitle'), body, {
            icon: 'JSON',
            html: true,
            className: 'modal-dialog-session-missing',
        });
        dropRegenerated();
        return false;
    }

    const settings = options.preserveTheme
        ? { ...(session.settings || {}), theme: this.theme }
        : (session.settings || {});
    this._applySessionSettings(settings);
    this._clearGeneratedVariablesForSession(fileMap);
    await this._applySessionFileMetadata(session, fileMap, {
        projectData: options.source === 'project',
        userMappedFileIds,
    });
    this._applySessionUnitOverrides(session, fileMap);
    // Before the derived variables and the panels: both may name a series
    // extracted on a map, which only exists once the map is put back.
    this._applySessionGriddedViews(session, fileMap);
    this._applySessionDerivedVariables(session, fileMap, { defer: true });
    this._applySessionDataToolVariables(session, fileMap, { defer: true });
    this._reapplySessionGeneratedVariables(session, fileMap);
    this._applySessionInvertedVariables(session, fileMap);
    // After the generated variables: a dataset may have been built from one.
    // Before the plots: they reference the datasets by the ids this maps.
    await this._applySessionDerivedDatasets(session, fileMap);
    // Again, now that the formula, data-tool and dataset signals exist: a
    // unit set on one of those is written into the variable rebuilt above.
    this._applySessionUnitOverrides(session, fileMap);
    // The tabs off screen keep their plots as saved, so their file ids are
    // translated now, with the map that is complete only from here on.
    this._applySessionTabs?.(session, fileMap);
    this._applySessionLayout(session.layout);
    await this._applySessionPlots(session.plots || [], fileMap);

    // The Python script the view was saved with, in the editor: not run.
    this._pythonRestoreSession?.(session);

    const mappedActive = fileMap.get(session.activeFileId);
    if (mappedActive) this.setActiveFile(mappedActive);
    else if (this.files.size) this.setActiveFile([...this.files.keys()][0]);

    this._updateTopBar();
    this._renderFilesList();
    this._updateActionButtons();
    this._syncSessionSettingsUI();
    const activeData = this.activeFileId ? this.plotManager.files.get(this.activeFileId)?.data : null;
    if (activeData) this.renderVariablesTree(activeData.tree);
    // Last, because it makes a file active and takes over the plot area: the
    // map of a session that was saved with one open.
    this._showRestoredGriddedView();
    this._resetDataToolPicker?.();
    this._syncStartScreen?.();

    if (!options.silent) {
        let body = i18n.t(options.source === 'project' ? 'sessionProjectLoadedBody' : 'sessionViewAppliedBody');
        const leftOut = this._sessionSignalsLeftOut(session, fileMap, userMappedFileIds);
        if (leftOut.length) {
            const shown = leftOut.slice(0, 8).join(', ') + (leftOut.length > 8 ? ', …' : '');
            body += `\n\n${i18n.t('sessionRemapLeftOut').replace('{names}', shown)}`;
        }
        await Modal.alert(
            i18n.t('sessionAppliedTitle'),
            body,
            { icon: options.source === 'project' ? 'ZIP' : 'JSON' },
        );
    }
    return true;
};

proto._matchSessionFiles = function(session) {
    const result = new Map();
    const usedOpenFiles = new Set();
    const metas = session.files || [];

    for (const meta of metas) {
        // A generated dataset is matched by its recipe, or made again
        // (_restoreGeneratedFiles): never by the look of its variables.
        if (meta.generated) continue;
        const candidates = [...this.files.entries()]
            .filter(([, entry]) => !this._generatedRecipe?.(entry))
            .filter(([fileId]) => !usedOpenFiles.has(fileId))
            .map(([fileId, entry]) => ({
                fileId,
                score: this._scoreSessionFileMatch(session, meta, fileId, entry),
            }))
            .filter(candidate => candidate.score > 0)
            .sort((a, b) => b.score - a.score);

        if (candidates.length) {
            result.set(meta.id, candidates[0].fileId);
            usedOpenFiles.add(candidates[0].fileId);
        }
    }

    return result;
};

proto._scoreSessionFileMatch = function(session, meta, fileId, entry) {
    const data = this.plotManager.files.get(fileId)?.data;
    if (!data) return 0;
    const displayName = this._fileDisplayName(entry);
    const sameHash = meta.contentHash && entry.contentHash && meta.contentHash === entry.contentHash;
    const sameName = String(meta.displayName || '').toLowerCase() === displayName.toLowerCase()
        || (String(meta.name || '').toLowerCase() === String(entry.name || '').toLowerCase()
            && String(meta.extension || '').toLowerCase() === String(entry.extension || '').toLowerCase());
    const required = this._sessionRequiredVariables(meta.id, session);
    const hasRequired = required.every(name =>
        !!data.variables?.[name]
        || !!(meta.derived || []).some(d => d.name === name)
        || !!(meta.dataTools || []).some(d => (d.targetMode || 'create') !== 'modify' && d.name === name)
    );

    let score = 0;
    if (sameHash) score += 1000;
    if (sameName && (!required.length || hasRequired)) score += 200;
    if (hasRequired) score += 100;
    if (!required.length && sameName) score += 25;

    if (!score) {
        const sessionVars = new Set(meta.variableNames || []);
        if (sessionVars.size) {
            let overlap = 0;
            for (const name of Object.keys(data.variables || {})) {
                if (sessionVars.has(name)) overlap++;
            }
            if (overlap) score += Math.min(50, overlap);
        }
    }

    if (required.length && !hasRequired && !sameHash) return 0;
    return hasRequired || sameHash || sameName ? score : 0;
};

proto._missingSessionFileMetas = function(session, fileMap) {
    return (session.files || []).filter(meta => {
        const fileId = fileMap.get(meta.id);
        const variables = fileId ? this.plotManager.files.get(fileId)?.data?.variables : null;
        if (!variables) return true;
        return this._sessionRequiredVariables(meta.id, session).some(name => !variables[name]);
    });
};

proto._missingSessionFiles = function(session, fileMap) {
    return this._missingSessionFileMetas(session, fileMap)
        .map(meta => {
            const required = this._sessionRequiredVariables(meta.id, session);
            const suffix = required.length ? ` (${required.slice(0, 5).join(', ')}${required.length > 5 ? ', ...' : ''})` : '';
            return `${meta.displayName || `${meta.name || 'results'}${meta.extension || ''}`}${suffix}`;
        });
};

// The same file the view was saved with: by content, or by name.
proto._sessionFileIsSameFile = function(meta, entry) {
    if (!entry) return false;
    if (meta.contentHash && entry.contentHash && meta.contentHash === entry.contentHash) return true;
    const displayName = this._fileDisplayName(entry);
    return String(meta.displayName || '').toLowerCase() === displayName.toLowerCase()
        || (String(meta.name || '').toLowerCase() === String(entry.name || '').toLowerCase()
            && String(meta.extension || '').toLowerCase() === String(entry.extension || '').toLowerCase());
};

// The files of a view the user is asked about: the ones with no open file
// that has their signals, and the ones matched to another file only because it
// has them (the same logger's file of the next hour). The latter is usually
// right, and is preselected, but it is a different file: the user says so, and
// the view's own CSV parsing then applies to it.
proto._sessionFilesToConfirm = function(session, fileMap) {
    const missingIds = new Set(this._missingSessionFileMetas(session, fileMap).map(meta => meta.id));
    return (session.files || []).filter(meta => missingIds.has(meta.id)
        || !this._sessionFileIsSameFile(meta, this.files.get(fileMap.get(meta.id))));
};

// The open files that can stand in for one the view needs: every one not
// already serving another of its files. A dataset derived from another file
// comes back with the session's own recipes, so it is never offered.
proto._sessionRemapCandidates = function(session, fileMap, toConfirm) {
    const askedIds = new Set(toConfirm.map(meta => meta.id));
    const used = new Set([...fileMap].filter(([metaId]) => !askedIds.has(metaId)).map(([, fileId]) => fileId));
    const candidates = [];
    for (const [fileId, entry] of this.files) {
        if (used.has(fileId)) continue;
        if (this._derivedDatasetRecipe?.(entry)) continue;
        const data = this.plotManager.files.get(fileId)?.data;
        if (!data?.variables) continue;
        candidates.push({
            fileId,
            name: this._fileDisplayName(entry),
            variables: new Set(Object.keys(data.variables)),
        });
    }
    return candidates;
};

proto._promptSessionFileRemap = function(session, fileMap, candidates, toConfirm) {
    const taken = new Set();
    const rows = toConfirm.map(meta => {
        const required = this._sessionRequiredVariables(meta.id, session);
        // What the automatic match found, else the open file that has the most
        // of the signals (the first one, when none has any).
        const matched = fileMap.get(meta.id);
        let selected = matched && candidates.some(item => item.fileId === matched) && !taken.has(matched) ? matched : '';
        if (!selected) {
            let best = -1;
            for (const candidate of candidates) {
                if (taken.has(candidate.fileId)) continue;
                const found = required.filter(name => candidate.variables.has(name)).length;
                if (found > best) { best = found; selected = candidate.fileId; }
            }
        }
        if (selected) taken.add(selected);
        return {
            id: meta.id,
            needed: meta.displayName || `${meta.name || 'results'}${meta.extension || ''}`,
            required,
            csvProfile: meta.csvProfile?.profileSource === 'user',
            selected,
        };
    });
    return SessionFileRemapDialog.open({ rows, candidates });
};

// The signals of the files the user picked that the picked file does not have:
// their traces were left out, which is worth saying once the view is up.
proto._sessionSignalsLeftOut = function(session, fileMap, userMappedFileIds) {
    if (!userMappedFileIds?.size) return [];
    const names = new Set();
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        if (!fileId || !userMappedFileIds.has(fileId)) continue;
        const variables = this.plotManager.files.get(fileId)?.data?.variables || {};
        for (const name of this._sessionRequiredVariables(meta.id, session)) {
            if (!variables[name]) names.add(name);
        }
    }
    return [...names];
};

proto._sessionRequiredVariables = function(sessionFileId, session) {
    if (!session) return [];
    const fileMeta = (session.files || []).find(file => file.id === sessionFileId);
    const derivedNames = new Set(fileMeta?.derived?.map(d => d.name) || []);
    const dataToolItems = fileMeta?.dataTools || [];
    const dataToolNames = new Set(dataToolItems
        .filter(item => (item.targetMode || 'create') !== 'modify')
        .map(item => item.name)
        .filter(Boolean));
    // The series extracted on a map come back with the session itself
    // (gridded.view), so a panel that plots one is not a file to look for.
    const griddedNames = new Set((fileMeta?.gridded?.view?.groups || [])
        .flatMap(group => group.sets || [])
        .flatMap(set => set.items || [])
        .map(item => item.name)
        .filter(Boolean));
    const generatedNames = new Set([...derivedNames, ...dataToolNames, ...griddedNames]);
    const names = new Set();
    for (const plot of [...(session.plots || []), ...(this._sessionHiddenTabPlots?.(session) || [])]) {
        for (const trace of plot.traces || []) {
            if (trace.fileId === sessionFileId && !generatedNames.has(trace.varName)) names.add(trace.varName);
        }
        for (const trace of plot.phaseTraces || []) {
            if (trace.fileId !== sessionFileId) continue;
            [trace.x, trace.y, trace.z].filter(Boolean).forEach(name => {
                if (!generatedNames.has(name)) names.add(name);
            });
        }
        if (plot.phasePending?.fileId === sessionFileId) {
            [plot.phasePending.x, plot.phasePending.y, plot.phasePending.z].filter(Boolean).forEach(name => {
                if (!generatedNames.has(name)) names.add(name);
            });
        }
        if (plot.stateSlots?.fileId === sessionFileId) {
            (plot.stateSlots.x || []).filter(Boolean).forEach(name => {
                if (!generatedNames.has(name)) names.add(name);
            });
            (plot.stateSlots.dx || []).filter(Boolean).forEach(name => {
                if (!generatedNames.has(name)) names.add(name);
            });
        }
    }
    dataToolItems.forEach(item => {
        if (item?.sourceName && !generatedNames.has(item.sourceName)) names.add(item.sourceName);
    });
    return [...names];
};

proto._applySessionSettings = function(settings) {
    if (settings.language) this.setLanguage(settings.language);
    if (settings.theme) this.applyTheme(settings.theme);
    this.showDescriptions = !!settings.showDescriptions;
    this.showPointCounts = settings.showPointCounts !== false;
    this.numericVariablesOnly = !!settings.numericVariablesOnly;
    this.sortAlphabetical = settings.sortAlphabetical !== false;
    this.reloadAsNewVersionMode = !!settings.reloadAsNewVersionMode;
    this.mouseWheelZoom = settings.mouseWheelZoom !== false;
    this.sliderWheel = settings.sliderWheel !== false;
    this.legendUnits = settings.legendUnits === true;
    this._filterText = String(settings.variableFilterText || '').trim().toLowerCase();
    this._sessionSidebarHidden = !!settings.sidebarHidden;
    this._sessionSidebarWidth = typeof settings.sidebarWidth === 'string' ? settings.sidebarWidth : '';
    this._sessionTopBarHidden = !!settings.topBarHidden;
    if (settings.advancedSettings && this._normalizeAdvancedSettings) {
        this.advancedSettings = this._normalizeAdvancedSettings(settings.advancedSettings);
        this._saveAdvancedSettings?.(this.advancedSettings);
        this.plotManager.setRelayoutRefreshMode?.(this.advancedSettings.panZoomRefreshMode);
    }
    this.plotManager.setSyncAxes(settings.syncAxes !== false);
    this.plotManager.setSyncHover(!!settings.syncHover);
    this.plotManager.setHoverInfoCorner(settings.hoverInfoCorner || 'bl');
    this.plotManager.setHoverProximity(settings.hoverProximity !== false);
    this.plotManager.setHoverRunParameters(settings.hoverRunParameters !== false);
    this.plotManager.setLegendPosition(settings.legendPosition || 'overlay');
    this.plotManager.setLegendOverlayCorner(settings.legendOverlayCorner || 'tl');
    this.plotManager.setMouseWheelZoom(this.mouseWheelZoom);
    this.plotManager.setLegendUnits(this.legendUnits);
    this.plotManager.setTimeseriesDownsamplingLimit(settings.timeseriesVisualMaxPoints ?? this.plotManager.timeseriesVisualMaxPoints);
    this.plotManager.setPhaseDownsamplingLimit(settings.phaseVisualMaxPoints ?? this.plotManager.phaseVisualMaxPoints);
    if (settings.liveViewDefaults) {
        this.plotManager.liveViewDefaults = {
            ...(this.plotManager.liveViewDefaults || {}),
            ...this._cloneSerializable(settings.liveViewDefaults),
        };
    }
    this.scrollablePlotArea = !!settings.scrollablePlotArea;
    this._wheelZoomOffByScroll = this.scrollablePlotArea && !this.mouseWheelZoom && settings.wheelZoomOffByScroll === true;
    this.layoutManager.setScrollablePlotArea(this.scrollablePlotArea);
    this._syncScrollablePlotAreaUI();
    this._syncHoverCornerPicker?.();
    this._syncSessionSettingsUI();
};

proto._applySessionDerivedDatasets = async function(session, fileMap) {
    for (const meta of session.files || []) {
        const sourceId = fileMap.get(meta.id);
        if (!sourceId || !Array.isArray(meta.derivedDatasets) || !meta.derivedDatasets.length) continue;
        if (typeof this._restoreDerivedDatasets !== 'function') continue;
        await this._restoreDerivedDatasets(meta.derivedDatasets, sourceId, fileMap);
    }
};

proto._clearGeneratedVariablesForSession = function(fileMap) {
    for (const fileId of new Set(fileMap.values())) {
        // The datasets derived from a matched file are generated content too:
        // the session brings its own recipes for that file.
        for (const [datasetId] of [...(this._derivedDatasetsUnder?.(fileId) || [])].reverse()) {
            this.plotManager.removeFile(datasetId);
            this.files.delete(datasetId);
            this.derivedByFile.delete(datasetId);
            this.dataToolVariablesByFile?.delete(datasetId);
            this._expandedFileTransforms?.delete(datasetId);
        }
        const data = this.plotManager.files.get(fileId)?.data;
        if (!data) continue;
        const toolDefinitions = this.dataToolVariablesByFile?.get(fileId) || new Map();
        for (const [name, definition] of toolDefinitions) {
            if ((definition.targetMode || 'create') === 'modify') {
                const variable = data.variables?.[definition.sourceName || name];
                const originalData = definition.originalData;
                if (variable && originalData?.length) {
                    variable.data = Array.from(originalData);
                    variable.dataType = this.parser._detectDataType(variable.data, 'variable');
                    variable.isConstant = this.parser._isConstantValues(variable.data);
                    delete variable.dataToolModified;
                    delete variable.dataTool;
                    delete variable._duckdbDataTool;
                }
            } else {
                delete data.variables?.[name];
            }
        }
        for (const name of this.derivedByFile.get(fileId)?.keys() || []) delete data.variables?.[name];
    }
    this.derivedByFile.clear();
    this.dataToolVariablesByFile?.clear();
};

proto._syncSessionSettingsUI = function() {
    if (typeof document === 'undefined') return;
    const checked = (selector, value) => {
        const input = document.querySelector(selector);
        if (input) input.checked = !!value;
    };
    checked('#link-time-axes', this.plotManager.syncAxes);
    checked('#sync-hover', this.plotManager.syncHover);
    checked('#hover-proximity', this.plotManager.hoverProximity);
    checked('#mouse-wheel-zoom', this.mouseWheelZoom);
    checked('#slider-wheel', this.sliderWheel);
    checked('#legend-units', this.legendUnits);
    checked('#scrollable-plot-area', this.scrollablePlotArea);
    checked('#reload-as-version-toggle', this.reloadAsNewVersionMode);
    document.querySelectorAll('input[name="legend-pos"]').forEach(input => {
        input.checked = input.value === this.plotManager.legendPosition;
    });
    document.getElementById('toggle-descriptions')?.classList.toggle('active', this.showDescriptions);
    this.togglePointCounts?.(this.showPointCounts !== false);
    this._syncNumericOnlyButton?.();
    document.getElementById('toggle-sort')?.classList.toggle('active', this.sortAlphabetical);
    const variableFilter = document.getElementById('variable-filter');
    if (variableFilter) variableFilter.value = this._filterText;
    const clearVariableFilter = document.getElementById('clear-variable-filter');
    if (clearVariableFilter) clearVariableFilter.hidden = !this._filterText;
    const sidebar = document.getElementById('sidebar');
    if (sidebar) {
        sidebar.classList.toggle('hidden', !!this._sessionSidebarHidden);
        if (this._sessionSidebarWidth) sidebar.style.width = this._sessionSidebarWidth;
    }
    // A restored view sets the class directly, so the control on the sidebar's
    // edge has to be told where the sidebar ended up.
    this._syncSidebarEdgeToggle?.();
    document.querySelector('.top-bar')?.classList.toggle('hidden', !!this._sessionTopBarHidden);
    this._syncTopBarEdgeToggle?.();
    this._applyReloadModeUI?.();
    this._syncLegendCornerPicker?.();
    this._syncHoverCornerPicker?.();
};

proto._applySessionFileMetadata = async function(session, fileMap, options = {}) {
    const skippedProfiles = [];
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const entry = fileId ? this.files.get(fileId) : null;
        if (!entry) continue;
        entry.transform = this._normalizeFileTransform(meta.transform);
        this._expandedFileTransforms ||= new Set();
        if (meta.transformPanelExpanded) this._expandedFileTransforms.add(fileId);
        else this._expandedFileTransforms.delete(fileId);
        this.plotManager.setFileTransform(fileId, entry.transform);
        const plotEntry = this.plotManager.files.get(fileId);
        if (plotEntry) plotEntry._transformCache = null;
        if (plotEntry && meta.gapSettings) {
            // Sanitized again when read (PlotManager._gapSettings).
            const dt = Number(meta.gapSettings.dt);
            const factor = Number(meta.gapSettings.factor);
            const unit = Number(meta.gapSettings.unit);
            plotEntry.gapSettings = {
                dt: Number.isFinite(dt) && dt > 0 ? dt : null,
                factor: Number.isFinite(factor) && factor > 1 ? factor : 1.5,
                ...(Number.isFinite(unit) && unit >= 0 ? { unit } : {}),
            };
        }
        if (meta.csvProfile?.profileSource !== 'user') continue;

        // A file picked to stand in for the saved one is another file by
        // definition: the parsing is what the user asked to reuse on it.
        const currentHash = entry.contentHash || '';
        const userMapped = !!options.userMappedFileIds?.has(fileId);
        if (!userMapped && meta.contentHash && currentHash && meta.contentHash !== currentHash) {
            skippedProfiles.push(meta.displayName || `${meta.name || 'results'}${meta.extension || ''}`);
            continue;
        }

        try {
            const displayName = this._fileDisplayName(entry);
            if (this._isExcelExtension?.(entry.extension)) {
                // Entry bytes are the raw workbook: re-derive the CSV view of
                // the recorded sheet (cached from load unless the session asks
                // for a different sheet) before applying the user profile.
                const { csvBuffer, sheetName, sheetNames } = await this._convertExcelEntryToCsvBuffer(entry, {
                    sheetName: meta.excel?.sheetName || null,
                });
                const data = await this._parseCsvResultBuffer(displayName, csvBuffer, null, {
                    csvProfile: meta.csvProfile,
                });
                data.metadata.excel = { sheetName, sheetNames: sheetNames || entry.excel?.sheetNames || null };
                entry.excel = { ...entry.excel, ...data.metadata.excel };
                this.plotManager.updateFileData(fileId, data);
                continue;
            }
            const streamable = this._canParseFromFile?.(entry.file, entry.extension);
            const latestFile = streamable
                ? (options.projectData ? entry.file : await this._readLatestFileForStreamableReload(entry))
                : null;
            const buffer = streamable ? null : await this._readLatestBuffer(entry);
            const contentHash = buffer
                ? await this._hashBuffer(buffer)
                : this._fileFingerprint(latestFile || entry.file);
            const data = await this._parseCsvResultBuffer(displayName, buffer, latestFile || entry.file, {
                csvProfile: meta.csvProfile,
            });
            entry.buffer = buffer;
            entry.contentHash = contentHash;
            this.plotManager.updateFileData(fileId, data);
        } catch (err) {
            console.warn('[session] could not restore CSV parsing profile:', err?.message || err);
            skippedProfiles.push(meta.displayName || `${meta.name || 'results'}${meta.extension || ''}`);
        }
    }
    if (skippedProfiles.length) {
        await Modal.alert(
            i18n.t('csvProfileRestoreSkippedTitle'),
            i18n.t('csvProfileRestoreSkippedBody').replace('{files}', skippedProfiles.join(', ')),
            { icon: 'CSV' },
        );
    }
};

/**
 * The maps of the session: for every gridded dataset, the places extracted on
 * it with their series (the panels reference those by name) and what the map
 * was showing. The dataset itself was opened by `_loadProjectDataFromZip`,
 * from all of its files.
 */
// The units a view's cards gave its signals, on the files it is applied to
// (the file picked in place of the saved one included). A file the view has
// none for gets its own units back.
proto._applySessionUnitOverrides = function(session, fileMap) {
    if (typeof this.plotManager.setUnitOverrides !== 'function') return;
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        if (fileId) this.plotManager.setUnitOverrides(fileId, meta.unitOverrides || {});
    }
};

proto._applySessionGriddedViews = function(session, fileMap) {
    if (typeof this._griddedRestoreSession !== 'function') return;
    const state = this._griddedState();
    // A project replaced the open files: the maps of the ones that are gone
    // close, and their datasets in the worker with them.
    for (const fileId of [...state.views.keys()]) {
        if (!this.files.has(fileId)) this._griddedReleaseFile(fileId);
    }
    state.restoreOpenFileId = null;
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const saved = meta.gridded?.view;
        if (!fileId || !saved) continue;
        if (!this._griddedRestoreSession(fileId, saved)) continue;
        if (saved.open) state.restoreOpenFileId = fileId;
    }
};

/** Reopens the map a session was saved with, once everything else is back. */
proto._showRestoredGriddedView = function() {
    if (typeof this._griddedState !== 'function') return;
    const state = this._griddedState();
    const fileId = state.restoreOpenFileId;
    state.restoreOpenFileId = null;
    if (fileId && this.files.get(fileId)?.gridded) this._showGriddedView(fileId);
};

proto._applySessionDerivedVariables = function(session, fileMap, options = {}) {
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
        if (!fileId || !data) continue;
        const definitions = new Map();
        for (const item of meta.derived || []) {
            // Sessions written before the three time-axis signals existed carry
            // no kind; those entries are the sample index.
            definitions.set(item.name, {
                name: item.name,
                formula: item.formula,
                ...(Number.isInteger(item.seed) ? { seed: item.seed } : {}),
                timeAxisIndex: item.timeAxisIndex,
                ...(item.timeAxisIndex ? { timeAxisKind: item.timeAxisKind || 'index' } : {}),
                variable: null,
            });
        }
        if (definitions.size) {
            this.derivedByFile.set(fileId, definitions);
            if (!options.defer) this._reapplyDerivedVariables(fileId, data);
        } else {
            this.derivedByFile.delete(fileId);
        }
    }
};

proto._applySessionDataToolVariables = function(session, fileMap, options = {}) {
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
        if (!fileId || !data) continue;
        const definitions = new Map();
        for (const item of meta.dataTools || []) {
            definitions.set(item.name, {
                name: item.name,
                tool: item.tool,
                targetMode: item.targetMode || 'create',
                sourceName: item.sourceName,
                method: item.method,
                params: this._cloneSerializable(item.params || {}),
                replacement: item.replacement || 'nan',
                steps: Array.isArray(item.steps) ? this._cloneSerializable(item.steps) : undefined,
                variable: null,
            });
        }
        if (definitions.size) {
            this.dataToolVariablesByFile.set(fileId, definitions);
            if (!options.defer) this._reapplyDataToolVariables?.(fileId, data);
        } else {
            this.dataToolVariablesByFile.delete(fileId);
        }
    }
};

proto._reapplySessionGeneratedVariables = function(session, fileMap) {
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
        if (!fileId || !data) continue;

        const pendingDerived = new Map(this.derivedByFile.get(fileId) || []);
        const pendingTools = new Map(this.dataToolVariablesByFile?.get(fileId) || []);
        const knownVariableNames = new Set([
            ...Object.keys(data.variables || {}),
            ...pendingDerived.keys(),
            ...pendingTools.keys(),
        ]);
        const maxPasses = pendingDerived.size + pendingTools.size + 1;
        for (let pass = 0; pass < maxPasses && (pendingDerived.size || pendingTools.size); pass++) {
            let progressed = false;
            for (const [name, definition] of [...pendingTools]) {
                if (this._reapplyDataToolDefinition?.(fileId, data, name, definition)) {
                    pendingTools.delete(name);
                    progressed = true;
                }
            }
            for (const [name, entry] of [...pendingDerived]) {
                // The time-axis index has no formula, hence no variable references.
                const references = entry.timeAxisIndex
                    ? []
                    : (this._derivedFormulaReferences?.(entry.formula, knownVariableNames) || []);
                const waitsForModifier = [...pendingTools.values()].some(definition => (
                    (definition.targetMode || 'create') === 'modify'
                    && references.includes(definition.sourceName)
                ));
                if (waitsForModifier) continue;
                if (this._reapplyDerivedVariable?.(fileId, data, name, entry)) {
                    pendingDerived.delete(name);
                    progressed = true;
                }
            }
            if (!progressed) break;
        }
        if (data._duckdb) this._refreshLazyDataToolOverview?.(data);
        if (pendingDerived.size || pendingTools.size) {
            console.warn('[session] unresolved generated variables:', [
                ...pendingDerived.keys(),
                ...pendingTools.keys(),
            ].join(', '));
        }
    }
};

proto._applySessionInvertedVariables = function(session, fileMap) {
    for (const meta of session.files || []) {
        const fileId = fileMap.get(meta.id);
        const plotEntry = fileId ? this.plotManager.files.get(fileId) : null;
        if (!plotEntry) continue;
        plotEntry.invertedVariables = new Set(
            (meta.invertedVariables || []).filter(name => !!plotEntry.data?.variables?.[name]),
        );
        plotEntry._transformCache = null;
    }
};

proto._applySessionLayout = function(layout) {
    if (!layout) return;
    if (this.layoutManager.onPanelUnmount) {
        this.layoutManager._collectPanelIds(this.layoutManager.root).forEach(id => this.layoutManager.onPanelUnmount(id));
    }
    this.layoutManager.root = this._cloneSerializable(layout);
    this.layoutManager.render();
};

proto._applySessionPlots = async function(plotSessions, fileMap) {
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const saved of plotSessions) {
        const plot = this.plotManager.plots.get(saved.panelId);
        if (!plot) continue;

        this.plotManager._stopAnim(plot);
        plot.mode = saved.mode || 'timeseries';
        plot.traces = (saved.traces || [])
            .map(trace => ({ ...this._sessionTrace(trace), fileId: fileMap.get(trace.fileId) }))
            .filter(trace => trace.fileId && this._sessionTraceExists(trace));
        plot.phaseTraces = (saved.phaseTraces || [])
            .map(trace => ({ ...this._sessionTrace(trace), fileId: fileMap.get(trace.fileId) }))
            .filter(trace => trace.fileId && this._sessionPhaseTraceExists(trace));
        plot.phasePending = { x: null, y: null, z: null, fileId: null };
        plot.stateAnimDim = saved.stateAnimDim || 2;
        plot.stateConfig = { ...plot.stateConfig, ...(saved.stateConfig || {}) };
        plot.fft = this.plotManager._normalizeFftState
            ? this.plotManager._normalizeFftState(saved.fft || plot.fft)
            : this._cloneSerializable(saved.fft || plot.fft);
        plot.histogram = this.plotManager._normalizeHistogramState
            ? this.plotManager._normalizeHistogramState(saved.histogram || plot.histogram || {})
            : this._cloneSerializable(saved.histogram || plot.histogram);
        plot.heatmap = this.plotManager._normalizeCalendarHeatmapState
            ? this.plotManager._normalizeCalendarHeatmapState(saved.heatmap || plot.heatmap || {})
            : this._cloneSerializable(saved.heatmap || plot.heatmap);
        plot.temporalProfile = this.plotManager._normalizeTemporalProfileState
            ? this.plotManager._normalizeTemporalProfileState(saved.temporalProfile || plot.temporalProfile || {})
            : this._cloneSerializable(saved.temporalProfile || plot.temporalProfile);
        plot.integral = this.plotManager._normalizeIntegralState
            ? this.plotManager._normalizeIntegralState(saved.integral || plot.integral || {})
            : this._cloneSerializable(saved.integral || plot.integral);
        // Totals are recomputed from the restored range, so a saved warning list
        // would describe a computation that has not run yet.
        if (plot.integral) plot.integral.warnings = [];
        plot.curveFit = this.plotManager._normalizeCurveFitState
            ? this.plotManager._normalizeCurveFitState(saved.curveFit || plot.curveFit || {})
            : this._cloneSerializable(saved.curveFit || plot.curveFit);
        plot.trend = this.plotManager._normalizeTrendState
            ? this.plotManager._normalizeTrendState(saved.trend || plot.trend || {})
            : this._cloneSerializable(saved.trend || plot.trend);
        plot.correlation = this.plotManager._normalizeCorrelationState
            ? this.plotManager._normalizeCorrelationState(saved.correlation || plot.correlation || {})
            : this._cloneSerializable(saved.correlation || plot.correlation);
        // Correlation results (r) are never persisted — the rebuilt panel
        // recomputes them from the restored pairs — so start clean: drop any
        // saved warnings/dirty flag that the fresh compute will regenerate.
        if (plot.correlation) { plot.correlation.warnings = []; plot.correlation.dirty = false; }
        plot.phase2d = this.plotManager._normalizePhase2dState
            ? this.plotManager._normalizePhase2dState(saved.phase2d || plot.phase2d || {})
            : this._cloneSerializable(saved.phase2d || plot.phase2d);
        if (plot.phase2d) { plot.phase2d.warnings = []; plot.phase2d.dirty = false; }
        plot.pairDisplay3D = this.plotManager._normalizePairDisplay3D?.(saved.pairDisplay3D) || {};
        plot.projection = saved.projection || 'orthographic';
        plot.equalAspect2D = !!saved.equalAspect2D;
        plot.liveView = this._cloneSerializable(saved.liveView || this.plotManager._defaultLiveViewPolicy(plot.mode));
        plot.cursors = this._cloneSerializable(saved.cursors || this.plotManager._defaultCursors());
        plot.cursorsSpectrum = this._cloneSerializable(saved.cursorsSpectrum || this.plotManager._defaultCursors());
        plot.showCameraOverlay = !!saved.showCameraOverlay;
        plot.homeCamera = this._cloneSerializable(saved.homeCamera);
        plot.animFrame = saved.animFrame || 0;
        plot.animSpeed = saved.animSpeed || 1;
        plot.autoPlayOnRender = !!saved.animPlaying;
        plot.timeseriesStacked = !!saved.timeseriesStacked && !saved.timeseriesY2Enabled;
        plot.timeseriesY2Enabled = !!saved.timeseriesY2Enabled;
        // The saved view's ranges are in the units of these scales (log10 on
        // a log axis), so they are restored together.
        plot.timeseriesYLog = !!saved.timeseriesYLog;
        plot.timeseriesY2Log = !!saved.timeseriesY2Log;
        plot.phase2dXLog = !!saved.phase2dXLog;
        plot.phase2dYLog = !!saved.phase2dYLog;
        // Sessions saved before NaN/Inf and Gaps were split carry the single
        // Missing/NaN flag: it meant both.
        plot.showNaN = !!(saved.showNaN ?? saved.showMissingData);
        plot.showGaps = !!(saved.showGaps ?? saved.showMissingData);
        plot.showSamples = !!saved.showSamples;
        plot.showRepeated = !!saved.showRepeated;
        plot.dashboard = this.plotManager._normalizeDashboardState?.(saved.dashboard || {}) || plot.dashboard;
        plot._modeViews = this._cloneSerializable(saved.modeViews || {});
        if (!plot.timeseriesY2Enabled) plot.traces.forEach(trace => { trace.axis = 'y'; });
        plot.stateSlots = this._mappedStateSlots(saved.stateSlots, fileMap);
        plot.phasePending = this._mappedPhasePending(saved.phasePending, fileMap);

        if (saved.view) {
            plot._pendingViewRestore = this._cloneSerializable(saved.view);
            // Marks this as a view the USER saved, as opposed to the one a mode
            // switch carries over. Only the former outranks a panel's own
            // opening view; the latter is exactly what should be replaced.
            plot._viewRestoreFromSession = true;
        }
        if (typeof document !== 'undefined' && typeof this.plotManager._injectModeButtons === 'function') {
            const panelEl = document.querySelector(`.layout-panel[data-id="${saved.panelId}"]`);
            if (panelEl) this.plotManager._injectModeButtons(saved.panelId, panelEl, plot.mode);
        }
        this.plotManager._rebuildPanel(saved.panelId);
    }
};

proto._sessionTraceExists = function(trace) {
    return !!this.plotManager.files.get(trace.fileId)?.data?.variables?.[trace.varName];
};

proto._sessionPhaseTraceExists = function(trace) {
    const variables = this.plotManager.files.get(trace.fileId)?.data?.variables || {};
    return !!variables[trace.x] && !!variables[trace.y] && (!trace.z || !!variables[trace.z]);
};

proto._mappedStateSlots = function(slots, fileMap) {
    const fileId = fileMap.get(slots?.fileId);
    const variables = fileId ? this.plotManager.files.get(fileId)?.data?.variables || {} : {};
    const x = (slots?.x || []).filter(name => !!variables[name]);
    // Slot by slot (a state variable may have no signal as its derivative);
    // the panel works the derivatives out again when it is drawn
    // (PlotManager._resolveStateDerivatives), from the choices kept here.
    const dx = x.map((name) => {
        const saved = slots.dx?.[(slots.x || []).indexOf(name)];
        return saved && variables[saved] ? saved : null;
    });
    const dxChoice = {};
    for (const [name, choice] of Object.entries(slots?.dxChoice || {})) {
        if (!x.includes(name)) continue;
        if (choice?.source === 'signal' && variables[choice.name]) dxChoice[name] = { source: 'signal', name: choice.name };
        else if (choice?.source === 'computed' || choice?.source === 'none') dxChoice[name] = { source: choice.source };
    }
    return { x, dx, fileId: fileId || null, ...(Object.keys(dxChoice).length ? { dxChoice } : {}) };
};

proto._mappedPhasePending = function(pending, fileMap) {
    const fileId = fileMap.get(pending?.fileId);
    if (!fileId) return { x: null, y: null, z: null, fileId: null };
    const variables = this.plotManager.files.get(fileId)?.data?.variables || {};
    const x = pending?.x && variables[pending.x] ? pending.x : null;
    const y = pending?.y && variables[pending.y] ? pending.y : null;
    const z = pending?.z && variables[pending.z] ? pending.z : null;
    return { x, y, z, fileId: x || y || z ? fileId : null };
};

proto._resetWorkspaceForSession = function() {
    if (this.layoutManager.onPanelUnmount) {
        this.layoutManager._collectPanelIds(this.layoutManager.root).forEach(id => this.layoutManager.onPanelUnmount(id));
    }
    this.files.clear();
    this.plotManager.files.clear();
    this.plotManager.plots.clear();
    this.plotManager.activeFileId = null;
    this.derivedByFile.clear();
    this._clearDataToolDefinitions?.();
    this._expandedFileTransforms.clear();
    this._clearVariableSelection();
    this.layoutManager.reset();
};

proto._downloadBlob = function(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

proto._defaultSessionFileName = function(kind, extension) {
    const base = this.activeFileId
        ? this._fileBaseName(this._fileDisplayName(this.files.get(this.activeFileId)))
        : 'timeseries-explorer';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    return `${this._safeFileName(base)}-${kind}-${stamp}.${extension}`;
};

proto._uniqueArchiveName = function(filename, used) {
    const safe = this._safeFileName(filename);
    let candidate = safe;
    let index = 2;
    while (used.has(candidate.toLowerCase())) {
        const ext = this._fileExtension(safe);
        const stem = ext ? safe.slice(0, -ext.length) : safe;
        candidate = `${stem}-${index}${ext}`;
        index++;
    }
    used.add(candidate.toLowerCase());
    return candidate;
};

proto._safeFileName = function(value) {
    const clean = String(value || 'session')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/\s+/g, '_')
        .replace(/^_+|_+$/g, '');
    return clean || 'session';
};

// A trace as a session holds it: what the user chose (signal, axis, colour…),
// without what the app keeps on it while it draws. A field whose name starts
// with `_` is working state — on a file in memory-saving mode,
// `_lazyDetailCache` is the rows last read for the visible window: saved, a
// view carried hundreds of KB of data per trace, and loaded on another file it
// could have been drawn as that file's. Dropped on the way out, and on the way
// in for the views already saved with it.
proto._sessionTrace = function(trace) {
    if (!trace || typeof trace !== 'object') return trace;
    const kept = {};
    for (const [key, value] of Object.entries(trace)) {
        if (!key.startsWith('_')) kept[key] = value;
    }
    return this._cloneSerializable(kept);
};

proto._cloneSerializable = function(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
};

proto._escapeSessionHTML = function(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[ch]));
};

proto._isSupportedSessionFileName = function(filename) {
    const extension = this._fileExtension(filename);
    return extension === '.json' || extension === '.zip' || RESULT_FILE_EXTENSIONS.includes(extension);
};

}
