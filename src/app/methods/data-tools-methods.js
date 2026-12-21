import i18n from '../../i18n/index.js';
import { formChecked, formFileId, formRadio, formValue, withDataToolForm } from './data-tool-form.js';
import { renameFormulaReference, variableNameProblem } from './derived-methods.js';
import { emphasize, emphasizeList, emphasizedToPlain, setEmphasizedText } from '../../ui/emphasis.js';
import WorkerPool, { canUseWorkers, spawnWorker } from '../../core/worker-pool.js';
import {
    applyFilter,
    boundValue,
    computeDerivative,
    computeDetrend,
    computeIntegral,
    computeMovingAverage,
    detectOutlierIndexes,
    fillMissingValues,
    interpolateOutliers,
    replaceOutliersWithNaN,
    runDataToolPipeline,
} from '../../compute/kernels/index.js';
import * as kernelShared from '../../compute/kernels/shared.js';
import { normalizeManualOps } from '../../compute/kernels/outliers.js';
import {
    INTERPOLATE_MAX_GAP_UNLIMITED,
    missingRuns,
    normalizeInterpolateMaxGap,
    normalizeInterpolateParams,
    normalizeInterpolateWindow,
    summariseMissing,
} from '../../compute/kernels/interpolate.js';
import { detectSamplingGaps } from '../../utils/sampling-gaps.js';
import {
    DETREND_METHODS,
    normalizeDetrendOrder,
    normalizeDetrendParams,
    normalizeDetrendWindow,
} from '../../compute/kernels/detrend.js';
import {
    FILTER_INIT_MODES, FILTER_MODES, normalizeFilterAdvance, normalizeFilterRestartGap,
    normalizeSos, resolveFilterAdvance,
} from '../../compute/kernels/iir.js';
import { normalizeFilterDesign } from '../../compute/kernels/filter-design.js';
import { computeInterarrival, normalizeInterarrivalParams } from '../../compute/kernels/interarrival.js';
import { FILTER_DESIGN_FIELD_IDS, formatCoefficientBox } from './filter-methods.js';
import { XCORR_FIELD_IDS } from './xcorr-methods.js';
import { COLLAPSE_FIELD_IDS } from './collapse-methods.js';
// Seconds → "22 min" / "1 h 20 min" / "2 d 5 h". Already the FFT's ladder, so
// the two features spell a duration the same way.
import { formatNaturalDuration } from '../../utils/fft.js';

// Tools whose result is a VARIABLE of the current file: same length, same time
// axis, so it can be stored next to its source and edited in place.
const DATA_TOOLS = new Set([
    'removeOutliers', 'derivative', 'integrate', 'movingAverage',
    'interpolate', 'detrend', 'filter', 'interarrival',
]);
// Tools whose result is a FILE. Resampling moves the samples onto a new time
// axis, and a file owns exactly one of those, so the result cannot live inside
// the source file — see resample-methods.js. These are selectable in the picker
// and share the form, but never enter the definition registry, the
// transformations table, the editing state or the preview.
const FILE_DATA_TOOLS = new Set(['resample', 'xcorr', 'collapse']);
// The resample source picker's "every variable" entry. Deliberately not a legal
// variable name, so it can never collide with a real one.
export const RESAMPLE_ALL_VARIABLES = '__all_variables__';
// The reserved slot the dashed draft preview occupies in data.variables. Every
// consumer of the variable map skips entries flagged `previewOnly`.
export const DATA_TOOL_PREVIEW_NAME = '__dataToolPreview__';
const OUTLIER_METHODS = new Set(['spike', 'bounds', 'iqr', 'manual']);
// What a lazy file offers (see _isDataToolAvailableForData).
// Every tool: the ones over one variable as SQL or in the chunked executor, and
// the file tools as lazy datasets of their own (lazy-dataset-methods.js).
// Every tool the picker offers is in here, and scripts/test-lazy-tool-coverage.mjs
// fails if one is added that is not — which is why nothing in the panel greys a
// tool out or says a tool is unavailable on a lazy file.
const LAZY_DATA_TOOLS = new Set([
    'removeOutliers', 'derivative', 'integrate', 'movingAverage', 'interpolate', 'detrend', 'filter',
    'interarrival', 'resample', 'xcorr', 'collapse',
]);
const OUTLIER_REPLACEMENTS = new Set(['nan', 'interpolate']);
const DERIVATIVE_METHODS = new Set(['centered', 'forward', 'backward', 'difference']);
const INTEGRAL_METHODS = kernelShared.CUMULATIVE_INTEGRAL_METHODS;
const INTEGRAL_GAP_POLICIES = kernelShared.INTEGRAL_GAP_POLICIES;

// One pool for the whole app. Created lazily so importing this module in a Node
// test harness (which has no Worker) costs nothing.
let computePool = null;
export function getComputePool() {
    if (!canUseWorkers('compute')) return null;
    if (!computePool) {
        computePool = new WorkerPool(
            // The `new URL(..., import.meta.url)` form is what lets Vite find
            // and emit the worker chunk; it must stay literal and inline.
            () => spawnWorker('compute', () => new Worker(new URL('../../workers/compute-worker.js', import.meta.url), { type: 'module' })),
            { name: 'compute', size: 2 },
        );
    }
    return computePool;
}

// Kernels throw DataToolError with a stable code so they can run in a worker
// without dragging the translation table along. Re-translate on the way out.
export function translateKernelError(err) {
    const code = err?.code;
    if (!code) return err;
    const message = i18n.t(code);
    const translated = new Error(message && message !== code ? message : err.message);
    translated.code = code;
    return translated;
}

// How long a commit may take before the panel says it is working.
export const DATA_TOOL_BUSY_DELAY_MS = 250;
// How long a completed action's notice stays up. A caveat gets longer than a
// plain success: it carries numbers worth reading before it goes.
export const DATA_TOOL_MESSAGE_DISMISS_MS = { ok: 6000, warn: 15000 };

export function installDataToolsMethods(TargetClass) {
    const proto = TargetClass.prototype;

proto.initDataTools = function() {
    const toolSelect = document.getElementById('data-tool-select');
    const sourceSelect = document.getElementById('outlier-variable');
    const outputInput = document.getElementById('outlier-output-name');
    const methodSelect = document.getElementById('outlier-method');
    const helpBtn = document.getElementById('outlier-help-toggle');
    const createBtn = document.getElementById('data-tool-create');
    const createPlotBtn = document.getElementById('data-tool-create-plot');
    const clearBtn = document.getElementById('data-tool-clear');
    const renameBtn = document.getElementById('data-tool-rename');
    const liveChain = document.getElementById('data-tool-live-chain');
    const tableEl = document.getElementById('data-tool-table');
    if (!toolSelect || !sourceSelect || !outputInput || !methodSelect) return;
    this._initOutlierManual?.();

    toolSelect.value = '';
    toolSelect.addEventListener('change', () => {
        // Switching tools abandons the draft, so the preview it was drawing has
        // to come down with it — _clearDataToolDraft is what takes it off the plot.
        this._exitDataToolEditing({ keepTool: true });
        this._clearDataToolDraft({ keepTool: true });
        this._syncDataTools();
    });
    sourceSelect.addEventListener('change', () => {
        outputInput.value = this._suggestDataToolOutputName(sourceSelect.value);
        // Points picked by hand are points of the variable they were picked on.
        this._setOutlierManualOps?.([], { silent: true });
        this._setOutlierMessage('', '');
        this._syncDataTools();
        this._handleDataToolPreviewChange({ immediate: true });
    });
    // The name never computes anything. Typing here used to commit a variable
    // under a half-typed name, which is the defect this panel was rebuilt for.
    outputInput.addEventListener('input', () => this._syncDataTools());
    outputInput.addEventListener('keydown', (event) => {
        if (!this._dataToolRenameUnlocked) return;
        if (event.key === 'Enter') { event.preventDefault(); this._confirmDataToolRename(); }
        else if (event.key === 'Escape') { event.preventDefault(); this._cancelDataToolRename(); }
    });
    methodSelect.addEventListener('change', () => this._handleDataToolOptionChange());
    document.getElementById('derivative-method')?.addEventListener('change', () => this._handleDataToolOptionChange());
    document.getElementById('integral-method')?.addEventListener('change', () => this._handleDataToolOptionChange());
    document.getElementById('integral-gap-policy')?.addEventListener('change', () => this._handleDataToolOptionChange());
    // Number inputs commit on blur/Enter; previewing every keystroke would run on
    // the "-" of "-1.5".
    document.getElementById('integral-initial')?.addEventListener('change', () => this._handleDataToolOptionChange());
    // The suggested name says which edges it times, so it follows the picker —
    // unless the user has typed a name of their own.
    for (const id of ['interarrival-edge', 'interarrival-output']) {
        document.getElementById(id)?.addEventListener('change', () => {
            this._followInterarrivalSuggestedName();
            this._handleDataToolOptionChange();
        });
    }
    for (const id of ['interarrival-placement', 'interarrival-rate-unit']) {
        document.getElementById(id)?.addEventListener('change', () => this._handleDataToolOptionChange());
    }
    // A number: committed on blur/Enter, like the integral's initial value.
    document.getElementById('interarrival-deadband')?.addEventListener('change', () => this._handleDataToolOptionChange());

    document.getElementById('moving-average-window-slider')?.addEventListener('input', (event) => {
        const numeric = document.getElementById('moving-average-window');
        if (numeric) numeric.value = event.target.value;
        this._syncDataTools();
        this._handleDataToolPreviewChange({ immediate: true });
    });
    document.getElementById('moving-average-window')?.addEventListener('input', () => {
        this._syncMovingAverageSliderFromInput();
        this._syncDataTools();
        this._handleDataToolPreviewChange({ immediate: true });
    });

    document.getElementById('interpolate-method')?.addEventListener('change', () => this._handleDataToolOptionChange());
    document.getElementById('interpolate-edges')?.addEventListener('change', () => this._handleDataToolOptionChange());
    // The slider and the box are two views of one number, and the box is the one
    // that may exceed the slider's range — that is the point of having both, so a
    // gap limit of 5000 samples is reachable without a 5000-wide slider.
    for (const [sliderId, inputId] of [
        ['interpolate-max-gap-slider', 'interpolate-max-gap'],
        ['interpolate-window-slider', 'interpolate-window'],
    ]) {
        document.getElementById(sliderId)?.addEventListener('input', (event) => {
            const numeric = document.getElementById(inputId);
            if (numeric) numeric.value = event.target.value;
            this._syncDataTools();
            this._handleDataToolPreviewChange({ immediate: true });
        });
        document.getElementById(inputId)?.addEventListener('input', () => {
            this._syncInterpolateControls();
    this._syncInterpolateStatus();
            this._syncDataTools();
            this._handleDataToolPreviewChange({ immediate: true });
        });
    }
    document.getElementById('interpolate-help-toggle')?.addEventListener('click', (event) => {
        event.stopPropagation();
        this._toggleInterpolateHelpPopover();
    });
    document.getElementById('interpolate-show-added')?.addEventListener('change', () => {
        // Changes what the preview DRAWS, not what it computes, so the trace has
        // to come down and be rebuilt in the other style.
        this._clearDataToolPreview();
        this._handleDataToolOptionChange();
    });

    document.getElementById('detrend-method')?.addEventListener('change', () => this._handleDataToolOptionChange());
    for (const [sliderId, inputId] of [
        ['detrend-order-slider', 'detrend-order'],
        ['detrend-window-slider', 'detrend-window'],
    ]) {
        document.getElementById(sliderId)?.addEventListener('input', (event) => {
            const numeric = document.getElementById(inputId);
            if (numeric) numeric.value = event.target.value;
            this._syncDataTools();
            this._handleDataToolPreviewChange({ immediate: true });
        });
        document.getElementById(inputId)?.addEventListener('input', () => {
            this._syncDetrendControls();
            this._syncDataTools();
            this._handleDataToolPreviewChange({ immediate: true });
        });
    }

    this.initResampleTool?.();
    this.initXcorrTool?.();
    this.initCollapseTool?.();
    this.initFilterTool?.();

    this._dataToolParameterInputs().forEach(input => {
        const isBound = input.id === 'outlier-lower-bound' || input.id === 'outlier-upper-bound';
        if (isBound) {
            // Number inputs commit on blur/Enter only. Previewing every keystroke
            // would run the tool on partial values (e.g. the "1" of "10"), which
            // can cut most of the signal and freeze the app.
            input.addEventListener('input', () => this._syncOutlierMethodControls());
            input.addEventListener('change', () => this._handleDataToolPreviewChange({ immediate: true }));
        } else {
            input.addEventListener('input', () => this._handleOutlierLiveChange({ immediate: true }));
            input.addEventListener('change', () => this._handleDataToolPreviewChange({ immediate: true }));
        }
    });
    document.querySelectorAll('input[name="outlier-replacement"]').forEach(input => {
        input.addEventListener('change', () => this._handleDataToolOptionChange());
    });
    helpBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleOutlierHelpPopover();
    });

    // The overflow markers have to follow the caret and the field's own scrolling,
    // not just the panel's syncs: typing past the right edge, or dragging the text
    // back to the start, both change which side is hiding something without the
    // panel being touched. `scroll` needs capture, and focusin/focusout are used
    // rather than focus/blur because only the former pair bubbles this far.
    const section = document.querySelector('.data-tools-section');
    for (const eventName of ['input', 'keyup', 'click', 'focusin', 'focusout']) {
        section?.addEventListener(eventName, () => this._syncDataToolOverflowMarks());
    }
    section?.addEventListener('scroll', (event) => {
        if (!event.target?.classList?.contains('data-tool-coefficients')) return;
        this._syncDataToolOverflowMarks();
    }, { capture: true });
    // The arrow buttons on an overflowing field. mousedown is cancelled so the
    // click does not pull focus (and the caret) out of the field being read;
    // the scroll it causes then refreshes the markers through the listener above.
    section?.addEventListener('mousedown', (event) => {
        if (event.target?.closest?.('.data-tool-scroll')) event.preventDefault();
    });
    section?.addEventListener('click', (event) => {
        const button = event.target?.closest?.('.data-tool-scroll');
        if (button) this._scrollDataToolInput(button);
    });

    createBtn?.addEventListener('click', () => this.commitDataTool({ plot: false }));
    createPlotBtn?.addEventListener('click', () => this.commitDataTool({ plot: true }));
    clearBtn?.addEventListener('click', () => this.clearDataToolForm());
    renameBtn?.addEventListener('click', () => this._toggleDataToolRename());
    liveChain?.addEventListener('change', () => this._handleDataToolPreviewChange({ immediate: true }));
    tableEl?.addEventListener('click', (event) => this._handleDataToolTableClick(event));
    tableEl?.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !this._dataToolPendingDelete) return;
        event.preventDefault();
        this._dataToolPendingDelete = '';
        this._renderDataToolTable();
    });

    this._initDataToolGallery?.();
    this._syncDataTools();
};

// Mark which SIDE of a field is hiding text, so a coefficient list too long for
// the sidebar says so — while it is being typed in as much as afterwards, which
// is where `text-overflow: ellipsis` gives up (Chromium will not ellipsize a
// focused editable field, and only ever marks the right-hand end anyway).
//
// Nothing here moves the field's scroll. An earlier attempt forced every
// unfocused field back to its first character, because that is the only state in
// which the native ellipsis paints — and it threw away where the user had
// scrolled to, so returning to edit the last coefficient of a long list meant
// scrolling there again. Marking the hidden side works at ANY scroll position,
// which is what made the rewind unnecessary rather than merely unfortunate.
//
// And nothing here changes the row's STRUCTURE: the marks are a class on the
// wrapper (which fades a pseudo-element in and out) and `disabled` on the two
// arrows, both always present. Showing or hiding a box beside the field makes
// Gecko rebuild the field's frame, and a rebuilt text control is scrolled back
// to 0 — which, with this running on every keystroke and scroll, left Firefox
// unable to move past the first screen of a long list at all (see the CSS).
proto._syncDataToolOverflowMarks = function() {
    const section = document.querySelector('.data-tools-section');
    if (!section) return;
    for (const input of section.querySelectorAll('.data-tool-coefficients')) {
        const wrap = input.parentElement;
        if (!wrap?.classList.contains('data-tool-input-overflow')) continue;
        // Two pixels of slack: sub-pixel text metrics otherwise report an
        // overflow on a value that fits exactly — typing to the end of a list
        // left 1.2 px "hidden" and an arrow pointing at nothing — and the
        // marker would flicker as you type.
        const hidesLeft = input.scrollLeft > 2;
        const hidesRight = input.scrollWidth - input.clientWidth - input.scrollLeft > 2;
        wrap.classList.toggle('overflow-left', hidesLeft);
        wrap.classList.toggle('overflow-right', hidesRight);
        const left = wrap.querySelector('.data-tool-scroll-left');
        const right = wrap.querySelector('.data-tool-scroll-right');
        if (left) left.disabled = !hidesLeft;
        if (right) right.disabled = !hidesRight;
    }
};

/**
 * Scroll the field an arrow button belongs to, towards the text that side is
 * hiding: most of a window per click, so a long list is paged through rather
 * than crawled, with enough overlap to keep one's place.
 */
proto._scrollDataToolInput = function(button) {
    const input = button?.parentElement?.querySelector?.('.data-tool-coefficients');
    if (!input) return;
    const direction = button.classList.contains('data-tool-scroll-left') ? -1 : 1;
    const step = direction * Math.max(40, Math.round(input.clientWidth * 0.7));
    // Plain assignment, not scrollBy({ behavior: 'smooth' }): Chromium silently
    // drops a smooth scroll on a text input, and the field stays where it was.
    input.scrollLeft += step;
    this._syncDataToolOverflowMarks();
};

proto._dataToolParameterInputs = function() {
    return [
        'outlier-spike-sensitivity',
        'outlier-lower-bound',
        'outlier-upper-bound',
    ]
        .map(id => document.getElementById(id))
        .filter(Boolean);
};

proto._outlierParameterInputs = function() {
    return this._dataToolParameterInputs();
};

proto._syncDataTools = function() {
    const toolSelect = document.getElementById('data-tool-select');
    const form = document.getElementById('remove-outliers-tool');
    const sourceSelect = document.getElementById('outlier-variable');
    const outputInput = document.getElementById('outlier-output-name');
    const methodSelect = document.getElementById('outlier-method');
    if (!toolSelect || !form || !sourceSelect || !outputInput || !methodSelect) return;

    const fileId = this.activeFileId;
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    // An edit and its preview belong to the file they were started from; switching
    // files abandons both. Without this the placeholder variable would be stranded
    // in the file the user just left.
    if (this._dataToolPreview && this._dataToolPreview.fileId !== fileId) this._clearDataToolPreview();
    // So does the message line: a verdict on one file's data ("131 769 new
    // samples are missing", "the axis is irregular") is not a statement about
    // the file the user switched to, and least of all about no file at all
    // (#55: a resample notice outlived every file it could refer to). Only a
    // "computing" line rides through, since the commit that wrote it is still
    // running.
    const message = this._dataToolMessage;
    if (message?.message && message.type !== 'busy' && (message.fileId ?? null) !== (fileId ?? null)) {
        this._setOutlierMessage('', '');
    }
    if (this._dataToolEditing && this._dataToolEditing.fileId !== fileId) this._exitDataToolEditing({ keepMessage: true });
    // Editing a derived dataset happens in its SOURCE file's panel; leaving that
    // file abandons the edit the same way.
    if (this._datasetEditing && this.files.get(this._datasetEditing.fileId)?.derivedDataset?.sourceFileId !== fileId) {
        this._exitDerivedDatasetEditing?.();
    }
    const editing = this._dataToolEditing || null;
    this._syncDataToolGallery?.();

    const tool = this._getSelectedDataTool();
    // Leaving the cross-correlation (another tool, another file) stops the
    // axis measurement it started, before the next panel asks for its own.
    this._abortXcorrAxis?.(tool === 'xcorr' ? data : null);
    const hasTool = !!tool;
    const allowed = hasTool && this._isDataToolAvailableForData(tool, data);

    form.classList.toggle('collapsed', !hasTool);
    document.getElementById('outlier-method-wrap')?.classList.toggle('collapsed', tool !== 'removeOutliers');
    document.getElementById('outlier-replacement-wrap')?.classList.toggle('collapsed', tool !== 'removeOutliers');
    document.querySelectorAll('.data-tool-controls').forEach(el => {
        el.classList.toggle('collapsed', el.dataset.toolKind !== tool);
    });
    this._syncOutlierMethodControls();
    this._syncMovingAverageControls();
    this._syncInterpolateControls();
    this._syncInterpolateStatus();
    this._syncDetrendControls();
    this._syncResampleControls?.();
    this._syncCollapseControls?.();
    this._syncFilterControls?.();

    const fileTool = this._isFileDataTool(tool);
    // The resampler and the collapse tool take the whole file at once; the
    // third file tool (cross-correlation) picks one signal here and a second
    // one of its own.
    const wholeFileTool = tool === 'resample' || tool === 'collapse';
    const previous = sourceSelect.value;
    const entries = hasTool && allowed ? this._getDataToolSourceEntries(data, tool, editing?.name) : [];

    sourceSelect.innerHTML = '';
    if (!hasTool) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = i18n.t('outlierSelectVariable');
        sourceSelect.appendChild(option);
    } else if (!entries.length) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = i18n.t('outlierNoVariables');
        sourceSelect.appendChild(option);
    } else {
        // Resampling rebuilds the whole dataset onto one grid, so "every
        // variable" is its natural default: a file with one column on the new
        // axis and the rest left behind is not a dataset anyone asked for.
        if (wholeFileTool) {
            const option = document.createElement('option');
            option.value = RESAMPLE_ALL_VARIABLES;
            option.textContent = i18n.t('dataToolResampleAllVariables').replace('{count}', String(entries.length));
            sourceSelect.appendChild(option);
        } else {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = i18n.t('outlierSelectVariable');
            sourceSelect.appendChild(option);
        }
        for (const [name, variable] of entries) {
            const option = document.createElement('option');
            option.value = name;
            option.textContent = this._outlierSourceLabel(name, variable);
            option.classList.toggle('data-tool-modified', !!variable.dataToolModified);
            sourceSelect.appendChild(option);
        }
    }

    const keptPrevious = entries.some(([name]) => name === previous)
        || (wholeFileTool && previous === RESAMPLE_ALL_VARIABLES);
    if (keptPrevious) sourceSelect.value = previous;
    if (!wholeFileTool && !sourceSelect.value) outputInput.value = '';
    // The suggestion is written once, when the source is picked (see the change
    // handler). Re-suggesting here would refill the field the moment the user
    // cleared it to type their own name.
    if (!editing && !keptPrevious && sourceSelect.value) {
        outputInput.value = this._suggestDataToolOutputName(sourceSelect.value);
    }

    const sourceVariable = sourceSelect.value ? data?.variables?.[sourceSelect.value] : null;
    const hasSource = wholeFileTool
        ? (hasTool && allowed && entries.length > 0)
        : (hasTool && allowed && !!sourceSelect.value && !!sourceVariable);
    // The second picker follows the first: it is filled from the same entries
    // and defaults to the first signal until the user picks another.
    this._syncXcorrControls?.();
    const hasValidConfig = !hasSource || !!this._tryReadDataToolConfig();

    sourceSelect.disabled = !hasTool || !allowed || !entries.length;
    outputInput.disabled = !hasSource || (!!editing && !this._dataToolRenameUnlocked);
    methodSelect.disabled = !hasSource || tool !== 'removeOutliers';
    this._dataToolParameterInputs().forEach(input => { input.disabled = !hasSource; });
    document.getElementById('derivative-method')?.toggleAttribute('disabled', !hasSource || tool !== 'derivative');
    document.getElementById('integral-method')?.toggleAttribute('disabled', !hasSource || tool !== 'integrate');
    document.getElementById('integral-gap-policy')?.toggleAttribute('disabled', !hasSource || tool !== 'integrate');
    document.getElementById('integral-initial')?.toggleAttribute('disabled', !hasSource || tool !== 'integrate');
    document.getElementById('moving-average-window-slider')?.toggleAttribute('disabled', !hasSource || tool !== 'movingAverage');
    document.getElementById('moving-average-window')?.toggleAttribute('disabled', !hasSource || tool !== 'movingAverage');
    for (const id of ['interarrival-edge', 'interarrival-deadband', 'interarrival-output', 'interarrival-placement']) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'interarrival');
    }
    this._syncInterarrivalControls(data, hasSource && tool === 'interarrival');
    for (const id of ['interpolate-method', 'interpolate-edges', 'interpolate-max-gap-slider',
        'interpolate-max-gap', 'interpolate-window-slider', 'interpolate-window',
        'interpolate-show-added']) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'interpolate');
    }
    for (const id of ['detrend-method', 'detrend-order', 'detrend-order-slider',
        'detrend-window', 'detrend-window-slider']) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'detrend');
    }
    const filterOff = !hasSource || tool !== 'filter';
    for (const id of ['filter-b', 'filter-a', 'filter-mode', 'filter-restart-gap',
        'filter-causality', 'filter-advance-a', 'filter-advance-b', ...FILTER_DESIGN_FIELD_IDS]) {
        document.getElementById(id)?.toggleAttribute('disabled', filterOff);
    }
    // Zero phase builds its own edges out of the reflection padding, so an
    // initial-condition choice there would be a control over nothing.
    const zeroPhase = formValue('filter-mode') === 'zeroPhase';
    for (const id of ['filter-init', 'filter-init-level', 'filter-init-x', 'filter-init-y']) {
        document.getElementById(id)?.toggleAttribute('disabled', filterOff || zeroPhase);
    }
    for (const id of ['resample-grid-mode', 'resample-method', 'resample-step',
        'resample-factor', 'resample-count', 'resample-gap-policy']) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'resample');
    }
    for (const id of XCORR_FIELD_IDS) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'xcorr');
    }
    for (const id of COLLAPSE_FIELD_IDS) {
        document.getElementById(id)?.toggleAttribute('disabled', !hasSource || tool !== 'collapse');
    }
    document.querySelectorAll('input[name="outlier-replacement"]').forEach(input => {
        input.disabled = !hasSource || tool !== 'removeOutliers';
    });

    // The output field names a variable for every tool but one; for resampling it
    // names the file the resampled dataset lands in, and saying "Output name"
    // there would describe the wrong thing.
    const outputLabel = document.getElementById('data-tool-output-label');
    if (outputLabel) outputLabel.textContent = i18n.t(fileTool ? 'dataToolResampleFileName' : 'outlierOutputName');

    const blocker = this._dataToolCommitBlocker({ hasSource, hasValidConfig, editing, fileId, data });
    form.classList.toggle('data-tool-invalid', hasSource && !!blocker);
    this._syncDataToolOverflowMarks();
    this._syncDataToolNameHint();
    this._syncDataToolActions(editing, blocker);
    this._syncDataToolLiveChainToggle(editing, fileId);
    this._renderDataToolTable();
    this._syncOutlierManualMode?.();
};

