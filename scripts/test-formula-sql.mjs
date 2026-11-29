// A formula translated to SQL gives the numbers the in-memory compiler gives.
//
//   node scripts/test-formula-sql.mjs
//
// Every formula below runs twice over the same values: through compile.js, as a
// file in memory computes it, and as SQL on the DuckDB-WASM engine the app
// ships, as a lazy file will. The values are chosen to hit every corner where
// the two languages disagree — zero and minus zero, both infinities, NaN and an
// empty cell, the largest and smallest doubles, negatives under roots and
// logarithms — in every pairing of two columns.
//
// Three standards, from strictest:
//   · arithmetic (+ − × ÷), sqrt, abs, sign, step, min, max and square must
//     agree exactly — IEEE 754 fixes their results;
//   · a transcendental function applied once (sin(a), log(a), pow(a, b), …)
//     may differ by 2 units in the last place: V8 and DuckDB (musl) carry
//     different maths libraries, and this measures them;
//   · a composition of them must agree to 12 significant digits. Composing
//     ill-conditioned steps amplifies those last bits — log(log(log(3)))
//     differs by 5 ulps, because log is steep near 1 — and would do so between
//     two JavaScript engines too. A translation error (a wrong branch, a NaN
//     taken for a number) misses by far more than the 13th digit.
// Whether both sides are NaN, and the sign, must always match. Any query that
// errors fails the test.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { compileFormula } from '../src/expr/compile.js';
import { formulaToSql, FormulaNotTranslatable } from '../src/expr/sql.js';
import { windowedFromSql } from '../src/data/lazy-tool-sql.js';

