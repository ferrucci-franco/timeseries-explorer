// The "Create data" page: a signal made in the app, for whoever has no file.
//
// One full page over the app, the same on a phone (stacked) and on a desktop
// (gallery on the left). A card is a form that writes a formula
// (src/generator/signals.js); the page shows the formula, a preview that
// follows every control, and one button, Create, which makes a generated
// dataset (generated-dataset-methods.js) and plots the signal.
//
// The page holds no data of its own: everything it computes comes from
// generateSignals (src/generator/generate.js), on the main thread for a short
// signal and on the compute worker for a long one — the same function, the
// same doubles — so no control can hold the page (CLAUDE.md, the 250 ms rule).
//
// A later family (the energy scenarios) adds a second group of cards to the
// gallery and its own controls; the preview, the time axis, More options and
// Create are shared. docs/data-generator.md.

import i18n from '../../i18n/index.js';
import { compileFormula } from '../../expr/compile.js';
import { newNoiseSeed, isNoiseSeed } from '../../expr/noise.js';
import { getAnalysisPool } from '../../core/analysis-pool.js';
import { axisLength, normalizeAxis } from '../../generator/axis.js';
import { GENERATED_TIME_NAME, generateSignals } from '../../generator/generate.js';
import { GENERATE_INLINE_SAMPLES, generatedLimits } from '../../generator/limits.js';
import {
    SIGNAL_CARDS, aliasedFrequencies, cardArtPath, defaultValues, formulaNumber, paramRange, presetValues,
    signalCard, signalFormula, uniqueSignalName, zoomSamples,
} from '../../generator/signals.js';
import { createMiniPlot } from '../../ui/mini-plot.js';
import { variableNameProblem } from './derived-methods.js';

// The time axis strip: both sliders are logarithmic, three decades and more.
const DURATION = { id: 'duration', label: 'createDataDuration', unit: 's', min: 0.01, max: 3600, scale: 'log', digits: 3 };
const RATE = { id: 'rate', label: 'createDataSampleRate', unit: 'Hz', min: 1, max: 100000, scale: 'log', digits: 3 };
const START = { id: 'start', label: 'createDataStart', unit: 's', min: -10, max: 10, step: 0.1, digits: 4 };

// How many columns the preview draws a long signal in, and how many samples
// its spectrum reads at most.
const PREVIEW_COLUMNS = 1400;
const PREVIEW_SPECTRUM_SAMPLES = 1 << 20;
// A preview at or under this many samples is computed between two frames.
const PREVIEW_INLINE_SAMPLES = 50_000;
const SLIDER_STEPS = 240;

const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};

const ICON = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    dice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>',
    spectrum: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18"/><path d="M6 20V9M10 20V4M14 20v-8M18 20v-5"/></svg>',
    zoom: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 7.5v6M7.5 10.5h6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    wave: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12c2.5-8 5-8 7.5 0s5 8 7.5 0 3.5-6 5-4"/></svg>',
};

// A slider position (0…steps) for a value, and back. A logarithmic slider
// lands on values of two significant digits, a linear one on its step.
function sliderGeometry(param, range) {
    if (param.scale === 'log') {
        const lo = Math.log(range.min);
        const hi = Math.log(range.max);
        return {
            steps: SLIDER_STEPS,
            toPosition: value => Math.round(((Math.log(Math.min(range.max, Math.max(range.min, value))) - lo) / (hi - lo)) * SLIDER_STEPS),
            toValue: position => {
                const raw = Math.exp(lo + (position / SLIDER_STEPS) * (hi - lo));
                return Math.min(range.max, Math.max(range.min, Number(raw.toPrecision(2))));
            },
        };
    }
    const steps = Math.max(1, Math.round((range.max - range.min) / range.step));
    return {
        steps,
        toPosition: value => Math.round((Math.min(range.max, Math.max(range.min, value)) - range.min) / range.step),
        toValue: position => Number((range.min + position * range.step).toPrecision(10)),
    };
}