// Why the commit buttons are disabled, as an i18n key — or '' when the draft is
// ready. The panel shows the same reason as text, so the user never has to guess
// which field is at fault.
proto._dataToolCommitBlocker = function({ hasSource, hasValidConfig, editing, fileId, data }) {
    const tool = this._getSelectedDataTool();
    if (this._isFileDataTool(tool)) {
        if (!hasSource) return 'outlierNoVariables';
        const name = (formValue('outlier-output-name') || '').trim();
        if (!name) return 'dataToolResampleFileNameRequired';
        // A grid that does not resolve to a usable Δt and sample count is the one
        // way this tool can be misconfigured, and the summary already says which.
        if (tool === 'xcorr') {
            const plan = this._xcorrPlan(data);
            return plan.ok ? '' : (plan.code || 'dataToolFixParameters');
        }
        if (tool === 'collapse') {
            const plan = this._collapsePlan(data);
            return plan.ok ? '' : (plan.code || 'dataToolFixParameters');
        }
        return this._resamplePlan(data).ok ? '' : 'dataToolFixParameters';
    }
    if (!hasSource) return 'dataToolChooseVariable';
    // An unstable filter is refused BY NAME rather than through the generic
    // "check the parameters": the reason is specific, the fix is specific, and
    // the whole point of the check is that the user learns which it is.
    if (tool === 'filter') {
        const plan = this._filterPlan();
        if (!plan.ok) return plan.code;
    }
    if (!hasValidConfig) {
        // Nothing picked yet, by hand: say how to pick, not "check the settings".
        if (tool === 'removeOutliers' && this._getOutlierDetectorMethod() === 'manual'
            && !this._outlierManualOps?.length) return 'outlierManualEmpty';
        return 'dataToolFixParameters';
    }
    const outputName = (formValue('outlier-output-name') || '').trim();
    if (!outputName) return 'dataToolOutputNameRequired';
    const sourceName = formValue('outlier-variable') || '';
    if (outputName === sourceName) return 'outlierOutputSameAsSource';
    // A name already in use is only free when it is the row being edited.
    const taken = !!data?.variables?.[outputName] && outputName !== editing?.name;
    if (taken) return 'dataToolNameTaken';
    if (editing && !this.dataToolVariablesByFile?.get(fileId)?.has(editing.name)) return 'dataToolEditingGone';
    return '';
};

proto._syncDataToolActions = function(editing, blocker) {
    const createBtn = document.getElementById('data-tool-create');
    const createPlotBtn = document.getElementById('data-tool-create-plot');
    const clearBtn = document.getElementById('data-tool-clear');
    const renameBtn = document.getElementById('data-tool-rename');
    const banner = document.getElementById('data-tool-editing-banner');
    // A dataset being edited reads like a variable being edited: Update, not
    // Create, and a banner naming what is being changed.
    const datasetEditing = !editing && this._datasetEditing ? this._datasetEditing : null;
    const updating = !!editing || !!datasetEditing;
    const busy = !!this._dataToolBusy;
    if (createBtn) {
        createBtn.disabled = !!blocker || busy;
        createBtn.textContent = i18n.t(updating ? 'dataToolUpdate' : 'dataToolCreate');
    }
    if (createPlotBtn) {
        // While editing something already on a panel, "and plot" has nothing left
        // to do — the live update is already redrawing that very trace.
        const alreadyPlotted = (!!editing && this._isDataToolVariablePlotted(editing.fileId, editing.name))
            || (!!datasetEditing && !!this.plotManager.hasTracesForFile?.(datasetEditing.fileId));
        createPlotBtn.disabled = !!blocker || alreadyPlotted || busy;
        createPlotBtn.title = alreadyPlotted ? i18n.t('dataToolAlreadyPlotted') : '';
        createPlotBtn.textContent = i18n.t(updating ? 'dataToolUpdateAndPlot' : 'dataToolCreateAndPlot');
    }
    if (clearBtn) {
        clearBtn.textContent = i18n.t(updating ? 'dataToolCancel' : 'dataToolClear');
        clearBtn.disabled = busy;
    }
    if (renameBtn) {
        // Hidden while drafting: there is nothing to rename yet, the field is
        // already open.
        const renaming = !!this._dataToolRenameUnlocked;
        renameBtn.hidden = !editing;
        renameBtn.classList.toggle('active', renaming);
        renameBtn.disabled = renaming && !!this._dataToolNameHint();
        renameBtn.title = i18n.t(renaming ? 'dataToolRenameConfirmTitle' : 'dataToolRenameTitle');
        const glyph = document.getElementById('data-tool-rename-glyph');
        if (glyph) glyph.textContent = renaming ? '✓' : '✎';
    }
    if (banner) {
        banner.hidden = !updating;
        banner.textContent = editing
            ? i18n.t('dataToolEditing').replace('{name}', editing.name)
            : (datasetEditing ? i18n.t('derivedDatasetEditing').replace('{name}', datasetEditing.name) : '');
    }
};

// Only meaningful while editing something other variables were built from; with
// no chain the checkbox would be a control over nothing.
proto._syncDataToolLiveChainToggle = function(editing, fileId) {
    const wrap = document.getElementById('data-tool-live-chain-wrap');
    const label = document.getElementById('data-tool-live-chain-label');
    if (!wrap) return;
    const dependents = editing ? this._dataToolChainDependents(fileId, editing.name) : [];
    const count = dependents.length;
    wrap.hidden = count === 0;
    if (count === 0) return;
    if (label) {
        label.textContent = i18n.t(count === 1 ? 'dataToolLiveChainOne' : 'dataToolLiveChain')
            .replace('{count}', String(count));
    }
    // "Live-update chain" says nothing on its own; the tooltip names the actual
    // variables that ride along with each parameter change.
    wrap.title = emphasizedToPlain(i18n.t('dataToolLiveChainHelp').replace('{names}', emphasizeList(dependents)));
};

proto._syncOutlierMethodControls = function() {
    const tool = this._getSelectedDataTool();
    const method = this._getOutlierDetectorMethod();
    document.querySelectorAll('.outlier-method-controls').forEach(el => {
        el.classList.toggle('collapsed', tool !== 'removeOutliers' || el.dataset.outlierMethod !== method);
    });
    const sliderValue = document.getElementById('outlier-spike-sensitivity-value');
    if (sliderValue) sliderValue.textContent = this._formatOutlierNumber(this._getOutlierSensitivity(), 0);
};

// How many samples a tool would read from `variable`: its array, or for a lazy
// file the file's rows — the overview in memory is a sample of them. Infinity
// when a lazy file's row count is not known (a CSV is not counted on open).
proto._dataToolSeriesLength = function(data, variable) {
    if (!variable) return NaN;
    if (this._isDataToolLazyData(data)) {
        const rows = Number(data?._duckdb?.totalRows);
        return Number.isFinite(rows) && rows > 0 ? rows : Infinity;
    }
    return Number(variable.data?.length);
};

proto._syncMovingAverageControls = function() {
    const input = document.getElementById('moving-average-window');
    const slider = document.getElementById('moving-average-window-slider');
    const value = document.getElementById('moving-average-window-value');
    if (!input || !slider) return;
    const sourceName = formValue('outlier-variable') || '';
    const source = this.activeFileId
        ? this.plotManager.files.get(this.activeFileId)?.data?.variables?.[sourceName]
        : null;
    // The window can only be capped once we know how long the series is. With no
    // source picked there is no length to cap against, and clamping to the
    // two-sample floor would drag the default 21 down to 2 in the slider while
    // the number box still read 21.
    const length = this._dataToolSeriesLength(this.activeFileId ? this.plotManager.files.get(this.activeFileId)?.data : null, source);
    const max = Number.isFinite(length) && length >= 2 ? length : Infinity;
    if (Number.isFinite(max)) input.max = String(max);
    else input.removeAttribute('max');
    const windowSize = this._normalizeMovingAverageWindow(input.value || slider.value, max);
    if (!input.value) input.value = String(windowSize);
    const sliderMin = Number(slider.min);
    const sliderMax = Number(slider.max);
    slider.value = String(Math.max(sliderMin, Math.min(sliderMax, windowSize)));
    if (value) value.textContent = String(windowSize);
};

// The gap limit and the smoothing window are each a slider plus a number box.
// The number box is authoritative and deliberately UNBOUNDED above: a gap limit
// of 5000 samples is a legitimate thing to want, and it does not deserve a
// 5000-wide slider that no one can aim. The slider clamps to its own range and
// the read-out always shows the real value, so a typed 5000 reads 5000 with the
// slider parked at its maximum.
proto._syncInterpolateControls = function() {
    const method = formValue('interpolate-method') || 'linear';
    // The window belongs to one method only; showing it under the others would
    // offer a setting that changes nothing.
    document.getElementById('interpolate-window-wrap')?.classList.toggle('collapsed', method !== 'smooth');

    const pairs = [
        ['interpolate-max-gap', 'interpolate-max-gap-slider', 'interpolate-max-gap-value', normalizeInterpolateMaxGap],
        ['interpolate-window', 'interpolate-window-slider', 'interpolate-window-value', normalizeInterpolateWindow],
    ];
    for (const [inputId, sliderId, valueId, normalize] of pairs) {
        const input = document.getElementById(inputId);
        const slider = document.getElementById(sliderId);
        const value = document.getElementById(valueId);
        if (!input || !slider) continue;
        const normalized = normalize(input.value === '' ? slider.value : input.value);
        // Never written back into the box while the user is typing in it — that
        // is what would turn a half-typed "50" into a clamped "5".
        if (input.value === '') input.value = String(normalized);
        slider.value = String(Math.max(Number(slider.min), Math.min(Number(slider.max), normalized)));
        if (value) {
            value.textContent = inputId === 'interpolate-max-gap' && normalized >= INTERPOLATE_MAX_GAP_UNLIMITED
                ? i18n.t('dataToolInterpolateNoLimit')
                : String(normalized);
        }
    }
};

// Order belongs to the polynomial fit and the window to the moving-average
// baseline; each is shown only under the method that reads it.
proto._syncDetrendControls = function() {
    const method = formValue('detrend-method') || 'linear';
    document.getElementById('detrend-order-wrap')?.classList.toggle('collapsed', method !== 'polynomial');
    document.getElementById('detrend-window-wrap')?.classList.toggle('collapsed', method !== 'movingAverage');

    const sourceName = formValue('outlier-variable') || '';
    const data = this.activeFileId ? this.plotManager.files.get(this.activeFileId)?.data : null;
    const length = this._dataToolSeriesLength(data, data?.variables?.[sourceName]);
    const max = Number.isFinite(length) && length >= 3 ? length : Infinity;

    for (const [inputId, sliderId, valueId, normalize] of [
        ['detrend-order', 'detrend-order-slider', 'detrend-order-value', value => normalizeDetrendOrder(value)],
        ['detrend-window', 'detrend-window-slider', 'detrend-window-value', value => normalizeDetrendWindow(value, max)],
    ]) {
        const input = document.getElementById(inputId);
        const slider = document.getElementById(sliderId);
        const value = document.getElementById(valueId);
        if (!input || !slider) continue;
        const normalized = normalize(input.value === '' ? slider.value : input.value);
        if (input.value === '') input.value = String(normalized);
        slider.value = String(Math.max(Number(slider.min), Math.min(Number(slider.max), normalized)));
        if (value) value.textContent = String(normalized);
    }
};

// Runs of missing samples for the selected variable, cached against the very
// array they were measured from: a reload or a recompute replaces that array, so
// identity alone invalidates the entry. Without the cache the live label would
// re-scan a multi-million-sample series on every tick of the gap slider.
proto._interpolateRuns = function(variable) {
    const values = variable?.data;
    if (!values) return [];
    return this._memoByArray('missingRuns', values, () => missingRuns(values));
};

/**
 * What the current setting would fill, and — when the answer is "nothing" — why.
 *
 * The second half is the important one. A file whose rows are simply ABSENT for a
 * stretch of time has no missing VALUES at all: there is nothing in the array to
 * replace, so this tool correctly does nothing, and saying nothing about it looks
 * exactly like a broken tool. The panel now names the gaps and points at the tool
 * that can materialise those rows.
 *
 * @returns {{ text: string, tone: 'ok'|'idle'|'warn', filled: number }}
 */
proto._interpolateStatus = function() {
    const fileId = this.activeFileId;
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    const sourceName = formValue('outlier-variable') || '';
    const variable = sourceName ? data?.variables?.[sourceName] : null;
    if (!variable) return { text: '', tone: 'idle', filled: 0 };

    let params;
    try {
        params = this._getDataToolConfig('interpolate').params;
    } catch {
        return { text: '', tone: 'idle', filled: 0 };
    }

    // A lazy file's array is its overview, a sample of the rows: what the fill
    // would do is counted when it runs over the whole file, not here.
    if (this._isDataToolLazyData(data)) return { text: i18n.t('dataToolInterpolateLazyStatus'), tone: 'idle', filled: 0 };

    const runs = this._interpolateRuns(variable);
    const summary = summariseMissing(runs, params);

    if (summary.missing === 0) {
        // Nothing to fill. Whether that is good news depends on the file, so look
        // at the time axis before declaring the variable complete.
        const gaps = this._interpolateAxisGaps(data, variable);
        if (gaps) {
            return {
                text: i18n.t(gaps.count === 1 ? 'dataToolInterpolateRowsAbsentOne' : 'dataToolInterpolateRowsAbsent')
                    .replace('{gaps}', String(gaps.count))
                    .replace('{samples}', formatCount(gaps.missing)),
                tone: 'warn',
                filled: 0,
            };
        }
        return { text: i18n.t('dataToolInterpolateNothingMissing'), tone: 'idle', filled: 0 };
    }

    // "+0 samples across 0 gaps" is a worse way to say "nothing", so a limit that
    // fills nothing leads with what it refused instead of with a zero.
    if (summary.filled === 0) {
        return {
            text: i18n.t('dataToolInterpolateFillsNothing')
                .replace('{count}', formatCount(summary.skipped))
                .replace('{longest}', this._interpolateLongestLabel(summary.longestSkipped, data, variable)),
            tone: 'warn',
            filled: 0,
        };
    }

    const parts = [i18n.t(summary.filled === 1 ? 'dataToolInterpolateWillFillOne' : 'dataToolInterpolateWillFill')
        .replace('{count}', formatCount(summary.filled))
        .replace('{runs}', formatCount(summary.runsFilled))];
    if (summary.skipped > 0) {
        parts.push(i18n.t('dataToolInterpolateWillSkip')
            .replace('{count}', formatCount(summary.skipped))
            .replace('{longest}', this._interpolateLongestLabel(summary.longestSkipped, data, variable)));
    }
    return {
        text: parts.join(' · '),
        tone: 'ok',
        filled: summary.filled,
    };
};

// A run length in samples, plus how long that is on the clock.
//
// "longest gap 60 samples" cannot be judged: 60 samples is reconstruction at
// 1 kHz and invention at 1 Hz. The whole point of the gap limit is deciding where
// that line falls, so the span has to be readable in the units the signal was
// recorded in — which is only possible where the axis measures time at all.
proto._interpolateLongestLabel = function(samples, data, variable) {
    const base = formatCount(samples);
    const time = this._resampleTimeContext?.(data);
    const values = time?.values;
    if (!values || time.kind === 'index' || values.length !== variable?.data?.length) return base;
    const info = this._axisStepInfo(values);
    if (!info.hasNominalStep || !(info.medianDt > 0)) return base;
    const span = samples * info.medianDt;
    if (time.kind === 'datetime') return `${base} ≈ ${formatNaturalDuration(span / 1000)}`;
    const unit = this._resampleUnitLabel?.(time.kind, time.variable) || '';
    return `${base} ≈ ${Number(span.toPrecision(4))}${unit ? ` ${unit}` : ''}`;
};

// Gaps in the file's own time axis — rows that do not exist — as opposed to rows
// that exist holding nothing. Same detector the integral and the filter use.
proto._interpolateAxisGaps = function(data, variable) {
    const time = this._resampleTimeContext?.(data);
    const values = time?.values;
    if (!values || time.kind === 'index') return null;
    if (values.length !== variable?.data?.length) return null;
    const info = this._axisStepInfo(values);
    if (!info.hasNominalStep || info.count === 0) return null;
    return { count: info.count, missing: info.totalMissing };
};

proto._syncInterpolateStatus = function() {
    const el = document.getElementById('interpolate-status');
    if (!el) return;
    if (this._getSelectedDataTool() !== 'interpolate') {
        el.textContent = '';
        el.className = 'data-tool-count';
        return;
    }
    const status = this._interpolateStatus();
    el.textContent = status.text;
    el.className = `data-tool-count${status.tone === 'ok' ? '' : ` ${status.tone}`}`;
};

proto._toggleInterpolateHelpPopover = function(show) {
    const popover = document.getElementById('interpolate-help-popover');
    const button = document.getElementById('interpolate-help-toggle');
    if (!popover || !button) return;
    const willShow = typeof show === 'boolean' ? show : popover.hidden;
    popover.hidden = !willShow;
    button.classList.toggle('active', willShow);
    button.setAttribute('aria-expanded', String(willShow));
    // Wide, beside the sidebar, like every other data-tool help (filter-methods.js).
    if (willShow) this._positionFilterHelpPopover?.(popover, button);
};

proto._syncMovingAverageSliderFromInput = function() {
    const input = document.getElementById('moving-average-window');
    const slider = document.getElementById('moving-average-window-slider');
    const value = document.getElementById('moving-average-window-value');
    if (!input || !slider) return;
    const n = Number(input.value);
    if (Number.isFinite(n)) {
        const sliderMin = Number(slider.min);
        const sliderMax = Number(slider.max);
        slider.value = String(Math.max(sliderMin, Math.min(sliderMax, Math.round(n))));
    }
    if (value && Number.isFinite(n)) value.textContent = String(Math.max(2, Math.round(n)));
};

proto._handleOutlierMethodChange = function() {
    this._handleDataToolOptionChange();
};

proto._handleOutlierOptionChange = function() {
    this._handleDataToolOptionChange();
};

proto._handleDataToolOptionChange = function() {
    this._setOutlierMessage('', '');
    this._syncDataTools();
    this._handleDataToolPreviewChange({ immediate: true });
};

proto._handleOutlierLiveChange = function(options = {}) {
    this._syncOutlierMethodControls();
    this._handleDataToolPreviewChange(options);
};

