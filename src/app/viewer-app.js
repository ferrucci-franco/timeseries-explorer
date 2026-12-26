import MatParser from '../parsers/mat-parser.js';
import CsvParser from '../parsers/csv-parser.js';
import i18n from '../i18n/index.js';
import Modal from '../ui/modal.js';
import LayoutManager from '../ui/layout-manager.js';
import PlotManager from '../plots/plot-manager.js';
import { installFileMethods } from './methods/file-methods.js';
import { installGriddedMethods } from './methods/gridded-methods.js';
import { installUiMethods } from './methods/ui-methods.js';
import { installDerivedMethods } from './methods/derived-methods.js';
import { installFormulaEditorMethods } from './methods/formula-editor-methods.js';
import { installTimeAxisInspectorMethods } from './methods/time-axis-inspector-methods.js';
import { installDataToolsMethods } from './methods/data-tools-methods.js';
import { installOutlierManualMethods } from './methods/outlier-manual-methods.js';
import { installDataToolGalleryMethods } from './methods/data-tool-gallery-methods.js';
import { installLazyDataToolsMethods } from './methods/lazy-data-tools-methods.js';
import { installLazyDatasetMethods } from './methods/lazy-dataset-methods.js';
import { installResampleMethods } from './methods/resample-methods.js';
import { installDerivedDatasetMethods } from './methods/derived-dataset-methods.js';
import { installGeneratedDatasetMethods } from './methods/generated-dataset-methods.js';
import { installCreateDataMethods } from './methods/create-data-methods.js';
import { installShareLinkMethods } from './methods/share-link-methods.js';
import { installIncomingDataMethods } from './methods/incoming-data-methods.js';
import { installXcorrMethods } from './methods/xcorr-methods.js';
import { installCollapseMethods } from './methods/collapse-methods.js';
import { installFilterMethods } from './methods/filter-methods.js';
import { installTreeMethods } from './methods/tree-methods.js';
import { installSessionMethods } from './methods/session-methods.js';
import { installLiveUpdateMethods } from './methods/live-update-methods.js';
import { installTabMethods } from './methods/tab-methods.js';
import { installCompactMethods } from './methods/compact-methods.js';
import { installCompactCursorMethods } from './methods/compact-cursor-methods.js';
import { installCompactDerivedMethods } from './methods/compact-derived-methods.js';
import { installCompactToolsMethods } from './methods/compact-tools-methods.js';
import { installVersionCheckMethods } from './methods/version-check-methods.js';
import { installPythonMethods } from './methods/python-methods.js';
import { installPythonPanelMethods } from './methods/python-panel-methods.js';
import { installPythonLoadMethods } from './methods/python-load-methods.js';
import { installPythonPlotMethods } from './methods/python-plot-methods.js';
import { installPythonHelpMethods } from './methods/python-help-methods.js';
import { installAiMethods } from './methods/ai-methods.js';
import { installAiChatMethods } from './methods/ai-chat-methods.js';
import { installAiMenuMethods } from './methods/ai-menu-methods.js';
import { initialCapabilities, resolveCapabilities } from './capabilities.js';
import { ADVANCED_SETTINGS_VERSION, migrateAdvancedSettings } from './advanced-settings-migration.js';
import {
    NUMBER_DECIMAL_CHOICES,
    NUMBER_GROUP_CHOICES,
    plotlySeparators,
} from '../utils/number-format.js';
import { setPlotNumberSeparators } from '../vendor/plotly.js';
import { DEMO_MODE, demoParam, readLocal, writeLocal } from './demo-mode.js';
import { LANGUAGE_STORAGE_KEY, startupLanguage } from '../i18n/language-preference.js';

