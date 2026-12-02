// End-to-end check of Remove outliers → Manual, in a real browser: the points
// are picked on the plot with the pointer (src/app/methods/outlier-manual-methods.js).
//
// A pendulum logged every 20 ms whose logger wrote one row out of place: the
// first row of data is (40.26 s, 0°), and the file also has the real sample at
// 40.26 s. Sorted on import, the plot shows a jump to 0 and back at 40.26 s —
// the glitch a person wants to take out by hand. Through the panel and the
// pointer:
//
//   · picking Manual turns the plot's Samples mark on (and closing the tool
//     turns it back off); with nothing picked the panel says so and the
//     Create buttons are off;
//   · a drag draws a rectangle and selects the points inside it, in time AND
//     value: around the glitch, it holds the glitch and not the real sample at
//     the same instant; the point is ringed (where the selected points
//     crowd, each is a small dot instead); the wheel still zooms;
//   · Alt+drag takes points out, a click on a point flips it, "Deselect" makes
//     a plain drag take out, Undo and Clear selection do what they say;
//   · Create and plot with Interpolate: only that row changes, to the line
//     between its neighbours; the pencil reopens the tool with the selection;
//   · on a touch screen, one finger draws the rectangle and two fingers zoom
//     the plot, leaving no rectangle behind.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:outliers-manual`.
// Not part of test:release, which stays offline and browser-free.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const GLITCH_T = 40.26;

