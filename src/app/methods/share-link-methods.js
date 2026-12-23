// The link that recreates a generated dataset, in the app: the button that
// copies it, and the page that opens with one.
//
// The format and its strict reading are in src/generator/share-link.js. Here:
//
//   · `_shareDatasetOf(fileId)` — what a link carries of a dataset that is
//     open: its recipe, and its formula signals as they are now (edited
//     since, renamed, removed: the formulas are the truth);
//   · `_copyShareLink(dataset)` — the address on the clipboard, or the
//     phone's own share sheet where there is one; a link too long is said to
//     be, never cut;
//   · `openShareLinkFromUrl()` — at start, an address that carries a dataset
//     makes it, through the very functions Create uses (the worker for a
//     large one), and plots it. The address is then rewritten to the link of
//     what was made — with the student's seed when each opening draws its own
//     — so a reload gives the same dataset again and the address bar is the
//     student's own link.
//
// The address is always the published site's (www.unditas.com), from the
// desktop edition too: a link is something to send, and what it opens is the
// web app. (On another host — a local build, a test — it is that host's.)

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import { getAnalysisPool } from '../../core/analysis-pool.js';
import { newNoiseSeed } from '../../expr/noise.js';
import { axisLength } from '../../generator/axis.js';
import { blockSignals, firstPlot } from '../../generator/energy/scenarios.js';
import { GENERATE_INLINE_SAMPLES, datasetValues, generatedLimits } from '../../generator/limits.js';
import { SHARE_ERRORS, isShareLink, readShareLink, shareFragmentWithSeed, withStudentSeed, writeShareLink } from '../../generator/share-link.js';
import { ONLINE_VERSION_URL } from '../constants.js';
import { opensOnFirstWeek } from './create-data-methods.js';
import { normalizeGeneratedRecipe } from './generated-dataset-methods.js';

const OPENING_WEEK_MS = 7 * 86400000;

