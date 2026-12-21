// Compile a derived-variable formula into a single fused loop.
//
// The evaluator this replaces walked the AST once per formula, and every node
// materialized a whole new array: each binary op allocated `new Array(n)`, each
// function did `.map(fn)` with a closure. For the canonical `sqrt(x^2 + y^2)`
// over 5M samples that is five intermediate 5M-element arrays and a
// megamorphic call per element per node.
//
// This emits one function that reads the source columns, computes into local
// scalars, and writes one Float64Array. Intermediates never exist.
//
// Semantics are unchanged, including the awkward corners:
//   * `diff()` and `cumsum()` are neighbour ops, not elementwise, so each gets
//     its own pass (see lowerDiffs below). diff keeps the forward-difference
//     first sample; cumsum is NumPy's running sum, and a NaN poisons every
//     later value, exactly as it would in an accumulator.
//   * `root()` keeps the odd-negative-degree branch and the integer snapping of
//     the original `_nthRoot` / `_cleanDerivedNumber`.
//   * A formula referring only to scalars still produces a full-length series.
//   * `rand()` and `randn()` are functions of the row's position and a seed
//     (src/expr/noise.js), so they are series too, and reproducible.
//
// Codegen uses `new Function`, which needs `unsafe-eval`. The app ships no CSP
// today so this is fine; if one is ever added, this is the call site that has
// to move to WebAssembly (see docs/optimization-blueprint.md §2.4).

import { formulaError } from './errors.js';
import { parse, tokenize } from './parse.js';
import { EXPLICIT_STREAM, NOISE_FUNCTIONS, isNoiseSeed, noiseKeys, randAt, randnAt, rowHash } from './noise.js';

// ─── Whole numbers that a product missed by a hair ──────────────────────────
//
// floor() and mod() are where a formula breaks: a sawtooth, 2*mod(50*t, 1) - 1,
// jumps where 50*t is a whole number. In doubles that product is not always
// one. At 1 kHz, sample 580 is t = 0.58 and 50*t comes out
// 28.999999999999996, one step of the double below 29: floor() of it is 28,
// mod(…, 1) is 0.99999…, and one tooth of a thousand samples is a sample
// longer than the others — whenever the frequency and the sampling have a
// whole ratio, which is how a signal is usually asked for.
//
// So the two functions read their operand the way it was meant, to the digits
// a double is sure of:
//
//   a number within WHOLE_TOLERANCE (1e-14, relative, at least 1e-14) of a
//   whole number is that whole number.
//
//   floor(q)    the whole number q is, when it is one to that tolerance; the
//               whole number below it otherwise
//   mod(x, y)   0 when x/y is a whole number to that tolerance;
//               x − y·floor(x/y) otherwise, as before
//
// Why 1e-14. A product like f·t, with t = i/rate or i·step, carries two or
// three roundings: its relative error is a few times 1.1e-16 (2⁻⁵³), and a
// formula that writes the angle out (mod(2*pi*f*t, 2*pi)) a few more. 1e-14
// is some fifty of those steps: wide enough for any such formula, and as
// narrow as that allows, because the same tolerance reads a file's values:
// at 1e-14, a time in seconds since 1970 (1.7e9) is "a whole second" within
// 17 µs of one, and a count below 1e14 is never taken for a neighbour.
//
// step() has the same hair to split when it is asked where one value reaches
// another: step(a - b) is 1 from where a is b to that tolerance (relative to
// the larger of the two). step(x) of anything else is the sign of x, as it was.
//
// What it does not touch: mod() of two whole numbers is exact arithmetic and
// stays so (a count of microseconds since 1970 keeps its remainders); NaN and
// the infinities come out as they did; and past 1e14, where a double has no
// two digits left after the point and the tolerance is a whole unit, floor()
// is the plain floor (and mod() of a quotient that large, 0: it had no
// digits to give).
//
// The SQL form (src/expr/sql.js) writes the same operations in the same
// order, so a file in memory-saving mode gets the same doubles
// (scripts/test-formula-sql.mjs).
export const WHOLE_TOLERANCE = 1e-14;

