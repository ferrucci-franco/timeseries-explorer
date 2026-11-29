// rand() and randn() of the formula engine: reproducible, position-based and
// statistically sound.
//
//   node scripts/test-noise.mjs
//
// · The first values of a few seeds are pinned: the generator can never change
//   without this test saying so (a saved view would otherwise come back with
//   another noise).
// · Sample i depends on (seed, stream, i) only: computed whole, in chunks at
//   any offset, or one sample at a time, the doubles are the same.
// · Statistics over a million samples: range, mean and variance of rand() and
//   its distribution over 100 bins; mean, variance, skewness, kurtosis, tail
//   fractions and the Kolmogorov–Smirnov distance of randn(); no correlation
//   between lags, between streams, between seeds, or with the index.
// · The grammar: rand(), rand(7), the errors, two calls being two streams, an
//   explicit seed being the same series anywhere, diff() and cumsum() of a
//   noise, a formula of nothing but a noise being a series.
// · The SQL form on the DuckDB-WASM engine the app ships gives the same
//   doubles as the compiled formula.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { clearFormulaCache, compileFormula, getCompiledFormula } from '../src/expr/compile.js';
import { formulaToSql, FormulaNotTranslatable } from '../src/expr/sql.js';
import { quoteIdent, rowIndexWindow, windowedFromSql } from '../src/data/lazy-tool-sql.js';
import { isNoiseSeed, mix32, newNoiseSeed, noiseKeys, noiseSeries, randAt, randnAt, rowHash } from '../src/expr/noise.js';
import { DERIVED_FUNCTIONS } from '../src/app/constants.js';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const equal = (a, b, message) => { assert.equal(a, b, message); checks++; };
const bitwise = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: row ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
    checks++;
};

// ── Pinned values ───────────────────────────────────────────────────────────
// Do not edit these to make the test pass: a change here changes the noise of
// every saved view, project and generated dataset.
const PINNED = {
    'rand:0:0': [0.9913457655900666, 0.7849120268671238, 0.9224418275096097, 0.7866052407889552, 0.7209368303789759, 0.7812131753880023],
    'rand:1:0': [0.25707376044482033, 0.23336348480313773, 0.8549012169126983, 0.16912385649811834, 0.7025764067060706, 0.7746660251635767],
    'rand:1:1': [0.8668061576122579, 0.49341127274635166, 0.14464895954405121, 0.28407357130929745, 0.5873909929029247, 0.9016443922409176],
    'rand:4294967295:0': [0.3143928190251799, 0.4980290460393, 0.8412842166626809, 0.6720554729895605, 0.9254416992698923, 0.0037033004956308346],
    'rand:9007199254740991:3': [0.7927901892467288, 0.027113703443694237, 0.7310951948460036, 0.8456662849110782, 0.869813388074573, 0.27441993296856604],
    'randn:0:0': [-1.8979664900640725, 0.8308050273979383, -0.614402986182755, 1.9940364617763229, 0.8863628497155212, 1.1071564988176483],
    'randn:1:0': [0.6365994855451881, 0.5377073187568296, -0.023527993331561612, -0.474373554122057, 1.1311915461451467, 0.3379571062084123],
    'randn:1:1': [-0.35131604338314837, -0.010877922130112752, -0.4959346529778247, -0.6361514103233923, -0.32048286997665304, -0.9007241453806233],
    'randn:4294967295:0': [0.16652032013445556, -0.19718419076498553, 0.9901564674001704, 0.07039828684582725, -1.4924474143099704, 1.7872344095321426],
    'randn:9007199254740991:3': [0.13570253900957593, 0.4155776253401235, 1.4679360395035064, -0.41597804162790064, 0.35891022621121804, 0.2500340264651209],
};
for (const [key, expected] of Object.entries(PINNED)) {
    const [name, seed, stream] = key.split(':');
    const got = Array.from(noiseSeries(name, Number(seed), Number(stream), expected.length));
    assert.deepEqual(got, expected, `${key}: the first values are the pinned ones`);
    checks++;
}
if (process.argv.includes('--print-pinned')) {
    for (const key of ['rand:0:0', 'rand:1:0', 'rand:1:1', 'rand:4294967295:0', 'rand:9007199254740991:3',
        'randn:0:0', 'randn:1:0', 'randn:1:1', 'randn:4294967295:0', 'randn:9007199254740991:3']) {
        const [name, seed, stream] = key.split(':');
        console.log(`    '${key}': [${Array.from(noiseSeries(name, Number(seed), Number(stream), 6)).join(', ')}],`);
    }
}
equal(mix32(0), 0, 'the hash of zero');
equal(mix32(1), 1753845952, 'the hash is lowbias32');
equal(rowHash(4294967296 + 5), rowHash(5), 'the index is taken modulo 2^32');