// `excludeName`, when editing, drops the edited variable and everything built
// from it: picking either as the new source would make the definition feed
// itself.
proto._getDataToolSourceEntries = function(data, tool = this._getSelectedDataTool(), excludeName = '') {
    const lazy = this._isDataToolLazyData(data);
    const excluded = excludeName
        ? new Set([excludeName, ...this._dataToolChainDependents(this.activeFileId, excludeName)])
        : null;
    return Object.entries(data?.variables || {})
        .filter(([name, variable]) => {
            if (excluded?.has(name) || variable?.previewOnly) return false;
            if (!variable || variable.kind === 'abscissa' || variable.kind === 'parameter') return false;
            if (variable.plottable === false) return false;
            if (variable.dataType === 'string') return false;
            // A 0/1 signal (a PWM, a switch, a step of a formula) is numbers in
            // memory: every tool takes it, and its ✎ must find it again. In
            // memory-saving mode the engine reads no boolean column yet
            // (docs/any-size-files.md).
            if (variable.dataType === 'boolean' && lazy) return false;
            // Hard bounds replacing with NaN read a column of the file (a CASE
            // over it, _duckdbDataTool); every other tool reads anything with
            // SQL of its own — a column, a formula, another tool's output.
            if (lazy) {
                const columnBounds = tool === 'removeOutliers'
                    && this._getOutlierDetectorMethod() === 'bounds'
                    && this._getOutlierReplacementMethod() === 'nan';
                return columnBounds
                    ? !!variable._duckdbCol
                    : !!data?._duckdb?.source?.hasSqlValue?.(variable);
            }
            return this._isDataToolDataSeries(variable.data, tool);
        })
        .sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }));
};

proto._getOutlierSourceEntries = function(data) {
    return this._getDataToolSourceEntries(data, 'removeOutliers');
};

proto._outlierSourceLabel = function(name, variable) {
    const label = variable?.displayName || name;
    return variable?.dataToolModified ? `${label} ${i18n.t('outlierModifiedSuffix')}` : label;
};

proto._suggestOutlierOutputName = function(sourceName) {
    return this._suggestDataToolOutputName(sourceName, 'removeOutliers');
};

proto._suggestDataToolOutputName = function(sourceName, tool = this._getSelectedDataTool()) {
    if (tool === 'collapse') return this._suggestCollapseFileName();
    if (tool === 'xcorr') return this._suggestXcorrFileName(sourceName);
    if (this._isFileDataTool(tool)) return this._suggestResampleFileName();
    if (!sourceName) return '';
    const suffix = {
        removeOutliers: 'no_outliers',
        derivative: 'ddt',
        integrate: 'int',
        movingAverage: 'avg',
        interpolate: 'filled',
        detrend: 'detrended',
        filter: 'filtered',
        interarrival: this._interarrivalNameSuffix(),
    }[tool] || 'tool';
    return this._uniqueDataToolVariableName(`${sourceName} ${suffix}`);
};

// "dt_up", "dt_down" or "dt_edges" for an interval, "rate_…" for a rate:
// what the output is, and over which edges.
proto._interarrivalNameSuffix = function(edge = null, output = null) {
    const read = id => (typeof document !== 'undefined' ? formValue(id) : '') || '';
    const pickedEdge = edge || read('interarrival-edge') || 'both';
    const pickedOutput = output || read('interarrival-output') || 'interval';
    const prefix = pickedOutput === 'rate' ? 'rate' : 'dt';
    return `${prefix}_${{ rising: 'up', falling: 'down' }[pickedEdge] || 'edges'}`;
};

// The rate's unit picker shows only for a rate, and only scales an axis that
// counts seconds: on any other it says what the rate is per, and is off.
proto._syncInterarrivalControls = function(data, enabled) {
    if (typeof document === 'undefined') return;
    const rate = formValue('interarrival-output') === 'rate';
    document.getElementById('interarrival-rate-unit-wrap')?.classList.toggle('collapsed', !rate);
    const unitSelect = document.getElementById('interarrival-rate-unit');
    const seconds = !!data && this._interarrivalAxisInSeconds(data);
    unitSelect?.toggleAttribute('disabled', !enabled || !rate || !seconds);
    const note = document.getElementById('interarrival-rate-unit-note');
    if (note) {
        const axisUnit = data ? this._interarrivalUnit(data) : 's';
        note.hidden = !rate || seconds || !data;
        note.textContent = !rate || seconds || !data ? ''
            : i18n.t('dataToolInterarrivalRatePerAxis').replace('{unit}', axisUnit || i18n.t('dataToolInterarrivalSample'));
    }
};

// The edge picker changed: a name that is still one of the suggestions (with
// or without the " 2" that makes it unique) becomes the suggestion for the new
// choice. A name the user typed stays.
proto._followInterarrivalSuggestedName = function() {
    if (this._dataToolEditing || this._getSelectedDataTool() !== 'interarrival') return;
    const output = document.getElementById('outlier-output-name');
    const sourceName = formValue('outlier-variable') || '';
    if (!output || !sourceName) return;
    const current = output.value.trim();
    const suggested = ['rising', 'falling', 'both'].flatMap(edge => ['interval', 'rate']
        .map(output => `${sourceName} ${this._interarrivalNameSuffix(edge, output)}`));
    const isSuggestion = suggested.some(base => current === base
        || (current.startsWith(`${base} `) && /^\d+$/.test(current.slice(base.length + 1))));
    if (current && !isSuggestion) return;
    output.value = this._uniqueDataToolVariableName(`${sourceName} ${this._interarrivalNameSuffix()}`);
};

// The name of the file a resample lands in. Built from the source file, not from
// a variable, because the whole dataset moves onto the new grid.
proto._suggestResampleFileName = function() {
    const base = this.files.get(formFileId(this))?.name || 'data';
    const candidate = `${base} ${i18n.t('dataToolResampleFileSuffix')}`;
    const taken = name => [...this.files.values()].some(entry => entry?.name === name);
    if (!taken(candidate)) return candidate;
    let index = 2;
    while (taken(`${candidate} ${index}`)) index++;
    return `${candidate} ${index}`;
};

// The single entry point the buttons use. Nothing else in the panel writes a
// variable: until this runs, the form is a draft.
proto.commitDataTool = async function(options = {}) {
    // A preview scheduled but not yet started would post AFTER this commit under
    // the same last-one-wins key and cancel it — the commit would report "task
    // superseded" and write nothing. Committing IS the answer to the draft the
    // preview was going to draw, so the draft run is dropped rather than raced.
    this._cancelPendingDataToolPreview();
    // Nothing on screen used to say a commit was running: a million-sample
    // filter takes seconds in the worker, and a button that does nothing for
    // seconds reads as a broken button. The buttons go dead at once; the message
    // line says "computing" only if the run is still going after a moment, so a
    // fast tool never flashes it.
    const stopBusy = this._beginDataToolBusy();
    try {
        return await this._commitDataToolNow(options);
    } finally {
        stopBusy();
    }
};

/**
 * A tool run by a command (run_data_tool, src/ai/commands.js): the panel's own
 * context, configuration and Create, built from `fields` — the ids of the
 * panel's fields and their values — instead of what is typed in the panel,
 * which is left as the user has it. A field left out takes the panel's
 * default. Creates a variable only (the tools that make a file are not run
 * here). Resolves to { result } — the variable made, its tool, and the
 * panel's warning and counts — or { error: { code, message } }, the message
 * the panel would show.
 */
proto._runDataToolFromFields = async function({ fileId, tool, sourceName, outputName = '', fields = {}, edit = '' }) {
    if (!DATA_TOOLS.has(tool)) return { error: { code: 'invalid_arguments', message: `No tool "${tool}" that makes a variable.` } };
    if (this._dataToolBusy) return { error: { code: 'busy', message: i18n.t('dataToolWorking').replace('{tool}', this._dataToolLabel?.(this._getSelectedDataTool?.()) || '') } };
    // `edit`: the signal a tool made, computed again in place as its ✎ and
    // Update do (_updateDataToolVariable): what was made from it follows.
    if (edit) {
        if (this._dataToolEditing) {
            return { error: { code: 'busy', message: `The Data tools panel is editing "${this._dataToolEditing.name}": the user finishes or cancels that edit first.` } };
        }
        const editing = { fileId, name: edit };
        this._dataToolEditing = editing;
        try {
            return await this._runDataToolFromFieldsAs({ fileId, tool, sourceName, outputName: outputName || edit, fields, editing });
        } finally {
            if (this._dataToolEditing === editing) this._dataToolEditing = null;
            this._dataToolEditBackup = null;
        }
    }
    return this._runDataToolFromFieldsAs({ fileId, tool, sourceName, outputName, fields, editing: null });
};

proto._runDataToolFromFieldsAs = async function({ fileId, tool, sourceName, outputName = '', fields = {}, editing = null }) {
    const base = { ...fields, 'data-tool-select': tool, 'outlier-variable': sourceName };
    const name = String(outputName || withDataToolForm({ fileId, fields: base }, () => this._suggestDataToolOutputName(sourceName, tool))).trim();
    const form = { fileId, fields: { ...base, 'outlier-output-name': name } };
    const build = () => withDataToolForm(form, () => {
        const context = this._getOutlierContext({ quiet: true });
        if (!context) return { error: { code: 'not_available', message: i18n.t('dataToolLazyDisabled') } };
        try {
            return { context, config: this._getDataToolConfig(context.tool, context) };
        } catch (err) {
            return { error: { code: err?.code || 'invalid_arguments', message: err?.message || String(err) } };
        }
    });
    let built = build();
    // A filter designed in hertz on a lazy file needs the file's step, which is
    // measured over every row once: waited for here, as the panel waits.
    if (built.error?.code === 'dataToolFilterDesignMeasuring' && this._lazyAxisStepRuns?.size) {
        await Promise.allSettled([...this._lazyAxisStepRuns.values()]);
        built = build();
    }
    if (built.error) return built;
    const label = this._dataToolLabel?.(tool) || tool;
    const stopBusy = this._beginDataToolBusy({ message: () => i18n.t('dataToolWorking').replace('{tool}', label) });
    let result;
    try {
        result = editing
            ? await this._updateDataToolVariable(built.context, built.config, editing)
            : await this._createDataToolVariable(built.context, built.config);
    } finally {
        stopBusy();
    }
    if (!result) {
        const shown = this._dataToolMessage?.message;
        return { error: { code: 'tool_failed', message: (typeof shown === 'function' ? shown() : shown) || i18n.t('dataToolWorking').replace('{tool}', label) } };
    }
    this._syncDataTools?.();
    const text = value => (typeof value === 'function' ? value() : value) || '';
    return {
        result: {
            name: built.context.outputName,
            tool,
            from: sourceName,
            ...(editing ? { edited: editing.name } : {}),
            ...(result.renamed ? { renamed_only: true } : {}),
            ...(Number.isFinite(result.count) ? { count: result.count } : {}),
            ...(text(result.warning) ? { warning: text(result.warning) } : {}),
            ...(text(result.note) ? { note: text(result.note) } : {}),
        },
    };
};

/**
 * Runs a tool that makes a dataset (resample, xcorr, collapse) as the panel's
 * Create does, with the fields a command gave (data-tool-form.js): the form
 * is read by the panel's own _prepare…Commit, the dataset is computed and
 * registered by its _finish…Commit with `command` — a new dataset, the user's
 * draft and any dataset being edited left alone. The axis the tools measure
 * over the whole file (a lazy file, or xcorr's step) is waited for first.
 * `sourceName` '' means every variable (resample, collapse).
 * Returns `{ result }` or `{ error: { code, message } }`.
 */
proto._runFileDataToolFromFields = async function({ fileId, tool, sourceName = '', outputName = '', fields = {}, signal = null }) {
    if (!FILE_DATA_TOOLS.has(tool)) return { error: { code: 'invalid_arguments', message: `No tool "${tool}" that makes a dataset.` } };
    if (this._dataToolBusy) return { error: { code: 'busy', message: i18n.t('dataToolWorking').replace('{tool}', this._dataToolLabel?.(this._getSelectedDataTool?.()) || '') } };
    const data = this.plotManager.files.get(fileId)?.data;
    if (!data) return { error: { code: 'invalid_arguments', message: `No file ${fileId}.` } };
    const label = this._dataToolLabel?.(tool) || tool;
    const shown = value => (typeof value === 'function' ? value() : value) || '';
    const stopBusy = this._beginDataToolBusy({ message: () => i18n.t('dataToolWorking').replace('{tool}', label) });
    let done;
    try {
        try {
            if (this._isDataToolLazyData(data)) await this._lazyRealAxisSteps(data, { signal });
            else if (tool === 'xcorr') await this._xcorrMeasureAxis(data);
        } catch (err) {
            if (signal?.aborted) return { error: { code: 'cancelled', message: 'The call was cancelled.' } };
            return { error: { code: 'read_failed', message: err?.message || String(err) } };
        }
        if (signal?.aborted) return { error: { code: 'cancelled', message: 'The call was cancelled.' } };
        const base = { ...fields, 'data-tool-select': tool, 'outlier-variable': sourceName || RESAMPLE_ALL_VARIABLES };
        // The panel seeds the lag range with a quarter of the span (_seedXcorrDefaults).
        if (tool === 'xcorr' && (base['xcorr-max-lag'] === undefined || base['xcorr-max-lag'] === null)) {
            const axis = this._xcorrAxis(data);
            if (axis?.ok && axis.length > 1) base['xcorr-max-lag'] = Number((((axis.length - 1) * axis.dt) / 4).toPrecision(3));
        }
        const name = String(outputName || withDataToolForm({ fileId, fields: base }, () => this._suggestDataToolOutputName(sourceName, tool))).trim();
        const prepare = { resample: '_prepareResampleCommit', xcorr: '_prepareXcorrCommit', collapse: '_prepareCollapseCommit' }[tool];
        const finish = { resample: '_finishResampleCommit', xcorr: '_finishXcorrCommit', collapse: '_finishCollapseCommit' }[tool];
        const prepared = withDataToolForm({ fileId, fields: { ...base, 'outlier-output-name': name } }, () => this[prepare]());
        if (prepared.error) return { error: { code: prepared.error.code || 'tool_failed', message: shown(prepared.error.message) } };
        done = await this[finish](prepared, { command: true });
    } finally {
        stopBusy();
    }
    if (!done) {
        return { error: { code: 'tool_failed', message: shown(this._dataToolMessage?.message) || label } };
    }
    return {
        result: {
            file: done.fileId,
            name: done.name,
            tool,
            from: sourceName || null,
            variables: done.variables || [],
            ...(Number.isFinite(done.count) ? { count: done.count } : {}),
            ...(Number.isFinite(done.collapsed) ? { collapsed: done.collapsed } : {}),
            ...(done.peak ? { peak: done.peak } : {}),
            ...(shown(this._dataToolMessage?.message) ? { note: shown(this._dataToolMessage.message) } : {}),
        },
    };
};

/**
 * Mark the panel as working until the returned function is called. By default
 * the message waits DATA_TOOL_BUSY_DELAY_MS so a fast tool never flashes it;
 * `immediate` writes it at once, for work that is synchronous (a timer could
 * not fire while it runs) and must announce itself before it starts.
 * `message` replaces the "Computing {tool}…" line.
 */
proto._beginDataToolBusy = function(options = {}) {
    this._dataToolBusy = true;
    for (const id of ['data-tool-create', 'data-tool-create-plot', 'data-tool-clear']) {
        const button = typeof document !== 'undefined' ? document.getElementById(id) : null;
        if (button) button.disabled = true;
    }
    const tool = this._getSelectedDataTool?.() || '';
    const label = this._dataToolLabel?.(tool) || '';
    const message = typeof options.message === 'function'
        ? options.message
        : () => i18n.t('dataToolWorking').replace('{tool}', label);
    let timer = null;
    if (options.immediate) this._setOutlierMessage(message, 'busy');
    else if (typeof setTimeout === 'function') {
        timer = setTimeout(() => {
            timer = null;
            if (!this._dataToolBusy) return;
            this._setOutlierMessage(message, 'busy');
        }, DATA_TOOL_BUSY_DELAY_MS);
    }
    return () => {
        if (timer) clearTimeout(timer);
        timer = null;
        this._dataToolBusy = false;
        // The commit wrote its own verdict over the "computing" line; only a
        // line still saying "computing" is ours to take down.
        if (this._dataToolMessage?.type === 'busy') this._setOutlierMessage('', '');
        this._syncDataTools?.();
    };
};

proto._commitDataToolNow = async function(options = {}) {

    // Resampling writes a file, not a variable, so it does not pass through the
    // create/update/definition machinery below at all.
    if (this._isFileDataTool()) {
        const fileTool = this._getSelectedDataTool();
        if (fileTool === 'xcorr') return this.commitXcorrTool(options);
        if (fileTool === 'collapse') return this.commitCollapseTool(options);
        return this.commitResampleTool(options);
    }

    const editing = this._dataToolEditing;
    const context = this._getOutlierContext();
    if (!context) return null;
    let config;
    try {
        config = this._getDataToolConfig(context.tool, context);
    } catch (err) {
        this._setOutlierMessage(err?.message || String(err), 'error');
        return null;
    }

    const result = editing
        ? await this._updateDataToolVariable(context, config, editing)
        : await this._createDataToolVariable(context, config);
    if (!result) return null;

    this._clearDataToolPreview();
    if (options.plot) this._plotDataToolVariable(context.fileId, result.name);
    // The edit was committed, so the pre-edit values must NOT be put back: drop
    // the backup before leaving the editing state, which would otherwise restore
    // them over the result that was just written.
    this._dataToolEditBackup = null;
    // Back to "Choose a tool" either way: a finished transformation is a finished
    // job, and leaving the form half-populated invites a second accidental one.
    if (editing) this._exitDataToolEditing({ keepMessage: true });
    else this._clearDataToolDraft({ keepMessage: true });
    this._syncDataTools();
    return result;
};

proto._createDataToolVariable = async function(context, config) {
    if (context.lazy) {
        try {
            return await this._applyLazyDataToolCreateMode(context, config, {});
        } catch (err) {
            this._setOutlierMessage(err?.message || String(err), 'error');
            return null;
        }
    }

    const { fileId, data, sourceName, sourceVariable, outputName, tool } = context;
    try {
        if (data.variables[outputName]) throw new Error(i18n.t('outlierOutputExists').replace('{name}', outputName));
        if (outputName === sourceName) throw new Error(i18n.t('outlierOutputSameAsSource'));

        const result = await this._buildDataToolResultOffThread(sourceVariable.data, sourceVariable, {
            ...config,
            sourceName,
            targetName: outputName,
            targetMode: 'create',
        }, data);
        data.variables[outputName] = result.variable;
        this._storeDataToolDefinition(fileId, outputName, {
            name: outputName,
            tool,
            targetMode: 'create',
            sourceName,
            method: config.method,
            params: this._cloneDataToolParams(config.params),
            replacement: config.replacement,
            variable: result.variable,
        });

        this.plotManager.updateFileData(fileId, data);
        this._renderFilteredTree();
        this._setDataToolApplyMessage(result, 'created', outputName);
        return result;
    } catch (err) {
        this._setOutlierMessage(err?.message || String(err), 'error');
        return null;
    }
};

// Whether committing `config` would recompute exactly what `definition` already
// holds: same tool, source and settings. Key order does not matter; anything
// uncertain counts as changed, which only costs a recompute.
proto._dataToolConfigUnchanged = function(definition, config, sourceName, tool) {
    if (!definition || !config) return false;
    const stable = (value) => {
        if (Array.isArray(value)) return value.map(stable);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
        }
        return value;
    };
    const pick = (from) => JSON.stringify(stable({
        method: from.method ?? null,
        params: from.params ?? null,
        replacement: from.replacement || '',
        steps: from.steps ?? null,
    }));
    try {
        return definition.tool === tool
            && definition.sourceName === sourceName
            && (definition.targetMode || 'create') === 'create'
            && pick(definition) === pick(config);
    } catch (_) {
        return false;
    }
};

// Recompute an existing row in place, optionally under a new name, then refresh
// whatever was built on top of it.
proto._updateDataToolVariable = async function(context, config, editing) {
    const { fileId, data, sourceName, sourceVariable, outputName, tool } = context;
    const oldName = editing.name;
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (!definitions?.has(oldName)) {
        this._setOutlierMessage(() => i18n.t('dataToolEditingGone'), 'error');
        return null;
    }

    try {
        if (outputName !== oldName && data.variables[outputName]) {
            throw new Error(i18n.t('dataToolNameTaken').replace('{name}', outputName));
        }
        if (outputName === sourceName) throw new Error(i18n.t('outlierOutputSameAsSource'));

        // Only the name changed: the values are the ones already drawn, so there
        // is nothing to recompute and no curve to redraw — the rename relabels
        // the legend in place (see _renameVariable).
        if (!context.lazy && outputName !== oldName
            && this._dataToolConfigUnchanged(definitions.get(oldName), config, sourceName, tool)) {
            // A live preview under these same settings wrote these same values;
            // the backup it kept is dropped by the commit, never put back.
            this._renameVariable(fileId, data, oldName, outputName);
            this._renderFilteredTree();
            this._setOutlierMessage(() => i18n.t('dataToolRenamed').replace('{old}', oldName).replace('{name}', outputName), 'ok');
            return { name: outputName, tool, renamed: true };
        }

        // A lazy file's variable is a DuckDB column reference, not an array. It
        // has to be rebuilt by the lazy path or it loses that binding.
        if (context.lazy) {
            if (outputName !== oldName) this._renameDataToolVariable(fileId, data, oldName, outputName, { redraw: false });
            return await this._applyLazyDataToolCreateMode(context, config, {});
        }

        const result = await this._buildDataToolResultOffThread(sourceVariable.data, sourceVariable, {
            ...config,
            sourceName,
            targetName: outputName,
            targetMode: 'create',
        }, data);
        // Renamed only once the new values are in hand, so a recompute that
        // throws leaves the row exactly as it was.
        if (outputName !== oldName) this._renameDataToolVariable(fileId, data, oldName, outputName, { redraw: false });
        data.variables[outputName] = result.variable;
        this._storeDataToolDefinition(fileId, outputName, {
            name: outputName,
            tool,
            targetMode: 'create',
            sourceName,
            method: config.method,
            params: this._cloneDataToolParams(config.params),
            replacement: config.replacement,
            variable: result.variable,
        });
        const dependents = this._reapplyDataToolDependents(fileId, data, outputName);

        // One rebuild, from updateFileData, which restores each panel's view.
        // Rebuilding again here would capture the not-yet-restored view and pin
        // the autoranged one, throwing away the zoom the user was working at.
        this.plotManager.updateFileData(fileId, data);
        this._renderFilteredTree();
        this._setDataToolApplyMessage(result, 'updated', outputName, dependents.length);
        return result;
    } catch (err) {
        this._setOutlierMessage(err?.message || String(err), 'error');
        return null;
    }
};

