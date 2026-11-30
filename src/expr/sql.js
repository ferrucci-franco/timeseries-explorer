// Translate a derived-variable formula into one DuckDB SQL expression.
//
// A formula over a file in memory-saving (lazy) mode used to be computed in JS
// over the file's overview — ten thousand sampled rows — and that was all it
// ever had: zooming in never added detail, the export wrote the overview, and
// the heatmap and temporal profile refused it. As SQL, the formula is
// evaluated by DuckDB wherever the file's own columns are: every zoom, the
// exact export, the heatmap, the profile, the correlations.
//
// The expression must give the numbers compile.js gives. SQL and JavaScript
// disagree on a surprising number of corners, all measured on the DuckDB the
// app ships (1.4):
//
//   JavaScript                      DuckDB
//   sqrt(-1), log(-1), asin(2)      NaN          an error, which fails the whole query
//   log(0)                          -Infinity    an error
//   sin/cos/tan(Infinity)           NaN          an error
//   sign(NaN)                       NaN          0
//   NaN > 0                         false        true (NaN sorts above everything)
//   min(1, NaN)                     NaN          1 (least() skips NaN and NULL)
//   pow(1, Infinity)                NaN          1
//   pow(NaN, 0)                     1            NULL (NULL propagates)
//   min(0, -0)                      -0           0 (least() does not order zeros)
//   sign(-0)                        -0           0
//
// Minus zero matters although it prints as 0: one division later it is the
// difference between -Infinity and Infinity.
//
// So the expression keeps one invariant: every value it computes is either a
// number that is not NaN (±Infinity included) or NULL, and NULL plays the part
// NaN plays in JavaScript. Inputs are brought into it (NaN becomes NULL), every
// operation that can make a NaN puts its result back into it, and every
// function is written so that it errors on nothing and gives NULL exactly
// where JavaScript gives NaN. The app already reads NULL back as NaN.
//
// "Errors on nothing" is done by keeping out-of-domain values away from the
// function — ln(CASE WHEN x > 0 THEN x END) — never by catching the error with
// try(). Measured on 5M rows where half of them are out of domain: try() fell
// back to evaluating row by row and took 14 s; the guarded form takes 0.1 s.
//
// diff() and cumsum() read the previous row: a window over the whole file.
// DuckDB streams `OVER ()` windows, but a window cannot sit in the SELECT that
// filters the zoomed rows, or it would see only those. So each becomes a
// window column (src/data/lazy-tool-sql.js): its SQL is a reference to the
// column, and the columns the formula needs are handed back in `out.windows`
// for the query to select FROM (DuckDbSource._fromSql).
//   · diff: x[i] − x[i−1]; the first sample takes the forward difference, a
//     single row gives 0, and diff of a constant is a zero series.
//   · cumsum: the running sum in row order — the order compile.js adds in, so
//     the sums are the same doubles. SUM() skips NULLs where a NaN poisons
//     every later sample in JavaScript, so a NULL so far gives NULL.
//
// rand() and randn() are functions of the row's position (src/expr/noise.js):
// integer arithmetic and + − × ÷ √, written in SQL exactly as in JavaScript,
// so the noise of a lazy file is the same doubles as in memory. They read the
// row number, a window column like diff()'s, which the caller hands in
// (`options.row`).
//
// What cannot be translated says so and the caller keeps the overview:
//   · a variable with no SQL form of its own — a formula that itself could not
//     be translated, a time axis generated from the row number, an
//     independent-index variable.

import { parse, tokenize } from './parse.js';
import { WHOLE_TOLERANCE, flattenLists, noiseCallKeys, numberNoises } from './compile.js';
import { noiseSql } from './noise.js';
import { quoteIdent, windowColumn } from '../data/lazy-tool-sql.js';

