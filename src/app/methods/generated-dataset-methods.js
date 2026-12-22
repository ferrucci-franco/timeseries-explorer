// Generated datasets: files the app creates, with no source file.
//
// A generated dataset is a time axis given by a rule (src/generator/axis.js)
// and signals on it. It is a file entry like any other — listed with the
// files, plotted, analysed, exported, used by the Data Tools — plus one field,
// its RECIPE:
//
//     entry.generated = {
//         version: 2, family: 'signals',
//         axis:  { kind, start, duration, rate | step },
//         input: { sampling, duration },      how the axis was typed (the page)
//         cards: [{ name, card, values }],    the page's controls, per signal
//         display: [{ name, stairs?, points? }],   how a signal is drawn
//         scenarios: [{ id, values, seed, names }],   the energy scenarios
//     }
//
// For the `signals` family the DATA is the axis and nothing else: every
// signal is a formula variable on that axis (derived-methods.js), listed in
// `derivedByFile` with its formula and, when it has noise, its seed. So the
// signals stay editable, and a saved view holds all it takes to make the same
// data again: the axis here, the formulas and seeds where every derived
// variable is saved. The values are never written to a view or a project;
// they are computed again, to the same doubles (src/expr/noise.js).
//
// `input` and `cards` are the "Create data" page's memory, so that opening
// the dataset in the page again shows the fields and sliders as they were:
// a card is used only while the formula it writes is still the signal's
// formula (the formula is the truth; a card that no longer matches is
// ignored). Version 1 (PR #450) had neither, and the kinds `seconds` and
// `calendar` only: it loads as it is.
//
// The formulas of a generated dataset read `t`, the seconds since its start
// (src/expr/parse.js, HIDDEN_TIME_OPERAND), the same in the three axis kinds.
// `time` is still the axis as the file holds it — seconds, or epoch
// milliseconds on a calendar axis, as on any file — so a version-1 formula
// over `time` means what it meant.
//
// A SCENARIO (src/generator/energy/scenarios.js: a solar site, a wind site) is
// a named generator with a few parameters. Its signals are not formulas: they
// are DATA of the dataset, variables like a file's columns, with a unit, made
// again from `scenarios[i]` — the scenario's id, its values and its seed —
// every time the dataset is built (Create, Reload, a view restored). A
// formula of the dataset may read them by name. The page, the file entry, the
// sessions and the limits are the same. docs/data-generator.md has the design.

import i18n from '../../i18n/index.js';
import { HIDDEN_TIME_OPERAND, hasHiddenTimeOperand } from '../../expr/parse.js';
import { axisIsElapsed, axisLength, buildAxis, buildElapsed, normalizeAxis, sameAxis } from '../../generator/axis.js';
import { GENERATED_TIME_NAME } from '../../generator/generate.js';
import { blockSignals, generateScenarios, normalizeScenarioBlock, scenario } from '../../generator/energy/scenarios.js';
import { UNIT_LABELS, hzAsAmount, secondsAsAmount } from '../../generator/rhythm.js';

export const GENERATED_RECIPE_VERSION = 2;

// What each family adds to the time axis: the variables that are not formulas.
// `signals` adds none.
export const GENERATED_FAMILIES = {
    signals: { variables: () => ({}) },
};

const clone = value => JSON.parse(JSON.stringify(value));