class OpenModelicaViewer {
    constructor() {
        // Safari on iOS applies :active — the pressed look every button has
        // (base.css) — only on a page that listens for touches. An empty,
        // passive listener is the switch; it blocks no scrolling.
        document.addEventListener('touchstart', () => {}, { passive: true });
        this.parser      = new MatParser();
        this.csvParser   = new CsvParser(this.parser);
        this.files       = new Map();   // fileId → { file, name }
        this._nextFileId = 1;
        this.theme       = ['light', 'dark'].includes(demoParam('theme')) ? demoParam('theme') : OpenModelicaViewer.getStartupTheme();
        this.language    = 'en';
        this.showDescriptions = false;
        this.showPointCounts = true;
        this.numericVariablesOnly = false;
        this.sortAlphabetical = true;
        this._currentTree     = null;
        this._filterText      = '';
        this._loadedScripts   = new Set();
        this.derivedByFile    = new Map();
        this.dataToolVariablesByFile = new Map();
        this._suggestionIndex = 0;
        this.selectedVariables = new Set();
        // Where a Shift+click range starts: the last variable clicked without
        // Shift. Cleared with the selection (_clearVariableSelection).
        this._selectionAnchor = null;
        this._expandedFileTransforms = new Set();
        this._exampleLoading = false;
        this._exampleLoadToken = null;
        this._exampleLoadingEscHandler = null;
        this.reloadAsNewVersionMode = false;
        this.scrollablePlotArea = false;
        this.mouseWheelZoom = true;
        this.sliderWheel = true;
        this.legendUnits = false;
        this.capabilities = initialCapabilities();
        this.advancedSettings = this._loadAdvancedSettings();

        this.layoutManager = new LayoutManager('plots-area');
        this.plotManager   = new PlotManager(this.parser);
        this.plotManager.setRelayoutRefreshMode(this.advancedSettings.panZoomRefreshMode);
        this.layoutManager.setScrollablePlotArea(this.scrollablePlotArea);

        this.layoutManager.onPanelMount   = (id, el) => this.plotManager.onPanelMount(id, el);
        this.layoutManager.onPanelUnmount = (id)     => this.plotManager.onPanelUnmount(id);
        this.layoutManager.onPanelDetach  = (id)     => this.plotManager.onPanelDetach(id);
        this.plotManager.onTimeAxisVariableDrop = (timeVarName) => this._handleTimeAxisDrop(timeVarName);
        this.plotManager.onPairAcrossFiles = request => this._pythonJoinPair(request);
        this.plotManager.onPythonVariableDrop = (panelId, panelEl, source, options) => this._pythonPlotVariable(panelId, panelEl, source, options);
        // An analysis that hands a result back as a signal (Curve Fit) does it as
        // a formula variable, which the app owns.
        this.plotManager.onCreateFormulaVariable = (fileId, name, formula) => this._createFormulaVariableFor(fileId, name, formula);
        // Long jobs inside PlotManager borrow the app's loading overlay. Kept
        // as a hook, like the one above: the plot manager owns no UI of its own.
        this.plotManager.onBusyOverlay = (options) => this._showBusyOverlay(options);
        // Dashboard cards (plots/methods/dashboard-methods.js): LIVE while their
        // file is followed, and the sidebar redrawn when a card sets a unit.
        this.plotManager.isFileLive = (fileId) => !!this.files.get(fileId)?.liveUpdate?.enabled;
        this.plotManager.onVariableUnitChanged = (fileId) => {
            if (fileId === this.activeFileId && this._currentTree) this._renderFilteredTree?.();
        };

        this.applyTheme(this.theme);
        this.initEventListeners();
        this.initDragAndDrop();
        this.initSidebarResize();
        this.initTopBarToggle();
        i18n.setLanguage('en');
        // The guide's frame speaks the language of the app around it, and
        // neither reads nor leaves a preference. Otherwise: the language picked
        // by hand, else the browser's, else English (language-preference.js).
        const startLang = DEMO_MODE ? demoParam('lang') : this._startupLanguage();
        if (startLang && startLang !== 'en') this.setLanguage(startLang);
        // After the language and the stored settings are both in place: the
        // language supplies the default the overrides sit on.
        this._applyNumberFormat();
        this._syncSpellcheckLanguage();
        this._setDropZoneStatus(false);
        // Before the first render, which it has to see to show one plot at a time.
        this.initCompactLayout();

        this.layoutManager.render();
        this.initTabs();
        this._updateActionButtons();
        this._applyReloadModeUI();
        this._applyCapabilitiesToUi();
        this._refreshCapabilities();
        // Said once, on a device where it is the difference between a usable
        // app and a blank one: how to put a variable on a panel with a finger
        // (#110). After the first paint, so it does not hold the app up.
        if (!DEMO_MODE) setTimeout(() => this._showTouchHintIfNeeded?.(), 800);
        // Full Desktop's Feedback command opens this page with the form
        // requested in the query (src/app/feedback-transport.js): that edition
        // transmits nothing itself, so the browser files the report for it.
        if (!DEMO_MODE) this.openFeedbackFromUrl?.();
        // An address that carries a generated dataset ("Copy link" in Create
        // data) makes it: methods/share-link-methods.js.
        if (!DEMO_MODE) this._shareLinkOpening = this.openShareLinkFromUrl?.();
        // Another app of the author opened this page to hand it a file
        // ("Open in unditas" in Bloquitos): methods/incoming-data-methods.js.
        // Before the version check, which must not reload a page that is
        // receiving something.
        this.initIncomingData();
        this._syncGuideNewMark?.();
        // A newer build deployed since this page was cached: switch to it, or
        // offer to when files are open (methods/version-check-methods.js).
        this.initVersionCheck();
        // AI assistants over MCP, on the desktop only (methods/ai-methods.js).
        if (!DEMO_MODE) this._aiInit?.();
    }

