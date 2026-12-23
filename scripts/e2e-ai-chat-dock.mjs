// The Assistant panel docked beside the plots (ai-chat-methods.js).
//
//   node scripts/e2e-ai-chat-dock.mjs
//
// Floating, the panel covers part of the plots and their analysis panels.
// Docked, it is a column at the right of the main container and the plots
// make room for it: nothing is under it. Checked here: the plots and the
// panel side by side, the plot redrawn to its narrower pane; the width set
// from the left edge and kept; minimised or closed, the plots take the room
// back; the choice and the width kept over a reload; set_layout docks it and
// get_state says so; floating again gives the plots the whole width; on a
// phone the panel is a sheet whatever was chosen, with no dock button.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['t,wave'];
for (let i = 0; i < 2000; i++) lines.push(`${(i * 0.01).toFixed(2)},${Math.sin(i / 20).toFixed(6)}`);
const file = { name: 'dock.csv', mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) };
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const near = (actual, expected, what, tolerance = 3) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, expected ${expected}`);
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)));

async function load(page) {
    await page.goto(url);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 60000 });
    const added = await page.evaluate(({ client }) => window.app._aiRunner().call('add_signal', { plot: 'active', signals: [{ name: 'wave' }] }, { client, connection: 'dock' }), { client: CLIENT });
    assert.ok(added.ok, JSON.stringify(added));
    await settle(page);
}

// Where things are: the plots' area, the panel, and the drawn plot.
const boxes = page => page.evaluate(() => {
    const rect = el => { const b = el?.getBoundingClientRect(); return b ? { left: b.left, right: b.right, width: b.width, top: b.top, bottom: b.bottom } : null; };
    const chat = document.getElementById('ai-chat');
    const plotDiv = [...window.app.plotManager.plots.values()].find(p => p.div)?.div;
    return {
        width: innerWidth,
        content: rect(document.querySelector('.content-area')),
        chat: chat && !chat.hidden ? rect(chat) : null,
        inContainer: chat?.parentElement?.classList.contains('main-container') || false,
        docked: chat?.classList.contains('is-docked') || false,
        svg: rect(plotDiv?.querySelector('.main-svg')),
        // The empty chat's line pointing to ◨ (the chat view, not its setup).
        hint: (() => { const h = chat?.querySelector('.ai-chat-dock-hint'); return h ? h.checkVisibility() : null; })(),
        dockButton: (() => { const b = chat?.querySelector('.ai-chat-btn-dock'); return b ? { shown: getComputedStyle(b).display !== 'none', pressed: b.getAttribute('aria-pressed') } : null; })(),
        stored: JSON.parse(localStorage.getItem('omv-ai-chat-dock') || 'null'),
    };
});

const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await load(page);

// ─── Floating: over the plots ─────────────────────────────────────────
await page.evaluate(() => window.app.openAiChat());
await settle(page);
let b = await boxes(page);
assert.equal(b.docked, false, 'it floats by default');
// The empty conversation says where to dock it, while it floats.
await page.evaluate(() => window.app._aiChatShow('chat'));
b = await boxes(page);
assert.equal(b.hint, true, 'floating, the empty chat points to ◨');
near(b.content.right, b.width, 'floating, the plots run to the window\'s edge');
assert.ok(b.chat.left < b.content.right, 'and the panel lies over them');
const fullSvg = b.svg.width;

// ─── Docked: beside them ──────────────────────────────────────────────
assert.equal(b.dockButton.shown, true);
await page.click('.ai-chat-btn-dock');
await settle(page);
b = await boxes(page);
assert.equal(b.docked, true);
assert.equal(b.inContainer, true, 'the panel is in the main container\'s row');
assert.equal(b.dockButton.pressed, 'true');
assert.equal(b.hint, false, 'docked, the line is gone');
near(b.chat.right, b.width, 'docked at the right edge');
assert.ok(b.content.right <= b.chat.left + 1, `the plots end where the panel begins (${b.content.right} ≤ ${b.chat.left})`);
assert.ok(b.svg.right <= b.chat.left + 1, 'the drawn plot is not under the panel');
assert.ok(b.svg.width < fullSvg - 200, `the plot is redrawn narrower (${b.svg.width} < ${fullSvg})`);
near(b.chat.top, b.content.top, 'level with the plots');
near(b.chat.bottom, b.content.bottom, 'as tall as the plots');
assert.deepEqual(b.stored?.docked, true, 'the choice is kept');

// ─── Sized from its left edge ─────────────────────────────────────────
const before = b.chat.width;
const handle = await page.$('.ai-chat-dock-handle');
const hb = await handle.boundingBox();
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(hb.x + hb.width / 2 - 120, hb.y + hb.height / 2, { steps: 6 });
await page.mouse.up();
await settle(page);
b = await boxes(page);
near(b.chat.width, before + 120, 'dragged 120 px to the left, 120 px wider', 4);
assert.ok(b.content.right <= b.chat.left + 1, 'the plots still end where it begins');
near(b.stored.width, b.chat.width, 'the width is kept', 2);
const dockedWidth = b.chat.width;

// ─── Minimised or closed: the room goes back to the plots ─────────────
await page.click('.ai-chat-btn-minimize');
await settle(page);
b = await boxes(page);
near(b.content.right, b.width, 'minimised, the plots take the whole width');
near(b.svg.width, fullSvg, 'and are drawn to it', 4);
await page.click('#ai-chat .ai-chat-header');
await settle(page);
b = await boxes(page);
assert.equal(b.docked, true, 'brought back, it is docked again');
near(b.chat.width, dockedWidth, 'at its width', 2);
await page.evaluate(() => window.app.closeAiChat());
await settle(page);
b = await boxes(page);
near(b.content.right, b.width, 'closed, the plots take the whole width');

// ─── Kept over a reload ───────────────────────────────────────────────
await load(page);
await page.evaluate(() => window.app.openAiChat());
await settle(page);
b = await boxes(page);
assert.equal(b.docked, true, 'docked after a reload');
near(b.chat.width, dockedWidth, 'at the width it had', 2);
assert.ok(b.content.right <= b.chat.left + 1);

// ─── Floating again ───────────────────────────────────────────────────
await page.click('.ai-chat-btn-dock');
await settle(page);
b = await boxes(page);
assert.equal(b.docked, false);
assert.equal(b.inContainer, false, 'back in the page\'s body');
near(b.content.right, b.width, 'the plots take the whole width');
near(b.svg.width, fullSvg, 'and are drawn to it', 4);

// ─── set_layout and get_state ─────────────────────────────────────────
const call = (name, args) => page.evaluate(({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'dock' }), { name, args, client: CLIENT });
let answer = await call('set_layout', { assistant_panel: { docked: true, width_px: 500 } });
assert.ok(answer.ok, JSON.stringify(answer));
assert.equal(answer.result.layout.assistant_panel.docked, true, JSON.stringify(answer.result.layout.assistant_panel));
near(answer.result.layout.assistant_panel.width_px, 500, 'the width asked for', 2);
await settle(page);
b = await boxes(page);
assert.ok(b.content.right <= b.chat.left + 1);
const state = await call('get_state', { detail: 'full' });
const panel = state.result.layout?.assistant_panel ?? state.result.assistant_panel;
assert.equal(panel?.docked, true, `get_state says it is docked: ${JSON.stringify(panel)}`);
answer = await call('set_layout', { assistant_panel: { docked: false } });
assert.equal(answer.result.layout.assistant_panel.docked, false);
answer = await call('set_layout', { assistant_panel: { docked: true } });
assert.equal(answer.result.layout.assistant_panel.docked, true);
// A plot's id in a reply is shown as the app names the plot; an id of no plot stays.
const named = await page.evaluate(() => {
    const id = [...window.app.plotManager.plots.keys()].map(String)[0];
    const line = window.app._aiChatLine('ai-chat-assistant', `In \`${id}\` and ${id}, not p_zzzzzzz.`);
    return line.textContent;
});
assert.equal(named, 'In plot 1 and plot 1, not p_zzzzzzz.', named);
assert.deepEqual(errors, []);
await context.close();