// A formula this long in SQL has nested enough shared subexpressions that it
// is not worth sending: the overview is the honest answer then.
const MAX_SQL_LENGTH = 20000;
// A name whose SQL is longer than this, mentioned more than once, is read from
// a column of the query's FROM instead of being written out at every mention.
//
// A name resolves to the SQL of what it reads, and that is treated as cheap to
// repeat — true of a column, `"speed"::DOUBLE`, and not of a formula built on a
// formula, which carries the whole SQL of the one below it. Two mentions of such
// a name doubled the text, and a chain of everyday formulas (the previous result
// plus a little arithmetic) passed MAX_SQL_LENGTH and fell back to the overview
// of the file — measured on two such chains: 183, 379, 997, 2149 … 11 049
// characters, refused at the eleventh step, and at the eighth where the columns
// have shorter names. Written as a column, the same two reach the 62nd and the
// 35th.
//
// Written once as a column of the FROM (asColumn, the same mechanism diff() and
// cumsum() use), the chain grows by what each formula itself adds. The lambda
// binding share() uses for a computed value is not an option here: sixteen
// nested list_transform lambdas, one per step of the chain, ran the engine out
// of memory on the first query.
//
// It costs what a window column costs: the FROM computes it over the file's
// rows before the query's range filter, so a zoomed query over such a formula
// reads the whole file — which is what a formula with a diff() in it already
// does. Only a mention that would otherwise be written twice pays it.
const REPEAT_INLINE_LIMIT = 600;

const NAN = "CAST('NaN' AS DOUBLE)";
const MINUS_ZERO = "CAST('-0.0' AS DOUBLE)";
const PLUS_ZERO = "CAST('0' AS DOUBLE)";
const ONE = "CAST('1' AS DOUBLE)";
const NULL_DOUBLE = 'CAST(NULL AS DOUBLE)';
const WINDOW_REF = /__omv_w_[0-9a-f]{16}/g;
const RUNNING = 'OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)';

export class FormulaNotTranslatable extends Error {
    constructor(reason) {
        super(reason);
        this.name = 'FormulaNotTranslatable';
        this.reason = reason;
    }
}

// A finite number as a DOUBLE literal. String() is the shortest text that reads
// back as the same double, and DuckDB's string cast is a correctly rounded
// parse, so the literal is the number the formula wrote — not a DECIMAL
// rounded on the way in.
function literal(value) {
    if (Number.isNaN(value)) return NULL_DOUBLE;
    if (value === Infinity) return "CAST('inf' AS DOUBLE)";
    if (value === -Infinity) return "CAST('-inf' AS DOUBLE)";
    return `CAST('${String(value)}' AS DOUBLE)`;
}

// Nodes carry their SQL and whether it is cheap enough to write twice. A
// column read or a literal is; anything computed is bound once, through a
// one-element lambda, so a formula like log(log(log(x))) does not grow as
// 2^depth.
const node = (sql, cheap = false) => ({ sql, cheap });

// A number written in the formula, sign included: the parser reads `-3` as a
// minus applied to 3, but as a degree or an exponent it is the number -3.
function constantValue(n) {
    if (n.type === 'number') return n.value;
    if (n.type === 'unary') {
        const inner = constantValue(n.expr);
        return inner === null ? null : -inner;
    }
    return null;
}

/**
 * @param {string} formula
 * @param {object} variables the file's variables, as the tokenizer needs them
 * @param {(name: string) => ({ scalar: number } | { sql: string, windows?: Array } | null)} resolve
 *   how a name reads: a scalar value, the SQL of a column (any SQL giving a
 *   DOUBLE or NULL, with the window columns it reads), or null when it has no
 *   SQL form
 * @param {{ windows?: Array }} [out] receives the window columns the SQL reads
 * @param {{ seed?: number, row?: () => ({ sql: string, windows?: Array }|null) }} [options]
 *   the variable's seed, and how the row's position in the file (0, 1, 2…)
 *   reads — both for rand() and randn()
 * @returns {string} the SQL expression
 * @throws {FormulaNotTranslatable} when the formula has no faithful SQL form
 */