    // ─── File management ───────────────────────────────────────────

    get activeFileId() { return this.plotManager.activeFileId; }

    // ─── Theme & language ──────────────────────────────────────────

    static getStartupTheme() {
        const hour = new Date().getHours();
        return hour >= 7 && hour < 18 ? 'light' : 'dark';
    }

    // The spellchecker follows the app's language until the user picks a
    // dictionary by hand from the desktop right-click menu (#41). The labels
    // travel with it because the main process has no i18n of its own, and the
    // translations belong in src/i18n where one guard covers them all.
    _syncSpellcheckLanguage() {
        try {
            // Also the web build's business: it is what tells Chrome which
            // dictionary to use in a textarea, and what a screen reader reads.
            // A bare 'zh' leaves the browser to guess the script; naming the
            // Simplified-Chinese region picks the matching CJK fonts.
            document.documentElement.lang = i18n.currentLang === 'zh' ? 'zh-CN' : i18n.currentLang;
        } catch (_) { /* no document: nothing to label */ }
        window.omvDesktop?.setSpellcheck?.({
            uiLanguage: i18n.currentLang,
            labels: {
                spellcheckLanguageMenu: i18n.t('spellcheckLanguageMenu'),
                spellcheckAddToDictionary: i18n.t('spellcheckAddToDictionary'),
                spellcheckNoSuggestions: i18n.t('spellcheckNoSuggestions'),
            },
        });
        // The desktop's save dialogs are titled by the main process too.
        window.omvDesktop?.setSaveDialogTitle?.(i18n.t('desktopSaveDialogTitle'));
    }

    // The language to open in: a choice made by hand (the desktop's settings
    // file first, whose origin does not move with the port, then the
    // browser's storage), else the browser's languages, else English.
    _startupLanguage() {
        let browserLanguages = [];
        try {
            browserLanguages = navigator.languages?.length ? [...navigator.languages] : [navigator.language];
        } catch (_) { /* no navigator: English */ }
        return startupLanguage({
            stored: [window.omvDesktop?.uiLanguage, readLocal(LANGUAGE_STORAGE_KEY)].filter(Boolean),
            browserLanguages,
        });
    }

    // A language picked by hand, from the language menu or the phone's
    // settings: applied, and remembered for the next start. A session that
    // brings its own language calls setLanguage alone, so it is not.
    chooseLanguage(lang) {
        this.setLanguage(lang);
        writeLocal(LANGUAGE_STORAGE_KEY, this.language);
        if (!DEMO_MODE) window.omvDesktop?.setUiLanguage?.(this.language);
    }

    setLanguage(lang) {
        this.plotManager.preserveViewsForNextRender();
        i18n.setLanguage(lang);
        this.language = i18n.currentLang;
        this.plotManager.setLanguage(this.language);
        // A language change moves the default both separators sit on, so the
        // punctuation is resolved again before anything is redrawn below.
        this._applyNumberFormat();
        document.querySelectorAll('.lang-btn').forEach(btn => {
            const active = btn.getAttribute('data-lang') === this.language;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-checked', String(active));
        });
        const languageCode = document.querySelector('#language-menu-btn .language-menu-code');
        if (languageCode) languageCode.textContent = this.language.toUpperCase();
        this._renderTabs?.();
        this._applyReloadModeUI();
        this._applyCapabilitiesToUi();
        this._syncSidebarEdgeToggle?.();
        this._syncTopBarEdgeToggle?.();
        this._syncSpellcheckLanguage();
        this._updateLiveUpdateTopBar?.();
        this._appFullscreen?.refresh();
        this._syncOptionHelpButtons?.();
        if (typeof this._syncLegendCornerPicker === 'function') this._syncLegendCornerPicker();
        if (typeof this._syncHoverCornerPicker === 'function') this._syncHoverCornerPicker();
        if (typeof this._syncDataTools === 'function') this._syncDataTools();
        // Written imperatively, so the data-i18n sweep above never sees it: a
        // message already on screen has to be produced again in the new language.
        if (typeof this._renderDataToolMessage === 'function') this._renderDataToolMessage();
        this._renderFilesList();
        if (this._currentTree) this._renderFilteredTree();
        this.layoutManager.render();
        this._compactRefreshTexts?.();
        this._griddedRefreshTexts?.();
        this._pythonRefreshTexts?.();
        this._aiChatSyncTopbar?.();
    }

