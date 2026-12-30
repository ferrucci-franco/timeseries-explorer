import i18n from '../../i18n/index.js';
import { installAppFullscreen } from '../../ui/app-fullscreen.js';
import Modal from '../../ui/modal.js';
import { createEdgeToggle, syncEdgeToggle } from '../../ui/edge-toggle.js';
import { initTopBarScroll, placeTopBarMenu } from '../../ui/top-bar-scroll.js';
import { isTouchCapable } from '../../ui/touch-drag.js';
import { createGuide, guideIsAvailable } from '../../ui/guide.js';
import { DEMO_MODE } from '../demo-mode.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import { NUMBER_DECIMAL_CHOICES, NUMBER_GROUP_CHOICES } from '../../utils/number-format.js';
import {
    SLIDER_WHEEL_CHANGE_DELAY_MS,
    SLIDER_WHEEL_DWELL_MS,
    steppedSliderValue,
    takeWheelSteps,
    wheelDeltaPixels,
} from '../../utils/slider-wheel.js';
import { strToU8, zipSync } from '../../../node_modules/fflate/esm/browser.js';
import { HELP_TOPICS } from '../help-topics.js';
import {
    APP_VERSION,
    BUILD_SHA,
    BUILD_DATE,
    DESKTOP_MANIFEST_PATH,
    DESKTOP_PLATFORM_ICON_PATHS,
    DYMOLA_LOGO_ICON_PATH,
    EXAMPLES,
    FEEDBACK_EMAIL,
    FEEDBACK_ENDPOINT,
    FEEDBACK_ISSUES_URL,
    ONLINE_VERSION_URL,
    OPENMODELICA_MODELING_ICON_PATH,
    RESET_LAYOUT_ICON_SVG,
} from '../constants.js';
import {
    FEEDBACK_MAX_ATTACHMENT_BYTES,
    FEEDBACK_MAX_ATTACHMENTS,
    FEEDBACK_MAX_TOTAL_BYTES,
    FeedbackSendError,
    GITHUB_PREFILL_URL_MAX,
    buildFeedbackHandoffUrl,
    buildFeedbackReport,
    buildPrefilledIssueUrl,
    checkFeedbackAttachments,
    readFeedbackHandoff,
    sendFeedbackReport,
    shrinkScreenshot,
} from '../feedback-transport.js';
import { fitPopoverToViewport } from '../../ui/popover-fit.js';
import { pythonLogo } from '../../ui/python-logo.js';
import { aiIcon } from '../../ui/ai-icon.js';

// Which sentence the user reads when the send did not go through. The kinds
// come from FeedbackSendError; anything unforeseen reads as the server one,
// which is the only message that promises nothing about the cause.
const FEEDBACK_ERROR_KEYS = {
    'not-configured': 'feedbackErrorNotConfigured',
    offline: 'feedbackErrorOffline',
    timeout: 'feedbackErrorTimeout',
    rejected: 'feedbackErrorRejected',
    server: 'feedbackErrorServer',
};

// A refusal the endpoint had a word for, in the reporter's own language. Its
// English sentence is the fallback for a code this build does not know -- an
// endpoint can be newer than the app pointed at it.
const FEEDBACK_REFUSAL_KEYS = {
    'rate-limited': 'feedbackErrorRateLimited',
    'too-large': 'feedbackErrorTooLarge',
    invalid: 'feedbackErrorInvalid',
    'type-rejected': 'feedbackErrorTypeRejected',
};

// Between two screenshots saved one after the other. Fired in the same tick a
// browser keeps the first download and silently drops the rest.
const FEEDBACK_DOWNLOAD_GAP_MS = 150;

const GUIDE_SEEN_KEY = 'omv_guide_seen';

const HELP_ICON_PATHS = {
    wave: '<path d="M2.5 12c2.4-7.5 4.6-7.5 7 0s4.6 7.5 7 0c1.2-3.6 2.6-5.2 5-4.4"/><path d="M2.5 20h19"/>',
    compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9 4.9-2.1Z"/>',
    chart: '<path d="M4 19.5V5m0 14.5h16"/><path d="m7 15 3-3 2.5 2 4.5-6 2 1.5"/>',
    spectrum: '<path d="M3 12h3l2-7 3 14 3-9 2 4h5"/><path d="M3 20h18"/>',
    animation: '<path d="M7.5 6.5A7 7 0 0 1 19 10l1.5-1.5M20 10h-4"/><path d="M16.5 17.5A7 7 0 0 1 5 14l-1.5 1.5M4 14h4"/><circle cx="12" cy="12" r="2"/>',
    folder: '<path d="M3.5 7.5h6l2-2h9v13h-17z"/><path d="M3.5 9.5h17"/>',
    model: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><path d="M8.2 6h7.6M7.3 7.8l3.5 8.2M16.7 7.8 13.2 16"/>',
    align: '<path d="M4 7h10m3 0h3M4 17h3m3 0h10"/><circle cx="15.5" cy="7" r="1.5"/><circle cx="8.5" cy="17" r="1.5"/>',
    layers: '<path d="m12 4 8 4-8 4-8-4 8-4Z"/><path d="m4 12 8 4 8-4M4 16l8 4 8-4"/>',
    save: '<path d="M5 4h12l2 2v14H5z"/><path d="M8 4v6h8V4M8 20v-6h8v6"/>',
    reload: '<path d="M19 8a7.5 7.5 0 0 0-13-2L4 8m0 0V4m0 4h4"/><path d="M5 16a7.5 7.5 0 0 0 13 2l2-2m0 0v4m0-4h-4"/>',
    formula: '<path d="M15.5 4.5h-2a3 3 0 0 0-3 3v9a3 3 0 0 1-3 3h-2"/><path d="M7.5 11.5h6M16 14l4 4m0-4-4 4"/>',
    database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
    cursor: '<circle cx="12" cy="12" r="5"/><path d="M12 3v4m0 10v4M3 12h4m10 0h4"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 10.5v6M12 7.25h.01"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.4"/><path d="M10.5 18.5h3"/>',
    gear: '<circle cx="12" cy="12" r="3.4"/><path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8 6 18M18 6l1.8-1.8"/>',
    code: '<path d="m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5M13.5 5l-3 14"/>',
    robot: '<rect x="4.5" y="7.5" width="15" height="11" rx="2.5"/><path d="M12 7.5V4.5M12 3.5h.01M2.5 12v3M21.5 12v3M9.5 15.5h5"/><circle cx="9" cy="11.5" r="1"/><circle cx="15" cy="11.5" r="1"/>',
};

