import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { emphasize, emphasizeList, emphasizedToHtml, setEmphasizedText } from '../../ui/emphasis.js';
import { DERIVED_CONSTANTS, DERIVED_FUNCTIONS } from '../constants.js';
import { getCompiledFormula } from '../../expr/compile.js';
import { formulaToSql, FormulaNotTranslatable } from '../../expr/sql.js';
import { quoteIdent, rowIndexWindow, timeAxisDeltaWindows } from '../../data/lazy-tool-sql.js';
import { newNoiseSeed } from '../../expr/noise.js';
import { HIDDEN_TIME_OPERAND, hasHiddenTimeOperand, keepHiddenOperands, normalizeFunctionName, parse as parseExpression, tokenize as tokenizeExpression } from '../../expr/parse.js';
import { formulaError, formulaErrorText } from '../../expr/errors.js';

// The derived signals the time-axis inspector can materialize (see the
// "Time-axis derived variables" section below), in dialog order.
export const TIME_AXIS_VARIABLE_KINDS = ['index', 'delta'];

// The partial name under the cursor, for autocomplete. Brackets belong to a
// name here — `a[1]`, `phase[2].v` — so the run that is scanned back includes
// them. The one bracket that is NOT part of a name is the `[` opening a
// min()/max() list: without dropping it, typing `min([x` would search for "[x"
// and offer nothing. A backticked name is left alone, since inside backticks a
// bracket really is a character of the name.
export function derivedNameToken(left) {
    // Inside an open backtick the name may hold anything but a backtick —
    // spaces included (`d squared`) — so the token runs back to that backtick.
    const ticks = (left.match(/`/g) || []).length;
    if (ticks % 2 === 1) return left.slice(left.lastIndexOf('`'));
    const match = left.match(/`?[A-Za-z0-9_.\[\]]*$/);
    const token = match ? match[0] : '';
    return token.startsWith('`') ? token : token.replace(/^\[+/, '');
}

// What is wrong with a name for a new variable, as an i18n key, or '' when it is
// usable. Any text will do — spaces, units, symbols, as Data Tools has always
// allowed — because a formula can quote it in backticks (`d squared`). The one
// character it cannot hold is the backtick itself: nothing could quote it.
export function variableNameProblem(name) {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) return 'dataToolNameEmpty';
    if (trimmed.includes('`')) return 'variableNameBacktick';
    return '';
}

// How a name is written into a formula: bare when the tokenizer would read it
// back as that one name, in backticks otherwise (the same rule the autocomplete
// applies on insertion).
export function formulaNameLiteral(name) {
    return /^[A-Za-z_][A-Za-z0-9_.\[\]]*$/.test(name) ? name : `\`${name}\``;
}

// `formula` with every reference to `oldName` rewritten to `newName`. Only real
// name tokens are touched, so `x` inside `max_x`, `x.y` or a function name stays
// as it is. `variables` is the file's variable map; `oldName` counts as present
// whether or not it still is, because a rename has usually moved it already. A
// formula that no longer parses is handed back unchanged.
export function renameFormulaReference(formula, variables, oldName, newName) {
    if (!formula || oldName === newName) return formula;
    let tokens;
    try {
        tokens = tokenizeExpression(formula, keepHiddenOperands({ ...variables, [oldName]: variables?.[oldName] || {} }, variables));
    } catch (_) {
        return formula;
    }
    const hits = tokens.filter(token => token.type === 'name' && token.value === oldName && Number.isInteger(token.start));
    if (!hits.length) return formula;
    let out = '';
    let cursor = 0;
    for (const token of hits) {
        out += formula.slice(cursor, token.start) + formulaNameLiteral(newName);
        cursor = token.end;
    }
    return out + formula.slice(cursor);
}

const TIME_AXIS_KIND_META = {
    index: { suffix: 'index', description: 'timeAxisIndexDescription', label: 'timeAxisOptionIndexLabel', help: 'timeAxisOptionIndexHelp' },
    delta: { suffix: 'delta', description: 'timeAxisDeltaDescription', label: 'timeAxisOptionDeltaLabel', help: 'timeAxisOptionDeltaHelp' },
};

export function installDerivedMethods(TargetClass) {
    const proto = TargetClass.prototype;
proto.createDerivedVariable = function() {
    const fileId = this.activeFileId;
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    const nameInput = document.getElementById('derived-name');
    const formulaInput = document.getElementById('derived-formula');
    const name = nameInput.value.trim();
    const formula = formulaInput.value.trim();
    const editing = this._derivedEditing || null;

    try {
        if (!data) throw new Error('Load a result or text file first.');
        if (editing && (editing.fileId !== fileId || !this.derivedByFile.get(fileId)?.get(editing.name)?.formula)) {
            throw new Error(i18n.t('derivedEditGone').replace('{name}', editing.name));
        }
        const nameProblem = variableNameProblem(name);
        if (nameProblem) throw new Error(i18n.t(nameProblem));
        if (!formula) throw new Error('Enter a formula.');
        const existing = data.variables[name];
        if (editing) {
            if (name !== editing.name && existing) throw new Error(i18n.t('derivedNameTaken').replace('{name}', name));
            // A formula that reads the variable itself, or anything built on it,
            // would have no order to be computed in.
            const blocked = new Set([editing.name, name, ...this._variableDependents(fileId, data, editing.name)]);
            const references = this._derivedFormulaReferences(formula, Object.keys(data.variables));
            const loop = references.find(reference => blocked.has(reference));
            if (loop) throw new Error(i18n.t('derivedCircular').replace('{name}', editing.name).replace('{ref}', loop));
        } else if (existing && !existing.derived) {
            throw new Error(`Variable "${name}" already exists.`);
        }

        // Only the name changed: same formula, same values, same curves. The
        // rename relabels whatever is drawn in place instead of recomputing and
        // redrawing it.
        if (editing && name !== editing.name
            && formula === this.derivedByFile.get(fileId).get(editing.name).formula) {
            this._renameVariable(fileId, data, editing.name, name);
            nameInput.value = '';
            formulaInput.value = '';
            this._hideDerivedSuggestions();
            this._toggleDerivedForm(false);
            this._renderFilteredTree();
            this._syncDataTools?.();
            this._setDerivedMessage(i18n.t('derivedUpdated').replace('{name}', emphasize(name)), 'ok');
            return;
        }

        // A formula with rand() or randn() draws from the variable's seed. An
        // edit keeps the seed it had, so changing the formula around a noise
        // does not change the noise; a new variable gets a new one.
        const previousSeed = editing ? this.derivedByFile.get(fileId).get(editing.name).seed : undefined;
        const result = this._evaluateDerivedFormula(formula, data, { seed: previousSeed });
        // Renamed only once the new values are in hand, so a formula that throws
        // leaves the variable exactly as it was. Not redrawn here: everything
        // is redrawn from the new values below.
        if (editing && name !== editing.name) this._renameVariable(fileId, data, editing.name, name, { redraw: false });
        const variable = this._formulaDerivedVariable(name, formula, result);
        data.variables[name] = variable;
        if (!this.derivedByFile.has(fileId)) this.derivedByFile.set(fileId, new Map());
        this.derivedByFile.get(fileId).set(name, this._derivedEntry(name, formula, variable, result));

        nameInput.value = '';
        formulaInput.value = '';
        this._hideDerivedSuggestions();
        this._toggleDerivedForm(false);
        if (editing) {
            // Whatever was built on the old values — a Data Tools edit in place,
            // other formulas, Data Tools outputs — is recomputed from the new ones.
            this._reapplyInPlaceDataTool(fileId, data, name);
            this._refreshVariableDependents(fileId, data, name);
            this.plotManager.updateFileData(fileId, data);
            this._renderFilteredTree();
            this._setDerivedMessage(i18n.t('derivedUpdated').replace('{name}', emphasize(name)), 'ok');
        } else {
            this._renderFilteredTree();
            this._rebuildPlotsUsingVariable(fileId, name);
            this._setDerivedMessage(`Created ${name}`, 'ok');
        }
        if (variable._duckdbWindows?.length) this._refreshLazyOverviewSoon(fileId, data);
        // On a file in memory-saving mode a formula with no SQL form is still
        // created, but it only ever covers the overview. Said here, where it
        // was made, rather than discovered later as a curve that never gains
        // detail when zoomed.
        if (data._duckdb && !variable._duckdbExpr) {
            this._setDerivedMessage(i18n.t('derivedLazyOverviewOnly').replace('{name}', emphasize(name)), 'warn');
        }
    } catch (err) {
        this._setDerivedMessage(formulaErrorText(err, i18n), 'error');
    }
};

// Create a formula variable on a file without the sidebar form: the way an
// analysis hands back a result (the Curve Fit's fitted curve and residual).
// It is an ordinary derived variable from then on — listed, editable, saved
// with the view and recomputed on reload — so the formula is the whole record
// of where it came from. Returns { name, lazyOverviewOnly } or throws.
proto._createFormulaVariableFor = function(fileId, name, formula, options = {}) {
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!data) throw new Error('Load a result or text file first.');
    const nameProblem = variableNameProblem(name);
    if (nameProblem) throw new Error(i18n.t(nameProblem));
    if (data.variables[name]) throw new Error(i18n.t('derivedNameTaken').replace('{name}', name));
    const result = this._evaluateDerivedFormula(formula, data, { seed: options.seed, values: options.values });
    const variable = this._formulaDerivedVariable(name, formula, result);
    data.variables[name] = variable;
    if (!this.derivedByFile.has(fileId)) this.derivedByFile.set(fileId, new Map());
    this.derivedByFile.get(fileId).set(name, this._derivedEntry(name, formula, variable, result));
    if (options.deferUi) return { name, lazyOverviewOnly: !!data._duckdb && !variable._duckdbExpr };
    this._renderFilteredTree();
    this._rebuildPlotsUsingVariable(fileId, name);
    if (variable._duckdbWindows?.length) this._refreshLazyOverviewSoon(fileId, data);
    return { name, lazyOverviewOnly: !!data._duckdb && !variable._duckdbExpr };
};

// What is kept of a formula variable: its name and formula, and the seed its
// rand() and randn() draw from when it has any — the three a saved view
// writes, and all it takes to compute the same values again.
proto._derivedEntry = function(name, formula, variable, result) {
    return { name, formula, variable, ...(result?.seed !== undefined ? { seed: result.seed } : {}) };
};

proto._formulaDerivedVariable = function(name, formula, result) {
    // On a lazy file a formula reading neighbouring rows (diff, cumsum, a
    // lazy derivative) has no meaning over the overview: its samples are
    // hundreds of rows apart, so diff() there differences the wrong rows. Its
    // overview is left empty until refreshOverview reads it from the file
    // (_refreshLazyOverviewSoon).
    const windowed = !!(result.sql && result.sqlWindows?.length);
    return {
        name,
        data: windowed ? new Float64Array(result.values.length).fill(NaN) : result.values,
        description: `Derived: ${formula}`,
        kind: 'variable',
        dataType: this.parser._detectDataType(result.values, 'variable'),
        isConstant: this.parser._isConstantValues(result.values),
        interpolation: 'linear',
        derived: true,
        formula,
        ...(result.sql ? { _duckdbExpr: result.sql } : {}),
        ...(result.sql && result.sqlWindows?.length ? { _duckdbWindows: result.sqlWindows } : {}),
        ...(result.independentIndex ? { independentIndex: true, sampleIndexLength: result.values.length } : {}),
    };
};

// Open the form on an existing formula variable: same fields, same autocomplete,
// but the button updates it (name included) instead of creating another.
proto._editDerivedVariable = function(name) {
    const fileId = this.activeFileId;
    const entry = fileId ? this.derivedByFile.get(fileId)?.get(name) : null;
    if (!entry?.formula) return;
    this._derivedEditing = { fileId, name };
    document.getElementById('derived-name').value = name;
    document.getElementById('derived-formula').value = entry.formula;
    this._toggleDerivedForm(true, { keepEditing: true });
    this._setDerivedMessage(i18n.t('derivedEditing').replace('{name}', emphasize(name)), '');
    const formulaInput = document.getElementById('derived-formula');
    formulaInput.focus({ preventScroll: true });
    formulaInput.setSelectionRange(formulaInput.value.length, formulaInput.value.length);
    // The row being edited can sit far below the form in a long sidebar; bring
    // the section's top into view so the open form is what the user sees.
    this._scrollToDerivedSection();
};

proto._scrollToDerivedSection = function() {
    const section = document.getElementById('derived-form')?.closest?.('.derived-section');
    if (typeof section?.scrollIntoView !== 'function') return;
    let reduceMotion = false;
    try { reduceMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch (_) { /* no media queries */ }
    section.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
};

// A name is a scalar operand if it is a parameter or holds a single sample —
// same rule the tree-walking evaluator applied per node. It also decides the
// generated code, so it is part of the compile cache key.
function classifyOperand(variables, name) {
    const variable = variables[name];
    if (!variable) throw formulaError('UnknownVariable', { name }, `Unknown variable "${name}".`);
    return (variable.kind === 'parameter' || variable.data.length === 1) ? 'scalar' : 'series';
}

// `options.seed`: the seed the variable's rand() and randn() draw from. A
// formula that needs one and is given none gets a new one, handed back as
// `seed` for the caller to keep with the variable's definition.
proto._evaluateDerivedFormula = function(formula, data, options = {}) {
    // A generated dataset's formulas read `t`, the seconds since its start
    // (generated-dataset-methods.js); put back if the variable map was rebuilt.
    if (data?.metadata?.generated?.axis) this._attachElapsedOperand?.(data, data.metadata.generated.axis);
    const timeVar = this._getActiveTimeVar(data);
    if (!timeVar?.data?.length) throw new Error('No time vector found.');

    const variables = data.variables;
    const classify = (name) => classifyOperand(variables, name);
    const compiled = getCompiledFormula(formula, variables, classify);

    // Unchanged from the interpreter, quirks included: a length-1 non-parameter
    // operand still clamps n to 1. Parameters are excluded, so they never do.
    const referenced = compiled.names
        .map(name => variables[name])
        .filter(variable => variable && variable.kind !== 'parameter');
    const independentIndex = referenced.some(variable => variable.independentIndex);
    const lengths = referenced.map(variable => variable.data?.length || 0).filter(Boolean);
    const n = lengths.length ? Math.min(timeVar.data.length, ...lengths) : timeVar.data.length;

    const columns = {};
    const scalars = {};
    for (const name of compiled.names) {
        const variable = variables[name];
        if (classify(name) === 'scalar') {
            scalars[name] = Number(variable.data[0]);
            continue;
        }
        if (variable.data.length !== n) {
            throw new Error(`"${name}" has ${variable.data.length} points, but time has ${n}.`);
        }
        columns[name] = variable.data;
    }

    const seed = compiled.usesSeed ? (Number.isInteger(options.seed) ? options.seed : newNoiseSeed()) : undefined;
    const sqlInfo = {};
    // Values the caller computed already with this formula and seed (a long
    // generated signal, off the main thread): not computed a second time.
    const given = options.values?.length === n && !data._duckdb ? options.values : null;
    return {
        // On a lazy file these rows are the overview, and a noise over them is
        // not the file's: like diff(), the overview is read again from the
        // file (the SQL carries the row number, a window column).
        values: given || compiled.run(columns, scalars, n, { seed }),
        ...(seed !== undefined ? { seed } : {}),
        independentIndex,
        // On a lazy file the values above are the formula over the overview.
        // As SQL it is evaluated over the file wherever the file is read.
        sql: independentIndex ? null : this._derivedFormulaSql(formula, data, sqlInfo, { seed }),
        // Window columns (a lazy derivative) the SQL reads; see _fromSql.
        sqlWindows: sqlInfo.windows || [],
    };
};

// The formula as a DuckDB expression over a lazy file's columns, or null when
// the file is in memory or the formula has no faithful SQL form (root() with a
// variable degree, a variable that exists only over the overview, …) — see
// src/expr/sql.js. Null leaves the variable as it was: the formula over the
// overview. `out.windows` receives the window columns the SQL reads.
proto._derivedFormulaSql = function(formula, data, out = null, options = {}) {
    const source = data?._duckdb?.source;
    if (!source?.hasSqlValue) return null;
    const timeName = data.metadata?.timeName;
    try {
        return formulaToSql(formula, data.variables, (name) => {
            const variable = data.variables[name];
            if (!variable) return null;
            if (variable.kind === 'parameter') return { scalar: Number(variable.data?.[0]) };
            if (variable.independentIndex) return null;
            // A 0/1 signal is numbers in the engine too: its column or
            // expression reads as DOUBLE (castDouble below). Text has no SQL value.
            if (variable.dataType === 'string') return null;
            if (name === timeName || variable.kind === 'abscissa') {
                // A generated axis is the row number: a window, carried along.
                return source.timeSqlWithWindows?.(data) || null;
            }
            if (!source.hasSqlValue(variable)) return null;
            return {
                sql: source._valueExpressionSql(variable, name, { castDouble: true }),
                windows: variable._duckdbWindows || [],
            };
        }, out, {
            seed: options.seed,
            // rand() and randn() are functions of the row's position.
            row: () => {
                const rowIndex = rowIndexWindow();
                return { sql: quoteIdent(rowIndex.column), windows: [rowIndex] };
            },
        });
    } catch (err) {
        if (err instanceof FormulaNotTranslatable) return null;
        throw err;
    }
};

// The grammar moved to src/expr/parse.js so the compiler and the app share one
// front end. These stay as aliases: _derivedFormulaReferences and the
// autocomplete both call them on `this`.
proto._tokenizeDerivedFormula = function(formula, variables) {
    return tokenizeExpression(formula, variables);
};

proto._parseDerivedExpression = function(tokens) {
    return parseExpression(tokens);
};

proto._normalizeDerivedFunctionName = function(name) {
    return normalizeFunctionName(name);
};

proto._getActiveTimeVar = function(data) {
    return Object.values(data.variables).find(v => v.kind === 'abscissa') || null;
};

// ─── Time-axis derived variables ──────────────────────────────────────────
// A time axis cannot be plotted against itself. The time-axis inspector (see
// time-axis-inspector-methods.js) can instead materialize two derived signals
// built from the time vector, one checkbox each:
//   index → the sample ordinal 0, 1, 2, … (+1 per sample; vertical steps where
//           several samples share a timestamp, i.e. events / repeated times)
//   delta → Δt between consecutive samples, in seconds (flat when equidistant,
//           0 at repeated timestamps, a spike wherever samples are missing)
// They reuse the derived-variable machinery (tree row, remove button, Data
// Tools, session, live-update reapplication) and work for every format. On a
// lazy file they are SQL over the whole file (_timeAxisVariableSql), so they
// are as exact as the inspector's numbers.
//
// Entries carry `timeAxisIndex: true` (the historical marker for "generated
// from the time axis", kept so old sessions keep loading) plus `timeAxisKind`;
// a missing kind means 'index', which is all that existed before.

// Kind of an existing derived entry ('index' for pre-kind sessions).
proto._timeAxisEntryKind = function(entry) {
    const kind = entry?.timeAxisKind;
    return TIME_AXIS_KIND_META[kind] ? kind : 'index';
};

// How many seconds one unit of the time vector is worth, and whether it carries
// a time unit at all. Datetime axes hold epoch milliseconds; a row-index axis is
// a step count, so Δt over it is dimensionless.
proto._timeAxisSecondsScale = function(timeVar) {
    if (timeVar?.timeKind === 'datetime') return { secondsPerUnit: 1e-3, unitless: false };
    if (timeVar?.timeKind === 'index') return { secondsPerUnit: 1, unitless: true };
    return { secondsPerUnit: 1, unitless: false };
};

// Samples of the requested signal over the current time vector. Δt is converted
// to seconds so the trace reads the same whatever the axis stores.
proto._timeAxisVariableValues = function(kind, timeVar) {
    const source = timeVar?.data || [];
    const n = source.length;
    const values = new Float64Array(n);
    if (kind === 'delta') {
        const { secondsPerUnit } = this._timeAxisSecondsScale(timeVar);
        for (let i = 1; i < n; i++) {
            values[i] = (Number(source[i]) - Number(source[i - 1])) * secondsPerUnit;
        }
        // Same convention as the diff() formula function: the first sample takes
        // the forward difference, so the length and the uniform baseline hold.
        // A fabricated 0 is not an option — in a Δt signal 0 already means "two
        // samples share a timestamp", the very thing this signal exists to show.
        if (n > 1) values[0] = values[1];
    } else {
        for (let i = 0; i < n; i++) values[i] = i;
    }
    return values;
};

// On a lazy file the same signals as SQL over the file: the index is the row
// number, the step a difference of consecutive rows — both windows over the
// whole file (src/data/lazy-tool-sql.js), neither of which the overview can
// give. Null when the file is in memory.
proto._timeAxisVariableSql = function(kind, timeVar, data) {
    const time = data?._duckdb?.source?.timeSqlWithWindows?.(data);
    if (!time) return null;
    if (kind === 'delta') {
        const { secondsPerUnit } = this._timeAxisSecondsScale(timeVar);
        const built = timeAxisDeltaWindows(time.sql, secondsPerUnit, time.windows);
        return { sql: quoteIdent(built.column.column), windows: built.windows };
    }
    const rowIndex = rowIndexWindow();
    return { sql: quoteIdent(rowIndex.column), windows: [rowIndex] };
};

// Build the variable object for the current time vector. dataType is forced to
// 'real' so a 2-sample [0,1] index is not misdetected as boolean.
proto._buildTimeAxisVariable = function(name, timeVar, kind = 'index', data = null) {
    const lazySql = this._timeAxisVariableSql(kind, timeVar, data);
    const values = lazySql
        ? new Float64Array(timeVar?.data?.length || 0).fill(NaN)
        : this._timeAxisVariableValues(kind, timeVar);
    const meta = TIME_AXIS_KIND_META[kind] || TIME_AXIS_KIND_META.index;
    // Units are read back out of the description's trailing bracket
    // (_extractUnit), so that bracket IS how Δt gets its [s] on the Y axis. The
    // index is a plain count and deliberately carries none.
    const unitless = this._timeAxisSecondsScale(timeVar).unitless;
    const description = kind === 'delta' && !unitless
        ? `${i18n.t(meta.description)} [s]`
        : i18n.t(meta.description);
    return {
        name,
        data: values,
        description,
        kind: 'variable',
        dataType: 'real',
        isConstant: values.length <= 1,
        interpolation: 'linear',
        derived: true,
        timeAxisIndex: true,
        timeAxisKind: kind,
        ...(lazySql ? { _duckdbExpr: lazySql.sql, _duckdbWindows: lazySql.windows } : {}),
    };
};

// The existing time-axis derived entry of this kind for a file, if any.
proto._findTimeAxisEntry = function(fileId, kind = 'index') {
    const derived = this.derivedByFile.get(fileId);
    if (!derived) return null;
    for (const entry of derived.values()) {
        if (entry.timeAxisIndex && this._timeAxisEntryKind(entry) === kind) return entry;
    }
    return null;
};

// A collision-free identifier derived from the time variable name (e.g.
// "time" → "time_index"). An existing time-axis variable of the same kind is
// not a collision (we reuse its name); any other variable is.
proto._timeAxisVariableName = function(fileId, data, kind = 'index') {
    const timeVar = this._getActiveTimeVar(data);
    const base = String(timeVar?.name || 'time').replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
    const meta = TIME_AXIS_KIND_META[kind] || TIME_AXIS_KIND_META.index;
    const derived = this.derivedByFile.get(fileId);
    const taken = (candidate) => {
        const variable = data.variables[candidate];
        if (!variable) return false;
        const entry = derived?.get(candidate);
        return !(entry && entry.timeAxisIndex && this._timeAxisEntryKind(entry) === kind);
    };
    let candidate = `${base}_${meta.suffix}`;
    for (let suffix = 2; taken(candidate); suffix++) candidate = `${base}_${meta.suffix}_${suffix}`;
    return candidate;
};

// Create (or, with { regenerate: true }, overwrite) one of the derived
// time-axis variables and wire it into the tree and any plots already using it.
proto._createOrUpdateTimeAxisVariable = function(fileId, kind = 'index', options = {}) {
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!data) return null;
    const timeVar = this._getActiveTimeVar(data);
    if (!timeVar?.data?.length) return null;

    const existing = this._findTimeAxisEntry(fileId, kind);
    const name = existing?.name || this._timeAxisVariableName(fileId, data, kind);

    // Regenerate discards any Data Tools modification of this variable.
    if (options.regenerate) {
        const toolDefs = this.dataToolVariablesByFile?.get(fileId);
        if (toolDefs?.has(name)) {
            toolDefs.delete(name);
            if (!toolDefs.size) this.dataToolVariablesByFile.delete(fileId);
        }
    }

    const variable = this._buildTimeAxisVariable(name, timeVar, kind, data);
    data.variables[name] = variable;
    if (!this.derivedByFile.has(fileId)) this.derivedByFile.set(fileId, new Map());
    this.derivedByFile.get(fileId).set(name, { name, timeAxisIndex: true, timeAxisKind: kind, variable });
    if (variable._duckdbExpr) this._refreshLazyOverviewSoon(fileId, data);

    this._renderFilteredTree();
    this._rebuildPlotsUsingVariable(fileId, name);
    return variable;
};

// Materialize one chosen kind, creating it when needed. An existing variable is
// reused unless Data Tools edited it, in which case the user decides before we
// would overwrite their work. Returns the variable name, or null if they backed out.
proto._materializeTimeAxisVariable = async function(fileId, data, kind) {
    const entry = this._findTimeAxisEntry(fileId, kind);
    if (!entry) return this._createOrUpdateTimeAxisVariable(fileId, kind)?.name || null;

    const name = entry.name;
    if (!data.variables[name]?.dataToolModified) return name;
    const choice = await Modal.choice(
        i18n.t('timeAxisIndexModifiedBody').replace('{name}', name),
        {
            title: i18n.t('timeAxisIndexModifiedTitle'),
            icon: '⚠️',
            className: 'modal-dialog-wide',
            choices: [
                { value: 'reuse', text: i18n.t('timeAxisIndexReuse'), className: 'modal-btn-confirm', autoFocus: true },
                { value: 'regenerate', text: i18n.t('timeAxisIndexRegenerate'), className: 'modal-btn-cancel' },
                { value: 'cancel', text: i18n.t('cancel'), className: 'modal-btn-cancel' },
            ],
        },
    );
    if (choice === 'reuse') return name;
    if (choice === 'regenerate') return this._createOrUpdateTimeAxisVariable(fileId, kind, { regenerate: true })?.name || null;
    return null;
};

// Drop handler for the time axis. The inspector never plots (index and Δt live on
// incomparable scales, and a drag must not mean something different from the
// sidebar button), so this always resolves to nothing: the drag is just a third
// way to open the inspector.
proto._handleTimeAxisDrop = async function(timeVarName) {
    const fileId = this.activeFileId;
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!fileId || !data) return null;
    const timeVar = data.variables?.[timeVarName];
    if (!timeVar || timeVar.kind !== 'abscissa' || !(timeVar.data?.length)) return null;
    await this._openTimeAxisInspector(fileId);
    return null;
};

proto._reapplyDerivedVariables = function(fileId, data) {
    const derived = this.derivedByFile.get(fileId);
    if (!derived) return;
    let windowed = false;
    for (const [name, entry] of derived) {
        this._reapplyDerivedVariable(fileId, data, name, entry);
        if (data.variables?.[name]?._duckdbWindows?.length) windowed = true;
    }
    if (windowed) this._refreshLazyOverviewSoon(fileId, data);
};

// Read the overview of a lazy file again from the file — every variable with
// SQL of its own — and redraw. One refresh at a time per file; asking again
// while one runs queues exactly one more.
proto._refreshLazyOverviewSoon = function(fileId, data) {
    const source = data?._duckdb?.source;
    if (!source?.refreshOverview) return null;
    if (!this._lazyOverviewRefreshes) this._lazyOverviewRefreshes = new Map();
    const running = this._lazyOverviewRefreshes.get(fileId);
    if (running && running.data === data) {
        running.again = true;
        return running.promise;
    }
    const state = { data, again: false, promise: null };
    state.promise = (async () => {
        do {
            state.again = false;
            try {
                await source.refreshOverview(data);
            } catch (err) {
                console.warn('[duckdb] could not refresh the overview:', err?.message || err);
                break;
            }
        } while (state.again);
        if (this._lazyOverviewRefreshes.get(fileId) === state) this._lazyOverviewRefreshes.delete(fileId);
        if (this.plotManager?.files?.get(fileId)?.data === data) this.plotManager.updateFileData(fileId, data);
    })();
    this._lazyOverviewRefreshes.set(fileId, state);
    return state.promise;
};

proto._derivedFormulaReferences = function(formula, variableNames = []) {
    const variables = Object.fromEntries([...variableNames].map(name => [name, {}]));
    // `t` of a generated dataset is in no list of names (it is a hidden
    // operand): known here, so a formula over it has its references read, and
    // left out of them, since it is nothing a formula can wait for.
    const hidden = !(HIDDEN_TIME_OPERAND in variables);
    if (hidden) variables[HIDDEN_TIME_OPERAND] = {};
    return this._tokenizeDerivedFormula(formula, variables)
        .filter(token => token.type === 'name' && !(hidden && token.value === HIDDEN_TIME_OPERAND))
        .map(token => token.value);
};

proto._reapplyDerivedVariable = function(fileId, data, name, entry) {
    try {
        // Time-axis variables are generated from the time vector itself (no
        // formula). Rebuild them at the current length so they survive reloads
        // and grow with live-update. Any Data Tools edit is re-applied on top of
        // the fresh values afterwards, exactly like a formula-derived variable.
        if (entry.timeAxisIndex) {
            const timeVar = this._getActiveTimeVar(data);
            if (!timeVar?.data?.length) return false;
            const variable = this._buildTimeAxisVariable(name, timeVar, this._timeAxisEntryKind(entry), data);
            data.variables[name] = variable;
            entry.variable = variable;
            return true;
        }
        const result = this._evaluateDerivedFormula(entry.formula, data, { seed: entry.seed });
        const variable = this._formulaDerivedVariable(name, entry.formula, result);
        if (result.seed !== undefined) entry.seed = result.seed;
        data.variables[name] = variable;
        entry.variable = variable;
        return true;
    } catch (err) {
        console.warn(`Could not reapply derived variable ${name}:`, err);
        return false;
    }
};

// Removing a derived variable always asks first, saying exactly what goes: the
// variable, the Data Tools transformation it is the output of (if it is one),
// and whatever was built on it — formulas reading it, Data Tools outputs
// sourced from it — since none of those can be recomputed without it.
proto._removeDerivedVariable = async function(name, options = {}) {
    // `fileId`: a command's file (delete_variable), asked and answered there.
    const fileId = options.fileId ?? this.activeFileId;
    const data = fileId ? this.plotManager.files.get(fileId)?.data : null;
    if (!fileId || !data) return false;
    const dependents = this._variableDependents(fileId, data, name);
    if (!options.confirmed) {
        const ok = await Modal.confirm(emphasizedToHtml(this._derivedRemovalQuestion(fileId, name, dependents)), {
            html: true,
            icon: '🗑️',
            title: i18n.t('derivedDeleteTitle'),
            confirmText: i18n.t('derivedDeleteButton'),
        });
        if (!ok) return false;
    }
    // Deepest first, so nothing is briefly left reading a missing variable.
    for (const removed of [name, ...dependents].reverse()) this._removeGeneratedVariable(fileId, data, removed);
    this._refreshPlotsAfterVariableRemoval?.(fileId, data);
    if (this._derivedEditing?.fileId === fileId && [name, ...dependents].includes(this._derivedEditing.name)) {
        this._toggleDerivedForm(false);
    }
    this._renderFilteredTree();
    this._syncDataTools?.();
    return true;
};

// The confirmation's text, names marked for emphasis (see ui/emphasis.js).
proto._derivedRemovalQuestion = function(fileId, name, dependents = []) {
    const parts = [];
    const isTool = !!this.dataToolVariablesByFile?.get(fileId)?.get(name);
    parts.push(i18n.t(isTool ? 'derivedDeleteTool' : 'derivedDeleteConfirm').replace('{name}', emphasize(name)));
    if (dependents.length) {
        parts.push(i18n.t(dependents.length === 1 ? 'derivedDeleteDependentsOne' : 'derivedDeleteDependents')
            .replace('{count}', String(dependents.length))
            .replace('{names}', emphasizeList(dependents)));
    }
    return parts.join(' ');
};

// One generated variable out of every registry and every panel. Data Tools has
// the lift-one-trace-off path, so it is used when installed.
proto._removeGeneratedVariable = function(fileId, data, name) {
    if (typeof this._removeDataToolVariable === 'function') {
        this._removeDataToolVariable(fileId, data, name);
        return;
    }
    this.derivedByFile.get(fileId)?.delete(name);
    delete data.variables[name];
    this.plotManager.forgetVariableCache?.(fileId, name);
    this.plotManager.files?.get(fileId)?.invertedVariables?.delete(name);
    this.selectedVariables?.delete(name);
    for (const [panelId, plot] of this.plotManager.plots) {
        const beforeTs = plot.traces.length;
        const beforePh = plot.phaseTraces.length;
        plot.traces = plot.traces.filter(t => !(t.fileId === fileId && t.varName === name));
        plot.phaseTraces = plot.phaseTraces.filter(t => !(t.fileId === fileId && (t.x === name || t.y === name || t.z === name)));
        if (beforeTs !== plot.traces.length || beforePh !== plot.phaseTraces.length) this.plotManager._rebuildPanel(panelId);
    }
};

// What each generated variable of a file is computed from: a formula's
// references, a Data Tools output's source. A Data Tools edit in place reads its
// own variable, which is not a dependency on anything else.
proto._generatedVariableInputs = function(fileId, data) {
    const inputs = new Map();
    const add = (name, sources) => {
        if (!inputs.has(name)) inputs.set(name, new Set());
        for (const source of sources) if (source !== name) inputs.get(name).add(source);
    };
    const names = Object.keys(data.variables || {});
    for (const [name, entry] of this.derivedByFile.get(fileId) || []) {
        if (!entry.formula) continue;
        let references = [];
        try { references = this._derivedFormulaReferences(entry.formula, names); } catch (_) { /* broken formula: no inputs */ }
        add(name, references);
    }
    for (const [name, definition] of this.dataToolVariablesByFile?.get(fileId) || []) {
        add(name, definition.sourceName ? [definition.sourceName] : []);
    }
    return inputs;
};

// Every generated variable built, directly or not, on top of `name`, ordered so
// each comes after everything it reads.
proto._variableDependents = function(fileId, data, name) {
    const inputs = this._generatedVariableInputs(fileId, data);
    const dependents = new Set();
    for (let grew = true; grew;) {
        grew = false;
        for (const [candidate, sources] of inputs) {
            if (candidate === name || dependents.has(candidate)) continue;
            if (sources.has(name) || [...sources].some(source => dependents.has(source))) {
                dependents.add(candidate);
                grew = true;
            }
        }
    }
    const ordered = [];
    const visited = new Set();
    const visit = (candidate, trail = new Set()) => {
        if (visited.has(candidate) || trail.has(candidate)) return;
        trail.add(candidate);
        for (const source of inputs.get(candidate) || []) if (dependents.has(source)) visit(source, trail);
        trail.delete(candidate);
        visited.add(candidate);
        ordered.push(candidate);
    };
    for (const candidate of dependents) visit(candidate);
    return ordered;
};

// A Data Tools edit in place remembers the values it was applied to. Once the
// formula underneath has produced new ones, those are what it must start from.
proto._reapplyInPlaceDataTool = function(fileId, data, name) {
    const definition = this.dataToolVariablesByFile?.get(fileId)?.get(name);
    if (!definition || (definition.targetMode || 'create') !== 'modify') return false;
    delete definition.originalData;
    return this._reapplyDataToolDefinition?.(fileId, data, name, definition) || false;
};

// Recompute everything built on `name` after its values changed, in dependency
// order, so a formula that reads both `name` and a Data Tools output of it sees
// the refreshed output.
proto._refreshVariableDependents = function(fileId, data, name) {
    const dependents = this._variableDependents(fileId, data, name);
    for (const dependent of dependents) {
        const entry = this.derivedByFile.get(fileId)?.get(dependent);
        if (entry?.formula) {
            if (this._reapplyDerivedVariable(fileId, data, dependent, entry)) this._reapplyInPlaceDataTool(fileId, data, dependent);
            continue;
        }
        const definition = this.dataToolVariablesByFile?.get(fileId)?.get(dependent);
        if (definition) this._reapplyDataToolDefinition?.(fileId, data, dependent, definition);
    }
    return dependents;
};

proto._rebuildPlotsUsingVariable = function(fileId, name) {
    for (const [panelId, plot] of this.plotManager.plots) {
        const usesTimeseries = plot.traces.some(t => t.fileId === fileId && t.varName === name);
        const usesPhase = plot.phaseTraces.some(t => t.fileId === fileId && (t.x === name || t.y === name || t.z === name));
        if (usesTimeseries || usesPhase) this.plotManager._rebuildPanel(panelId);
    }
};

proto._toggleDerivedForm = function(show, options = {}) {
    const form = document.getElementById('derived-form');
    // Opening the form any other way than through a row's edit button starts a
    // new variable; closing it always ends an edit.
    if (!show || !options.keepEditing) {
        if (this._derivedEditing) {
            document.getElementById('derived-name').value = '';
            document.getElementById('derived-formula').value = '';
        }
        this._derivedEditing = null;
    }
    const editing = !!this._derivedEditing;
    form.classList.toggle('collapsed', !show);
    // The form has its own Create and Cancel; while it is open the button
    // that opened it would only be a second way to the same place.
    const newButton = document.getElementById('derived-toggle');
    if (newButton) newButton.hidden = !!show;
    form.classList.toggle('editing', editing);
    const submit = document.getElementById('derived-create');
    if (submit) submit.textContent = i18n.t(editing ? 'derivedUpdate' : 'derivedCreate');
    if (show) {
        this._setDerivedMessage('', '');
        // An edit scrolls the section into view itself (_scrollToDerivedSection);
        // letting focus scroll first would make the sidebar jump twice.
        document.getElementById('derived-name').focus(options.keepEditing ? { preventScroll: true } : undefined);
    }
    else {
        this._setDerivedMessage('', '');
        this._hideDerivedSuggestions();
    }
};

proto._setDerivedMessage = function(message, type) {
    const el = document.getElementById('derived-message');
    setEmphasizedText(el, message);
    el.className = `derived-message${type ? ' ' + type : ''}`;
};

proto._toggleDerivedHelpPopover = function(show) {
    const popover = document.getElementById('derived-help-popover');
    const button = document.getElementById('derived-help-toggle');
    if (!popover || !button) return;
    const willShow = typeof show === 'boolean' ? show : popover.hidden;
    popover.hidden = !willShow;
    button.classList.toggle('active', willShow);
    button.setAttribute('aria-expanded', String(willShow));
    // The sidebar clips horizontal overflow, so a panel wider than it has to be
    // positioned `fixed` and placed by hand. Same geometry as the data-tool help
    // panels, which xcorr already borrows the same way.
    if (willShow) this._positionFilterHelpPopover?.(popover, button);
};

proto._getDerivedSuggestions = function(prefix) {
    const data = this.plotManager.data;
    if (!data || !prefix) return [];
    const needle = prefix.toLowerCase();
    const functionSuggestions = DERIVED_FUNCTIONS
        .filter(fn => fn.name.startsWith(needle))
        .map(fn => ({ type: 'function', name: fn.name, kind: 'fn' }));
    // A constant is only offered where this file left the name free; where a
    // variable shadows one, the `math.` spelling is offered instead, because in
    // that file it is the only way to reach the number. Typing "pi" finds it
    // either way — the variable itself comes from the list below.
    const constantSuggestions = [...DERIVED_CONSTANTS.keys()]
        .filter(name => !name.startsWith('math.'))
        .map(name => ({ concept: name, offered: data.variables[name] ? `math.${name}` : name }))
        .filter(({ concept, offered }) => concept.startsWith(needle) || offered.startsWith(needle))
        .map(({ offered }) => ({ type: 'constant', name: offered, kind: 'const' }));
    const namedCount = functionSuggestions.length + constantSuggestions.length;
    const variableSuggestions = Object.entries(data.variables)
        .map(([name, variable]) => ({ name: variable.name || name, variable }))
        .filter(({ name, variable }) => {
            // The time axis (abscissa) is a valid operand — expose it so formulas
            // like diff(time) or time/period are discoverable, not just typeable.
            if (variable.plottable === false || variable.previewOnly) return false;
            const displayName = variable.displayName || '';
            return name.toLowerCase().includes(needle) || displayName.toLowerCase().includes(needle);
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .slice(0, Math.max(0, 8 - namedCount))
        .map(({ name, variable }) => ({
            type: 'variable',
            name,
            kind: variable.kind === 'parameter' ? 'param' : (variable.kind === 'abscissa' ? 'time' : 'var'),
        }));
    // The seconds since the start of a generated dataset: an operand no list
    // of the file's variables holds, offered first among the variables.
    if (hasHiddenTimeOperand(data.variables) && HIDDEN_TIME_OPERAND.startsWith(needle)) {
        variableSuggestions.unshift({ type: 'variable', name: HIDDEN_TIME_OPERAND, kind: 'time' });
    }
    return [...functionSuggestions, ...constantSuggestions, ...variableSuggestions];
};

proto._updateDerivedSuggestions = function(e) {
    const input = e.target;
    const left = input.value.slice(0, input.selectionStart);
    const prefix = derivedNameToken(left).replace(/^`/, '');
    const suggestions = this._getDerivedSuggestions(prefix);
    const box = document.getElementById('derived-suggestions');
    box.innerHTML = '';
    this._suggestionIndex = 0;
    if (!suggestions.length) { box.hidden = true; return; }
    for (const suggestion of suggestions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'derived-suggestion';
        btn.dataset.suggestionType = suggestion.type;
        btn.dataset.suggestionName = suggestion.name;
        const name = document.createElement('span');
        name.className = 'derived-suggestion-name';
        name.textContent = suggestion.name;
        const kind = document.createElement('span');
        kind.className = 'derived-suggestion-kind';
        kind.textContent = suggestion.kind;
        btn.append(name, kind);
        btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            this._insertDerivedSuggestion(suggestion);
        });
        box.appendChild(btn);
    }
    this._markActiveSuggestion();
    this._positionDerivedSuggestions();
    box.hidden = false;
};

proto._handleDerivedFormulaKeydown = function(e) {
    const box = document.getElementById('derived-suggestions');
    const items = [...box.querySelectorAll('.derived-suggestion')];
    if (!box.hidden && items.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); this._suggestionIndex = (this._suggestionIndex + 1) % items.length; this._markActiveSuggestion(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); this._suggestionIndex = (this._suggestionIndex - 1 + items.length) % items.length; this._markActiveSuggestion(); return; }
        if (e.key === 'Tab' || e.key === 'Enter') {
            e.preventDefault();
            this._insertDerivedSuggestionFromElement(items[this._suggestionIndex]);
            return;
        }
        if (e.key === 'Escape') { this._hideDerivedSuggestions(); return; }
    }
    if (e.key === 'Enter') this.createDerivedVariable();
};

proto._insertDerivedSuggestionFromElement = function(item) {
    if (!item) return;
    this._insertDerivedSuggestion({
        type: item.dataset.suggestionType,
        name: item.dataset.suggestionName,
    });
};

proto._insertDerivedSuggestion = function(suggestion) {
    const input = document.getElementById('derived-formula');
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const left = input.value.slice(0, start);
    const token = derivedNameToken(left);
    // Completing inside `…` whose closing backtick is already typed: the
    // inserted name brings its own, so that one is replaced, not doubled.
    const right = token.startsWith('`') && input.value.slice(end).startsWith('`')
        ? input.value.slice(end + 1)
        : input.value.slice(end);
    const replaceStart = start - token.length;
    const name = suggestion?.name || '';
    const isFunction = suggestion?.type === 'function';
    const insert = isFunction
        ? `${name}()`
        : (/^[A-Za-z_][A-Za-z0-9_.\[\]]*$/.test(name) ? name : `\`${name}\``);
    input.value = input.value.slice(0, replaceStart) + insert + right;
    const cursor = replaceStart + insert.length - (isFunction ? 1 : 0);
    input.setSelectionRange(cursor, cursor);
    input.focus();
    this._hideDerivedSuggestions();
};

proto._markActiveSuggestion = function() {
    const items = [...document.querySelectorAll('#derived-suggestions .derived-suggestion')];
    items.forEach((item, i) => item.classList.toggle('active', i === this._suggestionIndex));
};

proto._hideDerivedSuggestions = function() {
    const box = document.getElementById('derived-suggestions');
    if (box) box.hidden = true;
};

proto._positionDerivedSuggestions = function() {
    const input = document.getElementById('derived-formula');
    const box = document.getElementById('derived-suggestions');
    const sidebar = document.getElementById('sidebar');
    if (!input || !box || !sidebar) return;
    const inputRect = input.getBoundingClientRect();
    const sidebarRect = sidebar.getBoundingClientRect();
    const spaceBelow = sidebarRect.bottom - inputRect.bottom;
    const spaceAbove = inputRect.top - sidebarRect.top;
    const openUp = spaceBelow < 170 && spaceAbove > spaceBelow;
    box.classList.toggle('open-up', openUp);
    box.style.maxHeight = `${Math.max(96, Math.min(180, (openUp ? spaceAbove : spaceBelow) - 12))}px`;
};

}
