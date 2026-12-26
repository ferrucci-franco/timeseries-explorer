// The derivative of a state variable in the state animation
// (src/utils/state-derivative.js): which signal of a file is it, and where
// each derivative comes from.
//
//   node scripts/test-state-derivative.mjs
//
//   · the numerical derivative is the Data tools' centered derivative;
//   · the signal found is the derivative and no other: within the tolerance,
//     on enough rows, the closest of two; a scaled or shifted copy is not it;
//   · holes, a constant variable and a file with no other signal find none;
//   · the candidates of a file: signals of numbers, one value per sample;
//   · the order: what the user chose, the signal the file names (Modelica's
//     der(x)), the signal found, the computed derivative — and what is still
//     to be looked for;
//   · the animation reads it (state-methods.js) and nothing says "not found".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {
    DERIVATIVE_MATCH_COVERAGE,
    DERIVATIVE_MATCH_TOLERANCE,
    derivativeCandidates,
    derivativeMatch,
    derivativeMatchError,
    derivativeMatchSums,
    derivativeTimeContext,
    isAutomaticSource,
    isComputedSource,
    numericalDerivative,
    resolveStateDerivatives,
} = await import(new URL('../src/utils/state-derivative.js', import.meta.url));
const { computeDerivative } = await import(new URL('../src/compute/kernels/derivative.js', import.meta.url));
const { derivativeMatchRows, stateDerivativeRows } = await import(new URL('../src/compute/analysis/state-derivative.js', import.meta.url));

// ── A mass, a spring and a damper ──────────────────────────────────────────
const N = 2001;
const DT = 0.005;
const t = new Float64Array(N);
const x = new Float64Array(N);
const v = new Float64Array(N);
const a = new Float64Array(N);
{
    let xs = 0.05, vs = 0;
    for (let i = 0; i < N; i++) {
        t[i] = i * DT;
        const force = t[i] < 1 ? 0 : 2;
        x[i] = xs; v[i] = vs; a[i] = force - 0.4 * vs - 25 * xs;
        for (let s = 0; s < 20; s++) {
            const acc = force - 0.4 * vs - 25 * xs;
            vs += acc * DT / 20;
            xs += vs * DT / 20;
        }
    }
}
const time = { values: t, kind: 'numeric' };
const dx = numericalDerivative(x, time);
assert.deepEqual(Array.from(dx), Array.from(computeDerivative(x, time, { method: 'centered' }).values), 'the Data tools\' centered derivative');
assert.deepEqual(Array.from(stateDerivativeRows({ values: x, time: t, kind: 'numeric' })), Array.from(dx), 'the worker\'s function is the same');
assert.deepEqual(Array.from(stateDerivativeRows({ values: x })), Array.from(numericalDerivative(x, null)), 'without a time axis the samples are counted');

const scaled = v.map(value => value * 1.2);
const shifted = v.map(value => value + 0.5);
const noisy = v.map((value, i) => value * (1 + 0.004 * Math.sin(i * 12.9898)));
const names = ['a', 'scaled', 'shifted', 'noisy', 'v'];
const { rows, sums } = derivativeMatchSums(dx, [a, scaled, shifted, noisy, v]);
assert.equal(rows, N, 'the derivative exists on every row');
const errors = Object.fromEntries(names.map((name, i) => [name, derivativeMatchError(sums[i], rows)]));
assert.ok(errors.v < 0.005, `v is the derivative of x (${errors.v})`);
assert.ok(errors.noisy < DERIVATIVE_MATCH_TOLERANCE && errors.noisy > errors.v, 'a close copy is within the tolerance, further than v');
assert.ok(errors.scaled > DERIVATIVE_MATCH_TOLERANCE, 'a signal 20 % larger is not the derivative');
assert.ok(errors.shifted > DERIVATIVE_MATCH_TOLERANCE, 'nor one with an offset');
assert.ok(errors.a > 1, 'nor the acceleration');
assert.deepEqual(derivativeMatch(names, sums, rows)?.name, 'v', 'the closest is found');
assert.equal(derivativeMatch(['a', 'scaled', 'shifted'], sums.slice(0, 3), rows), null, 'none within the tolerance: none found');
// Two as close: the first in the file's order.
assert.equal(derivativeMatch(['v', 'copy'], derivativeMatchSums(dx, [v, v]).sums, rows).name, 'v');
// The acceleration is the derivative of v, with a step in the force.
{
    const dv = numericalDerivative(v, time);
    const found = derivativeMatchSums(dv, [x, a]);
    assert.equal(derivativeMatch(['x', 'a'], found.sums, found.rows)?.name, 'a');
}
// The worker's function, for several state variables at once.
{
    const [ofX, ofV] = derivativeMatchRows({ states: [x, v], candidates: [v, a], time: t, kind: 'numeric' });
    assert.deepEqual(ofX, derivativeMatchSums(dx, [v, a]));
    assert.equal(derivativeMatch(['v', 'a'], ofX.sums, ofX.rows).name, 'v');
    assert.equal(derivativeMatch(['v', 'a'], ofV.sums, ofV.rows).name, 'a');
}

