// The damped-sine fit (src/utils/damped-sine-fit.js): y = A·e^(−δx)·sin(ωx − φ) + B.
//
//   node scripts/test-damped-sine-fit.mjs
//
//   · it finds A, δ, ω, φ and B with no starting guess, on clean and noisy
//     signals: few periods and many, slow and fast decay, a growing one, a
//     shifted x origin, noise large enough to cross the mean between periods,
//     barely six rows a period;
//   · the same numbers, bit for bit, on arrays and on chunks (also checked
//     with every model in test-fit-passes.mjs and, over DuckDB, in
//     test-lazy-curve-fit.mjs), with the idle steps skipped on arrays and not
//     counted as passes on chunks;
//   · no step of its own between two passes runs long (a lazy file streams
//     its passes on the page's thread);
//   · the degenerate cases, the equation, the CSV columns, the curve's
//     density, and the formula a saved signal keeps.
import assert from 'node:assert/strict';
import { dampedSineFit, dampedSineFitSteps, DAMPED_SINE_MIN_N } from '../src/utils/damped-sine-fit.js';
import { fitPair, fitSteps, predict, buildFitCurve, ROW_FIT_MODELS } from '../src/utils/regression.js';
import { runPassesOnChunks } from '../src/utils/fit-passes.js';
import { FIT_MODELS, FIT_CSV_COEFFICIENTS, fitCsvCoefficient, fitEquationParts } from '../src/utils/fit-models.js';
import { curveFitFormula } from '../src/plots/curve-fit-state.js';
import { getCompiledFormula } from '../src/expr/compile.js';

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gauss = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());

function signal({ n, x0 = 0, x1, A, delta, omega, phi, B, noise = 0 }) {
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const t = x0 + (x1 - x0) * i / (n - 1);
        x[i] = t;
        y[i] = A * Math.exp(-delta * t) * Math.sin(omega * t - phi) + B + noise * gauss();
    }
    return { x, y };
}
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

assert.ok(FIT_MODELS.has('damped-sine'), 'both Curve Fit menus offer it');
assert.ok(ROW_FIT_MODELS.has('damped-sine'), 'a lazy 2D fit streams its rows: no SQL aggregate holds it');

