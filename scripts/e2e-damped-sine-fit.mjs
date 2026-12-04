// End-to-end check of the damped-sine fit, y = A·e^(−δ·t′)·sin(ω·t′ − φ) + B,
// in both Curve Fit analyses, in memory and on a file read in memory-saving
// (lazy) mode — in a real browser.
//
// The signal is known by hand: y = 0.7 + 2·e^(−t/400)·sin(2π·t/25 − 0.4), over
// 0…3000 s (120 periods). Fitted over all of it:
//
//   · in memory: the time-series fit reads A = 2, δ = 1/400, ω = 2π/25,
//     φ = 0.4, B = 0.7; the drawer writes the equation and ω in rad/s; the
//     curve follows every period (some 40 points each); Fit → signal gives ŷ;
//   · lazy (every row from DuckDB, not the overview): the same numbers; the
//     saved signal is SQL over the file (its sin included) and exact;
//   · the 2D fit of y against x (= t) on the lazy file: the same curve.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:damped-sine-fit`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const TRUE = { A: 2, delta: 1 / 400, omega: 2 * Math.PI / 25, phi: 0.4, B: 0.7 };
const csv = (rows, step) => {
    const lines = ['time,y,x'];
    for (let i = 0; i < rows; i++) {
        const t = i * step;
        const y = TRUE.B + TRUE.A * Math.exp(-TRUE.delta * t) * Math.sin(TRUE.omega * t - TRUE.phi);
        lines.push(`${t.toFixed(3)},${y.toFixed(7)},${t.toFixed(3)}`);
    }
    return Buffer.from(lines.join('\n') + '\n');
};
// The curve in t′ = t − t₀: A·e^(−δ·t₀) and φ − ω·t₀ (t₀ = 0 unless given).
const near = (fit, label, tol = 1e-4) => {
    const t0 = fit.t0 || 0;
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const want = { ...TRUE, A: TRUE.A * Math.exp(-TRUE.delta * t0), phi: wrap(TRUE.phi - TRUE.omega * t0) };
    for (const [k, v] of Object.entries(want)) {
        assert.ok(Math.abs(fit[k] - v) <= tol * Math.max(1, Math.abs(v)), `${label}: ${k} = ${fit[k]}, by hand ${v}`);
    }
};

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const errors = [];

async function open(buffer, name, lazy) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    if (lazy) await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 4 }));
    await page.setInputFiles('#file-input', [{ name, mimeType: 'text/csv', buffer }]);
    await page.waitForFunction(lazy => {
        const file = [...window.app.plotManager.files.values()][0];
        return file && (!lazy || file.data?._duckdb);
    }, lazy, { timeout: 120000 });
    const id = await page.evaluate(() => {
        const app = window.app; const el = document.querySelector('.layout-panel');
        app.setActiveFile([...app.plotManager.files.keys()][0]);
        app.plotManager.addTrace(el.dataset.id, 'y', el);
        return el.dataset.id;
    });
    await page.waitForTimeout(1000);
    await page.evaluate(id => window.app.plotManager._toggleTimeseriesAnalysisMode(id, 'curve-fit'), id);
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.curveFitResidualDiv?._fullLayout, id, { timeout: 30000 });
    // The whole record, as a selection of its own ends.
    await page.evaluate(id => window.app.plotManager._updateCurveFitEntry(id, { model: 'damped-sine', rangeFull: false, x1: 0, x2: 3000 }), id);
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?._curveFitResults?.[0]?.result?.fit?.status === 'ok', id, { timeout: 120000 });
    return { page, id };
}

const fitOf = (page, id) => page.evaluate(id => {
    const r = window.app.plotManager.plots.get(id)._curveFitResults[0];
    const { A, delta, omega, phi, B, n, r2 } = r.result.fit;
    return { A, delta, omega, phi, B, n, r2, t0: r.result.t0, nScope: r.result.nScope, lazy: !!r.lazy, curve: r.result.curve.x.length };
}, id);

// The saved fit signal against ŷ, over [lo, hi] of displayed time.
async function savedSignal(page, id, lazy) {
    await page.click('.curve-fit-save-fit');
    await page.waitForFunction(id => {
        const pm = window.app.plotManager;
        const r = pm.plots.get(id)?._curveFitResults?.[0];
        return !!pm.files.get(r?.trace?.fileId)?.data?.variables?.y_fit1;
    }, id, { timeout: 60000 });
    return page.evaluate(async ({ id, lazy }) => {
        const pm = window.app.plotManager; const r = pm.plots.get(id)._curveFitResults[0];
        const data = pm.files.get(r.trace.fileId).data;
        const { predict } = await import('/src/utils/regression.js');
        let t; let values;
        if (lazy) {
            const raw = await data._duckdb.source.getRawColumnsRange(data, ['y_fit1'], 1000, 1200, 100000);
            t = raw.x; values = raw.yByVar.get('y_fit1');
        } else {
            t = pm._getTransformedTimeDataForVariable(r.trace.fileId, 'y');
            values = pm._getTransformedVariableData(r.trace.fileId, 'y_fit1');
        }
        let err = 0;
        for (let i = 0; i < t.length; i++) err = Math.max(err, Math.abs(values[i] - predict(r.result.fit, (t[i] - r.result.t0) / r.result.scale)));
        return { sql: !!data.variables.y_fit1._duckdbExpr, rows: t.length, err };
    }, { id, lazy });
}

