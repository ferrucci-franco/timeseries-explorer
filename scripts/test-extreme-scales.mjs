// Correlation, linear fit and the cross-correlation coefficient at extreme
// scales, in memory and through DuckDB-WASM (the lazy path).
//
// The second moments of values near 1e77 are near 1e154, and their product
// left the range of a double: r came out 0 and R² 1 where the answer is 0.8
// and 0.64, with status 'ok' (Codex audit M1/M2, 2026-12). The moments are
// now combined without forming that product, so the same answers hold up to
// about 1e±150; past that a moment itself overflows or underflows, and the
// analysis says so ('out-of-range') instead of giving a made-up number.
//
//   node scripts/test-extreme-scales.mjs
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import { pearsonCorrelation, correlationFromPairMoments } from '../src/utils/correlation.js';
import { linearFit, linearFromMoments, predict } from '../src/utils/regression.js';
import { computeCrossCorrelation } from '../src/compute/kernels/xcorr.js';
import { buildPairCorrelationSql, parsePairCorrelations } from '../src/data/pair-correlation-sql.js';
import { buildRegressionPass1Sql, parseRegressionPass1 } from '../src/data/pair-regression-sql.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// ─── In memory ─────────────────────────────────────────────────────────────
const X = [1, 2, 3, 4];
const Y = [1, 3, 2, 4];
const reference = { r: pearsonCorrelation(X, Y).r, fit: linearFit(X, Y) };
close(reference.r, 0.8, 1e-15, 'r at scale 1');

for (const p of [-150, -120, -90, -81, -80, -77, 0, 76, 77, 90, 120, 150]) {
    const s = 10 ** p;
    const x = X.map(v => v * s);
    const y = Y.map(v => v * s);
    const c = pearsonCorrelation(x, y);
    assert.equal(c.status, 'ok', `r defined at 1e${p}`);
    close(c.r, reference.r, 1e-14, `r at 1e${p}`);
    const f = linearFit(x, y);
    assert.equal(f.status, 'ok', `fit defined at 1e${p}`);
    close(f.r2, reference.fit.r2, 1e-14, `R² at 1e${p}`);
    close(f.b1, reference.fit.b1, 1e-14, `slope at 1e${p}`);
    close(f.rmse / s, reference.fit.rmse, 1e-14, `RMSE at 1e${p}`);
    const xc = computeCrossCorrelation(x, y, { normalization: 'coeff', maxLag: 1 });
    const xc1 = computeCrossCorrelation(X, Y, { normalization: 'coeff', maxLag: 1 });
    for (let i = 0; i < 3; i++) close(xc.values[i], xc1.values[i], 1e-14, `xcorr coefficient lag ${i - 1} at 1e${p}`);
}

// Past the range: said, never a number.
for (const p of [-200, -180, -160, 160, 200, 300]) {
    const s = 10 ** p;
    const x = X.map(v => v * s);
    const y = Y.map(v => v * s);
    const c = pearsonCorrelation(x, y);
    assert.equal(c.status, 'undefined', `r at 1e${p}`);
    assert.equal(c.reason, 'out-of-range', `r at 1e${p} says why`);
    assert.ok(Number.isNaN(c.r));
    const f = linearFit(x, y);
    assert.equal(f.status, 'undefined', `fit at 1e${p}`);
    assert.equal(f.warning, 'out-of-range', `fit at 1e${p} says why`);
    assert.ok(Number.isNaN(f.r2));
    // The coefficient is a ratio: taken in units of the series' own scale, it
    // exists at any scale (Codex re-audit M2), and is the scale-1 one.
    const xc = computeCrossCorrelation(x, y, { normalization: 'coeff', maxLag: 1 });
    const xc1 = computeCrossCorrelation(X, Y, { normalization: 'coeff', maxLag: 1 });
    for (let i = 0; i < 3; i++) close(xc.values[i], xc1.values[i], 1e-14, `xcorr coefficient lag ${i - 1} at 1e${p}`);
    // The other normalizations are in the data's units: the true value, or ±Infinity / 0 past the range.
    const raw = computeCrossCorrelation(x, y, { normalization: 'none', maxLag: 1 });
    const expected = s * s * 30;
    if (Number.isFinite(expected) && expected > 1e-300) close(raw.zeroLagValue / expected, 1, 1e-14, `raw lag 0 at 1e${p}`);
}