// ── Position-based ──────────────────────────────────────────────────────────
{
    const N = 5000;
    for (const name of ['rand', 'randn']) {
        const whole = noiseSeries(name, 77, 2, N);
        const parts = new Float64Array(N);
        for (let at = 0; at < N;) {
            const length = Math.min(N - at, 1 + ((at * 7) % 613));
            parts.set(noiseSeries(name, 77, 2, length, at), at);
            at += length;
        }
        bitwise(parts, whole, `${name}: in chunks`);
        const keys = noiseKeys(name, 77, 2);
        const single = Float64Array.from({ length: N }, (_, j) => {
            const i = N - 1 - j;
            return name === 'rand' ? randAt(rowHash(i), keys[0], keys[1]) : randnAt(rowHash(i), keys[0], keys[1], keys[2]);
        }).reverse();
        bitwise(single, whole, `${name}: one sample at a time, backwards`);
    }
}

// ── Statistics ──────────────────────────────────────────────────────────────
const N = 1_000_000;
const moments = (x) => {
    let mean = 0;
    for (let i = 0; i < x.length; i++) mean += x[i];
    mean /= x.length;
    let m2 = 0; let m3 = 0; let m4 = 0; let min = Infinity; let max = -Infinity;
    for (let i = 0; i < x.length; i++) {
        const d = x[i] - mean;
        m2 += d * d; m3 += d * d * d; m4 += d * d * d * d;
        if (x[i] < min) min = x[i];
        if (x[i] > max) max = x[i];
    }
    m2 /= x.length; m3 /= x.length; m4 /= x.length;
    return { mean, variance: m2, skewness: m3 / m2 ** 1.5, kurtosis: m4 / (m2 * m2) - 3, min, max };
};
const correlation = (a, b, lag = 0) => {
    const n = a.length - lag;
    let sa = 0; let sb = 0;
    for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i + lag]; }
    sa /= n; sb /= n;
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < n; i++) {
        const x = a[i] - sa; const y = b[i + lag] - sb;
        ab += x * y; aa += x * x; bb += y * y;
    }
    return ab / Math.sqrt(aa * bb);
};
// A correlation of independent series of N samples is about 1/√N = 0.001; four
// of those is a bound a correct generator passes for every seed tried.
const R_LIMIT = 4 / Math.sqrt(N);
const index = Float64Array.from({ length: N }, (_, i) => i);
// Φ, by the complementary error function (Numerical Recipes' erfc, 1.2e-7).
const phi = (z) => {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.5 * x);
    const erfc = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
        + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
        + t * (-0.82215223 + t * 0.17087277)))))))));
    return z >= 0 ? 1 - erfc / 2 : erfc / 2;
};