try {
    // ── In memory ──
    {
        const { page, id } = await open(csv(30001, 0.1), 'pendulum.csv', false);
        const fit = await fitOf(page, id);
        near(fit, 'in memory');
        assert.equal(fit.lazy, false);
        assert.ok(fit.r2 > 0.9999999, `in memory: R² ${fit.r2}`);
        assert.ok(fit.curve >= 40 * 120, `the curve follows the 120 periods (${fit.curve} points)`);
        const drawer = await page.evaluate(() => ({
            equation: document.querySelector('.phase2d-fit-equation')?.textContent,
            coeffs: [...document.querySelectorAll('.phase2d-fit-coeff')].map(row => row.textContent),
        }));
        assert.equal(drawer.equation, 'y = A·e^(−δ·t′)·sin(ω·t′ − φ) + B', 'the drawer writes the equation');
        for (const k of ['A', 'δ', 'ω', 'φ', 'B', 'f', 'T', 'τ']) {
            assert.ok(drawer.coeffs.some(text => text.startsWith(k)), `the drawer lists ${k} (${drawer.coeffs.join(' | ')})`);
        }
        assert.ok(drawer.coeffs.some(text => text.startsWith('φ') && text.endsWith(' rad')), 'φ in radians');
        const menu = await page.evaluate(() => [...document.querySelectorAll('option, [data-model]')].some(el => (el.value || el.dataset.model) === 'damped-sine'));
        assert.ok(menu, 'the model menu offers it');
        const saved = await savedSignal(page, id, false);
        assert.ok(saved.rows > 30000 && saved.err < 1e-9, `Fit → signal is ŷ (${JSON.stringify(saved)})`);
        await page.context().close();
    }

    // ── Lazy: the time-series fit, its saved signal, the 2D fit ──
    {
        const { page, id } = await open(csv(300001, 0.01), 'pendulum-lazy.csv', true);
        const fit = await fitOf(page, id);
        assert.equal(fit.lazy, true, 'a lazy fit');
        // Every row of its range — read from the file, not the overview's
        // 300 points. (The range a lazy panel offers ends at the overview's
        // first and last times, a few rows short of the file's ends.)
        assert.ok(fit.n === fit.nScope && fit.n > 299000, `of every row in range, not the overview (${fit.n})`);
        near(fit, 'lazy');
        const saved = await savedSignal(page, id, true);
        assert.ok(saved.sql, 'the saved signal is SQL over the lazy file');
        assert.ok(saved.rows > 15000 && saved.err < 1e-9, `and exact there (${JSON.stringify(saved)})`);

        await page.evaluate(id => window.app.plotManager._clearPanel(id), id);
        await page.waitForTimeout(500);
        await page.evaluate(id => {
            const pm = window.app.plotManager; const el = document.querySelector('.layout-panel');
            pm._requestModeChange(id, 'phase2d'); pm.addTrace(id, 'x', el); pm.addTrace(id, 'y', el);
        }, id);
        await page.waitForTimeout(1500);
        await page.evaluate(id => window.app.plotManager._togglePhase2dFit(id), id);
        await page.waitForTimeout(1500);
        await page.evaluate(id => {
            const pm = window.app.plotManager;
            pm._ensurePhase2dState(pm.plots.get(id)).rangeFull = true;
            pm._setPhase2dFitModel(id, 'damped-sine');
        }, id);
        await page.waitForFunction(id => window.app.plotManager.plots.get(id)?._phase2dFits?.[0]?.fit?.status === 'ok', id, { timeout: 120000 });
        const f2 = await page.evaluate(id => {
            const r = window.app.plotManager.plots.get(id)._phase2dFits[0];
            const { A, delta, omega, phi, B, n } = r.fit;
            return { A, delta, omega, phi, B, n, lazy: r.lazy, model: r.model };
        }, id);
        assert.equal(f2.model, 'damped-sine');
        assert.ok(f2.n > 299000, `the 2D fit reads every row of the lazy file (${f2.n})`);
        near(f2, '2D, lazy');
        await page.context().close();
    }

    assert.deepEqual(errors, [], 'no page errors');
    console.log('damped-sine fit e2e: in memory and lazy, time-series and 2D, the curve by hand; the saved signal exact — ok');
} finally {
    await browser.close();
    await server.close();
}