// Alternating ±1e150 over 16 384 and 32 768 samples: the energy (1.6e304) is
// finite, the spectrum squared was not, and the FFT route (maxLag 512) gave
// not one finite coefficient. Both routes now give 1 at lag 0.
for (const length of [16384, 32768]) {
    const alt = Array.from({ length }, (_, i) => (i % 2 ? -1 : 1) * 1e150);
    for (const maxLag of [1, 512]) {
        const r = computeCrossCorrelation(alt, alt, { normalization: 'coeff', maxLag });
        close(r.zeroLagValue, 1, 1e-12, `autocorrelation at lag 0, ${length} samples, maxLag ${maxLag} (${r.route})`);
        assert.equal(Array.from(r.values).filter(Number.isFinite).length, 2 * maxLag + 1, `every coefficient finite, ${r.route}`);
        close(Math.abs(r.peakValue), 1, 1e-12, `the peak, ${r.route}`);
    }
}
// In the ordinary range the scaling changes no bit: the same numbers as a
// plain sum, on both routes.
{
    const a = Array.from({ length: 3000 }, (_, i) => Math.sin(i / 7) * 3.7 + (i % 11) * 0.01);
    const b = Array.from({ length: 3000 }, (_, i) => Math.cos(i / 5) * 1.3);
    for (const maxLag of [3, 400]) {
        const r = computeCrossCorrelation(a, b, { normalization: 'none', maxLag, removeMean: false });
        let direct = 0;
        for (let i = 0; i < a.length; i++) direct += a[i] * b[i];
        if (r.route === 'direct') assert.equal(r.zeroLagValue, direct, 'direct route: bit for bit');
        else close(r.zeroLagValue, direct, 1e-9, 'fft route');
    }
}

// ─── RMS and mean (Codex re-audit A3) ──────────────────────────────────────
// RMS of [s, NaN, 2s] is √2.5·s: it read Infinity at 1e160 and 0 at 1e-180.
// The panel statistics, eager and lazy, share the accumulator.
{
    const { seriesStats, createSeriesStatsAccumulator } = await import('../src/utils/series-stats.js');
    for (const p of [0, 160, -180, 300, -300, 307]) {
        const s = 10 ** p;
        const st = seriesStats([s, NaN, 2 * s]);
        close(st.rms / s, Math.sqrt(2.5), 1e-14, `RMS at 1e${p}`);
        close(st.mean / s, 1.5, 1e-14, `mean at 1e${p}`);
        const acc = createSeriesStatsAccumulator();
        acc.add([s]); acc.add([NaN]); acc.add([2 * s]);
        assert.equal(acc.result().rms, st.rms, `chunked RMS at 1e${p}`);
    }
    close(seriesStats([1e308, 1e308, -1e308]).mean / 1e308, 1 / 3, 1e-14, 'a mean whose sum overflows');
    assert.equal(seriesStats([3, 4]).rms, Math.sqrt(12.5), 'the ordinary range keeps its bits');
    assert.equal(seriesStats([0, 0]).rms, 0);
}
// Only one side out of range is out of range too.
assert.equal(pearsonCorrelation(X.map(v => v * 1e200), Y).reason, 'out-of-range');
assert.equal(linearFit(X, Y.map(v => v * 1e-200)).warning, 'out-of-range');
// A constant stays a constant, not a range problem.
assert.equal(pearsonCorrelation([5, 5, 5], [1, 2, 3]).reason, undefined);
assert.equal(linearFit([5, 5, 5], [1, 2, 3]).warning, 'x-constant');
assert.equal(linearFit([1, 2, 3], [5, 5, 5]).warning, 'y-constant');

