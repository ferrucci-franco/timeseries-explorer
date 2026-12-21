// A 2D plot switched from lines to points keeps its view. Points on a long
// pair turn the trace into WebGL, which replots, and Plotly's autorange then
// took in the origin cross: the data, far from (0, 0), ended in a corner.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const rows = ['t,humidity,temp', ...Array.from({ length: 6000 }, (_, i) => `${i},${70 + 15 * Math.sin(i / 50)},${15 - 5 * Math.sin(i / 50) + 0.3 * Math.cos(i / 7)}`)];
const file = { name: 'pair.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n') + '\n') };

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(({ name, args }) => window.app._aiRunner().call(name, args, { client: 'Test Assistant', connection: 'conn-1' }), { name, args });
    const plot = (await call('get_state', { detail: 'brief' })).result.plots[0].id;
    assert.ok((await call('set_plot_type', { plot, type: 'phase2d' })).ok);
    assert.ok((await call('add_signal', { plot, pairs: [{ x: { file: 'f1', name: 'humidity' }, y: { file: 'f1', name: 'temp' } }] })).ok);
    const view = () => page.evaluate((id) => {
        const div = window.app.plotManager.plots.get(id).div;
        return { x: div._fullLayout.xaxis.range, y: div._fullLayout.yaxis.range, type: div.data[0].type };
    }, plot);
    await page.waitForTimeout(300);
    const before = await view();
    assert.ok(before.x[0] > 40 && before.y[0] > 5, `fitted to the data: ${JSON.stringify(before)}`);
    for (const mode of ['markers', 'lines+markers', 'lines']) {
        await page.evaluate(({ id, mode }) => window.app.plotManager._setPhase2dDisplayMode(id, mode), { id: plot, mode });
        await page.waitForTimeout(300);
        const after = await view();
        assert.deepEqual([after.x, after.y], [before.x, before.y], `${mode} (${after.type}): the view stays`);
    }
    console.log('ok - lines, points and both keep the 2D view; (0, 0) does not pull it out');
    console.log('2D display view e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