function makeCsv() {
    const lines = ['Time,Angle', `${GLITCH_T},0.0`];
    for (let i = 0; i < 3000; i++) {
        const t = i * 0.02;
        const angle = Math.round(400 * Math.exp(-t / 400) * Math.sin(t / 0.294 + 0.6)) / 10;
        lines.push(`${t.toFixed(2)},${angle.toFixed(1)}`);
    }
    return { name: 'pendulum.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [makeCsv()]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });

    const panelId = await page.evaluate(() => {
        const app = window.app;
        const panelEl = document.querySelector('.layout-panel');
        app.setActiveFile([...app.plotManager.files.keys()][0]);
        app.plotManager.addTrace(panelEl.dataset.id, 'Angle', panelEl);
        return panelEl.dataset.id;
    });
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, panelId);

    // The glitch, the real sample at its instant, and the rows around them.
    const rows = await page.evaluate((glitchT) => {
        const data = [...window.app.plotManager.files.values()][0].data;
        const t = data.variables.Time.data;
        const v = data.variables.Angle.data;
        const at = [];
        for (let i = 0; i < t.length; i++) if (Math.abs(t[i] - glitchT) < 1e-9) at.push(i);
        return { at, values: at.map(i => v[i]), before: v[at[0] - 1], after: v[at[1] + 1], length: v.length };
    }, GLITCH_T);
    assert.equal(rows.at.length, 2, 'two rows at the glitch instant, next to each other once sorted');
    const glitchRow = rows.at[rows.values.indexOf(0)];
    const realValue = rows.values.find(value => value !== 0);
    assert.ok(Math.abs(realValue) > 5, `the real sample there is far from 0 (${realValue})`);

    await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [40.1, 40.42], 'yaxis.range': [-40, 20] }), panelId);
    await page.waitForTimeout(500);

    // The page pixel of a data point of the plot.
    const pixel = (t, v) => page.evaluate(({ id, t, v }) => {
        const div = window.app.plotManager.plots.get(id).div;
        const r = div.getBoundingClientRect();
        const xa = div._fullLayout.xaxis;
        const ya = div._fullLayout.yaxis;
        return [r.left + xa._offset + xa.c2p(t), r.top + ya._offset + ya.c2p(v)];
    }, { id: panelId, t, v });
    const drag = async (from, to, { alt = false } = {}) => {
        if (alt) await page.keyboard.down('Alt');
        await page.mouse.move(from[0], from[1]);
        await page.mouse.down();
        await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
        await page.mouse.move(to[0], to[1], { steps: 4 });
        await page.mouse.up();
        if (alt) await page.keyboard.up('Alt');
        await page.waitForTimeout(250);
    };
    const click = async (point) => {
        await page.mouse.click(point[0], point[1]);
        await page.waitForTimeout(250);
    };
    const state = () => page.evaluate(id => {
        const app = window.app;
        const plot = app.plotManager.plots.get(id);
        return {
            ops: app._outlierManualOps.length,
            count: document.getElementById('outlier-manual-count')?.textContent || '',
            rings: plot.div.querySelectorAll('svg.outlier-manual-layer .outlier-manual-ring').length,
            samples: !!plot.showSamples,
            createDisabled: document.getElementById('data-tool-create-plot').disabled,
            message: document.getElementById('outlier-message')?.textContent || '',
            xRange: plot.div._fullLayout.xaxis.range.slice(),
        };
    }, panelId);

    // ── Open the tool on Manual ──
    await page.locator('#data-tool-select').selectOption('removeOutliers');
    await page.locator('#outlier-variable').selectOption('Angle');
    let s = await state();
    assert.equal(s.samples, false, 'Samples is off before Manual is picked');
    await page.locator('#outlier-method').selectOption('manual');
    await page.waitForFunction(id => window.app.plotManager.plots.get(id).showSamples, panelId);
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, panelId);
    await page.waitForTimeout(400);
    s = await state();
    assert.equal(s.samples, true, 'Manual turns the Samples mark on');
    assert.match(s.count, /No point selected/, 'nothing picked yet');
    assert.equal(s.createDisabled, true, 'and nothing to create');

    // ── A rectangle around the glitch: the glitch only ──
    await drag(await pixel(40.235, 6), await pixel(40.285, -6));
    s = await state();
    assert.equal(s.ops, 1, 'one action');
    assert.match(s.count, /^1 point selected/, `the rectangle holds the glitch alone (${s.count})`);
    assert.equal(s.rings, 1, 'and rings it');
    assert.deepEqual(s.xRange.map(v => Math.round(v * 100) / 100), [40.1, 40.42], 'the drag did not zoom');

    // The wheel still zooms.
    const centre = await pixel(40.26, -10);
    await page.mouse.move(centre[0], centre[1]);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(600);
    s = await state();
    assert.ok(s.xRange[1] - s.xRange[0] < 0.32 - 1e-6, `the wheel zooms in (${s.xRange})`);
    await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [40.1, 40.42], 'yaxis.range': [-40, 20] }), panelId);
    await page.waitForTimeout(400);
    assert.equal((await state()).rings, 1, 'the ring follows the view');

    // ── Alt+drag takes it out; a click puts it back ──
    await drag(await pixel(40.235, 6), await pixel(40.285, -6), { alt: true });
    s = await state();
    assert.match(s.count, /No point|^0 points/, `Alt+drag takes it out (${s.count})`);
    assert.equal(s.rings, 0);
    await click(await pixel(GLITCH_T, 0));
    s = await state();
    assert.match(s.count, /^1 point selected/, 'a click on the point selects it');
    await click(await pixel(GLITCH_T, realValue));
    s = await state();
    assert.match(s.count, /^2 points selected/, 'a click on the real sample selects that one too');
    await click(await pixel(GLITCH_T, realValue));
    s = await state();
    assert.match(s.count, /^1 point selected/, 'and a second click takes it back out');

    // "Deselect": a plain drag takes out.
    await page.locator('input[name="outlier-manual-mode"][value="deselect"]').check();
    await drag(await pixel(40.235, 6), await pixel(40.285, -6));
    assert.match((await state()).count, /No point|^0 points/, 'with Deselect chosen, a drag takes out');
    await page.locator('#outlier-manual-undo').click();
    await page.waitForTimeout(200);
    assert.match((await state()).count, /^1 point selected/, 'Undo takes the last action back');
    await page.locator('input[name="outlier-manual-mode"][value="select"]').check();
    await drag(await pixel(40.13, 20), await pixel(40.2, -40));
    s = await state();
    const wide = Number((s.count.match(/^(\d+)/) || [])[1]);
    assert.ok(wide > 3, `a wider rectangle holds more (${s.count})`);
    // Points a ring apart get rings; zoomed out, where they crowd, a small dot
    // each, not rings merged into a band over the curve.
    const ringLook = () => page.evaluate(id => [...window.app.plotManager.plots.get(id).div
        .querySelectorAll('svg.outlier-manual-layer .outlier-manual-ring')]
        .map(ring => ({ dense: ring.classList.contains('dense'), r: Number(ring.getAttribute('r')) })), panelId);
    let look = await ringLook();
    assert.ok(look.length > 3 && look.every(ring => !ring.dense && ring.r === 6), 'points far apart: rings');
    await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [20, 60] }), panelId);
    await page.waitForTimeout(500);
    await drag(await pixel(30, 19), await pixel(50, -39));
    look = await ringLook();
    assert.ok(look.length > 0 && look.every(ring => ring.dense && ring.r <= 3), `crowded points: dots (${look.length}, r ${look[0]?.r})`);
    await page.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [40.1, 40.42], 'yaxis.range': [-40, 20] }), panelId);
    await page.waitForTimeout(400);
    await page.locator('#outlier-manual-clear').click();
    await page.waitForTimeout(200);
    s = await state();
    assert.equal(s.ops, 0, 'Clear selection empties it');
    await drag(await pixel(40.235, 6), await pixel(40.285, -6));
    assert.match((await state()).count, /^1 point selected/);

    // ── Create with Interpolate ──
    await page.locator('input[name="outlier-replacement"][value="interpolate"]').check();
    await page.locator('#outlier-output-name').fill('Angle_clean');
    await page.locator('#outlier-output-name').dispatchEvent('input');
    await page.waitForFunction(() => !document.getElementById('data-tool-create-plot').disabled);
    await page.locator('#data-tool-create-plot').click();
    await page.waitForFunction(() => !![...window.app.plotManager.files.values()][0].data.variables.Angle_clean, null, { timeout: 30000 });
    const result = await page.evaluate(({ glitchRow }) => {
        const data = [...window.app.plotManager.files.values()][0].data;
        const before = data.variables.Angle.data;
        const after = data.variables.Angle_clean.data;
        const changed = [];
        for (let i = 0; i < before.length; i++) if (!Object.is(before[i], after[i])) changed.push(i);
        return { changed, value: after[glitchRow], dataTool: data.variables.Angle_clean.dataTool };
    }, { glitchRow });
    assert.deepEqual(result.changed, [glitchRow], 'only the glitch row changed');
    const lo = Math.min(rows.before, realValue);
    const hi = Math.max(rows.before, realValue);
    assert.ok(result.value >= lo && result.value <= hi, `interpolated between its neighbours (${rows.before} … ${result.value} … ${realValue})`);
    assert.equal(result.dataTool.method, 'manual');
    assert.equal(result.dataTool.params.ops.length, 1, 'the definition keeps the selection');
    await page.waitForFunction(() => document.getElementById('data-tool-select').value === '');
    await page.waitForFunction(id => !window.app.plotManager.plots.get(id).showSamples, panelId, { timeout: 10000 });
    assert.equal((await state()).samples, false, 'closing the tool turns Samples back off');

    // ── The pencil reopens it with the selection ──
    await page.evaluate(() => window.app._enterDataToolEditing([...window.app.plotManager.files.keys()][0], 'Angle_clean'));
    await page.waitForFunction(() => document.getElementById('outlier-method').value === 'manual');
    await page.waitForTimeout(400);
    s = await state();
    assert.equal(s.ops, 1, 'editing reads the selection back');
    assert.match(s.count, /^1 point selected/);

    // ── On a touch screen: one finger draws, two fingers move and zoom ──
    {
        const touchContext = await browser.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: true });
        // (the note a touch screen shows on a first visit, about the gestures)
        await touchContext.addInitScript(() => localStorage.setItem('omv_touch_hint_seen', '1'));
        const tp = await touchContext.newPage();
        tp.on('pageerror', e => errors.push(e.message));
        await tp.goto(baseUrl);
        await tp.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        await tp.setInputFiles('#file-input', [makeCsv()]);
        await tp.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const tid = await tp.evaluate(() => {
            const app = window.app;
            const panelEl = document.querySelector('.layout-panel');
            app.setActiveFile([...app.plotManager.files.keys()][0]);
            app.plotManager.addTrace(panelEl.dataset.id, 'Angle', panelEl);
            return panelEl.dataset.id;
        });
        await tp.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, tid);
        await tp.evaluate(id => Plotly.relayout(window.app.plotManager.plots.get(id).div, { 'xaxis.range': [40.1, 40.42], 'yaxis.range': [-40, 20] }), tid);
        await tp.locator('#data-tool-select').selectOption('removeOutliers');
        await tp.locator('#outlier-variable').selectOption('Angle');
        await tp.locator('#outlier-method').selectOption('manual');
        await tp.waitForFunction(id => window.app.plotManager.plots.get(id).showSamples, tid);
        await tp.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, tid);
        await tp.waitForTimeout(500);
        const at = (t, v) => tp.evaluate(({ id, t, v }) => {
            const div = window.app.plotManager.plots.get(id).div;
            const r = div.getBoundingClientRect();
            const xa = div._fullLayout.xaxis;
            const ya = div._fullLayout.yaxis;
            return { x: r.left + xa._offset + xa.c2p(t), y: r.top + ya._offset + ya.c2p(v) };
        }, { id: tid, t, v });
        const cdp = await touchContext.newCDPSession(tp);
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
            type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i })),
        });
        const touchState = () => tp.evaluate(id => ({
            ops: window.app._outlierManualOps.length,
            xRange: window.app.plotManager.plots.get(id).div._fullLayout.xaxis.range.slice(),
            boxes: document.querySelectorAll('svg.outlier-manual-layer .outlier-manual-box').length,
        }), tid);

        // One finger: a rectangle around the glitch.
        const a = await at(40.235, 6);
        const b = await at(40.285, -6);
        await touch('touchStart', [{ ...a, id: 1 }]);
        for (let k = 1; k <= 6; k++) {
            await touch('touchMove', [{ x: a.x + (b.x - a.x) * k / 6, y: a.y + (b.y - a.y) * k / 6, id: 1 }]);
        }
        await touch('touchEnd', []);
        await tp.waitForTimeout(300);
        let t = await touchState();
        assert.equal(t.ops, 1, 'one finger draws a rectangle');
        assert.match(await tp.locator('#outlier-manual-count').innerText(), /^1 point selected/, 'and selects the glitch');

        // Two fingers spreading apart: a zoom, and no rectangle.
        const centre = await at(40.26, -10);
        const before = t.xRange[1] - t.xRange[0];
        const f1 = { x: centre.x - 40, y: centre.y, id: 1 };
        const f2 = { x: centre.x + 40, y: centre.y, id: 2 };
        await touch('touchStart', [f1]);
        await tp.waitForTimeout(30);
        await touch('touchStart', [f1, f2]);
        for (let k = 1; k <= 8; k++) {
            await touch('touchMove', [{ ...f1, x: f1.x - 20 * k }, { ...f2, x: f2.x + 20 * k }]);
            await tp.waitForTimeout(20);
        }
        await touch('touchEnd', []);
        await tp.waitForTimeout(500);
        t = await touchState();
        const after = t.xRange[1] - t.xRange[0];
        assert.ok(after < before * 0.7, `two fingers zoom in (${before.toFixed(3)} s → ${after.toFixed(3)} s)`);
        assert.equal(t.ops, 1, 'and draw no rectangle');
        assert.equal(t.boxes, 0, 'nothing left half drawn');
        await touchContext.close();
    }

    assert.deepEqual(errors, [], 'no page error');
    console.log('outliers manual e2e: Samples on while picking, rectangles in time and value, Alt+drag, clicks, Undo, Clear, the wheel, Create with interpolation, edit; by touch, one finger draws and two zoom — ok');
} finally {
    await browser.close();
    await server.close();
}