export function normalizeGeneratedRecipe(recipe) {
    const family = GENERATED_FAMILIES[recipe?.family] ? recipe.family : 'signals';
    const cards = Array.isArray(recipe?.cards)
        ? recipe.cards.filter(item => item && typeof item.name === 'string' && typeof item.card === 'string')
            .map(item => ({ name: item.name, card: item.card, values: clone(item.values || {}) }))
        : [];
    // How a signal is drawn when it is not a plain line: as stairs, with a
    // point at each sample.
    const display = Array.isArray(recipe?.display)
        ? recipe.display.filter(item => item && typeof item.name === 'string' && (item.stairs || item.points))
            .map(item => ({ name: item.name, ...(item.stairs ? { stairs: true } : {}), ...(item.points ? { points: true } : {}) }))
        : [];
    const scenarios = Array.isArray(recipe?.scenarios) ? recipe.scenarios.map(normalizeScenarioBlock).filter(Boolean) : [];
    return {
        version: GENERATED_RECIPE_VERSION,
        family,
        axis: normalizeAxis(recipe?.axis),
        ...(recipe?.input && typeof recipe.input === 'object' ? { input: clone(recipe.input) } : {}),
        ...(cards.length ? { cards } : {}),
        ...(display.length ? { display } : {}),
        ...(scenarios.length ? { scenarios } : {}),
        // The seed a student's copy was made with, when the dataset came from
        // a link that gives each opening its own (share-link-methods.js).
        ...(Number.isInteger(recipe?.shareSeed) && recipe.shareSeed >= 0 ? { shareSeed: recipe.shareSeed } : {}),
        ...(recipe?.generator ? { generator: clone(recipe.generator) } : {}),
    };
}

/** A unit as the page words it: a symbol, or a translated word. */
export function unitText(unit) {
    const label = UNIT_LABELS[unit];
    return label?.key ? i18n.t(label.key) : (label || unit || '');
}

/** `{ value, unit }` as text: "20 ms", "1.5 days". */
export function amountText(amount) {
    const value = Number(amount.value);
    const shown = Math.abs(value) >= 1e6 || (value !== 0 && Math.abs(value) < 1e-3)
        ? String(Number(value.toPrecision(4)))
        : String(Number(value.toPrecision(4)));
    return `${shown} ${unitText(amount.unit)}`;
}