function helpIcon(name, className = 'help-topic-icon-svg') {
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${HELP_ICON_PATHS[name] || HELP_ICON_PATHS.compass}</svg>`;
}

export function installUiMethods(TargetClass) {
    const proto = TargetClass.prototype;
proto.initEventListeners = function() {
    const resetLayoutIcon = document.querySelector('#reset-layout .reset-layout-icon');
    if (resetLayoutIcon) resetLayoutIcon.innerHTML = RESET_LAYOUT_ICON_SVG;
    // The browser menu does not provide app actions and can obscure the UI.
    // Prevent only the native default: target-level contextmenu handlers still
    // receive the event and can open the app's own contextual menus.
    document.addEventListener('contextmenu', (event) => {
        event.preventDefault();
    });

    this._initLanguageMenu();

    document.getElementById('theme-toggle').addEventListener('click', () => this.toggleTheme());

    // The app's own full screen (not F11's, which brings the browser's bars
    // back at the top edge), with its exit pill.
    this._appFullscreen = installAppFullscreen({
        button: document.getElementById('fullscreen-btn'),
        texts: () => ({
            fullscreen: i18n.t('fullscreen'),
            exitFullscreen: i18n.t('exitFullscreen'),
            exitPill: i18n.t('exitFullscreenPill'),
        }),
        // The phone layout's entry (More) says which way it goes.
        onChange: () => this._compactSyncFullscreenEntry?.(),
    });
    this._initOptionHelpButtons();

    document.getElementById('supported-formats-link')?.addEventListener('click', () => {
        this.showSupportedFormats();
    });

    document.getElementById('toggle-sidebar').addEventListener('click', () => this.toggleSidebar());

    document.getElementById('toggle-descriptions').addEventListener('click', (e) => {
        this.showDescriptions = !this.showDescriptions;
        e.currentTarget.classList.toggle('active', this.showDescriptions);
        this.toggleDescriptions(this.showDescriptions);
    });

    document.getElementById('toggle-point-counts').addEventListener('click', () => {
        this.showPointCounts = !this.showPointCounts;
        this.togglePointCounts(this.showPointCounts);
    });

    document.getElementById('toggle-numeric-only').addEventListener('click', () => {
        this.setNumericVariablesOnly(!this.numericVariablesOnly);
    });

    // 📂 — just open file picker, no confirmation
    document.getElementById('load-new-file').addEventListener('click', () => {
        this._openResultFilesFromUser().catch(err => {
            console.error('Open file failed:', err);
            alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
        });
    });

    document.getElementById('toggle-sort').addEventListener('click', (e) => {
        this.sortAlphabetical = !this.sortAlphabetical;
        e.currentTarget.classList.toggle('active', this.sortAlphabetical);
        if (this._currentTree) this._renderFilteredTree();
    });
    document.getElementById('toggle-sort').classList.toggle('active', this.sortAlphabetical);

    const variableFilter = document.getElementById('variable-filter');
    const clearVariableFilter = document.getElementById('clear-variable-filter');
    const updateVariableFilterClear = () => {
        clearVariableFilter.hidden = variableFilter.value.length === 0;
    };
    variableFilter.addEventListener('input', (e) => {
        this._filterText = e.target.value.trim().toLowerCase();
        updateVariableFilterClear();
        if (this._currentTree) this._renderFilteredTree();
    });
    clearVariableFilter.addEventListener('click', () => {
        if (!variableFilter.value) return;
        variableFilter.value = '';
        this._filterText = '';
        updateVariableFilterClear();
        if (this._currentTree) this._renderFilteredTree();
        variableFilter.focus();
    });
    updateVariableFilterClear();

    document.getElementById('expand-all').addEventListener('click',   () => this.expandAllTree());
    document.getElementById('collapse-all').addEventListener('click', () => this.collapseAllTree());

    document.getElementById('derived-help-toggle').addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleDerivedHelpPopover();
    });
    document.getElementById('derived-toggle').addEventListener('click', () => this._toggleDerivedForm(true));
    document.getElementById('derived-cancel').addEventListener('click', () => this._toggleDerivedForm(false));
    document.getElementById('derived-create').addEventListener('click', () => this.createDerivedVariable());
    document.getElementById('derived-formula').addEventListener('input', (e) => this._updateDerivedSuggestions(e));
    document.getElementById('derived-formula').addEventListener('keydown', (e) => this._handleDerivedFormulaKeydown(e));
    document.getElementById('derived-name').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.createDerivedVariable();
    });
    this._installFormulaEditorButton?.();
    this.initDataTools?.();
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.derived-formula-wrap')) this._hideDerivedSuggestions();
        if (!e.target.closest('#derived-help-popover') && !e.target.closest('#derived-help-toggle')) {
            this._toggleDerivedHelpPopover(false);
        }
        if (!e.target.closest('#outlier-help-popover') && !e.target.closest('#outlier-help-toggle')) {
            this._toggleOutlierHelpPopover?.(false);
        }
        if (!e.target.closest('#interpolate-help-popover') && !e.target.closest('#interpolate-help-toggle')) {
            this._toggleInterpolateHelpPopover?.(false);
        }
        if (!e.target.closest('#resample-help-popover') && !e.target.closest('#resample-help-toggle')) {
            this._toggleResampleHelpPopover?.(false);
        }
        // The long-delays page is laid over the filter help; a click on it is a
        // click inside the help, not outside it.
        if (!e.target.closest('#filter-zeros-help-popover') && !e.target.closest('#filter-zeros-help-toggle')) {
            this._toggleFilterZerosHelpPopover?.(false);
        }
        if (!e.target.closest('#filter-help-popover') && !e.target.closest('#filter-help-toggle')
            && !e.target.closest('#filter-zeros-help-popover')) {
            this._toggleFilterHelpPopover?.(false);
        }
        if (!e.target.closest('#filter-init-help-popover') && !e.target.closest('#filter-init-help-toggle')) {
            this._toggleFilterInitHelpPopover?.(false);
        }
        if (!e.target.closest('#filter-gap-help-popover') && !e.target.closest('#filter-gap-help-toggle')) {
            this._toggleFilterGapHelpPopover?.(false);
        }
        if (!e.target.closest('#filter-direction-help-popover') && !e.target.closest('#filter-direction-help-toggle')) {
            this._toggleFilterDirectionHelpPopover?.(false);
        }
        if (!e.target.closest('#filter-design-help-popover') && !e.target.closest('#filter-design-help-toggle')) {
            this._toggleFilterDesignHelpPopover?.(false);
        }
        if (!e.target.closest('#xcorr-help-popover') && !e.target.closest('#xcorr-help-toggle')) {
            this._toggleXcorrHelpPopover?.(false);
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !document.getElementById('derived-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleDerivedHelpPopover(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('outlier-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleOutlierHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('interpolate-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleInterpolateHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('resample-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleResampleHelpPopover?.(false);
            return;
        }
        // The page on top goes first; the next Escape closes the help itself.
        if (e.key === 'Escape' && !document.getElementById('filter-zeros-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterZerosHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('filter-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('filter-init-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterInitHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('filter-gap-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterGapHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('filter-direction-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterDirectionHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('filter-design-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleFilterDesignHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && !document.getElementById('xcorr-help-popover')?.hidden) {
            e.preventDefault();
            this._toggleXcorrHelpPopover?.(false);
            return;
        }
        if (e.key === 'Escape' && this.selectedVariables.size > 0) {
            this._clearVariableSelection();
        }
    });

    document.getElementById('file-select-btn').addEventListener('click', () => {
        this._openResultFilesFromUser().catch(err => {
            console.error('Open file failed:', err);
            alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
        });
    });

    document.getElementById('file-input').addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        await this.loadFiles(files);
    });

    document.getElementById('link-time-axes').addEventListener('change', (e) => {
        this.plotManager.setSyncAxes(e.target.checked);
    });

    document.getElementById('sync-hover').addEventListener('change', (e) => {
        this.plotManager.setSyncHover(e.target.checked);
        this._syncHoverCornerPicker();
    });

    document.getElementById('hover-proximity').addEventListener('change', (e) => {
        this.plotManager.setHoverProximity(e.target.checked);
    });

    document.getElementById('hover-run-parameters')?.addEventListener('change', (e) => {
        this.plotManager.setHoverRunParameters(e.target.checked);
    });

    const scrollablePlotAreaToggle = document.getElementById('scrollable-plot-area');
    if (scrollablePlotAreaToggle) {
        scrollablePlotAreaToggle.checked = !!this.scrollablePlotArea;
        scrollablePlotAreaToggle.addEventListener('change', (e) => {
            this._setScrollablePlotArea(e.target.checked);
        });
    }

    // The same choice in the top bar, beside the other layout buttons.
    document.getElementById('scrollable-plot-area-btn')?.addEventListener('click', () => {
        this._setScrollablePlotArea(!this.scrollablePlotArea);
    });
    this._syncScrollablePlotAreaUI();

    // Python's panel, from the top bar (python-panel-methods.js).
    document.getElementById('python-btn')?.addEventListener('click', () => this.togglePythonPanel?.());
    this._pythonSyncTopbar?.();
    // AI, from the top bar: a chooser between the chat and the connection of
    // an AI app (ai-menu-methods.js); its state (ai-chat-methods.js).
    this._initAiMenu?.();
    this._aiChatSyncTopbar?.();

    const mouseWheelZoomToggle = document.getElementById('mouse-wheel-zoom');
    if (mouseWheelZoomToggle) {
        mouseWheelZoomToggle.checked = !!this.mouseWheelZoom;
        mouseWheelZoomToggle.addEventListener('change', (e) => {
            this.mouseWheelZoom = e.target.checked;
            this.plotManager.setMouseWheelZoom(this.mouseWheelZoom);
        });
    }

    const sliderWheelToggle = document.getElementById('slider-wheel');
    if (sliderWheelToggle) {
        sliderWheelToggle.checked = !!this.sliderWheel;
        sliderWheelToggle.addEventListener('change', (e) => {
            this.sliderWheel = e.target.checked;
        });
    }
    this._installSliderWheel();

    const legendUnitsToggle = document.getElementById('legend-units');
    if (legendUnitsToggle) {
        legendUnitsToggle.checked = !!this.legendUnits;
        legendUnitsToggle.addEventListener('change', (e) => {
            this.legendUnits = e.target.checked;
            this.plotManager.setLegendUnits(this.legendUnits);
        });
    }

    document.querySelectorAll('input[name="legend-pos"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            this.plotManager.setLegendPosition(e.target.value);
            this._syncLegendCornerPicker();
        });
    });
    document.querySelectorAll('.legend-corner-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.classList.contains('hover-corner-btn')) return;
            this.plotManager.setLegendOverlayCorner(btn.getAttribute('data-corner'));
            this._syncLegendCornerPicker();
        });
    });
    this._syncLegendCornerPicker();
    document.querySelectorAll('.hover-corner-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            this.plotManager.setHoverInfoCorner(btn.getAttribute('data-corner'));
            this._syncHoverCornerPicker();
        });
    });
    this._syncHoverCornerPicker();

    document.getElementById('reset-layout').addEventListener('click', async () => {
        const ok = await Modal.confirm(i18n.t('resetLayoutWarning'), {
            iconHtml: RESET_LAYOUT_ICON_SVG,
        });
        if (ok) this.layoutManager.reset();
    });

    document.getElementById('auto-zoom').addEventListener('click',   () => this.plotManager.autoZoomAll());
    document.getElementById('clear-plots').addEventListener('click', async () => {
        const ok = await Modal.confirm(i18n.t('clearPlotsWarning'), { icon: '🗑️' });
        if (ok) this.plotManager.clearAll();
    });

    document.getElementById('reload-file').addEventListener('click', () => {
        const action = this.reloadAsNewVersionMode ? this.reloadActiveFileAsNewVersion() : this.reloadActiveFile();
        action.catch(err => {
            if (err?.name === 'AbortError') { this._updateTopBar(); return; }
            console.error('Reload failed:', err);
            alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
            this._updateTopBar();
        });
    });
    const reloadModeToggle = document.getElementById('reload-as-version-toggle');
    if (reloadModeToggle) {
        reloadModeToggle.checked = !!this.reloadAsNewVersionMode;
        reloadModeToggle.addEventListener('change', (e) => this._setReloadAsNewVersionMode(e.target.checked));
    }
    this._applyReloadModeUI();
    this._initLiveUpdateControls?.();

    this._initExampleMenu();
    this._initExtraMenu();
    this._initDesktopZoom();
};

// Mouse-wheel adjustment for every slider in the app (#58): after the pointer
// has rested on a range input for SLIDER_WHEEL_DWELL_MS, wheel up increases
// its value by one step per notch. Delegated at the document so dynamically
// created sliders (FFT ranges, live-update presets, the animation scrubber)
// are covered without registration; capture-phase so plot-level wheel
// handlers cannot swallow the event first. The dwell keeps ordinary sidebar
// scrolling from snagging on sliders it merely passes over.
proto._installSliderWheel = function() {
    const hover = { el: null, since: 0, acc: 0 };
    const pending = { el: null, timer: 0 };

    // 'change' is where the expensive listeners live (FFT and friends
    // recompute on it), so it fires once the ticking pauses — like a drag
    // firing it on release.
    const flushChange = () => {
        const el = pending.el;
        pending.el = null;
        clearTimeout(pending.timer);
        pending.timer = 0;
        el?.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const scheduleChange = (el) => {
        if (pending.el && pending.el !== el) flushChange();
        pending.el = el;
        clearTimeout(pending.timer);
        pending.timer = setTimeout(flushChange, SLIDER_WHEEL_CHANGE_DELAY_MS);
    };

    document.addEventListener('pointerover', (e) => {
        const el = e.target;
        const slider = el instanceof HTMLInputElement && el.type === 'range' ? el : null;
        if (slider !== hover.el) {
            hover.el = slider;
            hover.since = performance.now();
            hover.acc = 0;
        }
    });

    document.addEventListener('wheel', (e) => {
        if (!this.sliderWheel) return;
        const el = e.target;
        if (!(el instanceof HTMLInputElement) || el.type !== 'range' || el.disabled) return;
        if (hover.el !== el || performance.now() - hover.since < SLIDER_WHEEL_DWELL_MS) return;
        // Past the dwell, the slider owns the gesture — even at its end stop
        // the page must not start scrolling mid-adjustment.
        e.preventDefault();
        e.stopPropagation();
        hover.acc += wheelDeltaPixels(e);
        const { steps, rest } = takeWheelSteps(hover.acc);
        hover.acc = rest;
        if (!steps) return;
        const next = steppedSliderValue(el, steps, { fine: e.shiftKey });
        if (next === null) return;
        el.value = String(next);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        scheduleChange(el);
    }, { passive: false, capture: true });
};

proto._setScrollablePlotArea = async function(enabled) {
    const next = !!enabled;
    if (
        !next
        && this.scrollablePlotArea
        && this.layoutManager.wouldDisableScrollableCompressTooMuch()
    ) {
        const ok = await Modal.confirm(i18n.t('compressPlotLayoutWarning'), {
            icon: '↕',
            title: i18n.t('compressPlotLayoutTitle'),
            cancelText: i18n.t('keepScroll'),
            confirmText: i18n.t('compressPlots'),
        });
        if (!ok) {
            this._syncScrollablePlotAreaUI();
            return false;
        }
    }

    const turnedOn = next && !this.scrollablePlotArea;
    const turnedOff = !next && this.scrollablePlotArea;
    this.scrollablePlotArea = next;
    this.layoutManager.setScrollablePlotArea(next);
    this._syncScrollablePlotAreaUI();
    // In a plot area that scrolls, the wheel is for going from one plot to
    // the next: over a plot it would zoom it instead. So turning the scroll on
    // turns "Mouse wheel zoom" off with it — the user turns it back on in the
    // Options if they want both — and turning the scroll off gives the zoom
    // back. (A zoom that was already off before the scroll stays off: it was
    // the user's choice, not the scroll's.)
    if (turnedOn && this.mouseWheelZoom) {
        this._setMouseWheelZoom(false);
        this._wheelZoomOffByScroll = true;
    } else if (turnedOff && this._wheelZoomOffByScroll) {
        this._wheelZoomOffByScroll = false;
        if (!this.mouseWheelZoom) this._setMouseWheelZoom(true);
    }
    setTimeout(() => this.plotManager.resizeAll(), 80);
    return true;
};

// "Mouse wheel zoom", set by the app: the plots and the box of the Options.
proto._setMouseWheelZoom = function(enabled) {
    this.mouseWheelZoom = !!enabled;
    this.plotManager.setMouseWheelZoom(this.mouseWheelZoom);
    const toggle = document.getElementById('mouse-wheel-zoom');
    if (toggle) toggle.checked = this.mouseWheelZoom;
};

// A "?" beside a switch of the Options: pressed, it opens a box under the
// switch with the text of its tooltip. A tooltip is slow to come, and never
// comes on a touch screen.
proto._initOptionHelpButtons = function() {
    document.querySelectorAll('.option-help-btn[data-option-help]').forEach((button) => {
        const popover = document.getElementById(button.getAttribute('aria-controls'));
        if (!popover) return;
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const show = popover.hidden;
            if (show) popover.textContent = i18n.t(button.dataset.optionHelp);
            popover.hidden = !show;
            button.setAttribute('aria-expanded', String(show));
        });
    });
};

// After a language change: the open boxes say it in the new language.
proto._syncOptionHelpButtons = function() {
    document.querySelectorAll('.option-help-btn[data-option-help]').forEach((button) => {
        const popover = document.getElementById(button.getAttribute('aria-controls'));
        if (popover && !popover.hidden) popover.textContent = i18n.t(button.dataset.optionHelp);
    });
};

proto._syncScrollablePlotAreaUI = function() {
    const on = !!this.scrollablePlotArea;
    const toggle = document.getElementById('scrollable-plot-area');
    if (toggle) toggle.checked = on;
    // The same switch as a button in the top bar, with the layout buttons:
    // in Options, where it lived alone, nobody found it.
    const button = document.getElementById('scrollable-plot-area-btn');
    if (button) {
        button.classList.toggle('active', on);
        button.setAttribute('aria-pressed', String(on));
    }
};

proto._syncLegendCornerPicker = function() {
    const picker = document.getElementById('legend-corner-picker');
    if (!picker) return;

    const isOverlay = this.plotManager.legendPosition === 'overlay';
    picker.classList.toggle('disabled', !isOverlay);
    picker.setAttribute('aria-disabled', isOverlay ? 'false' : 'true');

    const titleKeys = {
        tl: 'legendCornerTopLeft',
        tr: 'legendCornerTopRight',
        bl: 'legendCornerBottomLeft',
        br: 'legendCornerBottomRight',
    };

    picker.querySelectorAll('.legend-corner-btn').forEach(btn => {
        const corner = btn.getAttribute('data-corner');
        const label = i18n.t(titleKeys[corner] || 'legendCornerTopLeft');
        const isActive = this.plotManager.legendOverlayCorner === corner;
        btn.classList.toggle('active', isActive);
        btn.disabled = !isOverlay;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
};

proto._syncHoverCornerPicker = function() {
    const picker = document.getElementById('sync-hover-corner-picker');
    if (!picker) return;

    const titleKeys = {
        tl: 'legendCornerTopLeft',
        tr: 'legendCornerTopRight',
        bl: 'legendCornerBottomLeft',
        br: 'legendCornerBottomRight',
    };

    picker.querySelectorAll('.hover-corner-btn').forEach(btn => {
        const corner = btn.getAttribute('data-corner');
        const label = i18n.t(titleKeys[corner] || 'legendCornerBottomLeft');
        const isActive = this.plotManager.hoverInfoCorner === corner;
        btn.classList.toggle('active', isActive);
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
};

proto._closePeerMenus = function(except = '') {
    if (except !== 'open-file') this._closeOpenFileMenu?.();
    if (except !== 'example') this._closeExampleMenu?.();
    if (except !== 'extra') this._closeExtraMenu?.();
    if (except !== 'language') this._closeLanguageMenu?.();
    if (except !== 'ai') this._closeAiMenu?.();
};

proto._setReloadAsNewVersionMode = function(enabled) {
    this.reloadAsNewVersionMode = !!enabled;
    this._applyReloadModeUI();
};

proto._applyReloadModeUI = function() {
    const reloadBtn = document.getElementById('reload-file');
    const toggle = document.getElementById('reload-as-version-toggle');
    const switchEl = document.getElementById('reload-as-version-switch');
    const enabled = !!(reloadBtn && !reloadBtn.disabled);
    if (toggle) toggle.checked = enabled && !!this.reloadAsNewVersionMode;
    if (switchEl) {
        switchEl.classList.toggle('active', enabled && !!this.reloadAsNewVersionMode);
        switchEl.title = i18n.t(this.reloadAsNewVersionMode ? 'reloadModeNewVersion' : 'reloadModeReplace');
    }
    if (reloadBtn) {
        reloadBtn.title = i18n.t(this.reloadAsNewVersionMode ? 'reloadAsNewVersion' : 'reloadFile');
        reloadBtn.classList.toggle('active', enabled && !!this.reloadAsNewVersionMode);
        reloadBtn.classList.toggle('reload-as-new', enabled && !!this.reloadAsNewVersionMode);
        reloadBtn.dataset.modeLabel = enabled && this.reloadAsNewVersionMode ? 'AS NEW' : '';
    }
};

proto._copyOpenModelicaTempPathToClipboard = async function() {
    const candidates = this._getOpenModelicaTempCandidates();
    const usedFallback = candidates.length === 0;
    const fallbackPaths = this._getOpenModelicaTempFallbackPaths();
    const path = usedFallback
        ? this._getLikelyOpenModelicaTempPath(fallbackPaths)
        : candidates[0];
    const copied = await this._copyTextToClipboard(path);

    let messageKey = 'openModelicaTempPathCopyFailed';
    if (copied) {
        // Desktop resolves an exact path and uses the native OS dialog, so it
        // skips both the USERNAME caveat and the browser (Firefox/address-bar)
        // guidance.
        messageKey = (typeof window !== 'undefined' && window.omvDesktop)
            ? 'openModelicaTempPathCopiedDesktop'
            : (usedFallback ? 'openModelicaTempPathCopiedUsernameUnknown' : 'openModelicaTempPathCopied');
    }

    const titleKey = copied
        ? 'openModelicaTempPathCopiedTitle'
        : 'openModelicaTempPathCopyFailedTitle';

    await Modal.alert(i18n.t(titleKey), this._formatTempPathModalBody(i18n.t(messageKey), path), {
        iconHtml: `<img src="${OPENMODELICA_MODELING_ICON_PATH}" alt="" class="modal-openmodelica-icon">`,
        className: 'modal-dialog-temp-path',
        html: true,
    });
};

proto._copyDymolaDirectoryPathToClipboard = async function() {
    const candidates = this._getDymolaDirectoryCandidates();
    const usedFallback = candidates.length === 0;
    const fallbackPaths = this._getDymolaDirectoryFallbackPaths();
    const path = usedFallback ? fallbackPaths.windows : candidates[0];
    const copied = await this._copyTextToClipboard(path);

    let messageKey = 'dymolaDirectoryPathCopyFailed';
    if (copied) {
        messageKey = (typeof window !== 'undefined' && window.omvDesktop)
            ? 'dymolaDirectoryPathCopiedDesktop'
            : (usedFallback ? 'dymolaDirectoryPathCopiedUsernameUnknown' : 'dymolaDirectoryPathCopied');
    }

    const titleKey = copied
        ? 'dymolaDirectoryPathCopiedTitle'
        : 'dymolaDirectoryPathCopyFailedTitle';

    await Modal.alert(i18n.t(titleKey), this._formatTempPathModalBody(i18n.t(messageKey), path), {
        iconHtml: `<img src="${DYMOLA_LOGO_ICON_PATH}" alt="" class="modal-openmodelica-icon">`,
        className: 'modal-dialog-temp-path',
        html: true,
    });
};

proto._formatTempPathModalBody = function(template, path) {
    const escapeHtml = (text) => String(text)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');

    const codeHtml = `<code class="modal-inline-code">${escapeHtml(path)}</code>`;
    let html = escapeHtml(String(template || '')).replaceAll('{path}', codeHtml);

    const firefoxPatterns = [
        'use Firefox.',
        'utilisez Firefox.',
        'usa Firefox.',
        'usa Firefox.',
    ];
    for (const pattern of firefoxPatterns) {
        html = html.replace(pattern, `<strong>${pattern}</strong>`);
    }

    return html
        .split(/\n\n+/)
        .map(paragraph => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
        .join('');
};

proto._copyTextToClipboard = function(text) {
    return copyTextToClipboard(text);
};

proto._getOpenModelicaTempCandidates = function() {
    // Desktop (Electron): use the real OS temp dir + username, per platform.
    const desktop = (typeof window !== 'undefined') ? window.omvDesktop : null;
    if (desktop) {
        if (desktop.platform === 'win32') {
            const tmp = String(desktop.tmpdir || `${desktop.homedir}\\AppData\\Local\\Temp`).replace(/[\\/]+$/, '');
            return [`${tmp}\\OpenModelica\\OMEdit`, `${tmp}\\OpenModelica`];
        }
        if (desktop.platform === 'linux') {
            const user = desktop.username || '';
            return [`/tmp/OpenModelica${user}/OMEdit`, `/tmp/OpenModelica${user}`];
        }
        // macOS / other: the per-user temp dir already isolates by user.
        const tmp = String(desktop.tmpdir || '/tmp').replace(/\/+$/, '');
        return [`${tmp}/OpenModelica/OMEdit`, `${tmp}/OpenModelica`];
    }

    const userHome = this._inferWindowsUserHomeFromLocation();
    if (userHome) {
        return [
            `${userHome}\\AppData\\Local\\Temp\\OpenModelica\\OMEdit`,
            `${userHome}\\AppData\\Local\\Temp\\OpenModelica`,
        ];
    }

    const linuxUser = this._inferLinuxUserFromLocation();
    if (linuxUser) {
        return [
            `/tmp/OpenModelica${linuxUser}/OMEdit`,
            `/tmp/OpenModelica${linuxUser}`,
        ];
    }

    return [];
};

proto._getOpenModelicaTempFallbackPaths = function() {
    return {
        windows: 'C:\\Users\\USERNAME\\AppData\\Local\\Temp\\OpenModelica\\OMEdit',
        linux: '/tmp/OpenModelicaUSERNAME/OMEdit',
    };
};

proto._getDymolaDirectoryCandidates = function() {
    // Desktop (Electron): real home dir, per platform (Dymola's working dir
    // defaults to <home>/Documents/Dymola).
    const desktop = (typeof window !== 'undefined') ? window.omvDesktop : null;
    if (desktop?.homedir) {
        const sep = desktop.platform === 'win32' ? '\\' : '/';
        const home = String(desktop.homedir).replace(/[\\/]+$/, '');
        return [`${home}${sep}Documents${sep}Dymola${sep}`];
    }

    const userHome = this._inferWindowsUserHomeFromLocation();
    if (userHome) {
        return [`${userHome}\\Documents\\Dymola\\`];
    }
    return [];
};

proto._getDymolaDirectoryFallbackPaths = function() {
    return {
        windows: 'C:\\Users\\USERNAME\\Documents\\Dymola\\',
    };
};

proto._getLikelyOpenModelicaTempPath = function(paths) {
    const platform = `${navigator.userAgent || ''} ${navigator.platform || ''}`.toLowerCase();
    if (platform.includes('linux')) return paths.linux;
    return paths.windows;
};

proto._inferWindowsUserHomeFromLocation = function() {
    const candidates = this._getDecodedLocationCandidates();
    for (const candidate of candidates) {
        const normalized = candidate.replace(/\\/g, '/');
        const match = normalized.match(/(?:^file:\/\/\/|^\/)?([A-Za-z]:\/Users\/[^/]+)/i);
        if (match) return match[1].replace(/\//g, '\\');
    }
    return '';
};

proto._inferLinuxUserFromLocation = function() {
    const candidates = this._getDecodedLocationCandidates();
    for (const candidate of candidates) {
        const normalized = candidate.replace(/\\/g, '/');
        const match = normalized.match(/(?:^file:\/\/)?\/home\/([^/]+)/i);
        if (match) return match[1];
    }
    return '';
};

proto._getDecodedLocationCandidates = function() {
    const rawCandidates = [
        window.location.href,
        window.location.pathname,
        window.location.toString?.() || '',
    ].filter(Boolean);

    const decoded = [];
    for (const value of rawCandidates) {
        try {
            decoded.push(decodeURIComponent(value));
        } catch (_) {
            decoded.push(value);
        }
    }

    return [...new Set(decoded)];
};

proto._initExampleMenu = function() {
    const btn  = document.getElementById('load-example-btn');
    const menu = document.getElementById('example-menu');
    // The welcome screen's Examples button opens the same menu, under itself.
    const welcomeBtn = document.getElementById('welcome-examples-btn');
    const triggers = [btn, welcomeBtn].filter(Boolean);
    let openedBy = null;

    const close = () => {
        menu.hidden = true;
        openedBy = null;
        for (const trigger of triggers) trigger.setAttribute('aria-expanded', 'false');
    };
    const open = (trigger = btn) => {
        this._closePeerMenus('example');
        this._renderExampleMenu();
        menu.hidden = false;
        openedBy = trigger;
        placeTopBarMenu(menu, trigger === btn ? (btn.closest('.example-menu-wrap') || btn) : trigger);
        trigger.setAttribute('aria-expanded', 'true');
    };

    for (const trigger of triggers) {
        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            if (menu.hidden) open(trigger);
            else if (openedBy === trigger) close();
            else { close(); open(trigger); }
        });
    }

    document.addEventListener('click', (e) => {
        if (!menu.hidden && !menu.contains(e.target) && !triggers.some(t => t.contains(e.target))) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menu.hidden) close();
    });

    this._closeExampleMenu = close;
};

proto._renderExampleMenu = function() {
    const menu = document.getElementById('example-menu');
    menu.innerHTML = '';
    for (const ex of EXAMPLES) {
        const available = ex.getDataB64() != null || !!ex.script || !!ex.projectPath || !!ex.filePath;
        const item = document.createElement('div');
        item.className = `example-menu-item example-menu-item-row${available ? '' : ' disabled'}`;
        item.setAttribute('role', 'group');
        // The row says which example it is, so a test can find it without its
        // name, which every language translates.
        item.dataset.exampleId = ex.id;

        const loadBtn = document.createElement('button');
        loadBtn.className = 'example-load-btn';
        loadBtn.type = 'button';
        loadBtn.disabled = !available;
        loadBtn.title = i18n.t('exampleLoadAction');

        const name = document.createElement('span');
        name.className = 'example-name';
        name.textContent = i18n.t(ex.nameKey);
        loadBtn.appendChild(name);
        item.appendChild(loadBtn);

        const actions = document.createElement('div');
        actions.className = 'example-menu-actions';
        item.appendChild(actions);

        const makeActionBtn = (content, titleKey, handler, options = {}) => {
            const btn = document.createElement('button');
            btn.className = 'example-action-btn';
            btn.type = 'button';
            if (options.html) btn.innerHTML = content;
            else btn.textContent = content;
            btn.title = i18n.t(titleKey);
            btn.setAttribute('aria-label', i18n.t(titleKey));
            if (options.className) btn.classList.add(options.className);
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                try {
                    await handler(btn);
                } catch (err) {
                    console.error(`Example model action failed (${titleKey}):`, err);
                    if (titleKey === 'exampleCopyModel') {
                        Modal.alert(
                            i18n.t('exampleModelCopyFailedTitle'),
                            i18n.t('exampleModelCopyFailedBody'),
                            { icon: '📋' },
                        );
                    } else {
                        alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
                    }
                }
            });
            return btn;
        };

        if (ex.modelicaPath) {
            actions.appendChild(makeActionBtn(
                '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.29a1 1 0 1 1 1.4 1.41l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 1.4-1.41L11 12.59V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z"/></svg>',
                'exampleDownloadModel',
                async (btn) => {
                    await this._flashExampleAction(btn, i18n.t('exampleModelDownloadStarted'));
                    await this._downloadExampleModel(ex);
                },
                { html: true, className: 'example-action-download' },
            ));
            actions.appendChild(makeActionBtn('⧉', 'exampleCopyModel', async (btn) => {
                await this._copyExampleModelToClipboard(ex);
                await this._flashExampleAction(btn, i18n.t('exampleModelCopied'));
            }));
        }

        if (!available) {
            const badge = document.createElement('span');
            badge.className = 'example-badge';
            badge.textContent = i18n.t('exampleComingSoon');
            actions.appendChild(badge);
        }

        loadBtn.addEventListener('click', () => {
            this._closeExampleMenu();
            if (!available) return;
            this.loadExample(ex.id).catch(err => {
                this._setExampleLoading(false);
                console.error('Example load failed:', err);
                alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
            });
        });
        menu.appendChild(item);
    }
};

proto._getExampleModelicaText = async function(example) {
    if (!example?.modelicaPath) throw new Error('Missing example Modelica path');
    const response = await fetch(example.modelicaPath, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Cannot load example model: ${response.status}`);
    return response.text();
};