for (const seed of [0, 1, 20260101, 4294967295]) {
    const u = noiseSeries('rand', seed, 0, N);
    const mu = moments(u);
    ok(mu.min >= 0 && mu.max < 1, `rand, seed ${seed}: in [0, 1)`);
    ok(Math.abs(mu.mean - 0.5) < 4 * Math.sqrt(1 / 12 / N), `rand, seed ${seed}: mean ${mu.mean}`);
    ok(Math.abs(mu.variance - 1 / 12) < 4 * Math.sqrt(1 / 180 / N), `rand, seed ${seed}: variance ${mu.variance}`);
    // 100 bins: chi-square with 99 degrees of freedom, 99 ± 14; 160 is p ≈ 1e-4.
    const bins = new Float64Array(100);
    for (let i = 0; i < N; i++) bins[Math.floor(u[i] * 100)]++;
    let chi = 0;
    for (const count of bins) chi += (count - N / 100) ** 2 / (N / 100);
    ok(chi < 160, `rand, seed ${seed}: chi-square over 100 bins is ${chi.toFixed(1)}`);
    for (const lag of [1, 2, 3, 7, 64, 1024]) {
        const r = correlation(u, u, lag);
        ok(Math.abs(r) < R_LIMIT, `rand, seed ${seed}: autocorrelation at lag ${lag} is ${r}`);
    }
    ok(Math.abs(correlation(u, index)) < R_LIMIT, `rand, seed ${seed}: no trend with the index`);

    const z = noiseSeries('randn', seed, 0, N);
    const mz = moments(z);
    ok(Math.abs(mz.mean) < 4 / Math.sqrt(N), `randn, seed ${seed}: mean ${mz.mean}`);
    ok(Math.abs(mz.variance - 1) < 4 * Math.sqrt(2 / N), `randn, seed ${seed}: variance ${mz.variance}`);
    ok(Math.abs(mz.skewness) < 4 * Math.sqrt(6 / N), `randn, seed ${seed}: skewness ${mz.skewness}`);
    ok(Math.abs(mz.kurtosis) < 4 * Math.sqrt(24 / N), `randn, seed ${seed}: excess kurtosis ${mz.kurtosis}`);
    ok(mz.max > 4 && mz.min < -4 && mz.max < 6.77 && mz.min > -6.77, `randn, seed ${seed}: extremes ${mz.min}, ${mz.max}`);
    // Tail fractions against the normal's, within four standard errors.
    for (const [limit, p] of [[1, 0.31731050786], [2, 0.04550026390], [3, 0.00269979606], [4, 0.0000633425]]) {
        let beyond = 0;
        for (let i = 0; i < N; i++) if (Math.abs(z[i]) > limit) beyond++;
        ok(Math.abs(beyond / N - p) < 4 * Math.sqrt(p * (1 - p) / N), `randn, seed ${seed}: ${beyond / N} of the samples beyond ${limit}σ (normal: ${p})`);
    }
    // Kolmogorov–Smirnov: D·√N below 1.95 is p > 0.001.
    const sorted = Float64Array.from(z).sort();
    let d = 0;
    for (let i = 0; i < N; i++) {
        const f = phi(sorted[i]);
        d = Math.max(d, Math.abs(f - i / N), Math.abs((i + 1) / N - f));
    }
    ok(d * Math.sqrt(N) < 1.95, `randn, seed ${seed}: Kolmogorov–Smirnov D√N = ${(d * Math.sqrt(N)).toFixed(3)}`);
    for (const lag of [1, 2, 3, 7, 64, 1024]) {
        const r = correlation(z, z, lag);
        ok(Math.abs(r) < R_LIMIT, `randn, seed ${seed}: autocorrelation at lag ${lag} is ${r}`);
    }
    ok(Math.abs(correlation(z, index)) < R_LIMIT, `randn, seed ${seed}: no trend with the index`);
    // The squares too: a noise whose variance drifted or pulsed would pass
    // every test above.
    const z2 = Float64Array.from(z, v => v * v);
    ok(Math.abs(correlation(z2, z2, 1)) < R_LIMIT, `randn, seed ${seed}: the squares are uncorrelated at lag 1`);
    ok(Math.abs(correlation(z2, index)) < R_LIMIT, `randn, seed ${seed}: the variance does not drift`);

    // Streams of one seed, the next seed, and rand against randn.
    for (const [label, other] of [
        ['stream 1', noiseSeries('randn', seed, 1, N)],
        ['stream 2', noiseSeries('randn', seed, 2, N)],
        ['the next seed', noiseSeries('randn', seed + 1, 0, N)],
        ['rand of the same stream', u],
    ]) {
        for (const lag of [0, 1]) {
            const r = correlation(z, other, lag);
            ok(Math.abs(r) < R_LIMIT, `randn, seed ${seed}: correlation with ${label} at lag ${lag} is ${r}`);
        }
    }
    const u1 = noiseSeries('rand', seed, 1, N);
    ok(Math.abs(correlation(u, u1)) < R_LIMIT, `rand, seed ${seed}: streams 0 and 1 are uncorrelated`);
    ok(Math.abs(correlation(u, noiseSeries('rand', seed + 1, 0, N))) < R_LIMIT, `rand, seed ${seed}: seeds ${seed} and ${seed + 1} are uncorrelated`);
}

// ── The grammar ─────────────────────────────────────────────────────────────
ok(DERIVED_FUNCTIONS.some(fn => fn.name === 'rand') && DERIVED_FUNCTIONS.some(fn => fn.name === 'randn'), 'rand and randn are functions of the engine');
ok(isNoiseSeed(0) && isNoiseSeed(2 ** 53 - 1) && !isNoiseSeed(-1) && !isNoiseSeed(1.5) && !isNoiseSeed(NaN), 'what a seed is');
ok(isNoiseSeed(newNoiseSeed()) && newNoiseSeed() < 2 ** 32, 'a new seed is 32 bits');