export function installGeneratedDatasetMethods(TargetClass) {
    const proto = TargetClass.prototype;

/** The recipe on a file entry, or null when the file is not a generated dataset. */
proto._generatedRecipe = function(entryOrId) {
    const entry = typeof entryOrId === 'string' ? this.files.get(entryOrId) : entryOrId;
    return entry?.generated?.axis ? entry.generated : null;
};

/** [fileId, entry] of every generated dataset, in files order. */
proto._generatedDatasets = function() {
    return [...this.files].filter(([, entry]) => !!this._generatedRecipe(entry));
};

/** The data of a generated dataset before its formulas: the axis (and what its family adds). */
// `t` for the formulas of a generated dataset: found by name, listed nowhere.
// Its samples are the axis itself where the axis is t, and are otherwise
// computed the first time a formula reads them.
proto._attachElapsedOperand = function(data, axisIn) {
    const variables = data?.variables;
    if (!variables || hasHiddenTimeOperand(variables)) return;
    // A real variable of that name (a file made before `t` existed) wins.
    if (Object.prototype.hasOwnProperty.call(variables, HIDDEN_TIME_OPERAND)) return;
    const axis = normalizeAxis(axisIn);
    let samples = null;
    const variable = {
        name: HIDDEN_TIME_OPERAND,
        kind: 'variable',
        dataType: 'real',
        description: '[s]',
        isConstant: false,
        plottable: false,
        hiddenOperand: true,
        get data() {
            if (!samples) samples = axisIsElapsed(axis) ? variables[GENERATED_TIME_NAME].data : buildElapsed(axis);
            return samples;
        },
    };
    Object.defineProperty(variables, HIDDEN_TIME_OPERAND, { enumerable: false, configurable: true, writable: true, value: variable });
};

/** The names of the signals a recipe's scenarios give, in order. */
proto._generatedScenarioNames = function(recipe) {
    const names = [];
    (recipe?.scenarios || []).forEach((block, index, blocks) => {
        for (const signal of blockSignals(blocks, index)) names.push(signal.name);
    });
    return names;
};

// `givenScenarios[i][key]`: the values of scenario i as a worker already
// computed them (the same function), so a long dataset is not computed twice,
// nor on the main thread.
proto._buildGeneratedData = function(recipeIn, givenTime = null, givenScenarios = null) {
    const recipe = normalizeGeneratedRecipe(recipeIn);
    const axis = recipe.axis;
    // `givenTime`: the axis as a worker already built it (the same function,
    // for a long signal), so ten million samples are not written twice.
    const time = givenTime?.length === axisLength(axis) ? givenTime : buildAxis(axis);
    const calendar = axis.kind === 'calendar';
    const abscissa = {
        name: GENERATED_TIME_NAME,
        data: time,
        description: calendar ? '[datetime]' : '[s]',
        kind: 'abscissa',
        dataType: 'real',
        isConstant: false,
        interpolation: 'linear',
        negate: false,
        source: 'generated',
    };
    if (calendar) {
        abscissa.timeKind = 'datetime';
        abscissa.timeDisplayMode = 'calendar';
        abscissa.timeOriginMs = time[0];
    }
    const variables = { [GENERATED_TIME_NAME]: abscissa };
    for (const [name, variable] of Object.entries(GENERATED_FAMILIES[recipe.family].variables(recipe, time) || {})) {
        variables[name] = { name, kind: 'variable', dataType: 'real', isConstant: false, interpolation: 'linear', negate: false, source: 'generated', ...variable };
    }
    // The scenarios' signals: data, each with its unit. A scenario reads the
    // weather of the ones before it, so they are computed together.
    const blocks = recipe.scenarios || [];
    const complete = blocks.length > 0 && blocks.every((block, index) => blockSignals(blocks, index)
        .every(signal => givenScenarios?.[index]?.[signal.key]?.length === time.length));
    const computed = !blocks.length || complete ? givenScenarios : generateScenarios(blocks, axis, axisIsElapsed(axis) ? time : buildElapsed(axis));
    blocks.forEach((block, index) => {
        for (const signal of blockSignals(blocks, index)) {
            variables[signal.name] = {
                name: signal.name,
                data: computed[index][signal.key],
                description: `${i18n.t(signal.label)} [${signal.unit}]`,
                kind: 'variable',
                dataType: 'real',
                isConstant: false,
                interpolation: 'linear',
                negate: false,
                source: 'generated',
                generatedBy: block.id,
            };
        }
    });
    const metadata = {
        numVariables: Object.keys(variables).length,
        numParams: 0,
        numTimevarying: Object.keys(variables).length - 1,
        numTimesteps: time.length,
        timeStart: time[0],
        timeEnd: time[time.length - 1],
        timeName: GENERATED_TIME_NAME,
        timeKind: calendar ? 'datetime' : 'numeric',
        timeDisplayMode: calendar ? 'calendar' : 'numeric',
        timeOriginMs: calendar ? time[0] : 0,
        // The record of where the data came from: the recipe, and — once the
        // dataset is a file (_attachGeneratedMetadata) — its signals.
        generated: { ...recipe, signals: [] },
    };
    const data = { filename: '', metadata, variables, tree: this.parser._buildTree(variables) };
    this._attachElapsedOperand(data, axis);
    return data;
};

// The file transform a generated dataset starts with: the Duration kind is a
// numeric axis shown as elapsed time, which is a display choice of the file.
proto._generatedTransform = function(recipe) {
    const transform = this._defaultFileTransform();
    if (normalizeAxis(recipe?.axis).kind === 'duration') transform.numericTimeDisplay = 'duration';
    return transform;
};

/** "Generated 1", "Generated 2"…: the first one no open file has. */
proto._nextGeneratedName = function() {
    const taken = new Set([...this.files.values()].map(entry => entry.name));
    for (let i = 1; ; i++) {
        const name = i18n.t('generatedFileName').replace('{n}', String(i));
        if (!taken.has(name)) return name;
    }
};

/**
 * Register a generated dataset as a file entry carrying its recipe. Its
 * signals are added afterwards (_addGeneratedSignal).
 * @returns {string} the file id
 */
proto._registerGeneratedDataset = function(recipeIn, name, options = {}) {
    const recipe = normalizeGeneratedRecipe(recipeIn);
    const data = this._buildGeneratedData(recipe, options.time, options.scenarios);
    const fileId = `f${this._nextFileId++}`;
    const transform = this._generatedTransform(recipe);
    this.files.set(fileId, {
        file: null,
        fileHandle: null,
        localPath: '',
        temporaryParquetPath: '',
        buffer: null,
        contentHash: '',
        name: name || this._nextGeneratedName(),
        // No extension: it was never a file. Saved from its row, it is a CSV.
        extension: '',
        transform,
        excel: null,
        matlab: null,
        generated: recipe,
        // The bytes are made on demand, from whatever the dataset holds then.
        syntheticBytes: () => this._resampleCsvBytes(this.plotManager.files.get(fileId)?.data),
    });
    this._attachGeneratedMetadata(fileId, data);
    this.plotManager.addFile(fileId, this.files.get(fileId).name, data, transform, { deferRebuild: true });
    if (!options.deferUi) this._showGeneratedDataset(fileId);
    return fileId;
};

// The new dataset becomes the active file, as a file just opened does. To be
// awaited before plotting: from a map's tab, it goes to a tab of plots.
proto._showGeneratedDataset = function(fileId) {
    if (typeof document !== 'undefined') document.getElementById('drop-zone')?.classList.remove('active');
    return this.setActiveFile(fileId);
};

/**
 * Add a signal — a formula variable — to a generated dataset.
 * @param {string} fileId
 * @param {{ name: string, formula: string, seed?: number, values?: Float64Array }} signal
 *   `values`: the formula's values when they were computed already (off the
 *   main thread, for a long signal), so they are not computed twice
 * @returns {{ name: string, seed: number|undefined }}
 */
proto._addGeneratedSignal = function(fileId, signal, options = {}) {
    if (!this._generatedRecipe(fileId)) throw new Error('Not a generated dataset.');
    this._createFormulaVariableFor(fileId, signal.name, signal.formula, {
        seed: signal.seed,
        values: signal.values,
        deferUi: true,
    });
    if (!options.deferUi) {
        const data = this.plotManager.files.get(fileId)?.data;
        if (this.activeFileId === fileId && data) this.renderVariablesTree(data.tree);
        this._renderFilesList?.();
    }
    return { name: signal.name, seed: this.derivedByFile.get(fileId)?.get(signal.name)?.seed };
};

// The dataset's own record of what it is made of, in its metadata beside the
// recipe: the name, formula and seed of each signal — read when asked for, so
// it is true after a formula is edited or a signal removed.
proto._attachGeneratedMetadata = function(fileId, data) {
    const recipe = this._generatedRecipe(fileId);
    if (!data?.metadata || !recipe) return;
    const generated = { ...recipe };
    Object.defineProperty(generated, 'signals', {
        enumerable: true,
        get: () => [...(this.derivedByFile.get(fileId)?.values() || [])]
            .filter(entry => entry.formula)
            .map(entry => ({ name: entry.name, formula: entry.formula, ...(Number.isInteger(entry.seed) ? { seed: entry.seed } : {}) })),
    });
    data.metadata.generated = generated;
};

/** The generated dataset a new signal on `axis` can join, or null. */
proto._generatedDatasetForAxis = function(axis, preferredId = null) {
    const matches = this._generatedDatasets().filter(([, entry]) => entry.generated.family === 'signals' && sameAxis(entry.generated.axis, axis));
    if (!matches.length) return null;
    return (matches.find(([id]) => id === preferredId) || matches.find(([id]) => id === this.activeFileId) || matches[matches.length - 1])[0];
};

/** One line saying what the dataset is: its axis, and how many points. */
proto._generatedAxisText = function(recipe) {
    const axis = normalizeAxis(recipe?.axis);
    const points = i18n.formatNumber ? i18n.formatNumber(axisLength(axis)) : String(axisLength(axis));
    const sampling = axis.step
        ? i18n.t('generatedSamplingStep').replace('{value}', amountText(secondsAsAmount(axis.step)))
        : i18n.t('generatedSamplingRate').replace('{value}', amountText(hzAsAmount(axis.rate)));
    const text = i18n.t(axis.kind === 'calendar' ? 'generatedAxisCalendar' : 'generatedAxisSeconds')
        .replace('{duration}', amountText(secondsAsAmount(axis.duration)))
        .replace('{sampling}', sampling)
        .replace('{points}', points);
    return axis.kind === 'calendar'
        ? text.replace('{start}', new Date(axis.start).toISOString().replace('T', ' ').slice(0, 16))
        : text;
};

/** What hovering the dataset's badge says: the axis, then each signal with its formula and seed. */
proto._generatedTooltip = function(fileId) {
    const recipe = this._generatedRecipe(fileId);
    if (!recipe) return '';
    const lines = [i18n.t('generatedTooltip'), this._generatedAxisText(recipe)];
    if (Number.isInteger(recipe.shareSeed)) lines.push(i18n.t('shareLinkSeedLine').replace('{seed}', String(recipe.shareSeed)));
    for (const [index, block] of (recipe.scenarios || []).entries()) {
        const item = scenario(block.id);
        const names = blockSignals(recipe.scenarios, index).map(signal => signal.name).join(', ');
        lines.push(`${names}: ${i18n.t('createDataGeneratedBy').replace('{scenario}', i18n.t(item.label))}  (${i18n.t('generatedSeed').replace('{seed}', String(block.seed))})`);
    }
    for (const entry of this.derivedByFile.get(fileId)?.values() || []) {
        if (!entry.formula) continue;
        const seed = Number.isInteger(entry.seed) ? `  (${i18n.t('generatedSeed').replace('{seed}', String(entry.seed))})` : '';
        lines.push(`${entry.name} = ${entry.formula}${seed}`);
    }
    return lines.join('\n');
};

// A dataset made for a view that was then not applied (a file of the view is
// missing): nothing was drawn from it yet.
proto._discardGeneratedFile = function(fileId) {
    this.derivedByFile.delete(fileId);
    this.dataToolVariablesByFile?.delete?.(fileId);
    this.files.delete(fileId);
    this.plotManager.files.delete(fileId);
    if (this.plotManager.activeFileId === fileId) {
        this.plotManager.activeFileId = this.files.keys().next().value || null;
    }
};

/** Reload: the same data again, from the recipe and the formulas. */
proto._regenerateGeneratedDataset = function(fileId) {
    const recipe = this._generatedRecipe(fileId);
    if (!recipe) return false;
    const data = this._buildGeneratedData(recipe);
    // The formulas, then whatever the Data Tools built on them.
    this._reapplyDerivedVariables(fileId, data);
    this._reapplyDataToolVariables?.(fileId, data);
    this._attachGeneratedMetadata(fileId, data);
    const dropped = this.plotManager.updateFileData(fileId, data);
    if (this.activeFileId === fileId) this.renderVariablesTree(data.tree);
    this._renderFilesList?.();
    return dropped || true;
};

/**
 * Rewrite a generated dataset in place — the "Create data" page opened on it
 * again: a new axis, and the list of signals as the page now has it (added,
 * removed, renamed, reordered, with new formulas). Panels that draw a signal
 * still in the list keep drawing it; a signal that is gone leaves its panels.
 * Formula variables the page does not list (there are none: the page lists
 * them all) would be dropped; the Data Tools' outputs are recomputed.
 * @param {string} fileId
 * @param {object} recipeIn
 * @param {Array<{ name, formula, seed?, values? }>} signals in order
 * @param {{ time?: Float64Array, scenarios?: object[] }} [options] the axis and
 *   the scenarios' values, when a worker built them
 */
proto._updateGeneratedDataset = function(fileId, recipeIn, signals, options = {}) {
    const entry = this.files.get(fileId);
    if (!this._generatedRecipe(entry)) throw new Error('Not a generated dataset.');
    const recipe = normalizeGeneratedRecipe(recipeIn);
    const previous = { recipe: entry.generated, derived: this.derivedByFile.get(fileId), transform: entry.transform };
    const data = this._buildGeneratedData(recipe, options.time, options.scenarios);
    entry.generated = recipe;
    // The axis kind is how the file shows its time: Duration turns the
    // elapsed-time display on, the other two turn it off; the rest of the
    // file's transform (a gain, a crop) is the user's and stays.
    entry.transform = { ...this._normalizeFileTransform(entry.transform), numericTimeDisplay: recipe.axis.kind === 'duration' ? 'duration' : null };
    this.derivedByFile.set(fileId, new Map());
    const stage = { files: this.plotManager.files.get(fileId) };
    const stagedData = stage.files.data;
    stage.files.data = data;
    try {
        for (const signal of signals) {
            this._createFormulaVariableFor(fileId, signal.name, signal.formula, { seed: signal.seed, values: signal.values, deferUi: true });
        }
    } catch (err) {
        // A formula that fails leaves the dataset exactly as it was.
        stage.files.data = stagedData;
        entry.generated = previous.recipe;
        entry.transform = previous.transform;
        if (previous.derived) this.derivedByFile.set(fileId, previous.derived);
        else this.derivedByFile.delete(fileId);
        throw err;
    }
    stage.files.data = stagedData;
    this._reapplyDataToolVariables?.(fileId, data);
    this._attachGeneratedMetadata(fileId, data);
    // The plot side's copy of the transform, set as it is: the one redraw is
    // updateFileData's (setFileTransform would redraw the panels a first time,
    // and two redraws in a row race inside Plotly).
    stage.files.transform = entry.transform;
    stage.files._transformCache = null;
    const dropped = this.plotManager.updateFileData(fileId, data);
    if (this.activeFileId === fileId) this.renderVariablesTree(data.tree);
    this._renderFilesList?.();
    return dropped;
};

/** The page's memory of a signal's controls, when it still writes the signal's formula. */
proto._generatedCardFor = function(fileId, name) {
    const recipe = this._generatedRecipe(fileId);
    return recipe?.cards?.find(item => item.name === name) || null;
};

// ─── Sessions ───────────────────────────────────────────────────────────────

/** What a session keeps of a generated dataset, beside its derived variables. */
proto._serializeGenerated = function(entry) {
    const recipe = this._generatedRecipe(entry);
    return recipe ? JSON.parse(JSON.stringify(recipe)) : null;
};

/**
 * Put back the generated datasets a session holds: for each, an open one with
 * the same axis and name is reused, and otherwise it is created again from its
 * recipe. Their signals come back with the session's derived variables. Adds
 * each to `fileMap` under the id the session used.
 * @returns {string[]} the ids of the files created here
 */
proto._restoreGeneratedFiles = function(session, fileMap) {
    const created = [];
    const used = new Set(fileMap.values());
    for (const meta of session?.files || []) {
        if (!meta?.generated?.axis) continue;
        const mapped = fileMap.get(meta.id);
        // Matched by the general rules to a file that is not this dataset: a
        // generated dataset is only ever its own recipe.
        if (mapped && this._generatedRecipe(mapped) && sameAxis(this._generatedRecipe(mapped).axis, meta.generated.axis)) continue;
        if (mapped) { used.delete(mapped); fileMap.delete(meta.id); }
        const open = this._generatedDatasets().find(([id, entry]) => !used.has(id)
            && entry.name === meta.name
            && entry.generated.family === (meta.generated.family || 'signals')
            && sameAxis(entry.generated.axis, meta.generated.axis));
        let fileId = open?.[0];
        if (!fileId) {
            fileId = this._registerGeneratedDataset(meta.generated, meta.name, { deferUi: true });
            created.push(fileId);
        }
        used.add(fileId);
        fileMap.set(meta.id, fileId);
    }
    return created;
};

}
