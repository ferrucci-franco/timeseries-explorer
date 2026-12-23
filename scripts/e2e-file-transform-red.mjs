// The time/transform button of a file whose transform was changed is red, and
// stays red without the pointer over it — on the selected row too, with its
// panel open or closed. (On the selected, blue row the white button rules
// outranked the red ones, so it turned red only on hover.) A file with no
// change keeps the plain button. In a real browser.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:file-transform-red`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const csv = (name) => {
    const lines = ['t,v'];
    for (let i = 0; i < 200; i++) lines.push(`${i * 0.1},${Math.sin(i / 7).toFixed(4)}`);
    return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
};

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const errors = [];
try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [csv('one.csv'), csv('two.csv')]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 2, null, { timeout: 60000 });
    const ids = await page.evaluate(() => [...window.app.plotManager.files.keys()]);

    // The button's colours, with the pointer far from it.
    const look = async (fileId) => {
        await page.mouse.move(1300, 850);
        await page.waitForTimeout(250);
        return page.evaluate((fileId) => {
            const row = [...document.querySelectorAll('.file-entry')].find(r => r.dataset.fileId === fileId);
            const btn = row?.querySelector('.file-entry-transform');
            const style = btn ? getComputedStyle(btn) : null;
            return {
                active: row?.classList.contains('active'),
                transformed: row?.classList.contains('transformed'),
                open: btn?.getAttribute('aria-expanded') === 'true',
                border: style?.borderTopColor,
                color: style?.color,
            };
        }, fileId);
    };
    const RED = 'rgb(211, 47, 47)';
    const isRed = (s) => s.border === RED && s.color === RED;

    // Before any change: not red.
    await page.evaluate(id => window.app.setActiveFile(id), ids[0]);
    let s = await look(ids[0]);
    assert.ok(s.active && !s.transformed && !isRed(s), `no change, no red (${JSON.stringify(s)})`);

    // A change on the selected file: red, at rest.
    await page.evaluate(id => {
        window.app._updateFileTransform(id, { gain: '2' });
        window.app.setActiveFile(id);
    }, ids[0]);
    await page.waitForFunction(id => [...document.querySelectorAll('.file-entry')].find(r => r.dataset.fileId === id)?.classList.contains('transformed'), ids[0]);
    s = await look(ids[0]);
    assert.ok(s.active && s.transformed && isRed(s), `selected and changed: red without hover (${JSON.stringify(s)})`);

    // Its panel open: still red.
    await page.evaluate(id => [...document.querySelectorAll('.file-entry')].find(r => r.dataset.fileId === id).querySelector('.file-entry-transform').click(), ids[0]);
    await page.waitForTimeout(300);
    s = await look(ids[0]);
    assert.ok(s.open && isRed(s), `selected, changed, panel open: red (${JSON.stringify(s)})`);
    await page.evaluate(id => [...document.querySelectorAll('.file-entry')].find(r => r.dataset.fileId === id).querySelector('.file-entry-transform').click(), ids[0]);
    await page.waitForTimeout(300);

    // Another file selected: the changed one, unselected, stays red; the
    // selected one, unchanged, is not.
    await page.evaluate(id => window.app.setActiveFile(id), ids[1]);
    await page.waitForTimeout(300);
    s = await look(ids[0]);
    assert.ok(!s.active && isRed(s), `unselected and changed: red (${JSON.stringify(s)})`);
    s = await look(ids[1]);
    assert.ok(s.active && !isRed(s), `selected and unchanged: not red (${JSON.stringify(s)})`);

    assert.deepEqual(errors, [], 'no page errors');
    console.log('file transform red e2e: a changed file\'s button is red at rest, selected or not, open or closed — ok');
} finally {
    await browser.close();
    await server.close();
}