    toggleTheme() {
        this.theme = this.theme === 'light' ? 'dark' : 'light';
        this.applyTheme(this.theme);
    }

    applyTheme(theme) {
        this.theme = theme;
        document.body.classList.remove('theme-light', 'theme-dark');
        document.body.classList.add(`theme-${this.theme}`);
        document.querySelector('#theme-toggle .icon').textContent = this.theme === 'light' ? '🌙' : '☀️';
        this.plotManager.setTheme(this.theme);
        this._griddedApplyTheme?.();
        globalThis.omvDesktop?.setTheme?.(this.theme);
    }

    // ─── Helpers ──────────────────────────────────────────────────

    _readAsArrayBuffer(file) {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload  = (e) => resolve(e.target.result);
            r.onerror = () => reject(new Error(`Cannot read file: ${file.name}`));
            r.readAsArrayBuffer(file);
        });
    }

    async _refreshCapabilities() {
        this.capabilities = await resolveCapabilities(this.capabilities);
        this._applyCapabilitiesToUi();
        this._updateActionButtons?.();
        this._updateLiveUpdateTopBar?.();
    }

    _applyCapabilitiesToUi() {
        const caps = this.capabilities || initialCapabilities();
        document.body.dataset.omvRuntime = caps.runtime;
        this._renderTabs?.();

        const badge = document.getElementById('runtime-badge');
        if (badge) {
            badge.textContent = caps.label;
            badge.title = this._capabilitiesSummary(caps);
        }

        const liveWrap = document.querySelector('.live-update-topbar-wrap');
        if (liveWrap) {
            liveWrap.hidden = false;
            liveWrap.title = caps.canUseLiveUpdate
                ? ''
                : i18n.t('liveUpdateDesktopOnly');
        }

        const notice = document.getElementById('light-version-notice');
        if (notice) {
            notice.hidden = !caps.showRuntimeNotice;
            notice.innerHTML = this._runtimeNoticeHtml(caps);
        }
    }

    // The badge text is the runtime's name, the same word in every language.
    // Its tooltip is a sentence, so it belongs in translations.js: it used to be
    // written here in English and stayed English after a language switch, while
    // every other tooltip around it followed.
    _capabilitiesSummary(caps) {
        return i18n.t(caps.isDesktop ? 'runtimeBadgeDesktopTooltip' : 'runtimeBadgeWebTooltip');
    }

    _runtimeNoticeHtml(caps) {
        const noticeMode = caps.isDesktop ? 'Desktop' : 'Web';
        const title = i18n.t(`runtimeNotice${noticeMode}Title`);
        const body = i18n.t(`runtimeNotice${noticeMode}Body`);
        const privacy = i18n.t('runtimeNoticePrivacy');
        // Page-view measurement replaced its consent banner with this line, so
        // it is the only place the app discloses it. Say nothing when no
        // endpoint is configured, because then nothing is being counted.
        const measures = !caps.isDesktop && Boolean(globalThis.__OMV_ANALYTICS_CONFIG__?.endpoint);
        const analytics = measures ? i18n.t('runtimeNoticeAnalytics') : '';
        const desktop = caps.isDesktop ? '' : i18n.t('runtimeNoticeDesktopDownload');
        const desktopTitle = this._escapeHtml(i18n.t('runtimeNoticeDesktopTitle'));
        const escapedDesktop = this._escapeHtml(desktop);
        const desktopTitleIndex = escapedDesktop.toLocaleLowerCase().indexOf(desktopTitle.toLocaleLowerCase());
        const desktopHtml = desktopTitleIndex < 0 ? escapedDesktop : [
            escapedDesktop.slice(0, desktopTitleIndex),
            '<strong>',
            escapedDesktop.slice(desktopTitleIndex, desktopTitleIndex + desktopTitle.length),
            '</strong>',
            escapedDesktop.slice(desktopTitleIndex + desktopTitle.length),
        ].join('');
        const featureList = i18n.t(`runtimeNotice${noticeMode}Features`);
        const features = (Array.isArray(featureList) ? featureList : []).map(feature => `<li>${this._escapeHtml(feature)}</li>`).join('');
        return `
            <h3>${title}</h3>
            <p class="light-notice-body">${this._escapeHtml(body)}</p>
            <p class="light-notice-privacy">${this._escapeHtml(privacy)}</p>
            ${analytics ? `<p class="light-notice-analytics">${this._escapeHtml(analytics)}</p>` : ''}
            ${desktop ? `<p class="light-notice-desktop">${desktopHtml}</p>` : ''}
            ${features ? `<ul>${features}</ul>` : ''}
        `;
    }

    _escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    _defaultAdvancedSettings() {
        const desktop = !!this.capabilities?.isDesktop;
        return {
            // 300 MB in both runtimes: the whole-file path parses in the same
            // engine either way, and its fallback reader stops at 450 MB.
            csvFullLoadMb: 300,
            parquetFullLoadMb: desktop ? 200 : 100,
            matlabFullLoadMb: desktop ? 1024 : 250,
            excelFullLoadMb: desktop ? 150 : 50,
            pickleFullLoadMb: desktop ? 200 : 80,
            pypsaNetcdfFullLoadMb: desktop ? 1024 : 250,
            // Unlike its neighbours this one is measured on the DECODED audio,
            // not on the file: see AUDIO_DECODED_FORMAT in file-size-limits.js.
            audioFullLoadMb: desktop ? 1024 : 400,
            csvCompactHintMb: 500,
            // What the results of the data tools on files in memory-saving
            // mode may hold together in the engine's memory (a moving
            // average is a copy of a column as long as the file).
            lazyResultsMb: 1024,
            // Where those results are kept: on disk where the browser gives
            // the app storage of its own (OPFS), so they are not held by the
            // engine's memory; in memory otherwise, or when asked.
            lazyResultsStorage: 'disk',
            panZoomRefreshMode: 'auto',
            // How numbers are punctuated on screen. `auto` is the convention of
            // the chosen language, which is what the app has always done; the
            // other values override it (utils/number-format.js).
            decimalSeparator: 'auto',
            thousandsSeparator: 'auto',
        };
    }

    // Settings whose value is a word from a fixed list rather than a number.
    // Declarative so the normalizer, the dialog and the tests read one table.
    _advancedSettingChoices() {
        return {
            panZoomRefreshMode: ['auto', 'smooth', 'responsive'],
            lazyResultsStorage: ['disk', 'memory'],
            decimalSeparator: Object.keys(NUMBER_DECIMAL_CHOICES),
            thousandsSeparator: Object.keys(NUMBER_GROUP_CHOICES),
        };
    }

    /**
     * Push the resolved punctuation everywhere that writes a number: the app's
     * own formatter, and Plotly's for the text it writes itself.
     *
     * Called on every language change and every settings change, because both
     * can move it — the language supplies the default the overrides sit on.
     */
    _applyNumberFormat() {
        // i18n derives the format from its own language plus these settings, so
        // there is one resolution and no way for the two to disagree.
        const format = i18n.setNumberSettings(this.advancedSettings || {});
        this.numberFormat = format;
        setPlotNumberSeparators(plotlySeparators(format));
        return format;
    }

    _loadAdvancedSettings() {
        const defaults = this._defaultAdvancedSettings();
        let saved = null;
        try {
            if (!DEMO_MODE) saved = JSON.parse(globalThis.localStorage?.getItem('omv_advanced_settings') || 'null');
        } catch (_) {
            saved = null;
        }
        // Stored settings carry the defaults they were saved under; the
        // migration drops the ones a later version changed.
        return this._normalizeAdvancedSettings({ ...defaults, ...migrateAdvancedSettings(saved) });
    }

    // What each numeric setting may be set to. The normalizer and the dialog
    // that edits the settings both read from here, so a field can never offer
    // a range the normalizer then quietly refuses.
    //
    // Two kinds of limit share this table, and zero means "no limit" in both.
    // CSV and Parquet switch a file to memory-saving mode above theirs; at
    // zero a file is loaded whole whatever its size, and one that does not fit
    // falls back to memory-saving mode (_loadWholeOrLazy in file-methods.js).
    // The others only decide when to ASK before a file is loaded whole; at
    // zero the question never comes, and memory is the only limit left.
    // None has a ceiling because the ceiling never protected anything: the
    // mode switch or the warning is the protection, and above it the decision
    // is the user's. A cap only stopped people who knew what their machine
    // could hold from saying so.
    _advancedSettingRanges() {
        return {
            csvFullLoadMb: [0, Infinity],
            parquetFullLoadMb: [0, Infinity],
            matlabFullLoadMb: [0, Infinity],
            excelFullLoadMb: [0, Infinity],
            pickleFullLoadMb: [0, Infinity],
            pypsaNetcdfFullLoadMb: [0, Infinity],
            audioFullLoadMb: [0, Infinity],
            csvCompactHintMb: [100, 4096],
            lazyResultsMb: [0, Infinity],
        };
    }

    _normalizeAdvancedSettings(settings = {}) {
        const defaults = this._defaultAdvancedSettings();
        const ranges = this._advancedSettingRanges();
        const choices = this._advancedSettingChoices();
        const next = {};
        for (const [key, fallback] of Object.entries(defaults)) {
            if (choices[key]) {
                next[key] = choices[key].includes(settings[key]) ? settings[key] : fallback;
                continue;
            }
            const [min, max] = ranges[key] || [1, Number.MAX_SAFE_INTEGER];
            // null and '' would coerce to 0, and 0 means "no limit" for every
            // size limit. Neither is a value anyone set, so both fall back.
            const raw = settings[key] === null || settings[key] === '' ? NaN : Number(settings[key]);
            const value = Number.isFinite(raw) ? raw : fallback;
            next[key] = Math.round(Math.min(max, Math.max(min, value)));
        }
        return next;
    }

    _saveAdvancedSettings(settings = this.advancedSettings) {
        this.advancedSettings = this._normalizeAdvancedSettings(settings);
        if (DEMO_MODE) return this.advancedSettings;
        try {
            globalThis.localStorage?.setItem('omv_advanced_settings', JSON.stringify({
                ...this.advancedSettings,
                settingsVersion: ADVANCED_SETTINGS_VERSION,
            }));
        } catch (_) {}
        return this.advancedSettings;
    }

    _resetAdvancedSettings() {
        this.advancedSettings = this._defaultAdvancedSettings();
        try {
            globalThis.localStorage?.removeItem('omv_advanced_settings');
        } catch (_) {}
        return this.advancedSettings;
    }
}