// ── It finds the curve ──
const CASES = [
    { label: 'a pendulum: some 7 periods, decaying', n: 2000, x1: 20, A: 3, delta: 0.15, omega: 2.1, phi: 0.7, B: 1.5, noise: 0.05, tol: 0.01 },
    { label: 'a steady sine, 10 periods', n: 500, x1: 10, A: 1, delta: 0, omega: 6.28, phi: 0, B: 0, noise: 0.01, tol: 0.005 },
    { label: 'noise that crosses the mean between periods, 150 periods', n: 100000, x1: 100, A: 2, delta: 0.03, omega: 9.5, phi: -1, B: 10, noise: 0.2, tol: 0.01 },
    { label: 'a mains hum: 50 000 periods, six rows each', n: 300000, x0: 5, x1: 1005, A: 1, delta: 0.001, omega: 2 * Math.PI * 50, phi: 2, B: 0, noise: 0.1, tol: 0.01 },
    { label: 'fifty rows, strongly damped', n: 50, x1: 3, A: 5, delta: 1, omega: 4, phi: 1, B: 0, noise: 0.01, tol: 0.01 },
    { label: 'a growing oscillation, far from x = 0', n: 3000, x0: 1000, x1: 1030, A: 0.5 * Math.exp(-0.02 * 1000), delta: -0.02, omega: 3, phi: 0.2, B: -4, noise: 0.01, tol: 0.01 },
];
for (const c of CASES) {
    const { x, y } = signal(c);
    const fit = dampedSineFit(x, y);
    assert.equal(fit.status, 'ok', `${c.label}: fitted`);
    const near = (got, want, scale, name) => assert.ok(Math.abs(got - want) <= c.tol * scale,
        `${c.label}: ${name} = ${got}, the signal's ${want}`);
    near(fit.omega, c.omega, c.omega, 'ω');
    near(fit.delta, c.delta, Math.max(Math.abs(c.delta), 1 / (c.x1 - (c.x0 || 0))), 'δ');
    // A is compared where the curve is: at the start of the range.
    const x0 = c.x0 || 0;
    near(fit.A * Math.exp(-fit.delta * x0), c.A * Math.exp(-c.delta * x0), c.A * Math.exp(-c.delta * x0), 'A at the start');
    near(fit.B, c.B, Math.max(c.A * Math.exp(-c.delta * x0), 1), 'B');
    assert.ok(Math.abs(wrap(fit.phi - c.phi)) <= 10 * c.tol, `${c.label}: φ = ${fit.phi}, the signal's ${c.phi}`);
    assert.ok(fit.A > 0 && fit.phi > -Math.PI && fit.phi <= Math.PI, `${c.label}: A ≥ 0 and φ in (−π, π]`);
    assert.ok(Math.abs(fit.frequency - fit.omega / (2 * Math.PI)) < 1e-12 * fit.frequency, 'f = ω/2π');
    assert.ok(Math.abs(fit.period * fit.frequency - 1) < 1e-12, 'T = 1/f');
    if (c.delta > 0) assert.ok(Math.abs(fit.timeConstant * fit.delta - 1) < 1e-12, 'τ = 1/δ');
    else assert.ok(Number.isNaN(fit.timeConstant) || fit.delta > 0, 'no τ for a curve that does not decay');
    const noiseVar = c.noise * c.noise;
    assert.ok(fit.rmse < 1.2 * c.noise + 1e-6, `${c.label}: the residuals are the noise (${fit.rmse}, noise ${c.noise})`);
    assert.ok(fit.sse / fit.n < 1.3 * noiseVar + 1e-9, 'its SSE too');
    // ŷ from the display coefficients and from the scaled solution agree.
    for (const t of [x[0], x[Math.floor(x.length / 3)], x[x.length - 1]]) {
        const display = fit.A * Math.exp(-fit.delta * t) * Math.sin(fit.omega * t - fit.phi) + fit.B;
        assert.ok(Math.abs(predict(fit, t) - display) < 1e-6 * Math.max(1, Math.abs(display)), `${c.label}: ŷ(${t})`);
    }
    // Arrays and chunks: the same numbers.
    const passes = [];
    const chunked = await runPassesOnChunks(dampedSineFitSteps(), async (pass, index) => {
        passes.push(index);
        for (let i = 0; i < x.length;) {
            const k = 1 + Math.floor(random() * 9000);
            pass.chunk(x.subarray(i, i + k), y.subarray(i, i + k));
            i += k;
        }
    });
    assert.deepEqual(chunked, fitPair('damped-sine', x, y), `${c.label}: the same fit on chunks`);
    assert.deepEqual(passes, passes.map((_, i) => i), 'idle steps are not passes');
    assert.ok(passes.length <= 40, `${c.label}: a few passes over the rows (${passes.length})`);
}

// ── No long step between two passes ──
{
    const n = 1200000;
    const { x, y } = signal({ n, x1: 1000, A: 1, delta: 0.002, omega: 9.5, phi: 2, B: 0, noise: 0.2 });
    const steps = fitSteps('damped-sine');
    let longest = 0;
    let step = steps.next();
    while (!step.done) {
        if (!step.value.idle) {
            for (let i = 0; i < n; i += 50000) step.value.chunk(x.subarray(i, i + 50000), y.subarray(i, i + 50000));
        }
        const t = performance.now();
        step = steps.next();
        longest = Math.max(longest, performance.now() - t);
    }
    assert.equal(step.value.status, 'ok');
    assert.ok(Math.abs(step.value.omega - 9.5) < 1e-3, 'the 1.2 M rows fitted');
    assert.ok(longest < 400, `no step of the kernel's own runs long (${longest.toFixed(0)} ms)`);
}