// ─── DuckDB-WASM (the lazy path) ───────────────────────────────────────────
const require = createRequire(import.meta.url);
const esmArrow = await import('apache-arrow');
const arrowPath = require.resolve('apache-arrow');
require.cache[arrowPath] = { id: arrowPath, filename: arrowPath, loaded: true, exports: esmArrow };
const duckdb = require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs');
const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
const db = await duckdb.createDuckDB({
    mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
    eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
}, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
await db.instantiate();
db.open({});
const conn = db.connect();

// 100 004 rows with an outlier, the same CSV read in memory and by DuckDB.
const ROWS = 100004;
let tableId = 0;
for (const scale of [1, 1e90, 1e-90, 1e140, 1e-140]) {
    const x = Array.from({ length: ROWS }, (_, i) => scale * (1 + (i % 4)));
    const y = x.map((_, i) => scale * [1, 3, 2, 4][i % 4]);
    y[50003] = scale * 30;
    const name = `t${tableId++}`;
    db.registerFileText(`${name}.csv`, 'x,y\n' + x.map((v, i) => `${v},${y[i]}`).join('\n') + '\n');
    conn.query(`CREATE TABLE ${name} AS SELECT * FROM read_csv('${name}.csv', header=true, columns={'x':'DOUBLE','y':'DOUBLE'})`);
    // Read back what DuckDB holds, so both sides see the very same doubles.
    const back = conn.query(`SELECT x, y FROM ${name}`);
    const bx = Array.from(back.getChild('x').toArray());
    const by = Array.from(back.getChild('y').toArray());
    const eager = { corr: pearsonCorrelation(bx, by), fit: linearFit(bx, by) };
    assert.equal(eager.corr.status, 'ok', `in memory at ${scale}`);

    const pairs = [{ i: 0, vx: 'x', vy: 'y' }];
    const corrRow = conn.query(buildPairCorrelationSql('1', name, 'true', pairs)).get(0);
    const lazyCorr = parsePairCorrelations(k => corrRow[k], 1)[0];
    assert.equal(lazyCorr.status, 'ok', `lazy r at ${scale}`);
    close(lazyCorr.r, eager.corr.r, 1e-12, `lazy r vs in memory at ${scale}`);

    const regRow = conn.query(buildRegressionPass1Sql(name, 'true', pairs)).get(0);
    const lazyFit = linearFromMoments(parseRegressionPass1(k => regRow[k], 1)[0].moments);
    assert.equal(lazyFit.status, 'ok', `lazy fit at ${scale}`);
    close(lazyFit.r2, eager.fit.r2, 1e-12, `lazy R² vs in memory at ${scale}`);
    close(lazyFit.r, eager.fit.r, 1e-12, `lazy r of the fit vs in memory at ${scale}`);
    close(lazyFit.b1, eager.fit.b1, 1e-12 * Math.abs(eager.fit.b1), `lazy slope vs in memory at ${scale}`);
    // And both are the scale-1 answer.
    if (scale !== 1) {
        const unit = pearsonCorrelation(bx.map(v => v / scale), by.map(v => v / scale));
        close(eager.corr.r, unit.r, 1e-12, `r at ${scale} is r at scale 1`);
    }
}

// ─── A large base, a small spread (Codex re-audit A2) ───────────────────────
// X = B + Y·2⁻²²: an exact line (r = 1, slope 2²², R² = 1) whose steps are one
// unit in the last place of B. The running means dropped them: r 0.58 and R²
// 0.33 at 4 000 rows, in memory and in DuckDB alike, with nothing to say so.
register(new URL('./support/vite-asset-url-hooks.mjs', import.meta.url));
const DuckDbSource = (await import(new URL('../src/data/duckdb-source.js', import.meta.url))).default;
const duck = new DuckDbSource();
duck._db = db;
duck._conn = conn;
const STEP = 2 ** -22;
for (const rows of [4, 4000]) {
    for (const base of [0, 1.7e9]) {
        for (const swap of [false, true]) {
            const levels = Array.from({ length: rows }, (_, i) => [0, 1, 1, 2][i % 4]);
            let xs = levels.map(v => base + v * STEP);
            let ys = levels.slice();
            // A hole in either column, past the first row, leaves the line a line.
            if (rows > 4) { xs[7] = NaN; ys[11] = NaN; }
            if (swap) [xs, ys] = [ys, xs];
            const label = `${rows} rows, base ${base}${swap ? ', columns swapped' : ''}`;
            for (let i = 0; i < rows; i++) {
                if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) {
                    const [bx, lv] = swap ? [ys[i], xs[i]] : [xs[i], ys[i]];
                    assert.equal((bx - base) / STEP, lv, 'the fixture is exact');
                }
            }
            const slope = swap ? STEP : 1 / STEP;
            const c = pearsonCorrelation(xs, ys);
            assert.equal(c.status, 'ok', label);
            close(c.r, 1, 1e-12, `r, ${label}`);
            const f = linearFit(xs, ys);
            close(f.r2, 1, 1e-12, `R², ${label}`);
            close(f.b1, slope, 1e-12 * slope, `slope, ${label}`);
            // The line is drawn through its centroid: no two large terms subtract.
            const firstX = xs.find(Number.isFinite);
            const firstY = ys[xs.indexOf(firstX)];
            close(predict(f, firstX), firstY, 1e-9 * Math.max(1, Math.abs(firstY)), `the drawn line goes through the data, ${label}`);

            // DuckDB, through the moments pass the lazy analyses run.
            const name = `a2_${tableId++}`;
            const lit = v => (Number.isFinite(v) ? `'${String(v)}'::DOUBLE` : 'NULL');
            conn.query(`CREATE TABLE ${name} AS SELECT * FROM (VALUES ${xs.map((v, i) => `(${lit(v)}, ${lit(ys[i])})`).join(', ')}) t(x, y)`);
            const pairs = [{ i: 0, vx: 'x', vy: 'y' }];
            const [pass1] = await duck._pairMomentsPass1(name, 'true', pairs);
            const lazyCorr = correlationFromPairMoments(pass1.moments);
            assert.equal(lazyCorr.status, 'ok', `lazy, ${label}`);
            close(lazyCorr.r, 1, 1e-12, `lazy r, ${label}`);
            const lazyFit = linearFromMoments(pass1.moments);
            close(lazyFit.r2, 1, 1e-12, `lazy R², ${label}`);
            close(lazyFit.b1, slope, 1e-12 * slope, `lazy slope, ${label}`);
            close(pass1.moments.meanX, c.meanX, 1e-12 * Math.max(1, Math.abs(c.meanX)), `lazy mean X, ${label}`);
        }
    }
}