proto._downloadExampleModel = async function(example) {
    const source = await this._getExampleModelicaText(example);
    const blob = new Blob([source], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = example.modelicaFileName || `${example.baseName || example.id}.mo`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
};

proto._copyExampleModelToClipboard = async function(example) {
    const source = await this._getExampleModelicaText(example);
    const copied = await this._copyTextToClipboard(source);
    if (!copied) throw new Error('Clipboard write failed');
};

proto._flashExampleAction = async function(button, message = '') {
    if (button) {
        button.classList.remove('action-feedback');
        void button.offsetWidth;
        button.classList.add('action-feedback');
    }
    if (message) this._showTransientStatus(message);
    await new Promise(resolve => setTimeout(resolve, 220));
    setTimeout(() => button?.classList.remove('action-feedback'), 520);
};

// What a finger can do here, said once (#110).
//
// Every affordance the app was built around is a mouse's: a variable goes onto
// a panel by dragging it, and dragging is something a finger does differently
// — press and hold first, or the list just scrolls. Nothing on screen says so,
// and a reader who does not know it is left with an app that appears to ignore
// them. So a touch device is told, on its first run, and never again.
const TOUCH_HINT_KEY = 'omv_touch_hint_seen';

proto._showTouchHintIfNeeded = function() {
    if (!isTouchCapable()) return;
    // The phone layout puts a variable on the plot with a tap; the hint is
    // about dragging, which it does not need.
    if (this._compactIsActive?.()) return;
    // A laptop with a touch screen has a mouse too, and knows all of this.
    if (typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse)')?.matches) return;
    let seen = false;
    try {
        seen = globalThis.localStorage?.getItem(TOUCH_HINT_KEY) === '1';
    } catch (_) { /* private mode: say it again rather than not at all */ }
    if (seen) return;
    try {
        globalThis.localStorage?.setItem(TOUCH_HINT_KEY, '1');
    } catch (_) { /* nothing to remember it with */ }
    const escape = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
    const body = `<ul>${[
        i18n.t('touchHintDrag'),
        i18n.t('touchHintZoom'),
        i18n.t('touchHintWindow'),
        i18n.t('touchHintReset'),
    ].map(line => `<li>${escape(line)}</li>`).join('')}</ul>`;
    Modal.alert(i18n.t('touchHintTitle'), body, { html: true, icon: '\u261d', className: 'modal-dialog-wide' });
};

proto._showTransientStatus = function(message, duration = 1600) {
    if (!message) return;
    // The phone layout says it where it says everything else of the kind.
    if (this._compactIsActive?.() && this._compactToast) {
        this._compactToast(message, Math.max(1800, duration));
        return;
    }
    let toast = document.getElementById('transient-status');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'transient-status';
        toast.className = 'transient-status';
        document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.remove('show');
    if (this._transientStatusTimer) clearTimeout(this._transientStatusTimer);
    requestAnimationFrame(() => toast.classList.add('show'));
    this._transientStatusTimer = setTimeout(() => {
        toast.classList.remove('show');
    }, duration);
};

// The Display settings, changed as the dialog changes them: the dialog's
// controls and set_app_options (src/ai/commands.js) both come here. `changes`
// holds the advanced settings by their own names (viewer-app.js), plus
// timeDetail / trajectoryDetail (points drawn, null for every point) and
// reset. Returns what is set then (_displaySettingsState).
proto._setDisplaySettings = function(changes = {}) {
    const pm = this.plotManager;
    // A new punctuation draws every panel again (below). The points drawn are
    // then only noted, not redrawn first: a panel drawn again while Plotly is
    // still redrawing it is lost.
    const redraw = !!changes.reset || 'decimalSeparator' in changes || 'thousandsSeparator' in changes;
    const setPoints = (limit, setter, normalize, field) => {
        if (redraw) pm[field] = pm[normalize](limit);
        else pm[setter](limit);
    };
    if (changes.reset) {
        setPoints(2000, 'setTimeseriesDownsamplingLimit', '_normalizeTimeseriesDownsamplingLimit', 'timeseriesVisualMaxPoints');
        setPoints(4000, 'setPhaseDownsamplingLimit', '_normalizePhaseDownsamplingLimit', 'phaseVisualMaxPoints');
        this._resetAdvancedSettings();
        pm.setRelayoutRefreshMode(this.advancedSettings.panZoomRefreshMode);
        this._applyNumberFormat();
    }
    if ('timeDetail' in changes) setPoints(changes.timeDetail, 'setTimeseriesDownsamplingLimit', '_normalizeTimeseriesDownsamplingLimit', 'timeseriesVisualMaxPoints');
    if ('trajectoryDetail' in changes) setPoints(changes.trajectoryDetail, 'setPhaseDownsamplingLimit', '_normalizePhaseDownsamplingLimit', 'phaseVisualMaxPoints');
    const keys = Object.keys(this._defaultAdvancedSettings()).filter(key => key in changes);
    if (keys.length) {
        const next = { ...(this.advancedSettings || {}) };
        for (const key of keys) next[key] = changes[key];
        this._saveAdvancedSettings(next);
        if (keys.includes('panZoomRefreshMode')) this.plotManager.setRelayoutRefreshMode(this.advancedSettings.panZoomRefreshMode);
        // Every number already on screen was punctuated under the old
        // setting, and Plotly reads `separators` when a plot is drawn — so
        // the panels are drawn again (below) for the choice to mean anything.
        if (keys.includes('decimalSeparator') || keys.includes('thousandsSeparator')) this._applyNumberFormat();
    }
    if (redraw) {
        this.plotManager.preserveViewsForNextRender();
        this.layoutManager.render();
    }
    return this._displaySettingsState();
};

proto._displaySettingsState = function() {
    const pm = this.plotManager;
    return {
        timeDetail: pm.timeseriesVisualMaxPoints ?? null,
        trajectoryDetail: pm.phaseVisualMaxPoints ?? null,
        ...(this.advancedSettings || {}),
    };
};

proto.showDisplaySettings = function() {
    const previousActive = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'modal-dialog plot-settings-dialog';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'plot-settings-title');

    const content = document.createElement('div');
    content.className = 'modal-content plot-settings-content';

    const header = document.createElement('div');
    header.className = 'plot-settings-header';

    const heading = document.createElement('div');
    heading.className = 'plot-settings-heading';

    const headingIcon = document.createElement('span');
    headingIcon.className = 'plot-settings-heading-icon';
    headingIcon.innerHTML = helpIcon('align', 'plot-settings-heading-icon-svg');

    const title = document.createElement('div');
    title.id = 'plot-settings-title';
    title.className = 'modal-title plot-settings-title';
    title.textContent = i18n.t('displaySettingsTitle');

    const headerCloseBtn = document.createElement('button');
    headerCloseBtn.type = 'button';
    headerCloseBtn.className = 'plot-settings-header-close';
    headerCloseBtn.title = i18n.t('helpClose');
    headerCloseBtn.setAttribute('aria-label', i18n.t('helpClose'));
    headerCloseBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';

    const helpWrap = document.createElement('div');
    helpWrap.className = 'plot-settings-help-wrap';

    const helpBtn = document.createElement('button');
    helpBtn.type = 'button';
    helpBtn.className = 'fft-help-btn plot-settings-help-btn';
    helpBtn.textContent = '?';
    helpBtn.title = i18n.t('displaySettingsHelpTitle');
    helpBtn.setAttribute('aria-label', i18n.t('displaySettingsHelpTitle'));
    helpBtn.setAttribute('aria-expanded', 'false');

    const escapeHtml = (value) => String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');

    const helpPopover = document.createElement('div');
    helpPopover.className = 'fft-help-popover plot-settings-help-popover';
    helpPopover.hidden = true;
    helpPopover.innerHTML = `
        <div class="plot-settings-help-title">${escapeHtml(i18n.t('displaySettingsHelpTitle'))}</div>
        <div class="plot-settings-help-row">
            <span>${escapeHtml(i18n.t('displaySettingsHelpTimeLabel'))}</span>
            <p>${escapeHtml(i18n.t('displaySettingsHelpTime'))}</p>
        </div>
        <div class="plot-settings-help-row">
            <span>${escapeHtml(i18n.t('displaySettingsHelpTrajectoryLabel'))}</span>
            <p>${escapeHtml(i18n.t('displaySettingsHelpTrajectory'))}</p>
        </div>
        <div class="plot-settings-help-row">
            <span>${escapeHtml(i18n.t('displaySettingsHelpLargeFilesLabel'))}</span>
            <p>${escapeHtml(i18n.t('displaySettingsHelpLargeFiles'))}</p>
        </div>
        <div class="plot-settings-help-row">
            <span>${escapeHtml(i18n.t('displaySettingsHelpDataLabel'))}</span>
            <p>${escapeHtml(i18n.t('displaySettingsHelpData'))}</p>
        </div>`;

    helpBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const show = helpPopover.hidden;
        helpPopover.hidden = !show;
        helpBtn.setAttribute('aria-expanded', String(show));
        if (show) fitPopoverToViewport(helpPopover);
    });

    helpWrap.append(helpBtn, helpPopover);
    heading.append(headingIcon, title);
    header.append(heading, headerCloseBtn);

    const intro = document.createElement('p');
    intro.className = 'plot-settings-intro';
    intro.textContent = i18n.t('displaySettingsIntro');

    const form = document.createElement('div');
    form.className = 'plot-settings-form';

    const options = [
        ['2000', 'timeseriesDownsampling2k'],
        ['4000', 'timeseriesDownsampling4k'],
        ['6000', 'timeseriesDownsampling6k'],
        ['8000', 'timeseriesDownsampling8k'],
        ['10000', 'timeseriesDownsampling10k'],
        ['none', 'displaySettingsEveryPoint'],
    ];

    const currentValue = (value) => value == null ? 'none' : String(Math.round(Number(value)));
    const makeSelect = (id, labelKey, helpKey, value, selectOptions = options) => {
        const field = document.createElement('label');
        field.className = 'plot-settings-field';
        field.setAttribute('for', id);

        const label = document.createElement('span');
        label.className = 'plot-settings-label';
        label.textContent = i18n.t(labelKey);

        const select = document.createElement('select');
        select.id = id;
        select.className = 'plot-settings-select';
        for (const [optionValue, optionKey] of selectOptions) {
            const option = document.createElement('option');
            option.value = optionValue;
            option.textContent = i18n.t(optionKey);
            select.appendChild(option);
        }
        select.value = currentValue(value);

        const help = document.createElement('span');
        help.className = 'plot-settings-help';
        help.textContent = i18n.t(helpKey);

        field.append(label, select, help);
        return { field, select };
    };

    const timeControl = makeSelect(
        'timeseries-downsampling',
        'displaySettingsTimeDetail',
        'displaySettingsTimeDetailHelp',
        this.plotManager.timeseriesVisualMaxPoints,
    );
    const trajectoryControl = makeSelect(
        'phase-downsampling',
        'displaySettingsTrajectoryDetail',
        'displaySettingsTrajectoryDetailHelp',
        this.plotManager.phaseVisualMaxPoints,
    );

    const downsamplingSection = document.createElement('section');
    downsamplingSection.className = 'plot-settings-section downsampling-settings';

    const downsamplingHeader = document.createElement('div');
    downsamplingHeader.className = 'plot-settings-section-header';

    const downsamplingHeading = document.createElement('div');
    downsamplingHeading.className = 'plot-settings-section-title';
    downsamplingHeading.textContent = i18n.t('downsampling');

    downsamplingHeader.append(downsamplingHeading, helpWrap);

    const panZoomOptions = [
        ['auto', 'panZoomRefreshAuto'],
        ['smooth', 'panZoomRefreshSmooth'],
        ['responsive', 'panZoomRefreshResponsive'],
    ];

    const panZoomControl = makeSelect(
        'pan-zoom-refresh-mode',
        'panZoomRefreshMode',
        'panZoomRefreshModeHelp',
        this.advancedSettings?.panZoomRefreshMode || 'auto',
        panZoomOptions,
    );
    panZoomControl.select.value = ['auto', 'smooth', 'responsive'].includes(this.advancedSettings?.panZoomRefreshMode)
        ? this.advancedSettings.panZoomRefreshMode
        : 'auto';

    // ── Number format ──
    // The language still supplies the default; these two only override it.
    // A live sample sits under them, because the one thing a reader needs from
    // this panel is to see what the choice does before taking it.
    const numberSection = document.createElement('section');
    numberSection.className = 'plot-settings-section number-format-settings';

    const numberIntro = document.createElement('p');
    numberIntro.className = 'plot-settings-section-intro';
    numberIntro.textContent = i18n.t('numberFormatSettingsIntro');

    // One field per row rather than two side by side: "Automatic (from the
    // language)" does not fit in half a panel, and a truncated option is a
    // menu you cannot read before opening it.
    const numberGrid = document.createElement('div');
    numberGrid.className = 'plot-settings-form number-format-grid';

    const decimalControl = makeSelect(
        'decimal-separator',
        'numberDecimalSeparator',
        'numberDecimalSeparatorHelp',
        null,
        [['auto', 'numberSeparatorAuto'], ['dot', 'numberSeparatorDot'], ['comma', 'numberSeparatorComma']],
    );
    const thousandsControl = makeSelect(
        'thousands-separator',
        'numberThousandsSeparator',
        'numberThousandsSeparatorHelp',
        null,
        [['auto', 'numberSeparatorAuto'], ['none', 'numberSeparatorNone'], ['dot', 'numberSeparatorDot'],
            ['comma', 'numberSeparatorComma'], ['space', 'numberSeparatorSpace'],
            ['apostrophe', 'numberSeparatorApostrophe']],
    );

    const numberPreview = document.createElement('p');
    numberPreview.className = 'plot-settings-help plot-settings-number-preview';

    const syncNumberControls = () => {
        const settings = this.advancedSettings || {};
        decimalControl.select.value = settings.decimalSeparator || 'auto';
        thousandsControl.select.value = settings.thousandsSeparator || 'auto';
        // The two can never be the same character, so the colliding option is
        // taken off the menu rather than silently ignored after the fact.
        const chosenDecimal = NUMBER_DECIMAL_CHOICES[decimalControl.select.value];
        for (const option of thousandsControl.select.options) {
            const character = NUMBER_GROUP_CHOICES[option.value];
            option.disabled = !!character && character === chosenDecimal;
        }
        const sample = i18n.formatNumber(1234567.25);
        numberPreview.textContent = `${i18n.t('numberFormatPreview')} ${sample}`;
    };

    const applyNumberSettings = () => {
        this._setDisplaySettings({
            decimalSeparator: decimalControl.select.value,
            thousandsSeparator: thousandsControl.select.value,
        });
        syncNumberControls();
    };
    decimalControl.select.addEventListener('change', applyNumberSettings);
    thousandsControl.select.addEventListener('change', applyNumberSettings);
    syncNumberControls();

    numberGrid.append(decimalControl.field, thousandsControl.field);
    numberSection.append(numberGrid, numberPreview);

    const fileSection = document.createElement('section');
    fileSection.className = 'plot-settings-section file-loading-settings';

    const fileIntro = document.createElement('p');
    fileIntro.className = 'plot-settings-section-intro';
    fileIntro.textContent = i18n.t('fileLoadingSettingsIntro');

    const fileGrid = document.createElement('div');
    fileGrid.className = 'file-limit-grid';

    const ranges = this._advancedSettingRanges();
    const makeNumberField = (key, labelKey, helpKey) => {
        const [min, max] = ranges[key];
        const field = document.createElement('label');
        field.className = 'file-limit-field';
        field.setAttribute('for', key);

        const label = document.createElement('span');
        label.className = 'plot-settings-label';
        label.textContent = i18n.t(labelKey);

        const inputWrap = document.createElement('span');
        inputWrap.className = 'file-limit-input-wrap';

        const input = document.createElement('input');
        input.id = key;
        input.className = 'file-limit-input';
        input.type = 'number';
        input.min = String(min);
        // A limit with no ceiling gets no max attribute at all, rather than
        // one the browser cannot read as a number.
        if (Number.isFinite(max)) input.max = String(max);
        input.step = '1';
        input.value = String(this.advancedSettings?.[key] ?? this._defaultAdvancedSettings()[key]);

        const unit = document.createElement('span');
        unit.className = 'file-limit-unit';
        unit.textContent = 'MB';
        inputWrap.append(input, unit);

        const help = document.createElement('span');
        help.className = 'plot-settings-help';
        help.textContent = i18n.t(helpKey);

        field.append(label, inputWrap, help);
        return { field, input, key };
    };

    const fileLimitControls = [
        makeNumberField('csvFullLoadMb', 'csvFullLoadLimit', 'csvFullLoadLimitHelp'),
        makeNumberField('parquetFullLoadMb', 'parquetFullLoadLimit', 'parquetFullLoadLimitHelp'),
        makeNumberField('matlabFullLoadMb', 'matlabFullLoadLimit', 'matlabFullLoadLimitHelp'),
        makeNumberField('excelFullLoadMb', 'excelFullLoadLimit', 'excelFullLoadLimitHelp'),
        makeNumberField('pickleFullLoadMb', 'pickleFullLoadLimit', 'pickleFullLoadLimitHelp'),
        makeNumberField('pypsaNetcdfFullLoadMb', 'pypsaNetcdfFullLoadLimit', 'pypsaNetcdfFullLoadLimitHelp'),
        makeNumberField('audioFullLoadMb', 'audioFullLoadLimit', 'audioFullLoadLimitHelp'),
        makeNumberField('lazyResultsMb', 'lazyResultsLimit', 'lazyResultsLimitHelp'),
    ];

    const compactControl = makeNumberField('csvCompactHintMb', 'csvCompactHintLimit', 'csvCompactHintLimitHelp');
    compactControl.field.classList.add('compact-format-limit-field');

    const compactHelp = document.createElement('button');
    compactHelp.type = 'button';
    compactHelp.className = 'fft-help-btn compact-format-help-btn';
    compactHelp.textContent = '?';
    compactHelp.title = i18n.t('compactFormatHelpTitle');
    compactHelp.setAttribute('aria-label', i18n.t('compactFormatHelpTitle'));
    compactHelp.setAttribute('aria-expanded', 'false');

    const compactPopover = document.createElement('div');
    compactPopover.className = 'fft-help-popover compact-format-help-popover';
    compactPopover.hidden = true;
    compactPopover.textContent = i18n.t('compactFormatHelpBody');

    const compactLabel = compactControl.field.querySelector('.plot-settings-label');
    const compactLabelWrap = document.createElement('span');
    compactLabelWrap.className = 'compact-format-label-wrap';
    compactLabel.replaceWith(compactLabelWrap);
    compactLabelWrap.append(compactLabel, compactHelp, compactPopover);
    compactHelp.addEventListener('click', (event) => {
        event.stopPropagation();
        const show = compactPopover.hidden;
        compactPopover.hidden = !show;
        compactHelp.setAttribute('aria-expanded', String(show));
        if (show) fitPopoverToViewport(compactPopover);
    });

    const applyFileSettings = () => {
        const next = {};
        for (const control of [...fileLimitControls, compactControl]) {
            // An emptied field keeps its previous value. Number('') is 0, and
            // now that 0 means "never ask", a cleared field would otherwise
            // switch a warning off without anyone having typed 0.
            const raw = control.input.value.trim();
            if (raw === '') continue;
            next[control.key] = Number(raw);
        }
        this._setDisplaySettings(next);
        for (const control of [...fileLimitControls, compactControl]) {
            control.input.value = String(this.advancedSettings[control.key]);
        }
    };

    for (const control of [...fileLimitControls, compactControl]) {
        control.input.addEventListener('change', applyFileSettings);
    }

    const applyPanZoomSettings = () => {
        this._setDisplaySettings({ panZoomRefreshMode: panZoomControl.select.value });
        panZoomControl.select.value = this.advancedSettings.panZoomRefreshMode;
    };
    panZoomControl.select.addEventListener('change', applyPanZoomSettings);

    // Where the results of the data tools on a lazy file are kept, and where
    // they are now (the engine reads the choice when it starts).
    const storageControl = makeSelect(
        'lazy-results-storage',
        'lazyResultsStorage',
        'lazyResultsStorageHelp',
        null,
        [['disk', 'lazyResultsStorageDisk'], ['memory', 'lazyResultsStorageMemory']],
    );
    storageControl.select.value = this.advancedSettings?.lazyResultsStorage === 'memory' ? 'memory' : 'disk';
    // It sits in the grid of the file limits, whose cards are framed by this
    // class: without it the field was the one setting outside every box.
    storageControl.field.classList.add('file-limit-field');
    const storageNow = document.createElement('span');
    storageNow.className = 'plot-settings-help lazy-results-storage-now';
    storageControl.field.append(storageNow);
    const syncStorageNow = () => {
        const info = this._duckdbSource?.storageInfo?.();
        if (!info || info.reason === 'notStarted') { storageNow.textContent = ''; return; }
        storageNow.textContent = info.kind === 'opfs'
            ? i18n.t('lazyResultsStorageNowDisk')
            : i18n.t(info.reason === 'memoryChosen' ? 'lazyResultsStorageNowMemory' : 'lazyResultsStorageNowMemoryNoDisk');
    };
    syncStorageNow();
    // What earlier sessions left on disk, and the way to let it go.
    const keptRow = document.createElement('span');
    keptRow.className = 'plot-settings-help lazy-results-kept';
    const keptText = document.createElement('span');
    const keptClear = document.createElement('button');
    keptClear.type = 'button';
    keptClear.className = 'modal-btn modal-btn-cancel lazy-results-kept-clear';
    keptClear.textContent = i18n.t('lazyResultsKeptClear');
    keptRow.append(keptText, ' ', keptClear);
    const syncKept = async () => {
        const source = this._duckdbSource;
        if (source?.storage?.kind !== 'opfs') { keptRow.hidden = true; return; }
        const { count, bytes } = await source.keptResultsSize();
        keptRow.hidden = false;
        keptClear.disabled = !count;
        keptText.textContent = count
            ? i18n.t('lazyResultsKeptSize').replace('{count}', i18n.formatNumber(count)).replace('{size}', this._formatFileSize?.(bytes) || `${Math.round(bytes / 1048576)} MB`)
            : i18n.t('lazyResultsKeptNone');
    };
    keptClear.addEventListener('click', async () => {
        keptClear.disabled = true;
        try { await this._duckdbSource?.clearKeptResults(); } finally { await syncKept(); }
    });
    keptRow.hidden = true;
    storageControl.field.append(keptRow);
    syncKept().catch(() => { keptRow.hidden = true; });
    storageControl.select.addEventListener('change', () => {
        this._setDisplaySettings({ lazyResultsStorage: storageControl.select.value });
        storageControl.select.value = this.advancedSettings.lazyResultsStorage;
    });

    fileGrid.append(...fileLimitControls.map(control => control.field), storageControl.field, compactControl.field);
    fileSection.append(fileGrid);
    const sites = this._incomingSitesSettings?.();
    if (sites) fileSection.append(sites);

    const applySettings = () => {
        const timeRaw = timeControl.select.value;
        const trajectoryRaw = trajectoryControl.select.value;
        this._setDisplaySettings({
            timeDetail: timeRaw === 'none' ? null : Number(timeRaw),
            trajectoryDetail: trajectoryRaw === 'none' ? null : Number(trajectoryRaw),
        });
    };

    timeControl.select.addEventListener('change', applySettings);
    trajectoryControl.select.addEventListener('change', applySettings);
    form.classList.add('plot-settings-form-compact');

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'modal-btn modal-btn-cancel plot-settings-reset';
    resetBtn.textContent = i18n.t('resetDisplaySettings');
    resetBtn.addEventListener('click', () => {
        this._setDisplaySettings({ reset: true });
        timeControl.select.value = '2000';
        trajectoryControl.select.value = '4000';
        panZoomControl.select.value = this.advancedSettings.panZoomRefreshMode;
        for (const control of [...fileLimitControls, compactControl]) {
            control.input.value = String(this.advancedSettings[control.key]);
        }
        syncNumberControls();
        storageControl.select.value = this.advancedSettings.lazyResultsStorage;
    });

    form.append(timeControl.field, trajectoryControl.field, panZoomControl.field);
    downsamplingSection.append(downsamplingHeader, form);

    const buttons = document.createElement('div');
    buttons.className = 'modal-buttons plot-settings-buttons';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-btn modal-btn-confirm';
    closeBtn.textContent = i18n.t('helpClose');

    buttons.append(resetBtn, closeBtn);

    const settingsMain = document.createElement('div');
    settingsMain.className = 'plot-settings-main';

    const settingsSidebar = document.createElement('nav');
    settingsSidebar.className = 'plot-settings-sidebar';
    settingsSidebar.setAttribute('role', 'tablist');
    settingsSidebar.setAttribute('aria-label', i18n.t('displaySettingsTitle'));

    const settingsPanels = document.createElement('div');
    settingsPanels.className = 'plot-settings-panels';

    const makeTopicButton = (id, label, icon, color, panelId) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = id;
        button.className = 'plot-settings-topic-button';
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', panelId);
        button.style.setProperty('--settings-topic-color', color);
        button.innerHTML = `<span class="plot-settings-topic-icon">${helpIcon(icon, 'plot-settings-topic-icon-svg')}</span><span class="plot-settings-topic-label"></span>`;
        button.querySelector('.plot-settings-topic-label').textContent = label;
        return button;
    };

    const visualTab = makeTopicButton(
        'plot-settings-visual-tab',
        i18n.t('visualSettingsTitle'),
        'chart',
        '#8b5cf6',
        'plot-settings-visual-panel',
    );
    const fileTab = makeTopicButton(
        'plot-settings-file-tab',
        i18n.t('fileLoadingSettingsTitle'),
        'folder',
        '#f59e0b',
        'plot-settings-file-panel',
    );
    const numberTab = makeTopicButton(
        'plot-settings-number-tab',
        i18n.t('numberFormatSettingsTitle'),
        'formula',
        '#0ea5e9',
        'plot-settings-number-panel',
    );

    const makePanelHeading = (titleText, introElement, icon, color) => {
        const panelHeader = document.createElement('div');
        panelHeader.className = 'plot-settings-panel-header';
        panelHeader.style.setProperty('--settings-topic-color', color);
        const iconWrap = document.createElement('span');
        iconWrap.className = 'plot-settings-panel-icon';
        iconWrap.innerHTML = helpIcon(icon, 'plot-settings-panel-icon-svg');
        const copy = document.createElement('div');
        copy.className = 'plot-settings-panel-heading-copy';
        const panelTitle = document.createElement('h3');
        panelTitle.textContent = titleText;
        copy.append(panelTitle, introElement);
        panelHeader.append(iconWrap, copy);
        return panelHeader;
    };

    const visualPanel = document.createElement('section');
    visualPanel.id = 'plot-settings-visual-panel';
    visualPanel.className = 'plot-settings-panel';
    visualPanel.setAttribute('role', 'tabpanel');
    visualPanel.setAttribute('aria-labelledby', visualTab.id);
    visualPanel.tabIndex = 0;
    visualPanel.append(
        makePanelHeading(i18n.t('visualSettingsTitle'), intro, 'chart', '#8b5cf6'),
        downsamplingSection,
    );

    const filePanel = document.createElement('section');
    filePanel.id = 'plot-settings-file-panel';
    filePanel.className = 'plot-settings-panel';
    filePanel.setAttribute('role', 'tabpanel');
    filePanel.setAttribute('aria-labelledby', fileTab.id);
    filePanel.tabIndex = 0;
    filePanel.append(
        makePanelHeading(i18n.t('fileLoadingSettingsTitle'), fileIntro, 'folder', '#f59e0b'),
        fileSection,
    );

    const numberPanel = document.createElement('section');
    numberPanel.id = 'plot-settings-number-panel';
    numberPanel.className = 'plot-settings-panel';
    numberPanel.setAttribute('role', 'tabpanel');
    numberPanel.setAttribute('aria-labelledby', numberTab.id);
    numberPanel.tabIndex = 0;
    numberPanel.append(
        makePanelHeading(i18n.t('numberFormatSettingsTitle'), numberIntro, 'formula', '#0ea5e9'),
        numberSection,
    );

    const tabs = [visualTab, fileTab, numberTab];
    const panels = [visualPanel, filePanel, numberPanel];
    const selectSettingsTopic = (index, focus = false) => {
        tabs.forEach((tab, tabIndex) => {
            const selected = tabIndex === index;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            panels[tabIndex].hidden = !selected;
        });
        settingsPanels.scrollTop = 0;
        if (focus) tabs[index]?.focus();
    };
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => selectSettingsTopic(index));
        tab.addEventListener('keydown', event => {
            let next = null;
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = tabs.length - 1;
            if (next == null) return;
            event.preventDefault();
            selectSettingsTopic(next, true);
            tabs[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
    });

    settingsSidebar.append(...tabs);
    settingsPanels.append(...panels);
    settingsMain.append(settingsSidebar, settingsPanels);
    content.append(header, settingsMain, buttons);
    modal.appendChild(content);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    selectSettingsTopic(0);

    let settled = false;
    const finish = () => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', escHandler);
        Modal.close(overlay, previousActive);
    };

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            finish();
            return;
        }
        if (!helpPopover.hidden && !e.target.closest('.plot-settings-help-wrap')) {
            helpPopover.hidden = true;
            helpBtn.setAttribute('aria-expanded', 'false');
        }
        if (!compactPopover.hidden && !e.target.closest('.compact-format-label-wrap')) {
            compactPopover.hidden = true;
            compactHelp.setAttribute('aria-expanded', 'false');
        }
    });
    const escHandler = (e) => {
        if (e.key === 'Tab') {
            const focusable = [...modal.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
                .filter(element => !element.hidden && element.offsetParent !== null);
            if (focusable.length) {
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
            return;
        }
        if (e.key === 'Escape' && !helpPopover.hidden) {
            e.preventDefault();
            helpPopover.hidden = true;
            helpBtn.setAttribute('aria-expanded', 'false');
            return;
        }
        if (e.key === 'Escape' && !compactPopover.hidden) {
            e.preventDefault();
            compactPopover.hidden = true;
            compactHelp.setAttribute('aria-expanded', 'false');
            return;
        }
        if (e.key === 'Escape') finish();
    };
    document.addEventListener('keydown', escHandler);
    headerCloseBtn.addEventListener('click', finish);
    closeBtn.addEventListener('click', finish);

    requestAnimationFrame(() => overlay.classList.add('show'));
    setTimeout(() => visualTab.focus(), 100);
};

// One button with the current language, the four in a menu under it: the
// row of four took the room of five other buttons in the top bar.
proto._initLanguageMenu = function() {
    const btn = document.getElementById('language-menu-btn');
    const menu = document.getElementById('language-menu');
    document.querySelectorAll('.lang-btn').forEach(item => {
        item.addEventListener('click', (e) => {
            this._closeLanguageMenu?.();
            this.chooseLanguage(e.currentTarget.getAttribute('data-lang'));
        });
    });
    if (!btn || !menu) return;

    const close = () => {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
        this._closePeerMenus('language');
        menu.hidden = false;
        placeTopBarMenu(menu, btn);
        btn.setAttribute('aria-expanded', 'true');
        menu.querySelector('.lang-btn.active')?.focus();
    };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden ? open() : close();
    });
    document.addEventListener('click', (e) => {
        if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menu.hidden) {
            close();
            btn.focus();
        }
    });
    this._closeLanguageMenu = close;
};