/** floor(), as a formula means it: the reference the compiled code inlines. */
export function tolerantFloor(q) {
    const f = Math.floor(q);
    const d = q - f;
    const s = WHOLE_TOLERANCE * Math.max(1, Math.abs(q));
    return d > s && 1 - d <= s ? f + 1 : f;
}

/** step(a - b), as a formula means it: 1 from where a reaches b. */
export function tolerantStepOfDifference(a, b) {
    const x = a - b;
    const s = WHOLE_TOLERANCE * Math.max(Math.abs(a), Math.abs(b));
    return x >= 0 || (-x <= s && s < Infinity) ? 1 : (x < 0 ? 0 : NaN);
}

/** mod(), as a formula means it: the reference the compiled code inlines. */
export function tolerantMod(x, y) {
    const q = x / y;
    const f = Math.floor(q);
    const d = q - f;
    const s = WHOLE_TOLERANCE * Math.max(1, Math.abs(q));
    const whole = Math.floor(x) === x && Math.floor(y) === y;
    return !whole && (d <= s || 1 - d <= s) ? y - y : x - y * f;
}

export function nthRoot(value, degree) {
    const d = Number(degree);
    if (!Number.isFinite(d) || d === 0) return NaN;
    const rounded = Math.round(d);
    const isIntegerDegree = Math.abs(d - rounded) <= 1e-12;
    let result;
    if (value < 0 && isIntegerDegree && rounded % 2 !== 0) {
        result = -Math.pow(Math.abs(value), 1 / rounded);
    } else {
        result = Math.pow(value, 1 / d);
    }
    if (!Number.isFinite(result)) return result;
    const snapped = Math.round(result);
    const tolerance = Math.max(1, Math.abs(result)) * 1e-12;
    return Math.abs(result - snapped) <= tolerance ? snapped : result;
}

const UNARY_MATH = {
    sqrt: 'Math.sqrt',
    abs: 'Math.abs',
    log: 'Math.log',
    log10: 'Math.log10',
    exp: 'Math.exp',
    // Radians in, radians out — asin/acos return NaN outside [-1, 1], which
    // propagates like any other NaN rather than being clamped away.
    sin: 'Math.sin',
    cos: 'Math.cos',
    tan: 'Math.tan',
    asin: 'Math.asin',
    acos: 'Math.acos',
    atan: 'Math.atan',
    sinh: 'Math.sinh',
    cosh: 'Math.cosh',
    tanh: 'Math.tanh',
    // 1, -1 or 0 — and NaN for NaN, like every other function here. A sample
    // sitting exactly on zero is neither positive nor negative, so it comes out
    // 0; `step` is the one to reach for when a value there has to pick a side.
    sign: 'Math.sign',
};

const ARITY = {
    sqrt: 1, abs: 1, log: 1, log10: 1, exp: 1, square: 1, diff: 1, cumsum: 1, root: 2, power: 2,
    sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1,
    sinh: 1, cosh: 1, tanh: 1, sign: 1, step: 1, floor: 1, mod: 2,
};

// min/max take two operands or more instead of a fixed count, which is what lets
// one function cover `min(x, 0)`, `min(x, y)` and `min([x, y, z])`. sum/mean
// are variadic the same way — `sum(a, b, c)` is a + b + c without typing the
// pluses, which is what a formula over ten long names needs — and take one
// operand or more.
const MIN_ARITY = { min: 2, max: 2, sum: 1, mean: 1 };

const LIST_ONLY_IN_MIN_MAX = 'A [a, b] list can only be used inside min(), max(), sum() and mean().';

