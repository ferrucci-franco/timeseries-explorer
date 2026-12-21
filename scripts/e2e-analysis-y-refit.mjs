// A signal added to, or taken off, the time pane of an analysis: Y fits the
// signals drawn, as it does with no analysis on, and X keeps the zoom when one
// is added or taken off (taking one off used to re-open the histogram, the
// integral, the heatmap and the profile on the whole signal).
//
// The pane used to keep its Y range across both: a signal added with values
// outside it was drawn off screen (temp_C, 7–23, added to humidity's 47–90
// pane: a flat nothing), and taking the wide one off left the narrow one a
// flat line. Every analysis whose time pane lists signals is checked, through
// the assistant's add_signal / remove_signal, which take the legend's paths.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const rows = ['timestamp,humidity_pct,temp_C'];
for (let h = 0; h < 24 * 30; h++) {
    const at = new Date(Date.UTC(2025, 2, 1) + h * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    const temp = 15 + 7 * Math.cos(2 * Math.PI * ((h % 24) - 14) / 24);
    rows.push(`${at},${(70 - 2.5 * (temp - 15)).toFixed(3)},${temp.toFixed(3)}`);
}
const csv = { name: 'weather.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) };
const ANALYSES = (process.env.ONLY || 'none,fft,histogram,integral,trend,curve-fit,heatmap,temporal-profile').split(',');

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    for (const analysis of ANALYSES) {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await page.goto(baseUrl);
        await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
        await page.setInputFiles('#file-input', [csv]);
        await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const seen = await page.evaluate(async (analysis) => {
            const runner = window.app._aiRunner();
            const call = async (name, args) => {
                const answer = await runner.call(name, args, { client: 'e2e', connection: 'check' });
                if (!answer.ok) throw new Error(`${name}: ${answer.error.message}`);
                return answer.result;
            };
            const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
            const plot = (await call('get_state', {})).plots[0].id;
            await call('add_signal', { plot, signals: [{ file: 'f1', name: 'humidity_pct' }] });
            if (analysis !== 'none') await call('set_analysis', { plot, analysis, wait_s: 30 });
            await pause(600);
            const div = () => [...window.app.plotManager.plots.values()][0].div;
            // A zoom on the time axis, as a drag would leave it.
            const x0 = Date.UTC(2025, 2, 5), x1 = Date.UTC(2025, 2, 12);
            const iso = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
            await window.Plotly.relayout(div(), { 'xaxis.range': [iso(x0), iso(x1)] });
            await pause(300);
            const read = () => ({ y: div()._fullLayout.yaxis.range.map(Number), x: div()._fullLayout.xaxis.range.map(v => (typeof v === 'number' ? v : new Date(String(v).replace(' ', 'T') + 'Z').getTime())), raw: div()._fullLayout.xaxis.range });
            await call('add_signal', { plot, signals: [{ file: 'f1', name: 'temp_C' }] });
            await pause(1200);
            const added = read();
            await call('remove_signal', { plot, signal: { file: 'f1', name: 'humidity_pct' } });
            await pause(1200);
            return { added, removed: read(), x0, x1 };
        }, analysis);
        const near = (value, want) => Math.abs(value - want) < 3600e3;
        assert.ok(seen.added.y[0] < 8 && seen.added.y[1] > 87, `${analysis}: Y takes in the signal added (${seen.added.y})`);
        assert.ok(seen.removed.y[0] > 5 && seen.removed.y[1] < 30, `${analysis}: Y fits the one left (${seen.removed.y})`);
        assert.ok(near(seen.added.x[0], seen.x0) && near(seen.added.x[1], seen.x1), `${analysis}: X keeps the zoom once a signal is added (${JSON.stringify(seen.added.raw)})`);
        assert.ok(near(seen.removed.x[0], seen.x0) && near(seen.removed.x[1], seen.x1), `${analysis}: X keeps the zoom once a signal is removed (${JSON.stringify(seen.removed.raw)})`);
        console.log(`ok - ${analysis}: Y refits on add and remove, X keeps its zoom on both`);
        await page.close();
    }
    console.log('Analysis Y refit e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
