// The layout commands an AI assistant calls (src/ai/commands.js), in the real
// app, as a user who cannot drag an edge would have them done:
//
//   - create_plot opens a plot on each side of another: ▶ right, ◀ left,
//     ▼ below, ▲ above, the new plot first for ◀ and ▲;
//   - get_state with detail "full" gives the layout: each plot's size in px,
//     the splits and their shares, the sidebar, the top bar, the panels;
//   - set_layout gives a plot a share of the width or the height of the split
//     it is in (what a drag of the split's handle does), and says so when no
//     split holds it that way; in the scrollable plot area a height is in px;
//     the sidebar is hidden, shown and sized; the top bar hidden and shown;
//     the Python panel opened, sized, put away and closed, its panes stacked
//     and their shares set; the Assistant panel opened, moved, sized and
//     closed; reset asks first when a plot shows signals (No: nothing
//     changes) and leaves one empty plot.
//   - Nothing given: refused.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-layout`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,a,b'];
for (let i = 0; i < 2000; i++) lines.push([(i * 0.01).toFixed(2), Math.sin(i / 50).toFixed(6), (i % 7).toString()].join(','));
const file = { name: 'ai-layout.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';
const near = (actual, expected, what, tol) => assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} vs ${expected}`);

async function answerConfirm(page, { yes, expect }) {
    await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await page.evaluate(() => document.querySelector('.modal-dialog-ai .modal-message')?.textContent || '');
    if (expect) assert.match(message, expect);
    await page.click(`.modal-dialog-ai ${yes ? '.modal-btn-confirm' : '.modal-btn-cancel'}`);
    await page.waitForFunction(() => !document.querySelector('.modal-dialog-ai'), null, { timeout: 5000 });
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const layoutNow = async () => {
        const state = await call('get_state', { detail: 'full' });
        assert.ok(state.ok, JSON.stringify(state));
        return state.result.layout;
    };

    // ─── create_plot on each side ───────────────────────────────────────
    let answer = await call('add_signal', { plot: { index: 1 }, signals: [{ name: 'a' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    const first = (await layoutNow()).plots[0].plot;
    answer = await call('create_plot', { plot: first, direction: 'left' });
    assert.ok(answer.ok, JSON.stringify(answer));
    const left = answer.result.created[0];
    assert.equal(answer.result.note, undefined, 'a plot with a signal beside it: nothing to say');
    // Beside an empty plot, the answer says it is empty (fill it or close it).
    answer = await call('create_plot', { plot: left, direction: 'below' });
    assert.match(answer.result?.note || '', /is empty too/, JSON.stringify(answer));
    await page.evaluate(id => window.app.layoutManager.closePanel(id), answer.result.created[0]);
    let layout = await layoutNow();
    assert.deepEqual(layout.splits.map(s => [s.direction, s.first, s.second]), [['side_by_side', [left], [first]]],
        '◀ puts the new plot first, side by side');
    answer = await call('create_plot', { plot: first, direction: 'above' });
    assert.ok(answer.ok, JSON.stringify(answer));
    const above = answer.result.created[0];
    layout = await layoutNow();
    assert.deepEqual(layout.plots.map(p => p.plot), [left, above, first], '▲ puts the new plot above');
    const stacked = layout.splits.find(s => s.direction === 'stacked');
    assert.deepEqual([stacked.first, stacked.second], [[above], [first]]);

    // ─── Shares of the splits ───────────────────────────────────────────
    answer = await call('set_layout', { plots: [{ plot: first, width: 0.7, height: 0.75 }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    layout = answer.result.layout;
    const side = layout.splits.find(s => s.direction === 'side_by_side');
    near(side.first_share, 0.3, 'the plot on the right takes 70 % of the width', 1e-6);
    near(layout.splits.find(s => s.direction === 'stacked').first_share, 0.25, 'and 75 % of its column', 1e-6);
    const size = id => layout.plots.find(p => p.plot === id);
    assert.ok(size(first).width_px > 2 * size(left).width_px, JSON.stringify(layout.plots));
    assert.ok(size(first).height_px > 2.5 * size(above).height_px, JSON.stringify(layout.plots));
    near(size(first).width_px + size(left).width_px, layout.plots_area.width_px, 'the two columns fill the area (less the handle)', 24);
    // The left plot spans the whole height: no stacked split holds it.
    answer = await call('set_layout', { plots: [{ plot: left, height: 0.5 }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.match(answer.result.notes.join(' '), /whole height/);
    answer = await call('set_layout', { plots: [{ plot: { index: 1 }, height_px: 400 }] });
    assert.match(answer.result.notes.join(' '), /fits the window/);
    answer = await call('set_layout', {});
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'invalid_arguments');
    answer = await call('set_layout', { plots: [{ plot: 'p_nope', width: 0.5 }] });
    assert.equal(answer.error.code, 'plot_not_found');

    // ─── The scrollable plot area: heights in px ────────────────────────
    answer = await call('set_layout', { scrollable: true, plots: [{ plot: above, height_px: 500 }, { plot: first, height_px: 300 }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    layout = answer.result.layout;
    assert.equal(layout.plots_area.scrollable, true);
    near(size(above).height_px, 500, 'the plot above is 500 px high', 3);
    near(size(first).height_px, 300, 'the plot below is 300 px high', 3);
    answer = await call('set_layout', { plots: [{ plot: first, height: 0.4 }] });
    assert.match(answer.result.notes.join(' '), /height_px/);
    // The wheel goes with it: in a plot area that scrolls it moves from one
    // plot to the next, so "Mouse wheel zoom" is turned off at the same time.
    const wheel = () => page.evaluate(() => ({
        app: window.app.mouseWheelZoom,
        box: document.getElementById('mouse-wheel-zoom').checked,
        plots: [...window.app.plotManager.plots.values()].filter(plot => plot.div?._context).map(plot => plot.div._context.scrollZoom),
        scroll: window.app.scrollablePlotArea,
        pressed: document.getElementById('scrollable-plot-area-btn').getAttribute('aria-pressed'),
    }));
    let wheelNow = await wheel();
    assert.deepEqual([wheelNow.app, wheelNow.box, wheelNow.scroll], [false, false, true], 'making the plot area scroll turns mouse wheel zoom off');
    assert.ok(wheelNow.plots.length && wheelNow.plots.every(zoom => !zoom), 'on every plot');
    answer = await call('set_layout', { scrollable: false });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.layout.plots_area.scrollable, false);
    assert.match(answer.result.notes.join(' '), /Mouse wheel zoom.*back on/, 'and fitting the window again gives it back, said in the answer');
    wheelNow = await wheel();
    assert.deepEqual([wheelNow.app, wheelNow.box], [true, true]);
    assert.ok(wheelNow.plots.every(zoom => !!zoom));
    answer = await call('set_layout', { scrollable: true });
    assert.match(answer.result.notes.join(' '), /Mouse wheel zoom was turned off.*set_app_options/, 'the answer says the zoom was turned off, and how to turn it back on');
    // Turned back on beside the scroll, as a user who wants both does: it stays.
    answer = await call('set_app_options', { mouse_wheel_zoom: true });
    assert.ok(answer.ok, JSON.stringify(answer));
    wheelNow = await wheel();
    assert.deepEqual([wheelNow.app, wheelNow.box, wheelNow.scroll], [true, true, true], 'the user can have both');
    answer = await call('set_layout', { scrollable: false });
    assert.deepEqual((await wheel()).app, true);
    // The button of the top bar does the same as the command.
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === true);
    wheelNow = await wheel();
    assert.deepEqual([wheelNow.app, wheelNow.box, wheelNow.pressed], [false, false, 'true'], 'the button turns the zoom off with the scroll on');
    // Whatever the user did with the box meanwhile, the zoom comes back with
    // the scroll off.
    const setBox = value => page.evaluate((checked) => {
        const box = document.getElementById('mouse-wheel-zoom');
        box.checked = checked;
        box.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await setBox(true);
    await setBox(false);
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === false);
    wheelNow = await wheel();
    assert.deepEqual([wheelNow.app, wheelNow.box, wheelNow.pressed], [true, true, 'false'], 'turning the scroll off gives the zoom back');
    assert.ok(wheelNow.plots.every(zoom => !!zoom));
    // A zoom that was off before the scroll was the user's choice: it stays off.
    await setBox(false);
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === true);
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === false);
    assert.deepEqual((await wheel()).app, false, 'a zoom the user had turned off before is not turned on');
    await setBox(true);
    // A saved session remembers that it was the scroll that turned the zoom off.
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === true);
    const saved = await page.evaluate(() => {
        const settings = window.app._captureSessionSettings();
        const kept = { scroll: settings.scrollablePlotArea, zoom: settings.mouseWheelZoom, byScroll: settings.wheelZoomOffByScroll };
        // As a session opened later does: the flag in memory is gone by then.
        window.app._wheelZoomOffByScroll = false;
        window.app._applySessionSettings(settings);
        return kept;
    });
    assert.deepEqual(saved, { scroll: true, zoom: false, byScroll: true });
    await page.waitForFunction(() => window.app.scrollablePlotArea === true);
    await page.click('#scrollable-plot-area-btn');
    await page.waitForFunction(() => window.app.scrollablePlotArea === false);
    assert.deepEqual((await wheel()).app, true, 'and the zoom comes back when the scroll of a restored session is turned off');

    // ─── Sidebar and top bar ────────────────────────────────────────────
    answer = await call('set_layout', { sidebar: { width_px: 420 } });
    near(answer.result.layout.sidebar.width_px, 420, 'the sidebar is 420 px wide', 2);
    answer = await call('set_layout', { sidebar: { width_px: 5000 } });
    assert.equal(answer.ok, false, 'a width past 600 px is refused');
    answer = await call('set_layout', { sidebar: { visible: false }, top_bar: { visible: false } });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.layout.sidebar.visible, false);
    assert.equal(answer.result.layout.top_bar.visible, false);
    assert.equal(await page.evaluate(() => document.getElementById('sidebar').classList.contains('hidden')), true);
    answer = await call('set_layout', { sidebar: { visible: true }, top_bar: { visible: true } });
    assert.equal(answer.result.layout.sidebar.visible, true);
    assert.equal(answer.result.layout.top_bar.visible, true);

    // ─── The Python panel ───────────────────────────────────────────────
    if (await page.evaluate(() => window.app._pythonIsOffered())) {
        answer = await call('set_layout', { python_panel: { open: true, height_px: 330, layout: 'stacked', stack: [0.6, 0.3] } });
        assert.ok(answer.ok, JSON.stringify(answer));
        let dock = answer.result.layout.python_panel;
        assert.equal(dock.open, true);
        near(dock.height_px, 330, 'the Python panel is 330 px high', 3);
        assert.equal(dock.layout, 'stacked');
        assert.deepEqual(dock.stack, [0.6, 0.3]);
        answer = await call('set_layout', { python_panel: { layout: 'columns', columns: [0.4, 0.2, 0.2], editor: false } });
        assert.ok(answer.ok, JSON.stringify(answer));
        dock = answer.result.layout.python_panel;
        assert.equal(dock.layout, 'columns');
        assert.equal(dock.editor, false);
        assert.deepEqual(dock.columns, [0.5, 0.25, 0.25]);
        answer = await call('set_layout', { python_panel: { view: 'minimised', editor: true } });
        assert.equal(answer.result.layout.python_panel.view, 'minimised');
        answer = await call('set_layout', { python_panel: { view: 'normal' } });
        assert.equal(answer.result.layout.python_panel.view, 'normal');
        answer = await call('set_layout', { python_panel: { open: false } });
        assert.deepEqual(answer.result.layout.python_panel, { open: false });
    } else {
        console.log('e2e ai-layout: Python is not offered here; its panel is not checked');
    }

    // ─── The Assistant panel ────────────────────────────────────────────
    answer = await call('set_layout', { assistant_panel: { x_px: 100, y_px: 120, width_px: 420, height_px: 500 } });
    assert.ok(answer.ok, JSON.stringify(answer));
    const chat = answer.result.layout.assistant_panel;
    assert.equal(chat.open, true, 'sizing the panel opens it');
    near(chat.x_px, 100, 'left', 2);
    near(chat.y_px, 120, 'top', 2);
    near(chat.width_px, 420, 'width', 2);
    near(chat.height_px, 500, 'height', 2);
    answer = await call('set_layout', { assistant_panel: { open: false } });
    assert.equal(answer.result.layout.assistant_panel, undefined, 'closed, it is not in the layout');

    // ─── reset: asked first, as plots show signals ──────────────────────
    let pending = call('set_layout', { reset: true });
    await answerConfirm(page, { yes: false, expect: /Test Assistant.*one empty plot/ });
    answer = await pending;
    assert.equal(answer.error.code, 'denied_by_user');
    assert.equal((await layoutNow()).plots.length, 3, 'No: the plots stay');
    pending = call('set_layout', { reset: true });
    await answerConfirm(page, { yes: true });
    answer = await pending;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.layout.plots.length, 1);
    assert.deepEqual(answer.result.layout.splits, []);
    // One empty plot: reset again asks nothing.
    answer = await call('set_layout', { reset: true });
    assert.ok(answer.ok, JSON.stringify(answer));

    assert.deepEqual(errors, [], 'no page errors');
    console.log('e2e ai-layout: ok');
} finally {
    await browser.close();
    await server.close();
}
