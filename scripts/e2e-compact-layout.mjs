// End-to-end check of the phone layout (docs/phone-web-specification.md):
// the app bar, the bottom navigation and its sheets, tap-to-plot, FFT with its
// options in the Analyze sheet, the CSV parsing dialog on a phone, Back closing
// sheets instead of leaving the site, rotation keeping the session, and the
// desktop layout left untouched on a large window.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:compact-layout`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

function makeCsv() {
    const lines = ['time,voltage,current,temp'];
    for (let i = 0; i < 2000; i++) {
        const t = i / 100;
        lines.push(`${t.toFixed(3)},${Math.sin(2 * Math.PI * 1.5 * t).toFixed(5)},${(0.5 * Math.cos(2 * Math.PI * 4 * t)).toFixed(5)},${(20 + t / 5).toFixed(3)}`);
    }
    return { name: 'signals.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}

// A sheet scrolls up and down, never sideways: a finger that drifts on the way
// down should not slide the whole sheet off the screen's edge. Lists what pokes
// out past the sheet's right edge, and whether the body can scroll sideways.
const sidewaysProblems = page => page.evaluate(() => {
    const body = document.querySelector('.compact-sheet-body');
    if (!body) return ['no sheet'];
    const problems = [];
    if (body.scrollWidth > body.clientWidth + 1) problems.push(`the sheet is ${body.scrollWidth - body.clientWidth} px wider than the screen`);
    const right = body.getBoundingClientRect().right;
    for (const el of body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || el.closest('svg')) continue;
        // Report where it starts: the first one out past a parent that fits.
        if (r.right > right + 1 && el.parentElement.getBoundingClientRect().right <= right + 1) {
            problems.push(`${el.tagName}.${el.className} ends ${Math.round(r.right - right)} px past the edge`);
        }
    }
    return problems.slice(0, 12);
});

// The plot's corner buttons are drawn above the cursor and hover lines (#370).
// Each line is laid through the middle of each button in turn, and asked what
// is on top there. Both overlays let the pointer through, which is also what
// elementFromPoint skips, so for the question they are made to take it.
const linesUnderCornerButtons = (page, panelId) => page.evaluate(async (id) => {
    const pm = window.app.plotManager;
    const plot = pm.plots.get(id);
    const div = plot.div;
    const r = div.getBoundingClientRect();
    const xa = div._fullLayout.xaxis;
    const saved = { a: plot.cursors.a, b: plot.cursors.b };
    const probe = document.createElement('style');
    probe.textContent = '.cursor-plot-overlay, .cursor-plot-overlay *, .hover-plot-overlay, .hover-plot-overlay * { pointer-events: auto !important; }';
    document.head.appendChild(probe);
    const name = el => (el ? `${el.tagName}.${el.className?.baseVal ?? el.className}` : 'nothing');
    const buttons = [...div.querySelectorAll('.compact-fit-group:not([hidden]) .compact-fit-btn:not([hidden]), .legend-toggle-btn, .analysis-fit-group:not([hidden]) button')]
        .filter(btn => btn.getBoundingClientRect().width > 0);
    const wrong = [];
    try {
        for (const btn of buttons) {
            const b = btn.getBoundingClientRect();
            const x = b.left + b.width / 2;
            const y = b.top + b.height / 2;
            const value = xa.p2l(x - r.left - xa._offset);
            const label = btn.dataset.axis || btn.className;
            plot.cursors.a = value;
            plot.cursors.b = value;
            pm._renderCursorOverlay(plot, { force: true });
            const overCursor = document.elementFromPoint(x, y);
            if (!btn.contains(overCursor)) wrong.push(`${label}: a cursor line (${name(overCursor)})`);
            const cursorOverlay = div.querySelector('.cursor-plot-overlay');
            cursorOverlay.style.visibility = 'hidden';
            pm._renderHoverOverlay(plot, value);
            const overHover = document.elementFromPoint(x, y);
            if (!btn.contains(overHover)) wrong.push(`${label}: the hover line (${name(overHover)})`);
            pm._hideHoverOverlay(plot);
            cursorOverlay.style.visibility = '';
        }
    } finally {
        probe.remove();
        plot.cursors.a = saved.a;
        plot.cursors.b = saved.b;
        pm._renderCursorOverlay(plot, { force: true });
    }
    return { count: buttons.length, wrong };
}, panelId);

// An analysis' status line ("FFT ready (2,000 samples)") and the plot's corner
// buttons (the legend's, A|B, the fits) never share a pixel: the line used to
// be laid over the top of the time pane, under those buttons.
const statusOverCornerButtons = page => page.evaluate(() => {
    const panel = document.querySelector('.compact-active-panel');
    const shown = (el) => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden';
    };
    const statuses = [...panel.querySelectorAll('.fft-status, .hist-status, .heatmap-status')]
        .filter(el => shown(el) && el.textContent.trim());
    const buttons = [...panel.querySelectorAll('.compact-fit-btn, .legend-toggle-btn')].filter(shown);
    const right = panel.getBoundingClientRect().right;
    const problems = [];
    for (const status of statuses) {
        const a = status.getBoundingClientRect();
        if (a.right > right + 1) problems.push(`"${status.textContent.trim()}" runs ${Math.round(a.right - right)} px past the screen`);
        for (const btn of buttons) {
            const b = btn.getBoundingClientRect();
            if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
                problems.push(`"${status.textContent.trim()}" is over ${btn.dataset.axis || btn.className}`);
            }
        }
    }
    return { statuses: statuses.length, buttons: buttons.length, problems };
});
const assertStatusClear = async (page, label, { buttons = 1 } = {}) => {
    const found = await statusOverCornerButtons(page);
    assert.ok(found.statuses >= 1, `${label}: its status line is on screen`);
    assert.ok(found.buttons >= buttons, `${label}: the corner buttons are on screen (${found.buttons})`);
    assert.deepEqual(found.problems, [], `${label}: the status line is clear of the corner buttons`);
};

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const shots = process.env.SHOTS_DIR;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/compact-${name}.png` }); };

try {
    // ── No desktop flash while the app loads ────────────────────────────────
    // The app's code (Plotly included) takes a moment on a phone; until it
    // runs, the page must already be the phone layout, not the desktop one.
    {
        const boot = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const bootPage = await boot.newPage();
        await bootPage.route('**/app.js', async route => {
            await new Promise(resolve => setTimeout(resolve, 2500));
            await route.continue();
        });
        await bootPage.goto(baseUrl, { waitUntil: 'commit' });
        await bootPage.waitForSelector('#drop-zone', { state: 'attached' });
        await bootPage.waitForTimeout(300);
        assert.equal(await bootPage.evaluate(() => typeof window.app), 'undefined', 'the app has not started yet');
        assert.equal(await bootPage.evaluate(() => document.documentElement.classList.contains('compact')), true, 'yet the page is already the phone layout');
        assert.equal(await bootPage.locator('.top-bar').isVisible(), false, 'no desktop top bar flashes');
        assert.equal(await bootPage.locator('#sidebar').isVisible(), false, 'no desktop sidebar flashes');
        if (shots) await bootPage.screenshot({ path: `${shots}/compact-boot.png` });
        await bootPage.waitForFunction(() => window.app?.plotManager, null, { timeout: 60000 });
        assert.equal(await bootPage.locator('#compact-nav').isVisible(), true, 'and the app takes over without a flip');
        await boot.close();
    }

    // ── Phone, upright ──────────────────────────────────────────────────────
    const context = await browser.newContext({
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); if (process.env.STACKS) console.log('STACK', e.stack); });
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));

    const state = () => page.evaluate(() => {
        const app = window.app;
        const panelId = app._compactActivePanelId();
        const plot = app.plotManager.plots.get(panelId);
        return {
            cls: document.documentElement.className,
            sheet: app._compact.sheet,
            mode: plot?.mode,
            traces: (plot?.traces || []).map(t => t.varName),
            panels: app._compactPanelIds().length,
            appBar: document.querySelector('.compact-plot-selector-label')?.textContent,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
    });

    let s = await state();
    assert.match(s.cls, /\bcompact\b/, 'a phone gets the compact layout');
    assert.equal(s.overflow, false, 'nothing is wider than the screen');
    assert.equal(await page.locator('.top-bar').isVisible(), false, 'the desktop top bar is gone');
    assert.equal(await page.locator('#compact-nav').isVisible(), true, 'the bottom navigation is shown');
    assert.equal(await page.locator('#sidebar').isVisible(), false, 'the sidebar waits for the Data sheet');
    assert.equal(await page.locator('.compact-try-example').isVisible(), true, 'the empty state offers an example');

    assert.equal(
        await page.evaluate(() => getComputedStyle(document.body).userSelect || getComputedStyle(document.body).webkitUserSelect),
        'none',
        'a finger held down does not select text',
    );

    await page.setInputFiles('#file-input', [makeCsv()]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });

    // ── The empty plot speaks the phone's language ──────────────────────────
    const placeholderText = await page.locator('.compact-active-panel .layout-panel-placeholder').innerText();
    assert.doesNotMatch(placeholderText, /Ctrl|Shift|[Dd]rop/, 'no drag, Ctrl or Shift instructions on a phone');
    await page.locator('.compact-active-panel .compact-placeholder-btn').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'data');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);

    // ── A large dialog takes the screen, with a ✕ ───────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="data"]').click();
    await page.locator('#variables-tree .tree-item[data-var-name="time"]').click();
    await page.waitForSelector('.modal-overlay.compact-fullscreen-overlay .compact-dialog-close');
    const box = await page.locator('.compact-fullscreen-dialog').boundingBox();
    assert.ok(box.width >= 389 && box.height >= 843, 'the time-axis inspector fills the screen');
    await page.locator('.compact-dialog-close').click();
    await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
    await page.locator('.compact-sheet-close').click();

    // ── Data: tap to plot, tap again to remove ──────────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="data"]').click();
    await page.waitForFunction(() => document.querySelector('.compact-sheet #sidebar'));
    const leaf = name => page.locator(`#variables-tree .tree-item[data-var-name="${name}"]`);
    assert.match(await page.locator('.compact-data-target').innerText(), /Signals you tap go to:/, 'Data says which plot a tap goes to');
    assert.equal(await page.locator('.compact-target-chip.is-active').innerText(), 'Plot 1', 'as a chip, even when it is the only plot');
    assert.equal(await page.locator('.compact-target-chip').count(), 1);
    await leaf('voltage').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 1);
    assert.equal(await page.locator('.compact-toast.is-shown').innerText(), 'Added to plot 1: voltage', 'and what a tap did');
    await page.waitForFunction(() => document.querySelector('#variables-tree .tree-item[data-var-name="voltage"]')?.classList.contains('compact-on-plot'));
    await leaf('voltage').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 0);
    await leaf('voltage').click();
    await leaf('current').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 2);
    s = await state();
    assert.deepEqual(s.traces, ['voltage', 'current'], 'a tap puts a signal on the plot, a second tap takes it off');
    {
        const fonts = await page.evaluate(() => {
            const div = document.querySelector('.compact-active-panel .js-plotly-plot');
            const size = sel => parseFloat(div?.querySelector(sel)?.style.fontSize);
            return { tick: size('.xtick text'), xTitle: size('.g-xtitle text') };
        });
        assert.deepEqual(fonts, { tick: 12, xTitle: 12 }, 'plot text is a little larger on a phone');
        const gap = await page.evaluate(() => {
            const div = document.querySelector('.compact-active-panel .js-plotly-plot');
            const r = el => el.getBoundingClientRect();
            const tickBottom = Math.max(...[...div.querySelectorAll('.xtick text')].map(el => r(el).bottom));
            const title = r(div.querySelector('.g-xtitle text'));
            return { below: title.top - tickBottom, edge: r(div).bottom - title.bottom };
        });
        assert.ok(gap.below >= 6, `the X title stands clear of the tick labels (${gap.below} px)`);
        assert.ok(gap.edge >= 0, 'and stays inside the plot');
    }
    {
        const edge = await page.evaluate(() => {
            const panel = document.querySelector('.compact-active-panel');
            const r = panel.getBoundingClientRect();
            return { left: r.left, right: r.right, width: innerWidth, radius: getComputedStyle(panel).borderTopLeftRadius };
        });
        assert.ok(edge.left === 0 && edge.right === edge.width && edge.radius === '0px', `the plot runs edge to edge (${JSON.stringify(edge)})`);
    }
    await shot(page, 'data');

    // ── Back closes the sheet and stays on the page ─────────────────────────
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.equal(await page.evaluate(() => window.app.plotManager.files.size), 1, 'Back did not leave the app');
    assert.equal(await page.locator('#sidebar').isVisible(), false, 'the sidebar went back where it came from');

    // ── On the plot: fit buttons and the slow double tap ────────────────────
    {
        await page.waitForTimeout(400);
        const fitButtons = page.locator('.compact-active-panel .compact-fit-group:not([hidden]) .compact-fit-btn[data-axis]');
        assert.equal(await fitButtons.count(), 3, 'a plot with signals has fit X, fit Y and fit both');
        assert.equal(await page.locator('.compact-active-panel .compact-fit-group:not([hidden]) .compact-cursor-btn:not([hidden])').count(), 1,
            'and A|B for the cursors');
        const xRange = () => page.evaluate(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot.div._fullLayout.xaxis.range.map(Number);
        });
        const full = await xRange();
        const area = await page.evaluate(() => {
            const div = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div;
            const r = div.getBoundingClientRect();
            const { xaxis, yaxis } = div._fullLayout;
            return { left: r.left + xaxis._offset, width: xaxis._length, top: r.top + yaxis._offset, height: yaxis._length };
        });
        const cdp = await context.newCDPSession(page);
        const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        const x0 = area.left + area.width * 0.3;
        const y0 = area.top + area.height * 0.6;
        // Tap … tap (slowly) … drag.
        await touch('touchStart', x0, y0); await page.waitForTimeout(60); await touch('touchEnd');
        await page.waitForTimeout(420);
        await touch('touchStart', x0, y0); await page.waitForTimeout(60); await touch('touchEnd');
        await page.waitForSelector('.touch-window-zoom-hint');
        await touch('touchStart', x0, y0);
        for (let i = 1; i <= 8; i++) { await touch('touchMove', x0 + i * 15, y0); await page.waitForTimeout(16); }
        assert.equal(await page.locator('.touch-window-zoom-band').count(), 1, 'the drag draws the window');
        await touch('touchEnd');
        await page.waitForFunction(() => !document.querySelector('.touch-window-zoom-band'));
        await page.waitForTimeout(300);
        const zoomed = await xRange();
        assert.ok(zoomed[0] > full[0] && zoomed[1] < full[1], `the plot zoomed into the window (${zoomed} within ${full})`);
        assert.ok(zoomed[1] - zoomed[0] < (full[1] - full[0]) * 0.6, 'to about the width that was drawn');
        await page.waitForTimeout(400);
        assert.equal(
            await page.locator('.compact-active-panel .hoverlayer .hovertext').count(),
            0,
            'the first tap\'s value label does not come back after the zoom',
        );
        await shot(page, 'window-zoom');
        await page.locator('.compact-active-panel .compact-fit-btn[data-axis="x"]').tap();
        await page.waitForFunction(([lo, hi]) => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            const range = plot.div._fullLayout.xaxis.range.map(Number);
            return Math.abs(range[0] - lo) < 1e-6 && Math.abs(range[1] - hi) < 1e-6;
        }, full);
        // Up or down instead: the same gesture zooms Y.
        {
            const yRange = () => page.evaluate(() => {
                const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
                return plot.div._fullLayout.yaxis.range.map(Number);
            });
            const xBefore = await xRange();
            const yFull = await yRange();
            const yx = area.left + area.width * 0.5;
            const yy = area.top + area.height * 0.25;
            await touch('touchStart', yx, yy); await page.waitForTimeout(60); await touch('touchEnd');
            await page.waitForTimeout(420);
            await touch('touchStart', yx, yy); await page.waitForTimeout(60); await touch('touchEnd');
            await page.waitForSelector('.touch-window-zoom-hint');
            assert.match(await page.locator('.touch-window-zoom-hint').innerText(), /sideways to zoom on X, up or down on Y, or draw a box for both/, 'the hint names the three');
            await touch('touchStart', yx, yy);
            for (let i = 1; i <= 8; i++) { await touch('touchMove', yx + i * 2, yy + i * 18); await page.waitForTimeout(16); }
            assert.equal(await page.locator('.touch-window-zoom-band.is-vertical').count(), 1, 'dragged down, the window is a band across');
            await touch('touchEnd');
            await page.waitForFunction(() => !document.querySelector('.touch-window-zoom-band'));
            await page.waitForTimeout(300);
            const yZoomed = await yRange();
            const lo = Math.min(...yFull), hi = Math.max(...yFull);
            assert.ok(Math.min(...yZoomed) > lo && Math.max(...yZoomed) < hi, `Y zoomed into the window (${yZoomed} within ${yFull})`);
            assert.ok(Math.abs(yZoomed[1] - yZoomed[0]) < (hi - lo) * 0.6, 'to about the height that was drawn');
            assert.deepEqual(await xRange(), xBefore, 'and X stays as it was');
            await page.locator('.compact-active-panel .compact-fit-btn[data-axis="y"]').tap();
            await page.waitForTimeout(300);
        }
        // ── The window's direction: X, Y, or a rectangle of both ────────────
        // Read from the drag so far at every move, in pixels: less than 32 px
        // up or down it is a span of X, less than 32 px sideways a span of Y,
        // more both ways a rectangle of exactly what was dragged — whatever
        // its shape; what is drawn is what a release does.
        {
            const ranges = () => page.evaluate(() => {
                const layout = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout;
                const out = {};
                for (const key of ['xaxis', 'yaxis', 'yaxis2']) if (layout[key]) out[key] = layout[key].range.map(Number);
                return out;
            });
            // What a band of pixels is worth on each axis, asked of the plot
            // before the drag: the arithmetic the gesture has to match.
            const expected = (from, to) => page.evaluate(([a, b]) => {
                const div = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div;
                const r = div.getBoundingClientRect();
                const layout = div._fullLayout;
                const span = (axis, p, q) => [axis.p2l(p), axis.p2l(q)].sort((u, v) => u - v);
                const out = { xaxis: span(layout.xaxis, a.x - r.left - layout.xaxis._offset, b.x - r.left - layout.xaxis._offset) };
                for (const key of ['yaxis', 'yaxis2']) {
                    if (layout[key]) out[key] = span(layout[key], a.y - r.top - layout[key]._offset, b.y - r.top - layout[key]._offset);
                }
                return out;
            }, [from, to]);
            const near = (got, want, what) => {
                const [g0, g1] = [...got].sort((u, v) => u - v);
                const tolerance = Math.abs(want[1] - want[0]) * 1e-9 + 1e-12;
                assert.ok(Math.abs(g0 - want[0]) <= tolerance && Math.abs(g1 - want[1]) <= tolerance, `${what}: ${got} is ${want}`);
            };
            const band = () => page.evaluate(() => {
                const el = document.querySelector('.touch-window-zoom-band');
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { axis: el.dataset.axis, box: el.classList.contains('is-box'), vertical: el.classList.contains('is-vertical'), left: r.left, top: r.top, width: r.width, height: r.height };
            });
            // Tap … tap (slowly) … then a drag through the points given.
            const drawWindow = async (from, points) => {
                await page.waitForTimeout(800);
                await touch('touchStart', from.x, from.y); await page.waitForTimeout(60); await touch('touchEnd');
                await page.waitForTimeout(420);
                await touch('touchStart', from.x, from.y); await page.waitForTimeout(60); await touch('touchEnd');
                await page.waitForSelector('.touch-window-zoom-hint');
                await touch('touchStart', from.x, from.y);
                const seen = [];
                for (const point of points) {
                    for (let i = 1; i <= 4; i++) {
                        const last = seen.length ? points[points.indexOf(point) - 1] : from;
                        await touch('touchMove', last.x + (point.x - last.x) * i / 4, last.y + (point.y - last.y) * i / 4);
                        await page.waitForTimeout(16);
                    }
                    seen.push(await band());
                }
                return seen;
            };
            const release = async () => {
                await touch('touchEnd');
                await page.waitForFunction(() => !document.querySelector('.touch-window-zoom-band'));
                await page.waitForTimeout(300);
            };
            const fitAll = async () => {
                await page.locator('.compact-active-panel .compact-fit-btn[data-axis="all"]').tap();
                await page.waitForTimeout(400);
            };
            const at = (fx, fy) => ({ x: Math.round(area.left + area.width * fx), y: Math.round(area.top + area.height * fy) });

            // Mostly sideways, as a hand does it (a little off the level):
            // exactly the X window it always was, and Y untouched.
            {
                await fitAll();
                const before = await ranges();
                const from = at(0.25, 0.5);
                const to = { x: from.x + 130, y: from.y + 22 };
                const want = await expected(from, to);
                const [drawn] = await drawWindow(from, [to]);
                assert.equal(drawn.axis, 'x', 'a wobble of 22 px off the level is still a span of X');
                assert.equal(drawn.box || drawn.vertical, false);
                assert.ok(Math.abs(drawn.top - area.top) <= 1 && Math.abs(drawn.height - area.height) <= 1, 'drawn the height of the plot');
                assert.ok(Math.abs(drawn.width - 130) <= 1, 'and as wide as the drag');
                await release();
                const after = await ranges();
                near(after.xaxis, want.xaxis, 'X is the window drawn');
                assert.deepEqual(after.yaxis, before.yaxis, 'and Y is left as it was');
            }
            // Across: a rectangle, and both axes zoom to it. On the way the
            // window shows what the drag means at that moment.
            {
                await fitAll();
                const from = at(0.2, 0.25);
                const sideways = { x: from.x + 90, y: from.y + 8 };
                const to = { x: from.x + 150, y: from.y + 110 };
                const want = await expected(from, to);
                const [first, second] = await drawWindow(from, [sideways, to]);
                assert.equal(first.axis, 'x', 'setting off sideways, it is a span of X');
                assert.equal(second.axis, 'xy', 'swung across, it is a rectangle');
                assert.equal(second.box, true, 'outlined on four sides');
                assert.ok(Math.abs(second.left - from.x) <= 1 && Math.abs(second.top - from.y) <= 1
                    && Math.abs(second.width - 150) <= 1 && Math.abs(second.height - 110) <= 1, 'from where the finger came down to where it is');
                await shot(page, 'window-zoom-xy');
                await release();
                const after = await ranges();
                near(after.xaxis, want.xaxis, 'X is the rectangle’s width');
                near(after.yaxis, want.yaxis, 'Y is its height');
            }
            // A rectangle of any shape. Tall and narrow (11° off the vertical,
            // which an angle read as a span of Y): both axes, to what was drawn.
            {
                await fitAll();
                const from = at(0.3, 0.15);
                const to = { x: from.x + 44, y: from.y + 230 };
                const want = await expected(from, to);
                const [drawn] = await drawWindow(from, [to]);
                assert.equal(drawn.axis, 'xy', 'a tall narrow drag is a rectangle');
                assert.equal(drawn.box, true);
                assert.ok(Math.abs(drawn.width - 44) <= 1 && Math.abs(drawn.height - 230) <= 1, 'as narrow and as tall as it was dragged');
                await shot(page, 'window-zoom-tall');
                await release();
                const after = await ranges();
                near(after.xaxis, want.xaxis, 'X is its narrow width');
                near(after.yaxis, want.yaxis, 'Y is its height');
            }
            // Wide and flat (13° off the level, which an angle read as a span of X).
            {
                await fitAll();
                const from = at(0.1, 0.4);
                const to = { x: from.x + 190, y: from.y + 44 };
                const want = await expected(from, to);
                const [drawn] = await drawWindow(from, [to]);
                assert.equal(drawn.axis, 'xy', 'a wide flat drag is a rectangle');
                assert.ok(Math.abs(drawn.width - 190) <= 1 && Math.abs(drawn.height - 44) <= 1, 'as wide and as flat as it was dragged');
                await release();
                const after = await ranges();
                near(after.xaxis, want.xaxis, 'X is its width');
                near(after.yaxis, want.yaxis, 'Y is its small height');
            }
            // Nearly vertical, with a finger's wobble: a span of Y, and X untouched.
            {
                await fitAll();
                const before = await ranges();
                const from = at(0.5, 0.2);
                const to = { x: from.x - 24, y: from.y + 210 };
                const want = await expected(from, to);
                const [drawn] = await drawWindow(from, [to]);
                assert.equal(drawn.axis, 'y', 'a wobble of 24 px off the vertical is still a span of Y');
                assert.equal(drawn.vertical, true);
                await release();
                const after = await ranges();
                near(after.yaxis, want.yaxis, 'Y is the band drawn');
                assert.deepEqual(after.xaxis, before.xaxis, 'and X is left as it was');
            }
            // A drag that starts across and ends up or down is a span of Y.
            {
                await fitAll();
                const before = await ranges();
                const from = at(0.4, 0.2);
                const across = { x: from.x + 60, y: from.y + 60 };
                const to = { x: from.x + 30, y: from.y + 150 };
                const want = await expected(from, to);
                const [first, second] = await drawWindow(from, [across, to]);
                assert.equal(first.axis, 'xy');
                assert.equal(second.axis, 'y', 'the hand can still change its mind');
                assert.equal(second.vertical, true);
                assert.ok(Math.abs(second.left - area.left) <= 1 && Math.abs(second.width - area.width) <= 1, 'a band across the plot');
                await release();
                const after = await ranges();
                near(after.yaxis, want.yaxis, 'Y is the band drawn');
                assert.deepEqual(after.xaxis, before.xaxis, 'and X is left as it was');
            }
            // Two y axes, left and right: each takes the same band of pixels,
            // by its own scale.
            {
                await fitAll();
                await page.evaluate(async () => {
                    const pm = window.app.plotManager;
                    const panelId = window.app._compactActivePanelId();
                    const plot = pm.plots.get(panelId);
                    await pm._moveTimeseriesTraceToAxis(panelId, plot, plot.traces[1], 'y2');
                });
                await page.waitForFunction(() => {
                    const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
                    return plot.timeseriesY2Enabled && !!plot.div._fullLayout.yaxis2?._length;
                });
                await page.waitForTimeout(500);
                const before = await ranges();
                assert.notDeepEqual(before.yaxis, before.yaxis2, 'setup: the two axes have scales of their own');
                const from = at(0.3, 0.3);
                const to = { x: from.x + 120, y: from.y + 100 };
                const want = await expected(from, to);
                const [drawn] = await drawWindow(from, [to]);
                assert.equal(drawn.axis, 'xy');
                await release();
                const after = await ranges();
                near(after.xaxis, want.xaxis, 'X');
                near(after.yaxis, want.yaxis, 'the left axis');
                near(after.yaxis2, want.yaxis2, 'the right axis, by its own scale');
                const share = range => Math.abs(range[1] - range[0]);
                assert.ok(Math.abs(share(after.yaxis) / share(before.yaxis) - share(after.yaxis2) / share(before.yaxis2)) < 1e-6,
                    'both keep the same fraction of what they showed');
                // Up or down alone: both again, X untouched.
                await fitAll();
                const wide = await ranges();
                const down = { x: from.x + 10, y: from.y + 120 };
                const wantY = await expected(from, down);
                const [span] = await drawWindow(from, [down]);
                assert.equal(span.axis, 'y');
                await release();
                const zoomedY = await ranges();
                near(zoomedY.yaxis, wantY.yaxis, 'the left axis');
                near(zoomedY.yaxis2, wantY.yaxis2, 'the right axis');
                assert.deepEqual(zoomedY.xaxis, wide.xaxis);
                await fitAll();
                await page.evaluate(async () => {
                    const pm = window.app.plotManager;
                    const panelId = window.app._compactActivePanelId();
                    const plot = pm.plots.get(panelId);
                    await pm._moveTimeseriesTraceToAxis(panelId, plot, plot.traces[1], 'y');
                });
                await page.waitForFunction(() => !window.app.plotManager.plots.get(window.app._compactActivePanelId()).timeseriesY2Enabled);
                await page.waitForTimeout(500);
            }
            // A y axis the plot holds still takes no window: the same drag,
            // down or across, is a span of X.
            {
                await fitAll();
                await page.evaluate(() => {
                    const div = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div;
                    return window.Plotly.relayout(div, { 'yaxis.fixedrange': true });
                }).catch(() => null);
                const held = await page.evaluate(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout.yaxis.fixedrange === true);
                if (held) {
                    const before = await ranges();
                    const from = at(0.3, 0.3);
                    const to = { x: from.x + 100, y: from.y + 100 };
                    const want = await expected(from, to);
                    const [drawn] = await drawWindow(from, [to]);
                    assert.equal(drawn.axis, 'x', 'across a fixed y axis, the window is a span of X');
                    assert.ok(Math.abs(drawn.height - area.height) <= 1);
                    await release();
                    const after = await ranges();
                    near(after.xaxis, want.xaxis, 'X zooms');
                    assert.deepEqual(after.yaxis, before.yaxis, 'the fixed axis stays');
                    await page.evaluate(() => {
                        const div = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div;
                        return window.Plotly.relayout(div, { 'yaxis.fixedrange': false });
                    });
                } else {
                    assert.fail('setup: the y axis could not be held still');
                }
                await fitAll();
            }
        }
        // One finger alone still pans.
        await page.waitForTimeout(800);
        await touch('touchStart', x0, y0);
        for (let i = 1; i <= 6; i++) { await touch('touchMove', x0 + i * 12, y0); await page.waitForTimeout(16); }
        await touch('touchEnd');
        await page.waitForTimeout(300);
        const panned = await xRange();
        assert.ok(panned[0] < full[0] && Math.abs((panned[1] - panned[0]) - (full[1] - full[0])) < 1e-6, 'one finger pans, the width unchanged');
        // A single tap reads a value.
        await page.waitForTimeout(800);
        await touch('touchStart', x0, y0); await page.waitForTimeout(60); await touch('touchEnd');
        await page.waitForSelector('.compact-active-panel .hoverlayer .hovertext');
        await page.waitForTimeout(800);
        await page.locator('.compact-active-panel .compact-fit-btn[data-axis="all"]').tap();
        await cdp.detach();
    }

    // ── Plot sheet: more signals come from Data ─────────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    // The rows of buttons draw no divider (the file menu's list rows do).
    const rowLines = await page.evaluate(() => [...document.querySelectorAll('.compact-sheet .compact-action-row')]
        .filter(row => getComputedStyle(row).backgroundImage !== 'none').length);
    assert.equal(rowLines, 0, 'no divider line between the plot sheet buttons');
    // ── View and Marks: the desktop's two menus, as rows of this sheet ──────
    const viewState = () => page.evaluate(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return {
            logY: !!plot.timeseriesYLog,
            stacked: !!plot.timeseriesStacked,
            y2: !!plot.timeseriesY2Enabled,
            shape: plot.div?._fullData?.[0]?.line?.shape ?? null,
            nan: !!plot.showNaN,
            gaps: !!plot.showGaps,
        };
    });
    const menuItem = (key) => page.locator(`.compact-page-plot [data-menu-item="${key}"]`);
    assert.equal(await menuItem('y2log').isDisabled(), true, 'Log Y2 is off while there is no second axis');
    await menuItem('ylog').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.timeseriesYLog === true);
    await menuItem('stack').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.timeseriesStacked === true);
    assert.deepEqual(
        { logY: (await viewState()).logY, stacked: (await viewState()).stacked },
        { logY: true, stacked: true },
        'the View switches read the plot and change it',
    );
    // The line shape, a segmented choice where the desktop has a radio row.
    await menuItem('line-hv').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div?._fullData?.[0]?.line?.shape === 'hv');
    // The sheet redraws its rows just after the plot, so the choice says which
    // one is on a moment later.
    await page.waitForFunction(
        () => document.querySelector('.compact-page-plot [data-menu-item="line-hv"]')?.getAttribute('aria-checked') === 'true',
        null,
        { timeout: 10000 },
    );
    await menuItem('line-auto').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div?._fullData?.[0]?.line?.shape !== 'hv');
    // Marks, the second menu, as switches of their own section.
    await menuItem('nan').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.showNaN === true);
    await menuItem('gaps').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.showGaps === true);
    assert.deepEqual({ nan: (await viewState()).nan, gaps: (await viewState()).gaps }, { nan: true, gaps: true }, 'NaN and gaps are marked');
    await shot(page, 'view-marks');
    // The gaps settings are a panel on the plot, so the sheet gets out of the way.
    await menuItem('gaps-settings').click();
    await page.waitForFunction(() => window.app._compact.sheet === null && !!document.querySelector('.gaps-panel'));
    assert.deepEqual(
        await page.evaluate(() => {
            const r = document.querySelector('.gaps-panel').getBoundingClientRect();
            const problems = [];
            if (r.left < 0 || r.right > window.innerWidth) problems.push(`the gaps panel runs from ${Math.round(r.left)} to ${Math.round(r.right)}`);
            if (document.documentElement.scrollWidth > window.innerWidth + 1) problems.push('the page scrolls sideways');
            return problems;
        }),
        [],
        'and it fits the screen',
    );
    await page.locator('.gaps-panel-close').click();
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    // Back to a plain plot for what follows, one switch at a time: each redraws
    // the rows the next one is tapped on.
    for (const [key, flag] of [['nan', 'showNaN'], ['gaps', 'showGaps'], ['stack', 'timeseriesStacked'], ['ylog', 'timeseriesYLog']]) {
        await menuItem(key).click();
        await page.waitForFunction(
            (name) => !window.app.plotManager.plots.get(window.app._compactActivePanelId())?.[name],
            flag,
        );
    }

    // ── The order of the Plot sheet: the signals first, the plots and Clear last ──
    {
        const order = await page.evaluate(() => [...document.querySelectorAll('.compact-page-plot > *')].map(child =>
            child.querySelector(':scope > .compact-section-title')?.textContent
            || (child.classList.contains('compact-clear-plot-row') ? 'Clear' : child.className)));
        assert.equal(order[0], 'Signals on this plot', `the signals open the sheet (${order.join(' | ')})`);
        assert.equal(order[1], 'Plot type', 'then the plot type');
        assert.equal(order[order.length - 1], 'Clear', 'Clear this plot is the last button');
        assert.equal(order[order.length - 2], 'Plots', 'after the other plots');
        assert.ok(order.indexOf('Statistics and export') < order.indexOf('Plots'), 'what is read off the plot before the other plots');
    }

    // ── Σ and Export: the panel toolbar's last two buttons, in this sheet ───
    {
        const output = page.locator('.compact-page-plot .compact-section', { has: page.locator('.compact-export-btn') });
        assert.equal(await output.locator('.compact-section-title').textContent(), 'Statistics and export', 'a section of its own');
        assert.equal(await output.locator('.compact-stats-btn').isDisabled(), false, 'Σ has a time series to report on');
        assert.equal(await output.locator('.compact-export-note').isVisible(), true, 'what Export writes is said, with no tooltip to say it');
        const traceCount = await page.evaluate(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).traces.length);

        // Σ: the desktop's table, on the whole screen, over the sheet.
        await output.locator('.compact-stats-btn').click();
        await page.waitForSelector('.modal-overlay.compact-fullscreen-overlay:has(.modal-dialog-stats) > .compact-dialog-close');
        assert.equal(await page.locator('.modal-dialog-stats .stats-table tbody tr').count(), traceCount, 'one row per signal on the plot');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'the table does not push the page sideways');
        // A card per variable, every figure in view: nothing to scroll sideways for.
        assert.deepEqual(
            await page.evaluate(() => {
                const wrap = document.querySelector('.modal-dialog-stats .stats-table-wrap');
                const rmsCell = document.querySelector('.modal-dialog-stats tbody tr td:nth-child(6)');
                const r = rmsCell.getBoundingClientRect();
                return { scrolls: wrap.scrollWidth > wrap.clientWidth + 1, rmsInView: r.left >= 0 && r.right <= window.innerWidth, head: getComputedStyle(document.querySelector('.modal-dialog-stats thead')).display };
            }),
            { scrolls: false, rmsInView: true, head: 'none' },
            'the statistics are cards, with every figure on the screen',
        );
        await page.waitForTimeout(400);
        await shot(page, 'stats');
        // Its ✕ closes it — not the "Copy results" beside Close.
        await page.locator('.compact-dialog-close').click();
        await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
        assert.equal(await page.evaluate(() => window.app._compact.sheet), 'plot', 'closing it goes back to the sheet');

        // Export: the sheet steps aside first, so the image is the whole plot
        // and not the part the sheet left above it.
        const plotHeight = () => page.evaluate(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout.height);
        const underSheet = await plotHeight();
        await output.locator('.compact-export-btn').click();
        await page.waitForSelector('.modal-overlay.compact-fullscreen-overlay .modal-dialog-plot-export');
        assert.equal(await page.evaluate(() => window.app._compact.sheet), null, 'the sheet is gone');
        const full = await page.evaluate(() => {
            const layout = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout;
            return { width: Math.round(layout.width), height: Math.round(layout.height) };
        });
        assert.ok(full.height > underSheet + 50, `the plot has its full height (${full.height} px, ${underSheet} px under the sheet)`);
        const exportDialog = page.locator('.modal-dialog-plot-export');
        for (const format of ['csv', 'png', 'svg']) {
            assert.equal(await exportDialog.locator(`input[name="omv-export-format"][value="${format}"]`).isDisabled(), false, `${format.toUpperCase()} is offered`);
        }

        // PNG at 3×: the file is three times the plot on the screen.
        await exportDialog.locator('input[name="omv-export-format"][value="png"]').check();
        await exportDialog.locator('input[name="omv-export-scale"][value="3"]').check();
        await page.waitForTimeout(400);
        assert.match(await exportDialog.locator('.export-section', { hasText: 'Quality' }).locator('.export-hint-line').innerText(), new RegExp(`${full.width * 3}\\D+${full.height * 3}`), 'the quality line names the size the file will have');
        await shot(page, 'export');
        const download = async () => {
            const [file] = await Promise.all([page.waitForEvent('download'), exportDialog.locator('.export-download-btn').click()]);
            const chunks = [];
            for await (const chunk of await file.createReadStream()) chunks.push(chunk);
            await page.waitForFunction(() => !document.querySelector('.modal-dialog-plot-export'));
            return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) };
        };
        const png = await download();
        assert.match(png.name, /\.png$/);
        assert.equal(png.bytes.subarray(1, 4).toString('latin1'), 'PNG', 'a PNG file');
        assert.deepEqual(
            { width: png.bytes.readUInt32BE(16), height: png.bytes.readUInt32BE(20) },
            { width: full.width * 3, height: full.height * 3 },
            'at three times the plot\'s size',
        );

        const reopen = async () => {
            await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
            await page.locator('.compact-page-plot .compact-export-btn').click();
            await page.waitForSelector('.modal-dialog-plot-export');
        };
        await reopen();
        assert.equal(await exportDialog.locator('input[name="omv-export-format"][value="png"]').isChecked(), true, 'the format chosen last is kept');
        await exportDialog.locator('input[name="omv-export-format"][value="svg"]').check();
        assert.equal(await exportDialog.locator('.export-section', { hasText: 'Quality' }).isVisible(), false, 'SVG has no quality to choose');
        const svg = await download();
        assert.match(svg.name, /\.svg$/);
        assert.match(svg.bytes.toString('utf8', 0, 200), /<svg/, 'an SVG file');

        await reopen();
        await exportDialog.locator('input[name="omv-export-format"][value="csv"]').check();
        const csv = await download();
        assert.match(csv.name, /\.csv$/);
        assert.equal(csv.bytes.toString('utf8').split(/\r?\n/).filter(Boolean).length, 2001, 'the CSV has every row');
        assert.equal(await page.evaluate(() => window.app._compact.sheet), null, 'the plot is left in view');

        // Share: where the browser can share files, the file goes to the
        // device's share sheet. Chromium on Linux cannot, so a stand-in sheet
        // records what it is handed; it refuses on request, as a browser does
        // when the tap that asked is too long ago.
        await page.evaluate(() => {
            window.__shares = [];
            window.__refuseNext = 0;
            Object.defineProperty(navigator, 'canShare', { configurable: true, value: data => !!data?.files?.length });
            Object.defineProperty(navigator, 'share', {
                configurable: true,
                value: async (data) => {
                    if (window.__refuseNext > 0) {
                        window.__refuseNext--;
                        throw new DOMException('The tap is too long ago', 'NotAllowedError');
                    }
                    for (const file of data.files) {
                        window.__shares.push({ name: file.name, type: file.type, text: file.type === 'text/csv' ? await file.text() : '', head: Array.from(new Uint8Array(await file.slice(0, 4).arrayBuffer())) });
                    }
                },
            });
        });
        let downloadsDuringShare = 0;
        const countDownload = () => { downloadsDuringShare++; };
        page.on('download', countDownload);
        await reopen();
        await exportDialog.locator('input[name="omv-export-format"][value="png"]').check();
        const shareBtn = exportDialog.locator('.modal-btn-share');
        assert.equal(await shareBtn.isVisible(), true, 'where files can be shared, the dialog offers Share');
        assert.equal(await exportDialog.locator('.export-download-btn').innerText(), 'Download', 'beside Download');
        await shot(page, 'export-share');
        await shareBtn.click();
        await page.waitForFunction(() => window.__shares.length === 1, null, { timeout: 15000 });
        const sharedPng = await page.evaluate(() => window.__shares[0]);
        assert.match(sharedPng.name, /\.png$/);
        assert.equal(sharedPng.type, 'image/png', 'the share sheet is handed a PNG');
        assert.deepEqual(sharedPng.head, [0x89, 0x50, 0x4e, 0x47], 'a real one');

        // Too long after the tap: the file is ready, and one more tap shares it.
        await page.evaluate(() => { window.__refuseNext = 1; });
        await reopen();
        await exportDialog.locator('input[name="omv-export-format"][value="csv"]').check();
        await shareBtn.click();
        await page.waitForSelector('.modal-dialog-export-ready .export-ready-share');
        await page.waitForTimeout(400);
        await shot(page, 'export-ready');
        await page.locator('.modal-dialog-export-ready .export-ready-share').click();
        await page.waitForFunction(() => window.__shares.length === 2, null, { timeout: 15000 });
        const sharedCsv = await page.evaluate(() => window.__shares[1]);
        assert.equal(sharedCsv.type, 'text/csv', 'a CSV goes as text/csv');
        assert.equal(sharedCsv.text.split(/\r?\n/).filter(Boolean).length, 2001, 'with every row');
        page.off('download', countDownload);
        assert.equal(downloadsDuringShare, 0, 'and nothing is downloaded when it is shared');
        await page.evaluate(() => { delete navigator.share; delete navigator.canShare; });
        await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    }

    await page.locator('.compact-add-signals-btn').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'data');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);

    // ── Cursors: A|B on the plot, a tab on each line, the reading in a sheet ─
    const cursorState = () => page.evaluate(() => {
        const app = window.app;
        const plot = app.plotManager.plots.get(app._compactActivePanelId());
        const r = plot.div.getBoundingClientRect();
        return {
            on: app.plotManager._anyCursorEnabled(plot),
            a: plot.cursors?.a,
            b: plot.cursors?.b,
            sheet: app._compact.sheet,
            handles: (plot.div._cursorHandles || []).map(h => ({ ...h })),
            rect: { left: r.left, top: r.top },
            chip: document.querySelector('.compact-cursor-chip:not([hidden])')?.innerText ?? null,
            range: plot.div._fullLayout.xaxis.range.map(Number),
        };
    });
    const cursorTouch = await context.newCDPSession(page);
    const touchAt = (type, x, y) => cursorTouch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const dragTab = async (tab, rect, dx) => {
        const x = rect.left + tab.x;
        const y = rect.top + tab.y;
        await touchAt('touchStart', x, y);
        for (let i = 1; i <= 10; i++) { await touchAt('touchMove', x + (dx * i) / 10, y); await page.waitForTimeout(16); }
        await touchAt('touchEnd');
        await page.waitForTimeout(250);
    };
    assert.equal(await page.locator('.compact-cursor-chip').isVisible(), false, 'no cursors, no reading in the app bar');
    const abButton = page.locator('.compact-active-panel .compact-cursor-btn:not([hidden])');
    assert.equal(await abButton.count(), 1, 'an A|B button among the plot’s corner buttons');
    assert.ok((await abButton.boundingBox()).width >= 44, 'finger-sized');
    await abButton.click();
    await page.waitForFunction(() => window.app._compact.sheet === 'cursors');
    // The plot makes room for the half sheet, then its tabs are where they stay.
    await page.waitForTimeout(700);
    let cursors = await cursorState();
    assert.equal(cursors.on, true, 'A|B turns the cursors on');
    assert.equal(await abButton.getAttribute('aria-pressed'), 'true', 'and shows it');
    assert.deepEqual(cursors.handles.map(h => h.which), ['a', 'b'], 'each line has its tab');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('compact-sheet-full')), false,
        'the reading opens at half height, the plot above it');
    assert.equal(await page.locator('.compact-active-panel .cursor-info-box').evaluateAll(boxes => boxes.some(b => b.offsetWidth > 0)), false,
        'the desktop’s floating box is not shown');
    assert.match(await page.locator('.compact-cursor-values').innerText(), /ΔX=.*\n?.*ΔY=/s, 'the sheet reads the cursors');
    assert.match(cursors.chip, /ΔX=.*ΔY=/, 'and the app bar has Δx and Δy');
    await shot(page, 'cursors');

    // A line through the corner buttons passes under them: A|B, the one that
    // turns the cursors off, was crossed by A's line (#370).
    {
        const under = await linesUnderCornerButtons(page, await page.evaluate(() => window.app._compactActivePanelId()));
        assert.ok(under.count >= 5, `the legend, A|B, fit X, fit Y and fit all are checked (${under.count})`);
        assert.deepEqual(under.wrong, [], 'no cursor or hover line is drawn over a corner button');
        cursors = await cursorState();
    }

    // A finger on A's tab drags A, and only A; the plot does not pan.
    await dragTab(cursors.handles.find(h => h.which === 'a'), cursors.rect, 60);
    let moved = await cursorState();
    assert.ok(moved.a > cursors.a, 'dragging A’s tab moves A');
    assert.equal(moved.b, cursors.b, 'and only A');
    assert.deepEqual(moved.range, cursors.range, 'the plot does not pan under the tab');
    assert.notEqual(moved.chip, cursors.chip, 'the app bar follows');

    // A tab held still, then dragged, moves both: the measurement slides along.
    {
        const tabB = moved.handles.find(h => h.which === 'b');
        const x = moved.rect.left + tabB.x;
        const y = moved.rect.top + tabB.y;
        await touchAt('touchStart', x, y);
        await page.waitForTimeout(650);
        for (let i = 1; i <= 8; i++) { await touchAt('touchMove', x - i * 5, y); await page.waitForTimeout(16); }
        await touchAt('touchEnd');
        await page.waitForTimeout(250);
        const slid = await cursorState();
        assert.ok(slid.b < moved.b, 'B moved');
        assert.ok(Math.abs((slid.a - moved.a) - (slid.b - moved.b)) < 1e-6, 'and A with it, by as much');
        cursors = slid;
    }

    // The arrows: one sample at a time, or on to the next peak.
    const stepA = async (direction) => {
        const from = (await cursorState()).a;
        await page.locator(`.compact-cursor-row-a .compact-cursor-step-btn.is-${direction}`).click();
        await page.waitForFunction(x => window.app.plotManager.plots.get(window.app._compactActivePanelId()).cursors.a !== x, from);
        return (await cursorState()).a - from;
    };
    let step = await stepA('next');
    assert.ok(step > 0 && step <= 0.0101, `▶ moves A one sample on (${step})`);
    step = await stepA('prev');
    assert.ok(step < 0 && step >= -0.0101, `◀ one sample back (${step})`);
    await page.locator('.compact-cursor-targets .compact-segment[data-target="max"]').click();
    await stepA('next');
    assert.match(await page.locator('.compact-cursor-values > div').first().innerText(), /y=(0\.99|1\.0)/, 'Peak: A on the next maximum of the voltage');
    await page.locator('.compact-cursor-targets .compact-segment[data-target="sample"]').click();

    // Hidden, the sheet leaves the reading in the app bar; a tap there brings it back.
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    cursors = await cursorState();
    assert.equal(cursors.on, true, 'hiding the sheet keeps the cursors');
    assert.match(cursors.chip, /ΔX=/, 'their reading stays in the app bar');
    assert.equal(await page.locator('.compact-cursor-chip-tap').isVisible(), true, 'with a finger: a tap there brings the sheet back');
    await shot(page, 'cursors-hidden');
    await page.locator('.compact-cursor-chip').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'cursors');
    assert.equal(await page.locator('.compact-cursor-chip-tap').isVisible(), false, 'the sheet open, the finger goes');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);

    // A cursor out of view leaves its tab at the edge, and is dragged back in by it.
    await page.evaluate(async () => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        const b = plot.cursors.b;
        const { default: Plotly } = await import('/src/vendor/plotly.js');
        await Plotly.relayout(plot.div, { 'xaxis.range': [b - 8, b - 4] });
    });
    await page.waitForTimeout(400);
    cursors = await cursorState();
    const edgeTab = cursors.handles.find(h => h.which === 'b');
    assert.equal(edgeTab?.side, 'right', 'B, out of view, waits at the right edge');
    await shot(page, 'cursors-edge');
    await dragTab(edgeTab, cursors.rect, -80);
    moved = await cursorState();
    assert.ok(moved.b >= cursors.range[0] && moved.b <= cursors.range[1], 'dragging its tab brings B back into view');
    await page.locator('.compact-active-panel .compact-fit-btn[data-axis="all"]').click();
    await page.waitForTimeout(400);

    // The Plot sheet has the same switch.
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    const cursorSwitch = page.locator('.compact-cursor-switch input');
    assert.equal(await cursorSwitch.isChecked(), true, 'the Plot sheet says the cursors are on');
    await cursorSwitch.click();
    await page.waitForFunction(() => !window.app.plotManager._anyCursorEnabled(window.app.plotManager.plots.get(window.app._compactActivePanelId())));
    assert.equal(await page.locator('.compact-cursor-chip').isVisible(), false, 'off, the app bar’s reading goes');
    assert.equal((await cursorState()).handles.length, 0, 'and so do the tabs');
    assert.equal(await page.locator('.compact-active-panel .compact-cursor-btn').getAttribute('aria-pressed'), 'false');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    await cursorTouch.detach();

    // ── Analyze: FFT, with its options in the sheet ─────────────────────────
    const analyzeHalo = () => page.evaluate(() => document.querySelector('.compact-nav-btn[data-sheet="analyze"]').classList.contains('has-active-analysis'));
    assert.equal(await analyzeHalo(), false, 'no analysis, no halo on Analyze');
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio', { hasText: 'FFT' }).click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'fft');
    await page.waitForFunction(() => document.querySelector('.compact-nav-btn[data-sheet="analyze"]').classList.contains('has-active-analysis'));
    assert.notEqual(
        await page.evaluate(() => getComputedStyle(document.querySelector('.compact-nav-btn[data-sheet="analyze"] .compact-btn-icon')).boxShadow),
        'none',
        'an analysis on the plot puts a halo on Analyze',
    );
    await page.waitForFunction(() => document.querySelector('.compact-sheet .fft-options'), null, { timeout: 15000 });
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return plot?.fftDiv?.data?.length > 0;
    }, null, { timeout: 30000 });
    await shot(page, 'analyze-fft');
    // Sizes a finger and an eye can use: no control under 40 px tall, no text
    // under 14 px, in the sheet with the most desktop pieces in it (the FFT
    // options) and in the Data sheet.
    const sizeProblems = (target = page) => target.evaluate(() => {
        const visible = el => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
        };
        const sheet = document.querySelector('.compact-sheet-body');
        const problems = [];
        for (const el of sheet.querySelectorAll('button, select, input:not([type=checkbox]):not([type=radio]):not([type=range])')) {
            if (!visible(el) || el.matches('.fft-help-btn, .compact-icon-btn')) continue;
            const h = el.getBoundingClientRect().height;
            if (h < 40) problems.push(`${el.className || el.tagName} is ${Math.round(h)} px tall`);
        }
        const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const text = walker.currentNode.textContent.trim();
            const parent = walker.currentNode.parentElement;
            if (!text || !visible(parent) || parent.closest('svg, .tree-time-axis-inspect')) continue;
            const size = parseFloat(getComputedStyle(parent).fontSize);
            if (size < 14) problems.push(`"${text.slice(0, 30)}" is ${size} px`);
        }
        return problems;
    });
    assert.deepEqual(await sizeProblems(), [], 'the FFT options are phone-sized');
    assert.deepEqual(await sidewaysProblems(page), [], 'the FFT options fit the width: nothing to scroll sideways');
    assert.deepEqual(
        await page.evaluate(() => [...document.querySelectorAll('.compact-sheet-body input[type=checkbox]')]
            .filter(el => el.getBoundingClientRect().width > 0)
            .map(el => { const r = el.getBoundingClientRect(); return [getComputedStyle(el).appearance, Math.round(r.width), Math.round(r.height)]; })
            .filter(([appearance, w, h]) => appearance !== 'none' || w !== 46 || h !== 28)),
        [],
        'an on/off option is a switch, not a desktop checkbox',
    );
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.compact-sheet-body')).overflowX), 'hidden',
        'and should anything be a pixel too wide on some phone, the sheet still never scrolls sideways');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.equal(
        // Back in its side panel, where the analysis' own buttons are its
        // header (src/plots/analysis-side.js).
        await page.evaluate(() => !!document.querySelector('.fft-workspace > .analysis-side > .fft-options')),
        true,
        'closing the sheet gives the FFT its options panel back',
    );
    s = await state();
    assert.deepEqual(s.traces, ['voltage', 'current'], 'switching to FFT kept the signals');
    assert.equal(
        await page.locator('.compact-active-panel .compact-fit-group:not([hidden])').count(),
        2,
        'the time pane and the spectrum each have their fit buttons',
    );
    await assertStatusClear(page, 'FFT', { buttons: 6 });

    // ── Cursors in FFT: the time pane's and the spectrum's ──────────────────
    const fftCursorButtons = page.locator('.compact-active-panel .compact-cursor-btn:not([hidden])');
    assert.equal(await fftCursorButtons.count(), 1, 'one A|B for the plot, not one per pane');
    await fftCursorButtons.click();
    await page.waitForFunction(() => window.app._compact.sheet === 'cursors');
    const viewTabs = page.locator('.compact-cursor-views .compact-segment');
    assert.equal(await viewTabs.count(), 2, 'the sheet offers the time pane and the spectrum');
    await viewTabs.nth(1).click();
    await page.waitForFunction(() => /f=/.test(document.querySelector('.compact-cursor-values')?.innerText || ''));
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /Δf=/, 'the app bar reads the spectrum’s cursors too');
    assert.deepEqual(await sizeProblems(), [], 'the cursor sheet is phone-sized');
    assert.deepEqual(await sidewaysProblems(page), [], 'and fits the width');
    await shot(page, 'cursors-spectrum');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /Δf=/, 'and keeps them with the sheet hidden');

    // Hiding FFT's time pane: its cursors go with it, A|B moves to the
    // spectrum, the app bar says it now reads the spectrum; shown again, the
    // time pane is read again. The Hide button says it is on.
    await page.locator('.compact-cursor-chip').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'cursors');
    await page.locator('.compact-cursor-views .compact-segment').first().click();
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /ΔX=/, 'the time pane chosen, the app bar reads it');
    const hideTime = () => page.locator('.compact-sheet .compact-secondary-btn', { hasText: /Hide time/ });
    const abPane = () => page.evaluate(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        const btn = [...document.querySelectorAll('.compact-active-panel .compact-cursor-btn')].find(b => !b.hidden);
        return !btn ? null : plot.fftDiv.contains(btn) ? 'spectrum' : plot.div.contains(btn) ? 'time' : 'elsewhere';
    });
    assert.equal(await abPane(), 'time');
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    assert.equal(await hideTime().getAttribute('aria-pressed'), 'false');
    await hideTime().click();
    await page.waitForFunction(() => document.querySelector('.compact-sheet .compact-secondary-btn[aria-pressed="true"]'));
    assert.deepEqual(await hideTime().evaluate(el => [el.classList.contains('is-active'), getComputedStyle(el).color]),
        [true, 'rgb(255, 255, 255)'], 'Hide time series is lit, white on blue, while it is on');
    assert.match(await page.locator('.compact-toast').innerText(), /spectrum/, 'a notice says the cursors now read the spectrum');
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /Δf=/, 'and so does the app bar');
    assert.equal(await abPane(), 'spectrum', 'A|B moves to the spectrum, still on screen');
    await hideTime().click();
    await page.waitForFunction(() => !document.querySelector('.compact-sheet .compact-secondary-btn[aria-pressed="true"]'));
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /ΔX=/, 'shown again, the time pane is read again');
    assert.equal(await abPane(), 'time');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);

    // ── Rotation keeps the session ──────────────────────────────────────────
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => document.documentElement.classList.contains('compact-landscape'));
    s = await state();
    assert.equal(s.mode, 'fft', 'rotating kept the analysis');
    assert.deepEqual(s.traces, ['voltage', 'current'], 'rotating kept the signals');
    assert.equal(s.overflow, false, 'sideways, nothing is wider than the screen');
    await shot(page, 'landscape');
    assert.equal(await page.evaluate(() => window.app.plotManager._anyCursorEnabled(window.app.plotManager.plots.get(window.app._compactActivePanelId()))), true,
        'rotating kept the cursors');
    assert.match(await page.locator('.compact-cursor-chip').innerText(), /Δ/, 'and their reading');

    // ── Sideways, a hidden sheet leaves a pill on the right edge ────────────
    // The Hide chevron sends the side sheet off the right edge; the rail is on
    // the far left. The pill on the right brings the same sheet back.
    const restore = page.locator('.compact-sheet-restore');
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'analyze');
    assert.equal(await restore.isVisible(), false, 'while a sheet is open there is nothing to bring back');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.equal(await restore.isVisible(), true, 'hidden sideways, the sheet leaves a pill on the right edge');
    {
        const box = await restore.boundingBox();
        const view = page.viewportSize();
        assert.ok(box.x + box.width >= view.width - 1, 'the pill sits on the right edge, where the sheet went');
        assert.ok(box.height >= 44, 'and is tall enough for a finger');
        assert.equal(await restore.getAttribute('aria-label'), 'Show the panel');
    }
    await shot(page, 'landscape-restore');
    await restore.click();
    await page.waitForFunction(() => window.app._compact.sheet === 'analyze');
    assert.equal(await restore.isVisible(), false, 'a tap brings the same sheet back, and the pill goes');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('compact-landscape'));
    assert.equal(await restore.isVisible(), false, 'upright, the bottom bar is the way back: no pill');
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => document.documentElement.classList.contains('compact-landscape'));
    assert.equal(await restore.isVisible(), true, 'turned sideways again, the pill is back');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('compact-landscape'));

    // ── Back to time series ─────────────────────────────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio').first().click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'timeseries');
    assert.equal(await analyzeHalo(), false, "back to the signals, the halo goes");
    assert.equal(await page.locator('.compact-cursor-chip').isVisible(), false, 'a new analysis closes the cursors, and their reading');
    await page.locator('.compact-sheet-close').click();

    // ── Plots: one at a time, chosen from the app bar's menu ────────────────
    // "Plot 1 of 1 ▾" drops down the list of plots, over the plot: no sheet.
    await page.locator('.compact-plot-selector').click();
    await page.waitForSelector('.compact-plot-menu');
    assert.equal(await page.evaluate(() => window.app._compact.sheet), null, 'the app bar drops down its menu, not a sheet');
    assert.equal(await page.locator('.compact-plot-selector').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.compact-plot-menu .compact-plot-item').count(), 1, 'the menu lists the plots');
    await page.locator('.compact-plot-menu .compact-new-plot-btn').click();
    assert.equal(await page.locator('.compact-plot-menu').count(), 0, 'a choice closes the menu');
    s = await state();
    assert.equal(s.panels, 2, 'a new plot was added');
    assert.equal(s.appBar, 'Plot 2 of 2', 'and it is the one on screen');
    assert.equal(await page.locator('#plots-area .layout-panel:visible').count(), 1, 'one plot is shown at a time');
    await page.locator('.compact-plot-selector').click();
    assert.equal(await page.locator('.compact-plot-menu .compact-plot-item').count(), 2, 'the menu lists both plots');
    assert.equal(await page.locator('.compact-plot-menu .compact-plot-item.is-active .compact-plot-number').innerText(), '2');
    await page.locator('.compact-plot-menu .compact-plot-item').first().click();
    assert.equal((await state()).appBar, 'Plot 1 of 2', 'a tap on a plot in the menu puts it on screen');
    await page.locator('.compact-plot-selector').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.compact-plot-menu').count(), 0, 'Escape closes the menu');
    await page.locator('.compact-plot-selector').click();
    await page.locator('.compact-plot-menu .compact-plot-item').nth(1).click();
    assert.equal((await state()).appBar, 'Plot 2 of 2');
    // The Plot sheet holds the same list, at its foot.
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'plot');
    // Data offers both plots as targets; choosing one there makes it the plot on screen.
    await page.locator('.compact-page-plot .compact-primary-btn', { hasText: 'Choose signals' }).click();
    await page.waitForFunction(() => window.app._compact.sheet === 'data');
    assert.equal(await page.locator('.compact-target-chip').count(), 2, 'Data offers both plots');
    assert.equal(await page.locator('.compact-target-chip.is-active').innerText(), 'Plot 2');
    await page.locator('.compact-target-chip', { hasText: 'Plot 1' }).click();
    s = await state();
    assert.equal(s.appBar, 'Plot 1 of 2', 'choosing a target in Data puts that plot on screen');
    assert.equal(await page.locator('#variables-tree .tree-item[data-var-name="voltage"]').evaluate(n => n.classList.contains('compact-on-plot')), true,
        'and the marks follow it');
    await page.locator('.compact-target-chip', { hasText: 'Plot 2' }).click();
    await page.locator('.compact-data-done').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'plot');
    await page.locator('.compact-page-plot .compact-secondary-btn', { hasText: 'Remove this plot' }).click();
    s = await state();
    assert.equal(s.panels, 1);
    assert.deepEqual(s.traces, ['voltage', 'current'], 'removing the new plot left the first one as it was');
    await page.locator('.compact-sheet-close').click();

    // ── File page → CSV parsing, phone layout ───────────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="data"]').click();
    await page.locator('.file-entry-more').first().click();
    await page.waitForFunction(() => window.app._compact.pages.length === 2);
    assert.equal(await page.locator('.compact-sheet-back').isVisible(), true, 'a sub-page has a Back control');
    await page.locator('.compact-page-file .compact-file-action', { hasText: 'Adjust CSV parsing' }).click();
    await page.waitForSelector('.csv-preview-compact.show');
    assert.equal(await page.locator('.csv-preview-tab').count(), 2, 'upright, preview and options are tabs');
    assert.equal(await page.locator('.csv-preview-options-pane').isVisible(), false, 'the preview tab comes first');
    await page.locator('.csv-preview-tab').nth(1).click();
    assert.equal(await page.locator('.csv-preview-options-pane').isVisible(), true);
    assert.equal(await page.locator('.csv-preview-grid-wrap').isVisible(), false);
    assert.deepEqual(
        await page.evaluate(() => [...document.querySelectorAll('.csv-preview-options-pane input[type=checkbox]')]
            .filter(el => el.getBoundingClientRect().width > 0 && getComputedStyle(el).appearance !== 'none')
            .map(el => el.parentElement.textContent.trim())),
        [],
        'the CSV options are switches too',
    );
    await page.locator('.csv-preview-tab').nth(0).click();
    // The parsed time column scrolls with the others unless pinned.
    const parsedLeft = () => page.evaluate(() => getComputedStyle(document.querySelector('.csv-preview-parsed-cell')).position);
    assert.equal(await parsedLeft(), 'static', 'on a phone the time column is not pinned at first, so the file\'s columns have room');
    await page.locator('.csv-preview-pin-time').click();
    assert.equal(await parsedLeft(), 'sticky', 'its pin keeps it in view');
    await page.locator('.csv-preview-pin-time').click();
    assert.equal(await parsedLeft(), 'static');
    // Sideways, the grid has the whole width; Options brings them in beside it.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => document.documentElement.classList.contains('compact-landscape'));
    assert.equal(await page.locator('.csv-preview-options-pane').isVisible(), false, 'sideways, the options wait behind a button');
    assert.equal(await page.locator('.csv-preview-grid-wrap').isVisible(), true);
    await page.locator('.csv-preview-options-toggle').click();
    assert.equal(await page.locator('.csv-preview-options-pane').isVisible(), true, 'and come in beside the grid');
    assert.equal(await page.locator('.csv-preview-grid-wrap').isVisible(), true);
    await page.locator('.csv-preview-options-toggle').click();
    assert.equal(await page.locator('.csv-preview-options-pane').isVisible(), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.documentElement.classList.contains('compact-landscape'));
    await page.locator('.csv-preview-grid tr.is-tappable').nth(3).click();
    await page.locator('.modal-dialog-csv-row-actions .modal-btn', { hasText: 'First data row' }).click();
    await page.waitForFunction(() => /\b7\/7\b/.test(document.querySelector('.csv-preview-status-strip')?.textContent || ''));
    await shot(page, 'csv');
    // Its way out is Back, at the left, and it lands on the file's page.
    {
        const back = page.locator('.csv-preview-header .csv-preview-back');
        const header = await page.locator('.csv-preview-header').boundingBox();
        const box = await back.boundingBox();
        assert.ok(box.x - header.x < 20, 'Back sits at the left of the header, like the sheets\' pages');
        assert.equal(await back.getAttribute('aria-label'), 'Back');
        await back.click();
    }
    await page.waitForFunction(() => !document.querySelector('.csv-preview-overlay'));
    assert.equal(await page.evaluate(() => window.app._compact.sheet), 'data', 'Back returns to the Data sheet');
    assert.equal(await page.locator('.compact-page-file').isVisible(), true, 'on the file\'s page it was opened from');

    // ── File page → its time axis, as a page of its own ─────────────────────
    await page.waitForFunction(() => window.app._compact.pages.length === 2);
    await page.locator('.compact-page-file .compact-file-action', { hasText: 'Time axis and scale' }).click();
    await page.waitForSelector('.compact-page-time-axis .file-transform-panel');
    assert.equal(await page.locator('#files-list .file-transform-panel').count(), 0, 'not unfolded inside the file list');
    assert.equal(await page.locator('.compact-sheet-title').innerText(), 'Time axis and scale');
    {
        // One field per line: every box starts and ends at the same x.
        const edges = await page.evaluate(() => [...document.querySelectorAll('.compact-page-time-axis .file-transform-field input:not([type=radio]), .compact-page-time-axis .file-transform-field select')]
            .filter(el => el.getBoundingClientRect().width > 0)
            .map(el => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)}-${Math.round(r.right)}`; }));
        assert.equal(new Set(edges).size, 1, `the time-axis fields line up (${edges.join(', ')})`);
    }
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector('.compact-page-time-axis .file-transform-panel')).borderTopStyle),
        'none',
        'without the desktop panel\'s box',
    );
    await page.locator('.compact-page-time-axis label', { hasText: 'Create a row index vector' }).locator('input').click();
    await page.waitForFunction(() => window.app.plotManager._getTimeVar?.(window.app.activeFileId)?.timeKind === 'index'
        || window.app.files.get(window.app.activeFileId)?.transform?.timeDisplayMode === 'index');
    assert.equal(await page.locator('.compact-page-time-axis .file-transform-panel').count(), 1, 'a reindex keeps the page, rebuilt in place');
    await page.locator('.compact-page-time-axis label', { hasText: 'Use time vector from file' }).locator('input').click();
    {
        // The on-screen keyboard: a field takes the focus and the viewport
        // loses its bottom half — on an upright phone, wider than tall. That
        // is not the phone turning, and the layout must not flip sideways
        // under the field being typed into (the global gain, as reported).
        const sideways = () => page.evaluate(() => document.documentElement.classList.contains('compact-landscape'));
        const gain = page.locator('.compact-page-time-axis .file-transform-field', { hasText: /gain/i }).locator('input');
        await gain.focus();
        // As iOS does it: the viewport shrinks and a resize fires, with no
        // orientation change (a resized emulated phone would report one).
        const keyboard = up => page.evaluate((up) => {
            if (up) {
                window.__realInnerHeight = window.innerHeight;
                Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => 340 });
            } else {
                const real = window.__realInnerHeight;
                Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => real });
            }
            window.dispatchEvent(new Event('resize'));
        }, up);
        await keyboard(true);
        await page.waitForTimeout(250);
        assert.equal(await page.evaluate(() => window.innerWidth > window.innerHeight), true, 'setup: the viewport reads wider than tall');
        assert.equal(await sideways(), false, 'the keyboard coming up does not flip the layout sideways');
        assert.equal(await page.evaluate(() => document.activeElement?.closest('.compact-page-time-axis') !== null), true,
            'and the field keeps its focus');
        await keyboard(false);
        await gain.blur();
        await page.waitForTimeout(250);
        assert.equal(await sideways(), false, 'keyboard gone: still upright');
    }
    await page.locator('.compact-sheet-back').click();
    await page.waitForFunction(() => window.app._compact.pages.length === 2 && !window.app._compact.timeAxisPage);
    await page.locator('.compact-sheet-close').click();

    // ── 2D (x–y): a tap is an X, then a Y ───────────────────────────────────
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'plot');
    assert.equal(await page.locator('.compact-sheet-close').getAttribute('aria-label'), 'Hide', 'a sheet is hidden, not closed');
    await page.locator('.compact-plot-types [data-plot-type="phase2d"]').click();
    // The time series on it would be lost: asked first.
    await page.locator('.modal-overlay .modal-btn-confirm').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'phase2d');
    assert.match(await page.locator('.compact-active-panel .layout-panel-placeholder').innerText(), /X signal/, 'the empty 2D plot says what it needs');
    await page.locator('.compact-nav-btn[data-sheet="data"]').click();
    assert.match(await page.locator('.compact-phase-banner').innerText(), /X signal, then the Y/, 'the Data sheet explains the order');
    await leaf('voltage').click();
    await page.waitForFunction(() => /x = voltage/.test(document.querySelector('.compact-phase-banner')?.textContent || ''));
    assert.equal(await leaf('voltage').getAttribute('data-compact-role'), 'x …', 'the chosen X is marked as waiting');
    await leaf('current').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phaseTraces?.length === 1);
    assert.deepEqual(
        await page.evaluate(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).phaseTraces.map(p => [p.x, p.y])),
        [['voltage', 'current']],
        'the second tap completes the pair',
    );
    await page.waitForFunction(() => document.querySelector('#variables-tree .tree-item[data-var-name="current"]')?.dataset.compactRole === 'y');
    assert.equal(await leaf('voltage').getAttribute('data-compact-role'), 'x');
    // An X chosen by mistake is taken back by tapping it again.
    await leaf('temp').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phasePending?.x === 'temp');
    await leaf('temp').click();
    await page.waitForFunction(() => !window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phasePending?.x);
    await shot(page, '2d-data');
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    assert.equal(await page.locator('.compact-page-plot .compact-trace-name', { hasText: 'voltage / current' }).count(), 1, 'the Plot sheet lists the pair');
    await shot(page, '2d-plot-sheet');

    // A slow double tap, then a drag, zooms the 2D plot to a window, as on a
    // time series: a rectangle dragged across zooms x and y.
    {
        await page.locator('.compact-sheet-close').click();
        await page.waitForFunction(() => window.app._compact.sheet === null);
        await page.waitForTimeout(500);
        const ranges = () => page.evaluate(() => {
            const { xaxis, yaxis } = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout;
            return { x: xaxis.range.map(Number), y: yaxis.range.map(Number) };
        });
        const area = await page.evaluate(() => {
            const div = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div;
            const r = div.getBoundingClientRect();
            const { xaxis, yaxis } = div._fullLayout;
            return { left: r.left + xaxis._offset, width: xaxis._length, top: r.top + yaxis._offset, height: yaxis._length };
        });
        const before = await ranges();
        const cdp2d = await context.newCDPSession(page);
        const touch = (type, x, y) => cdp2d.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        const x0 = area.left + area.width * 0.3;
        const y0 = area.top + area.height * 0.3;
        await touch('touchStart', x0, y0); await page.waitForTimeout(60); await touch('touchEnd');
        await page.waitForTimeout(420);
        await touch('touchStart', x0, y0); await page.waitForTimeout(60); await touch('touchEnd');
        await page.waitForSelector('.touch-window-zoom-hint');
        await touch('touchStart', x0, y0);
        for (let i = 1; i <= 8; i++) { await touch('touchMove', x0 + i * 15, y0 + i * 15); await page.waitForTimeout(16); }
        assert.equal(await page.locator('.touch-window-zoom-band').count(), 1, '2D: the drag draws the window');
        await touch('touchEnd');
        await page.waitForFunction(() => !document.querySelector('.touch-window-zoom-band'));
        await page.waitForTimeout(300);
        const after = await ranges();
        const span = (r) => Math.abs(r[1] - r[0]);
        assert.ok(span(after.x) < span(before.x) * 0.7, `2D: x zoomed into the window (${after.x} from ${before.x})`);
        assert.ok(span(after.y) < span(before.y) * 0.7, `2D: and y too (${after.y} from ${before.y})`);
        await page.evaluate(() => {
            const pm = window.app.plotManager;
            const id = window.app._compactActivePanelId();
            pm._autoScalePlot(id, pm.plots.get(id));
        });
        await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
        await page.waitForFunction(() => window.app._compact.sheet === 'plot');
    }

    // ── Correlation: the analysis made of those pairs ───────────────────────
    const corrPairs = () => page.evaluate(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return { mode: plot?.mode, pairs: (plot?.phaseTraces || []).map(p => [p.x, p.y]) };
    });
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio', { hasText: 'Correlation' }).click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'correlation');
    assert.equal(await page.locator('.modal-overlay').count(), 0, 'turning an analysis of the 2D family on asks nothing');
    assert.deepEqual(await corrPairs(), { mode: 'correlation', pairs: [['voltage', 'current']] }, 'and keeps the pair');
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return !!plot?.correlationOptionsEl && document.querySelector('.compact-sheet')?.contains(plot.correlationOptionsEl);
    }, null, { timeout: 15000 });
    await page.waitForFunction(() => /r=/.test(document.querySelector('.compact-sheet .correlation-pair-r')?.textContent || ''), null, { timeout: 30000 });
    assert.equal(await page.locator('.correlation-container .fft-topbar-group').first().isVisible(), false,
        'its own buttons are in the sheet, not over the plot');
    assert.ok(await page.locator('.compact-page-analyze .compact-secondary-btn', { hasText: 'V/H' }).isVisible(), 'its layout switch is');
    assert.deepEqual(await sizeProblems(), [], 'the correlation options are phone-sized');
    assert.deepEqual(await sidewaysProblems(page), [], 'and fit the width');
    await shot(page, 'analyze-correlation');
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.equal(await page.evaluate(() => !!document.querySelector('.correlation-container .fft-workspace > .analysis-side > .correlation-options')), true,
        'closing the sheet gives correlation its options panel back');
    await page.waitForFunction(
        () => !!window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div?.querySelector('.compact-fit-group:not([hidden])'),
        null,
        { timeout: 15000 },
    );
    await assertStatusClear(page, 'correlation');
    assert.deepEqual(
        await page.evaluate(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            const axes = div => [...div.querySelectorAll('.compact-fit-btn[data-axis]')].filter(btn => !btn.hidden).map(btn => btn.dataset.axis);
            return { time: axes(plot.div), results: axes(plot.correlationDiv) };
        }),
        { time: ['x', 'y', 'all'], results: [] },
        'the pair pane fits; the r results, fixed between -1 and 1, have nothing to fit',
    );
    await shot(page, 'correlation');
    // A plot carrying an analysis is still that plot.
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    assert.equal(await page.locator('.compact-plot-types [data-plot-type="phase2d"]').getAttribute('aria-checked'), 'true',
        'the Plot sheet still reads 2D under correlation');
    assert.equal(await page.locator('.compact-page-plot .compact-trace-name', { hasText: 'voltage / current' }).count(), 1,
        'and still lists the pair');
    // Σ here is correlation's own table, a card per pair as well.
    await page.locator('.compact-page-plot .compact-stats-btn').click();
    await page.waitForSelector('.modal-overlay.compact-fullscreen-overlay:has(.modal-dialog-stats) > .compact-dialog-close');
    await page.waitForTimeout(400);
    assert.deepEqual(
        await page.evaluate(() => {
            const wrap = document.querySelector('.modal-dialog-stats .stats-table-wrap');
            const last = document.querySelector('.modal-dialog-stats tbody tr td:last-child');
            const r = last.getBoundingClientRect();
            return { rows: document.querySelectorAll('.modal-dialog-stats tbody tr').length, scrolls: wrap.scrollWidth > wrap.clientWidth + 1, lastInView: r.left >= 0 && r.right <= window.innerWidth };
        }),
        { rows: 1, scrolls: false, lastInView: true },
        'the pair\'s r, N, μ and σ are all on the screen',
    );
    await shot(page, 'correlation-stats');
    await page.locator('.compact-dialog-close').click();
    await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
    // Turning it off leaves the 2D plot the pair belongs to, not an empty time series.
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio', { hasText: '2D plot' }).click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'phase2d');
    assert.equal(await page.locator('.modal-overlay').count(), 0, 'and asks nothing on the way back');
    assert.deepEqual(await corrPairs(), { mode: 'phase2d', pairs: [['voltage', 'current']] }, 'with the pair still there');
    assert.equal(await page.locator('.compact-sheet .correlation-options').count(), 0, 'and its options panel gone from the sheet');

    // ── The 2D fit: a workspace the 2D plot opens over itself ───────────────
    const fitState = () => page.evaluate(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return {
            mode: plot?.mode,
            fitEnabled: !!plot?.phase2d?.fitEnabled,
            inShell: !!plot?.div?.closest('.phase2d-fit-container'),
            drawerInSheet: !!plot?.phase2dFitOptions && !!document.querySelector('.compact-sheet')?.contains(plot.phase2dFitOptions),
        };
    });
    await page.locator('.compact-radio', { hasText: /^\s*Curve Fit\s*$/ }).click();
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return plot?.phase2d?.fitEnabled && !!plot.phase2dFitOptions
            && document.querySelector('.compact-sheet')?.contains(plot.phase2dFitOptions);
    }, null, { timeout: 15000 });
    assert.equal(await page.locator('.modal-overlay').count(), 0, 'it opens over the 2D plot without asking: it is the same plot');
    assert.deepEqual(await corrPairs(), { mode: 'phase2d', pairs: [['voltage', 'current']] }, 'fitting the pair it already had');
    assert.deepEqual(await fitState(), { mode: 'phase2d', fitEnabled: true, inShell: true, drawerInSheet: true });
    assert.equal(await page.locator('.phase2d-fit-container .fft-topbar-group').first().isVisible(), false,
        'its own buttons are in the sheet, not over the plot');
    assert.ok(await page.locator('.compact-page-analyze .compact-secondary-btn', { hasText: 'V/H' }).isVisible(), 'its layout switch is');
    // A fit type, and the drawer reads its equation.
    await page.selectOption('.compact-sheet .phase2d-fit-type-select', 'linear');
    await page.waitForFunction(() => /y/.test(document.querySelector('.compact-sheet .phase2d-fit-equation')?.textContent || ''), null, { timeout: 30000 });
    assert.deepEqual(await sizeProblems(), [], 'the fit drawer is phone-sized');
    assert.deepEqual(await sidewaysProblems(page), [], 'and fits the width');
    await shot(page, 'analyze-2d-fit');
    // It opens on the 2D scatter alone; the time pane is one button away.
    const fitHideTime = page.locator('.compact-page-analyze .compact-secondary-btn', { hasText: 'Hide time-series' });
    assert.equal(await fitHideTime.getAttribute('aria-pressed'), 'true', 'the time pane starts hidden, as on the desktop');
    await fitHideTime.click();
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return plot?.phase2d?.timeSeriesHidden === false && plot.phase2dFitTimeDiv?.data?.length > 0;
    }, null, { timeout: 30000 });
    await page.locator('.compact-sheet-close').click();
    await page.waitForFunction(() => window.app._compact.sheet === null);
    assert.equal(await page.evaluate(() => !!document.querySelector('.phase2d-fit-container .fft-workspace > .analysis-side > .phase2d-fit-options')), true,
        'closing the sheet gives the fit its drawer back');
    await page.waitForFunction(
        () => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return !!plot?.div?.querySelector('.compact-fit-group:not([hidden])')
                && !!plot?.phase2dFitTimeDiv?.querySelector('.compact-fit-group:not([hidden])');
        },
        null,
        { timeout: 15000 },
    );
    assert.deepEqual(
        await page.evaluate(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            const axes = div => [...div.querySelectorAll('.compact-fit-btn[data-axis]')].filter(btn => !btn.hidden).map(btn => btn.dataset.axis);
            return { scatter: axes(plot.div), time: axes(plot.phase2dFitTimeDiv) };
        }),
        { scatter: ['x', 'y', 'all'], time: ['x', 'y', 'all'] },
        'the 2D plot fits as it always did, and its time pane fits too',
    );
    await shot(page, '2d-fit');
    // Turning it off closes the workspace and leaves the plain 2D plot.
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio', { hasText: '2D plot' }).click();
    await page.waitForFunction(() => !window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phase2d?.fitEnabled);
    assert.deepEqual(await fitState(), { mode: 'phase2d', fitEnabled: false, inShell: false, drawerInSheet: false },
        'the 2D plot is itself again, with nothing left of the workspace');
    assert.deepEqual(await corrPairs(), { mode: 'phase2d', pairs: [['voltage', 'current']] }, 'and keeps the pair');
    assert.equal(await page.locator('.compact-sheet .phase2d-fit-options').count(), 0, 'its drawer is gone from the sheet');
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();

    await page.locator('.compact-page-plot .compact-trace-remove').first().click();
    await page.waitForFunction(() => !window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phaseTraces?.length);
    // Back to a time series, empty: nothing to confirm.
    await page.locator('.compact-plot-types [data-plot-type="timeseries"]').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'timeseries');
    // Curve Fit asked of a plot that is not 2D takes it there and opens with
    // it; empty, so nothing is asked and the sheet says what it needs.
    await page.locator('.compact-nav-btn[data-sheet="analyze"]').click();
    await page.locator('.compact-radio', { hasText: /^\s*Curve Fit\s*$/ }).click();
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
        return plot?.mode === 'phase2d' && plot.phase2d?.fitEnabled === true;
    });
    assert.match(await page.locator('.compact-page-analyze').innerText(), /Add a signal/, 'and the sheet asks for a pair first');
    await page.locator('.compact-radio', { hasText: '2D plot' }).click();
    await page.waitForFunction(() => !window.app.plotManager.plots.get(window.app._compactActivePanelId())?.phase2d?.fitEnabled);
    await page.locator('.compact-nav-btn[data-sheet="plot"]').click();
    await page.locator('.compact-plot-types [data-plot-type="timeseries"]').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'timeseries');
    await page.locator('.compact-sheet-close').click();

    // ── More: the menus survive taps inside the sheet ───────────────────────
    await page.locator('.compact-nav-btn[data-sheet="more"]').click();
    await page.locator('.compact-switch-row input').click();
    await page.locator('.compact-switch-row input').click();
    // Examples and the menu are phone lists, not the desktop dropdowns.
    assert.equal(await page.locator('.compact-sheet #example-menu, .compact-sheet #extra-menu').count(), 0, 'the desktop menus are not lent');
    // Full screen, the desktop top bar's button: one row here, which goes
    // both ways (a finger cannot point at the top edge for the exit pill).
    {
        const entry = page.locator('.compact-page-more .compact-fullscreen-entry');
        assert.equal(await page.evaluate(() => document.fullscreenEnabled), true, 'this browser has a page full screen');
        assert.equal(await entry.count(), 1, 'so More offers it');
        assert.equal((await entry.innerText()).trim(), 'Full screen');
        assert.equal(await entry.getAttribute('aria-pressed'), 'false');
        assert.ok((await entry.boundingBox()).height >= 44, 'at a finger\'s size');
        await entry.tap();
        await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
        await page.waitForFunction(() => document.querySelector('.compact-fullscreen-entry')?.getAttribute('aria-pressed') === 'true');
        assert.equal((await entry.innerText()).trim(), 'Exit full screen', 'the same row now leaves it');
        assert.equal(await page.evaluate(() => document.querySelector('.app-fullscreen-pill').classList.contains('show')), true,
            'and the exit pill shows on entering');
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains('compact')), true, 'still the phone layout');
        await entry.tap();
        await page.waitForFunction(() => !document.fullscreenElement);
        await page.waitForFunction(() => document.querySelector('.compact-fullscreen-entry')?.getAttribute('aria-pressed') === 'false');
        assert.equal((await entry.innerText()).trim(), 'Full screen', 'and back');
        // Left another way (the pill, Esc, the system's Back): the row follows.
        await entry.tap();
        await page.waitForFunction(() => !!document.fullscreenElement);
        await page.evaluate(() => document.exitFullscreen());
        await page.waitForFunction(() => !document.fullscreenElement);
        await page.waitForFunction(() => document.querySelector('.compact-fullscreen-entry')?.getAttribute('aria-pressed') === 'false');
        await page.evaluate(() => window.app.setLanguage('fr'));
        await page.waitForFunction(() => document.querySelector('.compact-fullscreen-entry')?.textContent.trim() === 'Plein écran');
        await page.evaluate(() => window.app.setLanguage('en'));
        await page.waitForFunction(() => document.querySelector('.compact-fullscreen-entry')?.textContent.trim() === 'Full screen');
    }
    assert.equal(await page.locator('.compact-sheet .compact-menu-btn', { hasText: 'Lorenz Attractor' }).isVisible(), true, 'the examples stay listed after a tap elsewhere in the sheet');
    for (const title of ['Project', 'Tools', 'AI', 'Help and feedback']) {
        assert.equal(await page.locator('.compact-page-more .compact-section-title', { hasText: title }).count(), 1, `the menu has its ${title} group`);
    }
    assert.match(await page.locator('.compact-menu-btn', { hasText: 'Save view' }).innerText(), /visual configuration/,
        'each item says what it does, as a tooltip would on the desktop');
    assert.equal(
        // "Claude Desktop" is named by the connection of an AI app, which is no download.
        await page.locator('.compact-sheet .compact-menu-btn', { hasText: /download desktop|online version|standalone/i }).count(),
        0,
        'a phone is not offered a desktop application',
    );
    // An example's model actions are one level below loading it.
    const pendulum = page.locator('.compact-menu-item', { hasText: 'Simple Pendulum' });
    assert.equal(await pendulum.locator('.compact-menu-subactions').isVisible(), false);
    await pendulum.locator('.compact-menu-more').click();
    assert.equal(await pendulum.locator('.compact-menu-subactions .compact-menu-btn').count(), 2, 'download and copy the model');
    await page.locator('.compact-menu-btn', { hasText: /^Help$/ }).click();
    await page.waitForSelector('.help-modal');
    await page.locator('.help-modal-close').click();
    await page.waitForFunction(() => !document.querySelector('.help-modal'));
    await page.locator('.compact-nav-btn[data-sheet="more"]').click();
    await page.waitForFunction(() => window.app._compact.sheet === 'more');
    await page.locator('.compact-sheet-close').click();

    // ── Feedback: files are chosen, not pasted or dragged ───────────────────
    await page.evaluate(() => window.app.showFeedbackForm());
    await page.waitForSelector('.feedback-overlay .feedback-file-button');
    assert.equal(await page.locator('.feedback-paste-zone').isVisible(), false, 'no paste-or-drag zone on a phone');
    assert.equal(await page.locator('.feedback-file-button').isVisible(), true, 'the file chooser stays');
    await page.locator('.feedback-overlay .compact-dialog-close').click();
    await page.waitForFunction(() => !document.querySelector('.feedback-overlay.show'));

    // ── Help takes the whole screen ─────────────────────────────────────────
    await page.evaluate(() => window.app.showHelp());
    await page.waitForSelector('.help-modal');
    await page.waitForTimeout(400); // its entrance animation
    {
        const helpBox = await page.locator('.help-modal').boundingBox();
        assert.ok(helpBox.x <= 0.5 && helpBox.y <= 0.5 && helpBox.width >= 389 && helpBox.height >= 843, 'help fills the screen');
    }
    await page.locator('.help-modal-close').click();
    await page.waitForFunction(() => !document.querySelector('.help-modal'));

    // ── The navigation's icons are in colour ────────────────────────────────
    {
        const colours = await page.evaluate(() => [...document.querySelectorAll('.compact-nav-btn .compact-btn-icon')]
            .map(icon => getComputedStyle(icon).color));
        assert.equal(new Set(colours).size, 4, `each destination has its own colour (${colours.join(', ')})`);
    }

    // ── The user can ask for the desktop layout, warned, and back ───────────
    await page.locator('.compact-nav-btn[data-sheet="more"]').click();
    const desktopSegment = page.locator('.compact-page-more .compact-segment', { hasText: 'Desktop' });
    await desktopSegment.click();
    await page.waitForSelector('.modal-overlay .modal-message');
    {
        // A phone alert, not a desktop dialog turned into a page.
        const look = await page.evaluate(() => {
            const dialog = document.querySelector('.modal-overlay .modal-dialog');
            const r = el => el.getBoundingClientRect();
            const confirm = r(dialog.querySelector('.modal-btn-confirm'));
            const cancel = r(dialog.querySelector('.modal-btn-cancel'));
            return {
                alert: dialog.classList.contains('compact-alert-dialog'),
                fullscreen: dialog.classList.contains('compact-fullscreen-dialog'),
                closeX: !!document.querySelector('.modal-overlay .compact-dialog-close'),
                width: Math.round(r(dialog).width),
                stacked: confirm.bottom <= cancel.top + 1 && Math.abs(confirm.width - cancel.width) < 2,
            };
        });
        assert.deepEqual(look, { alert: true, fullscreen: false, closeX: false, width: look.width, stacked: true },
            'a confirmation is a phone alert: a card, buttons stacked, the action on top');
        assert.ok(look.width <= 340, `and a card, not the screen (${look.width} px)`);
    }
    assert.match(await page.locator('.modal-overlay .modal-message').innerText(), /every feature.*not adapted to small screens/s,
        'leaving for the desktop layout warns that it is not made for a phone');
    await page.locator('.modal-overlay .modal-btn-cancel').click();
    await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
    assert.equal(await page.evaluate(() => window.app._compact.override), 'auto', 'and Cancel stays');
    await desktopSegment.click();
    await page.locator('.modal-overlay .modal-btn-confirm').click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('compact'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('compact')), false, 'Desktop overrides the phone layout');
    assert.equal(await page.locator('.top-bar').isVisible(), true);
    await page.evaluate(() => window.app._setCompactLayoutOverride('auto'));
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('compact')), true);

    assert.deepEqual(errors, [], 'no page errors on the phone');
    await context.close();

    // ── Temporal profile, like FFT: chosen in Analyze, options in the sheet ─
    {
        const profileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const profilePage = await profileContext.newPage();
        const profileErrors = [];
        profilePage.on('pageerror', e => profileErrors.push(e.message));
        await profilePage.goto(baseUrl);
        await profilePage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        // Hourly, two months, calendar time: what a temporal profile is for.
        const rows = ['timestamp,load,temp'];
        const start = Date.UTC(2024, 0, 1);
        for (let i = 0; i < 24 * 60; i++) {
            const date = new Date(start + i * 3600e3);
            const hour = date.getUTCHours();
            rows.push(`${date.toISOString().slice(0, 19).replace('T', ' ')},${(50 + 30 * Math.sin((hour - 6) / 24 * 2 * Math.PI)).toFixed(2)},${(15 + 8 * Math.sin((hour - 9) / 24 * 2 * Math.PI)).toFixed(2)}`);
        }
        await profilePage.setInputFiles('#file-input', [{ name: 'load.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n') + '\n') }]);
        await profilePage.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const profilePlot = () => profilePage.evaluate(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return { mode: plot?.mode, traces: (plot?.traces || []).map(t => t.varName) };
        });
        await profilePage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await profilePage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 1);
        await profilePage.locator('.compact-nav-btn[data-sheet="analyze"]').click();
        await profilePage.locator('.compact-radio', { hasText: 'Temporal profile' }).click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'temporal-profile');
        await profilePage.waitForFunction(() => document.querySelector('.compact-sheet .temporal-profile-options'), null, { timeout: 15000 });
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot?.temporalProfileDiv?.data?.length > 0;
        }, null, { timeout: 30000 });
        assert.equal(await profilePage.locator('.temporal-profile-container .hist-topbar-group').first().isVisible(), false,
            'the profile\'s own buttons are in the sheet, not over the plot');
        assert.ok(await profilePage.locator('.compact-page-analyze .compact-secondary-btn', { hasText: 'V/H' }).isVisible(), 'its layout switch is');
        assert.deepEqual(await sizeProblems(profilePage), [], 'the profile options are phone-sized');
        await shot(profilePage, 'analyze-profile');
        await profilePage.locator('.compact-sheet-close').click();
        await profilePage.waitForFunction(() => window.app._compact.sheet === null);
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.temporal-profile-container .hist-workspace > .analysis-side > .hist-options')), true,
            'closing the sheet gives the profile its options panel back');
        await profilePage.waitForTimeout(400);
        assert.equal(await profilePage.locator('.compact-active-panel .compact-fit-group:not([hidden])').count(), 2,
            'the time pane and the profile each have their fit buttons');
        await assertStatusClear(profilePage, 'temporal profile', { buttons: 6 });
        await shot(profilePage, 'profile');
        // Signals come and go from Data as on a time series.
        await profilePage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await profilePage.locator('#variables-tree .tree-item[data-var-name="temp"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 2);
        await profilePage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 1);
        assert.deepEqual(await profilePlot(), { mode: 'temporal-profile', traces: ['temp'] }, 'a tap adds to the profile and takes off it');
        await profilePage.locator('.compact-nav-btn[data-sheet="plot"]').click();
        assert.equal(await profilePage.locator('.compact-trace-row').count(), 1, 'the Plot sheet lists the profile\'s signals');

        // The integral, the same way: chosen in Analyze, options in the sheet.
        await profilePage.locator('.compact-nav-btn[data-sheet="analyze"]').click();
        await profilePage.locator('.compact-radio', { hasText: 'Integral' }).click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'integral');
        await profilePage.waitForFunction(() => document.querySelector('.compact-sheet .integral-options'), null, { timeout: 15000 });
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot?.integralDiv?.data?.length > 0;
        }, null, { timeout: 30000 });
        assert.equal(await profilePage.locator('.integral-container .hist-topbar-group').first().isVisible(), false,
            'the integral\'s own buttons are in the sheet, not over the plot');
        assert.deepEqual(await sizeProblems(profilePage), [], 'the integral options are phone-sized');
        await shot(profilePage, 'analyze-integral');
        await profilePage.locator('.compact-sheet-close').click();
        await profilePage.waitForFunction(() => window.app._compact.sheet === null);
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.integral-container .hist-workspace > .analysis-side > .hist-options')), true,
            'closing the sheet gives the integral its options panel back');
        await profilePage.waitForTimeout(400);
        assert.equal(await profilePage.locator('.compact-active-panel .compact-fit-group:not([hidden])').count(), 2,
            'the time pane and the bars each have their fit buttons');
        await assertStatusClear(profilePage, 'integral', { buttons: 6 });
        await shot(profilePage, 'integral');
        await profilePage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await profilePage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 2);
        assert.deepEqual(await profilePlot(), { mode: 'integral', traces: ['temp', 'load'] }, 'a tap adds to the integral');

        // The histogram, the same way; its log counts (the desktop's View
        // menu) is a button in the sheet.
        await profilePage.locator('.compact-nav-btn[data-sheet="analyze"]').click();
        await profilePage.locator('.compact-radio', { hasText: 'Histogram' }).click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'histogram');
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return !!plot?.histogramOptionsEl && document.querySelector('.compact-sheet')?.contains(plot.histogramOptionsEl);
        }, null, { timeout: 15000 });
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot?.histogramDiv?.data?.length > 0;
        }, null, { timeout: 30000 });
        assert.equal(await profilePage.locator('.hist-container .hist-topbar-group').first().isVisible(), false,
            'the histogram\'s own buttons are in the sheet, not over the plot');
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.compact-sheet .hist-summary')?.textContent.trim()), true,
            'the histogram\'s summary updates while its options are in the sheet');
        assert.deepEqual(await sizeProblems(profilePage), [], 'the histogram options are phone-sized');
        await profilePage.locator('.compact-sheet .compact-secondary-btn', { hasText: 'Log counts' }).click();
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot?.histogram?.yScale === 'log' && plot.histogramDiv?._fullLayout?.yaxis?.type === 'log';
        });
        assert.equal(await profilePage.locator('.compact-sheet .compact-secondary-btn', { hasText: 'Log counts' }).getAttribute('aria-pressed'), 'true',
            'log counts shows that it is on');
        await shot(profilePage, 'analyze-histogram');
        await profilePage.locator('.compact-sheet-close').click();
        await profilePage.waitForFunction(() => window.app._compact.sheet === null);
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.hist-container:not(.integral-container):not(.temporal-profile-container) .hist-workspace > .analysis-side > .hist-options')), true,
            'closing the sheet gives the histogram its options panel back');
        await profilePage.waitForTimeout(400);
        assert.equal(await profilePage.locator('.compact-active-panel .compact-fit-group:not([hidden])').count(), 2,
            'the time pane and the bars each have their fit buttons');
        await assertStatusClear(profilePage, 'histogram', { buttons: 6 });
        await shot(profilePage, 'histogram');
        await profilePage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await profilePage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 1);
        assert.deepEqual(await profilePlot(), { mode: 'histogram', traces: ['temp'] }, 'a tap takes a signal off the histogram');

        // The Heatmap, the same way: chosen in Analyze, its options lent to the
        // sheet, and the buttons of its own top bar there.
        await profilePage.locator('.compact-nav-btn[data-sheet="analyze"]').click();
        await profilePage.locator('.compact-radio', { hasText: 'Calendar heatmap' }).click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.mode === 'heatmap');
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return !!plot?.heatmapOptionsEl && document.querySelector('.compact-sheet')?.contains(plot.heatmapOptionsEl);
        }, null, { timeout: 15000 });
        await profilePage.waitForFunction(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return plot?.heatmapDiv?.data?.length > 0;
        }, null, { timeout: 30000 });
        assert.equal(await profilePage.locator('.heatmap-container .heatmap-topbar-group').first().isVisible(), false,
            'the Heatmap\'s own buttons are in the sheet, not over the plot');
        assert.ok(await profilePage.locator('.compact-page-analyze .compact-secondary-btn', { hasText: 'V/H' }).isVisible(), 'its layout switch is');
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.compact-sheet .heatmap-summary')?.textContent.trim()), true,
            'the Heatmap\'s summary updates while its options are in the sheet');
        assert.deepEqual(await sizeProblems(profilePage), [], 'the Heatmap options are phone-sized');
        assert.deepEqual(await sidewaysProblems(profilePage), [], 'and fit the width');
        await shot(profilePage, 'analyze-heatmap');
        await profilePage.locator('.compact-sheet-close').click();
        await profilePage.waitForFunction(() => window.app._compact.sheet === null);
        assert.equal(await profilePage.evaluate(() => !!document.querySelector('.heatmap-workspace > .analysis-side > .heatmap-options')), true,
            'closing the sheet gives the Heatmap its options panel back');
        await profilePage.waitForFunction(
            () => document.querySelectorAll('.compact-active-panel .compact-fit-group:not([hidden])').length === 2,
            null,
            { timeout: 15000 },
        );
        assert.equal(await profilePage.locator('.compact-active-panel .compact-fit-group:not([hidden])').count(), 2,
            'the time pane and the calendar each have their fit buttons');
        await assertStatusClear(profilePage, 'Heatmap', { buttons: 5 });
        assert.deepEqual(
            await profilePage.evaluate(() => {
                const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
                const axes = div => [...div.querySelectorAll('.compact-fit-btn[data-axis]')].filter(btn => !btn.hidden).map(btn => btn.dataset.axis);
                return { time: axes(plot.div), calendar: axes(plot.heatmapDiv) };
            }),
            { time: ['x', 'y', 'all'], calendar: ['x', 'all'] },
            'the calendar\'s rows are a fixed axis: nothing to fit vertically there',
        );
        await shot(profilePage, 'heatmap');
        await profilePage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await profilePage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 2);
        assert.deepEqual(await profilePlot(), { mode: 'heatmap', traces: ['temp', 'load'] }, 'a tap adds to the Heatmap');
        await profilePage.locator('#variables-tree .tree-item[data-var-name="temp"]').click();
        await profilePage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 1);
        assert.deepEqual(await profilePlot(), { mode: 'heatmap', traces: ['load'] }, 'and takes one off it');

        assert.deepEqual(profileErrors, [], 'no page errors with the temporal profile');
        await profileContext.close();

        // The same on the narrow phones, in a language with long words: the
        // FFT's line, and the integral's, which is the longest there is.
        for (const viewport of [{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 360, height: 640 }]) {
            for (const language of ['fr', 'it']) {
                const narrow = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
                const narrowPage = await narrow.newPage();
                const label = `${viewport.width} px, ${language}`;
                await narrowPage.goto(baseUrl);
                await narrowPage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
                await narrowPage.evaluate(lang => window.app.setLanguage(lang), language);
                await narrowPage.setInputFiles('#file-input', [{ name: 'load.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n') + '\n') }]);
                await narrowPage.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
                await narrowPage.locator('.compact-nav-btn[data-sheet="data"]').click();
                await narrowPage.locator('#variables-tree .tree-item[data-var-name="load"]').click();
                await narrowPage.locator('#variables-tree .tree-item[data-var-name="temp"]').click();
                await narrowPage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId())?.traces.length === 2);
                for (const [mode, paneDiv] of [['fft', 'fftDiv'], ['integral', 'integralDiv']]) {
                    await narrowPage.locator('.compact-nav-btn[data-sheet="analyze"]').click();
                    await narrowPage.waitForSelector('.compact-analysis-list');
                    await narrowPage.evaluate((wanted) => {
                        window.app._compactSetPlotMode(wanted);
                    }, mode);
                    await narrowPage.waitForFunction(({ wanted, pane }) => {
                        const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
                        return plot?.mode === wanted && plot[pane]?.data?.length > 0;
                    }, { wanted: mode, pane: paneDiv }, { timeout: 30000 });
                    await narrowPage.locator('.compact-sheet-close').click();
                    await narrowPage.waitForFunction(() => window.app._compact.sheet === null);
                    await narrowPage.waitForFunction(
                        () => document.querySelectorAll('.compact-active-panel .compact-fit-group:not([hidden])').length === 2,
                        null,
                        { timeout: 15000 },
                    );
                    await narrowPage.waitForTimeout(300);
                    await assertStatusClear(narrowPage, `${mode}, ${label}`, { buttons: 6 });
                }
                await narrow.close();
            }
        }
    }

    // ── 3D, and 2D and 3D animations: signals in roles, one tap each ───────
    {
        const rolesContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const rolesPage = await rolesContext.newPage();
        const rolesErrors = [];
        rolesPage.on('pageerror', e => rolesErrors.push(e.message));
        await rolesPage.goto(baseUrl);
        await rolesPage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        const rows = ['time,x,y,z'];
        for (let i = 0; i < 1500; i++) { const t = i / 100; rows.push(`${t},${Math.sin(t)},${Math.sin(2 * t)},${Math.cos(3 * t)}`); }
        await rolesPage.setInputFiles('#file-input', [{ name: 'xyz.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n') + '\n') }]);
        await rolesPage.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const rolesState = () => rolesPage.evaluate(() => {
            const plot = window.app.plotManager.plots.get(window.app._compactActivePanelId());
            return {
                mode: plot.mode,
                dim: plot.mode === 'state-anim' ? plot.stateAnimDim : undefined,
                curves: (plot.phaseTraces || []).map(t => [t.x, t.y, t.z].filter(Boolean).join('/')),
                slots: plot.stateSlots?.x || [],
                drawn: !!plot.div,
            };
        });
        const tapSignal = async (name) => {
            await rolesPage.locator(`#variables-tree .tree-item[data-var-name="${name}"]`).click();
            await rolesPage.waitForTimeout(250);
        };
        const choosePlotType = async (type) => {
            await rolesPage.locator('.compact-nav-btn[data-sheet="plot"]').click();
            await rolesPage.locator(`.compact-plot-types [data-plot-type="${type}"]`).click();
            if (await rolesPage.locator('.modal-overlay .modal-btn-confirm').count()) await rolesPage.locator('.modal-overlay .modal-btn-confirm').click();
            await rolesPage.locator('.compact-nav-btn[data-sheet="data"]').click();
            await rolesPage.waitForFunction(() => window.app._compact.sheet === 'data');
        };

        // 2D + t: x, y make one curve, drawn in a 3D scene along time.
        await choosePlotType('phase2dt');
        assert.equal((await rolesState()).mode, 'phase2dt');
        assert.match(await rolesPage.locator('.compact-data-target-text').innerText(), /pair up/, 'Data says taps pair up');
        assert.match(await rolesPage.locator('.compact-phase-text').innerText(), /along time/, 'the banner says what a pair draws');
        await tapSignal('x');
        assert.equal(await rolesPage.locator('#variables-tree .tree-item[data-var-name="x"]').getAttribute('data-compact-role'), 'x …');
        assert.match(await rolesPage.locator('.compact-phase-text').innerText(), /Y signal/, 'and that the Y is next');
        await tapSignal('y');
        await rolesPage.waitForFunction(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div?._fullLayout?.scene);
        assert.deepEqual((await rolesState()).curves, ['x/y'], 'x, y: one 2D + t curve');
        assert.equal(await rolesPage.locator('#variables-tree .tree-item[data-var-name="y"]').getAttribute('data-compact-role'), 'y');
        assert.ok(await rolesPage.evaluate(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._touchScenePan?.()),
            'a slow double tap then a drag pans its scene, as in 3D');
        await rolesPage.locator('.compact-nav-btn[data-sheet="plot"]').click();
        assert.equal(await rolesPage.locator('.compact-plot-types [data-plot-type="phase2dt"]').getAttribute('aria-checked'), 'true');
        assert.match(await rolesPage.locator('.compact-page-plot .compact-trace-name').first().innerText(), /x \/ y/, 'the Plot sheet lists the pair');
        await shot(rolesPage, 'phase-2dt');
        await rolesPage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await rolesPage.waitForFunction(() => window.app._compact.sheet === 'data');

        // 3D: x, y, z make one curve.
        await choosePlotType('phase3d');
        await tapSignal('x');
        await tapSignal('y');
        assert.equal(await rolesPage.locator('#variables-tree .tree-item[data-var-name="y"]').getAttribute('data-compact-role'), 'y …',
            'the curve being chosen marks its signals');
        assert.match(await rolesPage.locator('.compact-phase-text').innerText(), /Z signal/, 'and says the Z is next');
        await tapSignal('z');
        await rolesPage.waitForFunction(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div);
        assert.deepEqual((await rolesState()).curves, ['x/y/z'], 'x, y, z: one 3D curve');

        // A slow double tap, then a drag, pans the scene; one finger alone
        // still orbits it.
        await rolesPage.locator('.compact-sheet-close').click();
        await rolesPage.waitForFunction(() => window.app._compact.sheet === null);
        await rolesPage.waitForTimeout(600);
        const sceneBox = await rolesPage.evaluate(() => {
            const r = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout.scene._scene.container.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        const camera = () => rolesPage.evaluate(() => {
            const { eye, center } = window.app.plotManager.plots.get(window.app._compactActivePanelId()).div._fullLayout.scene._scene.getCamera();
            return { eye, center };
        });
        const sceneCdp = await rolesContext.newCDPSession(rolesPage);
        const finger = (type, x, y) => sceneCdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        const lookOf = (cam) => [cam.eye.x - cam.center.x, cam.eye.y - cam.center.y, cam.eye.z - cam.center.z];
        const cosine = (a, b) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
        const panOnce = async (slow) => {
            const before = await camera();
            await finger('touchStart', sceneBox.x, sceneBox.y); await rolesPage.waitForTimeout(60); await finger('touchEnd');
            await rolesPage.waitForTimeout(420);
            if (slow) {
                await finger('touchStart', sceneBox.x, sceneBox.y); await rolesPage.waitForTimeout(60); await finger('touchEnd');
                await rolesPage.waitForSelector('.touch-window-zoom-hint');
            }
            await finger('touchStart', sceneBox.x, sceneBox.y);
            for (let i = 1; i <= 8; i++) { await finger('touchMove', sceneBox.x + i * 8, sceneBox.y + i * 4); await rolesPage.waitForTimeout(16); }
            await finger('touchEnd');
            await rolesPage.waitForTimeout(400);
            const after = await camera();
            const moved = Math.hypot(after.center.x - before.center.x, after.center.y - before.center.y, after.center.z - before.center.z);
            return { moved, cos: cosine(lookOf(before), lookOf(after)) };
        };
        for (const slow of [false, true]) {
            const { moved, cos } = await panOnce(slow);
            assert.ok(moved > 1e-3, `${slow ? 'two slow taps, then a drag' : 'a tap, then a drag'}: the 3D scene pans`);
            assert.ok(cos > 0.9999, `and does not rotate (cos = ${cos})`);
        }
        await rolesPage.waitForTimeout(800);
        const beforeOrbit = await camera();
        await finger('touchStart', sceneBox.x, sceneBox.y);
        for (let i = 1; i <= 8; i++) { await finger('touchMove', sceneBox.x + i * 10, sceneBox.y); await rolesPage.waitForTimeout(16); }
        await finger('touchEnd');
        await rolesPage.waitForTimeout(400);
        assert.ok(cosine(lookOf(beforeOrbit), lookOf(await camera())) < 0.9999, 'one finger alone still orbits');
        await sceneCdp.detach();
        await rolesPage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await rolesPage.waitForFunction(() => window.app._compact.sheet === 'data');

        // 2D animation: x₁, x₂; a third tap is refused, a tap on one takes it off.
        await choosePlotType('state-anim-2d');
        assert.equal((await rolesState()).mode, 'state-anim');
        await tapSignal('x');
        await tapSignal('y');
        await rolesPage.waitForFunction(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div);
        assert.deepEqual((await rolesState()).slots, ['x', 'y'], 'x₁ and x₂, in the order tapped');
        assert.equal(await rolesPage.locator('#variables-tree .tree-item[data-var-name="x"]').getAttribute('data-compact-role'), 'x₁');
        await tapSignal('z');
        assert.match(await rolesPage.locator('.compact-toast').innerText(), /2 state variables/, 'a full state says so');
        assert.deepEqual((await rolesState()).slots, ['x', 'y']);
        await rolesPage.locator('.compact-sheet-close').click();
        await rolesPage.waitForFunction(() => window.app._compact.sheet === null);
        const play = rolesPage.locator('.compact-active-panel .sa-play-btn');
        assert.ok((await play.boundingBox()).height >= 44, 'play is finger-sized');
        assert.equal(await rolesPage.locator('.compact-active-panel .sa-toggle').first().isVisible(), false,
            'the display checkboxes leave the bar');
        await shot(rolesPage, 'anim-2d');
        // Playing, it keeps still under a finger (Safari drops a tap's click
        // when the page changes during it), and pause stops it at one tap.
        const animFrame = () => rolesPage.evaluate(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).animFrame);
        const animPlaying = () => rolesPage.evaluate(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId()).animPlaying);
        if (!(await animPlaying())) await play.tap();
        await rolesPage.waitForFunction(() => window.app.plotManager.plots.get(window.app._compactActivePanelId()).animFrame > 5);
        const touchCdp = await rolesContext.newCDPSession(rolesPage);
        await touchCdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 300 }] });
        const heldAt = await animFrame();
        await rolesPage.waitForTimeout(500);
        assert.equal(await animFrame(), heldAt, 'a finger on the screen holds the animation still');
        await touchCdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await rolesPage.waitForFunction((at) => window.app.plotManager.plots.get(window.app._compactActivePanelId()).animFrame !== at, heldAt, { timeout: 5000 });
        await touchCdp.detach();
        await play.tap();
        assert.equal(await animPlaying(), false, 'pause stops it at the first tap');
        const pausedAt = await animFrame();
        await rolesPage.waitForTimeout(400);
        assert.equal(await animFrame(), pausedAt, 'and it stays stopped');
        // …for switches in the Plot sheet, which set the animation's own.
        await rolesPage.locator('.compact-nav-btn[data-sheet="plot"]').click();
        const fullSwitch = rolesPage.locator('.compact-state-display .compact-switch-row', { hasText: 'full trajectory' }).locator('input');
        assert.equal(await fullSwitch.isChecked(), true);
        await fullSwitch.click();
        assert.equal(await rolesPage.evaluate(() => document.querySelector('.compact-active-panel .sa-chk-full').checked), false,
            'a switch sets the animation\'s own checkbox');
        await rolesPage.locator('.compact-nav-btn[data-sheet="data"]').click();
        await tapSignal('x');
        assert.deepEqual((await rolesState()).slots, ['y'], 'a tap on an assigned signal takes it off');

        // 3D animation: x₁, x₂, x₃.
        await choosePlotType('state-anim-3d');
        await tapSignal('x');
        await tapSignal('y');
        await tapSignal('z');
        await rolesPage.waitForFunction(() => !!window.app.plotManager.plots.get(window.app._compactActivePanelId())?.div);
        const anim3 = await rolesState();
        assert.equal(anim3.dim, 3);
        assert.deepEqual(anim3.slots, ['x', 'y', 'z'], 'a 3D animation from three taps');
        assert.deepEqual(rolesErrors, [], 'no page errors with 3D and the animations');
        await rolesContext.close();
    }

    // ── iOS: nothing may zoom the page in ───────────────────────────────────
    // Safari zooms in when a field under 16 px takes focus and stays zoomed,
    // the layout cut at the right (seen on an iPhone with the animation speed
    // selector). WebKit's GestureEvent is what the app detects iOS by.
    const ios = await browser.newContext({
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    });
    await ios.addInitScript(() => { window.GestureEvent = function GestureEvent() {}; });
    const ipage = await ios.newPage();
    const ierrors = [];
    ipage.on('pageerror', e => ierrors.push(e.message));
    await ipage.goto(baseUrl);
    await ipage.waitForFunction(() => window.app?.plotManager && document.documentElement.classList.contains('compact'));
    assert.match(
        await ipage.evaluate(() => document.querySelector('meta[name="viewport"]').content),
        /maximum-scale=1/,
        'on iOS the phone layout stops the zoom on focus',
    );
    // The Lorenz example: a 3D state animation, with its speed selector.
    await ipage.locator('.compact-try-example').click();
    await ipage.locator('.compact-sheet .compact-menu-btn', { hasText: 'Lorenz' }).first().click();
    // Loading says how to stop it with a button: a phone has no Escape key.
    await ipage.waitForSelector('#example-loading-overlay #example-loading-cancel', { state: 'visible' });
    assert.equal(await ipage.locator('#example-loading-overlay .overlay-escape-hint').isVisible(), false,
        'no "press Escape" on a phone');
    await ipage.waitForFunction(() => document.querySelector('.state-anim-controls .sa-speed'), null, { timeout: 60000 });
    await ipage.waitForTimeout(800);
    const small = await ipage.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
        .filter(el => !['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(el.type))
        .filter(el => parseFloat(getComputedStyle(el).fontSize) < 16)
        .map(el => el.className || el.id || el.tagName));
    assert.deepEqual(small, [], 'no field is small enough for iOS to zoom into');
    assert.equal(
        await ipage.evaluate(() => getComputedStyle(document.querySelector('.plots-area')).touchAction),
        'none',
        'a pinch on the plot is the plot\'s, not the page\'s',
    );
    assert.equal(await ipage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    if (shots) await ipage.screenshot({ path: `${shots}/compact-ios-lorenz.png` });
    assert.deepEqual(ierrors, [], 'no page errors on iOS');
    await ios.close();

    // ── No page full screen (iPhone Safari): no dead entry in More ──────────
    {
        const noFs = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        await noFs.addInitScript(() => {
            for (const name of ['fullscreenEnabled', 'webkitFullscreenEnabled']) {
                Object.defineProperty(Document.prototype, name, { configurable: true, get: () => false });
            }
        });
        const noFsPage = await noFs.newPage();
        await noFsPage.goto(baseUrl);
        await noFsPage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        assert.equal(await noFsPage.evaluate(() => document.fullscreenEnabled), false);
        await noFsPage.locator('.compact-nav-btn[data-sheet="more"]').click();
        await noFsPage.waitForSelector('.compact-page-more .compact-segmented');
        assert.equal(await noFsPage.locator('.compact-fullscreen-entry').count(), 0, 'More does not offer a full screen the browser lacks');
        assert.equal(await noFsPage.evaluate(() => document.getElementById('fullscreen-btn').hidden), true, 'as the top bar\'s button hides');
        await noFs.close();
    }

    // ── A tablet with the desktop layout: the top bar's button takes a tap ──
    {
        const tablet = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
        const tabletPage = await tablet.newPage();
        await tabletPage.goto(baseUrl);
        await tabletPage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        assert.equal(await tabletPage.evaluate(() => document.documentElement.classList.contains('compact')), false, 'a tablet sideways keeps the desktop layout');
        // The empty panel's hint is worded for a finger: no Ctrl, no Shift.
        const touchHints = await tabletPage.locator('.layout-panel-placeholder .layout-panel-placeholder-hint').allInnerTexts();
        assert.deepEqual(touchHints, [
            'Press and hold a variable, then drag it onto this panel.',
            'Tap legend items to show or hide traces.',
        ], 'a touch-first device in the desktop layout reads how a finger does it');
        await tabletPage.evaluate(() => window.app.setLanguage('fr'));
        const frHints = (await tabletPage.locator('.layout-panel-placeholder').innerText());
        assert.match(frHints, /Appuyez longuement sur une variable/, 'in the language of the app');
        assert.doesNotMatch(frHints, /Ctrl|Maj\+/);
        await tabletPage.evaluate(() => window.app.setLanguage('en'));
        const fsButton = tabletPage.locator('#fullscreen-btn');
        assert.equal(await fsButton.isVisible(), true);
        await fsButton.tap();
        await tabletPage.waitForFunction(() => document.fullscreenElement === document.documentElement);
        await tabletPage.waitForFunction(() => document.getElementById('fullscreen-btn').getAttribute('aria-pressed') === 'true');
        await fsButton.tap();
        await tabletPage.waitForFunction(() => !document.fullscreenElement);
        // The window a slow double tap draws is a finger's box zoom in the
        // desktop layout too: a touch screen on a computer has no other. The
        // same taps arm it, and a diagonal drag zooms X and Y together.
        {
            await tabletPage.setInputFiles('#file-input', [makeCsv()]);
            await tabletPage.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
            await tabletPage.evaluate(() => {
                const panelEl = document.querySelector('.layout-panel');
                window.app.plotManager.addTrace(panelEl.dataset.id, 'voltage', panelEl);
            });
            await tabletPage.waitForFunction(() => !!document.querySelector('.layout-panel .js-plotly-plot')?._fullLayout?.xaxis?._length);
            await tabletPage.waitForTimeout(600);
            const spot = await tabletPage.evaluate(() => {
                const div = document.querySelector('.layout-panel .js-plotly-plot');
                const r = div.getBoundingClientRect();
                const { xaxis, yaxis } = div._fullLayout;
                return { x: r.left + xaxis._offset + xaxis._length * 0.4, y: r.top + yaxis._offset + yaxis._length * 0.4 };
            });
            const view = () => tabletPage.evaluate(() => {
                const layout = document.querySelector('.layout-panel .js-plotly-plot')._fullLayout;
                return { x: layout.xaxis.range.map(Number), y: layout.yaxis.range.map(Number) };
            });
            const before = await view();
            // The one-time "Using this on a touch screen" dialog names the gesture,
            // and is closed before the plot is touched.
            const hintDialog = tabletPage.locator('.modal-overlay.show');
            if (await hintDialog.count()) {
                assert.match(await hintDialog.innerText(), /touch again and drag: a window/, 'the touch screen dialog names the window');
                await hintDialog.locator('button').last().tap();
                await tabletPage.waitForFunction(() => !document.querySelector('.modal-overlay.show'));
            }
            const tcdp = await tablet.newCDPSession(tabletPage);
            const touch = (type, x, y) => tcdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
            await touch('touchStart', spot.x, spot.y); await tabletPage.waitForTimeout(60); await touch('touchEnd');
            await tabletPage.waitForTimeout(420);
            await touch('touchStart', spot.x, spot.y); await tabletPage.waitForTimeout(60); await touch('touchEnd');
            await tabletPage.waitForTimeout(200);
            assert.equal(await tabletPage.locator('.touch-window-zoom-hint').count(), 1, 'the desktop layout offers the window too');
            await touch('touchStart', spot.x, spot.y);
            for (let i = 1; i <= 8; i++) { await touch('touchMove', spot.x + i * 12, spot.y + i * 10); await tabletPage.waitForTimeout(16); }
            assert.equal(await tabletPage.locator('.touch-window-zoom-band').count(), 1, 'and draws it under the finger');
            await touch('touchEnd');
            await tabletPage.waitForFunction((b) => {
                const layout = document.querySelector('.layout-panel .js-plotly-plot')._fullLayout;
                return (layout.xaxis.range[1] - layout.xaxis.range[0]) < 0.5 * (b.x[1] - b.x[0]);
            }, before, { timeout: 5000 });
            const after = await view();
            assert.ok((after.x[1] - after.x[0]) < 0.5 * (before.x[1] - before.x[0]), 'a diagonal drag zooms X');
            assert.ok((after.y[1] - after.y[0]) < 0.5 * (before.y[1] - before.y[0]), 'and Y');
            assert.equal(await tabletPage.locator('.touch-window-zoom-hint, .touch-window-zoom-band').count(), 0, 'the hint and the window are gone');
            // A single finger still pans; it does not draw a window without the taps.
            await tabletPage.waitForTimeout(700);
            const panned = await view();
            await touch('touchStart', spot.x, spot.y);
            for (let i = 1; i <= 6; i++) { await touch('touchMove', spot.x + i * 10, spot.y); await tabletPage.waitForTimeout(30); }
            assert.equal(await tabletPage.locator('.touch-window-zoom-band').count(), 0, 'one finger alone draws no window');
            await touch('touchEnd');
            await tabletPage.waitForTimeout(300);
            const moved = await view();
            assert.ok(Math.abs((moved.x[1] - moved.x[0]) - (panned.x[1] - panned.x[0])) < 1e-6 * Math.abs(panned.x[1] - panned.x[0]), 'and keeps the span: a pan');
            await tcdp.detach();
        }
        await tablet.close();
    }

    // ── A tablet upright: the top bar starts at its left edge ───────────────
    // The row of controls is wider than the window there. It scrolls, from its
    // first button, and the brand gives way to it whole — title, then badge,
    // then logo (src/ui/top-bar-scroll.js) — exactly as in a mouse window of
    // the same size: nothing is cut in half at the left edge.
    {
        const topBarAt = async (options) => {
            const context = await browser.newContext(options);
            await context.addInitScript(() => { try { localStorage.setItem('omv_touch_hint_seen', '1'); } catch (_) { /* private mode */ } });
            const tabletPage = await context.newPage();
            await tabletPage.goto(baseUrl);
            await tabletPage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
            await tabletPage.waitForTimeout(400);
            const seen = await tabletPage.evaluate(() => {
                const bar = document.querySelector('.top-bar');
                const row = bar.querySelector('.top-bar-right');
                const brand = bar.querySelector('.top-bar-left');
                const box = el => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; };
                const shown = el => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
                const first = [...row.children].find(child => child.getBoundingClientRect().width > 0);
                return {
                    compact: document.documentElement.classList.contains('compact'),
                    pageScroll: window.scrollX + document.scrollingElement.scrollLeft,
                    rowScroll: row.scrollLeft,
                    rowScrolls: row.scrollWidth > row.clientWidth + 1,
                    rowBox: box(row),
                    firstButton: box(first),
                    brand: ['as-logo', 'is-squeezed', 'without-badge'].filter(name => brand.classList.contains(name)),
                    // What of the brand is drawn, and where.
                    brandParts: [...brand.querySelectorAll('.app-logo, h1')].filter(el => shown(el) && shown(brand)).map(box),
                    tabs: box(bar.querySelector('.workspace-tabs')),
                    width: window.innerWidth,
                };
            });
            await context.close();
            return seen;
        };
        for (const viewport of [{ width: 768, height: 1024 }, { width: 820, height: 1180 }, { width: 744, height: 1133 }]) {
            const label = `${viewport.width}×${viewport.height}`;
            const touch = await topBarAt({ viewport, hasTouch: true });
            const mouse = await topBarAt({ viewport });
            assert.equal(touch.compact, false, `${label}: a tablet upright keeps the desktop layout`);
            assert.equal(touch.pageScroll, 0, `${label}: the page is not scrolled sideways`);
            assert.equal(touch.rowScroll, 0, `${label}: the row of controls starts at its first button`);
            assert.ok(touch.firstButton.left >= touch.rowBox.left && touch.firstButton.right <= touch.width,
                `${label}: which is whole, inside the window`);
            assert.ok(touch.tabs.left >= 0 && touch.rowBox.left >= touch.tabs.right, `${label}: after the tab strip, not over it`);
            for (const part of touch.brandParts) {
                assert.ok(part.left >= 0 && part.right <= touch.width, `${label}: what is drawn of the brand is whole (${JSON.stringify(part)})`);
            }
            assert.deepEqual(touch, mouse, `${label}: the same bar as a mouse window of that size`);
        }
        // Sideways there is room for the logo, and it is all there.
        const landscape = await topBarAt({ viewport: { width: 1024, height: 768 }, hasTouch: true });
        assert.deepEqual(landscape.brand, ['as-logo', 'without-badge']);
        assert.equal(landscape.rowScrolls, false, 'a tablet sideways shows the whole row');
        assert.equal(landscape.brandParts.length, 1, 'with the logo');
        assert.ok(landscape.brandParts[0].left >= 0 && landscape.brandParts[0].width === 30, 'whole, at the left edge');
    }

    // ── Desktop: untouched ──────────────────────────────────────────────────
    const desktop = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const dpage = await desktop.newPage();
    const derrors = [];
    dpage.on('pageerror', e => derrors.push(e.message));
    await dpage.goto(baseUrl);
    await dpage.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    assert.equal(await dpage.evaluate(() => document.documentElement.classList.contains('compact')), false, 'a desktop window keeps the desktop layout');
    assert.doesNotMatch(await dpage.evaluate(() => document.querySelector('meta[name="viewport"]').content), /maximum-scale/);
    assert.equal(await dpage.locator('#compact-nav').isVisible(), false);
    assert.equal(await dpage.locator('#compact-appbar').isVisible(), false);
    assert.equal(await dpage.locator('.top-bar').isVisible(), true);
    assert.equal(await dpage.locator('#sidebar').isVisible(), true);
    assert.equal(await dpage.locator('.layout-panel-toolbar').first().isVisible(), true);
    assert.equal(await dpage.locator('.compact-try-example').isVisible(), false);
    assert.deepEqual(await dpage.locator('.layout-panel-placeholder .layout-panel-placeholder-hint').allInnerTexts(), [
        'Ctrl/Cmd-click to multi-select variables before dragging.',
        'Click legend items to show or hide traces. Shift+Click to remove trace.',
    ], 'with a mouse and a keyboard the empty panel names the keys');

    // ── From the desktop to the phone layout, and back ──────────────────────
    await dpage.locator('#extra-menu-btn').click();
    await dpage.locator('#extra-menu .extra-menu-item', { hasText: 'Mobile version' }).click();
    await dpage.waitForFunction(() => document.documentElement.classList.contains('compact'));
    assert.equal(await dpage.locator('#compact-nav').isVisible(), true, 'the menu switches a desktop window to the phone layout');
    assert.equal(await dpage.locator('.top-bar').isVisible(), false);
    if (shots) await dpage.screenshot({ path: `${shots}/compact-desktop-switched.png` });
    await dpage.locator('.compact-nav-btn[data-sheet="more"]').click();
    assert.equal(
        await dpage.locator('.compact-sheet .compact-menu-btn', { hasText: 'Mobile version' }).count(),
        0,
        'the phone layout does not offer itself',
    );
    await dpage.locator('.compact-segment', { hasText: 'Automatic' }).click();
    await dpage.waitForFunction(() => !document.documentElement.classList.contains('compact'));
    assert.equal(await dpage.locator('.top-bar').isVisible(), true, 'Automatic brings the desktop layout back');
    assert.equal(await dpage.locator('#sidebar').isVisible(), true, 'with its sidebar where it was');

    // The desktop's corner button, the legend's, is above the lines too (#370).
    {
        await dpage.setInputFiles('#file-input', [makeCsv()]);
        await dpage.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const panelId = await dpage.evaluate(() => document.querySelector('.layout-panel').dataset.id);
        await dpage.evaluate((id) => {
            const panelEl = document.querySelector(`.layout-panel[data-id="${id}"]`);
            window.app.plotManager.addTrace(id, 'voltage', panelEl);
        }, panelId);
        await dpage.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, panelId);
        await dpage.evaluate(id => window.app.plotManager._toggleCursors(id), panelId);
        await dpage.waitForTimeout(400);
        const under = await linesUnderCornerButtons(dpage, panelId);
        assert.ok(under.count >= 1, 'the legend’s button is checked on the desktop');
        assert.deepEqual(under.wrong, [], 'no cursor or hover line is drawn over it');
    }
    assert.deepEqual(derrors, [], 'no page errors on the desktop');
    await desktop.close();

    console.log('compact layout e2e: ok');
} finally {
    await browser.close();
    await server.close();
}