function requireArity(name, got) {
    if (NOISE_FUNCTIONS.has(name)) {
        if (got > 1) throw formulaError('NoiseArgs', { name }, `${name}() takes no argument, or one: a seed, as in ${name}(7).`);
        return;
    }
    const least = MIN_ARITY[name];
    if (least !== undefined) {
        if (got < least) {
            throw least === 1
                ? formulaError('AtLeastOne', { name }, `${name}() expects at least one operand: a variable, several separated by commas, or a list like [a, b, c].`)
                : formulaError('AtLeastN', { name, n: least }, `${name}() expects at least ${least} operands: a variable and a constant, two variables, or a list like [a, b, c].`);
        }
        return;
    }
    const expected = ARITY[name];
    if (expected === undefined) throw formulaError('UnknownFunction', { name }, `Unknown function "${name}".`);
    if (got !== expected) {
        throw expected === 1
            ? formulaError('ExpectsOneArg', { name }, `${name}() expects 1 argument.`)
            : formulaError('ExpectsArgs', { name, n: expected }, `${name}() expects ${expected} arguments.`);
    }
}

// ─── Pass 0: flatten `[a, b, c]` into the operand list of min()/max() ─────
//
// A bracketed list is not a value — nothing in this language carries more than
// one number per sample — so it never reaches codegen. It is sugar for "these
// operands", and since min/max are variadic, `min([a, b], c)` and `min(a, b, c)`
// are literally the same call. Flattening here (rather than at codegen) is also
// where a list used anywhere else gets an error that names the list.

function flattenInto(node, out) {
    if (node.type === 'list') {
        for (const item of node.items) flattenInto(item, out);
        return out;
    }
    out.push(flattenLists(node));
    return out;
}

// Exported for the SQL translator (src/expr/sql.js), which starts from the same
// flattened tree so the two can never disagree about what a formula means.
export function flattenLists(node) {
    switch (node.type) {
        case 'number':
        case 'name':
            return node;
        case 'list':
            throw formulaError('ListOnlyInMinMax', {}, LIST_ONLY_IN_MIN_MAX);
        case 'unary':
            return { ...node, expr: flattenLists(node.expr) };
        case 'binary':
            return { ...node, left: flattenLists(node.left), right: flattenLists(node.right) };
        case 'func': {
            const variadic = MIN_ARITY[node.name] !== undefined;
            const args = [];
            for (const arg of node.args) {
                if (arg.type === 'list' && !variadic) throw formulaError('ListOnlyInMinMax', {}, LIST_ONLY_IN_MIN_MAX);
                if (arg.type === 'list') { flattenInto(arg, args); continue; }
                args.push(flattenLists(arg));
            }
            requireArity(node.name, args.length);
            return { ...node, args };
        }
        default:
            throw new Error(`Unexpected node "${node.type}".`);
    }
}

// ─── Pass 0b: number the noises ───────────────────────────────────────────
//
// rand() and randn() are the only functions whose value is not a function of
// their operands: it is a function of the row (src/expr/noise.js). Each call
// becomes a `noise` node. A call with no argument draws from the variable's
// seed, on a stream of its own — its ordinal among such calls, in the order
// they are written — so two rand() in one formula are independent. A call
// that names a seed, rand(7), is the same series wherever it is written.
//
// Exported for the SQL translator, which must number them the same way.

function constantOf(node) {
    if (node.type === 'number') return node.value;
    if (node.type === 'unary') {
        const inner = constantOf(node.expr);
        return inner === null ? null : -inner;
    }
    return null;
}

export function numberNoises(node, calls = []) {
    switch (node.type) {
        case 'number':
        case 'name':
            return node;
        case 'unary':
            return { ...node, expr: numberNoises(node.expr, calls) };
        case 'binary': {
            const left = numberNoises(node.left, calls);
            return { ...node, left, right: numberNoises(node.right, calls) };
        }
        case 'func': {
            if (!NOISE_FUNCTIONS.has(node.name)) {
                const args = [];
                for (const arg of node.args) args.push(numberNoises(arg, calls));
                return { ...node, args };
            }
            const call = { name: node.name, index: calls.length };
            if (node.args.length) {
                const seed = constantOf(node.args[0]);
                if (!isNoiseSeed(seed)) {
                    throw formulaError('NoiseSeed', { name: node.name }, `The seed of ${node.name}() must be a whole number, 0 or more, written in the formula: ${node.name}(7).`);
                }
                call.seed = seed;
            } else {
                call.stream = calls.filter(other => other.seed === undefined).length;
            }
            calls.push(call);
            return { type: 'noise', ...call };
        }
        default:
            throw new Error(`Unexpected node "${node.type}".`);
    }
}

