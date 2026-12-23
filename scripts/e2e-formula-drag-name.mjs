// A variable dragged from the tree into a formula box arrives as a formula
// writes it: between backticks where its name needs them (`flow rate`,
// `grid:x1`), bare where it does not (T_in) — as the formula editor's own
// chips have always done. The drop used to bring the bare name, which a
// formula then could not read. Dropped on a panel, the same drag still plots
// the variable. In a real browser.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:formula-drag-name`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,flow rate,T_in,grid:x1'];
for (let i = 0; i < 100; i++) lines.push(`${i},${(i % 7) / 3},${20 + i / 10},${Math.sin(i / 5).toFixed(4)}`);

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const errors = [];
try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [{ name: 'names.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') }]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    await page.click('#derived-toggle');
    await page.waitForSelector('#derived-form:not(.collapsed) #derived-formula');

    const row = name => page.locator(`#variables-tree .tree-item[data-var-name="${name}"]`).first();
    const dropInFormula = async (name) => {
        await page.fill('#derived-formula', '');
        await row(name).dragTo(page.locator('#derived-formula'));
        await page.waitForTimeout(200);
        return page.inputValue('#derived-formula');
    };
    assert.equal(await dropInFormula('flow rate'), '`flow rate`', 'a name with a space arrives between backticks');
    assert.equal(await dropInFormula('grid:x1'), '`grid:x1`', 'and one with a colon');
    assert.equal(await dropInFormula('T_in'), 'T_in', 'a plain name arrives bare');

    // The same drag onto a panel still plots the variable: the DataTransfer
    // the tree fills on dragstart, dropped on the panel (its own payload, not
    // the text a formula box takes).
    const carried = await page.evaluate(() => {
        const dt = new DataTransfer();
        const item = document.querySelector('#variables-tree .tree-item[data-var-name="flow rate"]');
        item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const panel = document.querySelector('.layout-panel');
        const box = panel.getBoundingClientRect();
        const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
        panel.dispatchEvent(new DragEvent('dragover', at));
        panel.dispatchEvent(new DragEvent('drop', at));
        item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return { text: dt.getData('text/plain'), payload: JSON.parse(dt.getData('application/x-openmodelica-variables')).names };
    });
    assert.equal(carried.text, '`flow rate`', 'the drag carries the quoted name as text');
    assert.deepEqual(carried.payload, ['flow rate'], 'and the plain name in its own payload');
    await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.some(trace => trace.varName === 'flow rate')), null, { timeout: 10000 });

    assert.deepEqual(errors, [], 'no page errors');
    console.log('formula drag name e2e: a dragged name arrives as a formula writes it; a panel still plots it — ok');
} finally {
    await browser.close();
    await server.close();
}