proto._initExtraMenu = function() {
    const btn  = document.getElementById('extra-menu-btn');
    const menu = document.getElementById('extra-menu');
    if (!btn || !menu) return;

    const close = () => {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
        this._closePeerMenus('extra');
        this._renderExtraMenu();
        menu.hidden = false;
        placeTopBarMenu(menu, btn.closest('.example-menu-wrap') || btn);
        btn.setAttribute('aria-expanded', 'true');
    };

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden ? open() : close();
    });

    document.addEventListener('click', (e) => {
        if (!menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menu.hidden) close();
    });

    this._closeExtraMenu = close;
};

// Window zoom, desktop only.
//
// The web build deliberately has no equivalent: there the browser's own Ctrl
// +/- already zooms the page, and a second zoom inside it would multiply with
// the first (150% x 150% = 225%) with nothing on screen explaining why.
proto._initDesktopZoom = function() {
    const desktop = globalThis.omvDesktop;
    if (!desktop?.getZoom) return;

    // The limits are whatever the main process reports; until it answers,
    // leaving them unknown keeps both buttons live rather than dead.
    this._desktopZoom = { factor: 1 };

    desktop.getZoom().then(state => {
        if (!state) return;
        this._desktopZoom = {
            factor: Number(state.factor) || 1,
            min: Number(state.min) || undefined,
            max: Number(state.max) || undefined,
        };
        this._updateZoomReadout();
    }).catch(err => console.error('Reading the window zoom failed:', err));

    // Ctrl +/-/0 change the zoom without going through these buttons.
    desktop.onZoomChanged?.(factor => {
        this._desktopZoom = { ...this._desktopZoom, factor: Number(factor) || 1 };
        this._updateZoomReadout();
    });
};

proto._zoomPercentLabel = function() {
    return `${Math.round((this._desktopZoom?.factor || 1) * 100)}%`;
};

proto._updateZoomReadout = function() {
    const readout = this._zoomReadout;
    if (!readout) return;
    const { factor, min, max } = this._desktopZoom || {};
    readout.textContent = this._zoomPercentLabel();
    // Nothing is broken at the ends of the ladder, but a button that cannot
    // move should not look like it can.
    if (this._zoomOutBtn) this._zoomOutBtn.disabled = Number.isFinite(min) && factor <= min + 1e-3;
    if (this._zoomInBtn) this._zoomInBtn.disabled = Number.isFinite(max) && factor >= max - 1e-3;
};

proto._createZoomRow = function() {
    const desktop = globalThis.omvDesktop;
    if (!this.capabilities?.isDesktop || !desktop?.setZoom) return null;

    const row = document.createElement('div');
    row.className = 'example-menu-item extra-menu-static extra-zoom-row';
    row.title = i18n.t('extraZoomTooltip');

    const icon = document.createElement('span');
    icon.className = 'extra-menu-icon';
    icon.textContent = '🔍';

    const label = document.createElement('span');
    label.className = 'example-name';
    label.textContent = i18n.t('extraZoom');

    const controls = document.createElement('div');
    controls.className = 'extra-zoom-controls';

    const makeButton = (action, text, labelKey, extraClass) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `extra-zoom-btn${extraClass ? ` ${extraClass}` : ''}`;
        button.textContent = text;
        button.title = i18n.t(labelKey);
        button.setAttribute('aria-label', i18n.t(labelKey));
        button.addEventListener('click', (e) => {
            // Zooming is something you do several times in a row while looking
            // at the result, so the menu stays open instead of closing on the
            // first click the way an action item would.
            e.stopPropagation();
            desktop.setZoom(action).then(factor => {
                this._desktopZoom = { ...this._desktopZoom, factor: Number(factor) || 1 };
                this._updateZoomReadout();
            }).catch(err => console.error('Changing the window zoom failed:', err));
        });
        return button;
    };

    this._zoomOutBtn = makeButton('out', '−', 'extraZoomOut');
    this._zoomInBtn = makeButton('in', '+', 'extraZoomIn');
    // The readout is the reset button: it shows where you are and takes you
    // back to 100%, which is the only value worth a dedicated target. It opens
    // on the zoom actually in force -- a menu that opens saying 100% while the
    // window sits at 80% is worse than no readout at all.
    this._zoomReadout = makeButton('reset', this._zoomPercentLabel(), 'extraZoomReset', 'extra-zoom-value');

    controls.append(this._zoomOutBtn, this._zoomReadout, this._zoomInBtn);
    row.append(icon, label, controls);
    this._updateZoomReadout();
    return row;
};

