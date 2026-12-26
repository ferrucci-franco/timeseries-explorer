// A dashboard and a state animation, run by an AI assistant
// (src/ai/commands.js) in the real app, as a user who cannot click them
// would have them run:
//
//   - add_signal: the cards of a dashboard; the state variables of an
//     animation (two, from one file; the derivatives found by name).
//   - set_dashboard: card size, an instant instead of the last value, a
//     card's title, description, background, decimals, span and place, a
//     separator added, edited and removed; get_analysis_result reads the
//     values the cards show; remove_signal takes a card off.
//   - set_animation: speed, the checkboxes of its bar, a frame by its time
//     (paused), play and pause; get_analysis_result gives the state there.
//   - remove_signal takes a pair off a 2D plot by its number.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-dashboard-anim`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,x,y,der(x),der(y),k'];
for (let i = 0; i <= 1000; i++) {
    const t = i * 0.01;
    lines.push([t.toFixed(2), Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), i].map(v => (typeof v === 'number' ? +v.toFixed(6) : v)).join(','));
}
const file = { name: 'ai-dashboard.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
    };

    let state = await ok('get_state', {});
    const plot1 = state.plots[0].id;

    // ─── A dashboard ─────────────────────────────────────────────────────
    await ok('set_plot_type', { plot: plot1, type: 'dashboard' });
    await ok('add_signal', { plot: plot1, signals: [{ name: 'x' }, { name: 'y' }, { name: 'k' }] });
    let result = await ok('get_analysis_result', { plot: plot1 });
    assert.equal(result.follow, true);
    assert.deepEqual(result.cards.map(c => c.signal.name), ['x', 'y', 'k']);
    assert.equal(result.cards[2].value, 1000, 'the last value');
    result = await ok('set_dashboard', { plot: plot1, size: 'l', time: 2.505 });
    assert.equal(result.size, 'l');
    assert.equal(result.follow, false);
    assert.equal(result.time, 2.505);
    result = await ok('get_analysis_result', { plot: plot1 });
    assert.equal(result.cards[2].value, 250, 'the sample at or before the instant');
    assert.equal(result.cards[2].time, 2.5);
    assert.equal(await page.evaluate(() => document.querySelector('.dashboard-grid').classList.contains('size-l')), true);
    result = await ok('set_dashboard', {
        plot: plot1,
        cards: [{ signal: { name: 'k' }, title: 'Counter', description: 'rows so far', background: '#FFCDD2', decimals: 2, span: 2, position: 1 }],
        separators: [{ action: 'add', title: 'Position', before: { name: 'x' } }],
    });
    assert.deepEqual(result.items.map(i => i.card ? i.signal.name : `sep:${i.title}`), ['k', 'sep:Position', 'x', 'y']);
    const counter = result.items[0];
    assert.deepEqual([counter.title, counter.description, counter.background, counter.decimals, counter.span],
        ['Counter', 'rows so far', '#ffcdd2', '2', 2]);
    assert.equal(await page.evaluate(() => document.querySelector('.dashboard-card .dashboard-card-number').textContent), '250.00');
    result = await ok('set_dashboard', { plot: plot1, separators: [{ action: 'edit', separator: 1, title: 'Circle', background: '#bbdefb' }] });
    assert.deepEqual([result.items[1].title, result.items[1].background], ['Circle', '#bbdefb']);
    result = await ok('set_dashboard', { plot: plot1, separators: [{ action: 'remove', separator: 1 }], follow: true });
    assert.equal(result.items.filter(i => i.separator).length, 0);
    assert.equal(result.follow, true);
    await refused('set_dashboard', { plot: plot1, separators: [{ action: 'remove', separator: 3 }] }, 'invalid_arguments');
    await refused('set_dashboard', { plot: plot1, cards: [{ signal: { name: 'der(x)' }, title: 'no' }] }, 'signal_not_in_plot');
    result = await ok('remove_signal', { plot: plot1, signal: { name: 'y' } });
    assert.deepEqual(result.signals.map(s => s.name), ['k', 'x']);

    // ─── A state animation ───────────────────────────────────────────────
    const anim = (await ok('create_plot', { direction: 'right' })).created[0];
    result = await ok('set_plot_type', { plot: anim, type: 'state-anim-2' });
    assert.match(result.note, /add_signal/);
    await refused('add_signal', { plot: anim, signals: [{ name: 'x' }] }, 'invalid_arguments');
    result = await ok('add_signal', { plot: anim, signals: [{ name: 'x' }, { name: 'y' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative]), [['x', 'der(x)'], ['y', 'der(y)']]);
    assert.equal(result.frames, 1001);
    result = await ok('set_animation', { plot: anim, speed: 0.25, show: { trace: false, normalize_dx: false, zoom_on_x: true } });
    assert.equal(result.speed, 0.25);
    assert.deepEqual([result.show.trace, result.show.normalize_dx, result.show.zoom_on_x, result.show.full_trajectory], [false, false, true, true]);
    assert.equal(await page.evaluate(id => document.querySelector(`.layout-panel[data-id="${id}"] .sa-chk-trace`).checked, anim), false, 'the checkbox follows');
    result = await ok('set_animation', { plot: anim, time: 1.5 });
    // A file in memory plays its own rows: nothing to say about them. (A file in
    // memory-saving mode says which it plays: e2e:state-derivative.)
    assert.equal(result.rows, undefined);
    result = await ok('set_animation', { plot: anim, read_file: true });
    assert.equal(result.rows, undefined, 'read_file has nothing to read for a file in memory');
    result = await ok('set_animation', { plot: anim, time: 1.5 });
    assert.equal(result.frame, 150);
    assert.equal(result.time, 1.5);
    assert.equal(result.playing, false);
    result = await ok('get_analysis_result', { plot: anim });
    assert.ok(Math.abs(result.values[0].value - Math.cos(1.5)) < 1e-5, JSON.stringify(result.values));
    assert.ok(Math.abs(result.values[1].derivative - Math.cos(1.5)) < 1e-5);
    result = await ok('set_animation', { plot: anim, play: true });
    assert.equal(result.playing, true);
    await page.waitForTimeout(400);
    result = await ok('set_animation', { plot: anim, play: false });
    assert.equal(result.playing, false);
    assert.ok(result.frame > 150, `it played on: frame ${result.frame}`);
    await refused('set_animation', { plot: anim, play: true, time: 0 }, 'invalid_arguments');
    await refused('set_animation', { plot: plot1, play: true }, 'not_available_in_mode');

    // ─── Where dx/dt reads each derivative ───────────────────────────────
    // The file names them: "file". Then computed, another signal, none, and
    // back to what the file gives.
    result = await ok('set_animation', { plot: anim, time: 1.5 });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from, v.derivative_chosen]),
        [['x', 'der(x)', 'file', undefined], ['y', 'der(y)', 'file', undefined]]);
    result = await ok('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'computed' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from, v.derivative_chosen]),
        [['x', null, 'computed', true], ['y', 'der(y)', 'file', undefined]]);
    assert.equal(await page.evaluate(id => document.querySelector(`.layout-panel[data-id="${id}"] .sa-der-chip .sa-der-tag`).textContent, anim), 'computed', 'the bar follows');
    result = await ok('get_analysis_result', { plot: anim });
    assert.ok(Math.abs(result.values[0].derivative - (-Math.sin(1.5))) < 1e-3, `the computed derivative of x at 1.5: ${JSON.stringify(result.values)}`);
    result = await ok('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'signal', signal: 'k' }, { variable: 'y', source: 'none' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from, v.derivative_chosen]),
        [['x', 'k', 'signal', true], ['y', null, 'none', true]]);
    assert.match(result.note, /y has no derivative.*the arrow of dx\/dt is not drawn/);
    result = await ok('get_analysis_result', { plot: anim });
    assert.equal(result.values[0].derivative, 150, 'the signal chosen is read');
    assert.equal(result.values[1].derivative, undefined, 'no derivative for y');
    assert.equal(await page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()].find(p => p.mode === 'state-anim');
        return (plot.div.layout.annotations || []).some(a => a.arrowcolor === '#9c27b0');
    }), false, 'no arrow of dx/dt without a derivative for y');
    // Refused whole: nothing of a call with one wrong item is applied.
    await refused('set_animation', { plot: anim, derivatives: [{ variable: 'y', source: 'computed' }, { variable: 'k', source: 'none' }] }, 'signal_not_found');
    await refused('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'signal', signal: 'nope' }] }, 'signal_not_found');
    await refused('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'signal' }] }, 'invalid_arguments');
    await refused('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'none', signal: 'k' }] }, 'invalid_arguments');
    await refused('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'signal', signal: 'x' }] }, 'not_plottable');
    result = await ok('get_state', {});
    const shown = result.plots.find(p => p.id === anim);
    assert.ok(JSON.stringify(shown).includes('"derivative_from":"none"'), `get_state says where each derivative is read: ${JSON.stringify(shown)}`);
    result = await ok('set_animation', { plot: anim, derivatives: [{ variable: 'x', source: 'auto' }, { variable: 'y', source: 'auto' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from, v.derivative_chosen]),
        [['x', 'der(x)', 'file', undefined], ['y', 'der(y)', 'file', undefined]]);
    // A state variable the file names no derivative of: the signal whose
    // values are its derivative is found ("match"), else it is computed.
    result = await ok('add_signal', { plot: anim, signals: [{ name: 'y' }, { name: 'k' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from]), [['y', 'der(y)', 'file'], ['k', null, 'computed']]);
    result = await ok('add_signal', { plot: anim, signals: [{ name: 'der(x)' }, { name: 'k' }] });
    assert.deepEqual(result.state.map(v => [v.name, v.derivative, v.derivative_from]), [['der(x)', null, 'computed'], ['k', null, 'computed']],
        'nothing in the file is the derivative of der(x) = −sin t … except −x, which is not a signal');
    result = await ok('add_signal', { plot: anim, signals: [{ name: 'x' }, { name: 'y' }] });

    // ─── A pair taken off a 2D plot ──────────────────────────────────────
    const p2d = (await ok('create_plot', { direction: 'below' })).created[0];
    await ok('set_plot_type', { plot: p2d, type: 'phase2d' });
    await ok('add_signal', { plot: p2d, pairs: [{ x: { name: 'x' }, y: { name: 'y' } }, { x: { name: 'k' }, y: { name: 'x' } }] });
    await refused('remove_signal', { plot: p2d, signal: { name: 'x' } }, 'invalid_arguments');
    result = await ok('remove_signal', { plot: p2d, pair: 1 });
    assert.deepEqual(result.removed, { file: result.signals[0].file, x: 'x', y: 'y' });
    assert.deepEqual(result.signals.map(s => [s.pair, s.x, s.y]), [[1, 'k', 'x']]);

    await page.waitForTimeout(300);
    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    console.log('AI dashboard and animation e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