// ── Degenerate cases ──
assert.equal(DAMPED_SINE_MIN_N, 6);
assert.equal(dampedSineFit([1, 2, 3, 4, 5], [1, 0, 1, 0, 1]).warning, 'insufficient-n');
assert.equal(dampedSineFit([1, 1, 1, 1, 1, 1, 1], [1, 2, 3, 4, 5, 6, 7]).warning, 'x-constant');
assert.equal(dampedSineFit([1, 2, 3, 4, 5, 6, 7], [2, 2, 2, 2, 2, 2, 2]).warning, 'y-constant');
{
    const { x, y } = signal({ n: 400, x1: 8, A: 1, delta: 0.1, omega: 5, phi: 0, B: 0 });
    y[10] = NaN; x[20] = Infinity; y[30] = Number('x');
    const fit = dampedSineFit(x, y);
    assert.equal(fit.status, 'ok');
    assert.equal(fit.n, 397);
    assert.equal(fit.nExcluded, 3, 'rows with a non-finite x or y are skipped and counted');
    assert.ok(fit.r2 > 0.999999);
}

// ── The equation, its CSV columns, the curve ──
{
    const { x, y } = signal({ n: 3000, x1: 30, A: 2, delta: 0.1, omega: 2 * Math.PI, phi: 0.5, B: 1, noise: 0.01 });
    const fit = dampedSineFit(x, y);
    const parts = fitEquationParts(fit, 't′');
    assert.equal(parts.generic, 'y = A·e^(−δ·t′)·sin(ω·t′ − φ) + B');
    assert.deepEqual(parts.coeffs.map(([k]) => k), ['A', 'δ', 'ω', 'φ', 'B', 'f', 'T', 'τ']);
    const columns = FIT_CSV_COEFFICIENTS.filter(([, models]) => fitCsvCoefficient('damped-sine', models)).map(([name]) => name);
    assert.deepEqual(columns, ['damped_sine_A', 'damped_sine_delta', 'damped_sine_omega', 'damped_sine_phi', 'damped_sine_B',
        'damped_sine_frequency', 'damped_sine_period', 'time_constant']);
    // 30 periods: the 200 points of a plain curve would cut them; some 40 a period.
    const curve = buildFitCurve(fit);
    assert.ok(curve.x.length >= 40 * 30, `the curve follows every period (${curve.x.length} points)`);
    assert.ok(buildFitCurve(fit, 5000).x.length === 5000, 'a denser request is kept');
}

// ── The formula a saved signal keeps ──
{
    const t0 = 50;
    const time = Float64Array.from({ length: 600 }, (_, i) => i * 0.1);
    const { y: values } = signal({ n: 600, x0: 0, x1: 59.9, A: 1.5, delta: 0.05, omega: 3, phi: -0.4, B: 2, noise: 0.01 });
    const inRange = [...time.keys()].filter(i => time[i] >= 10 && time[i] <= t0);
    const tp = Float64Array.from(inRange, i => time[i] - 10);
    const fit = fitPair('damped-sine', tp, Float64Array.from(inRange, i => values[i]));
    assert.equal(fit.status, 'ok');
    const variables = { t: { kind: 'abscissa', data: time }, y: { kind: 'variable', data: values } };
    const evaluate = (formula) => getCompiledFormula(formula, variables, () => 'series').run({ t: time, y: values }, {}, time.length);
    const timeMap = { name: 't', origin: 10, divisor: 1, lo: 10, hi: t0 };
    const out = evaluate(curveFitFormula(fit, { time: timeMap }));
    let err = 0;
    for (const i of inRange) err = Math.max(err, Math.abs(out[i] - predict(fit, time[i] - 10)));
    assert.ok(err < 1e-9, `the formula is the fit (${err})`);
    assert.ok(Number.isNaN(out[0]) && Number.isNaN(out[599]), 'NaN outside the range');
}

console.log('damped-sine fit tests passed');