// ─── A phone: a sheet whatever was chosen ─────────────────────────────
const phone = await browser.newContext({ viewport: { width: 400, height: 800 }, hasTouch: true });
const small = await phone.newPage();
await small.goto(url);
await small.waitForFunction(() => window.app?.plotManager, null, { timeout: 60000 });
await small.evaluate(() => localStorage.setItem('omv-ai-chat-dock', JSON.stringify({ docked: true, width: 500 })));
await small.evaluate(() => window.app.openAiChat());
await settle(small);
b = await boxes(small);
assert.equal(b.dockButton.shown, false, 'no dock button on a phone');
await small.evaluate(() => window.app._aiChatShow('chat'));
assert.equal((await boxes(small)).hint, false, 'nor the line that points to it');
assert.ok(b.chat.width > 360 && b.chat.left < 20, `the panel is the phone's sheet (${JSON.stringify(b.chat)})`);
const geometry = await small.evaluate(() => window.app._aiChatGeometry());
assert.equal(geometry.docked, false, `not reported docked on a phone: ${JSON.stringify(geometry)}`);
await phone.close();

await browser.close();
await server.close();
console.log('e2e ai-chat-dock: docked beside the plots, sized from its edge, kept, given back when minimised or closed, set by set_layout; ids in replies named; a sheet on a phone');
