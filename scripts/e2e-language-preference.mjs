// The language the app opens in, in a real browser:
//
//   · a browser in Spanish (es-AR) opens the app in Spanish; one in German,
//     which the app does not speak, in English;
//   · a language picked in the menu is remembered across a reload, over the
//     browser's;
//   · a saved session in another language applies it, but the next start goes
//     back to the language picked by hand;
//   · the phone's settings sheet remembers its choice too;
//   · the guide's frame (demo mode) neither follows nor writes the preference.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:language-preference`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const errors = [];

const ready = page => page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
const lang = page => page.evaluate(() => ({ app: window.app.language, html: document.documentElement.lang, stored: localStorage.getItem('omv_ui_language') }));

async function open(locale, viewport = { width: 1400, height: 900 }) {
    const context = await browser.newContext({ locale, viewport });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await ready(page);
    return { context, page };
}

try {
    // ── The browser's language, nothing chosen yet ──
    {
        const { context, page } = await open('es-AR');
        assert.deepEqual(await lang(page), { app: 'es', html: 'es', stored: null }, 'a browser in Spanish opens the app in Spanish, remembering nothing');
        assert.equal(await page.textContent('#language-menu-btn .language-menu-code'), 'ES', 'and the language button says so');

        // ── Picked in the menu: remembered over the browser's ──
        await page.click('#language-menu-btn');
        await page.click('.lang-btn[data-lang="fr"]');
        assert.deepEqual(await lang(page), { app: 'fr', html: 'fr', stored: 'fr' }, 'French picked and remembered');
        await page.reload();
        await ready(page);
        assert.equal((await lang(page)).app, 'fr', 'after a reload: still French, though the browser is in Spanish');

        // ── A session in Italian applies Italian, and is not remembered ──
        // What restoring a session does with the language it carries
        // (_applySessionSettings, session-methods.js), on the settings of a
        // real snapshot.
        await page.evaluate(() => {
            const snapshot = window.app._createSessionSnapshot({ includeData: false });
            window.app._applySessionSettings({ ...(snapshot.settings || {}), language: 'it' });
        });
        await page.waitForFunction(() => window.app.language === 'it', null, { timeout: 20000 });
        assert.equal((await lang(page)).stored, 'fr', 'the session\'s language is applied, not remembered');
        await page.reload();
        await ready(page);
        assert.equal((await lang(page)).app, 'fr', 'the next start goes back to the language picked by hand');
        await context.close();
    }

    // ── A browser in a language the app does not speak ──
    {
        const { context, page } = await open('de-DE');
        assert.equal((await lang(page)).app, 'en', 'German: English');
        await context.close();
    }

    // ── The phone's settings sheet remembers its choice ──
    {
        const { context, page } = await open('en-US', { width: 390, height: 844 });
        await page.evaluate(() => window.app.chooseLanguage('zh'));
        assert.deepEqual(await lang(page), { app: 'zh', html: 'zh-CN', stored: 'zh' }, 'a choice from the phone layout is remembered');
        await page.reload();
        await ready(page);
        assert.equal((await lang(page)).app, 'zh', 'and kept after a reload');
        // ── The guide's frame: neither follows nor writes the preference ──
        await page.goto(`${baseUrl}?demo=1&lang=it`);
        await ready(page);
        const demo = await lang(page);
        assert.equal(demo.app, 'it', 'the guide frame speaks the language it is given');
        assert.equal(demo.stored, 'zh', 'and leaves the preference as it was');
        await context.close();
    }

    assert.deepEqual(errors, [], 'no page errors');
    console.log('language preference e2e: the browser\'s language, a remembered choice over it, a session\'s language not remembered, the guide frame untouched — ok');
} finally {
    await browser.close();
    await server.close();
}