export function installCreateDataMethods(TargetClass) {
    const proto = TargetClass.prototype;

    /** Open the page. `options.card`: the card to start on. */
    proto.openCreateData = function(options = {}) {
        if (this._createData) return;
        this._closeExtraMenu?.();
        const compact = !!this._compactIsActive?.();
        // Opened with a generated dataset active: its time axis is the page's,
        // so a second signal can join it straight away.
        const activeRecipe = this._generatedRecipe?.(this.activeFileId);
        const axis = normalizeAxis(activeRecipe?.family === 'signals' ? activeRecipe.axis : (this._createDataLast?.axis || {}));
        const card = signalCard(options.card) || signalCard(this._createDataLast?.card) || SIGNAL_CARDS[0];
        const state = {
            compact,
            card,
            axis: { ...axis },
            values: defaultValues(card, axis),
            formula: '',
            edited: false,
            seed: newNoiseSeed(),
            name: '',
            nameEdited: false,
            showSpectrum: !!this._createDataLast?.showSpectrum,
            zoomed: false,
            usesSeed: false,
            error: '',
            run: 0,
            timer: 0,
            abort: null,
            busy: false,
            controls: new Map(),
            axisControls: new Map(),
            opener: document.activeElement,
        };
        this._createData = state;
        this._buildCreateDataPage(state);
        this._createDataSelectCard(card.id, { keepAxis: true });
        // The app under the page is out of reach while it is open: Tab stays
        // in the page, and a screen reader does not read what is behind it.
        state.inert = [...document.body.children].filter(node => !node.inert && node.tagName !== 'SCRIPT');
        state.inert.forEach((node) => { node.inert = true; });
        document.body.appendChild(state.root);
        document.documentElement.classList.add('create-data-open');
        state.onKey = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            // A dialog above the page takes its own Escape.
            if (document.querySelector('.modal-backdrop, .modal-overlay')) return;
            event.preventDefault();
            this.closeCreateData();
        };
        document.addEventListener('keydown', state.onKey);
        state.stackQuery = window.matchMedia('(max-width: 900px)');
        state.onStack = () => state.root.classList.toggle('is-stacked', state.stackQuery.matches || !!this._compactIsActive?.());
        state.stackQuery.addEventListener?.('change', state.onStack);
        state.onStack();
        requestAnimationFrame(() => state.els.cards.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true }));
    };

    proto.closeCreateData = function() {
        const state = this._createData;
        if (!state) return;
        this._createDataLast = { card: state.card.id, axis: { ...state.axis }, showSpectrum: state.showSpectrum };
        clearTimeout(state.timer);
        state.abort?.abort();
        state.createAbort?.abort();
        document.removeEventListener('keydown', state.onKey);
        state.stackQuery?.removeEventListener?.('change', state.onStack);
        state.timePlot?.destroy();
        state.spectrumPlot?.destroy();
        state.root.remove();
        state.inert?.forEach((node) => { node.inert = false; });
        document.documentElement.classList.remove('create-data-open');
        this._createData = null;
        if (state.opener?.isConnected) state.opener.focus?.({ preventScroll: true });
    };

    // ── The page ────────────────────────────────────────────────────────────

    proto._buildCreateDataPage = function(state) {
        const root = el('div', 'create-data-page');
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'create-data-title');
        const els = {};
        state.root = root;
        state.els = els;

        // Header: the way back in the corner, the title.
        const header = el('header', 'create-data-header');
        const back = el('button', 'create-data-back');
        back.type = 'button';
        back.innerHTML = `${ICON.back}<span>${i18n.t('createDataBack')}</span>`;
        back.setAttribute('aria-label', i18n.t('createDataBack'));
        back.addEventListener('click', () => this.closeCreateData());
        const heading = el('div', 'create-data-heading');
        const title = el('h1', 'create-data-title', i18n.t('createDataTitle'));
        title.id = 'create-data-title';
        heading.append(title, el('p', 'create-data-lead', i18n.t('createDataLead')));
        header.append(back, heading);

        // Gallery.
        const gallery = el('nav', 'create-data-gallery');
        gallery.setAttribute('aria-label', i18n.t('createDataGroupSignals'));
        gallery.appendChild(el('h2', 'create-data-group-title', i18n.t('createDataGroupSignals')));
        els.cards = el('div', 'create-data-cards');
        els.cards.setAttribute('role', 'group');
        for (const card of SIGNAL_CARDS) {
            const button = el('button', 'create-data-card');
            button.type = 'button';
            button.dataset.card = card.id;
            button.setAttribute('aria-pressed', 'false');
            const art = el('span', 'create-data-card-art');
            art.innerHTML = `<svg viewBox="0 0 96 56" aria-hidden="true" focusable="false"><path class="art-axis" d="M6 28h84"/><path class="art-line" d="${cardArtPath(card.id)}"/></svg>`;
            button.append(art, el('span', 'create-data-card-name', i18n.t(card.label)));
            button.addEventListener('click', () => this._createDataSelectCard(card.id));
            els.cards.appendChild(button);
        }
        // Arrow keys walk the cards, as they do a toolbar.
        els.cards.addEventListener('keydown', (event) => {
            const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
            if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') return;
            const buttons = [...els.cards.querySelectorAll('.create-data-card')];
            const at = buttons.indexOf(document.activeElement);
            if (at < 0) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : (at + keys[event.key] + buttons.length) % buttons.length;
            buttons[next].focus();
        });
        gallery.appendChild(els.cards);

        // Main column.
        const main = el('div', 'create-data-main');
        els.presets = el('div', 'create-data-presets');
        els.presets.setAttribute('role', 'group');
        els.presets.setAttribute('aria-label', i18n.t('createDataPresets'));

        const preview = el('section', 'create-data-preview');
        preview.setAttribute('aria-label', i18n.t('createDataPreviewTime'));
        els.plots = el('div', 'create-data-plots');
        els.timePlot = el('div', 'create-data-plot create-data-plot-time');
        els.spectrumPlot = el('div', 'create-data-plot create-data-plot-spectrum');
        els.spectrumPlot.hidden = true;
        els.plots.append(els.timePlot, els.spectrumPlot);
        state.timePlot = createMiniPlot(els.timePlot);
        state.spectrumPlot = createMiniPlot(els.spectrumPlot);
        els.pill = el('div', 'create-data-pill');
        els.pill.hidden = true;
        els.pill.setAttribute('role', 'status');
        els.pill.append(el('span', 'create-data-pill-spinner'), el('span', '', i18n.t('createDataComputing')));
        els.previewMessage = el('div', 'create-data-preview-message');
        els.previewMessage.hidden = true;
        els.plots.append(els.pill, els.previewMessage);

        const tools = el('div', 'create-data-preview-tools');
        const toggle = (icon, labelKey, titleKey, on, onChange) => {
            const button = el('button', 'create-data-toggle');
            button.type = 'button';
            button.innerHTML = `${icon}<span>${i18n.t(labelKey)}</span>`;
            button.title = i18n.t(titleKey);
            button.setAttribute('aria-pressed', String(!!on));
            button.addEventListener('click', () => {
                const next = button.getAttribute('aria-pressed') !== 'true';
                button.setAttribute('aria-pressed', String(next));
                onChange(next);
            });
            return button;
        };
        els.spectrumToggle = toggle(ICON.spectrum, 'createDataShowSpectrum', 'createDataShowSpectrumTitle', state.showSpectrum, (on) => {
            state.showSpectrum = on;
            this._createDataSyncPreviewLayout();
            this._createDataPreviewSoon(0);
        });
        els.zoomToggle = toggle(ICON.zoom, 'createDataZoom', 'createDataZoomTitle', false, (on) => {
            state.zoomed = on;
            this._createDataDrawPreview();
        });
        els.realization = el('button', 'create-data-toggle create-data-realization');
        els.realization.type = 'button';
        els.realization.innerHTML = `${ICON.dice}<span>${i18n.t('createDataNewRealization')}</span>`;
        els.realization.title = i18n.t('createDataNewRealizationTitle');
        els.realization.hidden = true;
        els.realization.addEventListener('click', () => this._createDataSetSeed(newNoiseSeed()));
        els.previewNote = el('span', 'create-data-preview-note');
        tools.append(els.spectrumToggle, els.zoomToggle, els.realization);
        preview.append(els.plots, els.previewNote);
        // Wide, the quick starts and the preview's switches share one row
        // above the preview; stacked, the switches sit under it (the
        // stylesheet reorders them), where the thumb is.
        const topbar = el('div', 'create-data-topbar');
        topbar.append(els.presets, tools);

        els.controls = el('section', 'create-data-controls');
        els.notice = el('p', 'create-data-notice');
        els.notice.hidden = true;
        els.notice.setAttribute('role', 'status');

        // The time axis, common to every card.
        const axis = el('section', 'create-data-axis');
        axis.setAttribute('aria-label', i18n.t('createDataTimeAxis'));
        const axisHead = el('div', 'create-data-axis-head');
        axisHead.appendChild(el('h3', 'create-data-section-title', i18n.t('createDataTimeAxis')));
        els.points = el('span', 'create-data-points');
        els.points.setAttribute('role', 'status');
        axisHead.appendChild(els.points);
        const axisGrid = el('div', 'create-data-control-grid');
        for (const param of [DURATION, RATE]) {
            const control = this._createDataControl(param, param, state.axis[param.id], value => this._createDataSetAxis(param.id, value));
            state.axisControls.set(param.id, control);
            axisGrid.appendChild(control.node);
        }
        els.pointsWarning = el('p', 'create-data-points-warning');
        els.pointsWarning.hidden = true;
        els.pointsWarning.setAttribute('role', 'alert');
        axis.append(axisHead, axisGrid, els.pointsWarning);

        // The formula: one line, written by the controls, editable.
        const formula = el('section', 'create-data-formula');
        const formulaLabel = el('label', 'create-data-section-title', i18n.t('createDataFormula'));
        formulaLabel.htmlFor = 'create-data-formula-input';
        els.formula = el('input', 'create-data-formula-input');
        els.formula.id = 'create-data-formula-input';
        els.formula.type = 'text';
        els.formula.spellcheck = false;
        els.formula.autocomplete = 'off';
        els.formula.setAttribute('autocapitalize', 'off');
        els.formula.setAttribute('autocorrect', 'off');
        els.formula.setAttribute('aria-describedby', 'create-data-formula-status');
        els.formula.addEventListener('input', () => this._createDataFormulaTyped());
        els.formulaStatus = el('p', 'create-data-formula-status');
        els.formulaStatus.id = 'create-data-formula-status';
        els.formulaStatus.setAttribute('role', 'status');
        els.formulaReset = el('button', 'create-data-link', i18n.t('createDataFormulaReset'));
        els.formulaReset.type = 'button';
        els.formulaReset.hidden = true;
        els.formulaReset.addEventListener('click', () => {
            state.edited = false;
            this._createDataRewrite();
        });
        const formulaRow = el('div', 'create-data-formula-row');
        const equals = el('span', 'create-data-formula-name');
        els.formulaName = equals;
        formulaRow.append(equals, els.formula);
        const formulaFoot = el('div', 'create-data-formula-foot');
        formulaFoot.append(els.formulaStatus, els.formulaReset);
        formula.append(formulaLabel, formulaRow, formulaFoot);

        // Everything else, behind one disclosure.
        const more = el('details', 'create-data-more');
        const summary = el('summary', 'create-data-more-summary', i18n.t('createDataMore'));
        const moreBody = el('div', 'create-data-more-body');
        const field = (labelKey, input, hint) => {
            const wrap = el('label', 'create-data-field');
            wrap.appendChild(el('span', 'create-data-field-label', i18n.t(labelKey)));
            wrap.appendChild(input);
            if (hint) wrap.appendChild(hint);
            return wrap;
        };
        els.name = el('input', 'create-data-text');
        els.name.type = 'text';
        els.name.spellcheck = false;
        els.name.autocomplete = 'off';
        els.name.setAttribute('autocapitalize', 'off');
        els.name.addEventListener('input', () => {
            state.name = els.name.value;
            state.nameEdited = true;
            this._createDataSyncFooter();
        });
        els.nameError = el('span', 'create-data-field-error');
        els.seed = el('input', 'create-data-text');
        els.seed.type = 'text';
        els.seed.inputMode = 'numeric';
        els.seed.autocomplete = 'off';
        els.seed.addEventListener('change', () => {
            const value = Number(els.seed.value.trim());
            if (isNoiseSeed(value)) this._createDataSetSeed(value);
            else els.seed.value = String(state.seed);
        });
        els.seedHint = el('span', 'create-data-field-hint', i18n.t('createDataSeedHint'));
        const start = this._createDataControl(START, START, state.axis.start, value => this._createDataSetAxis('start', value));
        state.axisControls.set('start', start);
        moreBody.append(field('createDataName', els.name, els.nameError), field('createDataSeed', els.seed, els.seedHint), start.node);
        more.append(summary, moreBody);
        els.more = more;

        main.append(topbar, preview, els.controls, els.notice, formula, axis, more);

        // Footer: one primary action.
        const footer = el('footer', 'create-data-footer');
        els.summary = el('span', 'create-data-summary');
        els.busy = el('span', 'create-data-busy');
        els.busy.hidden = true;
        els.busy.setAttribute('role', 'status');
        els.busyText = el('span', '');
        els.busyCancel = el('button', 'create-data-link', i18n.t('createDataCancel'));
        els.busyCancel.type = 'button';
        els.busyCancel.addEventListener('click', () => state.createAbort?.abort());
        els.busy.append(el('span', 'create-data-pill-spinner'), els.busyText, els.busyCancel);
        const actions = el('div', 'create-data-actions');
        els.addTo = el('button', 'create-data-add');
        els.addTo.type = 'button';
        els.addTo.hidden = true;
        els.addTo.title = i18n.t('createDataAddToTitle');
        els.addTo.addEventListener('click', () => this._createDataCommit({ addTo: state.targetFileId }));
        els.create = el('button', 'primary-btn create-data-create', i18n.t('createDataCreate'));
        els.create.type = 'button';
        els.create.title = i18n.t('createDataCreateTitle');
        els.create.addEventListener('click', () => this._createDataCommit());
        actions.append(els.addTo, els.create);
        footer.append(els.summary, els.busy, actions);

        const body = el('div', 'create-data-body');
        body.append(gallery, main);
        root.append(header, body, footer);
    };

    // One large control: a label, a number field with its unit, a slider.
    proto._createDataControl = function(param, rangeSource, value, onChange) {
        const state = this._createData;
        const node = el('div', 'create-data-control');
        node.dataset.param = param.id;
        const id = `create-data-${param.id}`;
        const control = { node, param, set: null, setRange: null };
        if (param.type === 'choice') {
            node.classList.add('create-data-control-choice');
            node.appendChild(el('span', 'create-data-control-label', i18n.t(param.label)));
            const group = el('div', 'create-data-segments');
            group.setAttribute('role', 'radiogroup');
            group.setAttribute('aria-label', i18n.t(param.label));
            const buttons = param.choices.map((choice) => {
                const button = el('button', 'create-data-segment', i18n.t(choice.label));
                button.type = 'button';
                button.setAttribute('role', 'radio');
                button.dataset.value = choice.value;
                button.addEventListener('click', () => { control.set(choice.value); onChange(choice.value); });
                group.appendChild(button);
                return button;
            });
            group.addEventListener('keydown', (event) => {
                const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
                if (!step) return;
                event.preventDefault();
                const at = buttons.findIndex(button => button.getAttribute('aria-checked') === 'true');
                const next = buttons[(at + step + buttons.length) % buttons.length];
                next.focus();
                next.click();
            });
            control.set = (next) => buttons.forEach((button) => {
                const on = button.dataset.value === next;
                button.setAttribute('aria-checked', String(on));
                button.tabIndex = on ? 0 : -1;
            });
            control.setDisabled = (off) => buttons.forEach((button) => { button.disabled = off; });
            node.appendChild(group);
            control.set(value);
            return control;
        }
        const head = el('div', 'create-data-control-head');
        const label = el('label', 'create-data-control-label', i18n.t(param.label));
        label.htmlFor = id;
        const valueBox = el('span', 'create-data-control-value');
        const number = el('input', 'create-data-number');
        number.type = 'text';
        number.inputMode = 'decimal';
        number.autocomplete = 'off';
        number.setAttribute('aria-label', `${i18n.t(param.label)}${param.unit ? ` (${param.unit})` : ''}`);
        valueBox.appendChild(number);
        if (param.unit) valueBox.appendChild(el('span', 'create-data-unit', param.unit));
        head.append(label, valueBox);
        const slider = el('input', 'create-data-slider');
        slider.type = 'range';
        slider.id = id;
        slider.min = '0';
        slider.step = '1';
        let geometry = null;
        let range = null;
        const show = (next, { keepNumber = false } = {}) => {
            slider.value = String(geometry.toPosition(next));
            slider.style.setProperty('--fill', `${(Number(slider.value) / geometry.steps) * 100}%`);
            slider.setAttribute('aria-valuetext', `${formulaNumber(next)}${param.unit ? ` ${param.unit}` : ''}`);
            if (!keepNumber) number.value = formulaNumber(next);
        };
        control.setRange = () => {
            range = paramRange(rangeSource, state.axis);
            geometry = sliderGeometry(param, range);
            slider.max = String(geometry.steps);
        };
        control.set = next => show(next);
        control.setDisabled = (off) => { slider.disabled = off; number.disabled = off; };
        slider.addEventListener('input', () => {
            const next = geometry.toValue(Number(slider.value));
            show(next);
            onChange(next);
        });
        const commitNumber = (final) => {
            const next = Number(String(number.value).trim().replace(',', '.'));
            if (!Number.isFinite(next) || (param.scale === 'log' && next <= 0) || (param.min >= 0 && next < 0)) {
                number.classList.toggle('is-invalid', !final);
                if (final) number.value = formulaNumber(control.value ?? value);
                return;
            }
            number.classList.remove('is-invalid');
            control.value = next;
            show(next, { keepNumber: !final });
            onChange(next);
        };
        number.addEventListener('input', () => commitNumber(false));
        number.addEventListener('change', () => commitNumber(true));
        number.addEventListener('focus', () => number.select());
        node.append(head, slider);
        control.setRange();
        control.value = value;
        show(value);
        return control;
    };

    // ── State changes ───────────────────────────────────────────────────────

    proto._createDataSelectCard = function(cardId, options = {}) {
        const state = this._createData;
        const card = signalCard(cardId);
        if (!state || !card) return;
        state.card = card;
        state.values = defaultValues(card, state.axis);
        state.edited = false;
        if (!state.nameEdited) state.name = '';
        for (const button of state.els.cards.querySelectorAll('.create-data-card')) {
            button.setAttribute('aria-pressed', String(button.dataset.card === card.id));
        }
        state.root.dataset.card = card.id;
        // Presets: one tap to a first result.
        state.els.presets.replaceChildren();
        card.presets.forEach((preset, index) => {
            const chip = el('button', 'create-data-chip', i18n.t(preset.label));
            chip.type = 'button';
            chip.dataset.preset = String(index);
            chip.addEventListener('click', () => this._createDataApplyPreset(preset));
            state.els.presets.appendChild(chip);
        });
        this._createDataBuildControls();
        if (!options.keepAxis) this._createDataSyncAxisControls();
        this._createDataRewrite();
    };

    proto._createDataBuildControls = function() {
        const state = this._createData;
        const { card } = state;
        state.controls.clear();
        const grid = el('div', 'create-data-control-grid');
        for (const param of card.params) {
            const control = this._createDataControl(param, param, state.values[param.id], (value) => {
                state.values[param.id] = value;
                this._createDataRewrite();
            });
            if (param.shared) control.node.classList.add('create-data-control-shared');
            state.controls.set(param.id, control);
            grid.appendChild(control.node);
        }
        state.els.controls.replaceChildren(grid);
        state.els.controls.hidden = !card.params.length;
    };

    proto._createDataApplyPreset = function(preset) {
        const state = this._createData;
        if (preset.axis) {
            Object.assign(state.axis, preset.axis);
            this._createDataSyncAxisControls();
        }
        state.edited = false;
        if (preset.formula) {
            state.formula = preset.formula;
            state.els.formula.value = preset.formula;
            this._createDataAfterFormula();
            return;
        }
        state.values = presetValues(state.card, preset, state.axis);
        for (const [id, control] of state.controls) {
            control.setRange?.();
            control.value = state.values[id];
            control.set(state.values[id]);
        }
        this._createDataRewrite();
    };

    proto._createDataSyncAxisControls = function() {
        const state = this._createData;
        for (const [id, control] of state.axisControls) {
            control.value = state.axis[id];
            control.set(state.axis[id]);
        }
    };

    proto._createDataSetAxis = function(id, value) {
        const state = this._createData;
        state.axis = normalizeAxis({ ...state.axis, [id]: value });
        // Controls whose range is the duration follow it.
        for (const [paramId, control] of state.controls) {
            if (typeof control.param.max !== 'function') continue;
            control.setRange();
            const range = paramRange(control.param, state.axis);
            state.values[paramId] = Math.min(range.max, Math.max(range.min, state.values[paramId]));
            control.set(state.values[paramId]);
        }
        this._createDataRewrite();
    };

    proto._createDataSetSeed = function(seed) {
        const state = this._createData;
        state.seed = seed;
        state.els.seed.value = String(seed);
        this._createDataPreviewSoon(0);
    };

    // The controls write the formula — unless it was edited by hand, and then
    // it stays as typed until "Back to the controls".
    proto._createDataRewrite = function() {
        const state = this._createData;
        if (!state.edited && !state.card.custom) {
            state.formula = signalFormula(state.card.id, state.values, state.axis);
            state.els.formula.value = state.formula;
        } else if (state.card.custom && !state.formula) {
            state.formula = state.card.formula();
            state.els.formula.value = state.formula;
        }
        this._createDataAfterFormula();
    };

    proto._createDataFormulaTyped = function() {
        const state = this._createData;
        state.formula = state.els.formula.value;
        if (!state.card.custom) {
            state.edited = state.formula.trim() !== signalFormula(state.card.id, state.values, state.axis);
        }
        this._createDataAfterFormula({ typed: true });
    };

    // After any change to the formula or the axis: check it, say what is
    // wrong, and ask for a new preview.
    proto._createDataAfterFormula = function({ typed = false } = {}) {
        const state = this._createData;
        const { els } = state;
        const detached = state.edited && !state.card.custom;
        els.controls.classList.toggle('is-detached', detached);
        for (const control of state.controls.values()) control.setDisabled?.(detached);
        els.formulaReset.hidden = !detached;

        // The engine's own check, and its own words when it fails.
        state.error = '';
        state.usesSeed = false;
        const formula = state.formula.trim();
        if (!formula) {
            state.error = i18n.t('createDataFormulaEmpty');
        } else {
            try {
                const compiled = compileFormula(formula, { [GENERATED_TIME_NAME]: { data: [] } }, () => 'series');
                state.usesSeed = compiled.usesSeed;
            } catch (err) {
                state.error = err?.message || String(err);
            }
        }
        els.formula.classList.toggle('is-invalid', !!state.error);
        els.formula.setAttribute('aria-invalid', String(!!state.error));
        els.formulaStatus.classList.toggle('is-error', !!state.error);
        els.formulaStatus.textContent = state.error
            || (detached ? i18n.t('createDataFormulaEdited') : i18n.t('createDataFormulaHint'));
        els.realization.hidden = !state.usesSeed;
        els.seed.value = String(state.seed);
        els.seedHint.textContent = i18n.t(state.usesSeed || state.error ? 'createDataSeedHint' : 'createDataSeedUnused');

        // A frequency above Nyquist is worth a sentence: it is the classic trap.
        const aliased = detached || state.card.custom ? [] : aliasedFrequencies(state.card.id, state.values, state.axis);
        els.notice.hidden = !aliased.length;
        if (aliased.length) {
            els.notice.textContent = i18n.t('createDataAlias')
                .replace('{f}', formulaNumber(Math.max(...aliased)))
                .replace('{nyquist}', formulaNumber(state.axis.rate / 2));
        }

        // The number of points, and the limits.
        const points = axisLength(state.axis);
        const limits = generatedLimits(!!this._compactIsActive?.());
        state.points = points;
        state.tooLong = points > limits.max;
        els.points.textContent = i18n.t('createDataPoints').replace('{n}', i18n.formatNumber(points));
        els.points.classList.toggle('is-warning', points > limits.warn && !state.tooLong);
        els.points.classList.toggle('is-error', state.tooLong);
        els.pointsWarning.hidden = points <= limits.warn;
        els.pointsWarning.classList.toggle('is-error', state.tooLong);
        els.pointsWarning.textContent = state.tooLong
            ? i18n.t('createDataPointsMax').replace('{max}', i18n.formatNumber(limits.max))
            : i18n.t('createDataPointsWarn');

        this._createDataSyncFooter();
        if (!state.error && !state.tooLong) this._createDataPreviewSoon(typed ? 220 : undefined);
        else this._createDataPreviewOff();
    };

    // The name the signal will have, and where it can go.
    proto._createDataSyncFooter = function() {
        const state = this._createData;
        const { els } = state;
        const target = this._generatedDatasetForAxis?.(state.axis, this.activeFileId) || null;
        state.targetFileId = target;
        const taken = target ? Object.keys(this.plotManager.files.get(target)?.data?.variables || {}) : [GENERATED_TIME_NAME];
        if (!state.nameEdited) {
            state.name = uniqueSignalName(state.card.name, taken);
            els.name.value = state.name;
        }
        const name = state.name.trim();
        const problem = variableNameProblem(name);
        // A name of the dataset the signal would be added to is taken only
        // there: Create makes a new dataset, where the name is free.
        state.nameProblem = problem ? i18n.t(problem) : (name === GENERATED_TIME_NAME ? i18n.t('derivedNameTaken').replace('{name}', name) : '');
        state.nameTakenInTarget = !!target && taken.includes(name);
        els.nameError.textContent = state.nameProblem
            || (state.nameTakenInTarget ? i18n.t('derivedNameTaken').replace('{name}', name) : '');
        if (state.nameProblem) els.more.open = true;
        els.formulaName.textContent = `${name || '…'} =`;
        els.summary.textContent = i18n.t('createDataSummary')
            .replace('{name}', name || '…')
            .replace('{points}', i18n.t('createDataPoints').replace('{n}', i18n.formatNumber(state.points || 0)));
        const blocked = !!state.error || !!state.tooLong || !!state.nameProblem || state.busy;
        els.create.disabled = blocked;
        els.addTo.hidden = !target;
        if (target) {
            els.addTo.textContent = i18n.t('createDataAddTo').replace('{name}', this.files.get(target)?.name || '');
            els.addTo.disabled = blocked || state.nameTakenInTarget;
        }
    };

    // ── The preview ─────────────────────────────────────────────────────────

    proto._createDataSyncPreviewLayout = function() {
        const state = this._createData;
        state.els.spectrumPlot.hidden = !state.showSpectrum;
        state.els.plots.classList.toggle('has-spectrum', state.showSpectrum);
    };

    proto._createDataPreviewOff = function() {
        const state = this._createData;
        clearTimeout(state.timer);
        state.abort?.abort();
        state.run++;
        state.pending = false;
        state.els.pill.hidden = true;
        state.els.plots.classList.add('is-stale');
        const message = state.tooLong ? state.els.pointsWarning.textContent : '';
        state.els.previewMessage.textContent = message;
        state.els.previewMessage.hidden = !message;
    };

    proto._createDataPreviewSoon = function(delay) {
        const state = this._createData;
        if (!state || state.error || state.tooLong) return;
        clearTimeout(state.timer);
        // A preview is on its way until its drawing is on screen.
        state.pending = true;
        const inline = state.points <= PREVIEW_INLINE_SAMPLES;
        // A short signal follows the slider frame by frame; a long one waits
        // for the hand to stop.
        const wait = delay ?? (inline ? 16 : 200);
        state.timer = setTimeout(() => this._createDataRunPreview(), wait);
    };

    proto._createDataRunPreview = async function() {
        const state = this._createData;
        if (!state || state.error || state.tooLong) return;
        const run = ++state.run;
        state.abort?.abort();
        const job = {
            axis: { ...state.axis },
            signals: [{ formula: state.formula.trim(), seed: state.seed }],
            envelope: PREVIEW_COLUMNS,
            zoom: { samples: zoomSamples(state.card.id, state.values, state.axis) },
            spectrum: state.showSpectrum ? { maxSamples: PREVIEW_SPECTRUM_SAMPLES, points: 3000 } : null,
            keepValues: false,
        };
        this._createDataSyncPreviewLayout();
        state.els.previewMessage.hidden = true;
        let result;
        try {
            const pool = state.points > PREVIEW_INLINE_SAMPLES ? getAnalysisPool() : null;
            if (pool) {
                const abort = new AbortController();
                state.abort = abort;
                // The drawing on screen stays until the new one replaces it.
                state.els.pill.hidden = false;
                result = await pool.run('generate:signals', job, { signal: abort.signal });
            } else {
                result = generateSignals(job);
            }
        } catch (err) {
            if (this._createData !== state || run !== state.run) return;
            state.els.pill.hidden = true;
            if (err?.name === 'AbortError') return;
            state.pending = false;
            state.error = err?.message || String(err);
            state.els.formulaStatus.textContent = state.error;
            state.els.formulaStatus.classList.add('is-error');
            state.els.formula.classList.add('is-invalid');
            this._createDataSyncFooter();
            return;
        }
        if (this._createData !== state || run !== state.run) return;
        state.els.pill.hidden = true;
        state.pending = false;
        state.preview = result.signals[0];
        state.els.plots.classList.remove('is-stale');
        // A formula that parses and gives no number (log of a negative, 0/0).
        if (!state.preview.stats.finite) {
            state.error = i18n.t('createDataFormulaNotFinite');
            state.els.formulaStatus.textContent = state.error;
            state.els.formulaStatus.classList.add('is-error');
            this._createDataSyncFooter();
        }
        this._createDataDrawPreview();
    };

    proto._createDataDrawPreview = function() {
        const state = this._createData;
        const preview = state?.preview;
        if (!preview) return;
        const zoomed = state.zoomed && preview.zoom;
        const series = zoomed ? preview.zoom : preview.envelope;
        state.timePlot.draw({
            x: series.x,
            y: series.y,
            xUnit: 's',
            title: zoomed
                ? i18n.t('createDataPreviewZoomed').replace('{n}', i18n.formatNumber(series.x.length))
                : i18n.t('createDataPreviewTime'),
            marks: true,
        });
        const notes = [];
        if (state.showSpectrum) {
            const spectrum = preview.spectrum;
            if (spectrum) {
                // Up to where the signal has something to show, not always up
                // to Nyquist: a 50 Hz tone sampled at 44.1 kHz would be one
                // line against the left edge.
                let peak = 0;
                for (let i = 0; i < spectrum.amplitudes.length; i++) if (spectrum.amplitudes[i] > peak) peak = spectrum.amplitudes[i];
                let last = 0;
                for (let i = 0; i < spectrum.amplitudes.length; i++) if (spectrum.amplitudes[i] > peak * 0.02) last = i;
                const top = Math.min(spectrum.nyquist, Math.max(spectrum.frequencies[last] * 1.6, spectrum.nyquist * 0.02));
                state.spectrumPlot.draw({
                    x: spectrum.frequencies,
                    y: spectrum.amplitudes,
                    xUnit: 'Hz',
                    xRange: [0, top || spectrum.nyquist],
                    includeZero: true,
                    fill: true,
                    title: i18n.t('createDataPreviewSpectrum'),
                });
                if (spectrum.capped) notes.push(i18n.t('createDataSpectrumCapped').replace('{n}', i18n.formatNumber(spectrum.samples)));
            } else {
                state.spectrumPlot.draw({ x: [], y: [], xUnit: 'Hz', title: i18n.t('createDataSpectrumNone') });
            }
        }
        state.els.previewNote.textContent = notes.join(' ');
    };

    // ── Create ──────────────────────────────────────────────────────────────

    proto._createDataCommit = async function({ addTo = null } = {}) {
        const state = this._createData;
        if (!state || state.busy || state.error || state.tooLong || state.nameProblem) return;
        const name = state.name.trim();
        const formula = state.formula.trim();
        const axis = normalizeAxis(state.axis);
        const points = axisLength(axis);
        const seed = state.usesSeed ? state.seed : undefined;
        let values = null;
        let time = null;
        try {
            // A long signal is computed off the main thread, with a way out.
            const pool = points > GENERATE_INLINE_SAMPLES ? getAnalysisPool() : null;
            if (pool) {
                state.busy = true;
                state.createAbort = new AbortController();
                state.els.busyText.textContent = i18n.t('createDataCreating').replace('{name}', name);
                state.els.busy.hidden = false;
                state.root.classList.add('is-busy');
                this._createDataSyncFooter();
                const result = await pool.run('generate:signals', { axis, signals: [{ formula, seed }] }, { signal: state.createAbort.signal });
                values = result.signals[0].values;
                time = result.time;
            }
            if (this._createData !== state) return;
            const existing = addTo && this.files.has(addTo) ? addTo : null;
            const fileId = existing || this._registerGeneratedDataset({ family: 'signals', axis }, null, { deferUi: true, time });
            try {
                this._addGeneratedSignal(fileId, { name, formula, seed, values }, { deferUi: true });
            } catch (err) {
                if (!existing) this._discardGeneratedFile(fileId);
                throw err;
            }
            const alongside = existing
                ? [...(this.derivedByFile.get(fileId)?.keys() || [])].find(other => other !== name)
                : null;
            this.closeCreateData();
            this._showGeneratedDataset(fileId);
            this._plotGeneratedSignal(fileId, name, alongside);
        } catch (err) {
            if (this._createData !== state) return;
            state.busy = false;
            state.els.busy.hidden = true;
            state.root.classList.remove('is-busy');
            if (err?.name !== 'AbortError') {
                state.els.formulaStatus.textContent = i18n.t('createDataFailed').replace('{error}', err?.message || String(err));
                state.els.formulaStatus.classList.add('is-error');
            }
            this._createDataSyncFooter();
        }
    };

    // The new signal is drawn: beside the dataset's other signal when it was
    // added to one, else in the panel on screen (the phone layout's) or the
    // first empty one, else in a new panel.
    proto._plotGeneratedSignal = function(fileId, name, alongside = null) {
        if (this._compactIsActive?.()) {
            const panelId = this._compactActivePanelId?.();
            const panelEl = panelId != null ? document.querySelector(`.layout-panel[data-id="${panelId}"]`) : null;
            const plot = panelId != null ? this.plotManager.plots.get(panelId) : null;
            if (panelEl && plot?.mode === 'timeseries') {
                this.plotManager._rebuildAllPanels?.();
                this.plotManager.withActiveFile(fileId, () => this.plotManager.addTrace(panelId, name, panelEl));
                this._compactSyncPanels?.();
                return;
            }
        }
        this._plotDerivedDatasetVariable(fileId, name, alongside ? { alongside: { fileId, name: alongside } } : {});
    };
}
