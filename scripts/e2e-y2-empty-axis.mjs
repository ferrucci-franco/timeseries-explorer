// End-to-end check that a time panel's view buttons keep working when the
// right-hand Y axis (Y2) is on but has no curve on it.
//
// Plotly lays out an overlaying axis only while some curve is drawn on it. The
// app used to keep `timeseriesY2Enabled` on after the last curve on the right
// axis was removed, and Home and the double-click then wrote `yaxis2.range`
// to an axis Plotly did not have: Plotly threw ("reading '_inputDomain'") and
// the view stayed where it was. Turning Y2 on from the View menu without
// moving a curve to it led to the same state.
//
// Scenario 1 — the report: two curves, the second moved to the right axis and
// then removed, both through the legend menu. Y2 turns off with it, and Fit X,
// Fit Y, Home and the double-click all move the view.
// Scenario 2 — Y2 on from the View menu, no curve on it: it stays on, and the
// same four still work.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:y2-empty-axis`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['time,a,b'];
for (let i = 0; i < 200; i++) lines.push(`${(i * 0.1).toFixed(1)},${Math.sin(i / 10)},${100 + 50 * Math.cos(i / 7)}`);
const file = { name: 'y2.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });

    const state = (id) => page.evaluate((panelId) => {
        const plot = window.app.plotManager.plots.get(panelId);
        const fl = plot.div._fullLayout;
        return {
            y2Enabled: !!plot.timeseriesY2Enabled,
            y2Drawn: !!fl.yaxis2,
            traces: plot.traces.map(t => `${t.varName}:${t.axis}`),
            x: fl.xaxis.range.map(Number),
            y: fl.yaxis.range.map(Number),
        };
    }, id);

    const newPanel = async (vars) => {
        const panelId = await page.evaluate((names) => {
            const pm = window.app.plotManager;
            const el = [...document.querySelectorAll('.layout-panel')].find(p => !pm.plots.get(p.dataset.id)?.div);
            pm.addTrace(el.dataset.id, names[0], el);
            return el.dataset.id;
        }, vars);
        await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, panelId);
        for (const name of vars.slice(1)) {
            await page.evaluate(([id, v]) => {
                window.app.plotManager.addTrace(id, v, document.querySelector(`.layout-panel[data-id="${id}"]`));
            }, [panelId, name]);
        }
        await page.waitForFunction(([id, n]) => window.app.plotManager.plots.get(id)?.div?.data?.length >= n, [panelId, vars.length]);
        await page.waitForTimeout(400);
        return panelId;
    };

    const legendMenu = async (panelId, legendIndex, icon) => {
        await page.locator(`.layout-panel[data-id="${panelId}"] .legend .traces`).nth(legendIndex).click({ button: 'right' });
        await page.locator(`.timeseries-axis-menu button[data-icon="${icon}"]`).click();
        await page.waitForTimeout(600);
    };

    const zoomIn = async (panelId) => {
        await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div,
            { 'xaxis.range': [5, 8], 'yaxis.range': [-0.1, 0.1] }), panelId);
        await page.waitForTimeout(300);
    };

    const checkViewControls = async (panelId, label) => {
        const scope = `.layout-panel[data-id="${panelId}"]`;
        const [fitX, fitY] = [0, 1].map(i => page.locator(`${scope} .panel-autoscale-axis-btn`).nth(i));

        await zoomIn(panelId);
        await fitX.click();
        await page.waitForTimeout(500);
        let s = await state(panelId);
        assert.ok(s.x[0] <= 0.01 && s.x[1] >= 19.8, `${label}: Fit X shows the whole record (${s.x})`);

        await zoomIn(panelId);
        await fitY.click();
        await page.waitForTimeout(500);
        s = await state(panelId);
        assert.ok(s.y[1] - s.y[0] > 0.5, `${label}: Fit Y fits the curves in the window (${s.y})`);

        await zoomIn(panelId);
        await page.locator(`${scope} .panel-autoscale-btn`).click();
        await page.waitForTimeout(500);
        s = await state(panelId);
        assert.ok(s.x[0] <= 0.01 && s.x[1] >= 19.8, `${label}: Home shows the whole record in X (${s.x})`);
        assert.ok(s.y[1] - s.y[0] > 0.5, `${label}: Home fits Y (${s.y})`);

        await zoomIn(panelId);
        const box = await page.locator(`${scope} .nsewdrag`).first().boundingBox();
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(800);
        s = await state(panelId);
        assert.ok(s.x[0] <= 0.01 && s.x[1] >= 19.8, `${label}: a double-click shows the whole record in X (${s.x})`);
        assert.ok(s.y[1] - s.y[0] > 0.5, `${label}: a double-click fits Y (${s.y})`);
        assert.deepEqual(errors, [], `${label}: no page error`);
    };

    // ── 1. The last curve on the right axis is removed ──
    const first = await newPanel(['a', 'b']);
    await legendMenu(first, 1, 'axisRight');
    let s = await state(first);
    assert.deepEqual(s.traces, ['a:y', 'b:y2'], 'b is on the right axis');
    assert.ok(s.y2Enabled && s.y2Drawn, 'Y2 is on and drawn');

    await legendMenu(first, 1, 'remove');
    s = await state(first);
    assert.deepEqual(s.traces, ['a:y'], 'b is gone');
    assert.equal(s.y2Enabled, false, 'Y2 turns off with its last curve, as moving it back to the left does');
    assert.equal(s.y2Drawn, false, 'and Plotly draws no right axis');
    await checkViewControls(first, 'after the right-axis curve was removed');

    // ── 2. Y2 on from the View menu, no curve moved to it ──
    await page.evaluate(id => window.app.plotManager._clearPanel(id), first);
    await page.waitForFunction(id => !window.app.plotManager.plots.get(id)?.div, first);
    const second = await newPanel(['a', 'b']);
    await page.locator(`.layout-panel[data-id="${second}"] .panel-view-btn`).click();
    await page.locator(`.panel-view-menu[data-panel-id="${second}"] .marks-item-y2`).click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    s = await state(second);
    assert.ok(s.y2Enabled, 'Y2 is on');
    assert.equal(s.y2Drawn, false, 'with no curve on it, Plotly draws no right axis');
    await checkViewControls(second, 'Y2 on with no curve on it');
    assert.ok((await state(second)).y2Enabled, 'Y2 the user turned on stays on');

    console.log('Empty right-axis e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
