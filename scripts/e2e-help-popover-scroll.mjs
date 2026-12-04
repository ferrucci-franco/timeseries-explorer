// A long help popover fits the window and scrolls inside itself, instead of
// running off the bottom of the screen — on a short window, in a real browser.
//
//   · the formula help of Derived variables (two columns, still taller than a
//     short window): it ends inside the window, it scrolls (overflow auto,
//     with the app's own scrollbar), and its last line can be scrolled into
//     view;
//   · the digital filter's help (the data-tool help panels share its
//     positioner) and the display settings' help (a popover under its
//     button): the same;
//   · the help of a file's time transform: it ends inside the window too;
//   · **bold** around a formula with its own `*` renders as bold, not as
//     stars (the formula help's time-axis line showed
//     "**sin(2*pi*t/(24*3600)) is a daily cycle…").
//
// Needs a Chromium for Playwright. Run with `npm run e2e:help-popover-scroll`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,v'];
for (let i = 0; i < 200; i++) lines.push(`${i * 0.1},${Math.sin(i / 7).toFixed(4)}`);

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const errors = [];

// Where a popover sits and whether it scrolls to its end.
const measure = (page, selector) => page.evaluate(async (selector) => {
    const el = [...document.querySelectorAll(selector)].find(node => !node.hidden && node.getClientRects().length);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const scrolls = el.scrollHeight > el.clientHeight + 1;
    el.scrollTop = el.scrollHeight;
    await new Promise(r => requestAnimationFrame(() => r()));
    const last = el.lastElementChild?.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
        top: rect.top, bottom: rect.bottom, viewport: innerHeight,
        barBottom: document.querySelector('.top-bar')?.getBoundingClientRect().bottom || 0,
        overflowY: style.overflowY, scrolls,
        lastShown: !last || (last.bottom <= box.bottom + 1 && last.bottom > box.top),
        atEnd: Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight) <= 1,
    };
}, selector);
const fits = (m, label, { mustScroll = false } = {}) => {
    assert.ok(m, `${label}: open`);
    assert.ok(m.top >= 0 && m.bottom <= m.viewport + 0.5, `${label}: inside the window (${Math.round(m.top)}…${Math.round(m.bottom)} of ${m.viewport})`);
    assert.ok(m.top >= m.barBottom - 0.5, `${label}: below the top bar, which would hide its first lines (top ${Math.round(m.top)}, bar ${Math.round(m.barBottom)})`);
    if (mustScroll) assert.ok(m.scrolls, `${label}: taller than the room, so it scrolls`);
    if (m.scrolls) {
        assert.ok(['auto', 'scroll'].includes(m.overflowY), `${label}: it scrolls inside itself (${m.overflowY})`);
        assert.ok(m.atEnd && m.lastShown, `${label}: its last line can be scrolled into view`);
    }
};

try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 560 } })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [{ name: 'help.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') }]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });

    // ── The formula help ──
    await page.click('#derived-help-toggle');
    await page.waitForSelector('#derived-help-popover:not([hidden])');
    fits(await measure(page, '#derived-help-popover'), 'formula help', { mustScroll: true });
    const bold = await page.evaluate(() => {
        const span = document.querySelector('#derived-help-popover [data-i18n-rich="derivedHelpGeneratedT"]');
        return { text: span?.textContent || '', strong: [...(span?.querySelectorAll('strong') || [])].map(s => s.textContent) };
    });
    assert.ok(!bold.text.includes('**'), `no stars left in the text (${bold.text})`);
    assert.ok(bold.strong.includes('sin(2*pi*t/(24*3600))'), `the formula is bold (${bold.strong.join(' | ')})`);
    // On a window that grows the cap follows on the next opening.
    await page.click('#derived-help-toggle');
    await page.waitForSelector('#derived-help-popover[hidden]', { state: 'attached' });

    // ── The digital filter's help (the data-tool panels' positioner) ──
    const opened = await page.evaluate(() => {
        const toggle = document.querySelector('#filter-help-toggle, .data-tool-help-toggle');
        if (!toggle) return false;
        window.app._toggleFilterHelpPopover?.(true);
        return true;
    });
    if (opened) {
        const m = await measure(page, '.derived-help-popover.data-tool-help-wide');
        if (m) fits(m, 'filter help');
        await page.evaluate(() => window.app._toggleFilterHelpPopover?.(false));
    }

    // ── The display settings' help ──
    await page.evaluate(() => window.app.showDisplaySettings());
    await page.waitForSelector('.plot-settings-help-btn');
    await page.click('.plot-settings-help-btn');
    fits(await measure(page, '.plot-settings-help-popover'), 'display settings help');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelectorAll('.modal-overlay, .plot-settings-overlay').forEach(el => el.remove()));

    // ── A file's time transform help, near the bottom of a short window ──
    await page.evaluate(() => window.app._toggleFileTransformPanel([...window.app.plotManager.files.keys()][0]));
    await page.waitForSelector('.file-transform-help-btn, .file-transform-warning-btn');
    const helpButtons = await page.locator('.file-transform-help-btn, .file-transform-warning-btn').count();
    for (let i = 0; i < helpButtons; i++) {
        const btn = page.locator('.file-transform-help-btn, .file-transform-warning-btn').nth(i);
        if (!(await btn.isVisible())) continue;
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        const m = await measure(page, '.file-transform-help-popover');
        if (m) fits(m, `time transform help ${i + 1}`);
        await page.mouse.click(5, 5);
        await page.waitForTimeout(100);
    }

    assert.deepEqual(errors, [], 'no page errors');
    console.log('help popover scroll e2e: long helps fit a short window and scroll to their end; bold formulas render — ok');
} finally {
    await browser.close();
    await server.close();
}