// Moving a variable to a new name, and every place that refers to it by name:
// the variable map, the formula and Data Tools registries (their keys, the
// formulas that read it, the transformations sourced from it), the sign toggle,
// the selection, and any trace already drawing it. Data Tools and the formula
// editor both rename through here, so neither can leave the other's
// references pointing at a name that no longer exists.
// `options.redraw: false` is for a caller about to recompute the values and
// redraw every panel of the file anyway (updateFileData): relabelling or
// rebuilding here first would only be work thrown away.
proto._renameVariable = function(fileId, data, oldName, newName, options = {}) {
    if (!oldName || !newName || oldName === newName) return;
    const redraw = options.redraw !== false;
    // Taken while the old name still resolves: which drawn curves carry it.
    const relabel = redraw ? (this.plotManager.captureTimeseriesLabels?.(fileId, oldName) || new Map()) : new Map();
    const variable = data.variables[oldName];
    if (variable) {
        variable.name = newName;
        // A label that was just the name follows it; one of its own stays.
        if (variable.displayName === oldName) variable.displayName = newName;
        data.variables[newName] = variable;
        delete data.variables[oldName];
        this.plotManager.renameTransformCacheEntries?.(fileId, oldName, newName);
    }

    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (definitions?.has(oldName)) {
        const definition = definitions.get(oldName);
        definition.name = newName;
        definitions.delete(oldName);
        definitions.set(newName, definition);
    }
    for (const definition of definitions?.values() || []) {
        if (definition.sourceName === oldName) definition.sourceName = newName;
    }

    const derived = this.derivedByFile?.get(fileId);
    if (derived?.has(oldName)) {
        const entry = derived.get(oldName);
        entry.name = newName;
        derived.delete(oldName);
        derived.set(newName, entry);
    }
    for (const entry of derived?.values() || []) {
        if (!entry.formula) continue;
        const formula = renameFormulaReference(entry.formula, data.variables, oldName, newName);
        if (formula === entry.formula) continue;
        entry.formula = formula;
        // Same values, new spelling: nothing to recompute, only the text that
        // shows the formula (tree row, tooltip, saved session).
        for (const target of new Set([entry.variable, data.variables[entry.name]])) {
            if (!target?.derived || target.formula === undefined) continue;
            target.formula = formula;
            target.description = `Derived: ${formula}`;
        }
    }

    // A generated dataset remembers, by name, the controls that wrote a signal
    // and how it is drawn (the "Create data" page's memory): they follow the
    // name, or the page would open the signal as a formula typed by hand, a
    // plain line, for no more than a new name.
    const generated = this.files?.get(fileId)?.generated;
    for (const list of [generated?.cards, generated?.display]) {
        for (const item of list || []) if (item.name === oldName) item.name = newName;
    }

    const inverted = this.plotManager.files?.get(fileId)?.invertedVariables;
    if (inverted?.delete(oldName)) inverted.add(newName);
    if (fileId === this.activeFileId && this.selectedVariables?.delete(oldName)) this.selectedVariables.add(newName);

    for (const [panelId, plot] of this.plotManager.plots || []) {
        let touched = false;
        for (const trace of plot.traces) {
            if (trace.fileId === fileId && trace.varName === oldName) { trace.varName = newName; touched = true; }
        }
        for (const trace of plot.phaseTraces) {
            if (trace.fileId !== fileId) continue;
            for (const axis of ['x', 'y', 'z']) {
                if (trace[axis] === oldName) { trace[axis] = newName; touched = true; }
            }
        }
        if (!touched || !redraw) continue;
        // A rename changes a label, not the data: where the curves are drawn as
        // timeseries only the legend and hover text change. Anything else is
        // rebuilt, keeping the view.
        const captured = relabel.get(panelId);
        if (captured && this.plotManager.relabelTimeseriesTraces?.(panelId, captured, fileId, newName)) continue;
        this.plotManager._rebuildPanel(panelId, { preserveView: true });
    }

};

proto._renameDataToolVariable = function(fileId, data, oldName, newName, options = {}) {
    this._renameVariable(fileId, data, oldName, newName, options);
};

proto._applyLazyDataToolCreateMode = async function(context, config, options = {}) {
    // The derivative, IQR and detrend are SQL over the file; the moving
    // average, the filter, the spike detector, the fill, the interpolating
    // integral and any outlier run that interpolates are jobs writing to a sink
    // (lazy-data-tools-methods.js); hard bounds replacing with NaN keep the
    // path below.
    if (this._isLazySqlToolConfig(config)) return this._applyLazySqlToolCreateMode(context, config, options);
    if (this._isLazySinkToolConfig(config)) return this._applyLazySinkToolCreateMode(context, config, options);
    const { fileId, data, sourceName, sourceVariable, outputName, tool } = context;
    if (!this._isLazyBoundsConfig(config)) throw new Error(i18n.t('dataToolLazyDisabled'));
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    const existing = data.variables[outputName];
    const existingDefinition = definitions?.get(outputName);

    if (existing && !existingDefinition) throw new Error(i18n.t('outlierOutputExists').replace('{name}', outputName));
    if (outputName === sourceName) throw new Error(i18n.t('outlierOutputSameAsSource'));

    const definition = this._lazyDataToolDefinition(outputName, config, sourceName, 'create');
    const variable = {
        ...sourceVariable,
        name: outputName,
        // The output is a new variable, so it shows its own name (see
        // _baseDataToolVariable).
        displayName: outputName,
        data: this._replaceOutliersWithNaN(
            Array.from(sourceVariable.data || []),
            this._detectBoundsOutliers(sourceVariable.data || [], config.params)
        ),
        description: `Data tool: remove outliers from ${sourceName}; ${this._outlierDetectorDescription(config)}; nan`,
        kind: 'variable',
        derived: true,
        dataToolModified: false,
        dataTool: { ...definition, outlierCount: null },
        _duckdbCol: sourceVariable._duckdbCol,
        ...(sourceVariable._duckdbNumberFormat ? { _duckdbNumberFormat: { ...sourceVariable._duckdbNumberFormat } } : {}),
        _duckdbDataTool: definition,
    };
    delete variable.formula;
    data.variables[outputName] = variable;
    this._storeDataToolDefinition(fileId, outputName, { ...definition, variable });
    const count = await this._countLazyBoundsOutliers(data, sourceName, config.params);
    variable.dataTool.outlierCount = count;
    await this._refreshLazyDataToolOverview(data);

    this.plotManager.updateFileData(fileId, data);
    this._renderFilteredTree();
    this._syncDataTools();
    const result = { variable, count, tool, name: outputName };
    if (!options.silent) this._setDataToolApplyMessage(result, existingDefinition ? 'updated' : 'created', outputName);
    return result;
};

proto._lazyDataToolDefinition = function(name, config, sourceName, targetMode) {
    return {
        name,
        tool: 'removeOutliers',
        targetMode,
        sourceName,
        method: 'bounds',
        params: this._cloneDataToolParams(config.params),
        replacement: 'nan',
    };
};

proto._isLazyBoundsConfig = function(config) {
    return config?.tool === 'removeOutliers' && config.method === 'bounds';
};

proto._countLazyBoundsOutliers = async function(data, sourceName, params) {
    const source = data?._duckdb?.source;
    if (!source?.countOutOfBounds) return this._detectBoundsOutliers(data?.variables?.[sourceName]?.data || [], params).length;
    try {
        return await source.countOutOfBounds(data, sourceName, params);
    } catch (err) {
        console.warn('[duckdb] could not count lazy data-tool outliers:', err?.message || err);
        return null;
    }
};

proto._refreshLazyDataToolOverview = async function(data) {
    const source = data?._duckdb?.source;
    if (!source?.refreshOverview) return;
    try {
        await source.refreshOverview(data);
    } catch (err) {
        console.warn('[duckdb] could not refresh lazy data-tool overview:', err?.message || err);
    }
};

proto._setDataToolApplyMessage = function(result, action, name, dependentCount = 0) {
    const tool = result?.tool || 'removeOutliers';
    // Both tools that COUNT something say how much; the rest just name the
    // variable, because "created X" is the whole story for a derivative.
    const keyByAction = tool === 'removeOutliers'
        ? { created: 'outlierCreated', updated: 'outlierUpdated' }
        : tool === 'interpolate'
            ? { created: 'dataToolInterpolateCreated', updated: 'dataToolInterpolateUpdated' }
            : tool === 'interarrival'
                ? { created: 'dataToolInterarrivalCreated', updated: 'dataToolInterarrivalUpdated' }
                : { created: 'dataToolCreated', updated: 'dataToolUpdated' };
    const warning = result?.warning;
    // A plain note — numbers worth reading that are not a caveat.
    const plainNote = result?.note;
    this._setOutlierMessage(() => {
        const base = i18n.t(keyByAction[action] || 'dataToolUpdated')
            .replace('{count}', String(result?.count ?? 0))
            .replace('{name}', name || result?.name || '');
        const chain = dependentCount > 0
            ? i18n.t(dependentCount === 1 ? 'dataToolChainRefreshedOne' : 'dataToolChainRefreshed')
                .replace('{count}', String(dependentCount))
            : '';
        const note = typeof warning === 'function' ? warning() : (warning || '');
        const extra = typeof plainNote === 'function' ? plainNote() : (plainNote || '');
        return [base, chain, extra, note].filter(Boolean).join(' ');
    }, warning ? 'warn' : 'ok');
};

// ─── Draft, editing and the transformations table ─────────────────────────

// `Clear` on a draft, `Cancel` on an edit. Neither ever deletes a variable —
// that is the row's trash button, and conflating the two is what made the old
// Reset button unpredictable.
proto.clearDataToolForm = function() {
    if (this._dataToolEditing) this._exitDataToolEditing();
    else this._clearDataToolDraft();
    this._syncDataTools();
};

proto._clearDataToolDraft = function(options = {}) {
    this._clearDataToolPreview();
    this._exitDerivedDatasetEditing?.();
    const sourceSelect = document.getElementById('outlier-variable');
    const outputInput = document.getElementById('outlier-output-name');
    if (sourceSelect) sourceSelect.value = '';
    if (outputInput) outputInput.value = '';
    this._resetDataToolParameters();
    if (!options.keepTool) {
        const toolSelect = document.getElementById('data-tool-select');
        if (toolSelect) toolSelect.value = '';
    }
    if (!options.keepMessage) this._setOutlierMessage('', '');
};

// Every parameter control the four tools own. Read from the DOM rather than
// listed as constants here, so the defaults live in one place: the markup.
const DATA_TOOL_PARAMETER_IDS = [
    'outlier-method',
    'outlier-spike-sensitivity',
    'outlier-lower-bound',
    'outlier-upper-bound',
    'derivative-method',
    'integral-method',
    'integral-gap-policy',
    'integral-initial',
    'moving-average-window',
    'moving-average-window-slider',
    'interarrival-edge',
    'interarrival-deadband',
    'interarrival-output',
    'interarrival-placement',
    'interarrival-rate-unit',
    'interpolate-method',
    'interpolate-max-gap',
    'interpolate-max-gap-slider',
    'interpolate-edges',
    'interpolate-window',
    'interpolate-window-slider',
    'interpolate-show-added',
    'detrend-method',
    'detrend-order',
    'detrend-order-slider',
    'detrend-window',
    'detrend-window-slider',
    'filter-b',
    'filter-a',
    'filter-mode',
    'filter-causality',
    'filter-advance-a',
    'filter-advance-b',
    'filter-init',
    'filter-init-level',
    'filter-init-x',
    'filter-init-y',
    'filter-restart-gap',
    ...FILTER_DESIGN_FIELD_IDS,
    'resample-grid-mode',
    'resample-method',
    'resample-step',
    'resample-factor',
    'resample-count',
    'resample-gap-policy',
    ...XCORR_FIELD_IDS,
];

// A new transformation starts from the tool's defaults. Carrying the last run's
// sensitivity or window into the next variable silently applies a setting the
// user chose for something else — and it is invisible, because the control that
// holds it may be collapsed under a different tool.
proto._resetDataToolParameters = function() {
    if (typeof document === 'undefined') return;
    for (const id of DATA_TOOL_PARAMETER_IDS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.tagName === 'SELECT') {
            const fallback = [...el.options].find(option => option.defaultSelected) || el.options[0];
            if (fallback) el.value = fallback.value;
        } else if (el.type === 'checkbox') {
            // A checkbox carries its state in `checked`; assigning `value` would
            // leave it ticked from the previous draft.
            el.checked = el.defaultChecked;
        } else {
            el.value = el.defaultValue;
        }
    }
    document.querySelectorAll('input[name="outlier-replacement"]').forEach(input => {
        input.checked = input.defaultChecked;
    });
    document.querySelectorAll('input[name="outlier-manual-mode"]').forEach(input => {
        input.checked = input.defaultChecked;
    });
    this._setOutlierManualOps?.([], { silent: true });
    // Only the tool on screen. Both of these seed a field by MEASURING the time
    // axis, and a reset happens on every tool change: picking "Remove outliers"
    // was measuring the axis twice over for the resampler's Δt and the
    // cross-correlation's lag range, neither of which is visible. Switching to
    // either tool comes back through here and seeds it then.
    const tool = this._getSelectedDataTool?.();
    if (tool === 'resample') this._seedResampleDefaults?.();
    if (tool === 'xcorr') this._seedXcorrDefaults?.();
    if (tool === 'collapse') this._seedCollapseDefaults?.();
    this._syncOutlierMethodControls();
    this._syncMovingAverageControls();
    this._syncInterpolateControls();
    this._syncInterpolateStatus();
    this._syncDetrendControls();
    this._syncResampleControls?.();
    this._syncFilterControls?.();
};

proto._enterDataToolEditing = function(fileId, name) {
    const data = this.plotManager.files.get(fileId)?.data;
    const definition = this.dataToolVariablesByFile?.get(fileId)?.get(name);
    if (!data || !definition) return;
    const normalized = this._normalizeDataToolDefinition(definition);

    this._clearDataToolPreview();
    // An armed "delete this row?" belongs to the click before this one. Left
    // armed, the table keeps offering a ✓ that deletes a variable the user has
    // since moved on from — and the pencil can come from the tree, where the
    // armed row is not even on screen to be disarmed.
    this._dataToolPendingDelete = '';
    this._dataToolEditing = { fileId, name };
    this._dataToolRenameUnlocked = false;
    this._setOutlierMessage('', '');
    // Defaults first, so the controls this definition does not use show the tool's
    // default rather than whatever a previous draft left in them.
    this._resetDataToolParameters();
    // Two passes on purpose: the first sync repopulates the source picker for the
    // selected tool, and only then does writing `sourceName` into it stick.
    const toolSelect = document.getElementById('data-tool-select');
    if (toolSelect) toolSelect.value = normalized.tool;
    this._syncDataTools();
    this._writeDataToolForm(normalized, name);
    this._syncDataTools();
    // The pencil sits in the Transformations table, below the form it just
    // filled: bring the form up so the parameters that are now editable are the
    // thing on screen — the same courtesy the derived-dataset edit already
    // extends (derived-dataset-methods.js).
    document.querySelector?.('.data-tools-section')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
};

proto._exitDataToolEditing = function(options = {}) {
    if (!this._dataToolEditing) return;
    // A live run still computing belongs to the edit being left: without this
    // it lands after the restore below and writes the abandoned settings'
    // values into the variable, with nothing left to put them back.
    this._dataToolPreviewRun = (this._dataToolPreviewRun || 0) + 1;
    this._restoreEditedTraceValues();
    this._dataToolEditing = null;
    this._dataToolRenameUnlocked = false;
    this._dataToolRenamePrevious = '';
    this._clearDataToolDraft({ keepMessage: options.keepMessage, keepTool: options.keepTool });
};

// Push a stored definition back into the controls. Values the tool does not use
// are left alone; they are hidden anyway.
proto._writeDataToolForm = function(definition, name) {
    const set = (id, value) => {
        const el = document.getElementById(id);
        if (el && value !== undefined && value !== null) el.value = String(value);
    };
    set('data-tool-select', definition.tool);
    set('outlier-variable', definition.sourceName);
    set('outlier-output-name', name);
    const params = definition.params || {};
    if (definition.tool === 'removeOutliers') {
        set('outlier-method', definition.method);
        if (definition.method === 'bounds') {
            set('outlier-lower-bound', params.lower ?? '');
            set('outlier-upper-bound', params.upper ?? '');
        } else if (definition.method === 'manual') {
            this._setOutlierManualOps?.(params.ops || [], { silent: true });
        } else {
            set('outlier-spike-sensitivity', params.sensitivity);
        }
        document.querySelectorAll('input[name="outlier-replacement"]').forEach(input => {
            input.checked = input.value === (definition.replacement || 'nan');
        });
    } else if (definition.tool === 'derivative') {
        set('derivative-method', params.method);
    } else if (definition.tool === 'integrate') {
        set('integral-method', params.method);
        set('integral-gap-policy', params.gapPolicy);
        set('integral-initial', params.initial ?? 0);
    } else if (definition.tool === 'movingAverage') {
        set('moving-average-window', params.window);
        set('moving-average-window-slider', params.window);
    } else if (definition.tool === 'interarrival') {
        const normalized = normalizeInterarrivalParams(params);
        set('interarrival-edge', normalized.edge);
        set('interarrival-deadband', normalized.deadband);
        set('interarrival-output', normalized.output);
        set('interarrival-placement', normalized.placement);
        set('interarrival-rate-unit', normalized.rateUnit);
    } else if (definition.tool === 'detrend') {
        set('detrend-method', params.method);
        set('detrend-order', params.order);
        set('detrend-order-slider', params.order);
        set('detrend-window', params.window);
        set('detrend-window-slider', params.window);
    } else if (definition.tool === 'filter') {
        const designed = params.source === 'design' && params.design;
        set('filter-source', designed ? 'design' : 'manual');
        if (designed) {
            const design = params.design;
            set('filter-design-family', design.family);
            set('filter-design-response', design.response);
            set('filter-design-order', design.order);
            set('filter-design-order-slider', design.order);
            set('filter-design-cutoff', design.cutoff?.[0] ?? '');
            set('filter-design-cutoff-high', design.cutoff?.[1] ?? '');
            set('filter-design-ripple', design.rippleDb);
            set('filter-design-attenuation', design.attenuationDb);
        }
        // Folded back the way they were typed — see formatCoefficientBox — not
        // the padded, expanded lists the definition stores.
        set('filter-b', formatCoefficientBox(params.b || [1]));
        set('filter-a', formatCoefficientBox(params.a || [1]));
        set('filter-mode', params.mode);
        // The anchors are stored as the pair that was typed, so the equation
        // reopens in the reader's own spelling rather than the normalised one.
        const advanceA = Number(params.advanceA) || 0;
        const advanceB = Number(params.advanceB) || 0;
        const advance = Number(params.advance) || 0;
        set('filter-causality', advance === 0 && advanceA === advanceB ? 'causal' : 'nonCausal');
        set('filter-advance-a', advanceA);
        // A definition from before the anchors existed carries only `advance`,
        // which is Db with Da left at zero.
        set('filter-advance-b', advanceA || advanceB ? advanceB : advance);
        set('filter-init', params.init || 'steady');
        // The stored state is flat [x…, y…]; the panel splits it back into the
        // two boxes it was typed in.
        const stored = params.initState || [];
        const order = Math.max(0, (params.a || [1]).length - 1);
        set('filter-init-level', params.init === 'level' ? (stored[0] ?? '') : '');
        set('filter-init-x', params.init === 'past' ? stored.slice(0, order).join(', ') : '');
        set('filter-init-y', params.init === 'past' ? stored.slice(order).join(', ') : '');
        set('filter-restart-gap', params.restartGap ?? 0);
    } else if (definition.tool === 'interpolate') {
        set('interpolate-method', params.method);
        set('interpolate-max-gap', params.maxGap);
        set('interpolate-max-gap-slider', params.maxGap);
        set('interpolate-edges', params.edges);
        set('interpolate-window', params.window);
        set('interpolate-window-slider', params.window);
    }
};

// The pencil opens the field; it then becomes a check that commits the new name.
// Enter does the same, Escape puts the old one back. Committing is refused while
// the name is invalid, so the field can never be left holding a name the variable
// does not have.
proto._toggleDataToolRename = function() {
    if (!this._dataToolEditing) return;
    if (!this._dataToolRenameUnlocked) {
        this._dataToolRenamePrevious = formValue('outlier-output-name') || '';
        this._dataToolRenameUnlocked = true;
        this._syncDataTools();
        const input = document.getElementById('outlier-output-name');
        input?.focus();
        input?.select();
        return;
    }
    this._confirmDataToolRename();
};

proto._confirmDataToolRename = function() {
    if (!this._dataToolEditing) return;
    if (this._dataToolNameHint()) return;
    this._dataToolRenameUnlocked = false;
    this._dataToolRenamePrevious = '';
    this._syncDataTools();
};

proto._cancelDataToolRename = function() {
    if (!this._dataToolRenameUnlocked) return;
    const input = document.getElementById('outlier-output-name');
    if (input) input.value = this._dataToolRenamePrevious || input.value;
    this._dataToolRenameUnlocked = false;
    this._dataToolRenamePrevious = '';
    this._syncDataTools();
};

// The i18n key naming what is wrong with the name in the field, or '' when it is
// usable. Shown under the input rather than only disabling a button, so the
// reason is visible where the mistake was made.
proto._dataToolNameHint = function() {
    const name = (formValue('outlier-output-name') || '').trim();
    const sourceName = formValue('outlier-variable') || '';
    const data = this.activeFileId ? this.plotManager.files.get(this.activeFileId)?.data : null;
    if (this._isFileDataTool(this._getSelectedDataTool())) {
        if (!name) return 'dataToolNameEmpty';
        // Re-using the name of an earlier resample is how you REPLACE it, so that
        // is not a clash. Re-using the name of a file loaded from disk is.
        for (const [, entry] of this.files) {
            if (entry?.name === name && entry?.resampledFrom === undefined) return 'dataToolResampleFileNameTaken';
        }
        return '';
    }
    // Same rule as a formula variable's name (see variableNameProblem).
    const nameProblem = variableNameProblem(name);
    if (nameProblem) return nameProblem;
    if (name === sourceName) return 'outlierOutputSameAsSource';
    if (data?.variables?.[name] && name !== this._dataToolEditing?.name) return 'dataToolNameTaken';
    return '';
};

proto._syncDataToolNameHint = function() {
    const hint = document.getElementById('data-tool-name-hint');
    const input = document.getElementById('outlier-output-name');
    if (!hint || !input) return '';
    const editable = !input.disabled;
    const key = editable ? this._dataToolNameHint() : '';
    hint.hidden = !key;
    hint.textContent = key
        ? i18n.t(key).replace('{name}', (input.value || '').trim())
        : '';
    input.classList.toggle('data-tool-input-invalid', !!key);
    return key;
};

proto._isDataToolVariablePlotted = function(fileId, name) {
    for (const [, plot] of this.plotManager?.plots || []) {
        if (plot.traces?.some(trace => trace.fileId === fileId && trace.varName === name)) return true;
        if (plot.phaseTraces?.some(trace => trace.fileId === fileId
            && (trace.x === name || trace.y === name || trace.z === name))) return true;
        if (plot.stateSlots?.fileId === fileId
            && ['x', 'y', 'z'].some(axis => (plot.stateSlots[axis] || []).includes(name))) return true;
    }
    return false;
};