proto._renderExtraMenu = function() {
    const menu = document.getElementById('extra-menu');
    if (!menu) return;
    menu.innerHTML = '';

    const makeAction = (icon, labelKey, handler, options = {}) => {
        const item = document.createElement('button');
        item.className = 'example-menu-item extra-menu-item';
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        // What the phone layout's own menu finds it by.
        item.dataset.action = labelKey;
        if (options.titleKey) item.title = i18n.t(options.titleKey);

        const iconSpan = document.createElement('span');
        iconSpan.className = 'extra-menu-icon';
        if (options.iconClass) iconSpan.classList.add(options.iconClass);
        if (options.iconHtml) iconSpan.innerHTML = icon;
        else iconSpan.append(icon);

        const name = document.createElement('span');
        name.className = 'example-name';
        name.textContent = i18n.t(labelKey);

        item.append(iconSpan, name);

        if (options.badgeKey) {
            const badge = document.createElement('span');
            badge.className = 'example-badge';
            badge.textContent = i18n.t(options.badgeKey);
            item.appendChild(badge);
        }

        item.addEventListener('click', () => {
            this._closeExtraMenu?.();
            handler();
        });
        return item;
    };

    const feedbackItem = makeAction('💬', 'extraFeedback', () => {
        this.showFeedbackForm();
    });

    const saveViewItem = makeAction('💾', 'extraSaveViewJson', () => {
        this.saveViewSession().catch(err => {
            console.error('Save view failed:', err);
            Modal.alert(i18n.t('sessionLoadFailedTitle'), err?.message || String(err), { icon: '💾' });
        });
    }, { titleKey: 'extraSaveViewJsonTooltip' });

    const saveProjectItem = makeAction('📦', 'extraSaveProjectZip', () => {
        this.saveProjectSession().catch(err => {
            console.error('Save project failed:', err);
            Modal.alert(i18n.t('sessionLoadFailedTitle'), err?.message || String(err), { icon: '📦' });
        });
    }, { titleKey: 'extraSaveProjectZipTooltip' });

    const loadSessionItem = makeAction('📂', 'extraLoadSessionProject', () => {
        this.openSessionOrProjectFromUser().catch(err => {
            if (err?.name === 'AbortError') return;
            console.error('Load session failed:', err);
            Modal.alert(i18n.t('sessionLoadFailedTitle'), err?.message || String(err), { icon: '📂' });
        });
    }, { titleKey: 'extraLoadSessionProjectTooltip' });

    const convertParquetItem = makeAction('🗜', 'extraConvertToParquet', () => {
        this.convertFileToParquet().catch(err => {
            console.error('Convert to Parquet failed:', err);
            Modal.alert(i18n.t('convertToParquetTitle'), err?.message || String(err), { icon: 'CSV' });
        });
    }, { titleKey: 'extraConvertToParquetTooltip' });

    const displaySettingsItem = makeAction(
        '⛭',
        'extraDisplaySettings',
        () => this.showDisplaySettings(),
        {
            titleKey: 'extraDisplaySettingsTooltip',
            iconClass: 'extra-menu-icon-settings',
        },
    );

    // A signal made in the app, for whoever has no file (create-data-methods.js).
    const createDataItem = makeAction('∿', 'extraCreateData', () => this.openCreateData(), { titleKey: 'extraCreateDataTooltip' });

    // Python in the app (python-panel-methods.js): not where there is no
    // worker to run it in, nor on a phone's screen, which has no room for
    // it. The phone layout on a larger window offers it, in More.
    const pythonItem = this._pythonIsOffered?.()
        ? makeAction(pythonLogo(), 'extraPython', () => this.togglePythonPanel(), { titleKey: 'extraPythonTooltip' })
        : null;

    // AI: the entries of the chooser of the top bar's AI button
    // (ai-menu-methods.js), under a heading of their own, only while that
    // button is not on screen: where the bar has no room for it, and on the
    // phone layout, whose More page is made of this menu. The chat panel
    // (ai-chat-methods.js), with the user's API key, wears the sign of the AI
    // (ui/ai-icon.js); the connection of an AI app (ai-methods.js), over MCP,
    // a plug — on the web too, where it says it is the desktop's.
    const aiInTopBar = !this._compactIsActive?.()
        && !!document.getElementById('ai-chat-btn')?.getClientRects().length;
    const aiChatItem = !aiInTopBar && this._aiChatOffered?.()
        ? makeAction(aiIcon(), 'extraAiChat', () => this.openAiChat(), { titleKey: 'extraAiChatTooltip' })
        : null;
    let aiItem = null;
    if (!aiInTopBar && (aiChatItem || this._aiConnectOffered?.())) {
        aiItem = makeAction('🔌', 'extraAiAssistants', () => this.openAiConnect(), { titleKey: 'extraAiAssistantsTooltip' });
        if (!this._aiConnectOffered?.()) {
            const note = document.createElement('span');
            note.className = 'extra-menu-note';
            note.textContent = i18n.t('aiMenuDesktopOnly');
            aiItem.appendChild(note);
        }
    }
    // Which one suits me? (ai-menu-methods.js): the two compared.
    const aiWhichItem = aiItem
        ? makeAction('?', 'aiWhichButton', () => this.openAiWhich(), { titleKey: 'aiWhichIntro' })
        : null;
    const aiHeading = aiItem ? document.createElement('div') : null;
    if (aiHeading) {
        aiHeading.className = 'extra-menu-heading';
        aiHeading.setAttribute('role', 'presentation');
        aiHeading.textContent = i18n.t('aiMenuButton');
        aiChatItem?.classList.add('extra-menu-ai-item');
        aiItem.classList.add('extra-menu-ai-item');
        aiWhichItem.classList.add('extra-menu-ai-item');
    }

    const helpItem = makeAction('?', 'help', () => {
        this.showHelp();
    });

    // The animated guide (src/ui/guide.js): short demos of the features that
    // are easy to miss. Its demos show the desktop layout, so it is not
    // offered on the phone layout, nor where it cannot run.
    const guideItem = this._guideIsOffered()
        ? makeAction('▶', 'extraGuide', () => this.openGuide(), { titleKey: 'extraGuideTooltip', iconClass: 'extra-menu-icon-guide' })
        : null;

    // The phone layout on a large screen: to try it, or for a touch screen
    // that prefers it. The way back is in its More sheet (Layout), which is
    // why the item is not offered while that layout is on.
    const phoneLayoutItem = this._compactIsActive?.()
        ? null
        : makeAction('📱', 'extraPhoneLayout', () => {
            this._setCompactLayoutOverride?.('compact');
        }, { titleKey: 'extraPhoneLayoutTooltip' });

    const desktopDownloadItem = this.capabilities?.isDesktop
        ? makeAction('🌐', 'extraOnlineVersion', () => {
            window.open(ONLINE_VERSION_URL, '_blank', 'noopener');
        }, { titleKey: 'extraOnlineVersionTooltip' })
        : makeAction('📦', 'extraStandalone', () => {
            this._downloadDesktopPackage();
        });

    const openTempItem = makeAction(
        `<img src="${OPENMODELICA_MODELING_ICON_PATH}" alt="">`,
        'openOpenModelicaTemp',
        () => {
            this._copyOpenModelicaTempPathToClipboard().catch(err => {
                console.error('Copy OpenModelica temp path failed:', err);
                alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
            });
        },
        { iconHtml: true },
    );

    const dymolaDirItem = makeAction(
        `<img src="${DYMOLA_LOGO_ICON_PATH}" alt="">`,
        'openDymolaDirectory',
        () => {
            this._copyDymolaDirectoryPathToClipboard().catch(err => {
                console.error('Copy Dymola directory path failed:', err);
                alert(i18n.t('errorLoading') + ': ' + (err?.message || String(err)));
            });
        },
        { iconHtml: true },
    );

    const versionRow = document.createElement('div');
    versionRow.className = 'example-menu-item extra-menu-static extra-version-row';

    const versionIcon = document.createElement('span');
    versionIcon.className = 'extra-menu-icon';
    versionIcon.textContent = '🏷';

    const versionLabel = document.createElement('span');
    versionLabel.className = 'example-name';
    versionLabel.textContent = i18n.t('extraVersion');

    const versionValue = document.createElement('span');
    versionValue.className = 'example-badge extra-version-badge';
    versionValue.textContent = `v${APP_VERSION}`;

    // Build provenance (commit + date) injected by Vite; helps testers report
    // exactly which build they are running on the rolling web version.
    const buildParts = [];
    if (BUILD_SHA) buildParts.push(`#${BUILD_SHA}`);
    if (BUILD_DATE) buildParts.push(BUILD_DATE.slice(0, 10));
    const buildText = buildParts.join(' · ');

    const versionBuild = document.createElement('span');
    versionBuild.className = 'extra-version-build';
    versionBuild.textContent = buildText;

    versionRow.title = buildText ? `v${APP_VERSION} — ${buildText}` : `v${APP_VERSION}`;

    versionRow.append(versionIcon, versionLabel, versionValue);
    if (buildText) versionRow.append(versionBuild);

    const items = [createDataItem];
    if (pythonItem) items.push(pythonItem);
    items.push(saveViewItem, saveProjectItem, loadSessionItem, convertParquetItem, displaySettingsItem);
    if (phoneLayoutItem) items.push(phoneLayoutItem);
    const zoomRow = this._createZoomRow();
    if (zoomRow) items.push(zoomRow);
    if (this.capabilities?.canUseLocalPath) {
        items.push(openTempItem, dymolaDirItem);
    }
    // A desktop application is nothing a phone can install.
    if (!this._compactIsActive?.()) items.push(desktopDownloadItem);
    items.push(feedbackItem, versionRow);
    if (guideItem) items.push(guideItem);
    items.push(helpItem);
    // AI closes the menu, under its heading, apart from the rest.
    if (aiHeading) items.push(aiHeading, ...[aiChatItem, aiItem, aiWhichItem].filter(Boolean));
    menu.append(...items);
};

/**
 * Feedback, from the edition that does not transmit.
 *
 * Full Desktop cancels every external request the renderer makes, on purpose
 * (electron/navigation-policy.cjs). Sending a report from inside it would mean
 * cutting a hole in that promise for one feature. So it hands the job to the
 * browser instead: the same form, on the web build, which carries this build's
 * version and commit in its URL. Electron's window-open handler sends that to
 * the system browser; nothing is fetched by the app itself.
 *
 * Asked first rather than simply done, because an app that opens a browser
 * window unannounced is an app that did something you did not ask for.
 */
proto._openFeedbackInBrowser = function() {
    const url = buildFeedbackHandoffUrl(ONLINE_VERSION_URL, {
        version: APP_VERSION,
        commit: BUILD_SHA,
        platform: globalThis.omvDesktop?.platform || '',
    });
    Modal.confirm(i18n.t('feedbackDesktopBody'), {
        title: i18n.t('feedbackDesktopTitle'),
        icon: '💬',
        confirmText: i18n.t('feedbackDesktopOpen'),
    }).then((confirmed) => {
        if (!confirmed) return;
        window.open(url, '_blank', 'noopener');
        this._showTransientStatus?.(i18n.t('feedbackDesktopOpened'));
    });
};

/**
 * Opens the form by itself when the page was reached from Full Desktop's
 * Feedback command. The query is then dropped from the address bar: it has
 * been read, and a reload should not reopen the form over whatever the user
 * went on to do.
 */
proto.openFeedbackFromUrl = function() {
    const handoff = readFeedbackHandoff(globalThis.location?.search || '');
    if (!handoff.requested) return false;
    this._feedbackReportedFrom = handoff.reportedFrom;
    try {
        const url = new URL(globalThis.location.href);
        ['feedback', 'from', 'v', 'c', 'p'].forEach(key => url.searchParams.delete(key));
        globalThis.history?.replaceState?.(null, '', url.toString());
    } catch (_) {
        // An address bar that cannot be rewritten is no reason not to open.
    }
    this.showFeedbackForm();
    return true;
};