export function installShareLinkMethods(TargetClass) {
    const proto = TargetClass.prototype;

    // Where a link points: the published site, or this page when it is
    // served from somewhere else that is not the desktop edition.
    proto._shareLinkBase = function() {
        const here = globalThis.location;
        const elsewhere = here && /^https?:$/.test(here.protocol) && !this.capabilities?.isDesktop && !this.capabilities?.isPublishedLight;
        return elsewhere ? `${here.origin}${here.pathname}` : ONLINE_VERSION_URL;
    };

    /** What a link carries of an open generated dataset, or null. */
    proto._shareDatasetOf = function(fileId) {
        const entry = this.files.get(fileId);
        const recipe = this._generatedRecipe?.(entry);
        if (!recipe) return null;
        const signals = [...(this.derivedByFile.get(fileId)?.values() || [])]
            .filter(item => item.formula)
            .map(item => ({ name: item.name, formula: item.formula, ...(Number.isInteger(item.seed) ? { seed: item.seed } : {}) }));
        const kept = new Set(signals.map(signal => signal.name));
        return {
            name: entry.name,
            recipe: {
                ...recipe,
                // The page's memory of signals that are no longer there is not sent.
                ...(recipe.cards ? { cards: recipe.cards.filter(card => kept.has(card.name)) } : {}),
                ...(recipe.display ? { display: recipe.display.filter(item => kept.has(item.name)) } : {}),
            },
            signals,
        };
    };

    /** The address of a dataset, or `{ ok: false, length }` when it is too long to be one. */
    proto._shareLinkFor = function(dataset) {
        const base = this._shareLinkBase();
        const written = writeShareLink(dataset, { baseLength: base.length });
        return written.ok ? { ok: true, url: `${base}${written.fragment}` } : written;
    };

    /**
     * Copy the link of a dataset — or hand it to the phone's share sheet.
     * @returns {Promise<string|null>} the address, or null when there is none
     */
    proto._copyShareLink = async function(dataset) {
        if (!dataset) return null;
        const link = this._shareLinkFor(dataset);
        if (!link.ok) {
            await Modal.alert(i18n.t('shareLinkErrorTitle'), i18n.t('shareLinkTooLong').replace('{n}', i18n.formatNumber(link.length)), { icon: '🔗' });
            return null;
        }
        this._lastShareLink = link.url;
        // A phone has a share sheet, which is where a link is sent from.
        if (this._compactIsActive?.() && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({ title: dataset.name || i18n.t('createDataTitle'), url: link.url });
                return link.url;
            } catch (err) {
                // Closed without sending: nothing to say. Anything else: copy.
                if (err?.name === 'AbortError') return link.url;
            }
        }
        const copied = await copyTextToClipboard(link.url);
        if (copied) this._showTransientStatus?.(i18n.t(dataset.each ? 'shareLinkCopiedEach' : 'shareLinkCopied'));
        else await Modal.alert(i18n.t('shareLinkErrorTitle'), link.url, { icon: '🔗' });
        return link.url;
    };

    /** The link of an open generated dataset, from its row. */
    proto.copyGeneratedDatasetLink = function(fileId) {
        return this._copyShareLink(this._shareDatasetOf(fileId));
    };

    /**
     * Make the dataset a link carries (or the assistant's create_dataset
     * asks for). The same path as Create: the worker for a large one, the
     * formulas through the formula engine. `signal` stops the worker job.
     * @returns {Promise<string>} the file id
     */
    proto._createSharedDataset = async function(dataset, { signal = null } = {}) {
        const recipe = normalizeGeneratedRecipe({ ...dataset.recipe, ...(Number.isInteger(dataset.seed) ? { shareSeed: dataset.seed } : {}) });
        const axis = recipe.axis;
        const blocks = recipe.scenarios || [];
        const scenarioRows = blocks.flatMap((block, index) => blockSignals(blocks, index).map(signal => ({ name: signal.name, scenario: index, key: signal.key })));
        const signals = dataset.signals.map(signal => ({ ...signal }));
        const names = [...scenarioRows.map(row => row.name), ...signals.map(signal => signal.name)];
        if (new Set(names).size !== names.length) throw new Error('Two signals have the same name.');
        let time = null;
        let scenarioData = null;
        const pool = datasetValues(axisLength(axis), names.length) > GENERATE_INLINE_SAMPLES ? getAnalysisPool() : null;
        if (pool) {
            const result = await pool.run('generate:signals', { axis, scenarios: blocks, signals: [...scenarioRows, ...signals] }, signal ? { signal } : undefined);
            scenarioData = blocks.map(() => ({}));
            scenarioRows.forEach((row, index) => { scenarioData[row.scenario][row.key] = result.signals[index].values; });
            signals.forEach((signal, index) => { signal.values = result.signals[scenarioRows.length + index].values; });
            time = result.time;
        }
        const fileId = this._registerGeneratedDataset(recipe, dataset.name || null, { deferUi: true, time, scenarios: scenarioData });
        try {
            for (const signal of signals) this._addGeneratedSignal(fileId, signal, { deferUi: true });
        } catch (err) {
            this._discardGeneratedFile(fileId);
            throw err;
        }
        await this._showGeneratedDataset(fileId);
        // Drawn as Create draws it.
        const display = new Map((recipe.display || []).map(item => [item.name, { stairs: !!item.stairs, points: !!item.points }]));
        let shown = names;
        if (blocks.length) {
            const first = firstPlot(blocks);
            const scenarioNames = new Set(scenarioRows.map(row => row.name));
            shown = names.filter(name => !scenarioNames.has(name) || first.left.includes(name) || first.right.includes(name));
            for (const name of first.right) display.set(name, { ...(display.get(name) || {}), right: true });
        }
        this._plotGeneratedSignals(fileId, shown, null, display, { rebuild: true, openingMs: opensOnFirstWeek(axis) ? OPENING_WEEK_MS : 0 });
        return fileId;
    };

    /**
     * At start: an address that carries a dataset makes it. A link that
     * cannot be read says why, in a sentence, and makes nothing.
     * @returns {Promise<string|null>} the file id, or null
     */
    proto.openShareLinkFromUrl = async function() {
        const hash = globalThis.location?.hash || '';
        if (!isShareLink(hash)) return null;
        const limits = generatedLimits(!!this._compactIsActive?.());
        const clearAddress = () => {
            try { globalThis.history?.replaceState?.(null, '', `${globalThis.location.pathname}${globalThis.location.search}`); } catch (_) { /* the address stays */ }
        };
        const refuse = async (reason, read = null) => {
            clearAddress();
            let text = i18n.t(reason).replace('{max}', i18n.formatNumber(limits.max));
            // A link that lost a part says how much of it arrived.
            if (Number.isFinite(read?.expected)) {
                text += ` ${i18n.t('shareLinkDamagedCount').replace('{got}', i18n.formatNumber(read.received)).replace('{of}', i18n.formatNumber(read.expected))}`;
            }
            await Modal.alert(i18n.t('shareLinkErrorTitle'), text, { icon: '🔗' });
            return null;
        };
        const read = readShareLink(hash, { maxValues: limits.max });
        if (!read.ok) return refuse(read.reason, read);
        let dataset = read.dataset;
        // A seed for each opening: drawn here, unless the address names one.
        const student = dataset.each ? (Number.isInteger(dataset.seed) ? dataset.seed : newNoiseSeed()) : null;
        if (student !== null) dataset = withStudentSeed(dataset, student);
        let fileId;
        try {
            fileId = await this._createSharedDataset({ ...dataset, seed: student });
        } catch (err) {
            // A formula the engine refuses, a name used twice: the link is not valid.
            console.warn('[share link]', err);
            return refuse(SHARE_ERRORS.invalid);
        }
        // The address becomes the link of what was made: a reload gives the
        // same dataset, and the address bar is this student's own link.
        try {
            // Written clean: whatever the carrier added to it is gone.
            globalThis.history?.replaceState?.(null, '', `${globalThis.location.pathname}${globalThis.location.search}${shareFragmentWithSeed(hash, student)}`);
        } catch (_) { /* the address stays as it came */ }
        // The student's seed stays long enough to be written down; it is also
        // in the address, and in what hovering the dataset's badge says.
        if (student !== null) this._showTransientStatus?.(i18n.t('shareLinkStudentSeed').replace('{seed}', String(student)), 12000);
        else this._showTransientStatus?.(i18n.t('shareLinkOpened'), 4000);
        return fileId;
    };
}