// Names of every transformation built, directly or not, on top of `name`.
proto._dataToolDependents = function(fileId, name) {
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (!definitions?.size || !name) return [];
    const found = [];
    const seeds = new Set([name]);
    // _orderedDataToolDefinitions is topological, so one pass reaches the whole
    // subtree: a definition is always visited after its source.
    for (const [candidate, definition] of this._orderedDataToolDefinitions(fileId)) {
        if (candidate === name || !seeds.has(definition.sourceName)) continue;
        seeds.add(candidate);
        found.push(candidate);
    }
    return found;
};

// Everything recomputed when `name` changes: the Data Tools chain and, with the
// formula machinery installed, the derived formulas reading any of it. This is
// what an edit refreshes, so it is also what the live-chain toggle counts and
// what can no longer serve as the edited variable's source.
proto._dataToolChainDependents = function(fileId, name) {
    const data = fileId ? this.plotManager?.files?.get(fileId)?.data : null;
    if (data && typeof this._variableDependents === 'function') return this._variableDependents(fileId, data, name);
    return this._dataToolDependents(fileId, name);
};

// Deletes without asking: the table arms the row and asks there, in place, so
// this runs only once the answer is yes.
proto._deleteDataToolVariable = function(fileId, name) {
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!data) return false;
    // Formulas reading it go too: they cannot be recomputed without it.
    const dependents = this._dataToolChainDependents(fileId, name);

    // Deepest first, so nothing is briefly left pointing at a missing source.
    for (const dependent of [...dependents].reverse()) this._removeDataToolVariable(fileId, data, dependent);
    this._removeDataToolVariable(fileId, data, name);

    this._refreshPlotsAfterVariableRemoval(fileId, data);
    this._clearVariableSelection?.();
    this._renderFilteredTree();
    // The count names the variables that came DOWN WITH it, not including it.
    // One message, where the delete was asked for, naming everything that went
    // (derived formulas included: they vanish from their own section otherwise
    // unexplained).
    this._setOutlierMessage(() => (dependents.length
        ? i18n.t(dependents.length === 1 ? 'dataToolDeletedWithChainOne' : 'dataToolDeletedWithChain')
            .replace('{name}', emphasize(name))
            .replace('{count}', String(dependents.length))
            .replace('{names}', emphasizeList(dependents))
        : i18n.t('dataToolDeleted').replace('{name}', emphasize(name))), 'ok');
    this._syncDataTools();
    return true;
};

// After generated variables were removed. Their curves are already off every
// panel (_removeDataToolVariableFromPlots lifts a lone timeseries curve in place
// and rebuilds the rest), so an in-memory file needs nothing more: rebuilding
// every panel of the file on top of that redrew the untouched ones, and purged
// charts Plotly still had the lift's redraw queued for, which then threw.
// A lazy file's overview does carry the variables, so it is refreshed and
// redrawn as before.
proto._refreshPlotsAfterVariableRemoval = function(fileId, data) {
    if (!data?._duckdb) {
        // Whatever still names a removed variable beyond plain traces (a state
        // animation's slots, say) is dropped, and only those panels rebuilt.
        const { panels } = this.plotManager._dropTracesForMissingVariables?.(fileId, data) || {};
        for (const panelId of panels || []) this.plotManager._rebuildPanel(panelId, { preserveView: true });
        return;
    }
    if (data._duckdb.source?.refreshOverview) {
        data._duckdb.source.refreshOverview(data).catch(err =>
            console.warn('[duckdb] could not refresh overview after data-tool delete:', err?.message || err)
        );
    }
    this.plotManager.updateFileData(fileId, data);
};

proto._removeDataToolVariable = function(fileId, data, name) {
    delete data.variables[name];
    this.plotManager.forgetVariableCache?.(fileId, name);
    // A later variable of the same name must not inherit this one's sign flip.
    this.plotManager.files?.get(fileId)?.invertedVariables?.delete(name);
    this.selectedVariables?.delete(name);
    this.derivedByFile?.get(fileId)?.delete(name);
    this._deleteDataToolDefinition(fileId, name);
    this._removeDataToolVariableFromPlots(fileId, name);
};

proto._renderDataToolTable = function() {
    const wrap = document.getElementById('data-tool-table-wrap');
    const table = document.getElementById('data-tool-table');
    if (!wrap || !table) return;
    const fileId = this.activeFileId;
    // Topological order, so a chain reads top to bottom: a variable never appears
    // above the one it was built from. Insertion order would not survive a rename,
    // which re-inserts the row at the end.
    const rows = fileId ? this._orderedDataToolDefinitions(fileId) : [];
    // Datasets derived from this file sit under the variables: same table, same
    // two buttons, a row that names a file rather than a variable.
    const datasets = fileId ? (this._derivedDatasetsOf?.(fileId) || []) : [];
    wrap.hidden = !fileId || (rows.length === 0 && datasets.length === 0);
    if (wrap.hidden) {
        table.innerHTML = '';
        return;
    }

    const editingName = this._dataToolEditing?.name || '';
    // A pending confirmation for a row that no longer exists would strand the
    // table in a state nothing can dismiss.
    const pending = this._dataToolPendingDelete;
    if (pending && !rows.some(([name]) => name === pending)
        && !datasets.some(([datasetId]) => `dataset:${datasetId}` === pending)) {
        this._dataToolPendingDelete = '';
    }
    table.innerHTML = '';
    for (const [name, definition] of rows) {
        const confirming = name === this._dataToolPendingDelete;
        const row = document.createElement('div');
        row.className = 'data-tool-row'
            + (name === editingName ? ' editing' : '')
            + (confirming ? ' confirming' : '');
        row.dataset.name = name;

        const flow = document.createElement('div');
        flow.className = 'data-tool-row-flow';
        flow.textContent = `${definition.sourceName} → ${name}`;
        flow.title = flow.textContent;

        row.appendChild(flow);
        row.appendChild(confirming
            ? this._dataToolRowConfirm(fileId, name)
            : this._dataToolRowActions(definition));
        table.appendChild(row);
    }
    for (const [datasetId, entry] of datasets) {
        const key = `dataset:${datasetId}`;
        const confirming = key === this._dataToolPendingDelete;
        const row = document.createElement('div');
        row.className = 'data-tool-row data-tool-row-dataset'
            + (this._datasetEditing?.fileId === datasetId ? ' editing' : '')
            + (confirming ? ' confirming' : '');
        row.dataset.datasetId = datasetId;
        const recipe = entry.derivedDataset || {};
        const sourceLabel = recipe.sourceName && recipe.sourceName !== RESAMPLE_ALL_VARIABLES
            ? recipe.sourceName
            : i18n.t('dataToolRowAllVariables');
        const flow = document.createElement('div');
        flow.className = 'data-tool-row-flow';
        flow.textContent = `${sourceLabel} → ${this._fileDisplayName(entry)}`;
        flow.title = `${flow.textContent}\n${this._derivedDatasetDescription?.(recipe) || ''}`;
        row.appendChild(flow);
        row.appendChild(confirming
            ? this._datasetRowConfirm(datasetId)
            : this._datasetRowActions(recipe));
        table.appendChild(row);
    }
};

proto._datasetRowActions = function(recipe) {
    const bottom = document.createElement('div');
    bottom.className = 'data-tool-row-bottom';
    const label = document.createElement('span');
    label.className = 'data-tool-row-tool';
    label.textContent = `${this._dataToolLabel(recipe.tool)} · ${i18n.t('dataToolRowDataset')}`;
    const actions = document.createElement('span');
    actions.className = 'data-tool-row-actions';
    actions.appendChild(this._dataToolRowButton('edit', '✎', 'derivedDatasetEditTitle'));
    actions.appendChild(this._dataToolRowButton('delete', '🗑', 'derivedDatasetRemoveTitle'));
    bottom.appendChild(label);
    bottom.appendChild(actions);
    return bottom;
};

proto._datasetRowConfirm = function(datasetId) {
    const dependents = this._derivedDatasetsUnder?.(datasetId) || [];
    const bottom = document.createElement('div');
    bottom.className = 'data-tool-row-bottom';
    const question = document.createElement('span');
    question.className = 'data-tool-row-question';
    question.textContent = dependents.length
        ? i18n.t('dataToolDeleteConfirmChain').replace('{count}', String(dependents.length))
        : i18n.t('derivedDatasetDeleteConfirm');
    const actions = document.createElement('span');
    actions.className = 'data-tool-row-actions';
    actions.appendChild(this._dataToolRowButton('confirm-delete', '✓', 'dataToolDeleteConfirmTitle'));
    actions.appendChild(this._dataToolRowButton('cancel-delete', '✕', 'dataToolDeleteCancelTitle'));
    bottom.appendChild(question);
    bottom.appendChild(actions);
    return bottom;
};

proto._dataToolRowActions = function(definition) {
    const bottom = document.createElement('div');
    bottom.className = 'data-tool-row-bottom';
    const label = document.createElement('span');
    label.className = 'data-tool-row-tool';
    label.textContent = this._dataToolLabel(definition.tool);
    const actions = document.createElement('span');
    actions.className = 'data-tool-row-actions';
    actions.appendChild(this._dataToolRowButton('edit', '✎', 'dataToolEditTitle'));
    actions.appendChild(this._dataToolRowButton('delete', '🗑', 'dataToolDeleteTitle'));
    bottom.appendChild(label);
    bottom.appendChild(actions);
    return bottom;
};

// The confirmation takes over the row's second line rather than opening a modal:
// the question belongs next to the thing being deleted, and a full dialog for one
// derived variable is heavier than the action deserves.
proto._dataToolRowConfirm = function(fileId, name) {
    const dependents = this._dataToolChainDependents(fileId, name);
    const bottom = document.createElement('div');
    bottom.className = 'data-tool-row-bottom';

    const question = document.createElement('span');
    question.className = 'data-tool-row-question';
    question.textContent = dependents.length
        ? i18n.t('dataToolDeleteConfirmChain').replace('{count}', String(dependents.length))
        : i18n.t('dataToolDeleteConfirm');
    // The chain is named in full on hover; the inline line only has room for a count.
    if (dependents.length) {
        question.title = emphasizedToPlain(i18n.t(dependents.length === 1 ? 'dataToolDeleteCascadeOne' : 'dataToolDeleteCascade')
            .replace('{name}', emphasize(name))
            .replace('{count}', String(dependents.length))
            .replace('{names}', emphasizeList(dependents)));
    }

    const actions = document.createElement('span');
    actions.className = 'data-tool-row-actions';
    const yes = this._dataToolRowButton('confirm-delete', i18n.t('dataToolYes'), 'dataToolDeleteTitle');
    yes.classList.add('data-tool-row-yes');
    const no = this._dataToolRowButton('cancel-delete', i18n.t('dataToolNo'), 'dataToolCancel');
    actions.appendChild(yes);
    actions.appendChild(no);

    bottom.appendChild(question);
    bottom.appendChild(actions);
    return bottom;
};

proto._dataToolRowButton = function(action, glyph, titleKey) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `tree-control-btn data-tool-row-btn data-tool-row-${action}`;
    button.dataset.action = action;
    button.title = i18n.t(titleKey);
    button.textContent = glyph;
    return button;
};

proto._dataToolLabel = function(tool) {
    return i18n.t({
        removeOutliers: 'removeOutliers',
        derivative: 'dataToolDerivative',
        integrate: 'dataToolIntegrate',
        movingAverage: 'dataToolMovingAverage',
        interpolate: 'dataToolInterpolate',
        detrend: 'dataToolDetrend',
        filter: 'dataToolFilter',
        interarrival: 'dataToolInterarrival',
        resample: 'dataToolResample',
        xcorr: 'dataToolXcorr',
        collapse: 'dataToolCollapse',
    }[tool] || 'dataTools');
};

proto._handleDataToolTableClick = function(event) {
    const button = event.target.closest('.data-tool-row-btn');
    const row = event.target.closest('.data-tool-row');
    if (!button || !row) return;
    const action = button.dataset.action;
    const datasetId = row.dataset.datasetId;
    if (datasetId) {
        const key = `dataset:${datasetId}`;
        if (action === 'edit') {
            this._dataToolPendingDelete = '';
            this._editDerivedDataset?.(datasetId);
        } else if (action === 'delete') {
            this._dataToolPendingDelete = key;
            this._renderDataToolTable();
        } else if (action === 'cancel-delete') {
            this._dataToolPendingDelete = '';
            this._renderDataToolTable();
        } else if (action === 'confirm-delete') {
            this._dataToolPendingDelete = '';
            // The row already asked; the close must not ask a second time.
            void this.removeFile(datasetId, { confirmed: true });
        }
        return;
    }
    const name = row.dataset.name;
    const fileId = this.activeFileId;
    if (!name || !fileId) return;
    if (action === 'edit') {
        this._dataToolPendingDelete = '';
        this._enterDataToolEditing(fileId, name);
    } else if (action === 'delete') {
        // Arm the row instead of deleting; only one row is ever armed.
        this._dataToolPendingDelete = name;
        this._renderDataToolTable();
    } else if (action === 'cancel-delete') {
        this._dataToolPendingDelete = '';
        this._renderDataToolTable();
    } else if (action === 'confirm-delete') {
        this._dataToolPendingDelete = '';
        this._deleteDataToolVariable(fileId, name);
    }
};

// "Create and plot": prefer a panel that already shows the source variable, so
// the new curve lands next to what it was made from.
proto._plotDataToolVariable = function(fileId, name) {
    const sourceName = formValue('outlier-variable') || '';
    let panelId = null;
    for (const [id, plot] of this.plotManager.plots) {
        if (plot.mode !== 'timeseries') continue;
        if (plot.traces.some(trace => trace.fileId === fileId && trace.varName === sourceName)) { panelId = id; break; }
        if (panelId === null && plot.traces.length) panelId = id;
    }
    if (panelId === null) panelId = document.querySelector('.layout-panel')?.dataset.id || null;
    if (panelId === null) return;
    const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
    if (!panelEl) return;
    this.plotManager.addTrace(panelId, name, panelEl);
};

// Run the tool in the compute worker when one is available, then assemble the
// result through the exact same code the synchronous path uses. Falls back to
// running in-thread whenever workers are unavailable (file://, Node harnesses,
// a crashed pool), so behaviour never depends on the transport.
proto._buildDataToolResultOffThread = async function(sourceValues, sourceVariable, config, data) {
    const pool = getComputePool();
    const runInline = () => this._buildDataToolResult(sourceValues, sourceVariable, config, data);
    if (!pool?.available) return runInline();

    const steps = (Array.isArray(config.steps) && config.steps.length)
        ? config.steps.map(step => this._normalizeDataToolStep(step))
        : [{
            tool: config.tool,
            method: config.method,
            params: config.params,
            replacement: config.replacement,
        }];

    // Copies, because posting with a transfer list neuters the buffers on this
    // side and the caller still owns the originals.
    const values = kernelShared.copyFloat64(sourceValues);
    const timeContext = this._getDataToolTimeContext(data, values.length);
    const time = {
        values: timeContext.values ? kernelShared.copyFloat64(timeContext.values) : null,
        kind: timeContext.kind,
    };
    const transfer = [values.buffer];
    if (time.values) transfer.push(time.values.buffer);

    try {
        const precomputed = await pool.run('dataTool:pipeline', { values, time, steps }, {
            transfer,
            // Last-one-wins per output variable: dragging the sensitivity slider
            // supersedes the run already in flight instead of queueing behind it.
            key: `dataTool:${config.targetName || config.sourceName || ''}`,
        });
        return this._buildDataToolResult(sourceValues, sourceVariable, config, data, precomputed);
    } catch (err) {
        if (err?.cancelled) throw err;
        if (err?.workerUnavailable) return runInline();
        throw translateKernelError(err);
    }
};

// `precomputed`, when supplied, carries values the compute worker already
// produced: { stepValues: Float64Array[], stepMeta: object[] }. The assembly
// below is then identical to the synchronous path — which is the point, so the
// worker cannot drift from the fallback.
proto._buildDataToolResult = function(sourceValues, sourceVariable, config, data, precomputed = null) {
    if (Array.isArray(config.steps) && config.steps.length) {
        return this._buildDataToolPipelineResult(sourceValues, sourceVariable, config, data, precomputed);
    }
    const pre = precomputed
        ? { values: precomputed.stepValues[0], meta: precomputed.stepMeta[0] }
        : null;
    return this._buildSingleDataToolResult(sourceValues, sourceVariable, config, data, pre);
};

proto._buildSingleDataToolResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    if (config.tool === 'derivative') return this._buildDerivativeResult(sourceValues, sourceVariable, config, data, pre);
    if (config.tool === 'integrate') return this._buildIntegralResult(sourceValues, sourceVariable, config, data, pre);
    if (config.tool === 'movingAverage') return this._buildMovingAverageResult(sourceValues, sourceVariable, config, pre);
    if (config.tool === 'interpolate') return this._buildInterpolateResult(sourceValues, sourceVariable, config, data, pre);
    if (config.tool === 'detrend') return this._buildDetrendResult(sourceValues, sourceVariable, config, data, pre);
    if (config.tool === 'filter') return this._buildFilterResult(sourceValues, sourceVariable, config, data, pre);
    if (config.tool === 'interarrival') return this._buildInterarrivalResult(sourceValues, sourceVariable, config, data, pre);
    return this._buildOutlierResult(sourceValues, sourceVariable, config, pre, data);
};

proto._buildDataToolPipelineResult = function(sourceValues, sourceVariable, config, data, precomputed = null) {
    const steps = config.steps.map(step => this._normalizeDataToolStep(step));
    let currentValues = sourceValues;
    let currentVariable = sourceVariable;
    let result = null;
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const pre = precomputed
            ? { values: precomputed.stepValues[i], meta: precomputed.stepMeta[i] }
            : null;
        result = this._buildSingleDataToolResult(currentValues, currentVariable, {
            ...step,
            sourceName: config.sourceName,
            targetName: config.targetName,
            targetMode: config.targetMode,
        }, data, pre);
        currentValues = result.variable.data;
        currentVariable = result.variable;
    }

    const last = steps[steps.length - 1];
    const {
        tool: _tool,
        sourceName: _sourceName,
        targetMode: _targetMode,
        method: _method,
        params: _params,
        replacement: _replacement,
        steps: _steps,
        ...finalDataTool
    } = result?.variable?.dataTool || {};
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: last.tool,
        method: last.method,
        params: this._cloneDataToolParams(last.params),
        replacement: last.replacement,
    }, currentValues, {
        ...finalDataTool,
        steps: steps.map(step => this._cloneDataToolParams(step)),
    });
    if (config.targetMode === 'create') variable.description = this._dataToolDescription({ ...config, steps });
    return { ...result, variable, tool: last.tool, name: config.targetName };
};

proto._baseDataToolVariable = function(sourceValues, sourceVariable, config, values, extraDataTool = {}) {
    const variable = {
        ...sourceVariable,
        name: config.targetName,
        data: values,
        // A display name belongs to the variable that carries it. Formats that
        // set one — pandas pickles, netCDF, audio — were having it copied onto
        // the tool's OUTPUT by the spread above, so a signal the user had just
        // named appeared in the tree and the legend under the name of the
        // signal it came from. Modifying a variable in place keeps its label;
        // writing a new one gives it the name the user typed.
        displayName: config.targetMode === 'create' ? config.targetName : sourceVariable.displayName,
        description: config.targetMode === 'create'
            ? this._dataToolDescription(config)
            : sourceVariable.description,
        kind: 'variable',
        dataType: this.parser._detectDataType(values, 'variable'),
        isConstant: this.parser._isConstantValues(values),
        interpolation: sourceVariable.interpolation || 'linear',
        derived: config.targetMode === 'create' ? true : !!sourceVariable.derived,
        dataToolModified: config.targetMode === 'modify',
        dataTool: {
            tool: config.tool,
            sourceName: config.sourceName,
            targetMode: config.targetMode,
            method: config.method || null,
            params: this._cloneDataToolParams(config.params),
            ...extraDataTool,
        },
    };
    if (config.replacement) variable.dataTool.replacement = config.replacement;
    // Copied from an interarrival source by the spread above: a smoothed or
    // filled version of it is a curve again, not a series of events.
    if (config.tool !== 'interarrival') {
        delete variable.eventSamples;
        delete variable.heldSteps;
    }
    if (config.targetMode === 'create') {
        delete variable._duckdbCol;
        delete variable._duckdbNumberFormat;
        delete variable._duckdbDataTool;
        delete variable.formula;
    }
    return variable;
};

proto._buildOutlierResult = function(sourceValues, sourceVariable, config, pre = null, data = null) {
    const values = kernelShared.asFloat64(sourceValues);
    // The manual method names its rows by their time (manualRowX), so it reads
    // the time axis the worker is handed too.
    const time = config.method === 'manual' ? this._getDataToolTimeContext(data, values.length) : null;
    const outlierIndexes = pre ? pre.meta.outlierIndexes : this._detectOutlierIndexes(values, config.method, config.params, time);
    const cleaned = pre
        ? pre.values
        : (config.replacement === 'interpolate'
            ? this._interpolateOutliers(values, outlierIndexes)
            : this._replaceOutliersWithNaN(values, outlierIndexes));
    const variable = this._baseDataToolVariable(values, sourceVariable, {
        ...config,
        tool: 'removeOutliers',
    }, cleaned, {
        method: config.method,
        replacement: config.replacement,
        outlierCount: outlierIndexes.length,
        outlierIndexes,
    });
    return { variable, count: outlierIndexes.length, tool: 'removeOutliers', name: config.targetName };
};

proto._buildDerivativeResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre ? { values: pre.values } : this._computeDerivativeValues(sourceValues, data, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'derivative',
    }, result.values, { method: config.params.method });
    return { variable, count: result.values.length, tool: 'derivative', name: config.targetName };
};

proto._buildIntegralResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre ? { ...pre.meta, values: pre.values } : this._computeIntegralValues(sourceValues, data, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'integrate',
    }, result.values, {
        method: config.params.method,
        gapPolicy: config.params.gapPolicy,
        initial: config.params.initial,
        negativeDtCount: result.negativeDtCount,
        gapCount: result.gapCount,
        nanSegmentCount: result.nanSegmentCount,
        uncoveredTime: result.uncoveredTime,
        hasNominalStep: result.hasNominalStep,
    });
    // A function, not a string: the panel re-renders it on a language switch,
    // and the counts it reads live on `result` rather than in baked text.
    const warning = () => this._integralWarning(result, config.params);
    return {
        variable,
        count: result.values.length,
        tool: 'integrate',
        name: config.targetName,
        warning: warning() ? warning : '',
    };
};

