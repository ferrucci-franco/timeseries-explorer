// The assistant puts files with different kinds of time (a calendar date and
// elapsed seconds) in plots of their own. An empty plot used to be checked
// against the file active in the list, so a command naming another file was
// refused on every plot, even a new one ("its time is of another kind. Use
// another plot"), and the model cleared and closed plots trying. And a signal
// drawn flat beside a far larger one on the same axis is named in the answer.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const dated = ['timestamp,load_kW,flag', ...Array.from({ length: 48 }, (_, h) => `2025-01-${String(1 + Math.floor(h / 24)).padStart(2, '0')} ${String(h % 24).padStart(2, '0')}:00:00,${50 + (h % 24)},${h % 2}`)];
const timed = ['time_s,level_cm', ...Array.from({ length: 60 }, (_, i) => `${i * 5},${120 - i * 0.1}`)];
const csv = (name, lines) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') });

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    // The dated file first, so the one in seconds is the active file after.
    await page.setInputFiles('#file-input', [csv('building.csv', dated)]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [csv('tank.csv', timed)]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 2, null, { timeout: 60000 });
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(({ name, args }) => window.app._aiRunner().call(name, args, { client: 'Test Assistant', connection: 'conn-1' }), { name, args });

    const state = await call('get_state', { detail: 'brief' });
    const ids = Object.fromEntries(state.result.files.map(file => [file.name, file.id]));
    const first = state.result.plots[0].id;
    const active = await page.evaluate(() => window.app.plotManager.activeFileId);
    assert.equal(active, ids['tank.csv'], 'the file in seconds is the active one');

    let answer = await call('add_signal', { plot: first, signals: [{ file: ids['building.csv'], name: 'load_kW' }] });
    assert.equal(answer.ok, true, `the dated file goes on the empty plot: ${JSON.stringify(answer.error)}`);
    answer = await call('add_signal', { plot: first, signals: [{ file: ids['tank.csv'], name: 'level_cm' }] });
    assert.equal(answer.error?.code, 'incompatible_time_axis', 'seconds still do not join a dated plot');

    const below = (await call('create_plot', { plot: first, direction: 'below' })).result.created[0];
    answer = await call('add_signal', { plot: below, signals: [{ file: ids['tank.csv'], name: 'level_cm' }] });
    assert.equal(answer.ok, true, `the file in seconds goes on a plot of its own: ${JSON.stringify(answer.error)}`);
    const third = (await call('create_plot', { plot: below, direction: 'below' })).result.created[0];
    answer = await call('add_signal', { plot: third, signals: [{ file: ids['building.csv'], name: 'load_kW' }] });
    assert.equal(answer.ok, true, `and the dated one on another new plot: ${JSON.stringify(answer.error)}`);

    await page.waitForTimeout(300);
    const axes = await page.evaluate((plots) => plots.map(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?.type || null), [first, below, third]);
    assert.deepEqual(axes.map(type => type === 'date'), [true, false, true], `each plot has its own kind of axis: ${axes}`);
    console.log('ok - files with a date and with seconds go in plots of their own, an empty plot takes either');

    // Signals far apart in size on one axis: the answer says which look flat.
    answer = await call('add_signal', { plot: third, signals: [{ file: ids['building.csv'], name: 'flag' }] });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.equal(answer.result.flattened?.length, 1, `flag (0–1) beside load (50–73) is flat: ${JSON.stringify(answer.result)}`);
    assert.match(answer.result.flattened[0], /flag/);
    assert.match(answer.result.flattened_note, /right axis/);
    assert.ok((await call('set_trace', { plot: third, signal: { file: ids['building.csv'], name: 'flag' }, axis: 'y2' })).ok);
    answer = await call('add_signal', { plot: below, signals: [{ file: ids['tank.csv'], name: 'level_cm' }] });
    assert.equal(answer.result.flattened, undefined, 'one signal alone is never flat');
    console.log('ok - a signal flattened by a far larger one on the same axis is named in the answer');
    console.log('AI mixed time e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