installFileMethods(OpenModelicaViewer);
installGriddedMethods(OpenModelicaViewer);
installUiMethods(OpenModelicaViewer);
installDerivedMethods(OpenModelicaViewer);
installFormulaEditorMethods(OpenModelicaViewer);
installTimeAxisInspectorMethods(OpenModelicaViewer);
installDataToolsMethods(OpenModelicaViewer);
installOutlierManualMethods(OpenModelicaViewer);
installDataToolGalleryMethods(OpenModelicaViewer);
installLazyDataToolsMethods(OpenModelicaViewer);
installLazyDatasetMethods(OpenModelicaViewer);
installResampleMethods(OpenModelicaViewer);
installDerivedDatasetMethods(OpenModelicaViewer);
installGeneratedDatasetMethods(OpenModelicaViewer);
installCreateDataMethods(OpenModelicaViewer);
installShareLinkMethods(OpenModelicaViewer);
installIncomingDataMethods(OpenModelicaViewer);
installXcorrMethods(OpenModelicaViewer);
installCollapseMethods(OpenModelicaViewer);
installFilterMethods(OpenModelicaViewer);
installTreeMethods(OpenModelicaViewer);
installSessionMethods(OpenModelicaViewer);
installLiveUpdateMethods(OpenModelicaViewer);
installTabMethods(OpenModelicaViewer);
installCompactMethods(OpenModelicaViewer);
installCompactCursorMethods(OpenModelicaViewer);
installCompactDerivedMethods(OpenModelicaViewer);
installCompactToolsMethods(OpenModelicaViewer);
installVersionCheckMethods(OpenModelicaViewer);
installPythonMethods(OpenModelicaViewer);
installPythonPanelMethods(OpenModelicaViewer);
installPythonLoadMethods(OpenModelicaViewer);
installPythonPlotMethods(OpenModelicaViewer);
installPythonHelpMethods(OpenModelicaViewer);
installAiMethods(OpenModelicaViewer);
installAiChatMethods(OpenModelicaViewer);
installAiMenuMethods(OpenModelicaViewer);

export default OpenModelicaViewer;