/** The keys of every noise of a formula, flat, for the seed the variable has. */
export function noiseCallKeys(calls, seed) {
    const base = isNoiseSeed(seed) ? seed : 0;
    return calls.map(call => (call.seed !== undefined
        ? noiseKeys(call.name, call.seed, EXPLICIT_STREAM)
        : noiseKeys(call.name, base, call.stream)));
}

// ─── Pass 1: pull `diff()` / `cumsum()` out into their own temporaries ────
//
// Everything else fuses into one loop, but a neighbour op cannot: it needs its
// operand fully materialized. Each diff or cumsum becomes a temp array, and the node is
// replaced by a reference to it, so the remaining tree is purely elementwise.

const NEIGHBOUR_OPS = new Set(['diff', 'cumsum']);

function lowerDiffs(node, passes) {
    switch (node.type) {
        case 'number':
        case 'name':
        case 'temp':
        case 'noise':
            return node;
        case 'unary':
            return { ...node, expr: lowerDiffs(node.expr, passes) };
        case 'binary':
            return { ...node, left: lowerDiffs(node.left, passes), right: lowerDiffs(node.right, passes) };
        case 'func': {
            requireArity(node.name, node.args.length);
            const args = node.args.map(arg => lowerDiffs(arg, passes));
            if (!NEIGHBOUR_OPS.has(node.name)) return { ...node, args };
            const index = passes.length;
            passes.push({ op: node.name, source: args[0] });
            return { type: 'temp', index };
        }
        default:
            throw new Error(`Unexpected node "${node.type}".`);
    }
}

// ─── Pass 2: elementwise codegen ──────────────────────────────────────────

