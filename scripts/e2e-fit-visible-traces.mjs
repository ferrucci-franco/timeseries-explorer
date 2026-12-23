// Fit X, Fit Y and Fit all frame the traces that are on screen, not the
// hidden ones — in a real browser, on the panels that build their fit from the
// app's own record of what is visible.
//
// The record is kept by the legend: a click hides or shows one trace, a double
// click keeps one and hides the others. The double click was not followed: it
// compared the variable's name with the legend's ("[file] a", "a vs a"), so it
// never matched, and a 2D plot was not handled at all — the plot showed one
// trace while the fit buttons framed every one.
//
//   · a time series of two files (a ±1 over 100 s, b ±1000, d over 1000 s):
//     a legend click on b and d, then a double click keeping a — each time
//     Fit all, Fit X and Fit Y frame a alone;
//   · a 2D plot (a vs a, b vs b), and the same with its fit open, 3D and
//     2D + t: the hidden pair is out of the frame;
//   · the correlation's time pane, which draws the pairs: the toolbar's
//     buttons fit it (they did nothing: its fit read plot.traces, which it has
//     none of).
//
// Needs a Chromium for Playwright. Run with `npm run e2e:fit-visible-traces`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const one = ['t,a,b'];
for (let i = 0; i <= 2000; i++) { const t = i * 0.05; one.push(`${t.toFixed(2)},${Math.sin(t).toFixed(5)},${(1000 * Math.cos(t / 3)).toFixed(3)}`); }
const two = ['T,d'];
for (let i = 0; i <= 2000; i++) { const t = i * 0.5; two.push(`${t.toFixed(1)},${(0.5 * Math.sin(t)).toFixed(5)}`); }

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const errors = [];

async function fresh() {
    const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [{ name: 'one.csv', mimeType: 'text/csv', buffer: Buffer.from(one.join('\n') + '\n') }]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [{ name: 'two.csv', mimeType: 'text/csv', buffer: Buffer.from(two.join('\n') + '\n') }]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 2, null, { timeout: 60000 });
    const id = await page.evaluate(() => document.querySelector('.layout-panel').dataset.id);
    return { context, page, id };
}

// A legend click, with the pointer, on the entry whose text ends with `name`.
async function legendClick(page, id, name) {
    const box = await page.evaluate(({ id, name }) => {
        const div = window.app.plotManager.plots.get(id).div;
        const entry = [...div.querySelectorAll('.legend .traces')].find(g => (g.textContent || '').trim().endsWith(name));
        if (!entry) return null;
        const r = (entry.querySelector('.legendtoggle') || entry).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, { id, name });
    assert.ok(box, `a legend entry ending with ${name}`);
    await page.mouse.click(box.x, box.y);
    await page.waitForTimeout(700);
}

// A legend double click as Plotly makes it: the trace named `keep` stays, the
// others go to legendonly, then the page is told. (A synthetic double click
// reaches Plotly as two single ones.)
const isolate = (page, id, keep) => page.evaluate(async ({ id, keep }) => {
    const div = window.app.plotManager.plots.get(id).div;
    const visible = div.data.map(d => (d.name && !d.name.startsWith('__') ? (d.name.endsWith(keep) ? true : 'legendonly') : d.visible));
    await Plotly.restyle(div, { visible });
    div.emit('plotly_legenddoubleclick', { curveNumber: 0, data: div.data });
    await new Promise(r => setTimeout(r, 300));
}, { id, keep });

// The axis ranges after a fit, from a view nowhere near the data.
async function fit(page, id, run) {
    await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [3, 4], 'yaxis.range': [-1e6, 1e6] }), id);
    await page.waitForTimeout(200);
    await page.evaluate(run, id);
    await page.waitForTimeout(600);
    return page.evaluate(id => {
        const { xaxis, yaxis, scene } = window.app.plotManager.plots.get(id).div._fullLayout;
        if (scene) return { scene: { x: scene.xaxis.range.map(Number), y: scene.yaxis.range.map(Number), z: scene.zaxis.range.map(Number) } };
        return { x: xaxis.range.map(v => xaxis.r2c(v)), y: yaxis.range.map(v => yaxis.r2c(v)) };
    }, id);
}
const all = id => window.app.plotManager._autoScalePlot(id);
const fitX = id => window.app.plotManager._autoScalePlotAxis(id, undefined, 'x');
const fitY = id => window.app.plotManager._autoScalePlotAxis(id, undefined, 'y');
const within = (range, lo, hi, label) => assert.ok(range[0] >= lo && range[1] <= hi && range[1] > range[0], `${label}: ${range.map(v => +v.toFixed(2))} within [${lo}, ${hi}]`);