// A gap changes the answer, so it cannot stay silent — that silence is the bug
// this tool had.
//
// The quantity is how much of the span the file has no data for. It is the same
// number under every policy, because it describes the FILE; what each policy
// changes is the sentence after it, which says what was done about it. Counting
// gaps and invalid segments separately, as this did at first, made the reader
// decode two internal categories to answer one question: how much of my
// integral was not measured.
proto._integralWarning = function(result, params = {}) {
    const parts = [];
    if (result.negativeDtCount > 0) {
        parts.push(i18n.t('dataToolNegativeDtWarning').replace('{count}', String(result.negativeDtCount)));
    }
    const holes = (result.gapCount || 0) + (result.nanSegmentCount || 0);
    if (holes > 0) {
        const key = params.gapPolicy === 'interpolate'
            ? 'dataToolIntegralGapWarningInterpolate'
            : (params.gapPolicy === 'propagate'
                ? 'dataToolIntegralGapWarningPropagate'
                : 'dataToolIntegralGapWarningZero');
        parts.push(i18n.t(key).replace('{time}', this._formatUncoveredTime(result)));
    }
    return parts.join(' ');
};

// Only a datetime axis measures the uncovered span in seconds, so only there is
// a duration ("22 min", "1 h 20 min", "2 d 5 h") a true statement. A numeric
// axis carries whatever unit its column had, and an index axis counts rows —
// formatting either as a duration would invent hours out of row numbers.
proto._formatUncoveredTime = function(result) {
    const amount = Number(result?.uncoveredTime);
    if (!Number.isFinite(amount)) return '?';
    if (result?.timeKind === 'datetime') return formatNaturalDuration(amount);
    if (result?.timeKind === 'index') {
        return i18n.t(amount === 1 ? 'dataToolIntegralGapSample' : 'dataToolIntegralGapSamples')
            .replace('{n}', String(amount));
    }
    return String(Number(amount.toPrecision(6)));
};

proto._buildInterpolateResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre
        ? { ...pre.meta, values: pre.values }
        : this._computeInterpolatedValues(sourceValues, data, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'interpolate',
    }, result.values, {
        method: config.params.method,
        maxGap: config.params.maxGap,
        edges: config.params.edges,
        window: config.params.window,
        filledCount: result.filledCount,
        filledRuns: result.filledRuns,
        skippedCount: result.skippedCount,
        skippedRuns: result.skippedRuns,
        missingCount: result.missingCount,
    });
    const warning = () => this._interpolateWarning(result);
    return {
        variable,
        // The headline number is what the tool DID, not how long the series is:
        // "filled 412 samples" is the fact the user is checking.
        count: result.filledCount,
        tool: 'interpolate',
        name: config.targetName,
        warning: warning() ? warning : '',
    };
};

// What was deliberately left missing, and why. A gap limit that quietly refuses
// to fill anything is worse than no limit at all, so the panel says so.
proto._interpolateWarning = function(result) {
    const parts = [];
    if (result.skippedRuns > 0) {
        parts.push(i18n.t(result.skippedRuns === 1 ? 'dataToolInterpolateSkippedOne' : 'dataToolInterpolateSkipped')
            .replace('{runs}', String(result.skippedRuns))
            .replace('{count}', String(result.skippedCount))
            .replace('{longest}', String(result.longestSkipped)));
    }
    // Row numbers and time coincide only on a regular axis; where they do not,
    // saying which one was used is the difference between a bridge that lands
    // where it should and one that merely looks plausible.
    if (result.filledCount > 0 && result.usedTimeAxis === false) {
        parts.push(i18n.t('dataToolInterpolateIndexAxis'));
    }
    return parts.join(' ');
};

proto._buildDetrendResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre
        ? { ...pre.meta, values: pre.values }
        : this._computeDetrendValues(sourceValues, data, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'detrend',
    }, result.values, {
        method: config.params.method,
        order: result.order,
        window: config.params.window,
        slope: result.slope,
        fitPoints: result.fitPoints,
    });
    const warning = () => this._detrendNote(result, config.params);
    return {
        variable,
        count: result.values.length,
        tool: 'detrend',
        name: config.targetName,
        warning: warning() ? warning : '',
    };
};

// The drift that was taken out, in the file's own units per second. A detrend is
// the one transformation whose effect is hard to read off the plot afterwards —
// the result looks like a signal with no trend either way — so the number that
// was removed is worth stating.
proto._detrendNote = function(result, params = {}) {
    if (!Number.isFinite(result?.slope)) return '';
    if (params.method !== 'linear') return '';
    const perUnit = result.usedTimeAxis ? 'dataToolDetrendSlope' : 'dataToolDetrendSlopePerSample';
    return i18n.t(perUnit).replace('{slope}', formatSignificant(result.slope));
};

proto._buildFilterResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre
        ? { ...pre.meta, values: pre.values }
        : this._computeFilteredValues(sourceValues, data, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'filter',
    }, result.values, {
        mode: config.params.mode,
        source: config.params.source || 'manual',
        b: [...config.params.b],
        a: [...config.params.a],
        sos: config.params.sos ? config.params.sos.map(section => [...section]) : undefined,
        design: config.params.design ? this._cloneDataToolParams(config.params.design) : undefined,
        advance: config.params.advance,
        advanceA: config.params.advanceA,
        advanceB: config.params.advanceB,
        init: config.params.init,
        initState: [...(config.params.initState || [])],
        restartGap: config.params.restartGap,
        segments: result.segments,
        restarts: result.restarts,
        carriedBreaks: result.carriedBreaks,
        filteredCount: result.filteredCount,
        skippedCount: result.skippedCount,
        irregular: result.irregular,
    });
    const warning = () => this._filterNote(result);
    return {
        variable,
        count: result.filteredCount,
        tool: 'filter',
        name: config.targetName,
        warning: warning() ? warning : '',
    };
};

// What the run had to work around. Both facts change how the result should be
// read, and neither is visible on the plot: a restart spends a settling
// transient, and an irregular axis means the cut-off is not a frequency.
proto._filterNote = function(result) {
    const parts = [];
    if (result?.restarts > 1) {
        parts.push(i18n.t('dataToolFilterSegments')
            .replace('{segments}', String(result.restarts))
            .replace('{count}', String(result.skippedCount)));
    }
    if (result?.carriedBreaks > 0) {
        parts.push(i18n.t(result.carriedBreaks === 1 ? 'dataToolFilterCarriedOne' : 'dataToolFilterCarried')
            .replace('{count}', String(result.carriedBreaks)));
    }
    if (result?.advanceDropped > 0) {
        const key = result.advance < 0 ? 'dataToolFilterAdvanceDelayed' : 'dataToolFilterAdvanceDropped';
        parts.push(i18n.t(result.advanceDropped === 1 ? `${key}One` : key)
            .replace('{count}', String(result.advanceDropped)));
    }
    if (result?.irregular) parts.push(i18n.t('dataToolFilterAxisIrregular'));
    return parts.join(' ');
};

proto._buildMovingAverageResult = function(sourceValues, sourceVariable, config, pre = null) {
    const values = pre ? pre.values : this._computeMovingAverageValues(sourceValues, config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'movingAverage',
    }, values, { window: config.params.window });
    return { variable, count: values.length, tool: 'movingAverage', name: config.targetName };
};

proto._buildInterarrivalResult = function(sourceValues, sourceVariable, config, data, pre = null) {
    const result = pre ? { ...pre.meta, values: pre.values } : this._computeInterarrivalValues(sourceValues, data, config.params);
    const { values, ...report } = result;
    const params = normalizeInterarrivalParams(config.params);
    const variable = this._baseDataToolVariable(sourceValues, sourceVariable, {
        ...config,
        tool: 'interarrival',
        outputUnit: this._interarrivalOutputUnit(data, params, sourceVariable),
    }, values, this._interarrivalDataTool(params, report));
    this._markInterarrivalVariable(variable, params);
    return {
        variable,
        count: report.intervalCount ?? 0,
        tool: 'interarrival',
        name: config.targetName,
        report,
        warning: this._interarrivalWarning(report),
        note: () => this._interarrivalNote(report, data, sourceVariable),
    };
};

// What an interarrival output carries on `dataTool`, in memory and lazy alike.
proto._interarrivalDataTool = function(params = {}, report = null) {
    const normalized = normalizeInterarrivalParams(params);
    return {
        ...normalized,
        risingCount: report?.risingCount ?? null,
        fallingCount: report?.fallingCount ?? null,
        edgeCount: report?.edgeCount ?? null,
        intervalCount: report?.intervalCount ?? null,
        negativeDtCount: report?.negativeDtCount ?? null,
        meanDt: report?.meanDt ?? null,
        minDt: report?.minDt ?? null,
        maxDt: report?.maxDt ?? null,
        meanRate: report?.meanRate ?? null,
        minRate: report?.minRate ?? null,
        maxRate: report?.maxRate ?? null,
        minJump: report?.minJump ?? null,
        maxJump: report?.maxJump ?? null,
        droppedIntervals: report?.droppedIntervals ?? null,
    };
};

// At the edge the output is NaN everywhere but there: a line between those
// samples would never be drawn, so the plot shows each of them as a dot. Held,
// it is a staircase: each value covers the interval it was measured over, so
// it is drawn as stairs.
proto._markInterarrivalVariable = function(variable, params = {}) {
    const held = normalizeInterarrivalParams(params).placement === 'hold';
    delete variable.eventSamples;
    delete variable.heldSteps;
    if (held) variable.heldSteps = true;
    else variable.eventSamples = true;
    variable.interpolation = 'linear';
    return variable;
};

// The unit of the time axis as the kernel measures intervals on it: seconds
// on a date/time axis, the axis's own unit on a numeric one (seconds when it
// names none), none on a sample index.
proto._interarrivalUnit = function(data) {
    // The axis as the kernel reads it: a lazy file with no time column of its
    // own counts rows.
    const kind = this._isDataToolLazyData(data) && this._lazyToolTimeAxis
        ? this._lazyToolTimeAxis(data).kind
        : this._getDataToolTimeContext(data, NaN).kind;
    if (kind === 'index') return '';
    if (kind === 'datetime') return 's';
    const timeName = data?.metadata?.timeName;
    const unit = this._bracketUnit((timeName && data?.variables?.[timeName]?.description) || '');
    return unit || 's';
};

// The unit inside a description's first bracket — "Energy [kWh]" → "kWh" —
// read the way the plot reads it (a Dymola "unit|displayUnit:#…" keeps its
// display unit).
proto._bracketUnit = function(description) {
    const match = String(description || '').match(/\[([^\]]+)\]/);
    const unit = match ? match[1].split(':#')[0].split('|').pop().trim() : '';
    return unit && !unit.startsWith('#') ? unit : '';
};

// Whether intervals on this axis are seconds, so a rate can be scaled to per
// minute or per hour. On a numeric axis in another unit it stays per that unit.
proto._interarrivalAxisInSeconds = function(data) {
    return this._interarrivalUnit(data) === 's';
};

// The unit of the output: the axis's for an interval; for a rate, the
// source's per the axis's — "kWh" per hour reads as "kW", the power a meter's
// energy register stands for.
proto._interarrivalOutputUnit = function(data, params = {}, sourceVariable = null) {
    const normalized = normalizeInterarrivalParams(params);
    const timeUnit = this._interarrivalUnit(data);
    if (normalized.output !== 'rate') return timeUnit;
    const source = this._bracketUnit(sourceVariable?.description || '');
    const per = !timeUnit ? 'sample' : (timeUnit === 's' ? normalized.rateUnit : timeUnit);
    if (per === 'h') {
        const energy = source.match(/^([kMGT]?W)\s*[.·⋅*]?\s*h$/);
        if (energy) return energy[1];
    }
    return source ? `${source}/${per}` : `1/${per}`;
};

proto._interarrivalEdgeLabel = function(edge) {
    return i18n.t({ rising: 'dataToolInterarrivalRisingShort', falling: 'dataToolInterarrivalFallingShort' }[edge]
        || 'dataToolInterarrivalBothShort');
};

// No interval at all: fewer than two edges of the kind asked for.
proto._interarrivalWarning = function(report) {
    if (!report || (report.intervalCount ?? 0) > 0) return '';
    return () => i18n.t('dataToolInterarrivalNoInterval')
        .replace('{edges}', this._interarrivalEdgeLabel(report.edge))
        .replace('{count}', String(report.edgeCount ?? 0));
};

// The run in a line or two: how many edges, the intervals (or the rate: its
// mean over the whole span, weighted by time, and its range), and what looks
// wrong — jumps of very different sizes, time going backwards, intervals too
// long to hold.
proto._interarrivalNote = function(report, data, sourceVariable = null) {
    if (!report || !(report.intervalCount > 0)) return '';
    const params = normalizeInterarrivalParams(report);
    const parts = [];
    if (params.output === 'rate') {
        const unit = this._interarrivalOutputUnit(data, params, sourceVariable);
        const format = (value) => (Number.isFinite(value) ? `${formatSignificant(value, 4)}${unit ? ` ${unit}` : ''}` : '—');
        parts.push(i18n.t('dataToolInterarrivalRateSummary')
            .replace('{edges}', String(report.edgeCount ?? 0))
            .replace('{mean}', format(report.meanRate))
            .replace('{min}', format(report.minRate))
            .replace('{max}', format(report.maxRate)));
    } else {
        const unit = this._interarrivalUnit(data);
        const format = (value) => {
            if (!Number.isFinite(value)) return '—';
            if (unit === 's') return formatNaturalDuration(value);
            const text = formatSignificant(value, 4);
            return unit ? `${text} ${unit}` : text;
        };
        parts.push(i18n.t('dataToolInterarrivalSummary')
            .replace('{edges}', String(report.edgeCount ?? 0))
            .replace('{mean}', format(report.meanDt))
            .replace('{min}', format(report.minDt))
            .replace('{max}', format(report.maxDt)));
    }
    // A counter that always moves by one step and sometimes by several has
    // missed updates and caught up: the rate stays right, the timing of the
    // steps in between is lost.
    if (report.minJump > 0 && report.maxJump >= 1.5 * report.minJump) {
        parts.push(i18n.t('dataToolInterarrivalJumps')
            .replace('{min}', formatSignificant(report.minJump, 4))
            .replace('{max}', formatSignificant(report.maxJump, 4)));
    }
    if (report.negativeDtCount > 0) {
        parts.push(i18n.t('dataToolInterarrivalNegative').replace('{count}', String(report.negativeDtCount)));
    }
    if (report.droppedIntervals > 0) {
        parts.push(i18n.t('dataToolInterarrivalDropped').replace('{count}', String(report.droppedIntervals)));
    }
    return parts.join(' ');
};

proto._interarrivalDescription = function(params = {}, outputUnit = '') {
    const normalized = normalizeInterarrivalParams(params);
    const edges = { rising: 'rising edges', falling: 'falling edges' }[normalized.edge] || 'edges';
    const band = normalized.deadband > 0 ? `; deadband ${normalized.deadband}` : '';
    const placed = normalized.placement === 'hold' ? '; held over each interval' : '; at each edge';
    return `${edges}${band}${placed}${outputUnit ? ` [${outputUnit}]` : ''}`;
};

proto._dataToolDescription = function(config) {
    if (Array.isArray(config.steps) && config.steps.length) {
        const labels = config.steps.map(step => this._dataToolStepLabel(step)).join(' -> ');
        return `Data tool: ${labels} of ${config.sourceName}`;
    }
    if (config.tool === 'derivative') {
        return config.params.method === 'difference'
            ? `Data tool: difference of ${config.sourceName}`
            : `Data tool: derivative of ${config.sourceName}; ${config.params.method}`;
    }
    if (config.tool === 'integrate') {
        const initial = config.params.initial || 0;
        const from = initial ? `; from ${initial}` : '';
        const what = config.params.method === 'sum' ? 'cumulative sum' : 'integral';
        const method = config.params.method === 'sum' ? '' : `; ${config.params.method}`;
        return `Data tool: ${what} of ${config.sourceName}${method}${from}; missing data: ${config.params.gapPolicy}`;
    }
    if (config.tool === 'movingAverage') {
        return `Data tool: moving average of ${config.sourceName}; window ${config.params.window}`;
    }
    if (config.tool === 'interpolate') {
        return `Data tool: fill NaN in ${config.sourceName}; ${this._interpolateDescription(config.params)}`;
    }
    if (config.tool === 'detrend') {
        return `Data tool: detrend ${config.sourceName}; ${this._detrendDescription(config.params)}`;
    }
    if (config.tool === 'filter') {
        return `Data tool: filter ${config.sourceName}; ${this._filterDescription(config.params)}`;
    }
    if (config.tool === 'interarrival') {
        const what = normalizeInterarrivalParams(config.params).output === 'rate'
            ? `mean rate between edges of ${config.sourceName}`
            : `interarrival time of ${config.sourceName}`;
        return `Data tool: ${what}; ${this._interarrivalDescription(config.params, config.outputUnit || '')}`;
    }
    return `Data tool: remove outliers from ${config.sourceName}; ${this._outlierDetectorDescription(config)}; ${config.replacement}`;
};

proto._interpolateDescription = function(params = {}) {
    const limit = params.maxGap >= INTERPOLATE_MAX_GAP_UNLIMITED ? 'any length' : `up to ${params.maxGap} samples`;
    const window = params.method === 'smooth' ? `, window ${params.window}` : '';
    const edges = params.edges === 'hold' ? ', ends held' : '';
    return `${params.method}${window}; gaps ${limit}${edges}`;
};

proto._detrendDescription = function(params = {}) {
    if (params.method === 'polynomial') return `polynomial order ${params.order}`;
    if (params.method === 'movingAverage') return `moving-average baseline, window ${params.window}`;
    if (params.method === 'firstSample') return 'first sample';
    if (params.method === 'mean') return 'mean';
    return 'least-squares line';
};

proto._dataToolStepLabel = function(step) {
    if (step.tool === 'derivative') return step.params.method === 'difference' ? 'difference' : `derivative (${step.params.method})`;
    if (step.tool === 'integrate' && step.params.method === 'sum') return `cumulative sum (gaps: ${step.params.gapPolicy})`;
    if (step.tool === 'integrate') return `integral (${step.params.method}, gaps: ${step.params.gapPolicy})`;
    if (step.tool === 'movingAverage') return `moving average (window ${step.params.window})`;
    if (step.tool === 'interpolate') return `fill missing (${this._interpolateDescription(step.params)})`;
    if (step.tool === 'detrend') return `detrend (${this._detrendDescription(step.params)})`;
    if (step.tool === 'filter') return `filter (${this._filterDescription(step.params)})`;
    if (step.tool === 'interarrival') {
        const what = normalizeInterarrivalParams(step.params).output === 'rate' ? 'mean rate between edges' : 'interarrival time';
        return `${what} (${this._interarrivalDescription(step.params)})`;
    }
    return `remove outliers (${this._outlierDetectorDescription(step)}; ${step.replacement})`;
};

// ─── Data Tools math ──────────────────────────────────────────────────────
// The algorithms themselves live in src/compute/kernels/, which is pure,
// DOM-free and importable from a worker. What stays here is the app-facing
// surface: reading the time context off the parsed file and turning a kernel
// error code back into a translated message.
//
// These synchronous entry points are still the fallback (and what
// scripts/test-data-tools.mjs exercises); applyDataTool prefers the worker.

proto._computeDerivativeValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    return computeDerivative(sourceValues, time, params);
};

proto._computeIntegralValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    return computeIntegral(sourceValues, time, params);
};

proto._computeMovingAverageValues = function(sourceValues, params = {}) {
    return computeMovingAverage(sourceValues, params);
};

proto._computeInterpolatedValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    return fillMissingValues(sourceValues, time, params);
};

proto._computeDetrendValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    return computeDetrend(sourceValues, time, params);
};

proto._computeFilteredValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    try {
        return applyFilter(sourceValues, { ...params, time });
    } catch (err) {
        throw translateKernelError(err);
    }
};

proto._computeInterarrivalValues = function(sourceValues, data, params = {}) {
    const time = this._getDataToolTimeContext(data, sourceValues?.length || 0);
    return computeInterarrival(sourceValues, time, params);
};

proto._getDataToolTimeContext = function(data, expectedLength) {
    const timeName = data?.metadata?.timeName;
    const timeVariable = (timeName && data?.variables?.[timeName])
        || Object.values(data?.variables || {}).find(v => v.kind === 'abscissa')
        || null;
    const values = timeVariable?.data && timeVariable.data.length === expectedLength
        ? timeVariable.data
        : null;
    const metaKind = data?.metadata?.timeKind || timeVariable?.timeKind || '';
    const kind = metaKind === 'datetime'
        ? 'datetime'
        : (metaKind === 'index' || timeVariable?.timeStepMode === 'index' ? 'index' : 'numeric');
    return { values, kind };
};

proto._dataToolDelta = function(time, a, b) {
    return kernelShared.timeDelta(kernelShared.normalizeTimeContext(time), a, b);
};

proto._detectOutlierIndexes = function(values, method, params = {}, time = null) {
    try {
        return detectOutlierIndexes(values, method, params, time);
    } catch (err) {
        throw translateKernelError(err);
    }
};

// Hard bounds over an array: the overview of a lazy file (whose exact count
// is SQL, _countLazyBoundsOutliers), or a definition restored without a file.
proto._detectBoundsOutliers = function(values, params = {}) {
    return this._detectOutlierIndexes(values, 'bounds', params);
};

proto._replaceOutliersWithNaN = function(values, outlierIndexes) {
    return replaceOutliersWithNaN(values, outlierIndexes);
};

proto._interpolateOutliers = function(values, outlierIndexes) {
    return interpolateOutliers(values, outlierIndexes);
};

proto._getOutlierContext = function(options = {}) {
    const fileId = formFileId(this);
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    const tool = this._getSelectedDataTool();
    const sourceName = formValue('outlier-variable') || '';
    const outputName = (formValue('outlier-output-name') || '').trim();
    const sourceVariable = data?.variables?.[sourceName];
    const lazy = this._isDataToolLazyData(data);
    if (!tool || !fileId || !data || !sourceVariable) {
        if (!options.quiet) this._setOutlierMessage(() => i18n.t('outlierLoadFileFirst'), 'error');
        return null;
    }
    if (!outputName) {
        if (!options.quiet) this._setOutlierMessage(() => i18n.t('dataToolOutputNameRequired'), 'error');
        return null;
    }
    if (lazy && !this._isDataToolAvailableForData(tool, data)) {
        if (!options.quiet) this._setOutlierMessage(() => i18n.t('dataToolLazyDisabled'), 'error');
        return null;
    }
    return { fileId, data, sourceName, sourceVariable, outputName, targetMode: 'create', tool, lazy };
};

proto._getOutlierConfig = function() {
    return this._getDataToolConfig('removeOutliers');
};