function makeEmitter(classify) {
    let tempId = 0;
    // The hash of the row, computed once per sample however many noises the
    // loop holds.
    let rowHashed = false;
    // Statements go in `lines`; the returned string is the expression holding
    // the value. Assigning to a local const rather than inlining is what stops
    // `square(expr)` evaluating `expr` twice.
    return function emit(node, lines) {
        switch (node.type) {
            case 'number':
                return Number.isInteger(node.value) ? `${node.value}` : `${node.value}`;
            case 'name':
                return classify(node.value) === 'scalar' ? scalarRef(node.value) : `${columnRef(node.value)}[i]`;
            case 'temp':
                return `t${node.index}[i]`;
            case 'noise': {
                if (!rowHashed) {
                    lines.push('const a = HASH(i + OFFSET);');
                    rowHashed = true;
                }
                const k = `KEYS[${node.index}]`;
                return node.name === 'rand'
                    ? `RAND(a, ${k}[0], ${k}[1])`
                    : `RANDN(a, ${k}[0], ${k}[1], ${k}[2])`;
            }
            case 'unary': {
                const inner = emit(node.expr, lines);
                return `(-(${inner}))`;
            }
            case 'binary': {
                const a = emit(node.left, lines);
                const b = emit(node.right, lines);
                if (node.op === '^') return `Math.pow(${a}, ${b})`;
                return `(${a} ${node.op} ${b})`;
            }
            case 'func': {
                const name = node.name;
                requireArity(name, node.args.length);
                if (UNARY_MATH[name]) return `${UNARY_MATH[name]}(${emit(node.args[0], lines)})`;
                if (name === 'square') {
                    const v = `v${tempId++}`;
                    lines.push(`const ${v} = ${emit(node.args[0], lines)};`);
                    return `(${v} * ${v})`;
                }
                if (name === 'step') {
                    // 1 from zero upwards, 0 below. Written as two comparisons
                    // rather than one so NaN falls through both and stays NaN:
                    // `NaN >= 0` is false, and a bare `? 1 : 0` would quietly
                    // turn every hole in the signal into a 0. Inlined like
                    // square(), so the fused loop keeps its single pass and the
                    // operand is still evaluated once.
                    const operand = node.args[0];
                    if (operand.type === 'binary' && operand.op === '-') {
                        // step(a - b), "from where a reaches b": the two are
                        // compared to WHOLE_TOLERANCE, like the whole numbers
                        // of floor() and mod(). The difference alone cannot
                        // say how sure it is — t - 0.000005 is -8.5e-22 at the
                        // fifth sample of a 1 µs period, where 5 * 0.000001
                        // falls one step of the double short — its two sides
                        // can. (Against an infinity nothing is near.)
                        const a = `v${tempId++}`;
                        const b = `v${tempId++}`;
                        const x = `v${tempId++}`;
                        const s = `v${tempId++}`;
                        lines.push(`const ${a} = ${emit(operand.left, lines)};`);
                        lines.push(`const ${b} = ${emit(operand.right, lines)};`);
                        lines.push(`const ${x} = ${a} - ${b};`);
                        lines.push(`const ${s} = ${WHOLE_TOLERANCE} * Math.max(Math.abs(${a}), Math.abs(${b}));`);
                        return `(${x} >= 0 || (-${x} <= ${s} && ${s} < Infinity) ? 1 : (${x} < 0 ? 0 : NaN))`;
                    }
                    const v = `v${tempId++}`;
                    lines.push(`const ${v} = ${emit(operand, lines)};`);
                    return `(${v} >= 0 ? 1 : (${v} < 0 ? 0 : NaN))`;
                }
                if (name === 'sum' || name === 'mean') {
                    // Sample by sample, exactly as the + chain it stands for:
                    // NaN in any operand gives NaN, as it does through +.
                    const terms = node.args.map(arg => emit(arg, lines)).join(' + ');
                    return name === 'sum' ? `(${terms})` : `((${terms}) / ${node.args.length})`;
                }
                if (MIN_ARITY[name] !== undefined) {
                    // Sample by sample across every operand, so a constant, a
                    // second column and a whole list all read the same way.
                    // NaN propagates, as it does through + and *.
                    return `Math.${name}(${node.args.map(arg => emit(arg, lines)).join(', ')})`;
                }
                if (name === 'floor') {
                    // tolerantFloor, inlined: the whole number the operand is
                    // to WHOLE_TOLERANCE, else the one below.
                    const q = `v${tempId++}`;
                    const f = `v${tempId++}`;
                    const d = `v${tempId++}`;
                    const s = `v${tempId++}`;
                    lines.push(`const ${q} = ${emit(node.args[0], lines)};`);
                    lines.push(`const ${f} = Math.floor(${q});`);
                    lines.push(`const ${d} = ${q} - ${f};`);
                    lines.push(`const ${s} = ${WHOLE_TOLERANCE} * Math.max(1, Math.abs(${q}));`);
                    return `(${d} > ${s} && 1 - ${d} <= ${s} ? ${f} + 1 : ${f})`;
                }
                if (name === 'mod') {
                    // tolerantMod, inlined. x − y·floor(x/y): the sign of y,
                    // 0 ≤ mod(x, 1) < 1 — and 0 where x/y is a whole number to
                    // WHOLE_TOLERANCE. The operations the SQL form writes, in
                    // its order, so the two agree to the bit. mod(x, 0) is NaN.
                    const x = `v${tempId++}`;
                    const y = `v${tempId++}`;
                    const q = `v${tempId++}`;
                    const f = `v${tempId++}`;
                    const d = `v${tempId++}`;
                    const s = `v${tempId++}`;
                    lines.push(`const ${x} = ${emit(node.args[0], lines)};`);
                    lines.push(`const ${y} = ${emit(node.args[1], lines)};`);
                    lines.push(`const ${q} = ${x} / ${y};`);
                    lines.push(`const ${f} = Math.floor(${q});`);
                    lines.push(`const ${d} = ${q} - ${f};`);
                    lines.push(`const ${s} = ${WHOLE_TOLERANCE} * Math.max(1, Math.abs(${q}));`);
                    return `(!(Math.floor(${x}) === ${x} && Math.floor(${y}) === ${y}) && (${d} <= ${s} || 1 - ${d} <= ${s}) ? ${y} - ${y} : ${x} - ${y} * ${f})`;
                }
                if (name === 'power') return `Math.pow(${emit(node.args[0], lines)}, ${emit(node.args[1], lines)})`;
                if (name === 'root') return `R(${emit(node.args[0], lines)}, ${emit(node.args[1], lines)})`;
                throw formulaError('UnknownFunction', { name }, `Unknown function "${name}".`);
            }
            default:
                throw new Error(`Unexpected node "${node.type}".`);
        }
    };
}