proto.showFeedbackForm = function() {
    // The desktop edition never sends; it hands the form to the browser.
    if (this.capabilities?.isDesktop) {
        this._openFeedbackInBrowser();
        return;
    }
    const previousActive = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay feedback-overlay';

    const modal = document.createElement('div');
    modal.className = 'modal-dialog feedback-dialog';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'feedback-title');

    const form = document.createElement('form');
    form.className = 'modal-content feedback-content';

    const header = document.createElement('div');
    header.className = 'feedback-header';

    const icon = document.createElement('div');
    icon.className = 'modal-icon feedback-icon';
    icon.textContent = '💬';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'feedback-title-wrap';
    const title = document.createElement('h2');
    title.id = 'feedback-title';
    title.className = 'modal-title';
    title.textContent = i18n.t('feedbackTitle');
    const intro = document.createElement('p');
    intro.className = 'feedback-intro';
    intro.textContent = i18n.t('feedbackIntro');
    const draftNote = document.createElement('p');
    draftNote.className = 'feedback-draft-note';
    draftNote.textContent = i18n.t('feedbackDraftNote');
    titleWrap.append(title, intro, draftNote);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'desktop-download-close feedback-close';
    closeButton.setAttribute('aria-label', i18n.t('helpClose'));
    closeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"/></svg>';

    header.append(icon, titleWrap, closeButton);

    const fields = document.createElement('div');
    fields.className = 'feedback-fields';

    const contact = this._createFeedbackField('feedbackContactLabel', 'input', {
        type: 'email',
        autocomplete: 'email',
        placeholder: i18n.t('feedbackContactPlaceholder'),
    });
    const category = this._createFeedbackField('feedbackCategoryLabel', 'select');
    [
        ['bug', i18n.t('feedbackCategoryBug')],
        ['idea', i18n.t('feedbackCategoryIdea')],
        ['question', i18n.t('feedbackCategoryQuestion')],
    ].forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        category.control.appendChild(option);
    });
    const summary = this._createFeedbackField('feedbackSummaryLabel', 'input', {
        type: 'text',
        required: true,
        maxlength: '140',
        placeholder: i18n.t('feedbackSummaryPlaceholder'),
    });
    const details = this._createFeedbackField('feedbackDetailsLabel', 'textarea', {
        required: true,
        rows: '5',
        placeholder: i18n.t('feedbackDetailsPlaceholder'),
    });
    const expected = this._createFeedbackField('feedbackExpectedLabel', 'textarea', {
        rows: '3',
        placeholder: i18n.t('feedbackExpectedPlaceholder'),
    });
    fields.append(contact.wrap, category.wrap, summary.wrap, details.wrap, expected.wrap);

    const attachmentSection = document.createElement('div');
    attachmentSection.className = 'feedback-attachments';

    const pasteZone = document.createElement('div');
    pasteZone.className = 'feedback-paste-zone';
    pasteZone.tabIndex = 0;
    pasteZone.textContent = i18n.t('feedbackPasteZone');

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.className = 'feedback-file-input';

    const attachButtons = document.createElement('div');
    attachButtons.className = 'feedback-attach-buttons';

    const fileButton = document.createElement('button');
    fileButton.type = 'button';
    fileButton.className = 'modal-btn modal-btn-cancel feedback-file-button';
    fileButton.textContent = i18n.t('feedbackChooseFiles');

    // Ctrl+V is handled wherever the caret is (see onDocumentPaste below), but
    // a clipboard that the browser will only hand over on an explicit gesture
    // -- and a tablet, which has no Ctrl+V at all -- need something to press.
    const pasteButton = document.createElement('button');
    pasteButton.type = 'button';
    pasteButton.className = 'modal-btn modal-btn-cancel feedback-paste-button';
    pasteButton.textContent = i18n.t('feedbackPasteButton');
    pasteButton.hidden = typeof navigator === 'undefined' || !navigator.clipboard?.read;

    attachButtons.append(fileButton, pasteButton);

    const fileList = document.createElement('div');
    fileList.className = 'feedback-file-list';
    fileList.textContent = i18n.t('feedbackNoFiles');

    const safety = document.createElement('p');
    safety.className = 'feedback-safety';
    safety.textContent = i18n.t('feedbackSafetyNote');

    attachmentSection.append(pasteZone, fileInput, attachButtons, fileList, safety);

    const sendNote = document.createElement('p');
    sendNote.className = 'feedback-send-note';
    sendNote.textContent = i18n.t('feedbackSendNote');

    // A second way, for a reporter who would rather own the issue: GitHub's
    // own form, prefilled, under their account. Send stays the main path and
    // this is only a link under it, with its limits said beside it.
    const githubOption = document.createElement('p');
    githubOption.className = 'feedback-github';
    const githubAsk = document.createElement('span');
    githubAsk.textContent = `${i18n.t('feedbackGithubAsk')} `;
    const githubLink = document.createElement('button');
    githubLink.type = 'button';
    githubLink.className = 'feedback-github-link';
    githubLink.textContent = i18n.t('feedbackGithubOpen');
    const githubNote = document.createElement('span');
    githubNote.className = 'feedback-github-note';
    githubNote.textContent = i18n.t('feedbackGithubNote');
    githubOption.append(githubAsk, githubLink, githubNote);

    const body = document.createElement('div');
    body.className = 'feedback-body';
    body.append(fields, attachmentSection, sendNote, githubOption);

    const actions = document.createElement('div');
    actions.className = 'modal-buttons feedback-actions';
    // Lives with the buttons rather than at the end of the scrolling body: it
    // is the answer to pressing Send, and it has to be where Send is.
    const status = document.createElement('div');
    status.className = 'feedback-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    const clearButton = document.createElement('button');
    clearButton.type = 'button';
    clearButton.className = 'modal-btn modal-btn-cancel feedback-clear-btn';
    clearButton.textContent = i18n.t('feedbackClearForm');
    const minimizeButton = document.createElement('button');
    minimizeButton.type = 'button';
    minimizeButton.className = 'modal-btn modal-btn-cancel';
    minimizeButton.textContent = i18n.t('feedbackMinimize');
    const sendButton = document.createElement('button');
    sendButton.type = 'submit';
    sendButton.className = 'modal-btn modal-btn-confirm feedback-send-btn';
    sendButton.textContent = i18n.t('feedbackSend');
    actions.append(status, clearButton, minimizeButton, sendButton);

    form.append(header, body, actions);
    modal.appendChild(form);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const draft = this._feedbackDraft || {};
    const attachedFiles = Array.isArray(draft.attachments)
        ? draft.attachments
            .filter(attachment => attachment?.file instanceof File)
            .map(attachment => ({
                file: attachment.file,
                previewUrl: attachment.previewUrl
                    || (attachment.file.type.startsWith('image/') ? URL.createObjectURL(attachment.file) : ''),
            }))
        : [];
    contact.control.value = draft.contact || '';
    category.control.value = draft.category || 'bug';
    summary.control.value = draft.summary || '';
    details.control.value = draft.details || '';
    expected.control.value = draft.expected || '';

    const releasePreview = (attachment) => {
        if (attachment?.previewUrl) {
            URL.revokeObjectURL(attachment.previewUrl);
            attachment.previewUrl = '';
        }
    };
    const saveDraft = () => {
        this._feedbackDraft = {
            contact: contact.control.value,
            category: category.control.value,
            summary: summary.control.value,
            details: details.control.value,
            expected: expected.control.value,
            attachments: attachedFiles.map(attachment => ({ ...attachment })),
        };
    };
    // Set once the report is filed. From then on the draft is gone on purpose:
    // reopening the form must not offer to send the same report again.
    let sent = false;
    const finish = () => {
        if (!sent) saveDraft();
        document.removeEventListener('paste', onDocumentPaste, true);
        Modal.close(overlay, previousActive);
    };
    const clearForm = () => {
        attachedFiles.forEach(releasePreview);
        attachedFiles.length = 0;
        contact.control.value = '';
        category.control.value = 'bug';
        summary.control.value = '';
        details.control.value = '';
        expected.control.value = '';
        this._feedbackDraft = null;
        setStatus('');
        renderFiles();
        summary.control.focus();
    };
    // `highlightFrom` is the index the newly added attachments start at. The
    // list is rebuilt from scratch on every call, so the marker class needs no
    // cleanup: it only exists on the render that was passed one.
    const renderFiles = ({ highlightFrom = -1 } = {}) => {
        if (!attachedFiles.length) {
            fileList.textContent = i18n.t('feedbackNoFiles');
            return;
        }
        const total = attachedFiles.reduce((sum, attachment) => sum + attachment.file.size, 0);
        fileList.innerHTML = '';
        const list = document.createElement('ul');
        let firstNewRow = null;
        attachedFiles.forEach((attachment, index) => {
            const file = attachment.file;
            const row = document.createElement('li');
            if (highlightFrom >= 0 && index >= highlightFrom) {
                row.classList.add('is-new');
                if (!firstNewRow) firstNewRow = row;
            }
            if (attachment.previewUrl) {
                const preview = document.createElement('img');
                preview.className = 'feedback-file-preview';
                preview.src = attachment.previewUrl;
                preview.alt = file.name || `attachment-${index + 1}`;
                row.appendChild(preview);
            } else {
                const icon = document.createElement('span');
                icon.className = 'feedback-file-generic';
                icon.textContent = 'FILE';
                row.appendChild(icon);
            }

            const meta = document.createElement('span');
            meta.className = 'feedback-file-meta';
            const name = document.createElement('span');
            name.className = 'feedback-file-name';
            name.textContent = file.name || `attachment-${index + 1}`;
            const size = document.createElement('span');
            size.className = 'feedback-file-size';
            size.textContent = this._formatBytes(file.size);
            meta.append(name, size);

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = i18n.t('feedbackRemoveFile');
            remove.addEventListener('click', () => {
                const [removed] = attachedFiles.splice(index, 1);
                releasePreview(removed);
                renderFiles();
            });
            row.append(meta, remove);
            list.appendChild(row);
        });
        fileList.appendChild(list);
        const totalLine = document.createElement('div');
        totalLine.className = checkFeedbackAttachments(attachedFiles).ok ? 'feedback-total' : 'feedback-total is-too-large';
        totalLine.textContent = i18n.t('feedbackTotalSize').replace('{size}', this._formatBytes(total));
        fileList.appendChild(totalLine);
        // The attachment list sits at the bottom of a form taller than its own
        // scroll box, so a dropped screenshot landed out of sight and the drag
        // read as having done nothing at all (#44). Bring the first new row
        // into view — `nearest` scrolls the form, never the page behind it.
        firstNewRow?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    const addFiles = async (files, source = 'file') => {
        const firstNew = attachedFiles.length;
        const incoming = Array.from(files || []).filter(Boolean);
        for (let index = 0; index < incoming.length; index++) {
            const original = incoming[index];
            const name = this._feedbackAttachmentName(original, attachedFiles, { source, index });
            // A full-screen PNG is a megabyte or two of mostly flat colour.
            // Shrunk here, where CPU is free, it reaches the endpoint as a
            // couple of hundred kilobytes and still reads perfectly.
            const payload = await shrinkScreenshot(original);
            const finalName = payload === original ? name : name.replace(/\.[A-Za-z0-9]{1,8}$/, '.jpg');
            const wrappedFile = new File([payload], finalName, { type: payload.type || 'application/octet-stream', lastModified: original.lastModified || Date.now() });
            attachedFiles.push({
                file: wrappedFile,
                previewUrl: wrappedFile.type.startsWith('image/') ? URL.createObjectURL(wrappedFile) : '',
            });
        }
        renderFiles({ highlightFrom: attachedFiles.length > firstNew ? firstNew : -1 });
    };
    const collectFeedback = () => ({
        contact: contact.control.value.trim(),
        category: category.control.value,
        summary: summary.control.value.trim(),
        details: details.control.value.trim(),
        expected: expected.control.value.trim(),
        appVersion: APP_VERSION,
        buildSha: BUILD_SHA,
        buildDate: BUILD_DATE,
        pageUrl: window.location.href,
        userAgent: navigator.userAgent,
        language: i18n.currentLang,
        // Set when the form was opened from Full Desktop's Feedback command:
        // the report is about that build, not about this page.
        reportedFrom: this._feedbackReportedFrom || '',
        createdAt: new Date().toISOString(),
        attachmentNames: attachedFiles.map(attachment => attachment.file.name),
    });
    // Which limit an attachment set broke, as a sentence. The endpoint checks
    // the same numbers, but hearing it here means hearing it before the
    // upload rather than after it.
    const attachmentProblem = () => {
        const check = checkFeedbackAttachments(attachedFiles);
        if (check.ok) return '';
        if (check.reason === 'count') return i18n.t('feedbackTooManyFiles').replace('{count}', String(FEEDBACK_MAX_ATTACHMENTS));
        if (check.reason === 'file') {
            return i18n.t('feedbackFileTooLarge')
                .replace('{name}', check.name || '')
                .replace('{size}', this._formatBytes(FEEDBACK_MAX_ATTACHMENT_BYTES));
        }
        if (check.reason === 'total') {
            return i18n.t('feedbackTotalTooLarge').replace('{size}', this._formatBytes(FEEDBACK_MAX_TOTAL_BYTES));
        }
        return i18n.t('feedbackFileTypeRejected').replace('{name}', check.name || '');
    };
    const ensureValid = () => {
        if (!form.reportValidity()) return false;
        const problem = attachmentProblem();
        if (problem) {
            setStatus('error', { text: problem });
            return false;
        }
        return true;
    };
    const saveBlob = (blob, filename) => {
        if (typeof this._downloadBlob === 'function') this._downloadBlob(blob, filename);
        else this._downloadFeedbackBlob(blob, filename);
    };
    // ── The way out of a failed send ───────────────────────────────────────
    // Reached only from the error state: Send is the path, and these exist so
    // that an endpoint that is down, or a build that was given none, cannot
    // cost the reporter what they already typed and attached.
    //
    // Screenshots go to Downloads as themselves, so they can be dropped
    // straight into the issue and show up inline. A zip cannot: GitHub renders
    // it as a link to something no reader will open, and the person reporting
    // the bug had to unpack their own screenshots to attach them anyway.
    const downloadScreenshots = async (feedback) => {
        const names = [];
        for (let index = 0; index < attachedFiles.length; index++) {
            const { file } = attachedFiles[index];
            saveBlob(file, file.name);
            names.push(file.name);
            // Browsers drop programmatic downloads fired in the same tick; a
            // short gap between them is what makes the second one arrive.
            if (index < attachedFiles.length - 1) {
                await new Promise(resolve => setTimeout(resolve, FEEDBACK_DOWNLOAD_GAP_MS));
            }
        }
        return { feedback, filename: '', screenshotNames: names };
    };
    const downloadPackage = async (feedback) => {
        const zipEntries = {
            'feedback.json': strToU8(`${JSON.stringify(feedback, null, 2)}\n`),
            'feedback.txt': strToU8(this._formatFeedbackIssueBody(feedback, true)),
        };
        const used = new Set(Object.keys(zipEntries).map(name => name.toLowerCase()));
        for (const attachment of attachedFiles) {
            const file = attachment.file;
            const path = `attachments/${this._uniqueFeedbackArchiveName(file.name, used)}`;
            zipEntries[path] = new Uint8Array(await file.arrayBuffer());
        }
        const zip = zipSync(zipEntries, { level: 6 });
        const filename = this._feedbackPackageFileName(feedback);
        saveBlob(new Blob([zip], { type: 'application/zip' }), filename);
        return { feedback, filename, screenshotNames: [] };
    };
    const downloadAttachments = async () => {
        if (!ensureValid()) return null;
        const feedback = collectFeedback();
        return this._feedbackDeliveryMode(attachedFiles) === 'images'
            ? await downloadScreenshots(feedback)
            : await downloadPackage(feedback);
    };
    // `fit`: cut a long body to what a GitHub link can carry. The failed-send
    // fallback opens the link it always has; the GitHub link under Send fits.
    const openIssue = (feedback, filename, screenshotNames = [], { fit = false } = {}) => {
        const subject = `[Unditas] ${feedback.summary || i18n.t('extraFeedback')}`;
        const body = this._formatFeedbackIssueBody(feedback, false, filename, screenshotNames);
        // What a cut keeps whole: the build details and the files to drag in,
        // which are at the end of the body, after everything typed.
        const buildAt = body.lastIndexOf('\nBuild:\n');
        const link = buildPrefilledIssueUrl(FEEDBACK_ISSUES_URL, {
            title: subject,
            body,
            labels: 'feedback',
        }, fit ? { maxLength: GITHUB_PREFILL_URL_MAX, keepEnd: buildAt >= 0 ? body.length - buildAt : 0 } : {});
        window.open(link.url, '_blank', 'noopener');
        return link;
    };
    // The link under Send. The downloads start (the first one in this very
    // tick) and the issue opens right after, still inside the click: a window
    // opened after the pauses between downloads is a pop-up to block.
    // The attachments go to Downloads as the fallback's Save does: screenshots
    // as themselves, anything else in one zip. The draft is kept: nothing is
    // filed until the reporter submits it on GitHub, and Send still works.
    const openOnGitHub = async () => {
        if (sent || !form.reportValidity()) return;
        const feedback = collectFeedback();
        const mode = this._feedbackDeliveryMode(attachedFiles);
        const downloads = mode === 'images' ? downloadScreenshots(feedback)
            : mode === 'package' ? downloadPackage(feedback)
                : null;
        const link = openIssue(
            feedback,
            mode === 'package' ? this._feedbackPackageFileName(feedback) : '',
            mode === 'images' ? attachedFiles.map(attachment => attachment.file.name) : [],
            { fit: true },
        );
        const lines = [i18n.t(downloads ? 'feedbackGithubOpenedFiles' : 'feedbackGithubOpened')];
        if (link.truncated) lines.push(i18n.t('feedbackGithubCut'));
        setStatus('info', { text: lines.join(' ') });
        await downloads;
    };

    // ── Sending ────────────────────────────────────────────────────────────
    const setStatus = (kind, { text = '', linkUrl = '', linkText = '', fallback = false } = {}) => {
        status.innerHTML = '';
        status.className = kind ? `feedback-status is-${kind}` : 'feedback-status';
        status.hidden = !kind;
        if (!kind) return;
        const line = document.createElement('p');
        line.className = 'feedback-status-text';
        line.textContent = text;
        status.appendChild(line);
        if (linkUrl) {
            const link = document.createElement('a');
            link.className = 'feedback-status-link';
            link.href = linkUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = linkText || linkUrl;
            status.appendChild(link);
        }
        if (fallback) status.appendChild(buildFallback());
    };
    // Only ever shown after a send has already failed. Everything here is a
    // way for the report not to be lost: keep the text, or file it by hand.
    const buildFallback = () => {
        const row = document.createElement('div');
        row.className = 'feedback-fallback';
        const hint = document.createElement('span');
        hint.textContent = i18n.t('feedbackFallbackIntro').replace('{email}', FEEDBACK_EMAIL);
        const saveButton = document.createElement('button');
        saveButton.type = 'button';
        saveButton.className = 'modal-btn modal-btn-cancel';
        saveButton.textContent = i18n.t('feedbackSaveReport');
        saveButton.addEventListener('click', () => {
            downloadAttachments().catch(err => console.error('Feedback download failed:', err));
        });
        const issueLink = document.createElement('button');
        issueLink.type = 'button';
        issueLink.className = 'modal-btn modal-btn-cancel';
        issueLink.textContent = i18n.t('feedbackOpenIssue');
        issueLink.addEventListener('click', () => openIssue(collectFeedback(), '', []));
        row.append(hint, saveButton, issueLink);
        return row;
    };
    const setBusy = (busy) => {
        sendButton.disabled = busy;
        clearButton.disabled = busy;
        fileButton.disabled = busy;
        pasteButton.disabled = busy;
        githubLink.disabled = busy;
        sendButton.textContent = busy ? i18n.t('feedbackSending') : i18n.t('feedbackSend');
        form.classList.toggle('is-sending', busy);
    };
    const markSent = (result) => {
        sent = true;
        this._feedbackDraft = null;
        attachedFiles.forEach(releasePreview);
        attachedFiles.length = 0;
        // The form stays on screen, filled in and frozen: the report is gone,
        // and a second press of a live Send button would only file it twice.
        [contact, category, summary, details, expected].forEach(field => { field.control.disabled = true; });
        fileButton.disabled = true;
        pasteButton.disabled = true;
        sendButton.hidden = true;
        clearButton.hidden = true;
        // Filed already: a second copy on GitHub is not what it offers.
        githubOption.hidden = true;
        minimizeButton.textContent = i18n.t('feedbackClose');
        minimizeButton.classList.add('modal-btn-confirm');
        setStatus('sent', {
            text: i18n.t('feedbackSentBody'),
            linkUrl: result?.issueUrl || '',
            linkText: result?.issueNumber ? `${i18n.t('feedbackSentLink')} #${result.issueNumber}` : i18n.t('feedbackSentLink'),
        });
        minimizeButton.focus();
    };
    const send = async () => {
        if (sent || !ensureValid()) return;
        setBusy(true);
        setStatus('sending', { text: i18n.t('feedbackSending') });
        try {
            const report = await buildFeedbackReport(collectFeedback(), attachedFiles);
            const result = await sendFeedbackReport({ endpoint: FEEDBACK_ENDPOINT, report });
            setBusy(false);
            markSent(result);
        } catch (error) {
            setBusy(false);
            console.error('Feedback send failed:', error);
            const kind = error instanceof FeedbackSendError ? error.kind : 'server';
            const translatedRefusal = FEEDBACK_REFUSAL_KEYS[error?.code];
            const text = kind === 'rejected' && translatedRefusal
                ? i18n.t(translatedRefusal)
                : i18n.t(FEEDBACK_ERROR_KEYS[kind] || 'feedbackErrorServer');
            // A refusal the endpoint had no code for still says something
            // concrete, even if it says it in English: better than "the report
            // could not be sent" and nothing else.
            const detail = kind === 'rejected' && !translatedRefusal && error?.detail ? ` ${error.detail}` : '';
            setStatus('error', { text: `${text}${detail}`, fallback: true });
        }
    };

    // ── Attachments in ─────────────────────────────────────────────────────
    // A clipboard entry is a file in `files` on most browsers and only in
    // `items` on some; a drop is always in `files`. Both are read the same way
    // so neither gesture depends on which one the browser filled in.
    const filesFromTransfer = (transfer) => {
        if (!transfer) return [];
        const direct = Array.from(transfer.files || []);
        if (direct.length) return direct;
        return Array.from(transfer.items || [])
            .filter(item => item.kind === 'file')
            .map(item => item.getAsFile())
            .filter(Boolean);
    };
    /**
     * Ctrl+V, wherever the caret happens to be.
     *
     * This used to be a `paste` listener on the drop zone alone, which meant
     * it fired only while that div held focus -- and the form opens with the
     * focus in the summary field, so the one gesture everybody tries first,
     * open the form and press Ctrl+V, reached a text input and did nothing
     * visible. The dialog is modal, so a paste anywhere in the document while
     * it is open was meant for it.
     *
     * A paste that carries no file is left entirely alone: pasting text into
     * a text field has to keep working.
     */
    const onDocumentPaste = (event) => {
        if (sent || !overlay.isConnected) return;
        const files = filesFromTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        addFiles(files, 'paste');
    };

    fileButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        addFiles(fileInput.files);
        fileInput.value = '';
    });
    pasteButton.addEventListener('click', async () => {
        try {
            const items = await navigator.clipboard.read();
            const files = [];
            for (const item of items) {
                const type = item.types.find(entry => entry.startsWith('image/'));
                if (!type) continue;
                const blob = await item.getType(type);
                files.push(new File([blob], `image.${type.split('/')[1] || 'png'}`, { type }));
            }
            if (!files.length) {
                setStatus('info', { text: i18n.t('feedbackPasteEmpty') });
                return;
            }
            setStatus('');
            addFiles(files, 'paste');
        } catch (error) {
            // Reading the clipboard is a permission, and a refused one is not
            // an error to apologise for: say what else works.
            console.warn('Clipboard read refused:', error);
            setStatus('info', { text: i18n.t('feedbackPasteDenied') });
        }
    });
    document.addEventListener('paste', onDocumentPaste, true);

    // stopPropagation, not just preventDefault: the app has its own drop
    // handler on `document` that loads whatever is dropped as a data file. A
    // screenshot dropped here therefore ALSO went to the parser, which failed
    // on it — an attachment that works, plus an error nobody asked for.
    //
    // The listeners sit on the whole dialog rather than on the drop zone: the
    // zone is a small target at the bottom of a scrolling form, and a
    // screenshot dropped two centimetres above it used to be loaded as data.
    modal.addEventListener('dragover', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!sent) pasteZone.classList.add('is-dragover');
    });
    modal.addEventListener('dragleave', (event) => {
        if (event.relatedTarget && modal.contains(event.relatedTarget)) return;
        pasteZone.classList.remove('is-dragover');
    });
    modal.addEventListener('drop', (event) => {
        event.preventDefault();
        event.stopPropagation();
        pasteZone.classList.remove('is-dragover');
        if (sent) return;
        addFiles(filesFromTransfer(event.dataTransfer));
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        send();
    });
    closeButton.addEventListener('click', finish);
    minimizeButton.addEventListener('click', finish);
    clearButton.addEventListener('click', clearForm);
    githubLink.addEventListener('click', () => {
        openOnGitHub().catch(err => console.error('Feedback download failed:', err));
    });
    renderFiles();

    requestAnimationFrame(() => overlay.classList.add('show'));
    setTimeout(() => summary.control.focus(), 100);
};

proto._createFeedbackField = function(labelKey, tagName, attributes = {}) {
    const wrap = document.createElement('label');
    wrap.className = 'feedback-field';
    const label = document.createElement('span');
    label.textContent = i18n.t(labelKey);
    const control = document.createElement(tagName);
    control.className = 'feedback-control';
    Object.entries(attributes).forEach(([key, value]) => {
        if (value === true) control.setAttribute(key, '');
        else if (value !== false && value != null) control.setAttribute(key, value);
    });
    wrap.append(label, control);
    return { wrap, control };
};

// What the reader of the issue is told to do with whatever landed in
// Downloads. Screenshots are named one by one: dropping them into the issue is
// what makes them show up in the report instead of as a link to an archive.
proto._formatFeedbackIssueBody = function(feedback, includeAttachmentList = false, packageFilename = '', screenshotNames = []) {
    const lines = [
        'Unditas feedback',
        '',
        `Category: ${feedback.category}`,
        `Contact: ${feedback.contact || 'not provided'}`,
        `Summary: ${feedback.summary}`,
        '',
        'Details:',
        feedback.details || '-',
        '',
        'Expected / useful context:',
        feedback.expected || '-',
        '',
        'Build:',
        `Version: ${feedback.appVersion}`,
        `Commit: ${feedback.buildSha}`,
        `Build date: ${feedback.buildDate || '-'}`,
        `URL: ${feedback.pageUrl}`,
        `User agent: ${feedback.userAgent}`,
    ];
    if (packageFilename) {
        lines.push('', `Attach the downloaded package to the GitHub issue if it is safe to share: ${packageFilename}`);
    } else if (screenshotNames.length) {
        lines.push('', 'Drag these downloaded screenshots into the GitHub issue if they are safe to share:',
            ...screenshotNames);
    }
    if (includeAttachmentList) {
        lines.push('', 'Attachments:', ...(feedback.attachmentNames.length ? feedback.attachmentNames : ['none']));
    }
    return `${lines.join('\n')}\n`;
};

/**
 * Which of the two ways the attachments reach Downloads.
 *
 * A report with nothing attached needs neither. A report whose attachments are
 * ALL images gets them saved as themselves: GitHub renders a dropped PNG
 * inline, where a zip is a link nobody opens, and the reporter had to unpack
 * their own screenshots to attach them anyway. One non-image — a .mat, a saved
 * view, a log — and the zip earns its place again: it keeps the whole set
 * together with feedback.json and feedback.txt beside it.
 */
proto._feedbackDeliveryMode = function(attachments) {
    const files = (attachments || []).map(attachment => attachment?.file).filter(Boolean);
    if (!files.length) return 'none';
    return files.every(file => String(file.type || '').startsWith('image/')) ? 'images' : 'package';
};

proto._formatBytes = function(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

proto._feedbackAttachmentName = function(file, attachments, options = {}) {
    const source = options.source || 'file';
    const original = String(file?.name || '').trim();
    const type = String(file?.type || '');
    const extensionFromType = type.includes('/') ? type.split('/').pop().replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') : '';
    const originalExtensionMatch = /\.([A-Za-z0-9]{1,8})$/.exec(original);
    const originalExtension = originalExtensionMatch ? originalExtensionMatch[1] : '';
    const extension = (originalExtension || extensionFromType || 'bin').toLowerCase();
    const isGenericClipboardImage = source === 'paste'
        && type.startsWith('image/')
        && (!original || /^image\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(original));

    const base = isGenericClipboardImage
        ? `screenshot-${this._nextFeedbackScreenshotNumber(attachments)}`
        : this._safeFeedbackFileName(original || `attachment-${(options.index || 0) + 1}`);

    const withExtension = /\.[A-Za-z0-9]{1,8}$/.test(base) ? base : `${base}.${extension}`;
    return this._uniqueFeedbackDisplayName(withExtension, attachments);
};

proto._nextFeedbackScreenshotNumber = function(attachments) {
    let highest = 0;
    for (const attachment of attachments || []) {
        const match = /^screenshot-(\d+)\./i.exec(attachment?.file?.name || '');
        if (match) highest = Math.max(highest, Number(match[1]) || 0);
    }
    return highest + 1;
};

proto._uniqueFeedbackDisplayName = function(filename, attachments) {
    const safe = this._safeFeedbackFileName(filename);
    const used = new Set((attachments || []).map(attachment => String(attachment?.file?.name || '').toLowerCase()));
    let candidate = safe;
    let index = 2;
    while (used.has(candidate.toLowerCase())) {
        const dot = safe.lastIndexOf('.');
        candidate = dot > 0
            ? `${safe.slice(0, dot)}-${index}${safe.slice(dot)}`
            : `${safe}-${index}`;
        index += 1;
    }
    return candidate;
};

proto._feedbackPackageFileName = function(feedback) {
    const stamp = feedback.createdAt.slice(0, 19).replace(/[T:]/g, '-');
    const summary = this._safeFeedbackFileName(feedback.summary || 'feedback').slice(0, 48) || 'feedback';
    return `timeseries-explorer-feedback-${stamp}-${summary}.zip`;
};

proto._safeFeedbackFileName = function(name) {
    return String(name || 'attachment')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '') || 'attachment';
};

