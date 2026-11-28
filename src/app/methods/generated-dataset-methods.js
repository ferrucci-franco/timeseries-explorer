// Generated datasets: files the app creates, with no source file.
//
// A generated dataset is a time axis given by a rule (src/generator/axis.js)
// and signals on it. It is a file entry like any other — listed with the
// files, plotted, analysed, exported, used by the Data Tools — plus one field,
// its RECIPE:
//
//     entry.generated = { version: 1, family: 'signals', axis: { … } }
//
// For the `signals` family the recipe is the axis and nothing else: every
// signal is a formula variable on that axis (derived-methods.js), listed in
// `derivedByFile` with its formula and, when it has noise, its seed. So the
// signals stay editable, and a saved view holds all it takes to make the same
// data again: the axis here, the formulas and seeds where every derived
// variable is saved. The values are never written to a view or a project;
// they are computed again, to the same doubles (src/expr/noise.js).
//
// A later family (the energy scenarios) will return its signals from a named
// generator instead of formulas: its recipe carries `generator: { id, params,
// seed }` and GENERATED_FAMILIES[family].variables(recipe, time) computes
// them. The page, the file entry, the sessions and the limits are the same.
// docs/data-generator.md has the design.

import i18n from '../../i18n/index.js';
import { axisLength, buildAxis, normalizeAxis, sameAxis } from '../../generator/axis.js';
import { GENERATED_TIME_NAME } from '../../generator/generate.js';

export const GENERATED_RECIPE_VERSION = 1;

// What each family adds to the time axis: the variables that are not formulas.
// `signals` adds none.
export const GENERATED_FAMILIES = {
    signals: { variables: () => ({}) },
};

export function normalizeGeneratedRecipe(recipe) {
    const family = GENERATED_FAMILIES[recipe?.family] ? recipe.family : 'signals';
    return {
        version: GENERATED_RECIPE_VERSION,
        family,
        axis: normalizeAxis(recipe?.axis),
        ...(recipe?.generator ? { generator: JSON.parse(JSON.stringify(recipe.generator)) } : {}),
    };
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
proto._buildGeneratedData = function(recipeIn, givenTime = null) {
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
    return { filename: '', metadata, variables, tree: this.parser._buildTree(variables) };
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
    const data = this._buildGeneratedData(recipe, options.time);
    const fileId = `f${this._nextFileId++}`;
    const transform = this._defaultFileTransform();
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

// The new dataset becomes the active file, as a file just opened does.
proto._showGeneratedDataset = function(fileId) {
    if (typeof document !== 'undefined') document.getElementById('drop-zone')?.classList.remove('active');
    this.setActiveFile(fileId);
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
    if (axis.kind === 'calendar') {
        return i18n.t('generatedAxisCalendar')
            .replace('{start}', new Date(axis.start).toISOString().replace('T', ' ').slice(0, 16))
            .replace('{step}', String(axis.step))
            .replace('{points}', points);
    }
    return i18n.t('generatedAxisSeconds')
        .replace('{duration}', String(axis.duration))
        .replace('{rate}', String(axis.rate))
        .replace('{points}', points);
};

/** What hovering the dataset's badge says: the axis, then each signal with its formula and seed. */
proto._generatedTooltip = function(fileId) {
    const recipe = this._generatedRecipe(fileId);
    if (!recipe) return '';
    const lines = [i18n.t('generatedTooltip'), this._generatedAxisText(recipe)];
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
    this.plotManager.updateFileData(fileId, data);
    if (this.activeFileId === fileId) this.renderVariablesTree(data.tree);
    this._renderFilesList?.();
    return true;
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