// ─── Y alone tiny (Codex re-audit M3) ──────────────────────────────────────
// Y's variance underflows to zero although Y varies: not a constant Y, in
// DuckDB as in memory — pass 1 carries Y's span. And the correlation through
// DuckDB refuses it as the kernel does (corr() gave 0.8 at 1e-160).
for (const [label, xs, ys] of [
    ['Y tiny', X, Y.map(v => v * 1e-180)],
    ['X tiny', X.map(v => v * 1e-180), Y],
    ['both 1e-160', X.map(v => v * 1e-160), Y.map(v => v * 1e-160)],
]) {
    const name = `m3_${tableId++}`;
    conn.query(`CREATE TABLE ${name} AS SELECT * FROM (VALUES ${xs.map((v, i) => `('${v}'::DOUBLE, '${ys[i]}'::DOUBLE)`).join(', ')}) t(x, y)`);
    const [pass1] = await duck._pairMomentsPass1(name, 'true', [{ i: 0, vx: 'x', vy: 'y' }]);
    const memory = linearFit(xs, ys);
    const lazy = linearFromMoments(pass1.moments);
    assert.equal(memory.warning, 'out-of-range', `in memory, ${label}`);
    assert.equal(lazy.status, memory.status, `lazy status, ${label}`);
    assert.equal(lazy.warning, memory.warning, `lazy says out of range, not a constant, ${label}`);
    const lazyCorr = correlationFromPairMoments(pass1.moments);
    assert.equal(lazyCorr.reason, 'out-of-range', `lazy correlation refused, ${label}`);
}
// A Y that really is constant is still one, through DuckDB too.
conn.query(`CREATE TABLE m3_const AS SELECT * FROM (VALUES (1.0::DOUBLE, 5.0::DOUBLE), (2.0, 5.0), (3.0, 5.0)) t(x, y)`);
assert.equal(linearFromMoments((await duck._pairMomentsPass1('m3_const', 'true', [{ i: 0, vx: 'x', vy: 'y' }]))[0].moments).warning, 'y-constant');
conn.close();

console.log('Extreme-scale tests passed: r, R² and slope hold to 1e±150 in memory and in DuckDB and are refused past it; a line on a large base stays a line; a tiny Y is out of range, not constant; the xcorr coefficient, the RMS and the mean hold at any scale.');
