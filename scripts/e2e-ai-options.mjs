// The app's options and its tabs, set by an AI assistant (src/ai/commands.js)
// in the real app, as a user who cannot click them would have them set:
//
//   - set_app_options: the theme, the language, the switches of the
//     sidebar's Options (their checkboxes follow), the corner of the
//     synchronized hover, the legend (position, corner, units), and the
//     Display settings (points drawn, pan/zoom refresh, separators, the file
//     limits, where the results of data tools are kept) — the same values the
//     Display settings dialog then shows; "reset" puts the defaults back; two
//     equal separators are refused; full screen, which a browser grants only
//     on a user's click, says so in "notes".
//   - get_state with detail "full" gives every option, and the tabs.
//   - set_tab: add, rename, duplicate, move, switch (each tab keeps its own
//     plots), close a tab with signals (asked first: No keeps it), close_all
//     (asked first), and the last tab cannot be closed.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-options`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,a,b'];
for (let i = 0; i < 2000; i++) lines.push([(i * 0.01).toFixed(2), Math.sin(i / 50).toFixed(6), (i % 7).toString()].join(','));
const file = { name: 'ai-options.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';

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
    // The app starts dark in the evening (getStartupTheme follows the hour):
    // start from light, so that "dark" below is a change whatever the hour.
    await page.evaluate(() => {
        window.app.chooseLanguage('en');
        if (window.app.theme !== 'light') window.app.toggleTheme();
    });
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const full = async () => {
        const state = await call('get_state', { detail: 'full' });
        assert.ok(state.ok, JSON.stringify(state));
        return state.result;
    };

    let answer = await call('add_signal', { plot: { index: 1 }, signals: [{ name: 'a' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    let state = await full();
    assert.equal(state.options.theme, 'light');
    assert.equal(state.options.language, 'en');
    assert.deepEqual(state.tabs, [{ tab: 1, name: state.tabs[0].name, current: true }]);

    // ─── Theme, language, switches ──────────────────────────────────────
    answer = await call('set_app_options', {
        theme: 'dark', language: 'es', link_time_axes: false, hover_proximity: false, sync_hover: true,
        sync_hover_corner: 'top_right', mouse_wheel_zoom: false, slider_wheel: false,
        legend: { position: 'overlay', corner: 'bottom_right', units: true },
    });
    assert.ok(answer.ok, JSON.stringify(answer));
    let options = answer.result.options;
    assert.equal(options.theme, 'dark');
    assert.equal(options.language, 'es');
    assert.equal(options.link_time_axes, false);
    assert.equal(options.hover_proximity, false);
    assert.equal(options.sync_hover, true);
    assert.equal(options.sync_hover_corner, 'top_right');
    assert.equal(options.mouse_wheel_zoom, false);
    assert.equal(options.slider_wheel, false);
    assert.deepEqual(options.legend, { position: 'overlay', corner: 'bottom_right', units: true });
    const ui = await page.evaluate(() => ({
        dark: document.body.classList.contains('theme-dark'),
        lang: document.documentElement.lang,
        link: document.getElementById('link-time-axes').checked,
        sync: document.getElementById('sync-hover').checked,
        wheel: document.getElementById('mouse-wheel-zoom').checked,
        units: document.getElementById('legend-units').checked,
        corner: document.querySelector('#legend-corner-picker .legend-corner-btn.active')?.dataset.corner,
        hoverCorner: document.querySelector('.hover-corner-btn.active')?.dataset.corner,
        options: document.querySelector('.sidebar-options-section h3').textContent,
    }));
    assert.deepEqual({ ...ui, options: undefined }, {
        dark: true, lang: ui.lang, link: false, sync: true, wheel: false, units: true, corner: 'br', hoverCorner: 'tr', options: undefined,
    }, 'the controls show what was set');
    assert.equal(ui.options, 'Opciones', 'the app speaks Spanish');
    answer = await call('set_app_options', { legend: { position: 'right' }, theme: 'light', language: 'en' });
    assert.equal(answer.result.options.legend.position, 'right');
    assert.equal(await page.evaluate(() => document.querySelector('input[name="legend-pos"][value="right"]').checked), true);

    // ─── Display settings ───────────────────────────────────────────────
    answer = await call('set_app_options', {
        display: {
            time_points: 8000, trajectory_points: 'all', pan_zoom_refresh: 'smooth', decimal_separator: 'comma',
            thousands_separator: 'space', full_load_mb: { csv: 50, audio: 0 }, lazy_results_storage: 'memory', compact_hint_mb: 800,
        },
    });
    assert.ok(answer.ok, JSON.stringify(answer));
    let display = answer.result.options.display;
    assert.equal(display.time_points, 8000);
    assert.equal(display.trajectory_points, 'all');
    assert.equal(display.pan_zoom_refresh, 'smooth');
    assert.equal(display.decimal_separator, 'comma');
    assert.equal(display.thousands_separator, 'space');
    assert.equal(display.full_load_mb.csv, 50);
    assert.equal(display.full_load_mb.audio, 0);
    assert.equal(display.lazy_results_storage, 'memory');
    assert.equal(display.compact_hint_mb, 800);
    assert.equal(await page.evaluate(() => window.app.plotManager.relayoutRefreshMode ?? window.app.advancedSettings.panZoomRefreshMode), 'smooth');
    // The dialog shows the same.
    await page.evaluate(() => window.app.showDisplaySettings());
    const dialog = await page.evaluate(() => ({
        time: document.getElementById('timeseries-downsampling').value,
        trajectory: document.getElementById('phase-downsampling').value,
        decimal: document.getElementById('decimal-separator').value,
        csv: document.getElementById('csvFullLoadMb').value,
    }));
    assert.deepEqual(dialog, { time: '8000', trajectory: 'none', decimal: 'comma', csv: '50' });
    await page.click('.plot-settings-buttons .modal-btn-confirm');
    answer = await call('set_app_options', { display: { thousands_separator: 'comma' } });
    assert.equal(answer.ok, false, 'a comma for both separators is refused');
    assert.equal(answer.error.code, 'invalid_arguments');
    answer = await call('set_app_options', { display: { reset: true } });
    display = answer.result.options.display;
    assert.equal(display.time_points, 2000);
    assert.equal(display.trajectory_points, 4000);
    assert.equal(display.decimal_separator, 'auto');
    assert.equal(display.full_load_mb.csv, 300);
    answer = await call('set_app_options', {});
    assert.equal(answer.error.code, 'invalid_arguments');
    // A browser grants full screen only on a click of the user's.
    answer = await call('set_app_options', { fullscreen: true });
    assert.ok(answer.ok, JSON.stringify(answer));
    if (!answer.result.options.fullscreen) assert.match(answer.result.notes.join(' '), /click or a key/);

    // ─── Tabs ───────────────────────────────────────────────────────────
    answer = await call('set_tab', { action: 'add' });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.tabs.length, 2);
    assert.equal(answer.result.tabs[1].current, true);
    answer = await call('add_signal', { plot: { index: 1 }, signals: [{ name: 'b' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('set_tab', { action: 'rename', name: 'Steps' });
    assert.equal(answer.result.tabs[1].name, 'Steps');
    answer = await call('set_tab', { action: 'duplicate', tab: 2 });
    assert.equal(answer.result.tabs.length, 3);
    assert.equal(answer.result.tabs[2].current, true);
    answer = await call('set_tab', { action: 'move', tab: 3, to: 1 });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.tabs[0].current, true, 'the moved tab stays on screen');
    answer = await call('set_tab', { action: 'switch', tab: 2 });
    assert.equal(answer.result.tabs[1].current, true);
    state = await full();
    assert.deepEqual(state.plots[0].signals.map(signal => signal.name), ['a'], 'the first tab keeps its plot');
    answer = await call('set_tab', { action: 'switch', tab: 9 });
    assert.equal(answer.error.code, 'tab_not_found');
    // Close a tab with signals: asked first.
    let pending = call('set_tab', { action: 'close', tab: 3 });
    await answerConfirm(page, { yes: false, expect: /Test Assistant.*Steps/ });
    answer = await pending;
    assert.equal(answer.error.code, 'denied_by_user');
    pending = call('set_tab', { action: 'close', tab: 3 });
    await answerConfirm(page, { yes: true });
    answer = await pending;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.tabs.length, 2);
    pending = call('set_tab', { action: 'close_all' });
    await answerConfirm(page, { yes: true, expect: /all 2 tabs/ });
    answer = await pending;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.tabs.length, 1);
    answer = await call('set_tab', { action: 'close' });
    assert.equal(answer.error.code, 'last_tab');
    assert.equal(await page.evaluate(() => window.app.plotManager.files.size), 1, 'the file stays open');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('e2e ai-options: ok');
} finally {
    await browser.close();
    await server.close();
}