// A signal with too few values is not the derivative, however close there.
{
    const sparse = v.map((value, i) => (i % 5 === 0 ? value : NaN));
    const found = derivativeMatchSums(dx, [sparse]);
    assert.equal(found.sums[0].n, Math.ceil(N / 5));
    assert.equal(derivativeMatchError(found.sums[0], found.rows), null);
    // …and one with a few holes still is.
    const holed = v.map((value, i) => (i % 40 === 0 ? NaN : value));
    const withHoles = derivativeMatchSums(dx, [holed]);
    assert.ok(withHoles.sums[0].n >= DERIVATIVE_MATCH_COVERAGE * withHoles.rows);
    assert.equal(derivativeMatch(['holed'], withHoles.sums, withHoles.rows)?.name, 'holed');
}
// Holes in the state variable: its derivative has none there, and v is
// still found on the rows that have one.
{
    const holedX = x.map((value, i) => (i % 97 === 5 ? NaN : value));
    const d = numericalDerivative(holedX, time);
    const found = derivativeMatchSums(d, [v, a]);
    assert.ok(found.rows < N && found.rows > N * 0.9);
    assert.equal(derivativeMatch(['v', 'a'], found.sums, found.rows)?.name, 'v');
}
// A constant has a zero derivative: nothing is "it" (a zero signal included).
{
    const flat = new Float64Array(N).fill(3);
    const found = derivativeMatchSums(numericalDerivative(flat, time), [new Float64Array(N), v]);
    assert.equal(derivativeMatch(['zero', 'v'], found.sums, found.rows), null);
}
assert.equal(derivativeMatch([], [], 0), null);
assert.equal(derivativeMatchError({ n: 2, sumD2: 1, sumE2: 0 }, 2), null, 'three rows at least');
assert.equal(derivativeMatchError({ n: 10, sumD2: Infinity, sumE2: 1 }, 10), null, 'sums out of range match nothing');

// ── The candidates of a file ───────────────────────────────────────────────
const data = {
    metadata: { timeName: 't', timeKind: 'numeric' },
    variables: {
        t: { kind: 'abscissa', data: t },
        x: { kind: 'variable', data: x },
        v: { kind: 'variable', data: v },
        m: { kind: 'parameter', data: [1] },
        label: { kind: 'variable', dataType: 'string', data: new Array(N).fill('a') },
        hidden: { kind: 'variable', plottable: false, data: a },
        short: { kind: 'variable', data: new Float64Array(10) },
        a: { kind: 'variable', data: a },
    },
};
assert.deepEqual(derivativeCandidates(data, 'x'), ['v', 'a'], 'signals of numbers with one value per sample, not the variable nor the time');
assert.deepEqual(derivativeCandidates(data, 'missing'), []);
assert.deepEqual(derivativeTimeContext(data, N), { values: t, kind: 'numeric' });
assert.deepEqual(derivativeTimeContext(data, 10), { values: null, kind: 'numeric' }, 'a time axis of another length is not the signal\'s');
assert.equal(derivativeTimeContext({ metadata: { timeName: 't', timeKind: 'datetime' }, variables: data.variables }, N).kind, 'datetime');
assert.equal(derivativeTimeContext({ metadata: { timeName: 't', timeKind: 'index' }, variables: data.variables }, N).kind, 'index');