const ROWS = 4000;
const columns = { time: Float64Array.from({ length: ROWS }, (_, i) => i * 0.001), x: Float64Array.from({ length: ROWS }, (_, i) => Math.sin(i / 50)) };
const variables = { time: { data: columns.time }, x: { data: columns.x }, k: { kind: 'parameter', data: [3] } };
const classify = name => (name === 'k' ? 'scalar' : 'series');
const run = (formula, options) => {
    clearFormulaCache();
    const compiled = getCompiledFormula(formula, variables, classify);
    return compiled.run(columns, { k: 3 }, ROWS, options);
};
bitwise(run('rand()', { seed: 5 }), noiseSeries('rand', 5, 0, ROWS), 'rand() is stream 0 of the seed');
bitwise(run('randn()', { seed: 5 }), noiseSeries('randn', 5, 0, ROWS), 'randn() is stream 0 of the seed');
bitwise(run('RANDN()', { seed: 5 }), noiseSeries('randn', 5, 0, ROWS), 'the name is not case-sensitive');
bitwise(run('noise()', { seed: 5 }), noiseSeries('randn', 5, 0, ROWS), 'noise() is randn()');
bitwise(run('random()', { seed: 5 }), noiseSeries('rand', 5, 0, ROWS), 'random() is rand()');
bitwise(run('rand()'), noiseSeries('rand', 0, 0, ROWS), 'no seed given is seed 0');
{
    // Two calls: two streams, in the order written — whatever sits around them.
    const a = noiseSeries('randn', 9, 0, ROWS);
    const b = noiseSeries('randn', 9, 1, ROWS);
    const r = noiseSeries('rand', 9, 2, ROWS);
    bitwise(run('randn() - randn()', { seed: 9 }), a.map((v, i) => v - b[i]), 'two calls are independent streams');
    bitwise(run('x + k * randn() + sin(time) * randn() + rand()', { seed: 9 }),
        a.map((v, i) => columns.x[i] + 3 * v + Math.sin(columns.time[i]) * b[i] + r[i]), 'streams are numbered in the order written');
    ok(Math.abs(correlation(a, b)) < 0.08, 'and are uncorrelated');
    // An explicit seed: the same series anywhere, and not a stream of the variable's seed.
    const e = run('rand(7)', { seed: 9 });
    bitwise(run('0 * randn() + rand(7)', { seed: 1234 }), e, 'rand(7) is the same series in any formula, with any seed');
    bitwise(run('rand(7) - rand(7)'), new Float64Array(ROWS), 'rand(7) twice is one series');
    ok(run('rand(7)').some((v, i) => v !== run('rand(8)')[i]), 'another seed, another series');
    ok(run('rand(7)').some((v, i) => v !== noiseSeries('rand', 7, 0, ROWS)[i]), 'an explicit seed is not the variable seed of the same number');
    bitwise(run('randn() + rand(7)', { seed: 9 }), a.map((v, i) => v + e[i]), 'an explicit call does not take a stream number');
    equal(getCompiledFormula('rand(7) + x', variables, classify).usesSeed, false, 'a formula of explicit seeds needs no seed');
    equal(getCompiledFormula('rand() + x', variables, classify).usesSeed, true, 'one with rand() does');
    equal(getCompiledFormula('x + 1', variables, classify).noises, 0, 'and one without noise has none');
}
{
    // Neighbour operations over a noise, and a part of the rows at an offset.
    const z = noiseSeries('randn', 3, 0, ROWS);
    const walk = new Float64Array(ROWS);
    let acc = 0;
    for (let i = 0; i < ROWS; i++) { acc += z[i]; walk[i] = acc; }
    bitwise(run('cumsum(randn())', { seed: 3 }), walk, 'a random walk is cumsum(randn())');
    const d = run('diff(randn())', { seed: 3 });
    ok(d[0] === z[1] - z[0] && d[10] === z[10] - z[9], 'diff() of a noise');
    const part = getCompiledFormula('2 * randn() + rand()', variables, classify).run({}, {}, 100, { seed: 3, offset: 1500 });
    const whole = run('2 * randn() + rand()', { seed: 3 });
    bitwise(part, whole.slice(1500, 1600), 'a part of the rows, at its offset, is that part of the whole');
}
for (const [formula, pattern] of [
    ['rand(1, 2)', /takes no argument, or one/],
    ['randn(x)', /must be a whole number/],
    ['rand(1.5)', /must be a whole number/],
    ['rand(-1)', /must be a whole number/],
    ['randn(k)', /must be a whole number/],
    ['rand', /Unknown variable "rand"/],
]) {
    assert.throws(() => compileFormula(formula, variables, classify), pattern, formula);
    checks++;
}
// A file's own column called rand is still a variable; rand() is the function.
{
    const own = { ...variables, rand: { data: columns.x } };
    const compiled = compileFormula('rand + rand()', own, () => 'series');
    bitwise(compiled.run({ rand: columns.x }, {}, ROWS, { seed: 5 }), noiseSeries('rand', 5, 0, ROWS).map((v, i) => columns.x[i] + v), 'a column named rand and rand() together');
}