try {
    // ── Time series ──
    {
        const { context, page, id } = await fresh();
        await page.evaluate((id) => {
            const app = window.app; const pm = app.plotManager;
            const el = document.querySelector(`.layout-panel[data-id="${id}"]`);
            const [k1, k2] = [...pm.files.keys()];
            app.setActiveFile(k1); pm.addTrace(id, 'a', el); pm.addTrace(id, 'b', el);
            app.setActiveFile(k2); pm.addTrace(id, 'd', el);
        }, id);
        await page.waitForTimeout(800);
        await legendClick(page, id, '] b');
        await legendClick(page, id, '] d');
        let r = await fit(page, id, all);
        within(r.x, -1, 101, 'time series, legend clicks: Fit all X frames a alone');
        within(r.y, -1.5, 1.5, 'time series, legend clicks: Fit all Y frames a alone');
        within((await fit(page, id, fitX)).x, -1, 101, 'Fit X');
        // Shown again, then isolated by a double click.
        await legendClick(page, id, '] b');
        await legendClick(page, id, '] d');
        await isolate(page, id, '] a');
        assert.equal(await page.evaluate(id => window.app.plotManager.plots.get(id).traces.map(t => t.visible ?? true).join(','), id),
            'true,legendonly,legendonly', 'a double click on the legend is followed by the record of what is visible');
        r = await fit(page, id, all);
        within(r.x, -1, 101, 'time series, double click: Fit all X');
        within(r.y, -1.5, 1.5, 'time series, double click: Fit all Y');
        within((await fit(page, id, fitX)).x, -1, 101, 'time series, double click: Fit X');
        await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [0, 100] }), id);
        await page.waitForTimeout(200);
        await page.evaluate(fitY, id);
        await page.waitForTimeout(500);
        within(await page.evaluate(id => { const ya = window.app.plotManager.plots.get(id).div._fullLayout.yaxis; return ya.range.map(Number); }, id), -1.5, 1.5, 'time series, double click: Fit Y');
        await context.close();
    }

    // ── 2D, its fit, 3D, 2D + t ──
    for (const mode of ['phase2d', 'phase2d-fit', 'phase3d', 'phase2dt']) {
        const { context, page, id } = await fresh();
        const base = mode === 'phase2d-fit' ? 'phase2d' : mode;
        await page.evaluate(({ id, base }) => {
            const app = window.app; const pm = app.plotManager;
            const el = document.querySelector(`.layout-panel[data-id="${id}"]`);
            app.setActiveFile([...pm.files.keys()][0]);
            pm._setMode(id, base);
            for (const v of base === 'phase3d' ? ['a', 'a', 'a', 'b', 'b', 'b'] : ['a', 'a', 'b', 'b']) pm.addTrace(id, v, el);
        }, { id, base });
        await page.waitForTimeout(1500);
        if (mode === 'phase2d-fit') {
            await page.evaluate(id => { const pm = window.app.plotManager; pm._analysisMenuModel(id, pm.plots.get(id)).find(e => e.key === 'phase2d-fit').run(); }, id);
            await page.waitForTimeout(2000);
        }
        const keep = mode === 'phase3d' ? 'a / a / a' : 'a vs a';
        await isolate(page, id, keep);
        assert.equal(await page.evaluate(id => window.app.plotManager.plots.get(id).phaseTraces.map(t => t.visible ?? true).join(','), id),
            'true,legendonly', `${mode}: the double click is followed`);
        const r = await fit(page, id, all);
        if (r.scene) {
            for (const k of base === 'phase3d' ? ['x', 'y', 'z'] : ['y', 'z']) within(r.scene[k], -1.5, 1.5, `${mode}: Fit all ${k}`);
        } else {
            within(r.x, -1.5, 1.5, `${mode}: Fit all X`);
            within(r.y, -1.5, 1.5, `${mode}: Fit all Y`);
            within((await fit(page, id, fitX)).x, -1.5, 1.5, `${mode}: Fit X`);
        }
        await context.close();
    }

    // ── The correlation's time pane: the toolbar fits it ──
    {
        const { context, page, id } = await fresh();
        await page.evaluate((id) => {
            const app = window.app; const pm = app.plotManager;
            const el = document.querySelector(`.layout-panel[data-id="${id}"]`);
            app.setActiveFile([...pm.files.keys()][0]);
            pm._setMode(id, 'phase2d');
            for (const v of ['a', 'a', 'b', 'b']) pm.addTrace(id, v, el);
        }, id);
        await page.waitForTimeout(1500);
        await page.evaluate(id => { const pm = window.app.plotManager; pm._analysisMenuModel(id, pm.plots.get(id)).find(e => e.key === 'correlation').run(); }, id);
        await page.waitForTimeout(2500);
        await legendClick(page, id, 'P2·X: [one] b');
        assert.equal(await page.evaluate(id => window.app.plotManager.plots.get(id).phaseTraces.map(t => t.visible ?? true).join(','), id),
            'true,legendonly', 'correlation: a click on a pair\'s entry hides the pair');
        const r = await fit(page, id, all);
        within(r.x, -1, 101, 'correlation: Fit all X frames the time');
        within(r.y, -1.5, 1.5, 'correlation: Fit all Y frames the pair on screen');
        within((await fit(page, id, fitY)).y, -1.5, 1.5, 'correlation: Fit Y');
        await context.close();
    }

    assert.deepEqual(errors, [], 'no page error');
    console.log('fit visible traces e2e: time series (clicks, double click), 2D, 2D fit, 3D, 2D + t and the correlation time pane frame what is on screen — ok');
} finally {
    await browser.close();
    await server.close();
}