// ── Where each derivative comes from ───────────────────────────────────────
const file = new Set(['x', 'v', 'a', 'der(x)', 'w']);
const resolve = (input) => resolveStateDerivatives({
    has: name => file.has(name),
    named: name => (file.has(`der(${name})`) ? `der(${name})` : null),
    matched: () => undefined,
    ...input,
});
// The file names it; nothing is known yet of the other.
assert.deepEqual(resolve({ x: ['x', 'v'] }), { dx: ['der(x)', null], sources: ['der', 'calc'], unknown: ['v'] });
// The search has ended: a signal for v, none for a.
assert.deepEqual(resolve({ x: ['v', 'a'], matched: name => (name === 'v' ? 'a' : null) }),
    { dx: ['a', null], sources: ['match', 'calc'], unknown: [] });
// What the user chose goes first; a chosen signal that is gone does not.
assert.deepEqual(resolve({
    x: ['x', 'v', 'a'],
    choices: { x: { source: 'signal', name: 'w' }, v: { source: 'computed' }, a: { source: 'none' } },
}), { dx: ['w', null, null], sources: ['signal', 'computed', 'none'], unknown: [] });
assert.deepEqual(resolve({ x: ['x'], choices: { x: { source: 'signal', name: 'gone' } } }),
    { dx: ['der(x)'], sources: ['der'], unknown: [] });
// A found signal that is gone since: computed, and not looked for again by
// this call (the search's stamp says when to).
assert.deepEqual(resolve({ x: ['v'], matched: () => 'gone' }), { dx: [null], sources: ['calc'], unknown: [] });
assert.ok(isComputedSource('calc') && isComputedSource('computed') && !isComputedSource('match'));
assert.ok(isAutomaticSource('der') && isAutomaticSource('match') && isAutomaticSource('calc') && !isAutomaticSource('signal'));

// ── The animation reads it ─────────────────────────────────────────────────
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const stateMethods = read('../src/plots/methods/state-methods.js');
assert.doesNotMatch(stateMethods, /not found/, 'the bar never says "not found"');
assert.doesNotMatch(stateMethods, /findDerivative/, 'the derivative is resolved in one place');
assert.match(stateMethods, /this\._stateDerivativeAt\(plot, frame, 3\)/, 'the 3D arrow reads the resolved derivative');
assert.match(stateMethods, /this\._stateDerivativeAt\(plot, frame, 2\)/, 'and the 2D one');
for (const path of ['../src/plots/plot-manager.js', '../src/app/methods/compact-methods.js']) {
    assert.doesNotMatch(read(path), /stateSlots\.dx = |slots\.dx = .*findDerivative/, `${path} resolves the derivatives through _resolveStateDerivatives`);
}
// A lazy file reads the file, never the overview's own samples.
const derivativeMethods = read('../src/plots/methods/state-derivative-methods.js');
assert.match(derivativeMethods, /getDerivativeMatchSums\(data, name, candidates, \{ kind, signal \}\)/);
assert.match(derivativeMethods, /getDerivativeAtTimes\(data, name, timeRef \|\| \[\], \{ kind: derivativeTimeContext\(data, NaN\)\.kind, signal \}\)/);
// Every text of the bar and the menu is translated, in every language.
const translations = (await import(new URL('../src/i18n/translations.js', import.meta.url))).default;
const keys = [...new Set([...derivativeMethods.matchAll(/i18n\.t\('(saDer[A-Za-z]+|saStateLabel)'\)/g)].map(m => m[1])),
    'saDerTagAuto', 'saDerTagComputed', 'saDerTagNone', 'saDerTagSearching', 'saDerTagCancelled'];
assert.ok(keys.length >= 15, 'the menu\'s texts are found');
for (const language of ['en', 'fr', 'es', 'it', 'zh']) {
    for (const key of keys) assert.ok(translations[language]?.[key], `${key} is translated in ${language}`);
}

console.log('state derivative: ok');