// ── The SQL form ────────────────────────────────────────────────────────────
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
const SQL_ROWS = 200_000;
conn.query(`CREATE TABLE t AS SELECT range AS id, sin(range / 50.0) AS x, (range * 0.001)::DOUBLE AS time FROM range(${SQL_ROWS})`);
const sqlColumns = {
    x: Float64Array.from(conn.query('SELECT x FROM t ORDER BY id').getChildAt(0).toArray()),
    time: Float64Array.from(conn.query('SELECT time FROM t ORDER BY id').getChildAt(0).toArray()),
};
const sqlVariables = { x: { data: sqlColumns.x }, time: { data: sqlColumns.time }, k: { kind: 'parameter', data: [3] } };
const resolve = name => (name === 'k' ? { scalar: 3 } : { sql: `"${name}"` });
const row = () => {
    const window = rowIndexWindow();
    return { sql: quoteIdent(window.column), windows: [window] };
};
let longest = 0;
for (const [formula, seed] of [
    ['rand()', 0],
    ['randn()', 0],
    ['randn()', 4294967295],
    ['rand()', 9007199254740991],
    ['rand(7)', 1],
    ['randn(123456789012)', 1],
    ['x + 0.2 * randn()', 42],
    ['1.5 * sin(2*pi*50*time) + 0.2 * randn() + k * rand()', 42],
    ['randn() - randn() + rand() * rand(3)', 8],
    ['cumsum(randn())', 8],
    ['diff(rand()) + cumsum(0.1 * randn())', 8],
    ['sqrt(abs(randn())) + max(rand(), 0.5)', 8],
]) {
    const expected = compileFormula(formula, sqlVariables, classify).run(sqlColumns, { k: 3 }, SQL_ROWS, { seed });
    const out = {};
    const sql = formulaToSql(formula, sqlVariables, resolve, out, { seed, row });
    longest = Math.max(longest, out.windows.reduce((total, window) => total + window.sql.length, sql.length));
    assert.ok(!/\btry\(/.test(sql), `${formula}: the SQL must not rely on try()`);
    const got = conn.query(`SELECT ${sql} AS v FROM ${windowedFromSql('t', 'TRUE', out.windows)} ORDER BY id`).getChildAt(0).toArray();
    if (/sin\(/.test(formula)) {
        // sin() is the engine's own, and V8 and DuckDB differ in its last
        // place (scripts/test-formula-sql.mjs); the noise in it is exact.
        for (let i = 0; i < SQL_ROWS; i++) {
            if (Math.abs(got[i] - expected[i]) > 1e-12) assert.fail(`SQL, ${formula}: row ${i} is ${got[i]}, expected ${expected[i]}`);
        }
        checks++;
    } else {
        bitwise(got, expected, `SQL, ${formula}, seed ${seed}`);
    }
}
assert.throws(() => formulaToSql('rand()', sqlVariables, resolve, {}, { seed: 1 }), FormulaNotTranslatable, 'no row number, no SQL form');
checks++;
// Six noises in one formula still fit in the SQL the translator accepts.
formulaToSql('randn() + randn() + randn() + rand() + rand() + rand()', sqlVariables, resolve, {}, { seed: 1, row });
checks++;

console.log(`noise: ${checks} checks passed (rand and randn over ${N} samples for 4 seeds; SQL form bit-exact over ${SQL_ROWS} rows, ${longest} characters at most)`);
process.exit(0);
