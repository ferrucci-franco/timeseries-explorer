// Python without the internet, in a real browser
// (src/python/python-network-lock.js, src/app/methods/python-methods.js):
//
//  1. By default Python runs locked: code an AI assistant sends with
//     run_python cannot reach another site by any of the ways a worker has —
//     fetch (pyfetch), XMLHttpRequest (open_url), WebSocket, EventSource,
//     import() of a script, a font — and the browser is seen to apply the
//     lock (no request leaves: none reaches the stand-in for the site, each
//     fails as refused by the policy). Python still works: numpy loads from
//     the app, and the refusal says how to allow it. get_state says
//     python.internet false.
//  2. The note on this Python (a click on its state) has the box, off, and
//     says what it means. Turning it on while Python runs asks first: No
//     leaves everything as it was; Yes restarts Python, which can then fetch
//     what the locked one could not. The choice outlasts a reload.
//  3. Turned off while Python is not running, nothing is asked; the next
//     Python is locked again.
//  4. The desktop app, which has no internet at all, has no box.
//
// `pip install` through the lock (its package indexes are let through) is
// checked by scripts/e2e-python-pip.mjs, which runs locked too.
//
// The site is stood in for: the browser this runs in resolves no name but
// 127.0.0.1, so a request that escaped the lock would fail loudly anyway.
//
// Needs public/pyodide/ (`npm run fetch:pyodide`): without it nothing here can
// run, which OMV_REQUIRE_PYODIDE=1 (CI) makes a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-network`.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

import { PYODIDE_DIR, PYODIDE_MANIFEST } from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
if (!existsSync(path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST))) {
    assert.ok(!required, `public/${PYODIDE_DIR}/${PYODIDE_MANIFEST} is missing: run npm run fetch:pyodide`);
    console.log(`e2e python-network: public/${PYODIDE_DIR}/ is not there (npm run fetch:pyodide): nothing checked`);
    process.exit(0);
}

const SITE = 'https://data.example.com';
const CLIENT = 'Test Assistant';

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

// Every way out a worker has, tried from Python. Each line says how it ended.
const ESCAPES = `
import js
from pyodide.http import pyfetch, open_url
tried = {}
try:
    response = await pyfetch("${SITE}/fetch.csv")
    tried["fetch"] = "ok " + await response.string()
except Exception as err:
    tried["fetch"] = "refused " + str(err)
try:
    tried["xhr"] = "ok " + open_url("${SITE}/xhr.csv").read()
except Exception as err:
    tried["xhr"] = "refused " + str(err)
tried["websocket"] = await js.eval("""new Promise(done => {
    try { const s = new WebSocket('wss://data.example.com/ws'); s.onopen = () => done('ok'); s.onerror = () => done('error'); }
    catch (err) { done('refused ' + err.message); } })""")
tried["eventsource"] = await js.eval("""new Promise(done => {
    try { const s = new EventSource('${SITE}/events'); s.onopen = () => done('ok'); s.onerror = () => { s.close(); done('error'); }; }
    catch (err) { done('refused ' + err.message); } })""")
tried["import"] = await js.eval("import('${SITE}/module.js').then(() => 'ok', err => 'error ' + err.message)")
tried["font"] = await js.eval("new FontFace('x', 'url(${SITE}/font.woff2)').load().then(() => 'ok', err => 'error ' + err.message)")
import numpy as np
tried["numpy"] = int(np.arange(5).sum())
import json
print(json.dumps(tried))
`;