proto._uniqueFeedbackArchiveName = function(filename, used) {
    const safe = this._safeFeedbackFileName(filename);
    let candidate = safe;
    let index = 2;
    while (used.has(`attachments/${candidate}`.toLowerCase())) {
        const dot = safe.lastIndexOf('.');
        candidate = dot > 0
            ? `${safe.slice(0, dot)}-${index}${safe.slice(dot)}`
            : `${safe}-${index}`;
        index += 1;
    }
    used.add(`attachments/${candidate}`.toLowerCase());
    return candidate;
};

proto._downloadFeedbackBlob = function(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

proto._downloadDesktopPackage = async function() {
    try {
        const response = await fetch(DESKTOP_MANIFEST_PATH, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Missing manifest: ${response.status}`);

        const manifest = await response.json();
        if (!manifest || typeof manifest !== 'object') throw new Error('Invalid desktop download manifest');

        let publishedAssets = null;
        if (manifest.releaseApiUrl) {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            try {
                const releaseResponse = await fetch(manifest.releaseApiUrl, {
                    cache: 'no-store',
                    headers: { Accept: 'application/vnd.github+json' },
                    signal: controller.signal,
                });
                if (releaseResponse.status === 404) {
                    publishedAssets = new Map();
                } else if (releaseResponse.ok) {
                    const release = await releaseResponse.json();
                    publishedAssets = new Map(
                        (Array.isArray(release?.assets) ? release.assets : [])
                            .filter(asset => asset?.name && asset?.browser_download_url)
                            .map(asset => [asset.name, asset.browser_download_url]),
                    );
                }
            } catch (_) {
                // Keep the manifest status when GitHub is offline or rate-limited.
            } finally {
                clearTimeout(timeout);
            }
        }

        this._showDesktopDownloadDialog(manifest, publishedAssets);
    } catch {
        Modal.alert(i18n.t('extraStandalone'), i18n.t('extraStandaloneUnavailableBody'), { icon: '📦' });
    }
};

proto._showDesktopDownloadDialog = function(manifest, publishedAssets = null) {
    const previousActive = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay desktop-download-overlay';

    const modal = document.createElement('div');
    modal.className = 'modal-dialog desktop-download-dialog';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'desktop-download-title');
    modal.setAttribute('aria-describedby', 'desktop-download-intro');

    const content = document.createElement('div');
    content.className = 'modal-content desktop-download-content';

    const header = document.createElement('header');
    header.className = 'desktop-download-header';
    const heading = document.createElement('div');
    heading.className = 'desktop-download-heading';
    const headingIcon = document.createElement('span');
    headingIcon.className = 'desktop-download-heading-icon';
    headingIcon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11m0 0 4-4m-4 4-4-4"/><path d="M5 18v2h14v-2"/></svg>';
    const headingCopy = document.createElement('div');
    headingCopy.className = 'desktop-download-heading-copy';
    const title = document.createElement('h2');
    title.id = 'desktop-download-title';
    title.textContent = i18n.t('desktopDownloadTitle');
    const version = document.createElement('span');
    version.className = 'desktop-download-version';
    version.textContent = `v${manifest.version || APP_VERSION}`;
    // Beside the version, because that is where the question it answers gets
    // asked: which build is this, and what went into it. It used to sit at the
    // foot of the dialog next to Close, where the eye reads it as decoration on
    // the button that ends the conversation.
    if (manifest.releaseUrl) {
        const releaseLink = document.createElement('a');
        releaseLink.className = 'desktop-download-release-link';
        releaseLink.href = manifest.releaseUrl;
        releaseLink.target = '_blank';
        releaseLink.rel = 'noopener noreferrer';
        releaseLink.textContent = i18n.t('desktopDownloadReleaseDetails');
        // The separator belongs to the link, not to the version: with no link
        // there is no dot left hanging after the number.
        const separator = document.createElement('span');
        separator.className = 'desktop-download-version-separator';
        separator.setAttribute('aria-hidden', 'true');
        separator.textContent = '·';
        version.append(separator, releaseLink);
    }
    headingCopy.append(title, version);
    heading.append(headingIcon, headingCopy);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'desktop-download-close';
    closeButton.title = i18n.t('helpClose');
    closeButton.setAttribute('aria-label', i18n.t('helpClose'));
    closeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    header.append(heading, closeButton);

    const intro = document.createElement('p');
    intro.id = 'desktop-download-intro';
    intro.className = 'desktop-download-intro';
    intro.textContent = i18n.t('desktopDownloadIntro');

    const availabilityNote = document.createElement('p');
    availabilityNote.className = 'desktop-download-intro desktop-download-availability-note';
    availabilityNote.innerHTML = i18n.t('desktopDownloadBetaNote');

    const legacyWindowsAssets = [
        {
            kind: 'installer',
            format: 'EXE',
            architecture: manifest.architecture || 'x64',
            fileName: manifest.fileName,
            url: manifest.downloadUrl || manifest.url,
        },
        {
            kind: 'portable',
            format: 'EXE',
            architecture: manifest.architecture || 'x64',
            fileName: manifest.portableFileName,
            url: manifest.portableUrl || manifest.zipUrl,
        },
    ];

    const defaults = {
        windows: {
            nameKey: 'desktopDownloadWindows',
            requirementKey: 'desktopDownloadWindowsRequirement',
            status: manifest.downloadUrl ? 'available' : 'coming-soon',
            assets: legacyWindowsAssets,
        },
        macos: {
            nameKey: 'desktopDownloadMacos',
            requirementKey: 'desktopDownloadMacosRequirement',
            status: 'coming-soon',
            assets: [
                { kind: 'installer', format: 'DMG', architecture: 'Apple silicon / Intel' },
                { kind: 'portable', format: 'ZIP', architecture: 'Apple silicon / Intel' },
            ],
        },
        linux: {
            nameKey: 'desktopDownloadLinux',
            requirementKey: 'desktopDownloadLinuxRequirement',
            status: 'coming-soon',
            assets: [
                { kind: 'installer', format: 'DEB', architecture: 'x86_64' },
                { kind: 'portable', format: 'AppImage', architecture: 'x86_64' },
            ],
        },
    };

    const cards = document.createElement('div');
    cards.className = 'desktop-download-grid';

    for (const platformId of ['windows', 'macos', 'linux']) {
        const fallback = defaults[platformId];
        const platform = manifest.platforms?.[platformId] || fallback;
        const assets = Array.isArray(platform.assets) && platform.assets.length ? platform.assets : fallback.assets;
        const assetStates = assets.map(asset => {
            const githubNormalizedName = asset.fileName?.replaceAll(' ', '.');
            const verifiedUrl = asset.fileName && publishedAssets instanceof Map
                ? publishedAssets.get(asset.fileName) || publishedAssets.get(githubNormalizedName)
                : null;
            const canTrustManifest = !(publishedAssets instanceof Map) && platform.status === 'available';
            return {
                ...asset,
                url: verifiedUrl || asset.url || '',
                available: Boolean((verifiedUrl || (canTrustManifest && asset.url)) && asset.fileName),
            };
        });
        const downloadable = assetStates.filter(asset => asset.available);
        const expectedDownloads = assetStates.filter(asset => asset.url && asset.fileName);
        const fullyReady = expectedDownloads.length > 0 && downloadable.length === expectedDownloads.length;
        const status = fullyReady
            ? 'available'
            : platform.status === 'coming-soon'
                ? 'coming-soon'
                : 'publishing';

        const card = document.createElement('section');
        card.className = `desktop-platform-card desktop-platform-${platformId} is-${status}`;
        card.setAttribute('aria-labelledby', `desktop-platform-${platformId}-title`);
        const cardTop = document.createElement('div');
        cardTop.className = 'desktop-platform-top';
        const logoWrap = document.createElement('span');
        logoWrap.className = 'desktop-platform-logo-wrap';
        const logo = document.createElement('img');
        logo.className = `desktop-platform-logo desktop-platform-logo-${platformId}`;
        logo.src = DESKTOP_PLATFORM_ICON_PATHS[platformId];
        logo.alt = '';
        logo.setAttribute('aria-hidden', 'true');
        logoWrap.appendChild(logo);

        const cardHeading = document.createElement('div');
        cardHeading.className = 'desktop-platform-heading';
        const cardTitle = document.createElement('h3');
        cardTitle.id = `desktop-platform-${platformId}-title`;
        cardTitle.textContent = i18n.t(fallback.nameKey);
        const requirement = document.createElement('p');
        requirement.textContent = platform.requirement || i18n.t(fallback.requirementKey);
        cardHeading.append(cardTitle, requirement);

        const statusBadge = document.createElement('span');
        statusBadge.className = `desktop-platform-status is-${status}`;
        statusBadge.textContent = i18n.t(
            status === 'available'
                ? 'desktopDownloadReady'
                : status === 'publishing'
                    ? 'desktopDownloadPublishing'
                    : 'desktopDownloadComingSoon',
        );
        cardTop.append(logoWrap, cardHeading, statusBadge);

        const actions = document.createElement('div');
        actions.className = 'desktop-download-actions';
        for (const asset of assetStates) {
            const label = i18n.t(asset.kind === 'portable' ? 'desktopDownloadPortable' : 'desktopDownloadInstaller');
            const control = document.createElement(asset.available ? 'a' : 'button');
            control.className = `desktop-download-action desktop-download-action-${asset.kind || 'installer'}`;
            if (asset.available) {
                control.href = asset.url;
                control.target = '_blank';
                control.rel = 'noopener noreferrer';
                control.download = asset.fileName;
                control.setAttribute('aria-label', `${label} ${cardTitle.textContent} ${asset.architecture || ''}`.trim());
            } else {
                control.type = 'button';
                control.disabled = true;
                control.title = i18n.t(status === 'publishing' ? 'desktopDownloadPublishingHint' : 'desktopDownloadUnavailableHint');
            }
            const actionLabel = document.createElement('strong');
            actionLabel.textContent = label;
            const actionMeta = document.createElement('span');
            actionMeta.textContent = [asset.format, asset.architecture].filter(Boolean).join(' · ');
            control.append(actionLabel, actionMeta);
            actions.appendChild(control);
        }
        card.append(cardTop, actions);
        cards.appendChild(card);
    }

    const footer = document.createElement('footer');
    footer.className = 'desktop-download-footer';
    const notes = document.createElement('div');
    notes.className = 'desktop-download-notes';
    const unsignedNote = document.createElement('div');
    unsignedNote.className = 'desktop-download-unsigned-note';
    const unsignedIntro = document.createElement('p');
    unsignedIntro.className = 'desktop-download-unsigned-intro';
    unsignedIntro.textContent = i18n.t('desktopDownloadUnsignedNote');
    const unsignedList = document.createElement('ul');
    unsignedList.className = 'desktop-download-unsigned-list';
    for (const key of ['desktopDownloadUnsignedWindows', 'desktopDownloadUnsignedMacos', 'desktopDownloadUnsignedLinux']) {
        const item = document.createElement('li');
        item.innerHTML = i18n.t(key);
        unsignedList.appendChild(item);
    }
    unsignedNote.append(unsignedIntro, unsignedList);
    notes.append(unsignedNote);

    const footerActions = document.createElement('div');
    footerActions.className = 'desktop-download-footer-actions';
    // Release details moved up beside the version. The foot is left with the
    // one thing that belongs there.
    const footerClose = document.createElement('button');
    footerClose.type = 'button';
    footerClose.className = 'modal-btn modal-btn-confirm desktop-download-footer-close';
    footerClose.textContent = i18n.t('helpClose');
    footerActions.appendChild(footerClose);
    footer.append(notes, footerActions);

    content.append(header, availabilityNote, intro, cards, footer);
    modal.appendChild(content);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    let settled = false;
    const finish = () => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', keyHandler);
        Modal.close(overlay, previousActive);
    };
    const keyHandler = event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            finish();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...modal.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
            .filter(element => element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };
    closeButton.addEventListener('click', finish);
    footerClose.addEventListener('click', finish);
    overlay.addEventListener('click', event => {
        if (event.target === overlay) finish();
    });
    document.addEventListener('keydown', keyHandler);
    requestAnimationFrame(() => overlay.classList.add('show'));
    setTimeout(() => closeButton.focus(), 100);
};

/**
 * Whether opening an example asks first, and why: a project example replaces
 * the workspace; a single-file one clears the plots where there are no tabs
 * to open it in. null: it asks nothing.
 */
proto._exampleConfirmKey = function(exampleId) {
    const ex = EXAMPLES.find(entry => entry.id === exampleId);
    if (!ex) return null;
    const isProjectExample = !!ex.projectPath;
    const useNewTab = !isProjectExample && this._tabsEnabled?.()
        && (this.plotManager.hasAnyTraces() || !!this._griddedMapHoldsTab?.());
    const needsConfirm = isProjectExample
        ? (this.files.size > 0 || this.plotManager.hasAnyTraces())
        : (!useNewTab && this.plotManager.hasAnyTraces());
    if (!needsConfirm) return null;
    return isProjectExample ? 'loadProjectExampleWarning' : 'loadExampleWarning';
};

/**
 * `confirmed`: whoever asked has asked the user already (the assistant asks in
 * its own dialog, which names it): the app does not ask a second time.
 */
proto.loadExample = async function(exampleId = 'pendulum', { confirmed = false } = {}) {
    if (this._exampleLoading) return;
    const ex = EXAMPLES.find(e => e.id === exampleId);
    if (!ex) throw new Error(`Unknown example: ${exampleId}`);

    // A project example restores a whole saved session, which REPLACES the
    // workspace — every file, every plot and every tab — so it still asks
    // first, and says so plainly.
    //
    // A single-file example asks nothing any more: it opens in a NEW TAB,
    // named after the example, and the work on screen stays where it is. It
    // used to clear the plots of the one workspace there was and warn about
    // it; with tabs there is nothing to clear and nothing to warn about.
    const isProjectExample = !!ex.projectPath;
    const useNewTab = !isProjectExample && this._tabsEnabled?.()
        && (this.plotManager.hasAnyTraces() || !!this._griddedMapHoldsTab?.());
    const confirmKey = this._exampleConfirmKey(exampleId);
    if (confirmKey && !confirmed) {
        const ok = await Modal.confirm(i18n.t(confirmKey), { icon: '🎓' });
        if (!ok) return;
    }

    const token = this._setExampleLoading(true, i18n.t(ex.nameKey));
    const isCancelled = () => !token || token.cancelled || this._exampleLoadToken !== token;

    try {
        await this._waitForExampleCancelWindow(token);
        if (isCancelled()) return;

        if (ex.projectPath) {
            this._commitExampleLoad(token);
            await this._loadProjectExample(ex, { replaceConfirmed: true, silent: true, preserveTheme: true });
            return;
        }

        // One file under public/, opened the way a drop on the window is: the
        // reader, the map and the variable tree are the ones a file of that
        // kind always gets, so there is no layout of panels to build here.
        if (ex.filePath) {
            if (useNewTab) {
                await this.addTab();
                const tabs = this._ensureTabsState();
                this.renameTab(tabs.activeIndex, i18n.t(ex.nameKey));
                if (isCancelled()) return;
            }
            this._commitExampleLoad(token);
            await this._loadFileExample(ex);
            return;
        }

        await this._ensureExampleData(ex);
        if (isCancelled()) return;

        const b64 = ex.getDataB64();
        if (b64 == null) return;

        // Decode embedded base64 data — works with file:// and http:// alike
        const binary = atob(b64);
        const buffer = new ArrayBuffer(binary.length);
        const view   = new Uint8Array(buffer);
        for (let i = 0; i < binary.length; i++) view[i] = binary.charCodeAt(i);

        const contentHash = await this._hashBuffer(buffer);
        const data   = await this.parser.parse(buffer);
        await this._yieldToBrowser();
        if (isCancelled()) return;

        this._commitExampleLoad(token);
        const baseName   = ex.baseName;
        const existingId = [...this.files.entries()].find(([,e]) => e.name === baseName)?.[0];
        let fileId = existingId;
        if (!fileId) {
            fileId = `f${this._nextFileId++}`;
            const transform = this._defaultFileTransform();
            this.files.set(fileId, { file: null, buffer, contentHash, name: baseName, extension: '.mat', transform });
            this.plotManager.addFile(fileId, baseName, data, transform);
        } else {
            this.files.get(fileId).buffer = buffer;
            this.files.get(fileId).contentHash = contentHash;
            this._reapplyDerivedVariables(fileId, data);
            this._reapplyDataToolVariables?.(fileId, data);
            this.plotManager.updateFileData(fileId, data);
        }
        this.plotManager.setActiveFile(fileId);

        const grid = ex.grid || { rows: 2, cols: 2 };

        // A tab of its own, named after the example: the panels on screen are
        // the user's work, and an example is not a reason to take them away.
        // (The file itself is the app's, not the tab's, so it is in the
        // sidebar of both.)
        if (useNewTab) {
            await this.addTab();
            const tabs = this._ensureTabsState();
            this.renameTab(tabs.activeIndex, i18n.t(ex.nameKey));
            if (isCancelled()) return;
        }

        // Clear plots and build the example layout grid
        this.plotManager.clearAll();
        this.layoutManager.resetToGrid(grid.rows, grid.cols);

        // Wait for panels to mount
        await new Promise(r => setTimeout(r, 50));
        if (isCancelled()) return;

        // Collect panel IDs in DOM order: TL, TR, BL, BR for 2×2 examples,
        // or panelId for single-panel examples.
        const panels = [...document.querySelectorAll('.layout-panel')].map(el => el.dataset.id);
        if (panels.length < grid.rows * grid.cols) return;
        const [tlId, trId, blId, brId] = panels;

        // Set state directly — no addTrace, avoids async race conditions
        ex.applyLayout(this.plotManager, fileId, { panelId: panels[0], panels, tlId, trId, blId, brId });

        document.getElementById('drop-zone').classList.remove('active');
        this._updateTopBar();
        this._renderFilesList();
        this._updateActionButtons();
        this._clearVariableSelection();
        this.renderVariablesTree(data.tree);
    } finally {
        if (this._exampleLoadToken === token) this._setExampleLoading(false);
    }
};

proto._loadProjectExample = async function(example, options = {}) {
    const response = await fetch(example.projectPath, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Cannot load example project: ${response.status}`);
    const bytes = await response.arrayBuffer();
    const name = example.projectFileName || example.projectPath.split('/').pop() || `${example.id}.zip`;
    const file = new File([bytes], name, { type: 'application/zip' });
    return this.loadSessionOrProjectFile(file, options);
};

/**
 * An example that is a single file shipped under public/ — a netCDF, a result
 * file — opened through the same path a dropped file takes, so it is read,
 * sniffed and presented exactly as the user's own copy of it would be.
 */
proto._loadFileExample = async function(example) {
    const response = await fetch(example.filePath, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Cannot load example file: ${response.status}`);
    const bytes = await response.arrayBuffer();
    const name = example.fileName || example.filePath.split('/').pop() || `${example.id}.nc`;
    return this.loadFile(new File([bytes], name));
};

proto._setExampleLoading = function(loading, exampleName = '') {
    this._exampleLoading = loading;
    const btn = document.getElementById('load-example-btn');
    const welcomeBtn = document.getElementById('welcome-examples-btn');
    const message = i18n.t('loadingExample').replace('{name}', exampleName);

    if (loading) {
        const token = { cancelled: false };
        this._exampleLoadToken = token;
        if (btn) btn.disabled = true;
        if (welcomeBtn) welcomeBtn.disabled = true;
        this._setDropZoneStatus(true, message);
        this._showExampleLoadingOverlay(message, token);
        return token;
    }

    if (this._exampleLoadToken) this._exampleLoadToken.cancelled = true;
    this._exampleLoadToken = null;
    if (btn) btn.disabled = false;
    if (welcomeBtn) welcomeBtn.disabled = false;
    this._setDropZoneStatus(false);
    this._hideExampleLoadingOverlay();
    return null;
};

proto._showExampleLoadingOverlay = function(message, token) {
    this._hideExampleLoadingOverlay();

    const overlay = document.createElement('div');
    overlay.id = 'example-loading-overlay';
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
    title.textContent = message;

    // A visible way out, like the file-loading overlay: "Press Esc" means
    // nothing on a phone, and on a desktop it is a footnote to the button.
    const cancel = this._buildOverlayCancelButton(() => {
        if (this._exampleLoadToken !== token || token.committed) return;
        token.cancelled = true;
        this._setExampleLoading(false);
    });
    cancel.id = 'example-loading-cancel';
    const hint = document.createElement('div');
    hint.className = 'example-loading-hint overlay-escape-hint';
    hint.textContent = i18n.t('loadingFilesCancelHint');

    dialog.append(spinner, title, cancel, hint);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    this._exampleLoadingEscHandler = (e) => {
        if (e.key !== 'Escape' || this._exampleLoadToken !== token) return;
        if (token.committed) return;
        e.preventDefault();
        e.stopPropagation();
        cancel.click();
    };
    document.addEventListener('keydown', this._exampleLoadingEscHandler, true);
    requestAnimationFrame(() => overlay.classList.add('show'));
    overlay.tabIndex = -1;
    overlay.focus({ preventScroll: true });
};

// Past this point the example is being applied and cannot be undone, so the
// Cancel button and its hint go rather than offering a cancel that is ignored.
proto._commitExampleLoad = function(token) {
    token.committed = true;
    const overlay = document.getElementById('example-loading-overlay');
    overlay?.querySelector('#example-loading-cancel')?.remove();
    overlay?.querySelector('.overlay-escape-hint')?.remove();
};

proto._hideExampleLoadingOverlay = function() {
    if (this._exampleLoadingEscHandler) {
        document.removeEventListener('keydown', this._exampleLoadingEscHandler, true);
        this._exampleLoadingEscHandler = null;
    }

    const overlay = document.getElementById('example-loading-overlay');
    if (!overlay) return;
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 220);
};

proto._waitForExampleCancelWindow = function(token, ms = 450) {
    return new Promise(resolve => {
        const started = performance.now();
        const tick = () => {
            if (!token || token.cancelled || this._exampleLoadToken !== token) {
                resolve();
                return;
            }
            if (performance.now() - started >= ms) {
                resolve();
                return;
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
};

proto._yieldToBrowser = function() {
    return new Promise(resolve => setTimeout(resolve, 0));
};

proto._setDropZoneStatus = function(show, message = '') {
    const status = document.getElementById('drop-zone-status');
    if (!status) return;
    status.hidden = !show;
    status.textContent = show ? message : '';
};

proto._ensureExampleData = async function(example) {
    if (example.getDataB64() != null || !example.script) return;
    await this._loadScriptOnce(example.script);
};

proto._loadScriptOnce = function(src) {
    if (this._loadedScripts.has(src)) return Promise.resolve();
    if ([...document.scripts].some(s => s.getAttribute('src') === src)) {
        this._loadedScripts.add(src);
        return;
    }
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => {
            this._loadedScripts.add(src);
            resolve();
        };
        script.onerror = () => reject(new Error(`Cannot load script: ${src}`));
        document.head.appendChild(script);
    });
};

// ─── Animated guide ────────────────────────────────────────────

proto._guideIsOffered = function() {
    return !DEMO_MODE && guideIsAvailable() && !this._compactIsActive?.();
};

/**
 * Open the animated guide, on one demo when its id is given ('csv-parsing',
 * 'fft', 'temporal-profile', 'modelica', 'pypsa': see src/ui/guide-chapters.js).
 */
proto.openGuide = function(chapterId) {
    if (!this._guideIsOffered()) return;
    if (!this._guide) this._guide = createGuide(this);
    try {
        globalThis.localStorage?.setItem(GUIDE_SEEN_KEY, '1');
    } catch (_) { /* the dot comes back next visit */ }
    this._syncGuideNewMark();
    this._guide.open(chapterId);
};

// The guide sits in the menu, behind a button that says nothing about it. Until
// it has been opened once, a small dot on that button (and on the entry) says
// there is something new to see there.
proto._syncGuideNewMark = function() {
    let seen = true;
    if (this._guideIsOffered()) {
        try {
            seen = globalThis.localStorage?.getItem(GUIDE_SEEN_KEY) === '1';
        } catch (_) { seen = true; }
    }
    document.documentElement.classList.toggle('guide-new', !seen);
    this._syncWelcomeGuideButton();
};

// The welcome screen's Animated guide button: shown where the guide is
// offered (not on the phone layout, nor inside the guide's own frame).
proto._syncWelcomeGuideButton = function() {
    // Its neighbour, Create data, is wired here too: once.
    const create = document.getElementById('welcome-create-btn');
    if (create && !create.dataset.wired) {
        create.dataset.wired = '1';
        create.addEventListener('click', () => this.openCreateData());
    }
    const btn = document.getElementById('welcome-guide-btn');
    if (!btn) return;
    btn.hidden = !this._guideIsOffered();
    if (!btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', () => this.openGuide());
    }
};

proto.showHelp = function() {
    const existingHelp = document.querySelector('.help-backdrop');
    if (existingHelp) {
        const existingClose = existingHelp.querySelector('.help-modal-close');
        if (existingClose) existingClose.click();
        else existingHelp.remove();
    }
    const previouslyFocused = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'help-backdrop';

    const modal = document.createElement('div');
    modal.className = 'help-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'help-modal-title');

    const header = document.createElement('div');
    header.className = 'help-modal-header';
    const heading = document.createElement('div');
    heading.className = 'help-modal-heading';
    const headingIcon = document.createElement('span');
    headingIcon.className = 'help-modal-heading-icon';
    headingIcon.innerHTML = helpIcon('compass', 'help-modal-heading-svg');
    const title = document.createElement('h2');
    title.id = 'help-modal-title';
    title.textContent = i18n.t('helpTitle');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'help-modal-close';
    closeBtn.title = i18n.t('helpClose');
    closeBtn.setAttribute('aria-label', i18n.t('helpClose'));
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    heading.append(headingIcon, title);
    header.append(heading);
    if (this._guideIsOffered()) {
        const guideBtn = document.createElement('button');
        guideBtn.type = 'button';
        guideBtn.className = 'help-guide-link';
        guideBtn.title = i18n.t('extraGuideTooltip');
        guideBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg><span></span>';
        guideBtn.querySelector('span').textContent = i18n.t('extraGuide');
        guideBtn.addEventListener('click', () => {
            closeBtn.click();
            this.openGuide();
        });
        header.append(guideBtn);
    }
    header.append(closeBtn);

    const main = document.createElement('div');
    main.className = 'help-modal-main';

    const sidebar = document.createElement('nav');
    sidebar.className = 'help-topic-sidebar';
    sidebar.setAttribute('aria-label', i18n.t('helpTitle'));
    sidebar.setAttribute('role', 'tablist');

    const body = document.createElement('div');
    body.className = 'help-modal-body';

    const tabs = [];
    const panels = [];
    const selectTopic = (index, focus = false) => {
        tabs.forEach((tab, tabIndex) => {
            const selected = tabIndex === index;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            panels[tabIndex].hidden = !selected;
        });
        if (focus) tabs[index]?.focus();
        body.scrollTop = 0;
    };

    HELP_TOPICS.forEach((topic, index) => {
        const sectionId = `help-section-${topic.section}`;
        const tabId = `help-topic-${topic.section}`;
        const label = i18n.t(`helpSec${topic.section}Title`);
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.id = tabId;
        tab.className = 'help-topic-button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', sectionId);
        tab.style.setProperty('--help-topic-color', topic.color);
        tab.innerHTML = `<span class="help-topic-icon">${helpIcon(topic.icon)}</span><span class="help-topic-label"></span>`;
        tab.querySelector('.help-topic-label').textContent = label;
        tab.addEventListener('click', () => selectTopic(index));
        tab.addEventListener('keydown', event => {
            let next = null;
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % HELP_TOPICS.length;
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + HELP_TOPICS.length) % HELP_TOPICS.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = HELP_TOPICS.length - 1;
            if (next == null) return;
            event.preventDefault();
            selectTopic(next, true);
            tabs[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });

        const sec = document.createElement('section');
        sec.id = sectionId;
        sec.className = 'help-section';
        sec.setAttribute('role', 'tabpanel');
        sec.setAttribute('aria-labelledby', tabId);
        sec.tabIndex = 0;
        sec.style.setProperty('--help-topic-color', topic.color);
        const sectionHeading = document.createElement('div');
        sectionHeading.className = 'help-section-heading';
        const sectionIcon = document.createElement('span');
        sectionIcon.className = 'help-section-icon';
        sectionIcon.innerHTML = helpIcon(topic.icon);
        const h3 = document.createElement('h3');
        h3.textContent = label;
        sectionHeading.append(sectionIcon, h3);
        const content = document.createElement('div');
        content.className = 'help-section-content';
        content.innerHTML = i18n.t(`helpSec${topic.section}Body`);
        // The help describes the full layout: drag and drop, panel toolbars.
        // On the phone layout the first topic opens with how that one works.
        if (index === 0 && this._compactIsActive?.()) content.prepend(this._compactHelpBox());
        sec.append(sectionHeading, content);
        sidebar.appendChild(tab);
        body.appendChild(sec);
        tabs.push(tab);
        panels.push(sec);
    });

    main.append(sidebar, body);
    modal.append(header, main);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    selectTopic(0);

    const close = () => {
        document.removeEventListener('keydown', onDocumentKeydown);
        backdrop.remove();
        previouslyFocused?.focus?.();
    };
    const onDocumentKeydown = event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...modal.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
            .filter(element => !element.hidden && element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };
    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    document.addEventListener('keydown', onDocumentKeydown);
    requestAnimationFrame(() => tabs[0]?.focus());
};

// ─── Drag-and-drop file loading ────────────────────────────────

proto.showSupportedFormats = function() {
    Modal.alert(i18n.t('supportedFormatsTitle'), i18n.t('supportedFormatsBody'), {
        iconHtml: `<svg class="supported-formats-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2"></rect>
            <path d="M3.5 9.5h17M9 4.5v15M15 4.5v15M3.5 14.5h17"></path>
        </svg>`,
        html: true,
        className: 'modal-dialog-supported-formats',
    });
};

proto.initDragAndDrop = function() {
    const dropZone = document.getElementById('drop-zone');
    let dragDepth = 0;
    let wasInitiallyVisible = dropZone.classList.contains('active');
    const containsFiles = event => Array.from(event.dataTransfer?.types || []).includes('Files');
    const hideDropTarget = () => {
        dragDepth = 0;
        dropZone.classList.remove('dragging', 'subsequent-drop', 'initial-file-drop');
        if (!wasInitiallyVisible) dropZone.classList.remove('active');
    };

    // The initial drop zone is hidden after the first load, so file drops must
    // be captured at document level to keep working while plots are visible.
    document.addEventListener('dragenter', (e) => {
        if (!containsFiles(e)) return;
        e.preventDefault();
        if (dragDepth === 0) wasInitiallyVisible = dropZone.classList.contains('active');
        dragDepth++;
        dropZone.classList.add('subsequent-drop');
        dropZone.classList.toggle('initial-file-drop', !this.files?.size);
        dropZone.classList.add('active', 'dragging');
    });
    document.addEventListener('dragover', (e) => {
        if (!containsFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    document.addEventListener('dragleave', (e) => {
        if (dragDepth === 0) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) hideDropTarget();
    });
    window.addEventListener('blur', hideDropTarget);
    document.addEventListener('drop', async (e) => {
        if (!containsFiles(e)) return;
        e.preventDefault();
        hideDropTarget();
        const files = await this._getDroppedResultFiles(e.dataTransfer);
        if (!files.length) { alert(i18n.t('invalidFile')); return; }
        await this.loadFiles(files);
    });
};

// ─── Top bar collapse ──────────────────────────────────────────

// The same pill the sidebar has, on the top bar's lower edge. It is the only
// control that brings the bar back, so it has to stay in the window either way.
proto.toggleTopBar = function() {
    const topBar = document.querySelector('.top-bar');
    if (!topBar) return;
    topBar.classList.toggle('hidden');
    this._syncTopBarEdgeToggle();
    setTimeout(() => this.plotManager.resizeAll(), 320);
};

proto._syncTopBarEdgeToggle = function() {
    if (!this._topBarEdgeToggle) return;
    const topBar = document.querySelector('.top-bar');
    const hidden = !!topBar?.classList.contains('hidden');
    // Collapsed controls must not be reachable by Tab.
    topBar?.toggleAttribute('inert', hidden);
    syncEdgeToggle(this._topBarEdgeToggle, hidden);
};

proto.initTopBarToggle = function() {
    const topBar = document.querySelector('.top-bar');
    if (!topBar) return;
    initTopBarScroll(topBar.querySelector('.top-bar-right'));
    this._topBarEdgeToggle = createEdgeToggle({
        side: 'top',
        collapsed: topBar.classList.contains('hidden'),
        hideKey: 'edgeHideTopBar',
        showKey: 'edgeShowTopBar',
        onToggle: () => this.toggleTopBar(),
    });
    topBar.insertAdjacentElement('afterend', this._topBarEdgeToggle);
    // A menu of the bar that opens over the pill covers it; one that opens
    // elsewhere leaves it whole.
    const sync = () => requestAnimationFrame(() => this._syncTopBarPillUnderMenu());
    new MutationObserver(sync).observe(topBar, { subtree: true, attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
    window.addEventListener('resize', sync);
};

proto._syncTopBarPillUnderMenu = function() {
    const rail = this._topBarEdgeToggle;
    const pill = rail?.querySelector('.edge-toggle') || rail;
    const topBar = document.querySelector('.top-bar');
    if (!rail || !pill || !topBar) return;
    const p = pill.getBoundingClientRect();
    const covered = [...topBar.querySelectorAll('.example-menu')].some((menu) => {
        if (menu.hidden || !menu.getClientRects().length) return false;
        const m = menu.getBoundingClientRect();
        return m.left < p.right + 4 && m.right > p.left - 4 && m.top < p.bottom + 4 && m.bottom > p.top - 4;
    });
    rail.classList.toggle('is-under-menu', covered);
};

// ─── Sidebar resize ────────────────────────────────────────────

// One place to put the sidebar away, so the top-bar button and the control on
// the sidebar's own edge can never disagree about which way it went.
proto.toggleSidebar = function() {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    sidebar.classList.toggle('hidden');
    this._syncSidebarEdgeToggle();
    // After the width transition, not during it: Plotly measures the container.
    setTimeout(() => this.plotManager.resizeAll(), 320);
};

proto._syncSidebarEdgeToggle = function() {
    if (!this._sidebarEdgeToggle) return;
    syncEdgeToggle(this._sidebarEdgeToggle, document.getElementById('sidebar')?.classList.contains('hidden'));
};

/**
 * The sidebar's width in px, within what a drag of its edge allows
 * (200–600). Returns the width it got.
 */
proto.setSidebarWidth = function(width) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return null;
    const w = Math.round(Math.max(200, Math.min(600, Number(width))));
    sidebar.style.width = `${w}px`;
    this._updateSidebarResizeProxy?.();
    setTimeout(() => this.plotManager.resizeAll(), 50);
    return w;
};

proto.initSidebarResize = function() {
    const sidebar = document.getElementById('sidebar');
    const handle  = document.querySelector('.sidebar-resize-handle');
    // A zero-width rail between the sidebar and the content area: the pill
    // hangs off it, centred on the border, without moving either panel.
    this._sidebarEdgeToggle = createEdgeToggle({
        side: 'left',
        collapsed: sidebar.classList.contains('hidden'),
        hideKey: 'edgeHideSidebar',
        showKey: 'edgeShowSidebar',
        onToggle: () => this.toggleSidebar(),
    });
    sidebar.insertAdjacentElement('afterend', this._sidebarEdgeToggle);
    const proxy = document.createElement('div');
    proxy.className = 'sidebar-resize-proxy';
    document.body.appendChild(proxy);
    let isResizing = false, startX = 0, startWidth = 0;

    const updateProxy = () => {
        const rect = sidebar.getBoundingClientRect();
        const hidden = sidebar.classList.contains('hidden') || rect.width < 2;
        proxy.style.display = hidden ? 'none' : '';
        // Keep the resize target fully outside the scrollable sidebar. Firefox
        // reports native scrollbar presses as pointer events on the sidebar,
        // so any inside-edge hit target can steal scrollbar interaction.
        proxy.style.left = `${rect.right}px`;
        proxy.style.top = `${rect.top}px`;
        proxy.style.height = `${rect.height}px`;
    };

    const startResize = (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        isResizing = true; startX = e.clientX; startWidth = sidebar.offsetWidth;
        handle.classList.add('resizing');
        proxy.classList.add('resizing');
        sidebar.classList.add('resizing');
        document.body.style.cursor = 'ew-resize';
        document.body.style.userSelect = 'none';
        proxy.setPointerCapture?.(e.pointerId);
        e.preventDefault();
    };

    handle.addEventListener('pointerdown', startResize);
    proxy.addEventListener('pointerdown', startResize);
    this._updateSidebarResizeProxy = updateProxy;

    document.addEventListener('pointermove', (e) => {
        if (!isResizing) return;
        const w = Math.max(200, Math.min(600, startWidth + e.clientX - startX));
        sidebar.style.width = w + 'px';
        updateProxy();
    });

    document.addEventListener('pointerup', (e) => {
        if (!isResizing) return;
        isResizing = false;
        handle.classList.remove('resizing');
        proxy.classList.remove('resizing');
        sidebar.classList.remove('resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        proxy.releasePointerCapture?.(e.pointerId);
        updateProxy();
    });

    window.addEventListener('resize', updateProxy);
    new ResizeObserver(updateProxy).observe(sidebar);
    updateProxy();
};

// ─── Variables tree ────────────────────────────────────────────

// ─── Derived variables ─────────────────────────────────────────

}