export function formulaToSql(formula, variables, resolve, out = null, options = {}) {
    const noises = [];
    const ast = numberNoises(flattenLists(parse(tokenize(formula, variables))), noises);
    const noiseKeys = noises.length ? noiseCallKeys(noises, options.seed) : null;
    let rowSql = null;
    let lambdaId = 0;

    // Every window column met so far, by name: those of the variables read,
    // and those diff() and cumsum() create.
    const registry = new Map();
    // The names bound to a lambda variable for this formula, while its body is
    // being written: a mention of one of them is that variable.
    const bound = new Map();
    const windowsIn = (text) => {
        const found = new Map();
        const visit = (sql) => {
            for (const name of sql.match(WINDOW_REF) || []) {
                const window = registry.get(name);
                if (!window || found.has(name)) continue;
                found.set(name, window);
                visit(window.sql);
            }
        };
        visit(text);
        return [...found.values()];
    };
    const asColumn = (sql) => {
        const window = windowColumn(sql, windowsIn(sql));
        registry.set(window.column, window);
        return quoteIdent(window.column);
    };
    const hasSeries = (n) => {
        if (n.type === 'noise') return true;
        if (n.type === 'name') return !!resolve(n.value)?.sql;
        if (n.type === 'unary') return hasSeries(n.expr);
        if (n.type === 'binary') return hasSeries(n.left) || hasSeries(n.right);
        if (n.type === 'func') return n.args.some(hasSeries);
        return false;
    };

    const share = (value, body) => {
        if (value.cheap) return body(value.sql);
        const v = `omv_v${lambdaId++}`;
        return `list_transform([${value.sql}], lambda ${v}: ${body(v)})[1]`;
    };
    const shareAll = (values, body) => {
        const refs = [];
        const step = (index) => {
            if (index === values.length) return body(refs);
            return share(values[index], ref => { refs[index] = ref; return step(index + 1); });
        };
        return step(0);
    };
    // Back into the invariant: an operation that made a NaN hands on NULL.
    const settle = (sql) => `NULLIF(${sql}, ${NAN})`;
    // How far a value is above the whole number below it, and how near counts
    // as being one (compile.js, WHOLE_TOLERANCE): what floor() and mod() test.
    const wholeParts = (q) => ({
        d: settle(`(${q} - floor(${q}))`),
        s: `(${literal(WHOLE_TOLERANCE)} * greatest(${ONE}, abs(${q})))`,
    });

    const emit = (n) => {
        switch (n.type) {
            case 'number':
                return node(literal(n.value), true);
            case 'name': {
                const held = bound.get(n.value);
                if (held) return node(held, true);
                const resolved = resolve(n.value);
                if (!resolved) throw new FormulaNotTranslatable(`"${n.value}" has no SQL form`);
                if ('scalar' in resolved) return node(literal(Number(resolved.scalar)), true);
                for (const window of resolved.windows || []) registry.set(window.column, window);
                return node(settle(resolved.sql), true);
            }
            case 'noise': {
                if (rowSql === null) {
                    const row = options.row?.();
                    if (!row?.sql) throw new FormulaNotTranslatable(`${n.name}() needs the row number, which this file does not give`);
                    for (const window of row.windows || []) registry.set(window.column, window);
                    rowSql = row.sql;
                }
                return node(noiseSql(n.name, noiseKeys[n.index], rowSql, asColumn), true);
            }
            case 'unary': {
                const inner = emit(n.expr);
                return node(`(-(${inner.sql}))`, inner.cheap);
            }
            case 'binary': {
                if (n.op === '^') return power(emit(n.left), n.right);
                const a = emit(n.left);
                const b = emit(n.right);
                return node(settle(`(${a.sql} ${n.op} ${b.sql})`));
            }
            case 'func':
                return func(n);
            default:
                throw new FormulaNotTranslatable(`unexpected "${n.type}"`);
        }
    };

    // JavaScript's Math.pow, not C's: x^0 is 1 whatever x is (NaN included),
    // and ±1 to an infinite power is NaN. An exponent written in the formula
    // — the usual x^2 — settles both at translation time.
    function power(base, exponentNode) {
        const constant = constantValue(exponentNode);
        if (constant !== null) {
            if (constant === 0) return node(literal(1), true);
            return node(settle(`pow(${base.sql}, ${literal(constant)})`));
        }
        const exponent = emit(exponentNode);
        return node(shareAll([base, exponent], ([x, y]) => (
            `(CASE WHEN ${y} = 0 THEN ${literal(1)}`
            + ` WHEN ${x} IS NULL OR ${y} IS NULL THEN ${NULL_DOUBLE}`
            + ` WHEN isinf(${y}) AND abs(${x}) = 1 THEN ${NULL_DOUBLE}`
            + ` ELSE ${settle(`pow(${x}, ${y})`)} END)`
        )));
    }

    function func(n) {
        const name = n.name;
        if (name === 'diff') {
            if (!hasSeries(n.args[0])) return node(literal(0), true);
            // The operand one level down, so LAG reads a column.
            const v = asColumn(emit(n.args[0]).sql);
            return node(asColumn(
                `(CASE WHEN LAG(TRUE, 1, FALSE) OVER () THEN ${settle(`${v} - LAG(${v}) OVER ()`)}`
                + ` WHEN LEAD(TRUE, 1, FALSE) OVER () THEN ${settle(`LEAD(${v}) OVER () - ${v}`)}`
                + ` ELSE ${literal(0)} END)`), true);
        }
        if (name === 'cumsum') {
            const v = asColumn(emit(n.args[0]).sql);
            return node(asColumn(
                `(CASE WHEN COUNT(*) ${RUNNING} > COUNT(${v}) ${RUNNING} THEN ${NULL_DOUBLE}`
                + ` ELSE ${settle(`SUM(${v}) ${RUNNING}`)} END)`), true);
        }
        if (name === 'power') return power(emit(n.args[0]), n.args[1]);
        if (name === 'root') return root(n);
        if (name === 'mod') {
            // tolerantMod of compile.js, its operations in its order: 0 where
            // x/y is a whole number to WHOLE_TOLERANCE (unless x and y are
            // whole themselves: exact arithmetic), x − y·floor(x/y) otherwise.
            // Each operation can make a NaN (∞/∞, 0·∞, ∞ − ∞), which is NULL
            // here; a NULL in the test falls to the ELSE, as a false does
            // there. x and y are bound, so the quotient is written out where
            // it is read rather than bound again (see REPEAT_INLINE_LIMIT on
            // nesting lambdas).
            return node(shareAll([emit(n.args[0]), emit(n.args[1])], ([x, y]) => {
                const q = settle(`(${x} / ${y})`);
                const { d, s } = wholeParts(q);
                return `(CASE WHEN NOT (floor(${x}) = ${x} AND floor(${y}) = ${y}) AND (${d} <= ${s} OR ${ONE} - ${d} <= ${s})`
                    + ` THEN ${settle(`(${y} - ${y})`)}`
                    + ` ELSE ${settle(`(${x} - ${settle(`${y} * floor(${q})`)})`)} END)`;
            }));
        }
        if (name === 'sum' || name === 'mean') {
            // The + chain it stands for, NULL (NaN) in, NULL out.
            const terms = n.args.map(arg => emit(arg).sql).join(' + ');
            return node(settle(name === 'sum' ? `(${terms})` : `((${terms}) / ${literal(n.args.length)})`));
        }
        if (name === 'min' || name === 'max') {
            // Math.min/max: NaN as soon as any operand is NaN — least/greatest
            // skip NULLs, so the NULL test comes first — and -0 below +0: when
            // the answer is a zero, min is -0 if any operand is -0, max is +0
            // if any operand is +0. least/greatest do not tell them apart.
            const args = n.args.map(emit);
            const isMin = name === 'min';
            // least(...) of operands already bound is cheap to write twice;
            // binding it through a lambda cost more than computing it again
            // (1.1 s against 0.6 s on 5M rows).
            return node(shareAll(args, refs => share(
                node(`${isMin ? 'least' : 'greatest'}(${refs.join(', ')})`, true),
                m => {
                    const zeroOfSign = refs.map(r => `(${r} = 0 AND ${isMin ? '' : 'NOT '}signbit(${r}))`).join(' OR ');
                    return `(CASE WHEN ${refs.map(r => `${r} IS NULL`).join(' OR ')} THEN ${NULL_DOUBLE}`
                        + ` WHEN ${m} = 0 THEN (CASE WHEN ${zeroOfSign} THEN ${isMin ? MINUS_ZERO : PLUS_ZERO} ELSE ${isMin ? PLUS_ZERO : MINUS_ZERO} END)`
                        + ` ELSE ${m} END)`;
                },
            )));
        }
        if (name === 'step' && n.args[0].type === 'binary' && n.args[0].op === '-') {
            // tolerantStepOfDifference of compile.js: 1 from where a reaches b
            // to WHOLE_TOLERANCE. A NaN (NULL) on either side leaves every
            // test NULL, and the CASE with it.
            return node(shareAll([emit(n.args[0].left), emit(n.args[0].right)], ([a, b]) => {
                const x = settle(`(${a} - ${b})`);
                const s = `(${literal(WHOLE_TOLERANCE)} * greatest(abs(${a}), abs(${b})))`;
                return `(CASE WHEN ${x} >= 0 OR (-${x} <= ${s} AND NOT isinf(${s})) THEN ${ONE}`
                    + ` WHEN ${x} < 0 THEN ${PLUS_ZERO} END)`;
            }));
        }
        const x = emit(n.args[0]);
        switch (name) {
            // Out-of-domain inputs become NULL before the function sees them,
            // which is exactly where JavaScript gives NaN: sqrt of a negative
            // or of -Infinity (sqrt(-0) is -0 in both, and -0 >= 0 holds), asin
            // and acos outside [-1, 1], the trigonometric functions of
            // ±Infinity.
            case 'sqrt': return node(share(x, v => `sqrt(CASE WHEN ${v} >= 0 THEN ${v} END)`));
            case 'sin': case 'cos': case 'tan':
                return node(share(x, v => `${name}(CASE WHEN NOT isinf(${v}) THEN ${v} END)`));
            case 'asin': case 'acos':
                return node(share(x, v => `${name}(CASE WHEN ${v} BETWEEN -1 AND 1 THEN ${v} END)`));
            case 'atan': case 'sinh': case 'cosh': case 'tanh':
                return node(`${name}(${x.sql})`);
            case 'abs': return node(`abs(${x.sql})`);
            // exp() overflows to an error in DuckDB where JavaScript gives
            // Infinity: past the largest exponent a double holds (ln of
            // 1.8e308 is 709.78…), the answer is written instead of computed.
            case 'exp': return node(share(x, v => `(CASE WHEN ${v} > 709.782712893384 THEN ${literal(Infinity)} ELSE exp(${v}) END)`));
            // The whole number at or below: IEEE fixes it, zeros and
            // infinities included.
            // tolerantFloor of compile.js: the whole number the operand is to
            // WHOLE_TOLERANCE, else the one below. An infinity's distance to
            // its floor is NaN, NULL here: the ELSE, the plain floor.
            case 'floor': return node(share(x, q => {
                const { d, s } = wholeParts(q);
                return `(CASE WHEN ${d} > ${s} AND ${ONE} - ${d} <= ${s} THEN floor(${q}) + ${ONE} ELSE floor(${q}) END)`;
            }));
            // log of zero is -Infinity in JavaScript, an error in DuckDB; log
            // of a negative is NaN in one and an error in the other.
            case 'log': case 'log10': {
                const fn = name === 'log' ? 'ln' : 'log10';
                return node(share(x, v => `(CASE WHEN ${v} = 0 THEN ${literal(-Infinity)} ELSE ${fn}(CASE WHEN ${v} > 0 THEN ${v} END) END)`));
            }
            // sign() of NaN is 0 in DuckDB; with NaN already NULL it is NULL.
            // Math.sign hands a zero back as it came, sign or not.
            case 'sign': return node(share(x, v => `(CASE WHEN ${v} = 0 THEN ${v} ELSE CAST(sign(${v}) AS DOUBLE) END)`));
            // 1 from zero upwards, 0 below, NaN stays NaN: sign gives -1, 0 or
            // 1, and ceil((s + 1) / 2) maps them to 0, 1, 1 — reading x once.
            case 'step': return node(`CAST(ceil((sign(${x.sql}) + 1) / 2.0) AS DOUBLE)`);
            case 'square': return node(share(x, v => `(${v} * ${v})`));
            default:
                throw new FormulaNotTranslatable(`unknown function "${name}"`);
        }
    }

    // nthRoot() in compile.js: an odd integer degree takes the real root of a
    // negative value, and a result within 1e-12 (relative) of an integer is
    // snapped to it. A degree written in the formula decides its branches
    // here, once; a degree that is a variable decides them row by row.
    function root(n) {
        const d = constantValue(n.args[1]);
        const x = emit(n.args[0]);
        let raw;
        if (d === null) {
            raw = shareAll([x, emit(n.args[1])], ([v, g]) => {
                // Math.round and DuckDB's round() differ only at halves, and a
                // degree within 1e-12 of an integer is nowhere near one.
                const oddInteger = `(abs(${g} - round(${g})) <= 1e-12 AND fmod(round(${g}), 2) <> 0)`;
                const inverse = (e) => `(${literal(1)} / ${e})`;
                // 1/d is infinite only for a subnormal degree; JavaScript's
                // pow(±1, ±∞) is NaN where DuckDB gives 1.
                const pow = (base, e) => `(CASE WHEN isinf(${e}) AND abs(${base}) = 1 THEN ${NULL_DOUBLE} ELSE pow(${base}, ${e}) END)`;
                return `(CASE WHEN ${g} IS NULL OR isinf(${g}) OR ${g} = 0 THEN ${NULL_DOUBLE}`
                    + ` WHEN ${v} < 0 AND ${oddInteger} THEN -${pow(`-${v}`, inverse(`round(${g})`))}`
                    + ` ELSE ${pow(v, inverse(g))} END)`;
            });
        } else {
            if (!Number.isFinite(d) || d === 0) return node(NULL_DOUBLE, true);
            const rounded = Math.round(d);
            const oddInteger = Math.abs(d - rounded) <= 1e-12 && rounded % 2 !== 0;
            raw = oddInteger
                ? share(x, v => `(CASE WHEN ${v} < 0 THEN -pow(-${v}, ${literal(1 / rounded)}) ELSE pow(${v}, ${literal(1 / d)}) END)`)
                : `pow(${x.sql}, ${literal(1 / d)})`;
        }
        // Math.round is floor(x + 0.5), except that it gives -0 for x in
        // [-0.5, -0]; DuckDB's round() goes half away from zero. They differ at
        // exact halves (which can snap on very large results) and in the sign
        // of a zero, so the JavaScript definition is written out. A zero is
        // its own rounding, sign and all.
        return node(share(node(settle(raw)), r => (
            `(CASE WHEN ${r} IS NULL OR isinf(${r}) OR ${r} = 0 THEN ${r}`
            + ` WHEN abs(${r} - floor(${r} + 0.5)) <= greatest(1, abs(${r})) * 1e-12`
            + ` THEN (CASE WHEN ${r} < 0 AND floor(${r} + 0.5) = 0 THEN ${MINUS_ZERO} ELSE floor(${r} + 0.5) END)`
            + ` ELSE ${r} END)`
        )));
    }

    // Which names the formula mentions, and how often. A walk over whatever
    // the parser built, so a name nested in a construct this does not know
    // about is still counted.
    const mentions = new Map();
    const countMentions = (node_) => {
        if (!node_ || typeof node_ !== 'object') return;
        if (Array.isArray(node_)) {
            node_.forEach(countMentions);
            return;
        }
        if (node_.type === 'name') {
            mentions.set(node_.value, (mentions.get(node_.value) || 0) + 1);
            return;
        }
        for (const value of Object.values(node_)) countMentions(value);
    };
    countMentions(ast);
    const repeated = [...mentions.entries()]
        .filter(([name, count]) => {
            if (count < 2) return false;
            const resolved = resolve(name);
            return !!resolved && !('scalar' in resolved) && String(resolved.sql || '').length > REPEAT_INLINE_LIMIT;
        })
        .map(([name]) => name);

    // Each of those becomes a column of the FROM, computed once, and every
    // mention of the name reads that column.
    for (const name of repeated) {
        const resolved = resolve(name);
        for (const window of resolved.windows || []) registry.set(window.column, window);
        bound.set(name, asColumn(settle(resolved.sql)));
    }

    const sql = emit(ast).sql;
    const windows = windowsIn(sql);
    const length = windows.reduce((total, window) => total + window.sql.length, sql.length);
    if (length > MAX_SQL_LENGTH) throw new FormulaNotTranslatable('the formula is too large to evaluate in SQL');
    if (out) out.windows = windows.sort((a, b) => a.level - b.level || (a.column < b.column ? -1 : 1));
    return sql;
}