const identifier = (name) => name.replace(/[^A-Za-z0-9_]/g, '_');
const columnRef = (name) => `c_${identifier(name)}`;
const scalarRef = (name) => `s_${identifier(name)}`;

function collectNames(node, out = new Set()) {
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'name') out.add(node.value);
    if (node.type === 'unary') collectNames(node.expr, out);
    if (node.type === 'binary') { collectNames(node.left, out); collectNames(node.right, out); }
    if (node.type === 'func') node.args.forEach(arg => collectNames(arg, out));
    return out;
}

function hasSeries(node, classify) {
    if (!node || typeof node !== 'object') return false;
    if (node.type === 'temp' || node.type === 'noise') return true;
    if (node.type === 'name') return classify(node.value) !== 'scalar';
    if (node.type === 'unary') return hasSeries(node.expr, classify);
    if (node.type === 'binary') return hasSeries(node.left, classify) || hasSeries(node.right, classify);
    if (node.type === 'func') return node.args.some(arg => hasSeries(arg, classify));
    return false;
}

// Operand bindings are hoisted once per generated function, not per loop: a
// formula with two passes (anything containing diff) would otherwise redeclare
// the same const.
function buildBindings(names, classify) {
    return names.map(name => (classify(name) === 'scalar'
        ? `const ${scalarRef(name)} = SCALARS[${JSON.stringify(name)}];`
        : `const ${columnRef(name)} = COLUMNS[${JSON.stringify(name)}];`));
}

function buildLoop(node, classify, target) {
    const emit = makeEmitter(classify);
    const body = [];
    const value = emit(node, body);
    return [
        `for (let i = 0; i < n; i++) {`,
        ...body.map(line => `    ${line}`),
        `    ${target}[i] = ${value};`,
        `}`,
    ].join('\n');
}

/**
 * @param {string} formula
 * @param {(name: string) => 'scalar'|'series'} classify
 * @returns {{ names: string[], run: (COLUMNS, SCALARS, n) => Float64Array }}
 */