proto._getDataToolConfig = function(tool = this._getSelectedDataTool(), context = null) {
    const fileId = formFileId(this);
    const data = context?.data || (fileId ? this.plotManager.files.get(fileId)?.data : null);
    if (tool === 'derivative') {
        const method = formValue('derivative-method') || 'centered';
        return { tool, params: { method: DERIVATIVE_METHODS.has(method) ? method : 'centered' } };
    }
    if (tool === 'integrate') {
        const method = formValue('integral-method') || 'trapezoidal';
        const gapPolicy = formValue('integral-gap-policy') || 'zero';
        const initial = Number(formValue('integral-initial'));
        return {
            tool,
            params: {
                method: INTEGRAL_METHODS.has(method) ? method : 'trapezoidal',
                gapPolicy: INTEGRAL_GAP_POLICIES.has(gapPolicy) ? gapPolicy : 'zero',
                initial: Number.isFinite(initial) ? initial : 0,
            },
        };
    }
    if (tool === 'movingAverage') {
        const sourceVariable = context?.sourceVariable
            || data?.variables?.[formValue('outlier-variable') || ''];
        const max = this._dataToolSeriesLength(data, sourceVariable) || 201;
        return { tool, params: { window: this._normalizeMovingAverageWindow(formValue('moving-average-window'), max) } };
    }
    if (tool === 'interpolate') {
        return {
            tool,
            params: normalizeInterpolateParams({
                method: formValue('interpolate-method'),
                maxGap: formValue('interpolate-max-gap'),
                edges: formValue('interpolate-edges'),
                window: formValue('interpolate-window'),
            }),
        };
    }
    if (tool === 'detrend') {
        const method = formValue('detrend-method');
        return {
            tool,
            params: normalizeDetrendParams({
                method: DETREND_METHODS.has(method) ? method : 'linear',
                order: formValue('detrend-order'),
                window: formValue('detrend-window'),
            }),
        };
    }
    if (tool === 'interarrival') {
        const raw = formValue('interarrival-deadband');
        const deadband = raw === '' || raw === undefined || raw === null ? 0 : Number(raw);
        // A negative or unreadable band is a typo, not "no band": refusing it
        // says so, where clamping it to 0 would time every change silently.
        if (!Number.isFinite(deadband) || deadband < 0) throw new Error(i18n.t('dataToolInterarrivalDeadbandInvalid'));
        return {
            tool,
            params: normalizeInterarrivalParams({
                edge: formValue('interarrival-edge'),
                deadband,
                output: formValue('interarrival-output'),
                placement: formValue('interarrival-placement'),
                // Per minute or per hour only means something when the axis
                // counts seconds; on any other axis the rate is per its unit.
                rateUnit: this._interarrivalAxisInSeconds(data)
                    ? formValue('interarrival-rate-unit')
                    : 's',
            }),
        };
    }
    if (tool === 'filter') return this._getFilterConfig();
    if (tool === 'resample') return this._getResampleConfig();
    if (tool === 'xcorr') return this._getXcorrConfig();
    if (tool === 'collapse') return this._getCollapseConfig();

    const method = this._getOutlierDetectorMethod();
    const params = this._getOutlierParams(method);
    const replacement = this._getOutlierReplacementMethod();
    return { tool: 'removeOutliers', method, params, replacement };
};

proto._tryReadOutlierConfig = function() {
    return this._tryReadDataToolConfig();
};

proto._tryReadDataToolConfig = function() {
    try {
        return this._getDataToolConfig();
    } catch {
        return null;
    }
};

proto._getSelectedDataTool = function() {
    const value = formValue('data-tool-select');
    return DATA_TOOLS.has(value) || FILE_DATA_TOOLS.has(value) ? value : '';
};

proto._isFileDataTool = function(tool = this._getSelectedDataTool()) {
    return FILE_DATA_TOOLS.has(tool);
};

proto._isDataToolAvailableForData = function(tool, data) {
    if (!this._isDataToolLazyData(data)) return DATA_TOOLS.has(tool) || FILE_DATA_TOOLS.has(tool);
    // A lazy file's variables are DuckDB expressions, not arrays: the tools
    // written as SQL over the file (hard bounds, IQR, derivative, integral,
    // detrend) and those the chunked executor runs (moving average, filter,
    // spikes, fill, the interpolating policies) work on one; the resample and
    // the collapse make lazy datasets, the cross-correlation reads the two
    // columns whole up to a budget (docs/any-size-files.md).
    return LAZY_DATA_TOOLS.has(tool);
};

proto._getOutlierDetectorMethod = function() {
    const value = formValue('outlier-method');
    return OUTLIER_METHODS.has(value) ? value : 'spike';
};

proto._getOutlierParams = function(method) {
    if (method === 'bounds') {
        const lower = this._optionalNumberFromInput('outlier-lower-bound');
        const upper = this._optionalNumberFromInput('outlier-upper-bound');
        if (lower === null && upper === null) throw new Error(i18n.t('outlierBoundsMissing'));
        if (lower !== null && upper !== null && lower > upper) throw new Error(i18n.t('outlierBoundsInvalid'));
        return { lower, upper };
    }
    if (method === 'iqr') return { factor: this._getOutlierIqrFactor() };
    if (method === 'manual') {
        const ops = normalizeManualOps(this._outlierManualOps);
        // Nothing picked yet is not a selection of no rows: there is nothing to
        // create, and the panel says how to pick.
        if (!ops.length) throw new Error(i18n.t('outlierManualEmpty'));
        return { ops };
    }
    return { sensitivity: this._getOutlierSensitivity() };
};

proto._optionalNumberFromInput = function(id) {
    const raw = formValue(id);
    if (raw === '' || raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
};

proto._getOutlierIqrFactor = function() {
    return this._positiveNumber(formValue('outlier-iqr-factor'), 1.5);
};

proto._getOutlierSensitivity = function() {
    const value = Number(formValue('outlier-spike-sensitivity'));
    if (!Number.isFinite(value)) return 6;
    return kernelShared.normalizeSensitivity(value);
};

proto._getOutlierReplacementMethod = function() {
    const value = formRadio('outlier-replacement');
    return OUTLIER_REPLACEMENTS.has(value) ? value : 'nan';
};

proto._uniqueDataToolVariableName = function(baseName, fileId = formFileId(this)) {
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    const base = String(baseName || 'tool').trim() || 'tool';
    if (!data?.variables?.[base]) return base;
    let index = 2;
    while (data.variables[`${base} ${index}`]) index++;
    return `${base} ${index}`;
};

proto._dataToolOutputExists = function(fileId, name) {
    return !!fileId && !!name && !!this.dataToolVariablesByFile?.get(fileId)?.has(name);
};

proto._isOutlierDataSeries = function(values) {
    return this._isDataToolDataSeries(values, 'removeOutliers');
};

/**
 * The sampling-step measurement of an axis (`detectSamplingGaps`), once per
 * array. Every tool that reasons in time — the filter's sample rate, the
 * cross-correlation's lag unit, the resampler's and the interpolator's gap
 * notes — asks for it, and a sync of the panel asks several times over; on a
 * minute of audio each measurement was most of a second, and the panel froze
 * for the sum of them. The array is the key: a reload or a recompute makes a
 * new one, so nothing here can go stale, and the map lets a closed file go.
 */
proto._axisStepInfo = function(values) {
    return this._memoByArray('axisStep', values, () => detectSamplingGaps(values));
};

/**
 * Memoise a measurement of an array under `key`, keyed by the ARRAY ITSELF.
 *
 * Everything the panel measures over a whole series — the sampling step, the
 * runs of missing values, whether the sampling is regular — is expensive on a
 * long file and asked for again on every sync. A single-entry cache is not
 * enough: the user alternating between two channels of a stereo recording, or
 * between two files, misses it every time. A WeakMap per measurement hits on
 * all of them, and lets the arrays of a closed file be collected.
 *
 * Identity is a sound key: nothing here mutates a series in place. A reload, a
 * recompute or an edit builds a new array, so a stale entry cannot be read.
 */
proto._memoByArray = function(key, values, compute) {
    if (!values || typeof values !== 'object') return compute();
    if (!this._arrayMemos) this._arrayMemos = new Map();
    let memo = this._arrayMemos.get(key);
    if (!memo) {
        memo = new WeakMap();
        this._arrayMemos.set(key, memo);
    }
    if (memo.has(values)) return memo.get(values);
    const computed = compute();
    memo.set(values, computed);
    return computed;
};

proto._isDataToolDataSeries = function(values, tool = 'removeOutliers') {
    const length = Number(values?.length);
    if (!Number.isFinite(length)) return false;
    return length > (tool === 'removeOutliers' ? 2 : 1);
};

proto._isDataToolLazyData = function(data) {
    return !!data?._duckdb;
};

proto._storeDataToolDefinition = function(fileId, name, definition) {
    if (!this.dataToolVariablesByFile) this.dataToolVariablesByFile = new Map();
    if (!this.dataToolVariablesByFile.has(fileId)) this.dataToolVariablesByFile.set(fileId, new Map());
    const definitions = this.dataToolVariablesByFile.get(fileId);
    // An edit that replaces a lazy output written by the chunked executor —
    // with a new run, or with another tool — takes the old sink with it. The
    // drop waits its turn on the engine's connection, behind the queries the
    // caller makes next with the new SQL.
    const replacedSink = definitions.get(name)?.lazySink?.table;
    definitions.set(name, this._normalizeDataToolDefinition(definition));
    if (replacedSink && replacedSink !== definition?.lazySink?.table) this._dropLazySink?.(fileId, replacedSink);
};

proto._deleteDataToolDefinition = function(fileId, name) {
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (!definitions) return;
    // A lazy output written by the chunked executor takes its sink with it.
    const sink = definitions.get(name)?.lazySink?.table;
    definitions.delete(name);
    if (sink) this._dropLazySink?.(fileId, sink);
    if (!definitions.size) this.dataToolVariablesByFile.delete(fileId);
};

/**
 * Take a variable off every panel drawing it.
 * @returns {boolean} true when each panel could drop the curve where it was
 *   drawn, so the caller has no panel left to rebuild.
 */
proto._removeDataToolVariableFromPlots = function(fileId, name) {
    let allInPlace = true;
    for (const [panelId, plot] of this.plotManager.plots) {
        const beforeTs = plot.traces.length;
        const beforePh = plot.phaseTraces.length;
        // One timeseries curve can be lifted off the chart that is already
        // drawn; rebuilding the panel to take it away blanks everything beside
        // it and purges a div Plotly may still be redrawing (#39).
        const onlyThisTrace = beforePh === plot.phaseTraces.filter(t =>
            !(t.fileId === fileId && (t.x === name || t.y === name || t.z === name))).length;
        if (onlyThisTrace && plot.mode === 'timeseries' && plot.div?._fullLayout
            && this.plotManager.removeTrace(panelId, name, fileId)) {
            continue;
        }
        plot.traces = plot.traces.filter(t => !(t.fileId === fileId && t.varName === name));
        plot.phaseTraces = plot.phaseTraces.filter(t => !(t.fileId === fileId && (t.x === name || t.y === name || t.z === name)));
        if (beforeTs !== plot.traces.length || beforePh !== plot.phaseTraces.length) {
            this.plotManager._rebuildPanel(panelId);
            allInPlace = false;
        }
    }
    return allInPlace;
};

proto._reapplyDataToolVariables = function(fileId, data) {
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (!definitions) return;
    for (const [name, definition] of this._orderedDataToolDefinitions(fileId)) {
        this._reapplyDataToolDefinition(fileId, data, name, definition);
    }
    if (this._isDataToolLazyData(data)) {
        this._refreshLazyDataToolOverview(data);
    }
};

// Recompute what was built on `changedName` after its values moved, and name
// what was recomputed. With the formula machinery installed that includes the
// derived formulas reading it (and whatever those feed), in dependency order —
// otherwise editing a filter left every formula on top of it stale until the
// next reload.
proto._reapplyDataToolDependents = function(fileId, data, changedName) {
    if (!changedName) return [];
    if (typeof this._refreshVariableDependents === 'function') {
        return this._refreshVariableDependents(fileId, data, changedName);
    }
    const changed = new Set([changedName]);
    const recomputed = [];
    for (const [name, definition] of this._orderedDataToolDefinitions(fileId)) {
        if (name === changedName || !changed.has(definition.sourceName)) continue;
        if (this._reapplyDataToolDefinition(fileId, data, name, definition)) {
            changed.add(name);
            recomputed.push(name);
        }
    }
    return recomputed;
};

proto._orderedDataToolDefinitions = function(fileId) {
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    if (!definitions) return [];
    const normalizedByName = new Map();
    for (const [name, rawDefinition] of definitions) {
        const normalized = this._normalizeDataToolDefinition(rawDefinition);
        definitions.set(name, normalized);
        normalizedByName.set(name, normalized);
    }

    const ordered = [];
    const visiting = new Set();
    const visited = new Set();
    const visit = name => {
        if (visited.has(name)) return;
        if (visiting.has(name)) {
            console.warn(`Circular data-tool dependency involving ${name}; using current variable values.`);
            return;
        }
        const definition = normalizedByName.get(name);
        if (!definition) return;
        visiting.add(name);
        if (definition.sourceName && definition.sourceName !== name && normalizedByName.has(definition.sourceName)) {
            visit(definition.sourceName);
        }
        visiting.delete(name);
        visited.add(name);
        ordered.push([name, definition]);
    };

    for (const name of normalizedByName.keys()) visit(name);
    return ordered;
};

proto._reapplyDataToolDefinition = function(fileId, data, name, definition) {
    const definitions = this.dataToolVariablesByFile?.get(fileId);
    definitions?.set(name, definition);
    try {
        const sourceVariable = data.variables?.[definition.sourceName];
        if (!sourceVariable) throw new Error(`Unknown source variable "${definition.sourceName}".`);
        const targetMode = definition.targetMode || 'create';
        if (this._isDataToolLazyData(data)) {
            if (targetMode === 'create' && (this._isLazySqlToolConfig(definition) || this._isLazySinkToolConfig(definition))) {
                return this._reapplyLazySqlTool(fileId, data, name, definition);
            }
            if (definition.tool !== 'removeOutliers' || definition.method !== 'bounds') return false;
            const lazyDefinition = this._lazyDataToolDefinition(name, definition, definition.sourceName, targetMode);
            if (targetMode === 'modify') {
                const originalData = definition.originalData?.length
                    ? Array.from(definition.originalData)
                    : Array.from(sourceVariable.data || []);
                sourceVariable.data = this._replaceOutliersWithNaN(originalData, this._detectBoundsOutliers(originalData, definition.params));
                sourceVariable.dataToolModified = true;
                sourceVariable.dataTool = lazyDefinition;
                sourceVariable._duckdbDataTool = lazyDefinition;
                definition.originalData = originalData;
                definition.variable = sourceVariable;
            } else {
                data.variables[name] = {
                    ...sourceVariable,
                    name,
                    // Its own name, not the source's label (see
                    // _baseDataToolVariable).
                    displayName: name,
                    data: this._replaceOutliersWithNaN(sourceVariable.data || [], this._detectBoundsOutliers(sourceVariable.data || [], definition.params)),
                    description: `Data tool: remove outliers from ${definition.sourceName}; ${this._outlierDetectorDescription(definition)}; nan`,
                    kind: 'variable',
                    derived: true,
                    dataTool: lazyDefinition,
                    _duckdbCol: sourceVariable._duckdbCol,
                    ...(sourceVariable._duckdbNumberFormat ? { _duckdbNumberFormat: { ...sourceVariable._duckdbNumberFormat } } : {}),
                    _duckdbDataTool: lazyDefinition,
                };
                definition.variable = data.variables[name];
            }
            return true;
        }
        const sourceValues = targetMode === 'modify' && definition.originalData?.length
            ? Array.from(definition.originalData)
            : Array.from(sourceVariable.data);
        const result = this._buildDataToolResult(sourceValues, sourceVariable, {
            sourceName: definition.sourceName,
            targetName: name,
            targetMode,
            tool: definition.tool,
            method: definition.method,
            params: this._cloneDataToolParams(definition.params),
            replacement: definition.replacement,
            steps: Array.isArray(definition.steps) ? definition.steps.map(step => this._cloneDataToolParams(step)) : undefined,
        }, data);
        if (targetMode === 'modify') {
            const originalData = sourceValues;
            sourceVariable.data = result.variable.data;
            sourceVariable.dataType = result.variable.dataType;
            sourceVariable.isConstant = result.variable.isConstant;
            sourceVariable.dataToolModified = true;
            sourceVariable.dataTool = result.variable.dataTool;
            definition.originalData = Array.from(originalData);
            definition.variable = sourceVariable;
        } else {
            data.variables[name] = result.variable;
            definition.variable = result.variable;
        }
        return true;
    } catch (err) {
        console.warn(`Could not reapply data tool variable ${name}:`, err);
        return false;
    }
};

proto._copyDataToolDefinitions = function(sourceId, targetId) {
    const sourceDefinitions = this.dataToolVariablesByFile?.get(sourceId);
    if (!sourceDefinitions?.size) return;
    const targetDefinitions = new Map();
    for (const [name, definition] of sourceDefinitions) {
        const normalized = this._normalizeDataToolDefinition(definition);
        targetDefinitions.set(name, {
            name,
            tool: normalized.tool,
            targetMode: normalized.targetMode || 'create',
            sourceName: normalized.sourceName,
            method: normalized.method,
            params: this._cloneDataToolParams(normalized.params),
            replacement: normalized.replacement,
            steps: Array.isArray(normalized.steps)
                ? normalized.steps.map(step => this._cloneDataToolParams(step))
                : undefined,
            variable: null,
        });
    }
    this.dataToolVariablesByFile.set(targetId, targetDefinitions);
};

proto._clearDataToolDefinitions = function(fileId = null) {
    if (!this.dataToolVariablesByFile) return;
    if (fileId) this.dataToolVariablesByFile.delete(fileId);
    else this.dataToolVariablesByFile.clear();
    this._syncDataTools?.();
};

proto._normalizeDataToolDefinition = function(definition = {}) {
    if (Array.isArray(definition.steps) && definition.steps.length) {
        const steps = definition.steps.map(step => this._normalizeDataToolStep(step));
        const last = steps[steps.length - 1];
        return {
            ...definition,
            tool: last.tool,
            targetMode: definition.targetMode || 'create',
            method: last.method,
            params: this._cloneDataToolParams(last.params),
            replacement: last.replacement || '',
            steps,
        };
    }

    const tool = DATA_TOOLS.has(definition.tool) ? definition.tool : 'removeOutliers';
    if (tool !== 'removeOutliers') {
        return {
            ...definition,
            tool,
            targetMode: definition.targetMode || 'create',
            params: this._normalizeDataToolParams(tool, definition.params || definition),
            method: definition.method || definition.params?.method || null,
            replacement: '',
        };
    }

    let method = OUTLIER_METHODS.has(definition.method) ? definition.method : '';
    let replacement = OUTLIER_REPLACEMENTS.has(definition.replacement) ? definition.replacement : '';
    if (!method && Number.isFinite(Number(definition.iqrFactor))) method = 'iqr';
    if (!replacement && OUTLIER_REPLACEMENTS.has(definition.method)) replacement = definition.method;
    method ||= 'spike';
    if (method === 'hampel') method = 'spike';
    replacement ||= 'nan';
    const params = this._normalizeOutlierParams(method, definition.params || {
        factor: definition.iqrFactor,
        iqrFactor: definition.iqrFactor,
    });

    return {
        ...definition,
        tool,
        targetMode: definition.targetMode || 'create',
        method,
        params,
        replacement,
    };
};

proto._normalizeDataToolStep = function(step = {}) {
    const tool = DATA_TOOLS.has(step.tool) ? step.tool : 'removeOutliers';
    if (tool !== 'removeOutliers') {
        const params = this._normalizeDataToolParams(tool, step.params || step);
        return {
            tool,
            method: step.method || params.method || null,
            params,
            replacement: '',
        };
    }

    let method = OUTLIER_METHODS.has(step.method) ? step.method : '';
    let replacement = OUTLIER_REPLACEMENTS.has(step.replacement) ? step.replacement : '';
    if (!method && OUTLIER_METHODS.has(step.params?.method)) method = step.params.method;
    if (!replacement && OUTLIER_REPLACEMENTS.has(step.method)) replacement = step.method;
    method ||= 'spike';
    if (method === 'hampel') method = 'spike';
    replacement ||= 'nan';
    return {
        tool,
        method,
        params: this._normalizeOutlierParams(method, step.params || step),
        replacement,
    };
};

proto._dataToolStepFromConfig = function(config = {}) {
    return this._normalizeDataToolStep({
        tool: config.tool,
        method: config.method,
        params: config.params,
        replacement: config.replacement,
    });
};

proto._dataToolStepsFromDefinition = function(definition = {}) {
    const normalized = this._normalizeDataToolDefinition(definition);
    if (Array.isArray(normalized.steps) && normalized.steps.length) {
        return normalized.steps.map(step => this._normalizeDataToolStep(step));
    }
    return [this._dataToolStepFromConfig(normalized)];
};

proto._normalizeDataToolParams = function(tool, params = {}) {
    if (tool === 'derivative') {
        const method = DERIVATIVE_METHODS.has(params.method) ? params.method : 'centered';
        return { method };
    }
    if (tool === 'integrate') {
        const method = INTEGRAL_METHODS.has(params.method) ? params.method : 'trapezoidal';
        // Sessions saved before the gap policy existed carry no `gapPolicy`, so
        // they land on the default like everything else. That is deliberate: the
        // old value was a bug, and silently reproducing it on reload would keep
        // exactly the results this change exists to correct.
        const gapPolicy = INTEGRAL_GAP_POLICIES.has(params.gapPolicy) ? params.gapPolicy : 'zero';
        // Sessions saved before the initial condition existed carry none, and
        // zero is exactly the accumulation they were computed with.
        const initial = Number.isFinite(Number(params.initial)) ? Number(params.initial) : 0;
        return { method, gapPolicy, initial };
    }
    if (tool === 'movingAverage') {
        return { window: this._normalizeMovingAverageWindow(params.window, Number(params.maxLength) || Infinity) };
    }
    if (tool === 'interpolate') return normalizeInterpolateParams(params);
    if (tool === 'detrend') return normalizeDetrendParams(params);
    if (tool === 'interarrival') return normalizeInterarrivalParams(params);
    if (tool === 'filter') {
        // Coefficients are stored already normalized, so a restored session keeps
        // whatever ran. A definition that carries none is the identity filter,
        // which is the only safe reading of "no coefficients".
        const list = values => (Array.isArray(values) && values.length
            ? values.map(Number).filter(Number.isFinite)
            : [1]);
        const normalized = {
            source: 'manual',
            b: list(params.b),
            a: list(params.a),
            mode: FILTER_MODES.has(params.mode) ? params.mode : 'forward',
            // Two anchors in, one advance out, every time this is read: they can
            // never drift apart in a stored definition, whatever edited it.
            advanceA: normalizeFilterAdvance(params.advanceA),
            advanceB: normalizeFilterAdvance(params.advanceB ?? params.advance),
            advance: resolveFilterAdvance(params.advanceB ?? params.advance, params.advanceA),
            init: FILTER_INIT_MODES.has(params.init) ? params.init : 'steady',
            initState: Array.isArray(params.initState)
                ? params.initState.map(Number).filter(Number.isFinite)
                : [],
            // Sessions saved before the restart threshold existed rebuilt the
            // state at every hole, and 0 is exactly that behaviour.
            restartGap: normalizeFilterRestartGap(params.restartGap),
        };
        // A designed filter carries its sections and its specification. The
        // sections are what ran and what runs again; the specification is what
        // the panel reopens with. A list that does not describe a cascade
        // demotes the definition to its b/a, which is at worst the identity.
        if (params.source === 'design' && Array.isArray(params.sos) && params.design) {
            // A design anchors nothing (#121). A definition saved while the
            // causality picker was still on screen in design mode could carry
            // an advance nobody meant, and it would shift the output.
            normalized.advanceA = 0;
            normalized.advanceB = 0;
            normalized.advance = 0;
            try {
                normalized.sos = normalizeSos(params.sos).map(({ b, a }) => [b[0], b[1], b[2], a[0], a[1], a[2]]);
                const design = normalizeFilterDesign(params.design);
                normalized.design = { ...design, unit: typeof params.design.unit === 'string' ? params.design.unit : '' };
                normalized.source = 'design';
                // A cascade cannot start from past samples (see the kernel).
                if (normalized.init === 'past') { normalized.init = 'steady'; normalized.initState = []; }
            } catch {
                delete normalized.sos;
                delete normalized.design;
            }
        }
        return normalized;
    }
    return this._normalizeOutlierParams(params.method || 'spike', params);
};

proto._normalizeOutlierParams = function(method, params = {}) {
    if (method === 'bounds') {
        // An empty bound stays open (boundValue: Number(null) would be 0).
        const lower = Number.isFinite(boundValue(params.lower)) ? boundValue(params.lower) : null;
        const upper = Number.isFinite(boundValue(params.upper)) ? boundValue(params.upper) : null;
        return { lower, upper };
    }
    if (method === 'iqr') {
        return { factor: this._positiveNumber(params.factor ?? params.iqrFactor, 1.5) };
    }
    if (method === 'manual') return { ops: normalizeManualOps(params.ops) };
    if (Number.isFinite(Number(params.sensitivity))) return { sensitivity: this._normalizeSensitivity(params.sensitivity) };
    if (Number.isFinite(Number(params.threshold))) return { sensitivity: this._sensitivityFromLegacyThreshold(params.threshold) };
    return { sensitivity: 6 };
};

proto._cloneOutlierParams = function(params = {}) {
    return this._cloneDataToolParams(params);
};

proto._cloneDataToolParams = function(params = {}) {
    return JSON.parse(JSON.stringify(params));
};

proto._serializeDataToolDefinitions = function(fileId) {
    return [...(this.dataToolVariablesByFile?.get(fileId) || new Map()).values()]
        .map(item => {
            const definition = this._normalizeDataToolDefinition(item);
            const serialized = {
                name: definition.name,
                tool: definition.tool,
                targetMode: definition.targetMode || 'create',
                sourceName: definition.sourceName,
                method: definition.method || null,
                params: this._cloneDataToolParams(definition.params),
                replacement: definition.replacement || '',
            };
            if (Array.isArray(definition.steps) && definition.steps.length) {
                serialized.steps = definition.steps.map(step => this._cloneDataToolParams(step));
            }
            return serialized;
        });
};

proto._resetDataToolPicker = function() {
    this._dataToolEditing = null;
    this._exitDerivedDatasetEditing?.();
    this._dataToolRenameUnlocked = false;
    this._clearDataToolPreview();
    const toolSelect = document.getElementById('data-tool-select');
    if (toolSelect) toolSelect.value = '';
    this._toggleOutlierHelpPopover?.(false);
    this._toggleInterpolateHelpPopover?.(false);
    this._toggleResampleHelpPopover?.(false);
    this._toggleFilterHelpPopover?.(false);
    this._toggleFilterInitHelpPopover?.(false);
    this._toggleFilterGapHelpPopover?.(false);
    this._toggleFilterDirectionHelpPopover?.(false);
    this._toggleFilterDesignHelpPopover?.(false);
    this._toggleXcorrHelpPopover?.(false);
    this._setOutlierMessage('', '');
    this._syncDataTools?.();
};

// ─── Preview ──────────────────────────────────────────────────────────────
// Dragging a slider must still show its effect — that was the one virtue of the
// old auto-apply. What changed is that the effect is drawn, not stored: while
// drafting it is a dashed throwaway trace, and while editing it is the real
// curve, restored on Cancel.

// Drop a scheduled preview without touching the one already on the plot.
// _clearDataToolPreview also does this, but it tears the trace down and rebuilds
// the panel with it, which is the wrong thing to do mid-commit.
proto._cancelPendingDataToolPreview = function() {
    // A run already in flight answers a draft the commit is replacing.
    this._dataToolPreviewRun = (this._dataToolPreviewRun || 0) + 1;
    if (!this._dataToolPreviewTimer) return;
    clearTimeout(this._dataToolPreviewTimer);
    this._dataToolPreviewTimer = null;
};

proto._handleDataToolPreviewChange = function(options = {}) {
    if (this._dataToolPreviewTimer) clearTimeout(this._dataToolPreviewTimer);
    const delay = options.immediate ? 0 : 350;
    this._dataToolPreviewTimer = setTimeout(() => {
        this._dataToolPreviewTimer = null;
        this._runDataToolPreview();
    }, delay);
};

// Take the preview down whatever form it is in. Drafting draws a dashed
// throwaway trace; editing writes into the real variable and keeps a backup, so
// abandoning it has to put those values back or the plot keeps showing a curve
// no setting in the panel produces any more.
proto._abandonDataToolPreview = function() {
    this._dataToolPreviewRun = (this._dataToolPreviewRun || 0) + 1;
    this._clearDataToolPreview();
    if (this._dataToolEditing) this._restoreEditedTraceValues();
};

proto._runDataToolPreview = function() {
    // Resampling has no preview: its result does not share this file's time axis,
    // so there is no trace it could be drawn as next to the source.
    if (this._isFileDataTool()) {
        this._abandonDataToolPreview();
        return;
    }
    const context = this._getOutlierContext({ quiet: true });
    // A lazy file holds column references, not arrays: previewing would compute
    // over the overview and show a curve the commit would not reproduce.
    if (!context || context.lazy) {
        this._abandonDataToolPreview();
        return;
    }
    let config;
    try {
        config = this._getDataToolConfig(context.tool, context);
    } catch {
        // An unreadable configuration has no curve. Leaving the last valid one on
        // the plot is worse than showing nothing: it is a trace that belongs to a
        // filter the panel is no longer describing — an unstable one, say — and
        // nothing on screen says so.
        this._abandonDataToolPreview();
        return;
    }

    const editing = this._dataToolEditing;
    // A draft preview is a throwaway trace next to the source curve, so when no
    // panel is drawing that source there is nothing for it to appear on — and
    // the run is a whole-series compute, plus a copy of the values and the time
    // axis, thrown away on arrival. Ask first, as `_drawDataToolPreviewTrace`
    // did afterwards. (An edit is different: it writes into the live variable,
    // which its own panels follow, so it runs regardless.)
    if (!editing && this._dataToolPreviewPanelId(context) === null) {
        this._abandonDataToolPreview();
        return;
    }
    // Only the latest run may draw. The worker drops a superseded run by the
    // output's name, but a name can change between two runs — the
    // interarrival tool's suggested name follows its options — and then an
    // earlier, slower run would land last and draw the settings the panel no
    // longer shows.
    const run = (this._dataToolPreviewRun = (this._dataToolPreviewRun || 0) + 1);
    this._buildDataToolResultOffThread(context.sourceVariable.data, context.sourceVariable, {
        ...config,
        sourceName: context.sourceName,
        targetName: editing ? editing.name : `${context.outputName} (preview)`,
        targetMode: 'create',
    }, context.data).then(result => {
        if (run !== this._dataToolPreviewRun) return;
        // The edit this run was computed for must still be the one open.
        if (editing && this._dataToolEditing !== editing) return;
        if (editing) this._previewEditedVariable(context, editing, result);
        else this._drawDataToolPreviewTrace(context, result);
    }).catch(err => {
        // A superseded run is the normal outcome of dragging a slider: a newer
        // preview is already in flight and will report for it, and its trace is
        // the one that should stay up.
        if (err?.cancelled || run !== this._dataToolPreviewRun) return;
        // Anything else means this configuration produced nothing, so nothing is
        // what the plot should show for it.
        this._abandonDataToolPreview();
        this._setOutlierMessage(err?.message || String(err), 'error');
    });
};

// Editing writes the recomputed values straight into the live variable so every
// panel showing it redraws. The pre-edit values are kept once, so Cancel can put
// them back.
proto._previewEditedVariable = function(context, editing, result) {
    const { fileId, data } = context;
    const variable = data.variables?.[editing.name];
    if (!variable) return;
    if (!this._dataToolEditBackup) {
        this._dataToolEditBackup = {
            fileId, name: editing.name, data: variable.data, dataTool: variable.dataTool,
            description: variable.description,
            eventSamples: variable.eventSamples,
            heldSteps: variable.heldSteps,
        };
    }
    // Dots or stairs, and the unit: an edit can change how the result is
    // drawn, not only its values (the interarrival tool's placement and
    // output). Then the panels drawing it are rebuilt, not restyled.
    const lookBefore = this._dataToolTraceLook(variable);
    variable.data = result.variable.data;
    variable.dataType = result.variable.dataType;
    variable.isConstant = result.variable.isConstant;
    variable.dataTool = result.variable.dataTool;
    variable.description = result.variable.description;
    this._setDataToolDrawFlags(variable, result.variable);
    const restyled = this._dataToolTraceLook(variable) !== lookBefore;

    const dependents = formChecked('data-tool-live-chain') === false
        ? []
        : this._reapplyDataToolDependents(fileId, data, editing.name);

    // Same as the draft preview: the values moved and nothing else did, so the
    // traces are restyled in place when every panel drawing them can take that
    // (#39). Where one cannot — a phase pair, an FFT — updateFileData rebuilds
    // them, and it is the only rebuild: a second one on top of it is what LOST
    // the zoom, since the second capture ran before the first restore had been
    // applied and pinned the autoranged view. The point of a live preview is to
    // watch a parameter's effect where you zoomed in.
    // Only what is drawn needs redrawing — a formula or transformation built on
    // this one but not plotted anywhere is no reason to rebuild every panel.
    // All of it is restyled, or there is one rebuild; never some of each, since
    // the rebuild would purge charts with the restyle's redraw still queued.
    const names = [editing.name, ...(dependents || [])]
        .filter(varName => this._isDataToolVariablePlotted(fileId, varName));
    if (!restyled && names.every(varName => this.plotManager.canRefreshTraceValues?.(fileId, varName))) {
        for (const varName of names) this.plotManager.refreshTraceValues(fileId, varName);
    } else {
        this.plotManager.updateFileData(fileId, data);
    }
};

// Copy how `from` is drawn onto `to`: a series of events, a value held over
// each interval, or neither.
proto._setDataToolDrawFlags = function(to, from) {
    if (!to) return;
    for (const flag of ['eventSamples', 'heldSteps']) {
        if (from?.[flag]) to[flag] = from[flag];
        else delete to[flag];
    }
};

proto._restoreEditedTraceValues = function() {
    const backup = this._dataToolEditBackup;
    this._dataToolEditBackup = null;
    if (!backup) return;
    const data = this.plotManager.files.get(backup.fileId)?.data;
    const variable = data?.variables?.[backup.name];
    if (!variable) return;
    variable.data = backup.data;
    variable.dataType = this.parser._detectDataType(backup.data, 'variable');
    variable.isConstant = this.parser._isConstantValues(backup.data);
    variable.dataTool = backup.dataTool;
    if (backup.description !== undefined) variable.description = backup.description;
    this._setDataToolDrawFlags(variable, backup);
    this._reapplyDataToolDependents(backup.fileId, data, backup.name);
    this.plotManager.updateFileData(backup.fileId, data);
};

// The draft preview goes through the ordinary trace machinery, under a reserved
// name flagged `previewOnly`. Hand-drawing it onto Plotly instead would mean
// re-deriving the x axis (file transform, calendar vs elapsed, decimation) and
// getting it subtly wrong — a preview that misleads is worse than none. The flag
// is what keeps the placeholder out of the tree, the pickers and saved sessions;
// `_clearDataToolPreview` is what keeps it from outliving the draft.
proto._drawDataToolPreviewTrace = function(context, result) {
    const panelId = this._dataToolPreviewPanelId(context);
    if (panelId === null) {
        this._clearDataToolPreview();
        return;
    }
    const { fileId, data } = context;
    const name = DATA_TOOL_PREVIEW_NAME;
    // "Only the added samples" is a different QUESTION from "what does the result
    // look like", and it needs a different mark on the plot. A dashed line through
    // the whole filled curve answers the first badly: where the fill is a handful
    // of samples inside a long signal, the new part is invisible under the old.
    const addedOnly = this._interpolatePreviewShowsAddedOnly(context);
    const previewValues = addedOnly
        ? this._addedSamplesOnly(context.sourceVariable.data, result.variable.data)
        : result.variable.data;
    const preview = {
        ...result.variable,
        name,
        data: previewValues,
        displayName: addedOnly
            ? i18n.t('dataToolInterpolateAddedTrace').replace('{name}', context.outputName)
            : context.outputName,
        description: '',
        previewOnly: true,
    };
    // How the trace is drawn, not what it holds: dots or stairs, its legend
    // name, the added-samples markers. A restyle in place only moves the
    // numbers, so a change here — "at each edge" to "held over the interval",
    // say — takes the old trace down and draws a new one, or the preview would
    // keep showing dots for a result that is stairs.
    const look = JSON.stringify([addedOnly, this._dataToolTraceLook(preview)]);
    if (this._dataToolPreview?.look && this._dataToolPreview.look !== look
        && this._dataToolPreview.fileId === fileId && this._dataToolPreview.panelId === panelId) {
        this._clearDataToolPreview();
    }
    data.variables[name] = preview;

    const plot = this.plotManager.plots.get(panelId);
    const existing = plot?.traces.find(trace => trace.fileId === fileId && trace.varName === name);
    if (existing) {
        // Already on the panel: only its numbers moved, so the curve is
        // restyled where it is. updateFileData would tear the panel down and
        // build it again on every slider tick, blanking the chart and dropping
        // the redraw Plotly had queued for the div it purges (#39).
        if (!this.plotManager.refreshTraceValues(fileId, name)) {
            this.plotManager.updateFileData(fileId, data);
        }
    } else {
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!panelEl) return;
        // The variable is new to the file, and no panel but this one will draw
        // it, so the caches it is read through are all there is to drop.
        this.plotManager.invalidateTransformCache(fileId);
        // Markers, not a thicker line, for "only the added samples". Those
        // samples are scattered through the signal, and a line joining them
        // would draw straight segments across every untouched stretch in
        // between — segments that are not data and that the eye reads as data.
        // Markers can only ever say "here", which is the whole question being
        // asked. Handed to addTrace rather than set afterwards: a style applied
        // after the fact costs a rebuild of the panel to take effect.
        this.plotManager.addTrace(panelId, name, panelEl, {
            traceStyle: addedOnly ? { markersOnly: true } : { dash: 'dot' },
        });
    }
    this._dataToolPreview = { fileId, panelId, addedOnly, look };
};