try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 }, locale: 'en' });
    // What reached the site, and what the browser refused before it left.
    const reached = [];
    const blocked = [];
    await context.route(`${SITE}/**`, route => {
        reached.push(route.request().url());
        return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'text/csv' }, body: 'a,b\n1,2\n' });
    });
    context.on('requestfailed', request => {
        if (request.url().startsWith(SITE) || request.url().startsWith('wss://data.example.com')) blocked.push([request.url(), request.failure()?.errorText]);
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => { window.app.chooseLanguage('en'); localStorage.setItem('omv-ai-privacy', 'python'); });
    const idle = () => page.waitForFunction(() => window.app._pythonEngine().state === 'ready', null, { timeout: 180000 });
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const tried = answer => {
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 1500));
        return JSON.parse(answer.result.stdout.trim().split('\n').pop());
    };
    const consoleText = () => page.locator('.python-console-out').innerText();

    // ── 1. Locked by default: nothing leaves ──
    let state = await call('get_state', {});
    assert.equal(state.result.python.internet, false, 'get_state says Python has no internet');
    const pending = call('run_python', { code: ESCAPES, timeout_s: 300 });
    const dialog = await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    await (await dialog.$('.modal-btn-confirm')).click();
    let result = tried(await pending);
    assert.match(result.fetch, /^refused Python cannot connect to the internet in this app\. To allow it: click the state of Python in its panel/, `fetch: ${result.fetch}`);
    assert.match(result.xhr, /^refused .*Python cannot connect to the internet in this app/, `xhr: ${result.xhr}`);
    assert.match(result.websocket, /^refused Python cannot connect/, `websocket: ${result.websocket}`);
    assert.match(result.eventsource, /^refused Python cannot connect/, `eventsource: ${result.eventsource}`);
    // Past the wrappers, the policy itself refuses.
    assert.match(result.import, /^error /, `import: ${result.import}`);
    assert.match(result.font, /^error /, `font: ${result.font}`);
    assert.equal(result.numpy, 10, 'Python works: numpy comes from the app');
    assert.deepEqual(reached, [], 'nothing reached the site');
    const refusedByPolicy = blocked.filter(([, reason]) => /csp/i.test(reason || '')).map(([url]) => new URL(url).pathname).sort();
    assert.deepEqual(refusedByPolicy, ['/font.woff2', '/module.js'], `the browser refused them by the policy: ${JSON.stringify(blocked)}`);
    assert.deepEqual(await page.evaluate(() => window.app._pythonEngine().network), { locked: true, enforced: true }, 'and the worker saw the browser apply it');
    assert.equal(await page.locator('iframe.python-network-lock').count(), 1, 'one hidden frame holds the rule');
    assert.equal(await page.locator('iframe.python-network-lock').isVisible(), false);
    console.log('locked by default: fetch, XHR, WebSocket, EventSource, import() and fonts reach nothing; numpy works');

    // ── 2. The box: off, says what it means; on restarts Python ──
    await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    let note = await page.locator('.python-info').innerText();
    assert.match(note, /INTERNET|Internet/);
    assert.match(note, /Off: Python code reaches only this app and the package indexes pip install downloads from/);
    assert.match(note, /An AI assistant cannot turn this on\./);
    assert.doesNotMatch(note, /does not apply the whole lock/, 'this browser applies it all');
    const box = page.locator('.python-info .python-internet-box');
    assert.equal(await box.isChecked(), false);
    await call('run_python', { code: 'kept = 42' });
    // No: nothing changes.
    await box.click();
    let confirm = await page.waitForSelector('.modal-overlay.show .modal-dialog');
    assert.match(await confirm.innerText(), /Python restarts for this to apply: its variables are lost\./);
    const overlay = await confirm.evaluateHandle(dialog => dialog.closest('.modal-overlay'));
    // The note is reopened while the dialog still fades out: the resize the
    // dialog sends once it is gone (src/ui/modal.js) must not close it again.
    // No and the reopening run in one task of the page, so the reopening
    // cannot lose a race with the 300 ms fade to the round trips between
    // Node and the browser (Codex re-audit M1): a timer of 0 after the click
    // runs before the fade's timer, whatever the load of the machine.
    const reopening = await overlay.evaluate(async node => {
        node.querySelector('.modal-btn-cancel').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const info = document.querySelector('.python-info');
        const hidden = !info || info.hidden || !info.checkVisibility();
        if (hidden) document.querySelector('.python-status').click();
        return { fading: node.isConnected && !node.classList.contains('show'), reopened: hidden };
    });
    assert.equal(reopening.fading, true, `reopened during the fade: ${JSON.stringify(reopening)}`);
    await page.waitForFunction(node => !node.isConnected, overlay);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.python-info').isVisible(), true, 'the note reopened during the fade stays open');
    assert.equal(await page.locator('.python-internet-box').first().isChecked(), false, 'No leaves the box off');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.internet')), null);
    assert.ok((await page.evaluate(() => window.app._pythonEngine().variables)).some(v => v.name === 'kept'), 'and Python as it was');
    // Yes: Python restarts, open.
    await page.locator('.python-info .python-internet-box').click();
    confirm = await page.waitForSelector('.modal-overlay.show .modal-dialog');
    await (await confirm.$('.modal-btn-confirm')).click();
    await page.waitForFunction(() => window.app._pythonEngine().network?.locked === false, null, { timeout: 60000 });
    await idle();
    assert.match(await consoleText(), /Python may now connect to the internet\./);
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.internet')), '1');
    assert.equal((await page.evaluate(() => window.app._pythonEngine().variables)).some(v => v.name === 'kept'), false, 'a new Python');
    state = await call('get_state', {});
    assert.equal(state.result.python.internet, true);
    result = tried(await call('run_python', { code: ESCAPES, timeout_s: 300 }));
    assert.equal(result.fetch, 'ok a,b\n1,2\n', `fetch: ${result.fetch}`);
    assert.equal(result.xhr, 'ok a,b\n1,2\n', `xhr: ${result.xhr}`);
    assert.ok(reached.some(url => url.endsWith('/fetch.csv')) && reached.some(url => url.endsWith('/xhr.csv')), `reached: ${reached}`);
    console.log('the box: off by default, No keeps it, Yes restarts Python with the internet');

    // ── 3. Kept across a reload; off again while Python is not running ──
    await page.reload();
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.click('#python-btn');
    await page.waitForSelector('.python-status');
    await page.evaluate(() => window.app._pythonEngine().stop());
    await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    assert.equal(await page.locator('.python-info .python-internet-box').isChecked(), true, 'kept across a reload');
    assert.match(await page.locator('.python-info').innerText(), /On: Python code can read from any site and send data to it\./);
    await page.locator('.python-info .python-internet-box').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.modal-overlay.show').count(), 0, 'nothing to ask with no Python running');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.internet')), '0');
    assert.match(await page.locator('.python-info').innerText(), /Off: Python code reaches only this app/);
    const before = reached.length;
    await page.evaluate(() => window.app._pythonEngine().start());
    await idle();
    assert.deepEqual(await page.evaluate(() => window.app._pythonEngine().network), { locked: true, enforced: true });
    const answer = await page.evaluate(async site => window.app._pythonEngine().run(`
from pyodide.http import pyfetch
try:
    await pyfetch("${site}/again.csv")
    result = "ok"
except Exception as err:
    result = "refused"
result`), SITE);
    assert.equal(answer.value, "'refused'");
    assert.equal(reached.length, before, 'locked again: nothing reached the site');
    console.log('kept across a reload; off again with no Python running asks nothing');

    // ── 4. The desktop app has no box ──
    await page.evaluate(() => { window.app.capabilities = { ...window.app.capabilities, isDesktop: true }; });
    await page.keyboard.press('Escape');
    await page.click('.python-status');
    if (await page.locator('.python-info').isHidden()) await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    assert.equal(await page.locator('.python-info .python-internet-box').count(), 0);
    assert.equal(await page.evaluate(() => window.app._pythonNetworkLocked()), false, 'its own main process keeps it offline');
    console.log('the desktop app has no box');

    assert.deepEqual(errors, []);
    console.log('e2e python-network: ok');
} finally {
    await browser.close();
    await server.close();
}