export function compileFormula(formula, variables, classify) {
    const tokens = tokenize(formula, variables);
    const ast = parse(tokens);

    const noises = [];
    const flat = numberNoises(flattenLists(ast), noises);
    const passes = [];
    const root = lowerDiffs(flat, passes);
    const names = [...collectNames(flat)];

    const chunks = [...buildBindings(names, classify)];
    passes.forEach((pass, index) => {
        // `diff(scalar)` is a zero series in the original, and stays one.
        if (pass.op === 'diff' && !hasSeries(pass.source, classify)) {
            chunks.push(`const t${index} = new Float64Array(n);`);
            return;
        }
        // `diff(x)` over a bare column reads the column directly. Materializing
        // it first would make the single commonest neighbour-op formula SLOWER
        // than the interpreter it replaced — three arrays and three passes for
        // what is one pass over data already in memory.
        const bare = pass.source.type === 'name' && classify(pass.source.value) === 'series';
        const src = bare ? columnRef(pass.source.value) : `src${index}`;
        if (!bare) {
            chunks.push(`const ${src} = new Float64Array(n);`);
            chunks.push(buildLoop(pass.source, classify, src));
        }
        if (pass.op === 'cumsum') {
            chunks.push([
                `const t${index} = new Float64Array(n);`,
                `let acc${index} = 0;`,
                `for (let i = 0; i < n; i++) { acc${index} += ${src}[i]; t${index}[i] = acc${index}; }`,
            ].join('\n'));
            return;
        }
        chunks.push([
            `const t${index} = new Float64Array(n);`,
            `if (n >= 2) {`,
            // First sample takes the forward difference so length and the
            // uniform baseline hold — same convention as the time-axis delta.
            `    t${index}[0] = ${src}[1] - ${src}[0];`,
            `    for (let i = 1; i < n; i++) t${index}[i] = ${src}[i] - ${src}[i - 1];`,
            `}`,
        ].join('\n'));
    });

    // A formula that IS a single diff (`diff(x)`) needs no final pass: the temp
    // already holds the answer, freshly allocated and owned by nobody else.
    if (root.type === 'temp') {
        chunks.push(`return t${root.index};`);
        return finish(chunks, names, noises);
    }

    const out = 'out';
    chunks.push(`const ${out} = new Float64Array(n);`);
    if (hasSeries(root, classify)) {
        chunks.push(buildLoop(root, classify, out));
    } else {
        // Scalar-only formula: compute once, fill. The original produced a
        // full-length constant series here too.
        const emit = makeEmitter(classify);
        const body = [];
        const value = emit(root, body);
        chunks.push([...body, `${out}.fill(${value});`].join('\n'));
    }
    chunks.push(`return ${out};`);
    return finish(chunks, names, noises);
}

function finish(chunks, names, noises = []) {
    const source = chunks.join('\n');
    // eslint-disable-next-line no-new-func
    const run = new Function('COLUMNS', 'SCALARS', 'n', 'R', 'KEYS', 'OFFSET', 'HASH', 'RAND', 'RANDN', source);
    return {
        names,
        source,
        // How many noises the formula holds, and whether any of them draws
        // from the variable's seed (a call that names its own does not).
        noises: noises.length,
        usesSeed: noises.some(call => call.seed === undefined),
        /**
         * @param {{ seed?: number, offset?: number }} [options] the variable's
         *   seed, and the position in the file of the first row given — a
         *   noise depends on the row's position, so a formula evaluated on a
         *   part of the rows says where that part starts. (diff() and cumsum()
         *   read their neighbours and are not computed by parts.)
         */
        run: (columns, scalars, n, options = {}) => run(
            columns, scalars, n, nthRoot,
            noises.length ? noiseCallKeys(noises, options.seed) : null,
            Number(options.offset) || 0, rowHash, randAt, randnAt,
        ),
    };
}

// Compiled kernels are cached by formula plus the scalar/series shape of every
// name it mentions. The shape matters: whether `gain` is a parameter or a
// full-length column changes the generated code, and the same formula text can
// be reapplied against a different file.
const cache = new Map();
const CACHE_LIMIT = 200;

export function getCompiledFormula(formula, variables, classify) {
    const probe = tokenize(formula, variables);
    const names = [...new Set(probe.filter(t => t.type === 'name').map(t => t.value))].sort();
    const key = `${formula}\u0000${names.map(name => `${name}:${classify(name)}`).join(',')}`;
    let compiled = cache.get(key);
    if (!compiled) {
        compiled = compileFormula(formula, variables, classify);
        if (cache.size >= CACHE_LIMIT) cache.clear();
        cache.set(key, compiled);
    }
    return compiled;
}

export function clearFormulaCache() {
    cache.clear();
}