// What decides how a variable's trace is drawn, as opposed to its values: a
// series of events is dots, a value held over an interval is stairs, and the
// legend and Y axis read its name and the unit in its description.
proto._dataToolTraceLook = function(variable) {
    return JSON.stringify([
        !!variable?.eventSamples,
        !!variable?.heldSteps,
        variable?.displayName || '',
        variable?.description || '',
    ]);
};

proto._interpolatePreviewShowsAddedOnly = function(context) {
    return context?.tool === 'interpolate'
        && formChecked('interpolate-show-added') === true;
};

// The filled samples on their own: NaN wherever the source already had a value,
// so what is drawn is exactly and only what the tool would add.
//
// Derived by comparing the two arrays rather than asking the kernel for a list of
// indexes: a list would be an allocation the size of the fill, and this needs no
// storage beyond the array the plot is about to draw anyway.
proto._addedSamplesOnly = function(sourceValues, filledValues) {
    const n = Math.min(sourceValues?.length || 0, filledValues?.length || 0);
    const out = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
        if (!Number.isFinite(sourceValues[i]) && Number.isFinite(filledValues[i])) out[i] = filledValues[i];
    }
    return out;
};

// Only preview against a panel that already draws the source, so the dashed
// curve appears next to what it was computed from.
proto._dataToolPreviewPanelId = function(context) {
    for (const [id, plot] of this.plotManager.plots) {
        if (plot.mode !== 'timeseries' || !plot.div) continue;
        if (plot.traces.some(trace => trace.fileId === context.fileId
            && (trace.varName === context.sourceName || trace.varName === DATA_TOOL_PREVIEW_NAME))) return id;
    }
    return null;
};

proto._clearDataToolPreview = function() {
    if (this._dataToolPreviewTimer) {
        clearTimeout(this._dataToolPreviewTimer);
        this._dataToolPreviewTimer = null;
    }
    const preview = this._dataToolPreview;
    this._dataToolPreview = null;
    if (!preview || this._clearingDataToolPreview) return;
    // Taking the trace down can rebuild the panel, which re-enters
    // _syncDataTools; the guard keeps that from recursing back into this
    // teardown.
    this._clearingDataToolPreview = true;
    try {
        const data = this.plotManager?.files.get(preview.fileId)?.data;
        const inPlace = this._removeDataToolVariableFromPlots(preview.fileId, DATA_TOOL_PREVIEW_NAME);
        if (data?.variables?.[DATA_TOOL_PREVIEW_NAME]) {
            delete data.variables[DATA_TOOL_PREVIEW_NAME];
            // Nothing is drawing it any more, so the caches it was read through
            // are all that is left to drop (#39).
            if (inPlace) this.plotManager.invalidateTransformCache(preview.fileId);
            else this.plotManager.updateFileData(preview.fileId, data);
        }
    } finally {
        this._clearingDataToolPreview = false;
    }
};

proto._toggleOutlierHelpPopover = function(show) {
    const popover = document.getElementById('outlier-help-popover');
    const button = document.getElementById('outlier-help-toggle');
    if (!popover || !button) return;
    const willShow = typeof show === 'boolean' ? show : popover.hidden;
    popover.hidden = !willShow;
    button.classList.toggle('active', willShow);
    button.setAttribute('aria-expanded', String(willShow));
    // Wide, beside the sidebar, like every other data-tool help (filter-methods.js).
    if (willShow) this._positionFilterHelpPopover?.(popover, button);
};

// Keep HOW to produce the text, not the text. The panel message is written
// imperatively, so it carries no data-i18n attribute for the language sweep to
// find, and a message already on screen used to stay in the previous language
// until something else replaced it. Call sites that pass a function get
// re-rendered on a language switch; the ones that pass a plain string (an
// exception's own message) simply keep it, which is all we can do for text that
// was never translated to begin with.
/**
 * The message line under the Create buttons. `type` is one of:
 *
 *   ok     the action completed — taken down by itself after a few seconds,
 *          because a report of something that already happened, left up,
 *          reads as the current state of a panel the user has moved on from;
 *   warn   the action completed with a caveat worth reading ("N new samples
 *          are missing") — taken down by itself too, later, so the numbers
 *          can be read; it is not a condition still in effect;
 *   error  something the user has to change — stays until they do;
 *   busy   a commit is running — the commit takes it down.
 *
 * Every message remembers the file it was said about; `_syncDataTools` drops
 * it when the active file changes or goes away.
 */
proto._setOutlierMessage = function(message, type) {
    this._dataToolMessage = { message, type, fileId: this.activeFileId ?? null };
    this._renderDataToolMessage();

    if (this._dataToolMessageTimer) {
        clearTimeout(this._dataToolMessageTimer);
        this._dataToolMessageTimer = null;
    }
    const dismissAfter = DATA_TOOL_MESSAGE_DISMISS_MS[type];
    if (dismissAfter && typeof setTimeout === 'function') {
        const shown = this._dataToolMessage;
        this._dataToolMessageTimer = setTimeout(() => {
            this._dataToolMessageTimer = null;
            if (this._dataToolMessage === shown) this._setOutlierMessage('', '');
        }, dismissAfter);
    }
};

proto._renderDataToolMessage = function() {
    const el = document.getElementById('outlier-message');
    if (!el) return;
    const { message, type } = this._dataToolMessage || {};
    setEmphasizedText(el, (typeof message === 'function' ? message() : message) || '');
    el.className = `derived-message data-tool-message${type ? ' ' + type : ''}`;
};

proto._outlierDetectorDescription = function(config) {
    if (config.method === 'bounds') {
        const lower = config.params.lower ?? '-inf';
        const upper = config.params.upper ?? 'inf';
        // Not "[lower, upper]": a bracket in a description is read as a unit
        // by the variable tree.
        return `bounds ${lower} to ${upper}`;
    }
    if (config.method === 'iqr') {
        return `IQR factor ${this._formatOutlierNumber(config.params.factor, 1)}`;
    }
    if (config.method === 'manual') {
        const n = config.params?.ops?.length || 0;
        return `picked by hand (${n} ${n === 1 ? 'action' : 'actions'})`;
    }
    return `spike/dropout sensitivity ${config.params.sensitivity}`;
};

function formatCount(value) {
    const n = Number(value);
    return Number.isFinite(n) ? i18n.formatNumber(n) : '?';
}

// Numeric helpers shared with the kernels. The definitions moved to
// src/compute/kernels/shared.js so the worker can use them; these stay as
// aliases because the UI code above calls them on `this` in a dozen places.
proto._quantileSorted = function(sorted, p) {
    return kernelShared.quantileSorted(sorted, p);
};

proto._zeroMadTolerance = function(median) {
    return kernelShared.zeroMadTolerance(median);
};

proto._positiveNumber = function(value, fallback) {
    return kernelShared.positiveNumber(value, fallback);
};

proto._normalizeSensitivity = function(value) {
    return kernelShared.normalizeSensitivity(value);
};

proto._normalizeMovingAverageWindow = function(value, maxLength = Infinity) {
    return kernelShared.normalizeMovingAverageWindow(value, maxLength);
};

proto._spikeParamsFromSensitivity = function(sensitivity) {
    return kernelShared.spikeParamsFromSensitivity(sensitivity);
};

proto._sensitivityFromLegacyThreshold = function(threshold) {
    return this._normalizeSensitivity(12 - this._positiveNumber(threshold, 6));
};

// Significant digits, not decimal places: a drift of 3e-7 per second and one of
// 4.2e4 per second are both real, and %.2f renders the first as "0.00".
function formatSignificant(value, digits = 4) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '?';
    if (n === 0) return '0';
    const abs = Math.abs(n);
    if (abs >= 1e6 || abs < 1e-4) return n.toExponential(3);
    return String(Number(n.toPrecision(digits)));
}

proto._formatOutlierNumber = function(value, digits = 2) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    return Number.isInteger(number) ? String(number) : number.toFixed(digits);
};

}
