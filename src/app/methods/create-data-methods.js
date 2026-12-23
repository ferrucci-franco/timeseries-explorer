// The "Create data" page: a dataset made in the app, for whoever has no file.
//
// The page builds a DATASET, top to bottom:
//
//   1. its time axis, common to every signal — the kind (seconds, duration,
//      calendar), the sampling, the total duration, the number of points;
//   2. the list of its signals: one to start with, "+ Add signal" for more.
//      A signal may be written from the ones above it by name;
//   3. for the signal selected in the list: the gallery of shapes, the quick
//      starts, the preview, the controls and the formula they write;
//   4. one Create.
//
// Two rules run through it.
//
// A RHYTHM IS A PAIR. Period and frequency are one quantity seen two ways, so
// wherever one is asked — the sampling, the frequency of a wave, both ends of
// a chirp — the control is the same: a switch Period | Frequency, a number and
// a unit for the side chosen, and the other side beside it, computed and
// read-only (src/generator/rhythm.js). The formula is written the way the
// value was typed: `50*t`, or `t/(24*3600)`.
//
// THE FORMULA IS LOCKED, THEN UNLOCKED ON PURPOSE. While a signal's controls
// are in use its formula is theirs: read-only, with Copy. "Unlock formula"
// hands it over to the keyboard — the controls leave the page, an editor with
// autocomplete takes their place — and "Back to the formula before unlocking"
// puts both back exactly as they were. Nothing changes mode on a keystroke.
//
// Formulas read `t`, the seconds since the start of the dataset, the same in
// the three axis kinds (src/generator/axis.js).
//
// The page holds no data of its own: everything it computes comes from
// generateSignals (src/generator/generate.js), on the main thread for a small
// dataset and on the compute worker for a large one — the same function, the
// same doubles — so no control can hold the page (CLAUDE.md, the 250 ms rule).
//
// Opened from a generated dataset's row ("Edit in Create data"), the page
// shows that dataset's axis and signals, and Create becomes Update.
// docs/data-generator.md.

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { DERIVED_CONSTANTS, DERIVED_FUNCTIONS } from '../constants.js';
import { HIDDEN_TIME_OPERAND } from '../../expr/parse.js';
import { newNoiseSeed, isNoiseSeed } from '../../expr/noise.js';
import { getAnalysisPool } from '../../core/analysis-pool.js';
import { axisLength, axisRate, normalizeAxis, sameAxis } from '../../generator/axis.js';
import { GENERATED_TIME_NAME, generateSignals } from '../../generator/generate.js';
import { GENERATE_INLINE_SAMPLES, datasetValues, generatedLimits } from '../../generator/limits.js';
import {
    DURATION_UNITS_BY_KIND, FREQUENCY_UNITS, TIME_UNITS, amountSeconds, flipPair, hzAsAmount, normalizePair, pairHz,
    fittingStep, pairSeconds, pairTwin, rhythmFor, secondsAsAmount,
} from '../../generator/rhythm.js';
import {
    SIGNAL_CARDS, aliasedFrequencies, cardArtPath, completeValues, defaultValues, formulaNumber, paramDefault,
    paramRange, periodsInWindow, phaseDelay, presetValues, presetsFor, seriesPath, signalCard, signalFormula,
    signalNotices, signalRhythms, uniqueSignalName, zoomSamples,
} from '../../generator/signals.js';
import { SCENARIOS, SCENARIO_AXES, SCENARIO_AXIS, generateScenario, SCENARIO_ORDER, blockSignals, firstPlot, scenario as scenarioOf, scenarioContext, scenarioValues, scenarioValuesAfter } from '../../generator/energy/scenarios.js';
import { dayLength, defaultTilt } from '../../generator/energy/solar.js';
import { createCopyButton } from '../../ui/copy-button.js';
import { createMiniPlot } from '../../ui/mini-plot.js';
import { amountText, normalizeGeneratedRecipe, unitText } from './generated-dataset-methods.js';
import { derivedNameToken } from './derived-methods.js';
import { emphasizeList, emphasizedToHtml } from '../../ui/emphasis.js';
import { formulaErrorText } from '../../expr/errors.js';

// How many columns the preview draws a long signal in, and how many samples
// its spectrum reads at most.
const PREVIEW_COLUMNS = 1400;
const PREVIEW_SPECTRUM_SAMPLES = 1 << 20;
// A preview at or under this many values is computed between two frames.
const PREVIEW_INLINE_VALUES = 50_000;
const SLIDER_STEPS = 240;
// A dataset made of scenarios only is previewed on a thinner axis when it is
// long — the weather is a function of time, so it is the same weather, one
// sample in k — and its close-up shows the first days at the true step.
const PREVIEW_SCENARIO_POINTS = 16_000;
const PREVIEW_SCENARIO_DAYS = 3;
// The colours of the signals when they are drawn together.
const OVERLAY_COLORS = ['#2196F3', '#e07a1f', '#2e9d5b', '#b0489f', '#c0392b', '#00838f', '#8d6e63', '#5c6bc0'];

// The axis each kind opens with, as it is typed.
const DEFAULT_AXES = {
    seconds: { kind: 'seconds', start: 0, sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } },
    duration: { kind: 'duration', start: 0, sampling: { mode: 'period', value: 1, unit: 's' }, duration: { value: 1, unit: 'h' } },
    calendar: { kind: 'calendar', start: Date.UTC(2025, 0, 1), sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 7, unit: 'day' } },
};
const KIND_LABELS = { seconds: 'createDataKindSeconds', duration: 'createDataKindDuration', calendar: 'createDataKindCalendar' };
const KIND_HINTS = { seconds: 'createDataKindSecondsHint', duration: 'createDataKindDurationHint', calendar: 'createDataKindCalendarHint' };

const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};
const clone = value => JSON.parse(JSON.stringify(value));

const ICON = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    dice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>',
    spectrum: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18"/><path d="M6 20V9M10 20V4M14 20v-8M18 20v-5"/></svg>',
    zoom: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 7.5v6M7.5 10.5h6"/></svg>',
    layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    unlock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>',
    undo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2"/></svg>',
    link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
};

// A slider position (0…steps) for a value, and back. A logarithmic slider
// lands on values of two significant digits, a linear one on its step.
function logGeometry(min, max) {
    const lo = Math.log(min);
    const hi = Math.log(max);
    return {
        steps: SLIDER_STEPS,
        toPosition: value => Math.round(((Math.log(Math.min(max, Math.max(min, value))) - lo) / (hi - lo || 1)) * SLIDER_STEPS),
        toValue: position => Math.min(max, Math.max(min, Number(Math.exp(lo + (position / SLIDER_STEPS) * (hi - lo)).toPrecision(2)))),
    };
}
function linearGeometry(min, max, step) {
    const steps = Math.max(1, Math.round((max - min) / step));
    return {
        steps,
        toPosition: value => Math.round((Math.min(max, Math.max(min, value)) - min) / step),
        toValue: position => Number((min + position * step).toPrecision(10)),
    };
}

// A scenario's card is drawn from a real, short realization of itself: four
// June days of its first signal, on a seed chosen for a telling picture.
const SCENARIO_ART_SEED = { solar: 12, wind: 3, home: 5, city: 2 };
function scenarioArtPath(item) {
    const axis = { kind: 'calendar', start: Date.UTC(2025, 5, 10), duration: 4 * 86400, step: 1800 };
    const t = Float64Array.from({ length: 192 }, (_, i) => i * 1800);
    const values = generateScenario({ id: item.id, values: {}, seed: SCENARIO_ART_SEED[item.id] || 1 }, axis, t)[item.signals[0].key];
    return seriesPath(values, 96, 56, 7);
}

// A calendar dataset longer than about a month, sampled faster than daily, is
// first shown on its first week: a year at 10 min drawn whole is a wall of ink.
const OPENING_WEEK_MS = 7 * 86400000;
export function opensOnFirstWeek(axis) {
    const step = axis.step || 1 / axis.rate;
    return axis.kind === 'calendar' && axis.duration > 31 * 86400 && step < 86400;
}

// A latitude as it is read: 49° N, 17.5° S.
const latitudeText = value => `${formulaNumber(Math.abs(value))}° ${value < 0 ? 'S' : 'N'}`;

// A number typed in a field: a comma is a decimal separator too.
const typedNumber = text => Number(String(text).trim().replace(',', '.'));

// The date and time of a calendar axis, as a `datetime-local` field holds it.
// The field's value is read as UTC: what is typed is what the axis shows,
// whatever time zone the browser is in.
const startToField = ms => new Date(ms).toISOString().slice(0, 16);
const fieldToStart = (text) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(text || ''));
    if (!match) return NaN;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] || 0));
};

/** The axis as the model holds it, from the axis as it is typed. */
export function axisFromInput(input) {
    const kind = input?.kind;
    const sampling = normalizePair(input?.sampling, DEFAULT_AXES[kind]?.sampling || DEFAULT_AXES.seconds.sampling);
    return normalizeAxis({
        kind,
        start: input?.start,
        duration: amountSeconds(input?.duration),
        ...(sampling.mode === 'period' ? { step: pairSeconds(sampling) } : { rate: pairHz(sampling) }),
    });
}

/** The axis as it would be typed, from the axis the model holds. */
export function inputFromAxis(axisIn, remembered = null) {
    const axis = normalizeAxis(axisIn);
    // What was typed, when it still says the same axis: 30 min stays 30 min.
    if (remembered && sameAxis(axisFromInput({ ...remembered, kind: axis.kind, start: axis.start }), axis)) {
        return { kind: axis.kind, start: axis.start, sampling: { ...remembered.sampling }, duration: { ...remembered.duration } };
    }
    const units = rhythmFor(axis.kind);
    return {
        kind: axis.kind,
        start: axis.start,
        sampling: axis.step
            ? { mode: 'period', ...secondsAsAmount(axis.step, Object.keys(TIME_UNITS)) }
            : { mode: 'frequency', ...hzAsAmount(axis.rate, Object.keys(FREQUENCY_UNITS)) },
        duration: secondsAsAmount(axis.duration, [...new Set([...DURATION_UNITS_BY_KIND[axis.kind], ...units.period])].sort((a, b) => TIME_UNITS[a] - TIME_UNITS[b])),
    };
}

/** What is wrong with a signal's name, as an i18n key, or ''. */
export function signalNameProblem(name, others = []) {
    const text = String(name ?? '').trim();
    if (!text) return 'createDataNameEmpty';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) return 'createDataNameInvalid';
    const lower = text.toLowerCase();
    // `t` and `time` are the dataset's own, `pi` and `e` numbers. A function's
    // name is free: `step` is a variable wherever no bracket follows it.
    if (text === HIDDEN_TIME_OPERAND || text === GENERATED_TIME_NAME || DERIVED_CONSTANTS.has(lower)) return 'createDataNameReserved';
    if (others.includes(text)) return 'createDataNameTaken';
    return '';
}