const require = createRequire(import.meta.url);
const duckdb = require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs');
const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
const db = await duckdb.createDuckDB({
    mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
    eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
}, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
await db.instantiate();
db.open({});
const conn = db.connect();

// ── The values ──────────────────────────────────────────────────────────────
// `null` is an empty cell (NULL in SQL); NaN is a cell that says NaN. In
// memory both are NaN.
const VALUES = [
    0, -0, 1, -1, 2, -2, 0.5, -0.5, 3, -3, 8, -8, 27, -27, 16, 0.1, -0.1, 10, 100, 1000, -1000,
    2.5, -2.5, 1e-12, 1e-300, -1e-300, 1e308, -1e308, 7.999999999999999, 4503599627370496.5,
    Infinity, -Infinity, NaN, null, Math.PI, Math.PI / 2, -Math.PI / 2,
    // A hair from a whole number, and the steps such values are divided by:
    // what floor(), mod() and step(a - b) read as that number (compile.js,
    // WHOLE_TOLERANCE) — and a count too large for the tolerance to touch.
    28.999999999999996, 29.000000000000004, 0.58, 0.02, 4.9999999999999996e-6, 0.000005, 1700000000999999,
];
const pairs = [];
for (const a of VALUES) for (const b of VALUES) pairs.push([a, b]);
const sqlValue = v => (v === null ? 'NULL' : `CAST('${Number.isNaN(v) ? 'NaN' : v === Infinity ? 'inf' : v === -Infinity ? '-inf' : Object.is(v, -0) ? '-0.0' : String(v)}' AS DOUBLE)`);
conn.query(`CREATE TABLE t AS SELECT * FROM (VALUES ${pairs.map(([a, b], i) =>
    `(${i}, ${sqlValue(a)}, ${sqlValue(b)}, ${sqlValue(VALUES[(i * 7) % VALUES.length])})`).join(',\n')}) AS v(id, a, b, c)`);
const N = pairs.length;
const toJs = v => (v === null ? NaN : v);
const columns = {
    a: Float64Array.from(pairs, ([a]) => toJs(a)),
    b: Float64Array.from(pairs, ([, b]) => toJs(b)),
    c: Float64Array.from(pairs, (_, i) => toJs(VALUES[(i * 7) % VALUES.length])),
};
const PARAMS = { p: 2, q: -0.5, z: 0 };
const variables = {
    a: { data: columns.a }, b: { data: columns.b }, c: { data: columns.c },
    ...Object.fromEntries(Object.entries(PARAMS).map(([name, value]) => [name, { kind: 'parameter', data: [value] }])),
};
const classify = name => (name in PARAMS ? 'scalar' : 'series');
const resolve = name => (name in PARAMS ? { scalar: PARAMS[name] } : { sql: `"${name}"` });

// Units in the last place between two doubles of the same sign.
const ulps = (x, y) => {
    const buf = new DataView(new ArrayBuffer(16));
    buf.setFloat64(0, x); buf.setFloat64(8, y);
    return Number(buf.getBigInt64(0) - buf.getBigInt64(8) < 0n ? buf.getBigInt64(8) - buf.getBigInt64(0) : buf.getBigInt64(0) - buf.getBigInt64(8));
};
const EXACT_ONLY = /^[\sabcpqz0-9.+\-*/(),]*$|^(?:[\sabcpqz0-9.+\-*/(),]|sqrt|abs|sign|step|min|max|square|diff|cumsum|floor|mod)*$/;

let maxUlps = 0;
let worst = '';
let maxRelative = 0;
let worstRelative = '';
let checked = 0;
const SINGLE_CALL = /^\s*[a-z0-9]+\(\s*[abc]\s*(?:,\s*[abc0-9.\-]+\s*)?\)\s*$|^\s*[abc]\s*\^\s*[abc0-9.\-]+\s*$/;
function check(formula) {
    const expected = compileFormula(formula, variables, classify).run(columns, PARAMS, N);
    const out = {};
    const sql = formulaToSql(formula, variables, resolve, out);
    // Never try(): on rows that error it drops to row-by-row evaluation — 14 s
    // instead of 0.1 s over 5M rows. Domains are guarded before the call.
    assert.ok(!/\btry\(/.test(sql), `${formula}: the SQL must not rely on try()`);
    let result;
    try {
        // diff() and cumsum() are window columns of a subquery over the table,
        // as DuckDbSource._fromSql selects them.
        result = conn.query(`SELECT ${sql} AS v FROM ${windowedFromSql('t', 'TRUE', out.windows)} ORDER BY id`).getChildAt(0);
    } catch (err) {
        assert.fail(`${formula}: the SQL failed — ${err.message.split('\n')[0]}`);
    }
    const exact = EXACT_ONLY.test(formula);
    const single = SINGLE_CALL.test(formula);
    for (let i = 0; i < N; i++) {
        const got = result.get(i);
        const actual = got === null ? NaN : Number(got);
        const want = expected[i];
        if (Number.isNaN(want) || Number.isNaN(actual)) {
            assert.ok(Number.isNaN(want) && Number.isNaN(actual),
                `${formula} at a=${pairs[i][0]}, b=${pairs[i][1]}: expected ${want}, got ${actual}`);
            continue;
        }
        // Zeros must carry the same sign: -0 prints as 0, but one division
        // later it is -Infinity where +0 gives Infinity.
        if (want === 0 || actual === 0) {
            assert.ok(Object.is(actual, want), `${formula} at a=${pairs[i][0]}, b=${pairs[i][1]}: expected ${Object.is(want, -0) ? '-0' : want}, got ${Object.is(actual, -0) ? '-0' : actual}`);
            continue;
        }
        if (actual === want) continue;
        assert.ok(!exact, `${formula} at a=${pairs[i][0]}, b=${pairs[i][1]}: expected exactly ${want}, got ${actual}`);
        assert.ok(Number.isFinite(want) && Number.isFinite(actual) && Math.sign(want) === Math.sign(actual),
            `${formula} at a=${pairs[i][0]}, b=${pairs[i][1]}: expected ${want}, got ${actual}`);
        const where = `${formula} at a=${pairs[i][0]}, b=${pairs[i][1]}: ${want} vs ${actual}`;
        if (single) {
            const distance = ulps(actual, want);
            if (distance > maxUlps) { maxUlps = distance; worst = where; }
            assert.ok(distance <= 2, `${where} (${distance} ulps for a single call)`);
            continue;
        }
        const relative = Math.abs(actual - want) / Math.max(Math.abs(actual), Math.abs(want));
        if (relative > maxRelative) { maxRelative = relative; worstRelative = where; }
        assert.ok(relative <= 1e-12, `${where} (relative difference ${relative.toExponential(2)})`);
    }
    checked++;
}

// ── Every operator and function, on its own and against the corners ────────
const handWritten = [
    'a + b', 'a - b', 'a * b', 'a / b', '-a', '-(a - b)', 'a + 1', '1 / a', '0 / a', 'a / 0',
    'a ^ 2', 'a ^ 0', 'a ^ 0.5', 'a ^ -1', 'a ^ b', 'a ^ q', 'a ^ z', '2 ^ a', 'power(a, b)', 'power(a, 3)',
    'sqrt(a)', 'abs(a)', 'log(a)', 'log10(a)', 'log(a * b)', 'log(0)', 'log10(0)',
    'exp(a)', 'exp(a - b)', 'exp(-a * a)', '1 / exp(a)', 'exp(709.78)', 'exp(709.79)', 'exp(a) * sin(b)',
    'sin(a)', 'cos(a)', 'tan(a)', 'asin(a)', 'acos(a)', 'atan(a)', 'sinh(a)', 'cosh(a)', 'tanh(a)',
    'sign(a)', 'step(a)', 'step(a - b)', 'sign(a * b)', 'square(a)', 'square(a - b)',
    // floor and mod: IEEE fixes them, zeros, infinities and a zero step included.
    'floor(a)', 'floor(a / b)', '1 / floor(a)', 'floor(a * 0.5)', 'mod(a, b)', 'mod(a, 1)', 'mod(a, 0)', 'mod(a, -3)',
    'mod(b, a)', 'mod(a, p)', '1 / mod(a, b)', 'mod(a * 50, 1)', '2 * step(0.25 - mod(a, 1)) - 1', 'mod(floor(a), 2)',
    // A whole number missed by a hair is that whole number, in both.
    'floor(a * 50)', 'floor(a / 0.02)', 'floor(a - 0.25)', '2 * (floor(a) - floor(a - 0.25)) - 1', 'mod(a, 0.02)', 'mod(a, 0.1)',
    'mod(a, 1000000)', 'mod(a, b) + floor(a / b)', '1 / mod(a, 1)', '1 / floor(a)', 'step(a - 0.2)', 'step(0.58 - a)',
    'step(a * 50 - 29)', 'step(a - b) - step(b - a)', '1 / step(a - b)', 'step(a + b)', 'step(-b + a)',
    'min(a, b)', 'max(a, b)', 'min(a, 0)', 'max([a, b, c])', 'min(a, b, c, p)', 'max(a, q)',
    'sum(a, b)', 'sum([a, b, c])', 'sum(a)', 'sum(a, b, c, p)', 'mean(a, b)', 'mean([a, b, c])', 'mean(a, q)', '1 / sum(a, b)',
    'root(a, 3)', 'root(a, 2)', 'root(a, -3)', 'root(a, 0.5)', 'root(a, 0)', 'root(a * b, 5)', 'root(27, 3)',
    // A degree that is a variable: the branches are taken row by row.
    'root(a, b)', 'root(b, a)', 'root(a, c)', 'root(-8, b)', 'root(a, p)', 'root(a, b + 1)', '1 / root(a, b)',
    // A subnormal degree: 1/d is infinite, and pow(±1, ±∞) is NaN in JavaScript.
    'root(a, b * 5e-324)',
    'sqrt(a ^ 2 + b ^ 2)', 'log(log(log(a)))', 'sqrt(sqrt(sqrt(a * b)))', 'atan(a / b) * 180 / pi',
    'p * a + q', 'p', 'q * z', 'min(max(a, -1), 1)', 'step(sin(a)) * cos(b)', 'a * e',
    // Minus zero, followed through a division that exposes its sign.
    '1 / min(a, b)', '1 / max(a, b)', '1 / sign(a)', '1 / root(a, 1)', '1 / root(a, 3)', '1 / sqrt(a)', '1 / -a', '1 / (a * b)',
];
for (const formula of handWritten) check(formula);
console.log(`formula SQL: ${handWritten.length} hand-written formulas agree`);

// ── The shapes of Create data, on sampled time ──────────────────────────────
// Where a frequency and a sampling have a whole ratio, the cycle count falls
// a hair off a whole number at some samples (50 * 0.58 is 28.999999999999996).
// floor(), mod() and step(a - b) read it as the whole number, and the SQL
// form reads it so at the same samples: every row is the same double.
{
    const R = 6000;
    const columnsOf = { ms: Float64Array.from({ length: R }, (_, i) => i / 1000), us: Float64Array.from({ length: R }, (_, i) => i * 0.000001), s600: Float64Array.from({ length: R }, (_, i) => i * 600) };
    conn.query('CREATE TABLE shapes (id INTEGER, ms DOUBLE, us DOUBLE, s600 DOUBLE)');
    for (let at = 0; at < R; at += 2000) {
        conn.query(`INSERT INTO shapes VALUES ${Array.from({ length: 2000 }, (_, k) => `(${at + k}, CAST('${columnsOf.ms[at + k]}' AS DOUBLE), CAST('${columnsOf.us[at + k]}' AS DOUBLE), CAST('${columnsOf.s600[at + k]}' AS DOUBLE))`).join(',')}`);
    }
    const shapeVariables = Object.fromEntries(Object.entries(columnsOf).map(([name, data]) => [name, { data }]));
    const shapes = [
        '2 * mod(50*ms, 1) - 1', '2 * mod(10*ms, 1) - 1', '2 * mod(ms/0.02, 1) - 1', '2 * mod(s600/(24*3600), 1) - 1', '2 * mod(250000*us, 1) - 1',
        '2 * (floor(50*ms) - floor(50*ms - 0.5)) - 1', '3 * (2 * (floor(50*ms) - floor(50*ms - 0.25)) - 1)', '2 * (floor(s600/(24*3600)) - floor(s600/(24*3600) - 0.33)) - 1',
        '1 - 4 * abs(mod(50*ms + 0.25, 1) - 0.5)', 'step(ms - 0.58)', 'step(us - 0.000005)', 'step(us - 0.000019)', 'step(s600 - 6*3600)',
        'max(us - 0.000005, 0)/0.001', 'floor(ms / 0.001)', 'mod(floor(ms / 0.001), 2)', 'mod(2*pi*50*ms, 2*pi)', 'floor(us / 0.000001)', 'mod(us, 0.00002)',
    ];
    let hairs = 0;
    for (const formula of shapes) {
        const expected = compileFormula(formula, shapeVariables, () => 'series').run(columnsOf, {}, R);
        const sql = formulaToSql(formula, shapeVariables, name => ({ sql: `"${name}"` }), {});
        const vector = conn.query(`SELECT ${sql} AS v FROM shapes ORDER BY id`).getChildAt(0);
        for (let i = 0; i < R; i++) {
            const got = vector.get(i);
            if (!Object.is(got === null ? NaN : got, expected[i])) assert.fail(`${formula} row ${i}: ${got} in SQL, ${expected[i]} in memory`);
        }
        checked++;
    }
    // The rows this is about are there: samples whose cycle count is not the
    // whole number it stands for.
    for (let i = 0; i < R; i++) if (i % 20 === 0 && 50 * columnsOf.ms[i] !== i / 20) hairs++;
    assert.ok(hairs > 10, `the table has rows a hair off a whole cycle (${hairs})`);
    const saw = compileFormula('2 * mod(50*ms, 1) - 1', shapeVariables, () => 'series').run(columnsOf, {}, R);
    for (let i = 0; i < R; i += 20) assert.equal(saw[i], -1, `the sawtooth starts a tooth at row ${i}`);
    console.log(`formula SQL: ${shapes.length} shapes on sampled time agree bit for bit over ${R} rows, ${hairs} of them a hair off a whole cycle`);
}

// ── diff() and cumsum(): the previous rows, as window columns ───────────────
// Bit for bit: a difference is one subtraction, and the running sum adds in
// row order as compile.js does. NaN poisons a running sum from there on in
// JavaScript; SUM() would skip it.
const neighbours = [
    'diff(a)', 'cumsum(a)', 'a + diff(b)', 'diff(diff(a))', 'cumsum(diff(a) * b)', 'diff(cumsum(b))',
    'diff(p)', 'diff(3)', 'diff(p / z)', 'cumsum(p)', 'cumsum(z - 1)', 'diff(a) / diff(b)', 'max(diff(a), cumsum(c))',
    'cumsum(a + b) - diff(c)', '1 / diff(a)', 'diff(a * p) + cumsum(q)', 'min(diff(a), diff(a))',
];
for (const formula of neighbours) {
    const out = {};
    formulaToSql(formula, variables, resolve, out);
    // diff of a constant is a zero series and needs no window.
    if (!['diff(p)', 'diff(3)', 'diff(p / z)'].includes(formula)) assert.ok(out.windows.length >= 2, `${formula}: its window columns are handed back`);
    check(formula);
}
{
    // A table of ordinary values, long enough for many chunks: the running
    // sum over 50 000 rows must be the very same doubles.
    const R = 50000;
    let s2 = 99;
    const rnd = () => ((s2 = (s2 * 1103515245 + 12345) % 2147483648) / 2147483648);
    const x = Float64Array.from({ length: R }, () => (rnd() - 0.3) * 10 ** Math.floor(rnd() * 12 - 4));
    conn.query('CREATE TABLE big (id INTEGER, x DOUBLE)');
    for (let at = 0; at < R; at += 5000) {
        conn.query(`INSERT INTO big VALUES ${Array.from({ length: 5000 }, (_, k) => `(${at + k}, CAST('${x[at + k]}' AS DOUBLE))`).join(',')}`);
    }
    const bigVariables = { x: { data: x } };
    for (const formula of ['cumsum(x)', 'diff(x)', 'cumsum(diff(x) * 2)', 'diff(cumsum(x))']) {
        const expected = compileFormula(formula, bigVariables, () => 'series').run({ x }, {}, R);
        const out = {};
        const sql = formulaToSql(formula, bigVariables, () => ({ sql: '"x"' }), out);
        const vector = conn.query(`SELECT ${sql} AS v FROM ${windowedFromSql('big', 'TRUE', out.windows)} ORDER BY id`).getChildAt(0);
        for (let i = 0; i < R; i++) {
            const got = vector.get(i);
            if (!Object.is(got === null ? NaN : got, expected[i])) assert.fail(`${formula} row ${i}: ${got} vs ${expected[i]}`);
        }
    }
    // Nothing is sorted or held: every window streams.
    const out = {};
    const sql = formulaToSql('cumsum(diff(x))', bigVariables, () => ({ sql: '"x"' }), out);
    const plan = conn.query(`EXPLAIN SELECT ${sql} FROM ${windowedFromSql('big', 'TRUE', out.windows)}`)
        .toArray().map(row => Object.values(row.toJSON()).join('\n')).join('\n');
    assert.match(plan, /STREAMING_WINDOW/, 'diff and cumsum are streaming windows');
    assert.doesNotMatch(plan.replace(/STREAMING_WINDOW/g, ''), /WINDOW|ORDER_BY/, 'with no materializing window and no sort');
    // One row: diff has no neighbour and gives 0 (a zero-filled array in
    // compile.js); cumsum is the value itself.
    conn.query(`CREATE TABLE one AS SELECT 0 AS id, CAST('5' AS DOUBLE) AS x`);
    for (const [formula, want] of [['diff(x)', 0], ['cumsum(x)', 5]]) {
        const out = {};
        const sql = formulaToSql(formula, bigVariables, () => ({ sql: '"x"' }), out);
        const got = conn.query(`SELECT ${sql} AS v FROM ${windowedFromSql('one', 'TRUE', out.windows)}`).getChildAt(0).get(0);
        assert.equal(got, want, `${formula} over a single row`);
        assert.equal(compileFormula(formula, { x: { data: [5] } }, () => 'series').run({ x: Float64Array.of(5) }, {}, 1)[0], want,
            `${formula} over a single row, in memory`);
    }
    console.log(`formula SQL: diff and cumsum agree bit for bit, over the corners and 50 000 ordinary rows`);
}
console.log(`  single calls: worst ${maxUlps} ulp${worst ? ` (${worst})` : ''}`);

// ── And random ones ─────────────────────────────────────────────────────────
// A fixed seed, so a failure names a formula that can be run again. Formulas
// are built as trees so every subexpression's text is known.
let seed = 20260926;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = list => list[Math.floor(random() * list.length)];
const EXACT_UNARY = ['sqrt', 'abs', 'sign', 'step', 'square'];
const ALL_UNARY = [...EXACT_UNARY, 'exp', 'log', 'log10', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh'];
const LEAVES = ['a', 'b', 'c', 'p', 'q', 'z', '2', '0.5', '0', '3'];
function randomTree(depth, exactOnly) {
    if (depth <= 0 || random() < 0.2) return { text: pick(LEAVES), children: [] };
    const r = random();
    const child = () => randomTree(depth - 1, exactOnly);
    if (r < 0.35) {
        const op = pick(exactOnly ? ['+', '-', '*', '/'] : ['+', '-', '*', '/', '^']);
        const [x, y] = [child(), child()];
        return { text: `(${x.text} ${op} ${y.text})`, children: [x, y], shape: (u, v) => `(${u} ${op} ${v})` };
    }
    if (r < 0.75) {
        const fn = pick(exactOnly ? EXACT_UNARY : ALL_UNARY);
        const x = child();
        return { text: `${fn}(${x.text})`, children: [x], shape: u => `${fn}(${u})` };
    }
    if (r < 0.85) {
        const fn = pick(['min', 'max']);
        const [x, y] = [child(), child()];
        return { text: `${fn}(${x.text}, ${y.text})`, children: [x, y], shape: (u, v) => `${fn}(${u}, ${v})` };
    }
    if (r < 0.92 && !exactOnly) {
        const degree = pick(['2', '3', '-3', '0.5', 'b', 'c']);
        const x = child();
        if (degree === 'b' || degree === 'c') {
            // A degree that is a variable is an operand of its own.
            const g = { text: degree, children: [] };
            return { text: `root(${x.text}, ${degree})`, children: [x, g], shape: (u, v) => `root(${u}, ${v})` };
        }
        return { text: `root(${x.text}, ${degree})`, children: [x], shape: u => `root(${u}, ${degree})` };
    }
    const x = child();
    return { text: `-${x.text}`, children: [x], shape: u => `-${u}` };
}

// 1) Exact operations only, end to end: bit for bit, zero signs included.
const RANDOM_EXACT = 400;
for (let i = 0; i < RANDOM_EXACT; i++) check(randomTree(5, true).text);
console.log(`formula SQL: ${RANDOM_EXACT} random formulas of exact operations agree bit for bit`);

// 2) Every operation, one at a time. Composed end to end, ill-conditioned
// steps amplify the libraries' last-bit differences without bound — sin of a
// power near 1e15 is a different number for a 1-ulp change in the power. So
// each node of a random formula is checked on its own: its operands are the
// values DuckDB computed for its children, fed to compile.js and to the
// translation of that single operation alike.
const readColumn = (sql) => {
    const vector = conn.query(`SELECT ${sql} AS v FROM t ORDER BY id`).getChildAt(0);  // no windows here
    return Float64Array.from({ length: N }, (_, i) => { const v = vector.get(i); return v === null ? NaN : Number(v); });
};
let operations = 0;
// root() snaps any result within 1e-12 (relative) of an integer to it. Past
// |r| = 5e11 that window is wider than 0.5, so everything snaps, and a result
// sitting on a half — where the two libraries' pow() can land 1 ulp apart —
// rounds to one integer or its neighbour. That is the rounding's own
// discontinuity, not the translation; it is allowed there only, and counted.
let rootRoundingFlips = 0;
function checkNodes(tree) {
    for (const child of tree.children) checkNodes(child);
    if (!tree.children.length) return;
    const operands = tree.children.map(child => readColumn(formulaToSql(child.text, variables, resolve)));
    const names = ['x', 'y'].slice(0, operands.length);
    conn.query('DROP TABLE IF EXISTS operands');
    conn.query(`CREATE TABLE operands AS SELECT * FROM (VALUES ${Array.from({ length: N }, (_, i) =>
        `(${i}, ${operands.map(column => sqlValue(Number.isNaN(column[i]) ? null : column[i])).join(', ')})`).join(',\n')}) AS v(id, ${names.join(', ')})`);
    const formula = tree.shape(...names);
    const opVariables = Object.fromEntries(names.map((name, k) => [name, { data: operands[k] }]));
    const expected = compileFormula(formula, opVariables, () => 'series').run(Object.fromEntries(names.map((name, k) => [name, operands[k]])), {}, N);
    const vector = conn.query(`SELECT ${formulaToSql(formula, opVariables, name => ({ sql: `"${name}"` }))} AS v FROM operands ORDER BY id`).getChildAt(0);
    const exact = EXACT_ONLY.test(formula);
    for (let i = 0; i < N; i++) {
        const got = vector.get(i);
        const actual = got === null ? NaN : Number(got);
        const want = expected[i];
        const where = `${formula} in ${tree.text} with x=${operands[0][i]}${operands[1] ? `, y=${operands[1][i]}` : ''}`;
        if (Number.isNaN(want) || Number.isNaN(actual)) { assert.ok(Number.isNaN(want) && Number.isNaN(actual), `${where}: expected ${want}, got ${actual}`); continue; }
        if (want === 0 || actual === 0) { assert.ok(Object.is(actual, want), `${where}: expected ${Object.is(want, -0) ? '-0' : want}, got ${Object.is(actual, -0) ? '-0' : actual}`); continue; }
        if (actual === want) continue;
        assert.ok(!exact && Number.isFinite(want) && Number.isFinite(actual) && Math.sign(want) === Math.sign(actual), `${where}: expected ${want}, got ${actual}`);
        if (formula.startsWith('root(') && Math.abs(want) * 1e-12 > 0.5
            && Number.isInteger(want) && Number.isInteger(actual) && Math.abs(want - actual) === 1) {
            rootRoundingFlips++;
            continue;
        }
        const distance = ulps(actual, want);
        if (distance > maxUlps) { maxUlps = distance; worst = `${where}: ${want} vs ${actual}`; }
        assert.ok(distance <= 2, `${where}: ${want} vs ${actual} (${distance} ulps)`);
    }
    operations++;
}
const RANDOM_TREES = 150;
for (let i = 0; i < RANDOM_TREES; i++) {
    const tree = randomTree(4, false);
    // And the whole formula must at least run: no error, whatever the values.
    readColumn(formulaToSql(tree.text, variables, resolve));
    checkNodes(tree);
}
console.log(`formula SQL: ${RANDOM_TREES} random formulas run, and each of their ${operations} operations agrees on its own`);
console.log(`  worst difference of a single operation: ${maxUlps} ulp${worst ? ` (${worst})` : ''}`);
console.log(`  root() results past 5e11 rounded to a neighbouring integer: ${rootRoundingFlips}`);

// ── A chain of formulas, each built on the one before ───────────────────────
//
// On a lazy file a derived variable resolves to the SQL of what it reads, so a
// formula built on another carries the whole SQL of the one below it — and two
// mentions of it used to write that SQL twice. Measured on this very chain:
// 183, 379, 997, 2149 … 11 049 characters, and the eleventh step refused for
// length, which left it and everything above it on the overview of the file.
//
// A long name mentioned more than once is read from a column of the FROM now
// (REPEAT_INLINE_LIMIT in src/expr/sql.js), which takes this chain from eight
// steps to thirty-five — measured, counting the text of the columns — and that
// must not move a single value: each step here is computed in memory from the step
// before it, and in SQL from the SQL before it, with its columns carried along,
// and the two are compared row by row. Every operation in the chain is of the
// exact family (+ − × ÷, sqrt, abs, min), so they must agree bit for bit.
{
    const chainVariables = {
        a: { data: columns.a }, b: { data: columns.b }, c: { data: columns.c },
    };
    const chainSql = new Map([
        ['a', { sql: '"a"', windows: [] }],
        ['b', { sql: '"b"', windows: [] }],
        ['c', { sql: '"c"', windows: [] }],
    ]);
    const chainResolve = name => chainSql.get(name) || null;
    // What somebody writes while exploring: the previous result and a little
    // arithmetic — the third shape mentions it twice, which is the case that
    // doubled the text.
    const shapes = [
        previous => `(${previous} + a) / 2`,
        previous => `${previous} * b - c`,
        previous => `sqrt(abs(${previous})) + ${previous} / 3`,
        previous => `${previous} - min(${previous}, b)`,
    ];
    const STEPS = 16;
    let previous = 'a';
    let last = null;
    for (let step = 1; step <= STEPS; step++) {
        const name = `d${step}`;
        const formula = shapes[(step - 1) % shapes.length](previous);
        const values = compileFormula(formula, chainVariables, () => 'series')
            .run(Object.fromEntries(Object.entries(chainVariables).map(([key, variable]) => [key, variable.data])), {}, N);
        const out = {};
        const sql = formulaToSql(formula, chainVariables, chainResolve, out);
        const windows = out.windows || [];
        chainVariables[name] = { data: values };
        chainSql.set(name, { sql, windows });
        last = { step, name, formula, sql, windows, values };
        previous = name;
    }

    // The loop above is the guard: with the long name written out at every
    // mention this chain refused at step 8, so sixteen steps would not have
    // translated at all. The length is the other half — about 8 500 characters
    // over four columns of the FROM, against the 20 000 the translator refuses.
    const total = last.windows.reduce((sum, window) => sum + window.sql.length, last.sql.length);
    assert.ok(total < 12000,
        `a chain of ${STEPS} formulas is ${total} characters of SQL, which is the doubling back`);

    const result = conn
        .query(`SELECT ${last.sql} AS v FROM ${windowedFromSql('t', 'TRUE', last.windows)} ORDER BY id`)
        .getChildAt(0);
    for (let i = 0; i < N; i++) {
        const got = result.get(i);
        const actual = got === null ? NaN : Number(got);
        const want = last.values[i];
        if (Number.isNaN(want) || Number.isNaN(actual)) {
            assert.ok(Number.isNaN(want) && Number.isNaN(actual),
                `the chain at a=${pairs[i][0]}, b=${pairs[i][1]}: expected ${want}, got ${actual}`);
            continue;
        }
        assert.ok(Object.is(actual, want),
            `the chain at a=${pairs[i][0]}, b=${pairs[i][1]}: expected ${Object.is(want, -0) ? '-0' : want}, got ${Object.is(actual, -0) ? '-0' : actual}`);
    }
    console.log(`formula SQL: a chain of ${STEPS} formulas on one another is ${total} characters over ${last.windows.length} column(s) of the FROM, and agrees exactly, row by row`);
}

// ── What has no SQL form says so ────────────────────────────────────────────
assert.throws(() => formulaToSql('a + b', variables, name => (name === 'b' ? null : resolve(name))), FormulaNotTranslatable,
    'a formula over a variable with no SQL form is not translated');
console.log(`formula SQL: ${checked} formulas checked over ${N} rows each; untranslatable ones refused`);
