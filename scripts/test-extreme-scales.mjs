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
import { createRequire } from 'node:module';
import path from 'node:path';
import { pearsonCorrelation } from '../src/utils/correlation.js';
import { linearFit, linearFromMoments } from '../src/utils/regression.js';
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
    assert.throws(() => computeCrossCorrelation(x, y, { normalization: 'coeff', maxLag: 1 }), /dataToolXcorrOutOfRange/);
    // The other normalizations need no energy: still computed.
    computeCrossCorrelation(x, y, { normalization: 'none', maxLag: 1 });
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
conn.close();

console.log('Extreme-scale tests passed: r, R², slope and the xcorr coefficient hold to 1e±150 in memory and in DuckDB, and are refused past it.');