export function installCreateDataMethods(TargetClass) {
    const proto = TargetClass.prototype;

    /**
     * Open the page.
     * @param {{ card?: string, fileId?: string }} [options] the card to start
     *   on, or the generated dataset to open again
     */
    proto.openCreateData = function(options = {}) {
        if (this._createData) return;
        this._closeExtraMenu?.();
        const editRecipe = options.fileId ? this._generatedRecipe?.(options.fileId) : null;
        const last = this._createDataLast || {};
        const state = {
            editFileId: editRecipe ? options.fileId : null,
            axis: null,
            axisByKind: {},
            signals: [],
            // The energy scenarios of the dataset; their signals are rows of
            // `signals` that carry their `block`.
            blocks: [],
            selected: 0,
            nextId: 1,
            showSpectrum: !!last.showSpectrum,
            zoomed: false,
            overlay: false,
            run: 0,
            timer: 0,
            abort: null,
            busy: false,
            pending: false,
            controls: new Map(),
            opener: document.activeElement,
        };
        this._createData = state;
        if (editRecipe) {
            state.axis = inputFromAxis(editRecipe.axis, editRecipe.input);
            for (const saved of editRecipe.scenarios || []) {
                const block = { id: saved.id, values: clone(saved.values), seed: saved.seed };
                state.blocks.push(block);
            }
            this._createDataSyncScenarioRows(state);
            for (const entry of this.derivedByFile.get(options.fileId)?.values() || []) {
                if (!entry.formula) continue;
                // The card that wrote the formula, while it still writes it.
                const memo = editRecipe.cards?.find(item => item.name === entry.name);
                const card = memo ? signalCard(memo.card) : null;
                let values = null;
                if (card && !card.custom) {
                    try {
                        const complete = completeValues(card, memo.values, editRecipe.axis);
                        if (signalFormula(card.id, complete, editRecipe.axis) === entry.formula) values = complete;
                    } catch (_) { /* a card this version does not have */ }
                }
                const shown = editRecipe.display?.find(item => item.name === entry.name);
                state.signals.push(this._createDataSignal(state, values ? card.id : 'custom', {
                    name: entry.name, formula: entry.formula, values, seed: entry.seed, nameEdited: true, original: entry.name,
                    stairs: shown?.stairs, points: shown?.points,
                }));
            }
        } else {
            state.axis = clone(last.axes?.signals || DEFAULT_AXES.seconds);
        }
        // The axis of each family of dataset, as it was left: shapes live on
        // a second of samples, energy scenarios on a calendar year.
        state.familyAxes = editRecipe ? {} : clone(last.axes || {});
        state.axisByKind[state.axis.kind] = state.axis;
        const opensOnScenario = !editRecipe && !!scenarioOf(options.card);
        if (!state.signals.length && !opensOnScenario) {
            state.signals.push(this._createDataSignal(state, signalCard(options.card)?.id || signalCard(last.card)?.id || 'sine'));
        }
        this._buildCreateDataPage(state);
        if (opensOnScenario) this._createDataAddScenario(options.card, { replace: true });
        this._createDataSyncAxis();
        this._createDataRenderList();
        this._createDataShowSignal();
        // The app under the page is out of reach while it is open: Tab stays
        // in the page, and a screen reader does not read what is behind it.
        state.inert = [...document.body.children].filter(node => !node.inert && node.tagName !== 'SCRIPT');
        state.inert.forEach((node) => { node.inert = true; });
        document.body.appendChild(state.root);
        document.documentElement.classList.add('create-data-open');
        state.onKey = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            // A dialog above the page takes its own Escape.
            if (document.querySelector('.modal-overlay')) return;
            event.preventDefault();
            this.closeCreateData();
        };
        document.addEventListener('keydown', state.onKey);
        state.stackQuery = window.matchMedia('(max-width: 900px)');
        state.onStack = () => state.root.classList.toggle('is-stacked', state.stackQuery.matches || !!this._compactIsActive?.());
        state.stackQuery.addEventListener?.('change', state.onStack);
        state.onStack();
        requestAnimationFrame(() => state.root.querySelector('.create-data-gallery .create-data-card[aria-pressed="true"]')?.focus({ preventScroll: true }));
    };

    proto.closeCreateData = function() {
        const state = this._createData;
        if (!state) return;
        const selected = state.signals[state.selected];
        if (!state.editFileId) {
            // The next opening finds the shapes' axis as it was left; a
            // scenario opens on its own default every time.
            const shapesAxis = state.blocks.length ? state.familyAxes?.signals : state.axis;
            this._createDataLast = { card: selected?.block ? this._createDataLast?.card : selected?.card, axes: shapesAxis ? { signals: clone(shapesAxis) } : {}, showSpectrum: state.showSpectrum };
        }
        clearTimeout(state.timer);
        state.abort?.abort();
        state.createAbort?.abort();
        document.removeEventListener('keydown', state.onKey);
        state.stackQuery?.removeEventListener?.('change', state.onStack);
        state.timePlot?.destroy();
        state.spectrumPlot?.destroy();
        state.multiplePlots?.forEach(plot => plot.destroy());
        state.root.remove();
        state.inert?.forEach((node) => { node.inert = false; });
        document.documentElement.classList.remove('create-data-open');
        this._createData = null;
        if (state.opener?.isConnected) state.opener.focus?.({ preventScroll: true });
    };

    // ── The model ───────────────────────────────────────────────────────────

    // A signal of the dataset being built.
    proto._createDataSignal = function(state, cardId, given = {}) {
        const card = signalCard(cardId) || SIGNAL_CARDS[0];
        const axis = axisFromInput(state.axis);
        const names = state.signals.map(signal => signal.name);
        const signal = {
            id: state.nextId++,
            card: card.id,
            name: given.name || uniqueSignalName(card.name, names),
            nameEdited: !!given.nameEdited,
            original: given.original || null,
            values: given.values || defaultValues(card, axis),
            // A card with no controls starts unlocked: its formula is the form.
            locked: !card.custom,
            formula: '',
            backup: null,
            seed: Number.isInteger(given.seed) ? given.seed : newNoiseSeed(),
            error: '',
            usesSeed: false,
            art: '',
            // How it is drawn, here and in the plot it lands in: a line or
            // stairs, with or without a point at each sample.
            stairs: !!given.stairs,
            points: !!given.points,
        };
        signal.formula = given.formula ?? (card.custom ? card.formula({}, { axis }) : signalFormula(card.id, signal.values, axis));
        return signal;
    };

    proto._createDataSelected = function() {
        const state = this._createData;
        return state.signals[state.selected];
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
        const editedName = state.editFileId ? this.files.get(state.editFileId)?.name : '';
        const title = el('h1', 'create-data-title', state.editFileId
            ? i18n.t('createDataEditTitle').replace('{name}', editedName)
            : i18n.t('createDataTitle'));
        title.id = 'create-data-title';
        heading.append(title, el('p', 'create-data-lead', i18n.t('createDataLead')));
        // The page's defaults again: the axis, and the selected signal's controls.
        els.reset = el('button', 'create-data-reset');
        els.reset.type = 'button';
        els.reset.innerHTML = `${ICON.undo}<span>${i18n.t('createDataReset')}</span>`;
        els.reset.title = i18n.t('createDataResetTitle');
        els.reset.addEventListener('click', () => this._createDataReset());
        header.append(back, heading, els.reset);

        // 1. The time axis.
        els.axis = this._buildCreateDataAxis(state);

        // 2. The signals of the dataset, and the shapes one can take.
        const side = el('aside', 'create-data-side');
        const listSection = el('section', 'create-data-list-section');
        listSection.appendChild(el('h2', 'create-data-group-title', i18n.t('createDataSignals')));
        els.list = el('ol', 'create-data-list');
        els.list.setAttribute('aria-label', i18n.t('createDataSignals'));
        els.listError = el('p', 'create-data-list-error');
        els.listError.setAttribute('role', 'alert');
        els.add = el('button', 'create-data-add-signal');
        els.add.type = 'button';
        els.add.innerHTML = `${ICON.plus}<span>${i18n.t('createDataAddSignal')}</span>`;
        els.add.title = i18n.t('createDataAddSignalTitle');
        els.add.addEventListener('click', () => this._createDataAddSignal());
        els.listHint = el('p', 'create-data-list-hint', i18n.t('createDataListHint'));
        listSection.append(els.list, els.listError, els.add, els.listHint);

        const gallery = el('nav', 'create-data-gallery');
        gallery.setAttribute('aria-label', i18n.t('createDataShape'));
        els.shapeTitle = el('h2', 'create-data-group-title', i18n.t('createDataGroupSignals'));
        gallery.appendChild(els.shapeTitle);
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
            button.addEventListener('click', () => this._createDataSetCard(card.id));
            els.cards.appendChild(button);
        }
        // Energy: scenarios, each drawn from a short realization of itself.
        els.energyTitle = el('h2', 'create-data-group-title create-data-group-title-next', i18n.t('createDataGroupEnergy'));
        els.energyCards = el('div', 'create-data-cards create-data-cards-energy');
        els.energyCards.setAttribute('role', 'group');
        els.energyCards.setAttribute('aria-label', i18n.t('createDataGroupEnergy'));
        for (const item of SCENARIOS) {
            const button = el('button', 'create-data-card create-data-card-scenario');
            button.type = 'button';
            button.dataset.scenario = item.id;
            button.setAttribute('aria-pressed', 'false');
            const art = el('span', 'create-data-card-art');
            art.innerHTML = `<svg viewBox="0 0 96 56" aria-hidden="true" focusable="false"><path class="art-axis" d="M6 49h84"/><path class="art-line" d="${scenarioArtPath(item)}"/></svg>`;
            const names = el('span', 'create-data-card-signals', item.signals.map(signal => signal.name).join(' · '));
            button.append(art, el('span', 'create-data-card-name', i18n.t(item.label)), names);
            button.addEventListener('click', () => this._createDataAddScenario(item.id));
            els.energyCards.appendChild(button);
        }
        // Arrow keys walk the cards, as they do a toolbar.
        const walkCards = (event) => {
            const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
            if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') return;
            const buttons = [...gallery.querySelectorAll('.create-data-card')];
            const at = buttons.indexOf(document.activeElement);
            if (at < 0) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : (at + keys[event.key] + buttons.length) % buttons.length;
            buttons[next].focus();
        };
        els.cards.addEventListener('keydown', walkCards);
        els.energyCards.addEventListener('keydown', walkCards);
        gallery.append(els.cards, els.energyTitle, els.energyCards);
        // First, what to make: the shapes and the scenarios.
        side.append(gallery);

        // 3. The selected signal.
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
        // A scenario's signals have each their unit: one small plot each.
        els.multiples = el('div', 'create-data-multiples');
        els.multiples.hidden = true;
        state.multiplePlots = [];
        els.plots.append(els.timePlot, els.spectrumPlot, els.multiples);
        state.timePlot = createMiniPlot(els.timePlot);
        state.spectrumPlot = createMiniPlot(els.spectrumPlot);
        els.pill = el('div', 'create-data-pill');
        els.pill.hidden = true;
        els.pill.setAttribute('role', 'status');
        els.pill.append(el('span', 'create-data-pill-spinner'), el('span', '', i18n.t('createDataComputing')));
        els.previewMessage = el('div', 'create-data-preview-message');
        els.previewMessage.hidden = true;
        // The same switch as "Zoom on the start" of the options row, in the
        // corner of the preview itself: on a phone the preview is pinned and
        // the options row scrolls out of sight. One button for the block,
        // whatever it draws (one signal, all of them, a scenario's plots).
        els.zoomCorner = el('button', 'create-data-zoom-corner');
        els.zoomCorner.type = 'button';
        els.zoomCorner.innerHTML = ICON.zoom;
        els.zoomCorner.title = i18n.t('createDataZoomTitle');
        els.zoomCorner.setAttribute('aria-label', i18n.t('createDataZoom'));
        els.zoomCorner.setAttribute('aria-pressed', 'false');
        els.zoomCorner.addEventListener('click', () => els.zoomToggle.click());
        els.plots.append(els.pill, els.previewMessage, els.zoomCorner);
        els.legend = el('div', 'create-data-legend');
        els.legend.hidden = true;
        els.previewNote = el('span', 'create-data-preview-note');
        preview.append(els.plots, els.legend, els.previewNote);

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
            this._createDataSyncZoom();
            // A scenario's close-up is computed at the true step.
            if (this._createDataSelected().block) this._createDataPreviewSoon(0);
            else this._createDataDrawPreview();
        });
        els.zoomToggle.classList.add('create-data-zoom-toggle');
        els.overlayToggle = toggle(ICON.layers, 'createDataOverlay', 'createDataOverlayTitle', false, (on) => {
            state.overlay = on;
            this._createDataDrawPreview();
        });
        // How the selected signal is drawn: a line or stairs, and its samples.
        els.shape = el('div', 'create-data-segments create-data-shape');
        els.shape.setAttribute('role', 'radiogroup');
        els.shape.setAttribute('aria-label', i18n.t('createDataDrawAs'));
        const shapeButtons = [['line', 'createDataLine'], ['stairs', 'createDataStairs']].map(([shape, key]) => {
            const button = el('button', 'create-data-segment', i18n.t(key));
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.dataset.shape = shape;
            button.addEventListener('click', () => {
                this._createDataSelected().stairs = shape === 'stairs';
                this._createDataSyncDisplay();
                this._createDataDrawPreview();
            });
            els.shape.appendChild(button);
            return button;
        });
        els.shape.addEventListener('keydown', (event) => {
            if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            const other = shapeButtons.find(button => button.getAttribute('aria-checked') !== 'true');
            other.focus();
            other.click();
        });
        els.pointsToggle = toggle('<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="15" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="19" cy="13" r="2"/></svg>',
            'createDataMarkers', 'createDataMarkersTitle', false, (on) => {
                this._createDataSelected().points = on;
                this._createDataDrawPreview();
            });
        els.realization = el('button', 'create-data-toggle create-data-realization');
        els.realization.type = 'button';
        els.realization.innerHTML = `${ICON.dice}<span>${i18n.t('createDataNewRealization')}</span>`;
        els.realization.title = i18n.t('createDataNewRealizationTitle');
        els.realization.hidden = true;
        els.realization.addEventListener('click', () => this._createDataSetSeed(newNoiseSeed()));
        tools.append(els.shape, els.pointsToggle, els.spectrumToggle, els.zoomToggle, els.overlayToggle, els.realization);
        // Wide, the quick starts and the preview's switches share one row
        // above the preview; stacked, the switches sit under it (the
        // stylesheet reorders them), where the thumb is.
        const topbar = el('div', 'create-data-topbar');
        topbar.append(els.presets, tools);

        els.controls = el('section', 'create-data-controls');
        els.controls.setAttribute('aria-label', i18n.t('createDataControls'));
        els.notice = el('p', 'create-data-notice');
        els.notice.hidden = true;
        els.notice.setAttribute('role', 'status');

        // The formula: the controls' while locked, the keyboard's once unlocked.
        const formula = el('section', 'create-data-formula');
        const formulaHead = el('div', 'create-data-formula-head');
        const formulaLabel = el('label', 'create-data-section-title', i18n.t('createDataFormula'));
        formulaLabel.htmlFor = 'create-data-formula-input';
        els.lockState = el('span', 'create-data-lock-state');
        formulaHead.append(formulaLabel, els.lockState);
        const formulaRow = el('div', 'create-data-formula-row');
        els.formulaRow = formulaRow;
        els.formulaName = el('span', 'create-data-formula-name');
        els.formula = el('input', 'create-data-formula-input');
        els.formula.id = 'create-data-formula-input';
        els.formula.type = 'text';
        els.formula.spellcheck = false;
        els.formula.autocomplete = 'off';
        els.formula.setAttribute('autocapitalize', 'off');
        els.formula.setAttribute('autocorrect', 'off');
        els.formula.setAttribute('aria-describedby', 'create-data-formula-status');
        els.formula.setAttribute('role', 'combobox');
        els.formula.setAttribute('aria-autocomplete', 'list');
        els.formula.setAttribute('aria-controls', 'create-data-suggestions');
        els.formula.setAttribute('aria-expanded', 'false');
        els.formula.addEventListener('input', () => this._createDataFormulaTyped());
        els.formula.addEventListener('keydown', event => this._createDataFormulaKey(event));
        els.formula.addEventListener('click', () => this._createDataSuggest());
        els.formula.addEventListener('blur', () => setTimeout(() => this._createDataHideSuggestions(), 120));
        els.copy = createCopyButton(() => this._createDataSelected()?.formula || '', { title: i18n.t('createDataCopyFormula'), className: 'create-data-copy' });
        formulaRow.append(els.formulaName, els.formula, els.copy);
        els.suggestions = el('div', 'create-data-suggestions');
        els.suggestions.id = 'create-data-suggestions';
        els.suggestions.setAttribute('role', 'listbox');
        els.suggestions.hidden = true;
        const formulaWrap = el('div', 'create-data-formula-wrap');
        formulaWrap.append(formulaRow, els.suggestions);
        els.formulaStatus = el('p', 'create-data-formula-status');
        els.formulaStatus.id = 'create-data-formula-status';
        els.formulaStatus.setAttribute('role', 'status');
        const formulaFoot = el('div', 'create-data-formula-foot');
        els.unlock = el('button', 'create-data-lock-btn');
        els.unlock.type = 'button';
        els.unlock.innerHTML = `${ICON.unlock}<span>${i18n.t('createDataUnlock')}</span>`;
        els.unlock.title = i18n.t('createDataUnlockTitle');
        els.unlock.addEventListener('click', () => this._createDataUnlock());
        els.relock = el('button', 'create-data-lock-btn');
        els.relock.type = 'button';
        els.relock.innerHTML = `${ICON.undo}<span>${i18n.t('createDataRelock')}</span>`;
        els.relock.title = i18n.t('createDataRelockTitle');
        els.relock.addEventListener('click', () => this._createDataRelock());
        formulaFoot.append(els.formulaStatus, els.unlock, els.relock);
        formula.append(formulaHead, formulaWrap, formulaFoot);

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
        els.seed = el('input', 'create-data-text');
        els.seed.type = 'text';
        els.seed.inputMode = 'numeric';
        els.seed.autocomplete = 'off';
        els.seed.addEventListener('change', () => {
            const value = Number(els.seed.value.trim());
            if (isNoiseSeed(value)) this._createDataSetSeed(value);
            else els.seed.value = String(this._createDataSelected().seed);
        });
        els.seedHint = el('span', 'create-data-field-hint', i18n.t('createDataSeedHint'));
        els.startOffset = el('input', 'create-data-text');
        els.startOffset.type = 'text';
        els.startOffset.inputMode = 'decimal';
        els.startOffset.autocomplete = 'off';
        els.startOffset.addEventListener('change', () => {
            const value = typedNumber(els.startOffset.value);
            if (Number.isFinite(value)) { state.axis.start = value; this._createDataAxisChanged(); }
            els.startOffset.value = formulaNumber(state.axis.start);
        });
        els.startField = field('createDataStart', els.startOffset, el('span', 'create-data-field-hint', i18n.t('createDataStartHint')));
        moreBody.append(field('createDataSeed', els.seed, els.seedHint), els.startField);
        more.append(summary, moreBody);
        els.more = more;

        // The link that hands the dataset out: at the end, for who wants it.
        const share = el('section', 'create-data-share-block');
        share.setAttribute('aria-label', i18n.t('createDataShareTitle'));
        els.share = el('button', 'create-data-share');
        els.share.type = 'button';
        els.share.innerHTML = `${ICON.link}<span>${i18n.t('shareLinkCopy')}</span>`;
        els.share.title = i18n.t('shareLinkCopyTitle');
        els.share.addEventListener('click', () => this._createDataCopyLink());
        const each = el('label', 'create-data-share-each');
        els.shareEach = el('input', '');
        els.shareEach.type = 'checkbox';
        each.title = i18n.t('shareLinkEachTitle');
        each.append(els.shareEach, el('span', '', i18n.t('shareLinkEach')));
        const sharing = el('div', 'create-data-sharing');
        sharing.append(els.share, each);
        share.append(el('h2', 'create-data-group-title', i18n.t('createDataShareTitle')), el('p', 'create-data-share-hint', i18n.t('createDataShareHint')), sharing);

        // The preview first and in sight; then the selected signal's quick
        // starts, controls and formula; then what all the signals share — the
        // time axis — the list of what the dataset holds, and the link.
        main.append(preview, topbar, els.controls, els.notice, formula, more, els.axis, listSection, share);

        // 4. One action.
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
        els.create = el('button', 'primary-btn create-data-create', i18n.t(state.editFileId ? 'createDataUpdate' : 'createDataCreate'));
        els.create.type = 'button';
        els.create.title = i18n.t(state.editFileId ? 'createDataUpdateTitle' : 'createDataCreateTitle');
        els.create.addEventListener('click', () => this._createDataCommit());
        actions.append(els.create);
        footer.append(els.summary, els.busy, actions);

        const body = el('div', 'create-data-body');
        body.append(side, main);
        root.append(header, body, footer);
    };

    // The time-axis block: the first thing on the page, common to the dataset.
    proto._buildCreateDataAxis = function(state) {
        const { els } = state;
        const block = el('section', 'create-data-axis');
        block.setAttribute('aria-label', i18n.t('createDataTimeAxis'));
        const head = el('div', 'create-data-axis-head');
        head.appendChild(el('h2', 'create-data-group-title', i18n.t('createDataTimeAxis')));
        els.kindHint = el('span', 'create-data-axis-hint');
        head.appendChild(els.kindHint);

        const row = el('div', 'create-data-axis-row');
        // The kind: how time is shown.
        const kindField = el('div', 'create-data-axis-field create-data-axis-kind');
        kindField.appendChild(el('span', 'create-data-axis-label', i18n.t('createDataKind')));
        els.kinds = el('div', 'create-data-segments create-data-kinds');
        els.kinds.setAttribute('role', 'radiogroup');
        els.kinds.setAttribute('aria-label', i18n.t('createDataKind'));
        const kindButtons = Object.keys(KIND_LABELS).map((kind) => {
            const button = el('button', 'create-data-segment', i18n.t(KIND_LABELS[kind]));
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.dataset.kind = kind;
            button.title = i18n.t(KIND_HINTS[kind]);
            button.addEventListener('click', () => this._createDataSetKind(kind));
            els.kinds.appendChild(button);
            return button;
        });
        els.kinds.addEventListener('keydown', (event) => {
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
            if (!step) return;
            event.preventDefault();
            const at = kindButtons.findIndex(button => button.getAttribute('aria-checked') === 'true');
            const next = kindButtons[(at + step + kindButtons.length) % kindButtons.length];
            next.focus();
            next.click();
        });
        kindField.appendChild(els.kinds);

        // The start, on a calendar axis: a date and a time.
        els.startDateField = el('label', 'create-data-axis-field create-data-axis-start');
        els.startDateField.appendChild(el('span', 'create-data-axis-label', i18n.t('createDataStartDate')));
        els.startDate = el('input', 'create-data-text create-data-date');
        els.startDate.type = 'datetime-local';
        els.startDate.step = '60';
        els.startDate.addEventListener('change', () => {
            const value = fieldToStart(els.startDate.value);
            if (Number.isFinite(value)) { state.axis.start = value; this._createDataAxisChanged(); }
            else els.startDate.value = startToField(state.axis.start);
        });
        els.startDateField.appendChild(els.startDate);

        // The sampling: the pair.
        const samplingField = el('div', 'create-data-axis-field create-data-axis-sampling');
        state.sampling = this._createDataPair({
            id: 'sampling',
            label: 'createDataSampling',
            compact: true,
            get: () => state.axis.sampling,
            set: (pair) => { state.axis.sampling = pair; this._createDataAxisChanged(); },
        });
        samplingField.appendChild(state.sampling.node);

        // The total duration: a number and a unit.
        const durationField = el('div', 'create-data-axis-field create-data-axis-duration');
        const durationLabel = el('label', 'create-data-axis-label', i18n.t('createDataDuration'));
        durationLabel.htmlFor = 'create-data-duration';
        els.duration = el('input', 'create-data-number');
        els.duration.id = 'create-data-duration';
        els.duration.type = 'text';
        els.duration.inputMode = 'decimal';
        els.duration.autocomplete = 'off';
        els.durationUnit = el('select', 'create-data-unit-select');
        els.durationUnit.setAttribute('aria-label', `${i18n.t('createDataDuration')}: ${i18n.t('createDataUnit')}`);
        const commitDuration = (final) => {
            const value = typedNumber(els.duration.value);
            const valid = Number.isFinite(value) && value > 0;
            els.duration.classList.toggle('is-invalid', !valid && !final);
            if (!valid) { if (final) els.duration.value = formulaNumber(state.axis.duration.value); return; }
            // Leaving a field that says what the page already has changes
            // nothing: no new preview between a typed value and a press on Create.
            if (value === state.axis.duration.value && els.durationUnit.value === state.axis.duration.unit) {
                if (final) els.duration.value = formulaNumber(value);
                return;
            }
            state.axis.duration = { value, unit: els.durationUnit.value };
            this._createDataAxisChanged({ keepFields: !final });
        };
        els.duration.addEventListener('input', () => commitDuration(false));
        els.duration.addEventListener('change', () => commitDuration(true));
        els.duration.addEventListener('focus', () => els.duration.select());
        // Another unit keeps the number: 1 s becomes 1 min, as typing would.
        els.durationUnit.addEventListener('change', () => commitDuration(true));
        const durationInputs = el('div', 'create-data-amount');
        durationInputs.append(els.duration, els.durationUnit);
        els.durationTwin = el('span', 'create-data-twin');
        durationField.append(durationLabel, durationInputs, els.durationTwin);

        // The number of points: always in sight.
        const pointsField = el('div', 'create-data-axis-field create-data-axis-points');
        pointsField.appendChild(el('span', 'create-data-axis-label', i18n.t('createDataPointsLabel')));
        els.points = el('span', 'create-data-points');
        els.points.setAttribute('role', 'status');
        els.pointsTotal = el('span', 'create-data-twin');
        pointsField.append(els.points, els.pointsTotal);

        // Two groups, each a row of fields built alike — a label, a control,
        // a line under it: how time is shown (the kind, and a calendar's
        // start), and how much of it there is (sampling × duration = points).
        // Wide, they are one row; narrower, the second goes under the first,
        // whole: a field never ends up alone at the end of a row.
        const shown = el('div', 'create-data-axis-group create-data-axis-shown');
        shown.append(kindField, els.startDateField);
        const size = el('div', 'create-data-axis-group create-data-axis-size');
        size.append(samplingField, durationField, pointsField);
        row.append(shown, size);
        els.pointsWarning = el('p', 'create-data-points-warning');
        els.pointsWarning.hidden = true;
        els.pointsWarning.setAttribute('role', 'alert');
        block.append(head, row, els.pointsWarning);
        return block;
    };

    // ── Controls ────────────────────────────────────────────────────────────

    // A unit drop-down: a native select, so a phone shows its own picker.
    const fillUnits = (select, units, current) => {
        const list = units.includes(current) ? units : [...units, current];
        select.replaceChildren(...list.map((unit) => {
            const option = el('option', '', unitText(unit));
            option.value = unit;
            return option;
        }));
        select.value = current;
    };

    /**
     * The pair control: a rhythm as a period or as a frequency.
     * `get()` gives the pair, `set(pair)` takes a new one. With `slider`, a
     * logarithmic slider over `range()` (in Hz) sits under the fields.
     */
    proto._createDataPair = function(options) {
        const state = this._createData;
        const node = el('div', `create-data-control create-data-pair${options.compact ? ' is-compact' : ''}`);
        node.dataset.param = options.id;
        const id = `create-data-${options.id}`;
        const head = el('div', 'create-data-control-head');
        const label = el('label', 'create-data-control-label', i18n.t(options.label));
        label.htmlFor = id;
        const modes = el('div', 'create-data-segments create-data-pair-modes');
        modes.setAttribute('role', 'radiogroup');
        modes.setAttribute('aria-label', `${i18n.t(options.label)}: ${i18n.t('createDataPeriod')} / ${i18n.t('createDataFrequencyWord')}`);
        const modeButtons = ['period', 'frequency'].map((mode) => {
            const button = el('button', 'create-data-segment', i18n.t(mode === 'period' ? 'createDataPeriod' : 'createDataFrequencyWord'));
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.dataset.mode = mode;
            button.addEventListener('click', () => control.setMode(mode));
            modes.appendChild(button);
            return button;
        });
        modes.addEventListener('keydown', (event) => {
            if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            const other = modeButtons.find(button => button.getAttribute('aria-checked') !== 'true');
            other.focus();
            other.click();
        });
        head.append(label, modes);
        const fields = el('div', 'create-data-amount');
        const number = el('input', 'create-data-number');
        number.id = id;
        number.type = 'text';
        number.inputMode = 'decimal';
        number.autocomplete = 'off';
        const unit = el('select', 'create-data-unit-select');
        unit.setAttribute('aria-label', `${i18n.t(options.label)}: ${i18n.t('createDataUnit')}`);
        fields.append(number, unit);
        const twin = el('span', 'create-data-twin');
        twin.setAttribute('role', 'status');
        const line = el('div', 'create-data-pair-line');
        line.append(fields, twin);
        node.append(head, line);
        let slider = null;
        let geometry = null;
        if (options.slider) {
            slider = el('input', 'create-data-slider');
            slider.type = 'range';
            slider.min = '0';
            slider.step = '1';
            slider.max = String(SLIDER_STEPS);
            slider.setAttribute('aria-label', i18n.t(options.label));
            node.appendChild(slider);
        }
        const hint = el('span', 'create-data-control-hint');
        node.appendChild(hint);

        const control = {
            node,
            hint,
            param: options.param || null,
            // Shown again from the pair it stands for.
            sync({ keepNumber = false } = {}) {
                const pair = options.get();
                const kind = state.axis.kind;
                modeButtons.forEach((button) => {
                    const on = button.dataset.mode === pair.mode;
                    button.setAttribute('aria-checked', String(on));
                    button.tabIndex = on ? 0 : -1;
                });
                node.dataset.mode = pair.mode;
                // Named after the side that is typed: "Frequency", or "Period".
                label.textContent = i18n.t(pair.mode === 'period' && options.param?.labelPeriod ? options.param.labelPeriod : options.label);
                fillUnits(unit, rhythmFor(kind)[pair.mode], pair.unit);
                if (!keepNumber) number.value = formulaNumber(pair.value);
                number.setAttribute('aria-label', `${i18n.t(options.label)}: ${i18n.t(pair.mode === 'period' ? 'createDataPeriod' : 'createDataFrequencyWord')}`);
                twin.textContent = i18n.t(pair.mode === 'period' ? 'createDataTwinFrequency' : 'createDataTwinPeriod')
                    .replace('{value}', amountText(pairTwin(pair)));
                if (slider) {
                    // One slider for both sides: it runs over the frequency,
                    // from one period in the window up to the Nyquist
                    // frequency, and the period side reads it the other way.
                    const [low, high] = options.range();
                    geometry = logGeometry(low, high);
                    const frequency = pairHz(pair);
                    const position = geometry.toPosition(frequency);
                    slider.value = String(pair.mode === 'period' ? SLIDER_STEPS - position : position);
                    slider.style.setProperty('--fill', `${(Number(slider.value) / SLIDER_STEPS) * 100}%`);
                    slider.setAttribute('aria-valuetext', amountText(pair));
                }
            },
            setMode(mode) {
                const pair = options.get();
                if (pair.mode === mode) return;
                options.set(flipPair(pair, state.axis.kind), { modeChanged: true });
                control.sync();
            },
            setDisabled(off) {
                [number, unit, slider, ...modeButtons].forEach((item) => { if (item) item.disabled = off; });
            },
        };
        const commit = (final) => {
            const value = typedNumber(number.value);
            const valid = Number.isFinite(value) && value > 0;
            number.classList.toggle('is-invalid', !valid && !final);
            if (!valid) { if (final) number.value = formulaNumber(options.get().value); return; }
            if (value === options.get().value && unit.value === options.get().unit) {
                if (final) number.value = formulaNumber(value);
                return;
            }
            options.set({ ...options.get(), value, unit: unit.value });
            control.sync({ keepNumber: !final });
        };
        number.addEventListener('input', () => commit(false));
        number.addEventListener('change', () => commit(true));
        number.addEventListener('focus', () => number.select());
        unit.addEventListener('change', () => commit(true));
        slider?.addEventListener('input', () => {
            const pair = options.get();
            const position = Number(slider.value);
            const frequency = geometry.toValue(pair.mode === 'period' ? SLIDER_STEPS - position : position);
            // The slider lands on round values of the side that is typed, in
            // the unit that is shown.
            const factor = pair.mode === 'period' ? TIME_UNITS[pair.unit] : FREQUENCY_UNITS[pair.unit];
            const raw = pair.mode === 'period' ? 1 / frequency / factor : frequency / factor;
            options.set({ ...pair, value: Number(raw.toPrecision(2)) });
            control.sync();
        });
        control.sync();
        return control;
    };

    // A length of time: a number, a unit, a slider over the dataset's duration.
    proto._createDataTime = function(param, get, set) {
        const state = this._createData;
        const node = el('div', 'create-data-control create-data-time');
        node.dataset.param = param.id;
        const id = `create-data-${param.id}`;
        const head = el('div', 'create-data-control-head');
        const label = el('label', 'create-data-control-label', i18n.t(param.label));
        label.htmlFor = id;
        const fields = el('div', 'create-data-amount');
        const number = el('input', 'create-data-number');
        number.id = id;
        number.type = 'text';
        number.inputMode = 'decimal';
        number.autocomplete = 'off';
        const unit = el('select', 'create-data-unit-select');
        unit.setAttribute('aria-label', `${i18n.t(param.label)}: ${i18n.t('createDataUnit')}`);
        fields.append(number, unit);
        head.append(label, fields);
        const slider = el('input', 'create-data-slider');
        slider.type = 'range';
        slider.min = '0';
        slider.max = '200';
        slider.step = '1';
        slider.setAttribute('aria-label', i18n.t(param.label));
        const hint = el('span', 'create-data-control-hint');
        node.append(head, slider, hint);
        const units = () => [...new Set([...rhythmFor(state.axis.kind).period, ...DURATION_UNITS_BY_KIND[state.axis.kind]])]
            .sort((a, b) => TIME_UNITS[a] - TIME_UNITS[b]);
        const control = {
            node,
            hint,
            param,
            sync({ keepNumber = false } = {}) {
                const amount = get();
                fillUnits(unit, units(), amount.unit);
                if (!keepNumber) number.value = formulaNumber(amount.value);
                const duration = amountSeconds(state.axis.duration);
                const share = Math.min(1, Math.max(0, amountSeconds(amount) / duration));
                slider.value = String(Math.round(share * 200));
                slider.style.setProperty('--fill', `${share * 100}%`);
                slider.setAttribute('aria-valuetext', amountText(amount));
            },
            setDisabled(off) { [number, unit, slider].forEach((item) => { item.disabled = off; }); },
        };
        const commit = (final) => {
            const value = typedNumber(number.value);
            const valid = Number.isFinite(value) && value >= 0;
            number.classList.toggle('is-invalid', !valid && !final);
            if (!valid) { if (final) number.value = formulaNumber(get().value); return; }
            if (value === get().value && unit.value === get().unit) {
                if (final) number.value = formulaNumber(value);
                return;
            }
            set({ value, unit: unit.value });
            control.sync({ keepNumber: !final });
        };
        number.addEventListener('input', () => commit(false));
        number.addEventListener('change', () => commit(true));
        number.addEventListener('focus', () => number.select());
        unit.addEventListener('change', () => commit(true));
        slider.addEventListener('input', () => {
            const amount = get();
            const seconds = (Number(slider.value) / 200) * amountSeconds(state.axis.duration);
            set({ value: Number((seconds / TIME_UNITS[amount.unit]).toPrecision(3)), unit: amount.unit });
            control.sync();
        });
        control.sync();
        return control;
    };

    // A number with its unit and a slider, or a choice between a few options.
    proto._createDataNumber = function(param, get, set) {
        const state = this._createData;
        const node = el('div', 'create-data-control');
        node.dataset.param = param.id;
        const id = `create-data-${param.id}`;
        const hint = el('span', 'create-data-control-hint');
        const control = { node, hint, param };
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
                button.addEventListener('click', () => { set(choice.value); control.sync(); });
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
            control.sync = () => buttons.forEach((button) => {
                const on = button.dataset.value === get();
                button.setAttribute('aria-checked', String(on));
                button.tabIndex = on ? 0 : -1;
            });
            control.setDisabled = (off) => buttons.forEach((button) => { button.disabled = off; });
            node.appendChild(group);
            control.sync();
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
        control.sync = ({ keepNumber = false } = {}) => {
            const range = paramRange(param, axisFromInput(state.axis));
            geometry = param.scale === 'log' ? logGeometry(range.min, range.max) : linearGeometry(range.min, range.max, range.step);
            slider.max = String(geometry.steps);
            const value = get();
            slider.value = String(geometry.toPosition(value));
            slider.style.setProperty('--fill', `${(Number(slider.value) / geometry.steps) * 100}%`);
            slider.setAttribute('aria-valuetext', `${formulaNumber(value)}${param.unit ? ` ${param.unit}` : ''}`);
            if (!keepNumber) number.value = formulaNumber(value);
        };
        control.setDisabled = (off) => { slider.disabled = off; number.disabled = off; };
        slider.addEventListener('input', () => {
            set(geometry.toValue(Number(slider.value)));
            control.sync();
        });
        const commit = (final) => {
            const next = typedNumber(number.value);
            const valid = Number.isFinite(next) && !(paramRange(param, axisFromInput(state.axis)).min >= 0 && next < 0);
            number.classList.toggle('is-invalid', !valid && !final);
            if (!valid) { if (final) number.value = formulaNumber(get()); return; }
            if (next === get()) {
                if (final) number.value = formulaNumber(next);
                return;
            }
            set(next);
            control.sync({ keepNumber: !final });
        };
        number.addEventListener('input', () => commit(false));
        number.addEventListener('change', () => commit(true));
        number.addEventListener('focus', () => number.select());
        node.append(head, slider, hint);
        control.sync();
        return control;
    };

    // ── The time axis ───────────────────────────────────────────────────────

    proto._createDataSetKind = function(kind) {
        const state = this._createData;
        if (state.axis.kind === kind) return;
        state.axisByKind[state.axis.kind] = state.axis;
        state.axis = state.axisByKind[kind] || clone(DEFAULT_AXES[kind]);
        state.axisByKind[kind] = state.axis;
        // A rhythm that suits a second of samples suits no week of them: the
        // signals still written by their controls take the new kind's
        // defaults for their rhythms and times. A formula typed by hand is
        // left as it is: it reads `t`, which means the same in every kind.
        this._createDataRhythmsForKind();
        this._createDataSyncAxis();
        this._createDataShowSignal();
    };

    // The signals still written by their controls take the defaults of the
    // axis kind for their rhythms and times.
    proto._createDataRhythmsForKind = function() {
        const state = this._createData;
        const axis = axisFromInput(state.axis);
        for (const signal of state.signals) {
            if (!signal.locked || signal.block) continue;
            const card = signalCard(signal.card);
            for (const param of card.params) {
                if (param.type === 'pair' || param.type === 'time' || typeof param.default === 'function') {
                    signal.values[param.id] = paramDefault(param, axis);
                }
            }
        }
    };

    // The family of the dataset: energy as soon as it holds a scenario (a
    // scenario needs a calendar), shapes otherwise.
    proto._createDataFamily = function() {
        return this._createData.blocks.length ? 'energy' : 'signals';
    };

    // The dataset changed family (a scenario came, or the last one left): the
    // axis of the family it leaves is remembered, and the axis becomes the
    // one last used in the family it enters — or that family's default. So a
    // second of samples at 1 kHz is not kept for a solar site, nor a year at
    // 10 min for a sine, and going back finds what was set.
    proto._createDataFamilyChanged = function(before) {
        const state = this._createData;
        const after = this._createDataFamily();
        if (after === before) return false;
        const kind = state.axis.kind;
        state.familyAxes[before] = state.axis;
        state.axis = clone(state.familyAxes[after] || (after === 'energy' ? SCENARIO_AXIS : DEFAULT_AXES.seconds));
        state.axisByKind[state.axis.kind] = state.axis;
        if (state.axis.kind !== kind) this._createDataRhythmsForKind();
        this._createDataSyncAxis();
        return true;
    };

    // Reset: the page's defaults again — the axis of this family, and the
    // controls of the selected signal (or scenario). The other signals, the
    // names and the seeds stay.
    proto._createDataReset = function() {
        const state = this._createData;
        if (!state || state.busy) return;
        const family = this._createDataFamily();
        const kind = state.axis.kind;
        state.axis = clone(family === 'energy' ? SCENARIO_AXIS : DEFAULT_AXES.seconds);
        state.axisByKind = { [state.axis.kind]: state.axis };
        state.familyAxes[family] = state.axis;
        if (state.axis.kind !== kind) this._createDataRhythmsForKind();
        const signal = this._createDataSelected();
        if (signal.block) {
            const item = scenarioOf(signal.block.id);
            signal.block.values = scenarioValues(item, item.initial);
            this._createDataSyncScenarioRows();
            this._createDataRenderList();
        } else {
            const card = signalCard(signal.card);
            const axis = axisFromInput(state.axis);
            signal.values = defaultValues(card, axis);
            signal.locked = !card.custom;
            signal.backup = null;
            signal.formula = card.custom ? card.formula({}, { axis }) : signalFormula(card.id, signal.values, axis);
            signal.stairs = false;
            signal.points = false;
        }
        state.zoomed = false;
        state.overlay = false;
        state.els.overlayToggle.setAttribute('aria-pressed', 'false');
        this._createDataSyncAxis();
        this._createDataShowSignal();
    };

    // The axis block shown again from the axis as typed.
    proto._createDataSyncAxis = function({ keepFields = false } = {}) {
        const state = this._createData;
        const { els } = state;
        const { kind } = state.axis;
        for (const button of els.kinds.querySelectorAll('.create-data-segment')) {
            const on = button.dataset.kind === kind;
            button.setAttribute('aria-checked', String(on));
            button.tabIndex = on ? 0 : -1;
        }
        state.root.dataset.kind = kind;
        els.kindHint.textContent = i18n.t(KIND_HINTS[kind]);
        els.startDateField.hidden = kind !== 'calendar';
        els.startField.hidden = kind === 'calendar';
        if (kind === 'calendar') els.startDate.value = startToField(state.axis.start);
        else els.startOffset.value = formulaNumber(state.axis.start);
        state.sampling.sync({ keepNumber: keepFields });
        fillUnits(els.durationUnit, DURATION_UNITS_BY_KIND[kind], state.axis.duration.unit);
        if (!keepFields) els.duration.value = formulaNumber(state.axis.duration.value);
        this._createDataSyncPoints();
    };

    // The number of points, the end of a calendar axis, and the limits.
    // One line of a card's notice (signalNotices in src/generator/signals.js).
    proto._createDataNoticeLine = function(notice) {
        const state = this._createData;
        const hzText = hz => amountText(hzAsAmount(hz));
        const round = (value, digits = 2) => i18n.formatNumber(Number(Number(value).toPrecision(digits)));
        const line = el('span', 'create-data-notice-line');
        if (notice.key === 'createDataPwmFewSamples') {
            line.textContent = `${i18n.t('createDataPwmFewSamples')
                .replace('{samples}', round(notice.samples))
                .replace('{resolution}', round(notice.resolution))
                .replace('{rate}', hzText(notice.suggestHz))} `;
            // The sampling that gives the PWM its 20 samples a period, typed
            // the way the axis types its sampling now.
            const kind = axisFromInput(state.axis).kind;
            const units = rhythmFor(kind);
            const sampling = state.axis.sampling?.mode === 'period'
                ? { mode: 'period', ...secondsAsAmount(1 / notice.suggestHz, units.period) }
                : { mode: 'frequency', ...hzAsAmount(notice.suggestHz, units.frequency) };
            const apply = el('button', 'create-data-fit-btn', i18n.t('createDataUseStep').replace('{step}', amountText(sampling)));
            apply.type = 'button';
            apply.addEventListener('click', () => {
                state.axis.sampling = sampling;
                this._createDataSyncAxis();
                this._createDataAxisChanged();
            });
            line.append(apply);
        } else if (notice.key === 'createDataPwmModulationFast') {
            line.textContent = i18n.t('createDataPwmModulationFast')
                .replace('{modulation}', hzText(notice.modulation))
                .replace('{carrier}', hzText(notice.carrier));
        } else {
            line.textContent = i18n.t(notice.key);
        }
        return line;
    };

    proto._createDataSyncPoints = function() {
        const state = this._createData;
        const { els } = state;
        const axis = axisFromInput(state.axis);
        const points = axisLength(axis);
        const values = datasetValues(points, state.signals.length);
        const limits = generatedLimits(!!this._compactIsActive?.());
        state.points = points;
        state.values = values;
        state.tooLong = values > limits.max;
        els.points.textContent = i18n.formatNumber(points);
        els.points.classList.toggle('is-warning', values > limits.warn && !state.tooLong);
        els.points.classList.toggle('is-error', state.tooLong);
        els.pointsTotal.textContent = state.signals.length > 1
            ? i18n.t('createDataPointsTotal').replace('{signals}', String(state.signals.length)).replace('{values}', i18n.formatNumber(values))
            : '';
        els.pointsWarning.hidden = values <= limits.warn;
        els.pointsWarning.classList.toggle('is-error', state.tooLong);
        state.limitText = state.tooLong
            ? i18n.t('createDataPointsMax').replace('{max}', i18n.formatNumber(limits.max))
            : i18n.t('createDataPointsWarn');
        els.pointsWarning.replaceChildren(el('span', '', state.limitText));
        // Past the limit, the way back in: the nearest sampling step at which
        // this duration fits, one tap away.
        const fit = state.tooLong ? fittingStep(axis.kind, axis.duration, state.signals.length, limits.max) : null;
        if (fit) {
            const step = amountText({ value: fit.value, unit: fit.unit });
            const offer = el('span', 'create-data-fit', ` ${i18n.t('createDataFitsAt').replace('{duration}', amountText(state.axis.duration)).replace('{step}', step)} `);
            const apply = el('button', 'create-data-fit-btn', i18n.t('createDataUseStep').replace('{step}', step));
            apply.type = 'button';
            apply.addEventListener('click', () => {
                state.axis.sampling = { mode: 'period', value: fit.value, unit: fit.unit };
                this._createDataSyncAxis();
                this._createDataAxisChanged();
            });
            els.pointsWarning.append(offer, apply);
        }
        // Beside the duration: when a calendar axis ends, or the same duration
        // in the unit that reads best when the one typed does not.
        if (axis.kind === 'calendar') {
            els.durationTwin.textContent = i18n.t('createDataEnds')
                .replace('{end}', new Date(axis.start + axis.duration * 1000).toISOString().replace('T', ' ').slice(0, 16));
        } else {
            const best = secondsAsAmount(axis.duration);
            els.durationTwin.textContent = best.unit === state.axis.duration.unit ? '' : `= ${amountText(best)}`;
        }
    };

    // The axis changed: the formulas that depend on it are written again, the
    // controls whose range it sets follow, the preview is asked for.
    proto._createDataAxisChanged = function({ keepFields = false } = {}) {
        const state = this._createData;
        state.axisByKind[state.axis.kind] = state.axis;
        this._createDataSyncAxis({ keepFields: true });
        if (!keepFields) {
            els_sync: {
                state.els.duration.value = formulaNumber(state.axis.duration.value);
            }
        }
        this._createDataRewriteAll();
        for (const control of state.controls.values()) control.sync?.();
        this._createDataAfterChange();
    };

    // ── The list of signals ─────────────────────────────────────────────────

    proto._createDataRenderList = function() {
        const state = this._createData;
        const { els } = state;
        els.list.replaceChildren();
        state.signals.forEach((signal, index) => {
            const item = el('li', 'create-data-list-item');
            item.dataset.signal = String(signal.id);
            item.classList.toggle('is-selected', index === state.selected);
            const pick = el('button', 'create-data-list-pick');
            pick.type = 'button';
            pick.setAttribute('aria-pressed', String(index === state.selected));
            pick.setAttribute('aria-label', i18n.t('createDataSelectSignal').replace('{name}', signal.name));
            pick.innerHTML = `<svg viewBox="0 0 64 32" aria-hidden="true" focusable="false"><path class="art-line" d="${signal.art || ''}"/></svg>`;
            pick.style.setProperty('--signal-color', OVERLAY_COLORS[index % OVERLAY_COLORS.length]);
            pick.addEventListener('click', () => { this._createDataSelect(index); this._createDataScrollTop(); });
            if (signal.block) {
                // A scenario's signal: its name and unit, and where it comes
                // from. Nothing to edit here: the scenario's controls are
                // one block, shown when any of its signals is selected.
                const item_ = scenarioOf(signal.block.id);
                item.classList.add('is-scenario');
                const fixed = el('button', 'create-data-list-fixed');
                fixed.type = 'button';
                fixed.tabIndex = -1;
                fixed.append(
                    el('span', 'create-data-list-fixed-name', signal.name),
                    el('span', 'create-data-list-fixed-origin', `${signal.unit} · ${i18n.t('createDataGeneratedBy').replace('{scenario}', i18n.t(item_.label))}`),
                );
                fixed.addEventListener('click', () => { this._createDataSelect(index); this._createDataScrollTop(); });
                item.append(pick, fixed);
                if (state.signals.findIndex(other => other.block === signal.block) === index) {
                    const removeBlock = el('button', 'create-data-list-btn create-data-list-remove');
                    removeBlock.type = 'button';
                    removeBlock.innerHTML = ICON.trash;
                    removeBlock.title = i18n.t('createDataRemoveScenario').replace('{scenario}', i18n.t(item_.label));
                    removeBlock.setAttribute('aria-label', removeBlock.title);
                    removeBlock.addEventListener('click', () => this._createDataRemove(index));
                    item.appendChild(removeBlock);
                }
                els.list.appendChild(item);
                return;
            }
            const name = el('input', 'create-data-list-name');
            name.type = 'text';
            name.value = signal.name;
            name.spellcheck = false;
            name.autocomplete = 'off';
            name.setAttribute('autocapitalize', 'off');
            name.setAttribute('aria-label', i18n.t('createDataName'));
            name.addEventListener('focus', () => { if (state.selected !== index) this._createDataSelect(index, { keepFocus: true }); });
            name.addEventListener('input', () => {
                signal.name = name.value.trim();
                signal.nameEdited = true;
                this._createDataAfterChange({ list: false });
            });
            const duplicate = el('button', 'create-data-list-btn');
            duplicate.type = 'button';
            duplicate.innerHTML = ICON.copy;
            duplicate.title = i18n.t('createDataDuplicate');
            duplicate.setAttribute('aria-label', `${i18n.t('createDataDuplicate')}: ${signal.name}`);
            duplicate.addEventListener('click', () => this._createDataDuplicate(index));
            const remove = el('button', 'create-data-list-btn create-data-list-remove');
            remove.type = 'button';
            remove.innerHTML = ICON.trash;
            remove.title = i18n.t('createDataRemove');
            remove.setAttribute('aria-label', `${i18n.t('createDataRemove')}: ${signal.name}`);
            remove.disabled = state.signals.length < 2;
            remove.addEventListener('click', () => this._createDataRemove(index));
            item.append(pick, name, duplicate, remove);
            els.list.appendChild(item);
        });
    };

    proto._createDataSelect = function(index, { keepFocus = false } = {}) {
        const state = this._createData;
        if (index === state.selected || !state.signals[index]) return;
        state.selected = index;
        for (const [at, item] of [...state.els.list.children].entries()) {
            item.classList.toggle('is-selected', at === index);
            item.querySelector('.create-data-list-pick').setAttribute('aria-pressed', String(at === index));
        }
        this._createDataShowSignal({ keepFocus });
    };

    proto._createDataAddSignal = function() {
        const state = this._createData;
        // The same shape as the one selected, with its defaults: one more tap
        // on a card changes it.
        const current = this._createDataSelected();
        state.signals.push(this._createDataSignal(state, (!current?.block && current?.card) || 'sine'));
        state.selected = state.signals.length - 1;
        this._createDataRenderList();
        this._createDataSyncPoints();
        this._createDataShowSignal();
        // What it is is chosen at the top of the page: go there.
        this._createDataScrollTop();
    };

    // Back to the top of the page: the preview, the cards, the controls.
    proto._createDataScrollTop = function() {
        const state = this._createData;
        for (const node of [state.root.querySelector('.create-data-body'), state.root.querySelector('.create-data-main'), state.root.querySelector('.create-data-side')]) {
            node?.scrollTo?.({ top: 0, behavior: 'smooth' });
        }
    };

    proto._createDataDuplicate = function(index) {
        const state = this._createData;
        const source = state.signals[index];
        const copy = this._createDataSignal(state, source.card, { values: clone(source.values), formula: source.formula });
        copy.locked = source.locked;
        copy.stairs = source.stairs;
        copy.points = source.points;
        copy.backup = source.backup ? clone(source.backup) : null;
        copy.name = uniqueSignalName(source.name, state.signals.map(signal => signal.name));
        state.signals.splice(index + 1, 0, copy);
        state.selected = index + 1;
        this._createDataRenderList();
        this._createDataSyncPoints();
        this._createDataShowSignal();
    };

    proto._createDataRemove = function(index) {
        const state = this._createData;
        const block = state.signals[index]?.block;
        if (block) {
            // A scenario leaves with all its signals.
            const before = this._createDataFamily();
            state.blocks.splice(state.blocks.indexOf(block), 1);
            this._createDataSyncScenarioRows();
            this._createDataFamilyChanged(before);
            if (!state.signals.length) state.signals.push(this._createDataSignal(state, 'sine'));
            this._createDataRenderList();
            this._createDataSyncPoints();
            this._createDataShowSignal();
            return;
        }
        if (state.signals.length < 2) return;
        state.signals.splice(index, 1);
        state.selected = Math.min(state.selected > index ? state.selected - 1 : state.selected, state.signals.length - 1);
        this._createDataRenderList();
        this._createDataSyncPoints();
        this._createDataShowSignal();
    };

    // ── The scenarios ───────────────────────────────────────────────────────

    // The rows the scenarios put in the list: one per signal, read-only,
    // before the formula signals. What a scenario gives depends on the ones
    // before it (one temperature for the whole dataset) and on its switches,
    // so the rows are worked out again whenever either changes; a row that
    // stays keeps its drawing.
    proto._createDataSyncScenarioRows = function(state = this._createData) {
        const selected = state.signals[state.selected];
        const old = state.signals.filter(signal => signal.block);
        const rows = [];
        state.blocks.forEach((block, index) => {
            for (const signal of blockSignals(state.blocks, index)) {
                const existing = old.find(row => row.block === block && row.key === signal.key);
                rows.push(existing ? Object.assign(existing, { name: signal.name, original: signal.name, unit: signal.unit }) : {
                    id: state.nextId++,
                    block,
                    key: signal.key,
                    unit: signal.unit,
                    card: `scenario:${block.id}`,
                    name: signal.name,
                    nameEdited: true,
                    original: signal.name,
                    values: {},
                    locked: true,
                    formula: '',
                    backup: null,
                    seed: block.seed,
                    error: '',
                    usesSeed: true,
                    art: '',
                    stairs: false,
                    points: false,
                });
            }
        });
        state.signals = [...rows, ...state.signals.filter(signal => !signal.block)];
        let at = state.signals.indexOf(selected);
        if (at < 0 && selected?.block) at = state.signals.findIndex(signal => signal.block === selected.block);
        state.selected = Math.max(0, at);
    };

    // What the scenarios of the dataset give, as one text: when it changes,
    // the list is drawn again.
    proto._createDataScenarioSignature = function() {
        const state = this._createData;
        return JSON.stringify(state.blocks.map((block, index) => blockSignals(state.blocks, index).map(signal => `${signal.key}:${signal.unit}`)));
    };

    // A scenario's values changed: its controls follow, and the list when the
    // signals it gives are no longer the same (a switch, a unit).
    proto._createDataScenarioChanged = function(signature, except = null) {
        const state = this._createData;
        if (signature !== this._createDataScenarioSignature()) {
            this._createDataSyncScenarioRows();
            this._createDataRenderList();
            this._createDataSyncPoints();
            this._createDataShowSignal({ keepFocus: true });
            return;
        }
        for (const [id, control] of state.controls) if (id !== except) control.sync?.();
        this._createDataAfterChange();
    };

    // An Energy card: the scenario joins the dataset — its signals first in
    // the list, so the formulas under them can read them — or is shown again
    // when it is there already.
    proto._createDataAddScenario = function(id, { replace = false } = {}) {
        const state = this._createData;
        const item = scenarioOf(id);
        if (!item) return;
        const present = state.signals.findIndex(signal => signal.block?.id === id);
        if (present >= 0) { this._createDataSelect(present); return; }
        const before = this._createDataFamily();
        const block = { id, values: scenarioValues(item, item.initial), seed: newNoiseSeed() };
        // A card says what the SELECTED signal is. Selected is a scenario: it
        // becomes this one. Selected is a shape left as it came (the signal
        // the page opened with, or one just added): it makes room. A signal
        // that was worked on stays, and the scenario joins it.
        const selected = state.signals[state.selected];
        if (selected?.block) {
            state.blocks.splice(state.blocks.indexOf(selected.block), 1);
        } else if (selected) {
            const untouched = replace || (!selected.nameEdited && selected.locked
                && JSON.stringify(selected.values) === JSON.stringify(defaultValues(signalCard(selected.card), axisFromInput(state.axis))));
            if (untouched) state.signals.splice(state.selected, 1);
        }
        // In the scenarios' own order: the solar site first, whose weather
        // the home and the city read.
        const place = state.blocks.findIndex(other => SCENARIO_ORDER.indexOf(other.id) > SCENARIO_ORDER.indexOf(id));
        state.blocks.splice(place < 0 ? state.blocks.length : place, 0, block);
        this._createDataSyncScenarioRows();
        state.selected = state.signals.findIndex(signal => signal.block === block);
        this._createDataRenderList();
        // A scenario lives on a calendar: a year of days and seasons.
        if (!this._createDataFamilyChanged(before) && state.axis.kind !== 'calendar') {
            state.axisByKind.calendar ||= clone(SCENARIO_AXIS);
            this._createDataSetKind('calendar');
            return;
        }
        this._createDataSyncPoints();
        this._createDataShowSignal();
    };

    // What is under the list when a scenario's signal is selected: its
    // presets, its few controls, the rest under "More options", and what the
    // data is — one block for all its signals.
    proto._createDataShowScenario = function() {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        const block = signal.block;
        const item = scenarioOf(block.id);
        for (const button of els.cards.querySelectorAll('.create-data-card')) button.setAttribute('aria-pressed', 'false');
        state.root.dataset.card = `scenario-${block.id}`;
        state.controls.clear();
        state.scenarioChips = [];

        // Presets: the cities, the climates, the time axes that suit.
        els.presets.replaceChildren();
        const group = (labelKey, chips) => {
            const wrap = el('div', 'create-data-preset-group');
            wrap.setAttribute('role', 'group');
            wrap.setAttribute('aria-label', i18n.t(labelKey));
            wrap.append(el('span', 'create-data-preset-label', i18n.t(labelKey)), ...chips);
            els.presets.appendChild(wrap);
        };
        // What the scenarios before this one bring: with a weather already in
        // the dataset, this one's own site is not asked for.
        const context = scenarioContext(state.blocks, state.blocks.indexOf(block));
        const shown = param => !(param.weather && context.weather) && (!param.when || param.when(block.values, context));
        for (const presets of item.presetGroups.filter(shown)) {
            group(presets.label, presets.presets.map((preset) => {
                const chip = el('button', 'create-data-chip', i18n.t(preset.label));
                chip.type = 'button';
                chip.dataset.preset = preset.label;
                chip.addEventListener('click', () => {
                    const signature = this._createDataScenarioSignature();
                    block.values = scenarioValues(item, { ...block.values, ...preset.values });
                    this._createDataScenarioChanged(signature);
                });
                state.scenarioChips.push({ chip, matches: () => Object.entries(preset.values).every(([key, value]) => key === 'tilt' || block.values[key] === value) });
                return chip;
            }));
        }
        group('createDataTimeAxis', SCENARIO_AXES.map((preset) => {
            const chip = el('button', 'create-data-chip', i18n.t(preset.label));
            chip.type = 'button';
            chip.dataset.preset = preset.label;
            chip.addEventListener('click', () => {
                state.axis.sampling = clone(preset.sampling);
                state.axis.duration = clone(preset.duration);
                this._createDataSyncAxis();
                this._createDataAxisChanged();
            });
            state.scenarioChips.push({
                chip,
                matches: () => pairSeconds(state.axis.sampling) === pairSeconds(preset.sampling)
                    && amountSeconds(state.axis.duration) === amountSeconds(preset.duration),
            });
            return chip;
        }));

        // The controls.
        const build = (param) => {
            const control = this._createDataNumber(param, () => block.values[param.id], (value) => {
                // What follows this control (the tilt and the climate follow
                // the latitude) goes back to its rule.
                const signature = this._createDataScenarioSignature();
                block.values = scenarioValuesAfter(item, block.values, param.id, value);
                this._createDataScenarioChanged(signature, param.id);
            });
            state.controls.set(param.id, control);
            return control.node;
        };
        const grid = el('div', 'create-data-control-grid');
        for (const param of item.params.filter(param => !param.more && shown(param))) grid.appendChild(build(param));
        const more = el('details', 'create-data-more create-data-scenario-more');
        more.open = !!state.scenarioMoreOpen;
        more.addEventListener('toggle', () => { state.scenarioMoreOpen = more.open; });
        const moreGrid = el('div', 'create-data-control-grid');
        for (const param of item.params.filter(param => param.more && shown(param))) moreGrid.appendChild(build(param));
        const moreBody = el('div', 'create-data-more-body');
        moreBody.appendChild(moreGrid);
        more.append(el('summary', 'create-data-more-summary', i18n.t('createDataMoreOf').replace('{scenario}', i18n.t(item.label))), moreBody);
        // What the data is, said plainly.
        const about = el('div', 'create-data-scenario-about');
        if (block.id === 'solar') about.appendChild(el('p', 'create-data-scenario-line', i18n.t('createDataSolarTime')));
        if (item.weather && context.weather) {
            about.appendChild(el('p', 'create-data-scenario-line create-data-scenario-shared',
                i18n.t('createDataWeatherShared').replace('{scenario}', i18n.t(scenarioOf(context.provider).label))));
        }
        about.appendChild(el('p', 'create-data-scenario-line create-data-scenario-synthetic', i18n.t('createDataSynthetic')));
        els.controls.replaceChildren(grid, more, about);
        els.controls.hidden = false;

        this._createDataRewriteAll();
        this._createDataAfterChange();
        this._createDataHideSuggestions();
    };

    // The read-only aids of a scenario's controls, and which presets are on.
    proto._createDataSyncScenario = function() {
        const state = this._createData;
        const block = this._createDataSelected().block;
        for (const { chip, matches } of state.scenarioChips || []) chip.classList.toggle('is-active', matches());
        const latitude = state.controls.get('latitude');
        if (latitude?.hint && block.id === 'solar') {
            // The longest and the shortest day: what a latitude means.
            const june = dayLength(block.values.latitude, 172);
            const december = dayLength(block.values.latitude, 355);
            latitude.hint.textContent = i18n.t('createDataLatitudeDays')
                .replace('{latitude}', latitudeText(block.values.latitude))
                .replace('{min}', i18n.formatNumber(Number(Math.min(june, december).toFixed(1))))
                .replace('{max}', i18n.formatNumber(Number(Math.max(june, december).toFixed(1))));
        }
        const annual = state.controls.get('annual');
        if (annual?.hint) {
            // A year of energy as a day of it, and as a mean power.
            annual.hint.textContent = i18n.t('createDataAnnualHint')
                .replace('{day}', i18n.formatNumber(Number((block.values.annual / 365).toPrecision(3))))
                .replace('{mean}', i18n.formatNumber(Number((block.values.annual / 8760).toPrecision(2))));
        }
        const peak = state.controls.get('peak');
        if (peak?.hint) {
            peak.hint.textContent = i18n.t('createDataPeakHint')
                .replace('{value}', i18n.formatNumber(Number((block.values.peak / 1000).toPrecision(3))))
                .replace('{unit}', block.values.peak >= 2000 ? 'GW' : 'MW');
        }
        const tilt = state.controls.get('tilt');
        if (tilt?.hint && block.id === 'solar') {
            tilt.hint.textContent = i18n.t('createDataTiltHint').replace('{tilt}', String(defaultTilt(block.values.latitude)));
        }
    };

    // The signals of the dataset as generateSignals takes them.
    proto._createDataJobSignals = function({ preview = false } = {}) {
        const state = this._createData;
        return {
            scenarios: state.blocks.map(block => ({ id: block.id, values: block.values, seed: block.seed })),
            signals: state.signals.map((item) => {
                const name = preview && signalNameProblem(item.name) ? '' : item.name.trim();
                return item.block
                    ? { name, scenario: state.blocks.indexOf(item.block), key: item.key }
                    : { name, formula: item.formula.trim(), seed: preview || item.usesSeed ? item.seed : undefined };
            }),
        };
    };

    // The axis the preview is computed on, and how many values that is. The
    // dataset's own axis — except for a scenario: its close-up is its first
    // days at the true step, and a long dataset made of scenarios only is
    // drawn from one sample in k (the same weather: it is a function of time).
    proto._createDataPreviewPlan = function() {
        const state = this._createData;
        const axis = axisFromInput(state.axis);
        const points = axisLength(axis);
        const step = axis.step || 1 / axis.rate;
        const signal = this._createDataSelected();
        if (signal?.block && state.zoomed) {
            const duration = Math.min(axis.duration, (scenarioOf(signal.block.id).zoomDays || PREVIEW_SCENARIO_DAYS) * 86400);
            const short = normalizeAxis({ ...axis, duration });
            return { axis: short, values: datasetValues(axisLength(short), state.signals.length), zoomed: true, days: duration / 86400 };
        }
        if (state.signals.every(item => item.block) && points > PREVIEW_SCENARIO_POINTS) {
            const thin = Math.ceil(points / PREVIEW_SCENARIO_POINTS);
            const coarse = normalizeAxis({ kind: axis.kind, start: axis.start, duration: axis.duration, step: step * thin });
            // A scenario whose samples are means over their interval is not
            // thinned: it is computed at the coarser step.
            const averaged = state.blocks.some(block => scenarioOf(block.id).averaged);
            return { axis: coarse, values: datasetValues(axisLength(coarse), state.signals.length), thin, averaged, step: step * thin };
        }
        return { axis, values: state.values };
    };

    // A scenario's signals, one small plot each, on one time axis.
    proto._createDataDrawScenario = function() {
        const state = this._createData;
        const { els } = state;
        const plan = state.previewPlan || {};
        const block = this._createDataSelected().block;
        const rows = state.signals.map((item, index) => ({ item, index })).filter(({ item }) => item.block === block);
        const first = state.results[rows[0].index]?.envelope;
        els.plots.classList.toggle('is-stale', !first);
        if (!first) return;
        const span = first.x.length ? first.x[first.x.length - 1] - first.x[0] : 86400;
        // Hours for a few days, days up to a couple of years, then years.
        const unit = span <= 4 * 86400 ? 'h' : (span <= 800 * 86400 ? 'day' : 'year');
        const scale = TIME_UNITS[unit];
        rows.forEach(({ item, index }, at) => {
            const series = state.results[index]?.envelope;
            const plot = state.multiplePlots[at];
            if (!plot || !series) return;
            plot.host.classList.toggle('is-selected', index === state.selected);
            plot.draw({
                x: Float64Array.from(series.x, value => value / scale),
                y: series.y,
                xUnit: unitText(unit),
                color: OVERLAY_COLORS[at % OVERLAY_COLORS.length],
                title: `${item.name} · ${item.unit}`,
                includeZero: item.unit !== '°C',
                hideX: at < rows.length - 1,
            });
        });
        els.legend.hidden = true;
        els.previewNote.textContent = plan.zoomed
            ? i18n.t('createDataPreviewFirstDays').replace('{n}', i18n.formatNumber(Number(plan.days.toFixed(1))))
            : (plan.thin > 1
                ? (plan.averaged
                    ? i18n.t('createDataPreviewCoarser').replace('{step}', amountText(secondsAsAmount(plan.step)))
                    : i18n.t('createDataPreviewThinned').replace('{k}', i18n.formatNumber(plan.thin)))
                : '');
    };

    // ── The selected signal ─────────────────────────────────────────────────

    // Everything below the list, shown again for the signal selected.
    proto._createDataShowSignal = function({ keepFocus = false } = {}) {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        for (const button of els.energyCards.querySelectorAll('.create-data-card')) {
            button.setAttribute('aria-pressed', String(button.dataset.scenario === signal.block?.id));
        }
        state.root.classList.toggle('is-scenario', !!signal.block);
        this._createDataSyncZoom();
        if (signal.block) { this._createDataShowScenario(); return; }
        const card = signalCard(signal.card);
        for (const button of els.cards.querySelectorAll('.create-data-card')) {
            button.setAttribute('aria-pressed', String(button.dataset.card === card.id));
        }
        state.root.dataset.card = card.id;
        // Presets: one tap to a first result, for this kind of axis.
        els.presets.replaceChildren();
        if (signal.locked || card.custom) {
            presetsFor(card, state.axis.kind).forEach((preset, index) => {
                const chip = el('button', 'create-data-chip', i18n.t(preset.label));
                chip.type = 'button';
                chip.dataset.preset = String(index);
                chip.addEventListener('click', () => this._createDataApplyPreset(preset));
                els.presets.appendChild(chip);
            });
        }
        this._createDataBuildControls();
        this._createDataRewriteAll();
        this._createDataSyncFormula();
        this._createDataSyncDisplay();
        this._createDataAfterChange();
        if (!keepFocus) this._createDataHideSuggestions();
    };

    // "Zoom on the start" is one state with two switches: the one of the
    // options row and the one in the corner of the preview.
    proto._createDataSyncZoom = function() {
        const state = this._createData;
        for (const button of [state.els.zoomToggle, state.els.zoomCorner]) {
            button.setAttribute('aria-pressed', String(!!state.zoomed));
            button.hidden = state.els.zoomToggle.hidden;
        }
    };

    // The two display switches, shown again for the signal selected.
    proto._createDataSyncDisplay = function() {
        const state = this._createData;
        const signal = this._createDataSelected();
        for (const button of state.els.shape.querySelectorAll('.create-data-segment')) {
            const on = (button.dataset.shape === 'stairs') === !!signal.stairs;
            button.setAttribute('aria-checked', String(on));
            button.tabIndex = on ? 0 : -1;
        }
        state.els.pointsToggle.setAttribute('aria-pressed', String(!!signal.points));
    };

    proto._createDataBuildControls = function() {
        const state = this._createData;
        const signal = this._createDataSelected();
        const card = signalCard(signal.card);
        state.controls.clear();
        const grid = el('div', 'create-data-control-grid');
        const changed = () => {
            this._createDataRewriteAll();
            this._createDataSyncFormula();
            this._createDataAfterChange();
        };
        if (signal.locked) {
            for (const param of card.params) {
                const get = () => signal.values[param.id];
                let control;
                if (param.type === 'pair') {
                    control = this._createDataPair({
                        id: param.id,
                        label: param.label,
                        param,
                        slider: true,
                        get,
                        // One period in the window up to the Nyquist frequency.
                        range: () => {
                            const axis = axisFromInput(state.axis);
                            const low = 1 / axis.duration;
                            return [low, Math.max(low * 2, axisRate(axis) / 2)];
                        },
                        set: (pair, { modeChanged = false } = {}) => {
                            signal.values[param.id] = pair;
                            // Both ends of a sweep follow one switch.
                            if (modeChanged && param.link && signal.values[param.link].mode !== pair.mode) {
                                signal.values[param.link] = flipPair(signal.values[param.link], state.axis.kind);
                                state.controls.get(param.link)?.sync();
                            }
                            changed();
                        },
                    });
                } else if (param.type === 'time') {
                    control = this._createDataTime(param, get, (amount) => { signal.values[param.id] = amount; changed(); });
                } else {
                    control = this._createDataNumber(param, get, (value) => { signal.values[param.id] = value; changed(); });
                }
                if (param.shared) control.node.classList.add('create-data-control-shared');
                state.controls.set(param.id, control);
                grid.appendChild(control.node);
            }
        }
        state.els.controls.replaceChildren(grid);
        state.els.controls.hidden = !signal.locked || !card.params.length;
    };

    proto._createDataSetCard = function(cardId) {
        const state = this._createData;
        const signal = this._createDataSelected();
        const card = signalCard(cardId);
        if (!card) return;
        if (signal.block) {
            // A card says what the selected signal is: the scenario leaves,
            // a signal of this shape takes its place. (A formula ON a
            // scenario's signals is added with "Add signal".)
            const before = this._createDataFamily();
            state.blocks.splice(state.blocks.indexOf(signal.block), 1);
            this._createDataSyncScenarioRows();
            this._createDataFamilyChanged(before);
            const added = this._createDataSignal(state, card.id);
            state.signals.push(added);
            state.selected = state.signals.indexOf(added);
            this._createDataRenderList();
            this._createDataSyncPoints();
            this._createDataShowSignal();
            return;
        }
        const axis = axisFromInput(state.axis);
        signal.card = card.id;
        signal.values = defaultValues(card, axis);
        signal.locked = !card.custom;
        signal.backup = null;
        signal.formula = card.custom ? card.formula({}, { axis }) : signalFormula(card.id, signal.values, axis);
        if (!signal.nameEdited) {
            signal.name = uniqueSignalName(card.name, state.signals.filter(other => other !== signal).map(other => other.name));
            this._createDataRenderList();
        }
        this._createDataShowSignal();
    };

    proto._createDataApplyPreset = function(preset) {
        const state = this._createData;
        const signal = this._createDataSelected();
        const card = signalCard(signal.card);
        if (preset.axis) {
            // A preset that needs another window sets it, the way it would be
            // typed on this kind of axis.
            const axis = normalizeAxis({ ...axisFromInput(state.axis), step: undefined, rate: undefined, ...preset.axis });
            state.axis = inputFromAxis(axis);
            state.axisByKind[state.axis.kind] = state.axis;
            this._createDataSyncAxis();
        }
        if (preset.formula) {
            signal.formula = preset.formula;
        } else {
            signal.values = presetValues(card, preset, axisFromInput(state.axis));
        }
        this._createDataShowSignal();
    };

    proto._createDataSetSeed = function(seed) {
        const state = this._createData;
        const selected = this._createDataSelected();
        selected.seed = seed;
        // A scenario has one seed, for all its signals.
        if (selected.block) {
            selected.block.seed = seed;
            for (const other of state.signals) if (other.block === selected.block) other.seed = seed;
        }
        state.els.seed.value = String(seed);
        this._createDataPreviewSoon(0);
    };

    // The controls write the formula of every signal they still drive.
    proto._createDataRewriteAll = function() {
        const state = this._createData;
        const axis = axisFromInput(state.axis);
        for (const signal of state.signals) {
            if (signal.locked && !signal.block) signal.formula = signalFormula(signal.card, signal.values, axis);
        }
    };

    // The formula block shown again: locked or unlocked, and what it says.
    proto._createDataSyncFormula = function() {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        if (signal.block) return;
        const card = signalCard(signal.card);
        els.formula.value = signal.formula;
        els.formula.readOnly = signal.locked;
        els.formula.tabIndex = 0;
        els.formulaRow.classList.toggle('is-locked', signal.locked);
        els.lockState.innerHTML = signal.locked
            ? `${ICON.lock}<span>${i18n.t('createDataLocked')}</span>`
            : `${ICON.unlock}<span>${i18n.t('createDataUnlocked')}</span>`;
        els.lockState.classList.toggle('is-unlocked', !signal.locked);
        els.unlock.hidden = !signal.locked;
        // A signal that never had controls has nothing to go back to.
        els.relock.hidden = signal.locked || !signal.backup;
        els.formulaName.textContent = `${signal.name || '…'} =`;
        state.root.classList.toggle('is-unlocked', !signal.locked);
        state.root.classList.toggle('is-custom', !!card.custom);
    };

    proto._createDataUnlock = function() {
        const state = this._createData;
        const signal = this._createDataSelected();
        if (!signal.locked) return;
        // What "Back" puts back: the controls and the formula they wrote.
        signal.backup = { card: signal.card, values: clone(signal.values), formula: signal.formula };
        signal.locked = false;
        this._createDataShowSignal();
        state.els.formula.focus({ preventScroll: true });
        state.els.formula.setSelectionRange(signal.formula.length, signal.formula.length);
    };

    proto._createDataRelock = async function() {
        const state = this._createData;
        const signal = this._createDataSelected();
        if (signal.locked || !signal.backup) return;
        // What was typed by hand goes: said first, when anything was typed.
        if (signal.formula.trim() !== signal.backup.formula) {
            const ok = await Modal.confirm(i18n.t('createDataRelockConfirm'), {
                title: i18n.t('createDataRelock'),
                confirmText: i18n.t('createDataRelockDiscard'),
                icon: '↩',
            });
            if (!ok || this._createData !== state) return;
        }
        signal.card = signal.backup.card;
        signal.values = clone(signal.backup.values);
        signal.formula = signal.backup.formula;
        signal.locked = true;
        signal.backup = null;
        this._createDataShowSignal();
    };

    proto._createDataFormulaTyped = function() {
        const state = this._createData;
        const signal = this._createDataSelected();
        if (signal.locked) { state.els.formula.value = signal.formula; return; }
        signal.formula = state.els.formula.value;
        this._createDataAfterChange({ typed: true });
        this._createDataSuggest();
    };

    // ── Autocomplete, while the formula is unlocked ─────────────────────────

    // What can follow the letters before the cursor: the engine's functions
    // and constants, `t`, and the signals above this one.
    proto._createDataSuggestions = function(prefix) {
        const state = this._createData;
        const needle = String(prefix || '').toLowerCase();
        if (!needle) return [];
        const functions = DERIVED_FUNCTIONS
            .filter(fn => fn.name.startsWith(needle))
            .map(fn => ({ type: 'function', name: fn.name, kind: 'fn', complete: fn.arity === 0 }));
        const constants = [...DERIVED_CONSTANTS.keys()]
            .filter(name => !name.startsWith('math.') && name.startsWith(needle))
            .map(name => ({ type: 'constant', name, kind: 'const' }));
        const above = state.signals.slice(0, state.selected).map(signal => signal.name).filter(Boolean);
        const variables = [
            ...(HIDDEN_TIME_OPERAND.startsWith(needle) ? [{ type: 'variable', name: HIDDEN_TIME_OPERAND, kind: i18n.t('createDataSuggestTime') }] : []),
            ...above.filter(name => name.toLowerCase().includes(needle))
                .map(name => ({ type: 'variable', name, kind: i18n.t('createDataSuggestSignal') })),
        ];
        return [...variables, ...functions, ...constants].slice(0, 9);
    };

    proto._createDataSuggest = function() {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        if (signal.locked) { this._createDataHideSuggestions(); return; }
        const input = els.formula;
        const left = input.value.slice(0, input.selectionStart ?? input.value.length);
        const token = derivedNameToken(left);
        const suggestions = this._createDataSuggestions(token);
        if (!suggestions.length) {
            this._createDataHideSuggestions();
            return;
        }
        state.suggestions = suggestions;
        state.suggestionIndex = 0;
        state.suggestionToken = token;
        els.suggestions.replaceChildren(...suggestions.map((suggestion, index) => {
            const option = el('button', 'derived-suggestion create-data-suggestion');
            option.type = 'button';
            option.id = `create-data-suggestion-${index}`;
            option.setAttribute('role', 'option');
            option.dataset.name = suggestion.name;
            option.append(el('span', 'derived-suggestion-name', suggestion.type === 'function' ? `${suggestion.name}()` : suggestion.name),
                el('span', 'derived-suggestion-kind', suggestion.kind));
            // mousedown, not click: the field keeps its focus and its cursor.
            option.addEventListener('pointerdown', (event) => {
                event.preventDefault();
                this._createDataInsertSuggestion(suggestion);
            });
            return option;
        }));
        els.suggestions.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        this._createDataMarkSuggestion();
    };

    proto._createDataMarkSuggestion = function() {
        const state = this._createData;
        [...state.els.suggestions.children].forEach((option, index) => {
            const on = index === state.suggestionIndex;
            option.classList.toggle('active', on);
            option.setAttribute('aria-selected', String(on));
        });
        state.els.formula.setAttribute('aria-activedescendant', `create-data-suggestion-${state.suggestionIndex}`);
    };

    proto._createDataHideSuggestions = function() {
        const state = this._createData;
        if (!state?.els?.suggestions) return;
        state.els.suggestions.hidden = true;
        state.suggestions = null;
        state.els.formula.setAttribute('aria-expanded', 'false');
        state.els.formula.removeAttribute('aria-activedescendant');
    };

    proto._createDataInsertSuggestion = function(suggestion) {
        const state = this._createData;
        const input = state.els.formula;
        const caret = input.selectionStart ?? input.value.length;
        const start = caret - (state.suggestionToken || '').length;
        const text = suggestion.type === 'function' ? `${suggestion.name}()` : suggestion.name;
        input.value = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd ?? caret);
        // Inside the brackets of a function that takes operands; after
        // anything that is complete as written.
        const at = start + text.length - (suggestion.type === 'function' && !suggestion.complete ? 1 : 0);
        input.focus({ preventScroll: true });
        input.setSelectionRange(at, at);
        this._createDataHideSuggestions();
        this._createDataSelected().formula = input.value;
        this._createDataAfterChange({ typed: true });
    };

    proto._createDataFormulaKey = function(event) {
        const state = this._createData;
        const open = !!state.suggestions?.length && !state.els.suggestions.hidden;
        if (!open) return;
        const count = state.suggestions.length;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            state.suggestionIndex = (state.suggestionIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
            this._createDataMarkSuggestion();
        } else if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            this._createDataInsertSuggestion(state.suggestions[state.suggestionIndex]);
        } else if (event.key === 'Escape') {
            // The list closes; the page stays.
            event.preventDefault();
            this._createDataHideSuggestions();
        }
    };

    // ── After any change ────────────────────────────────────────────────────

    // The names are checked, the aids and the summary written, the preview
    // asked for. `typed`: a keystroke in the formula, which waits a little
    // longer before computing.
    proto._createDataAfterChange = function({ typed = false, list = true } = {}) {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        const card = signalCard(signal.card);
        const axis = axisFromInput(state.axis);

        // Names: valid, and each one once.
        state.nameProblem = '';
        state.signals.forEach((item, index) => {
            const problem = signalNameProblem(item.name, state.signals.filter((_, at) => at !== index).map(other => other.name));
            item.nameProblem = problem;
            const node = els.list.children[index];
            node?.classList.toggle('has-name-problem', !!problem);
            if (problem && !state.nameProblem) state.nameProblem = i18n.t(problem).replace('{name}', item.name);
        });
        els.listError.textContent = state.nameProblem;
        els.formulaName.textContent = `${signal.name || '…'} =`;

        // The read-only aids of the controls.
        if (signal.block) this._createDataSyncScenario();
        else if (signal.locked) {
            for (const [id, control] of state.controls) {
                const param = control.param;
                if (!param || !control.hint) continue;
                let text = '';
                if (param.type === 'pair') {
                    const periods = periodsInWindow(signal.values[id], axis);
                    text = i18n.t('createDataPeriodsInWindow').replace('{n}', i18n.formatNumber(Number(periods.toPrecision(4))));
                } else if (param.delayOf && signal.values[id]) {
                    // The phase with its equivalent delay: the pair rule again.
                    const delay = phaseDelay(signal.values[id], signal.values[param.delayOf]);
                    text = `${formulaNumber(signal.values[id])}° = ${delay < 0 ? '−' : ''}${amountText(secondsAsAmount(Math.abs(delay)))}`;
                }
                control.hint.textContent = text;
            }
        }
        // Above Nyquist: said, not refused — a teacher may want to show it.
        // And what a card says of its own settings on this axis (a PWM with
        // too few samples a period), each on a line, with the sampling that
        // fixes it one tap away.
        const formWritten = signal.locked && !signal.block && !card.custom;
        const aliased = formWritten ? aliasedFrequencies(signal.card, signal.values, axis) : [];
        const notices = formWritten ? signalNotices(signal.card, signal.values, axis) : [];
        const lines = [];
        if (aliased.length) {
            lines.push(el('span', 'create-data-notice-line', i18n.t('createDataAlias')
                .replace('{f}', amountText(hzAsAmount(Math.max(...aliased))))
                .replace('{nyquist}', amountText(hzAsAmount(axisRate(axis) / 2)))));
        }
        for (const notice of notices) lines.push(this._createDataNoticeLine(notice));
        els.notice.hidden = !lines.length;
        els.notice.replaceChildren(...lines);

        this._createDataSyncPoints();
        this._createDataSyncStatus();
        if (list) { /* the rows' names are their own fields: nothing to redraw */ }
        if (!state.tooLong) this._createDataPreviewSoon(typed ? 220 : undefined);
        else this._createDataPreviewOff();
    };

    // The line under the formula, the seed, the summary and Create.
    proto._createDataSyncStatus = function() {
        const state = this._createData;
        const { els } = state;
        const signal = this._createDataSelected();
        const empty = !signal.block && !signal.formula.trim();
        const error = empty ? i18n.t('createDataFormulaEmpty') : signal.error;
        els.formula.classList.toggle('is-invalid', !!error);
        els.formula.setAttribute('aria-invalid', String(!!error));
        els.formulaStatus.classList.toggle('is-error', !!error);
        els.formulaStatus.textContent = error
            || i18n.t(signal.locked ? 'createDataFormulaLockedHint' : 'createDataFormulaUnlockedHint');
        els.realization.hidden = !signal.usesSeed;
        els.realization.title = i18n.t(signal.block ? 'createDataNewWeatherTitle' : 'createDataNewRealizationTitle');
        els.seed.value = String(signal.seed);
        els.seedHint.textContent = i18n.t(signal.usesSeed || error ? 'createDataSeedHint' : 'createDataSeedUnused');
        els.overlayToggle.hidden = state.signals.length < 2;

        // A signal that is wrong is marked in the list, selected or not.
        let broken = null;
        state.signals.forEach((item, index) => {
            const wrong = !!item.error || (!item.block && !item.formula.trim());
            els.list.children[index]?.classList.toggle('has-error', wrong);
            if (wrong && !broken) broken = item;
        });
        const points = i18n.t('createDataPoints').replace('{n}', i18n.formatNumber(state.points || 0));
        els.summary.textContent = broken && broken !== signal
            ? i18n.t('createDataSignalBroken').replace('{name}', broken.name || '…')
            : (state.signals.length > 1
                ? i18n.t('createDataSummaryMany').replace('{signals}', String(state.signals.length)).replace('{points}', points)
                : i18n.t('createDataSummary').replace('{name}', signal.name || '…').replace('{points}', points));
        els.summary.classList.toggle('is-error', !!broken && broken !== signal);
        // Not disabled while a preview is on its way: a press then waits for it
        // (_createDataCommit), where a disabled button would swallow the press.
        els.create.disabled = !!broken || !!state.tooLong || !!state.nameProblem || state.busy;
        els.share.disabled = els.create.disabled;
    };

    // ── The preview ─────────────────────────────────────────────────────────

    proto._createDataSyncPreviewLayout = function() {
        const state = this._createData;
        const multiples = !!this._createDataSelected()?.block;
        const spectrum = state.showSpectrum && !multiples;
        state.els.spectrumPlot.hidden = !spectrum;
        state.els.plots.classList.toggle('has-spectrum', spectrum);
        state.els.timePlot.hidden = multiples;
        state.els.multiples.hidden = !multiples;
        state.els.plots.classList.toggle('has-multiples', multiples);
        if (multiples) {
            const count = state.signals.filter(item => item.block === this._createDataSelected().block).length;
            state.els.plots.style.setProperty('--multiples', String(count));
            while (state.multiplePlots.length < count) {
                const host = el('div', 'create-data-plot create-data-plot-multiple');
                state.els.multiples.appendChild(host);
                state.multiplePlots.push(Object.assign(createMiniPlot(host), { host }));
            }
            state.multiplePlots.forEach((plot, index) => { plot.host.hidden = index >= count; });
        }
    };

    proto._createDataPreviewOff = function() {
        const state = this._createData;
        clearTimeout(state.timer);
        state.abort?.abort();
        state.run++;
        state.pending = false;
        state.els.pill.hidden = true;
        state.els.plots.classList.add('is-stale');
        const message = state.tooLong ? state.limitText : '';
        state.els.previewMessage.textContent = message;
        state.els.previewMessage.hidden = !message;
        this._createDataSyncStatus();
    };

    proto._createDataPreviewSoon = function(delay) {
        const state = this._createData;
        if (!state || state.tooLong) return;
        clearTimeout(state.timer);
        // A preview still being computed is of the page as it was: its
        // result is no longer wanted (it would be drawn, and taken for the
        // answer, in the moment before this one starts).
        state.run++;
        state.abort?.abort();
        // A preview is on its way until its drawing is on screen.
        state.pending = true;
        // Whatever changed, a Create pressed before it no longer stands.
        state.commitQueued = false;
        const inline = this._createDataPreviewPlan().values <= PREVIEW_INLINE_VALUES;
        // A small dataset follows the slider frame by frame; a large one waits
        // for the hand to stop.
        const wait = delay ?? (inline ? 16 : 200);
        state.timer = setTimeout(() => this._createDataRunPreview(), wait);
    };

    proto._createDataRunPreview = async function() {
        const state = this._createData;
        if (!state || state.tooLong) return;
        const run = ++state.run;
        state.abort?.abort();
        const plan = this._createDataPreviewPlan();
        const axis = plan.axis;
        const signal = this._createDataSelected();
        const job = {
            axis,
            // Every signal of the dataset, in order: one may read the ones
            // above it, and each row of the list draws its own.
            ...this._createDataJobSignals({ preview: true }),
            envelope: PREVIEW_COLUMNS,
            detail: state.selected,
            zoom: signal.block ? null : { samples: zoomSamples(signal.locked ? signal.card : 'custom', signal.values, axis) },
            spectrum: state.showSpectrum && !signal.block ? { maxSamples: PREVIEW_SPECTRUM_SAMPLES, points: 3000 } : null,
            keepValues: false,
            tolerant: true,
        };
        this._createDataSyncPreviewLayout();
        state.els.previewMessage.hidden = true;
        let result;
        try {
            const pool = plan.values > PREVIEW_INLINE_VALUES ? getAnalysisPool() : null;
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
            signal.error = err?.message || String(err);
            this._createDataSyncStatus();
            return;
        }
        if (this._createData !== state || run !== state.run) return;
        state.els.pill.hidden = true;
        state.pending = false;
        state.results = result.signals;
        state.previewPlan = plan;
        state.els.plots.classList.remove('is-stale');
        const later = new Map(state.signals.map((item, index) => [item.name, index]));
        state.signals.forEach((item, index) => {
            const outcome = result.signals[index] || {};
            item.usesSeed = !!outcome.usesSeed;
            item.error = outcome.error || '';
            // The engine's own words — except for the one case it cannot know:
            // a signal further down the list.
            const unknown = /^Unknown variable "(.+)"\.$/.exec(item.error);
            if (unknown && later.get(unknown[1]) > index) item.error = i18n.t('createDataUsesLater').replace('{name}', unknown[1]);
            else if (unknown && unknown[1] === item.name) item.error = i18n.t('createDataUsesItself').replace('{name}', unknown[1]);
            else if (item.error) item.error = formulaErrorText(item.error, i18n, outcome.errorInfo || null);
            // A formula that parses and gives no number (log of a negative, 0/0).
            if (!item.error && outcome.stats && !outcome.stats.finite) item.error = i18n.t('createDataFormulaNotFinite');
            // The row's little drawing is the signal itself.
            // (A scenario's close-up is its first days: the row keeps the whole.)
            if (plan.zoomed && item.art) return;
            item.art = outcome.envelope ? seriesPath(outcome.envelope.y, 64, 32, 4) : '';
            state.els.list.children[index]?.querySelector('.art-line')?.setAttribute('d', item.art);
        });
        this._createDataSyncStatus();
        this._createDataDrawPreview();
        if (state.commitQueued) {
            state.commitQueued = false;
            this._createDataCommit();
        }
    };

    proto._createDataDrawPreview = function() {
        const state = this._createData;
        const results = state?.results;
        const preview = results?.[state.selected];
        if (!preview) return;
        if (this._createDataSelected().block) { this._createDataDrawScenario(); return; }
        const axis = axisFromInput(state.axis);
        // The drawings are over t, in seconds: shown in the unit the window
        // reads in — seconds, hours, days.
        const zoomed = state.zoomed && preview.zoom;
        const series = zoomed ? preview.zoom : preview.envelope;
        // A signal that is wrong for now keeps its last drawing, dimmed: the
        // plot is not emptied on every unfinished keystroke.
        state.els.plots.classList.toggle('is-stale', !series);
        if (!series) return;
        const span = series.x.length ? series.x[series.x.length - 1] - series.x[0] : axis.duration;
        const unit = secondsAsAmount(span || axis.duration, [...new Set([...rhythmFor(axis.kind).period, ...DURATION_UNITS_BY_KIND[axis.kind], 's'])].sort((a, b) => TIME_UNITS[a] - TIME_UNITS[b])).unit;
        const scale = TIME_UNITS[unit];
        const scaled = x => (scale === 1 ? x : Float64Array.from(x, value => value / scale));
        const overlay = state.overlay && state.signals.length > 1 && !zoomed;
        const others = overlay
            ? state.signals.map((item, index) => ({ item, index, outcome: results[index] }))
                .filter(({ index, outcome }) => index !== state.selected && outcome?.envelope)
                .map(({ item, index, outcome }) => ({
                    x: scaled(outcome.envelope.x), y: outcome.envelope.y, color: OVERLAY_COLORS[index % OVERLAY_COLORS.length],
                    stairs: item.stairs && !outcome.envelope.reduced,
                }))
            : [];
        const selectedSignal = this._createDataSelected();
        // A drawing reduced to columns has no samples to hold or to mark.
        const whole = zoomed || !preview.envelope.reduced;
        const tooMany = selectedSignal.points && (!whole || series.x.length > 600);
        state.timePlot.draw({
            x: scaled(series.x),
            y: series.y,
            xUnit: unitText(unit),
            color: overlay ? OVERLAY_COLORS[state.selected % OVERLAY_COLORS.length] : null,
            others,
            title: zoomed
                ? i18n.t('createDataPreviewZoomed').replace('{n}', i18n.formatNumber(series.x.length))
                : i18n.t('createDataPreviewTime'),
            // The Points switch decides, zoomed on the start or not: a line
            // alone when it is off, however few the samples.
            stairs: selectedSignal.stairs && whole,
            points: selectedSignal.points && !tooMany,
        });
        // Which line is which, when they are drawn together.
        state.els.legend.hidden = !overlay;
        if (overlay) {
            state.els.legend.replaceChildren(...state.signals.map((item, index) => {
                const entry = el('span', 'create-data-legend-item', item.name);
                entry.style.setProperty('--signal-color', OVERLAY_COLORS[index % OVERLAY_COLORS.length]);
                entry.classList.toggle('is-selected', index === state.selected);
                return entry;
            }));
        }
        const notes = [];
        if (tooMany) notes.push(i18n.t('createDataMarkersTooMany'));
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
                const top = Math.min(spectrum.nyquist, Math.max(spectrum.frequencies[last] * 1.6, spectrum.nyquist * 0.02)) || spectrum.nyquist;
                const frequencyUnit = hzAsAmount(top).unit;
                const frequencyScale = FREQUENCY_UNITS[frequencyUnit];
                state.spectrumPlot.draw({
                    x: frequencyScale === 1 ? spectrum.frequencies : Float64Array.from(spectrum.frequencies, value => value / frequencyScale),
                    y: spectrum.amplitudes,
                    xUnit: unitText(frequencyUnit),
                    xRange: [0, top / frequencyScale],
                    includeZero: true,
                    fill: true,
                    title: i18n.t('createDataPreviewSpectrum'),
                });
                if (spectrum.capped) notes.push(i18n.t('createDataSpectrumCapped').replace('{n}', i18n.formatNumber(spectrum.samples)));
            } else {
                state.spectrumPlot.draw({ x: [], y: [], title: i18n.t('createDataSpectrumNone') });
            }
        }
        state.els.previewNote.textContent = notes.join(' ');
    };

    // ── The link ────────────────────────────────────────────────────────────

    // What the page would create, as a link carries it: the recipe, the
    // formulas and the seeds (src/generator/share-link.js).
    proto._createDataShareDataset = function() {
        const state = this._createData;
        const axis = axisFromInput(state.axis);
        const formulas = state.signals.filter(signal => !signal.block);
        return {
            name: state.editFileId ? this.files.get(state.editFileId)?.name || '' : '',
            recipe: normalizeGeneratedRecipe({
                family: 'signals',
                axis,
                input: { sampling: normalizePair(state.axis.sampling), duration: clone(state.axis.duration) },
                scenarios: state.blocks.map(block => ({ id: block.id, values: clone(block.values), seed: block.seed })),
                cards: formulas.filter(signal => signal.locked)
                    .map(signal => ({ name: signal.name.trim(), card: signal.card, values: completeValues(signalCard(signal.card), signal.values, axis) })),
                display: formulas.filter(signal => signal.stairs || signal.points)
                    .map(signal => ({ name: signal.name.trim(), stairs: signal.stairs, points: signal.points })),
            }),
            signals: formulas.map(signal => ({ name: signal.name.trim(), formula: signal.formula.trim(), ...(signal.usesSeed ? { seed: signal.seed } : {}) })),
            each: !!state.els.shareEach.checked,
        };
    };

    // "Copy link": the dataset as it is on the page, whether created or not.
    proto._createDataCopyLink = async function() {
        const state = this._createData;
        if (!state || state.busy || state.tooLong || state.nameProblem) return;
        // The preview says which signals have a noise, and that the formulas
        // are right: wait for it.
        for (let i = 0; i < 100 && state.pending && this._createData === state; i++) await new Promise(resolve => setTimeout(resolve, 50));
        if (this._createData !== state || state.pending) return;
        if (state.signals.some(signal => signal.error || (!signal.block && !signal.formula.trim()))) return;
        await this._copyShareLink(this._createDataShareDataset());
    };

    // ── Create ──────────────────────────────────────────────────────────────

    proto._createDataCommit = async function() {
        const state = this._createData;
        if (!state || state.busy || state.tooLong || state.nameProblem) return;
        // A preview still on its way says whether the formulas are right:
        // Create waits for it, and goes ahead when it comes back clean.
        if (state.pending) { state.commitQueued = true; return; }
        if (state.signals.some(signal => signal.error || (!signal.block && !signal.formula.trim()))) return;
        // A dataset rewritten without a signal it had (taken off the list, or
        // given another name) takes with it what Data Tools computed from that
        // signal — a derivative, a filtered copy — which nothing can compute
        // again. Deleting the signal from the list of variables says so and
        // asks; so does this.
        const rewritten = state.editFileId && this.files.has(state.editFileId) ? state.editFileId : null;
        if (rewritten) {
            const data = this.plotManager.files.get(rewritten)?.data;
            const kept = new Set(state.signals.map(signal => signal.name.trim()));
            const had = [...(this.derivedByFile.get(rewritten)?.values() || [])].filter(entry => entry.formula).map(entry => entry.name);
            const gone = had.filter(name => !kept.has(name));
            const tools = this.dataToolVariablesByFile?.get(rewritten);
            const orphans = [...new Set(gone.flatMap(name => this._variableDependents(rewritten, data, name)))]
                .filter(name => tools?.has(name));
            if (orphans.length) {
                const ok = await Modal.confirm(emphasizedToHtml(i18n.t('createDataUpdateDropsTools')
                    .replace('{gone}', emphasizeList(gone.filter(name => this._variableDependents(rewritten, data, name).some(dependent => tools.has(dependent)))))
                    .replace('{names}', emphasizeList(orphans))), {
                    html: true,
                    icon: '🗑️',
                    title: i18n.t('createDataUpdate'),
                    confirmText: i18n.t('createDataUpdate'),
                });
                if (!ok || this._createData !== state) return;
                // Out of every registry and every panel, deepest first: none
                // is left as a transformation of a signal that is not there.
                for (const name of [...orphans].reverse()) this._removeGeneratedVariable(rewritten, data, name);
                this._refreshPlotsAfterVariableRemoval?.(rewritten, data);
                this._syncDataTools?.();
            }
        }
        const axis = axisFromInput(state.axis);
        const points = axisLength(axis);
        // The formulas; the scenarios' signals are the dataset's own data.
        const formulas = state.signals.filter(signal => !signal.block);
        const signals = formulas.map(signal => ({
            name: signal.name.trim(),
            formula: signal.formula.trim(),
            seed: signal.usesSeed ? signal.seed : undefined,
        }));
        const scenarios = state.blocks.map(block => ({ id: block.id, values: clone(block.values), seed: block.seed }));
        const scenarioNames = state.signals.filter(signal => signal.block).map(signal => signal.name);
        const allNames = state.signals.map(signal => signal.name.trim());
        const recipe = {
            family: 'signals',
            axis,
            // The page's memory: the axis as typed, and the controls of every
            // signal whose formula is still theirs.
            input: { sampling: normalizePair(state.axis.sampling), duration: clone(state.axis.duration) },
            ...(scenarios.length ? { scenarios } : {}),
            cards: formulas.filter(signal => signal.locked)
                .map(signal => ({ name: signal.name.trim(), card: signal.card, values: completeValues(signalCard(signal.card), signal.values, axis) })),
            display: state.signals.filter(signal => signal.stairs || signal.points)
                .map(signal => ({ name: signal.name.trim(), stairs: signal.stairs, points: signal.points })),
        };
        const display = new Map(state.signals.map(signal => [signal.name.trim(), { stairs: signal.stairs, points: signal.points }]));
        let time = null;
        let scenarioData = null;
        try {
            // A large dataset is computed off the main thread, with a way out.
            const pool = datasetValues(points, allNames.length) > GENERATE_INLINE_SAMPLES ? getAnalysisPool() : null;
            if (pool) {
                state.busy = true;
                state.createAbort = new AbortController();
                state.els.busyText.textContent = i18n.t('createDataCreating').replace('{name}', allNames.join(', '));
                state.els.busy.hidden = false;
                state.root.classList.add('is-busy');
                this._createDataSyncStatus();
                const job = this._createDataJobSignals();
                const result = await pool.run('generate:signals', { axis, ...job }, { signal: state.createAbort.signal });
                scenarioData = scenarios.map(() => ({}));
                let at = 0;
                job.signals.forEach((item, index) => {
                    if (item.scenario != null) scenarioData[item.scenario][item.key] = result.signals[index].values;
                    else signals[at++].values = result.signals[index].values;
                });
                time = result.time;
            }
            if (this._createData !== state) return;
            const editing = state.editFileId && this.files.has(state.editFileId) ? state.editFileId : null;
            let fileId = editing;
            let fresh = allNames;
            let placed = false;
            if (editing) {
                const before = new Set([...(this.derivedByFile.get(editing)?.keys() || []), ...this._generatedScenarioNames(this._generatedRecipe(editing))]);
                fresh = fresh.filter(name => !before.has(name));
                // The new signals join the panel that already draws the
                // dataset: named there before the rewrite, so the one redraw
                // the rewrite does draws them too (a trace added to a panel in
                // the middle of its redraw races inside Plotly).
                const home = [...this.plotManager.plots.values()]
                    .find(plot => plot.mode === 'timeseries' && plot.traces.some(trace => trace.fileId === editing));
                if (home && fresh.length) {
                    for (const name of fresh) {
                        home.traces.push({
                            varName: name,
                            color: this.plotManager._nextTraceColor(home.traces),
                            fileId: editing,
                            axis: 'y',
                            ...(display.get(name)?.stairs ? { lineShape: 'hv' } : {}),
                        });
                        if (display.get(name)?.points && !home.timeseriesStacked) home.showSamples = true;
                    }
                    placed = true;
                }
                this._updateGeneratedDataset(editing, recipe, signals, { time, scenarios: scenarioData });
            } else {
                fileId = this._registerGeneratedDataset(recipe, null, { deferUi: true, time, scenarios: scenarioData });
                try {
                    for (const signal of signals) this._addGeneratedSignal(fileId, signal, { deferUi: true });
                } catch (err) {
                    this._discardGeneratedFile(fileId);
                    throw err;
                }
            }
            this.closeCreateData();
            await this._showGeneratedDataset(fileId);
            // The new signals are drawn together, in one panel: beside a
            // signal of the dataset that is already drawn, when there is one.
            const drawn = editing
                ? allNames.find(name => !fresh.includes(name) && this._isVariablePlotted?.(fileId, name))
                : null;
            // A scenario opens on the two signals that tell its story — the
            // sun and the power it gives — each on its own axis: the others
            // are in the list, one tap away.
            if (!editing && scenarios.length) {
                const first = firstPlot(scenarios);
                fresh = fresh.filter(name => !scenarioNames.includes(name) || first.left.includes(name) || first.right.includes(name));
                for (const name of first.right) display.set(name, { ...(display.get(name) || {}), right: true });
            }
            // A dataset just registered had its rebuild deferred; one rewritten
            // in place has just had its panels redrawn.
            if (!placed) {
                this._plotGeneratedSignals(fileId, fresh, drawn || null, display, {
                    rebuild: !editing,
                    openingMs: !editing && opensOnFirstWeek(axis) ? OPENING_WEEK_MS : 0,
                });
            }
        } catch (err) {
            if (this._createData !== state) return;
            state.busy = false;
            state.els.busy.hidden = true;
            state.root.classList.remove('is-busy');
            if (err?.name !== 'AbortError') {
                state.els.summary.textContent = i18n.t('createDataFailed').replace('{error}', err?.message || String(err));
                state.els.summary.classList.add('is-error');
            }
            state.els.create.disabled = false;
        }
    };

    // The new signals drawn together in one panel, each the way the page
    // showed it: beside a signal of the dataset that is already drawn when
    // one is given, else in the panel on screen (the phone layout's) or the
    // first empty one, else in a new panel.
    //
    // The line shape is the trace's own — the field the View menu's Line shape
    // sets — handed over before the curve is built (`traceStyle`). The points
    // are the panel's Samples mark of the Marks menu, which belongs to the
    // panel, not to a trace: it is turned on for the panel when any of the
    // new signals asked for its points.
    proto._plotGeneratedSignals = function(fileId, names, beside = null, display = new Map(), { rebuild = true, openingMs = 0 } = {}) {
        if (!names.length || typeof document === 'undefined') return;
        const manager = this.plotManager;
        let panelId = null;
        if (this._compactIsActive?.()) {
            const active = this._compactActivePanelId?.();
            if (active != null && (manager.plots.get(active)?.mode || 'timeseries') === 'timeseries') panelId = active;
        }
        if (panelId === null && beside) {
            for (const [id, plot] of manager.plots) {
                if (plot.mode === 'timeseries' && plot.traces.some(trace => trace.fileId === fileId && trace.varName === beside)) { panelId = id; break; }
            }
        }
        if (panelId === null) {
            for (const [id, plot] of manager.plots) {
                if (plot.mode === 'timeseries' && !plot.traces.length) { panelId = id; break; }
            }
        }
        if (panelId !== null) {
            // The dataset was registered with its rebuild deferred: now.
            if (rebuild) manager._rebuildAllPanels?.();
        } else {
            panelId = this._openPanelForDataset();
            if (panelId === null) {
                manager._rebuildAllPanels?.();
                panelId = document.querySelector('.layout-panel')?.dataset.id ?? null;
            }
        }
        if (panelId === null) return;
        const panelEl = document.querySelector(`.layout-panel[data-id="${panelId}"]`);
        if (!panelEl) return;
        if (names.some(name => display.get(name)?.points)) {
            if (!manager.plots.has(panelId)) manager.plots.set(panelId, manager._makeState());
            const plot = manager.plots.get(panelId);
            if (plot.mode === 'timeseries' && !plot.timeseriesStacked) plot.showSamples = true;
        }
        // A signal in another unit goes on the right axis — when the panel is
        // empty: the axis is then part of the chart from its first drawing.
        const state_ = manager.plots.get(panelId);
        const right = names.find(name => display.get(name)?.right);
        const useRight = !!right && names.length > 1 && (!state_ || (!state_.div && !state_.traces?.length && (state_.mode || 'timeseries') === 'timeseries'));
        if (useRight) {
            if (!state_) manager.plots.set(panelId, manager._makeState());
            const plot = manager.plots.get(panelId);
            plot.timeseriesY2Enabled = true;
            plot.timeseriesStacked = false;
        }
        // A long calendar dataset opens on its first week — when the panel is
        // empty: a panel that already shows a window keeps it.
        const target = manager.plots.get(panelId);
        const opens = openingMs > 0 && (!target || (!target.div && !target.traces?.length && (target.mode || 'timeseries') === 'timeseries'));
        if (opens) {
            if (!target) manager.plots.set(panelId, manager._makeState());
            manager.plots.get(panelId)._openingTimeSpanMs = openingMs;
        }
        manager.withActiveFile(fileId, () => {
            for (const name of names) {
                manager.addTrace(panelId, name, panelEl, {
                    ...(display.get(name)?.stairs ? { traceStyle: { lineShape: 'hv' } } : {}),
                    ...(useRight && display.get(name)?.right ? { axis: 'y2' } : {}),
                });
            }
        });
        manager._syncMarksControls?.(panelId);
        this._compactSyncPanels?.();
        // Said once, where the app says such things: the rest is one Fit X away.
        if (opens && manager.plots.get(panelId)?.div?.layout?.xaxis?.autorange === false) {
            this._showTransientStatus?.(i18n.t('createDataOpensOnWeek'));
        }
    };

    // Whether a panel draws this signal.
    proto._isVariablePlotted = function(fileId, name) {
        for (const plot of this.plotManager.plots.values()) {
            if (plot.traces?.some(trace => trace.fileId === fileId && trace.varName === name)) return true;
        }
        return false;
    };

}
