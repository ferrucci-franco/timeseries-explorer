// The Python panel in a real browser (src/app/methods/python-panel-methods.js):
// the dock under the plots, with its editor, its console and its variables.
//
//  1. ☰ offers Python; opening it gives the plots less room and they follow;
//     Python starts, and the console says so. No host but the app's own is
//     asked for anything.
//  2. The editor: typing indents as Python does; Ctrl+Enter runs the script;
//     what it prints, its matplotlib figure and its variables are shown.
//  3. Shift+Enter runs the line under the caret, and a traceback counts the
//     editor's lines — also inside a function defined further up.
//  4. The console: Enter runs, a block waits for its empty line, ↑ brings back
//     what was run, Tab completes a name (one answer is written, several are
//     listed), and a click on a variable writes its name.
//  5. A loop that prints for ever: the page keeps answering, the output is cut
//     and says so, Stop stops it, and the next run starts a new Python.
//  6. Closing the panel keeps Python and the script; the keys typed in it do
//     not reach the app's shortcuts; a new deployment does not reload the page
//     while Python is on.
//  7. Sizes: the edge moves with the keyboard, the panel takes the whole
//     window and gives it back; put away, it is its toolbar alone — Run still
//     runs, and the button that brings it back says what the console got.
//  8. Every text follows the language, and the toolbar holds its buttons in
//     each; the phone layout has no panel; a build without Python says so in
//     the console.
//
// Along the way: the light of the state turns while Python works and only
// then; a variable that can be drawn has a handle, and the list says what it
// is for; the list is never wider than its column; Restart starts the console
// again.
//
// Without public/pyodide/ (a checkout that never ran `npm run fetch:pyodide`)
// only the last part runs. OMV_REQUIRE_PYODIDE=1 (CI) makes that a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-panel`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

import { PYODIDE_DIR, PYODIDE_MANIFEST, readPyodideManifest } from '../src/python/pyodide-assets.js';


// The points of a floating box where the page shows something else: its
// corners and its middle, just inside. Empty when the box is on top.
const coveredCorners = (page, selector) => page.evaluate(sel => {
    const box = document.querySelector(sel);
    const rect = box.getBoundingClientRect();
    const points = {
        'top left': [rect.left + 6, rect.top + 6],
        'top right': [rect.right - 6, rect.top + 6],
        middle: [(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2],
        'bottom left': [rect.left + 6, rect.bottom - 6],
        'bottom right': [rect.right - 6, rect.bottom - 6],
    };
    return Object.entries(points)
        .filter(([, [x, y]]) => !box.contains(document.elementFromPoint(x, y)))
        .map(([name, [x, y]]) => `${name}: ${document.elementFromPoint(x, y)?.className || document.elementFromPoint(x, y)?.tagName}`);
}, selector);

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST);
const required = /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
const manifest = existsSync(manifestPath) ? readPyodideManifest(JSON.parse(readFileSync(manifestPath, 'utf8'))) : null;
assert.ok(manifest || !required, `${path.relative(projectRoot, manifestPath)} is missing: run npm run fetch:pyodide`);

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const csv = () => {
    const rows = ['time,wave'];
    for (let i = 0; i < 400; i++) rows.push(`${(i * 0.01).toFixed(2)},${Math.sin(i / 20).toFixed(5)}`);
    return { name: 'signals.csv', mimeType: 'text/csv', buffer: Buffer.from(`${rows.join('\n')}\n`) };
};

async function openApp({ route = null } = {}) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 880 } });
    const requests = [];
    context.on('request', request => requests.push(request.url()));
    if (route) await route(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    return { context, page, requests, errors };
}

const state = page => page.evaluate(() => window.app._pythonEngine().state);
const idle = (page, timeout = 120000) => page.waitForFunction(() => window.app._pythonEngine().state === 'ready', null, { timeout });
const consoleText = page => page.locator('.python-console-out').innerText();
// The console is written once per frame: wait for what is expected, not for a time.
const consoleHas = (page, text, timeout = 120000) => page.waitForFunction(
    wanted => document.querySelector('.python-console-out')?.innerText.includes(wanted), text, { timeout });
const variables = page => page.evaluate(() => [...document.querySelectorAll('.python-vars-table tbody tr')]
    .map(row => [...row.children].map(cell => cell.textContent)));
// The light beside the state: which animation it has, if any.
const lightTurns = page => page.evaluate(() => getComputedStyle(document.querySelector('.python-status-light')).animationName);
const openMenuItem = async page => {
    await page.click('#extra-menu-btn');
    return page.locator('#extra-menu [data-action="extraPython"]');
};
/**
 * The Python logo in one place (src/ui/python-logo.js): the PSF's two shapes
 * in its colours, painted as they are, and the "™" beside them, in view.
 */
const logoIn = (page, selector) => page.evaluate((sel) => {
    const logo = document.querySelector(`${sel} .python-logo`) || document.querySelector(`${sel}.python-logo`);
    if (!logo) return null;
    const art = logo.querySelector('svg');
    const mark = logo.querySelector('.python-logo-tm');
    const artBox = art.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    const style = getComputedStyle(art);
    return {
        fills: [...art.querySelectorAll('path')].map(path => getComputedStyle(path).fill),
        square: Math.abs(artBox.width - artBox.height) < 0.5 && artBox.width >= 14,
        plain: style.filter === 'none' && style.opacity === '1' && style.transform === 'none',
        mark: mark.textContent,
        markShown: markBox.width > 0 && markBox.height >= 6 && getComputedStyle(mark).visibility === 'visible',
        markBeside: markBox.left >= artBox.right - 0.5,
    };
}, selector);
const PSF_LOGO = { fills: ['rgb(54, 106, 150)', 'rgb(255, 200, 54)'], square: true, plain: true, mark: '™', markShown: true, markBeside: true };

try {
    if (manifest) {
        const { context, page, requests, errors } = await openApp();
        await page.setInputFiles('#file-input', [csv()]);
        await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
        const panelId = await page.evaluate(() => {
            const app = window.app;
            const panelEl = document.querySelector('.layout-panel');
            app.setActiveFile([...app.plotManager.files.keys()][0]);
            app.plotManager.addTrace(panelEl.dataset.id, 'wave', panelEl);
            return panelEl.dataset.id;
        });
        const plotHeight = () => page.evaluate(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.height || 0, panelId);
        await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.div?._fullLayout?.xaxis?._length > 0, panelId);
        await page.waitForLoadState('networkidle');
        const opened = requests.length;
        const heightBefore = await plotHeight();
        // What the app itself would do with a key, to see that the panel keeps its own.
        await page.evaluate(() => {
            window.__keysSeen = [];
            document.addEventListener('keydown', event => window.__keysSeen.push(event.key));
        });

        // ── 1. Opening ─────────────────────────────────────────────────────
        assert.equal(await state(page), 'off');
        assert.equal(await page.locator('#python-dock').count(), 0, 'nothing of the panel before it is asked for');
        assert.equal(await page.evaluate(() => window.app._pythonIsBusy()), false);
        const menuItem = await openMenuItem(page);
        await menuItem.waitFor({ state: 'visible' });
        assert.deepEqual(await logoIn(page, '#extra-menu [data-action="extraPython"]'), PSF_LOGO, '☰ → Python has the logo, with its ™');
        await menuItem.click();
        await page.waitForSelector('#python-dock:not([hidden])');
        await idle(page);
        await consoleHas(page, 'ready in');
        assert.match(await consoleText(page), /Starting Python….*\nPython 3\.\d+\.\d+ ready in [\d.]+ s\./s);
        assert.match(await page.locator('.python-status-text').innerText(), /^Python 3\.\d+\.\d+ · ready$/);
        // The top bar has its button, pressed while the panel is open.
        assert.equal(await page.locator('#python-btn').isVisible(), true);
        assert.equal(await page.locator('#python-btn').getAttribute('aria-pressed'), 'true');
        // Its icon is the Python logo, as the PSF gives it and with its ™ —
        // pressed or not; and the panel's title has it beside the word.
        assert.deepEqual(await logoIn(page, '#python-btn'), PSF_LOGO, 'the logo of the top bar');
        assert.deepEqual(await logoIn(page, '.python-title'), PSF_LOGO, 'the logo of the title');
        assert.equal(await page.locator('.python-title > span:not(.python-logo)').innerText(), 'Python', 'and the title still reads Python');
        assert.equal(await page.locator('#python-btn').getAttribute('aria-label'), 'Python', 'the button is named by its label, not by the picture');
        assert.equal(await page.locator('.python-btn-restart .python-btn-label').innerText(), 'Restart', 'Restart says what it is');
        assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-code', 'the editor has the focus');
        await page.waitForFunction(([id, before]) => {
            const height = window.app.plotManager.plots.get(id)?.div?._fullLayout?.height || 0;
            return height > 0 && height < before - 100;
        }, [panelId, heightBefore]);
        const dock = await page.locator('#python-dock').boundingBox();
        const plots = await page.locator('#plots-area').boundingBox();
        assert.ok(Math.abs(plots.y + plots.height - dock.y) <= 1, 'the plots end where the dock starts');
        assert.equal(await page.locator('.python-btn-stop').isDisabled(), true, 'nothing to stop');
        assert.equal(await page.evaluate(() => window.app._pythonIsBusy()), true, 'a page with Python on is not reloaded for a new build');
        // The state: a light that is still while Python waits, the words, and
        // the "i" a click on it answers. The icons the panel draws are there.
        assert.equal(await lightTurns(page), 'none', 'nothing turns while Python waits');
        assert.equal(await page.locator('.python-status .python-status-info svg').count(), 1);
        assert.equal(await page.locator('.python-status').innerText(), await page.locator('.python-status-text').innerText(), 'the state says only its words');
        assert.equal(await page.locator('.python-btn-clear svg').count(), 1, 'Clear the console has its drawing');
        assert.equal(await page.locator('.python-btn-clear').getAttribute('title'), 'Clear the console');
        assert.equal(await page.locator('.python-vars-hint').isHidden(), true, 'nothing to drag yet');

        // ── 2. The editor ──────────────────────────────────────────────────
        const code = page.locator('.python-code');
        await code.click();
        // Typed as a person would: the indentation is the editor's.
        await page.keyboard.type('import numpy as np\nimport matplotlib.pyplot as plt\n\ndef rms(v):\nif v is None:\nreturn 0.0\nreturn float(np.sqrt(np.mean(v ** 2)))\n');
        await page.keyboard.type('t = np.linspace(0, 1, 1000)\nx = np.sin(2 * np.pi * 5 * t)\nprint("rms", round(rms(x), 4))\nplt.plot(t, x)\nplt.show()\n');
        const script = [
            'import numpy as np',
            'import matplotlib.pyplot as plt',
            '',
            'def rms(v):',
            '    if v is None:',
            '        return 0.0',
            '    return float(np.sqrt(np.mean(v ** 2)))',
            't = np.linspace(0, 1, 1000)',
            'x = np.sin(2 * np.pi * 5 * t)',
            'print("rms", round(rms(x), 4))',
            'plt.plot(t, x)',
            'plt.show()',
            '',
        ].join('\n');
        assert.equal(await code.inputValue(), script, 'a colon opens a block, a return closes it');
        assert.equal((await page.locator('.python-gutter').innerText()).trim().split('\n').length, 13, 'one number per line');
        // Tab and Shift+Tab on a selection, undone by the browser's own undo.
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Tab');
        assert.ok((await code.inputValue()).startsWith('    import numpy as np\n    import matplotlib'));
        await page.keyboard.press('Shift+Tab');
        assert.equal(await code.inputValue(), script);
        await page.keyboard.press('Control+End');

        await page.keyboard.press('Control+Enter');
        await consoleHas(page, 'rms 0.7068');
        await page.waitForSelector('.python-figure img');
        await idle(page);
        await page.waitForFunction(() => {
            const image = document.querySelector('.python-figure img');
            return image.complete && image.naturalWidth > 200;
        });
        assert.match(await consoleText(page), /script\.py\n.*Loading .*numpy.*\n.*rms 0\.7068/s, 'what ran, the packages it loaded, what it printed');
        assert.doesNotMatch(await consoleText(page), /non-interactive|UserWarning/, 'plt.show() is not a warning here');
        assert.doesNotMatch(await consoleText(page), /Loaded |already loaded|No new packages/, 'a package is announced once, when it is loaded');
        const figure = await page.locator('.python-figure img').boundingBox();
        const out = await page.locator('.python-console-out').boundingBox();
        assert.ok(figure.height <= out.height, `a figure fits in the console (${figure.height} of ${out.height})`);
        // What can be dragged to a plot has a handle, and the list says what
        // it is for.
        assert.equal(await page.locator('.python-vars-hint').innerText(), 'Drag a variable to a plot');
        assert.equal(await page.locator('.python-vars-table tr[data-name="x"] .python-var-grip').count(), 1);
        assert.equal(await page.locator('.python-vars-table tr[data-name="x"]').getAttribute('draggable'), 'true');
        assert.deepEqual(await variables(page), [
            ['t', 'ndarray · float64', '1000', '[0. 0.001 0.002 0.003 0.004 0.005]'],
            ['x', 'ndarray · float64', '1000', '[0. 0.0314 0.0629 0.0942 0.1255 0.1566]'],
        ], 'the data, not the modules or the function');

        // A long line scrolls the editor sideways; a new line brings it back.
        await page.keyboard.type(`long = [${'1000000, '.repeat(40)}]`);
        assert.ok(await code.evaluate(area => area.scrollLeft) > 0);
        await page.keyboard.press('Enter');
        assert.equal(await code.evaluate(area => area.scrollLeft), 0, 'the start of the lines is not left cut off');
        // The value of a script's last line is shown, as the console shows it.
        await page.keyboard.type('rms(x)');
        await page.keyboard.press('Control+Enter');
        await page.waitForFunction(() => document.querySelectorAll('.python-figure img').length === 2);
        await idle(page);
        assert.match(await consoleText(page), /script\.py\n+rms 0\.7068\n+0\.70675/, 'the value of the last line, with no print');
        assert.doesNotMatch(await consoleText(page), /already loaded|No new packages/, 'nor is a package announced again');
        await code.evaluate((area, text) => {
            area.value = text;
            area.dispatchEvent(new Event('input', { bubbles: true }));
            area.setSelectionRange(text.length, text.length);
        }, script);

        // ── 3. Run the line; the traceback counts the editor's lines ───────
        await page.keyboard.type('y = rms("text")');
        await page.keyboard.press('Shift+Enter');
        await consoleHas(page, 'TypeError');
        await idle(page);
        const failed = await consoleText(page);
        assert.match(failed, /script\.py, line 13\n/, 'which line ran');
        assert.match(failed, /File "script\.py", line 13, in <module>\n\s+y = rms\("text"\)/);
        assert.match(failed, /File "script\.py", line 7, in rms\n\s+return float\(np\.sqrt\(np\.mean\(v \*\* 2\)\)\)/, 'the line of the function, defined by the earlier run');
        assert.doesNotMatch(failed, /_pyodide|app-console-runner/);
        // A caret on the line that opens a block runs the block.
        await page.evaluate(() => {
            const area = document.querySelector('.python-code');
            const at = area.value.indexOf('def rms');
            area.setSelectionRange(at + 2, at + 2);
        });
        await page.keyboard.press('Shift+Enter');
        await consoleHas(page, 'script.py, lines 4–7');
        await idle(page);
        assert.equal(await page.evaluate(() => {
            const area = document.querySelector('.python-code');
            return area.value.slice(area.selectionStart).split('\n')[0];
        }), 't = np.linspace(0, 1, 1000)', 'and the caret goes to the next line');

        // ── 4. The console ─────────────────────────────────────────────────
        const input = page.locator('.python-input');
        await input.click();
        await page.keyboard.type('x.shape');
        await page.keyboard.press('Enter');
        await consoleHas(page, '(1000,)');
        assert.match(await consoleText(page), />>> x\.shape\n+\(1000,\)/);
        assert.equal(await input.inputValue(), '');
        // A block waits for its empty line.
        await page.keyboard.type('for i in range(3):');
        await page.keyboard.press('Enter');
        assert.equal(await input.inputValue(), 'for i in range(3):\n    ', 'not run yet, and indented');
        await page.keyboard.type('print("step", i)');
        await page.keyboard.press('Enter');
        assert.equal(await state(page), 'ready');
        await page.keyboard.press('Enter');
        await consoleHas(page, 'step 2');
        await idle(page);
        assert.match(await consoleText(page), />>> for i in range\(3\):\n\.\.\.     print\("step", i\)\n+step 0\nstep 1\nstep 2/);
        // ↑ walks back through what was run, ↓ comes forward.
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 'for i in range(3):\n    print("step", i)');
        // In a block, ↑ first climbs its lines; from the first one it goes on back.
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 'x.shape');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        assert.equal(await input.inputValue(), '', 'back to the empty line');
        // Tab: one answer is written.
        await page.keyboard.type('np.linsp');
        await page.keyboard.press('Tab');
        await page.waitForFunction(() => document.querySelector('.python-input').value === 'np.linspace');
        assert.equal(await page.locator('.python-complete').isHidden(), true);
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Delete');
        // The list follows the typing at once, not one answer behind: with
        // Python slow to answer, the names for `x.a` must not stay listed after
        // `x.arg` — what CI once caught here, Tab picking from a stale list.
        const openList = () => page.evaluate(() => {
            const list = document.querySelector('.python-complete');
            return list.hidden ? null : [...list.querySelectorAll('.python-complete-item')].map(node => node.textContent);
        });
        await page.keyboard.type('x.a');
        await page.waitForFunction(() => [...document.querySelectorAll('.python-complete:not([hidden]) .python-complete-item')].some(node => node.textContent === 'astype'));
        await page.evaluate(() => {
            const engine = window.app._pythonEngine();
            const complete = engine.complete.bind(engine);
            engine.complete = (text, options) => new Promise(resolve => setTimeout(() => resolve(complete(text, options)), 1500));
        });
        await page.keyboard.type('rg');
        assert.deepEqual(await openList(), ['argmax', 'argmin', 'argpartition', 'argsort'], 'narrowed as typed, before Python answers');
        await page.keyboard.type('z');
        assert.equal(await openList(), null, 'nothing left: hidden until Python says');
        await page.evaluate(() => { delete window.app._pythonEngine().complete; });
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Delete');
        await page.waitForTimeout(1600);
        assert.equal(await openList(), null, 'the late answers for text no longer there are dropped');
        // Several: what they share is written and they are listed; typing narrows the list.
        await page.keyboard.type('x.arg');
        await page.keyboard.press('Tab');
        await page.waitForSelector('.python-complete:not([hidden])');
        const listed = () => page.locator('.python-complete-item').allInnerTexts();
        assert.deepEqual(await listed(), ['argmax', 'argmin', 'argpartition', 'argsort'], 'an array answers, though one of its attributes raises when read');
        await page.keyboard.type('m');
        await page.waitForFunction(() => document.querySelectorAll('.python-complete-item').length === 2);
        assert.deepEqual(await listed(), ['argmax', 'argmin']);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        assert.equal(await input.inputValue(), 'x.argmin', 'Enter takes the one chosen, and does not run');
        assert.equal(await page.locator('.python-complete').isHidden(), true);
        await page.keyboard.type('()');
        await page.keyboard.press('Enter');
        await consoleHas(page, '>>> x.argmin()');
        await idle(page);
        // Python slow to answer (as on a loaded CI machine): a late answer
        // for a shorter name never replaces the list for `x.arg`, and one
        // that comes after an arrow key keeps the name it chose.
        const slowComplete = slow => page.evaluate(slow => {
            const engine = window.app._pythonEngine();
            engine._realComplete ??= engine.complete;
            engine.complete = (text, options) => {
                const wait = slow.includes(text) ? 1200 : 0;
                return new Promise(resolve => setTimeout(resolve, wait)).then(() => engine._realComplete(text, options));
            };
        }, slow);
        const argNames = ['argmax', 'argmin', 'argpartition', 'argsort'];
        await slowComplete(['x.', 'x.a']);
        await page.keyboard.type('x.arg');
        await page.keyboard.press('Tab');
        await page.waitForFunction(() => document.querySelectorAll('.python-complete:not([hidden]) .python-complete-item').length === 4);
        await page.waitForTimeout(1600);
        assert.deepEqual(await listed(), argNames, 'a late answer for `x.a` does not replace the one for `x.arg`');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        assert.equal(await input.inputValue(), '');
        // An arrow pressed before the answer for `x.argm` keeps its name.
        await slowComplete(['x.argm']);
        await page.keyboard.type('x.arg');
        await page.waitForFunction(() => document.querySelectorAll('.python-complete:not([hidden]) .python-complete-item').length === 4);
        await page.keyboard.type('m');
        assert.deepEqual(await listed(), ['argmax', 'argmin']);
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(1600);
        assert.deepEqual(await listed(), ['argmax', 'argmin']);
        await page.keyboard.press('Enter');
        assert.equal(await input.inputValue(), 'x.argmin', 'the answer, once back, keeps the name chosen');
        await page.keyboard.press('Escape');
        assert.equal(await input.inputValue(), '');
        await page.evaluate(() => {
            const engine = window.app._pythonEngine();
            delete engine.complete;
            delete engine._realComplete;
        });
        // The list is under the caret or over it, inside the window.
        await page.keyboard.type('np.');
        await page.keyboard.press('Tab');
        await page.waitForSelector('.python-complete:not([hidden])');
        const list = await page.locator('.python-complete').boundingBox();
        const field = await input.boundingBox();
        assert.ok(list.y >= 0 && list.y + list.height <= 880, 'inside the window');
        assert.ok(list.y + list.height <= field.y + 2 || list.y >= field.y + field.height - 2, 'not over the line being typed');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.python-complete').isHidden(), true);
        assert.equal(await input.inputValue(), 'np.', 'Escape closes the list and keeps the text');
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Delete');
        // A click on a variable writes its name.
        await page.click('.python-vars-table tbody tr[data-name="t"]');
        assert.equal(await input.inputValue(), 't');
        await page.keyboard.type('[-1]');
        await page.keyboard.press('Enter');
        await consoleHas(page, 'np.float64(1.0)');
        await idle(page);

        // ── 4b. The history by what the line starts with; Escape ──────────
        // Run so far: x.shape, the for block, x.argmin(), t[-1].
        await page.keyboard.type('x');
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 'x.argmin()', 'the most recent line that starts with x');
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 'x.shape');
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 'x.shape', 'the top of those');
        await page.keyboard.press('ArrowDown');
        assert.equal(await input.inputValue(), 'x.argmin()');
        await page.keyboard.press('ArrowDown');
        assert.equal(await input.inputValue(), 'x', 'back to what was typed');
        await page.keyboard.press('Escape');
        assert.equal(await input.inputValue(), '', 'Escape empties the line');
        await page.keyboard.press('ArrowUp');
        assert.equal(await input.inputValue(), 't[-1]', 'and the next ↑ walks everything again');
        await page.keyboard.press('Escape');
        assert.equal(await input.inputValue(), '');
        assert.deepEqual(await page.evaluate(() => window.__keysSeen), [], 'Escape stayed in the panel');

        // ── 4c. What this Python includes; a package it does not have ──────
        assert.equal(await page.locator('.python-info').isHidden(), true);
        await page.click('.python-status');
        await page.waitForSelector('.python-info:not([hidden]) .python-info-main li');
        const info = await page.locator('.python-info').innerText();
        assert.match(info, /^Python 3\.\d+\.\d+ · Pyodide \d+\.\d+\.\d+/);
        assert.deepEqual(await page.locator('.python-info-main li b').allInnerTexts(), ['numpy', 'pandas', 'scipy', 'matplotlib']);
        assert.match(await page.locator('.python-info-main li').first().innerText(), /^numpy \d+\.\d+/, 'with its version');
        assert.match(info, /python-dateutil \d/, 'and what they bring');
        assert.match(info, /“Python” and the Python logos are trademarks or registered trademarks of the Python Software Foundation/, 'and whose the name and the logo are');
        assert.match(info, /standard library/);
        const note = await page.locator('.python-info').boundingBox();
        assert.ok(note.x >= 0 && note.y >= 0 && note.x + note.width <= 1400 && note.y + note.height <= 880, 'inside the window');
        assert.deepEqual(await coveredCorners(page, '.python-info'), [], 'and nothing of the page over it');
        assert.equal(await page.locator('.python-status').getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.python-info').isHidden(), true, 'Escape closes it');
        // In a low window the note, opened upwards, reaches the top bar of
        // the app: it is drawn over it, not under it.
        await page.setViewportSize({ width: 1400, height: 640 });
        await page.click('.python-status');
        await page.waitForSelector('.python-info:not([hidden]) .python-info-main li');
        const low = await page.locator('.python-info').boundingBox();
        const topBar = await page.locator('#python-btn').boundingBox();
        assert.ok(low.y < topBar.y + topBar.height, `the note reaches the top bar (${Math.round(low.y)} < ${Math.round(topBar.y + topBar.height)})`);
        assert.deepEqual(await coveredCorners(page, '.python-info'), [], 'and is drawn over the top bar, not under it');
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 1400, height: 880 });
        await page.click('.python-status');
        await page.waitForSelector('.python-info:not([hidden])');
        await page.locator('.python-console-out').click({ position: { x: 5, y: 5 } });
        assert.equal(await page.locator('.python-info').isHidden(), true, 'and so does a click elsewhere');
        await input.click();
        await page.keyboard.type('import sklearn');
        await page.keyboard.press('Enter');
        await consoleHas(page, 'ModuleNotFoundError');
        await consoleHas(page, '“sklearn” is not included in this Python. It has numpy, pandas, scipy, matplotlib and the standard library.');
        await idle(page);
        // A wrong name inside a package that is there is not a missing package.
        await page.keyboard.type('import numpy.nothing_here');
        await page.keyboard.press('Enter');
        await consoleHas(page, "No module named 'numpy.nothing_here'");
        await idle(page);
        assert.doesNotMatch(await consoleText(page), /“numpy” is not included/);

        // ── 4c′. The list of variables is as wide as its column ────────────
        // A bar across the bottom would take the place of the last row: the
        // type and the value are cut short instead, and say themselves whole
        // under the pointer.
        await input.click();
        await page.keyboard.type('a_rather_long_name_for_a_signal = x * 2; counts = np.arange(12)');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.python-vars-table tbody tr[data-name="counts"]'));
        await idle(page);
        const listFits = () => page.evaluate(() => {
            const scroll = document.querySelector('.python-vars-scroll');
            scroll.scrollTop = scroll.scrollHeight;
            const last = [...scroll.querySelectorAll('tbody tr')].at(-1).getBoundingClientRect();
            const box = scroll.getBoundingClientRect();
            const cut = cell => cell.scrollWidth > cell.clientWidth;
            const row = scroll.querySelector('tr[data-name="a_rather_long_name_for_a_signal"]');
            return {
                width: Math.round(box.width),
                sideways: scroll.scrollWidth - scroll.clientWidth,
                lastRowBelow: Math.round(last.bottom - (box.top + scroll.clientHeight)),
                value: getComputedStyle(row.querySelector('.python-var-value')).display !== 'none',
                typeCut: cut(row.querySelector('.python-var-type')),
                typeTitle: row.querySelector('.python-var-type').title,
                valueTitle: row.querySelector('.python-var-value').title,
            };
        });
        const sharesBefore = await page.evaluate(() => [...window.app._pythonPanel.columns]);
        for (const share of [0.4, 0.22, 0.14, 0.1]) {
            await page.evaluate(part => {
                const app = window.app;
                app._pythonPanel.columns = [(1 - part) * 0.55, (1 - part) * 0.45, part];
                app._pythonApplyColumns();
            }, share);
            const fits = await listFits();
            assert.equal(fits.sideways, 0, `a list ${fits.width} px wide does not scroll sideways`);
            assert.ok(fits.lastRowBelow <= 1, `its last row is whole (${fits.lastRowBelow} px under the list, ${fits.width} px wide)`);
            assert.equal(fits.typeTitle, 'ndarray · float64');
            assert.match(fits.valueTitle, /^\[0\. /, 'the value is said whole under the pointer');
            if (share === 0.4) assert.equal(fits.value, true, 'with room, the value is shown');
            if (share === 0.1) assert.equal(fits.value, false, 'a narrow list drops the value before it grows sideways');
        }
        await page.evaluate(shares => {
            window.app._pythonPanel.columns = shares;
            window.app._pythonApplyColumns();
        }, sharesBefore);

        // ── 4d. Clear: the user's variables go, Python and what the app loaded stay ──
        const names = () => page.evaluate(() => [...document.querySelectorAll('.python-vars-table tbody tr:not([data-column])')].map(row => row.dataset.name));
        assert.equal(await page.locator('.python-vars-clear span').last().innerText(), 'Clear');
        assert.equal(await page.locator('.python-vars-clear').isDisabled(), false);
        assert.ok((await names()).includes('x') && (await names()).includes('t'));
        await page.click('.python-vars-clear');
        await consoleHas(page, 'Variables cleared: ');
        assert.match(await consoleText(page), /Variables cleared: \d+\.\n/, 'nothing was loaded by the app yet: nothing is said to stay');
        assert.deepEqual(await names(), []);
        assert.equal(await page.locator('.python-vars-empty').isVisible(), true);
        assert.equal(await page.locator('.python-vars-clear').isDisabled(), true, 'nothing left to clear');
        assert.equal(await state(page), 'ready', 'Python was not restarted');
        // The imports and the functions were never in the list: they stay.
        await input.click();
        await page.keyboard.type('rms(np.ones(4))');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => />>> rms\(np\.ones\(4\)\)\n+1\.0\n/.test(document.querySelector('.python-console-out').innerText));
        await idle(page);
        // What the app loaded stays, while the name still holds it.
        assert.equal((await page.evaluate(() => window.app._pythonLoadFile([...window.app.plotManager.files.keys()][0], ['wave'], 'numpy'))).ok, true);
        await idle(page);
        await page.keyboard.type('mine = sig["wave"] * 2; fs = 5');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.python-vars-table tbody tr[data-name="mine"]'));
        await page.click('.python-vars-clear');
        await consoleHas(page, 'Variables cleared: 2. What the app loaded stays: sig, t.');
        assert.deepEqual(await names(), ['sig', 't'], 'fs was set again by the user: it went');
        await page.click('.python-vars-clear');
        await consoleHas(page, 'No variables to clear. What the app loaded stays: sig, t.');

        // ── 4e. The editor hidden and shown ───────────────────────────────
        const paneWidth = async selector => Math.round((await page.locator(selector).boundingBox())?.width || 0);
        const editorWidth = await paneWidth('.python-editor-pane');
        const consoleWidth = await paneWidth('.python-console-pane');
        assert.equal(await page.locator('.python-btn-editor').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('.python-btn-editor').getAttribute('title'), 'Hide the editor');
        await page.click('.python-btn-editor');
        assert.equal(await page.locator('.python-editor-pane').isHidden(), true);
        assert.equal(await page.locator('.python-col-splitter[data-split="0"]').isHidden(), true);
        assert.ok(await paneWidth('.python-console-pane') > consoleWidth + 100, 'the console takes the room');
        assert.equal(await page.locator('.python-btn-editor').getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('.python-btn-editor').getAttribute('title'), 'Show the editor');
        assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-input', 'the console has the focus');
        assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.editor')), 'hidden', 'kept for the next visit');
        // The other edge still moves, and the editor keeps the share it had.
        const split = await page.locator('.python-col-splitter[data-split="1"]').boundingBox();
        await page.mouse.move(split.x + 2, split.y + 40);
        await page.mouse.down();
        await page.mouse.move(split.x - 118, split.y + 40, { steps: 4 });
        await page.mouse.up();
        // Run still runs the script that is not shown.
        const printed = (await consoleText(page)).split('rms 0.7068').length;
        await page.click('.python-btn-run');
        await page.waitForFunction(before => document.querySelector('.python-console-out').innerText.split('rms 0.7068').length === before + 1, printed);
        await idle(page);
        await page.click('.python-btn-editor');
        assert.equal(await page.locator('.python-editor-pane').isVisible(), true);
        assert.ok(Math.abs(await paneWidth('.python-editor-pane') - editorWidth) <= 3, 'the editor is back at its width');
        assert.ok((await code.inputValue()).startsWith('import numpy as np\n'), 'with its script');
        assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-code');
        assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.editor')), 'shown');

        // ── 4f. The console under the list of variables ───────────────────
        {
            const box = selector => page.locator(selector).boundingBox();
            const panes = async () => ({
                body: await box('.python-body'),
                editor: await box('.python-editor-pane'),
                console: await box('.python-console-pane'),
                vars: await box('.python-vars-pane'),
            });
            const near = (a, b, slack = 1.5) => Math.abs(a - b) <= slack;
            const layout = page.locator('.python-btn-layout');
            assert.equal(await layout.getAttribute('aria-pressed'), 'false');
            assert.equal(await layout.getAttribute('title'), 'Put the console under the list of variables');
            const beside = await panes();
            const listed = await names();
            assert.ok(beside.vars.x >= beside.console.x + beside.console.width - 1, 'side by side: the list at the right of the console');
            assert.ok(near(beside.console.height, beside.body.height) && near(beside.vars.height, beside.body.height));

            await layout.click();
            let stacked = await panes();
            assert.ok(near(stacked.editor.height, stacked.body.height), 'the editor keeps the whole height');
            assert.ok(near(stacked.editor.x, stacked.body.x), 'at the left');
            assert.ok(stacked.vars.x >= stacked.editor.x + stacked.editor.width - 1, 'the list at the right of the editor');
            assert.ok(near(stacked.vars.x, stacked.console.x) && near(stacked.vars.width, stacked.console.width), 'the list and the console in one column');
            assert.ok(near(stacked.vars.y, stacked.body.y), 'the list on top');
            assert.ok(stacked.console.y >= stacked.vars.y + stacked.vars.height - 1, 'the console under the list');
            assert.ok(near(stacked.console.y + stacked.console.height, stacked.body.y + stacked.body.height), 'down to the bottom of the panel');
            assert.ok(near(stacked.vars.x + stacked.vars.width, stacked.body.x + stacked.body.width), 'and to its right edge');
            assert.equal(await layout.getAttribute('aria-pressed'), 'true');
            assert.equal(await layout.getAttribute('title'), 'Put the console beside the list of variables');
            assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.layout')), 'stacked', 'kept for the next visit');
            assert.equal(await page.locator('.python-input').isVisible(), true);
            assert.deepEqual(await names(), listed, 'the same list');

            // The edge between the two lies flat, and moves up and down.
            const flat = await box('.python-col-splitter[data-split="1"]');
            assert.ok(flat.width > 20 * flat.height, 'a horizontal edge');
            assert.equal(await page.locator('.python-col-splitter[data-split="1"]').getAttribute('aria-orientation'), 'horizontal');
            await page.mouse.move(flat.x + 40, flat.y + 2);
            await page.mouse.down();
            await page.mouse.move(flat.x + 40, flat.y + 2 + 40, { steps: 4 });
            await page.mouse.up();
            let moved = await panes();
            assert.ok(near(moved.vars.height, stacked.vars.height + 40, 3), `the list is 40 px taller (${stacked.vars.height} → ${moved.vars.height})`);
            assert.ok(near(moved.console.height, stacked.console.height - 40, 3), 'the console gave them');
            // The edge of the editor moves the whole column.
            const upright = await box('.python-col-splitter[data-split="0"]');
            await page.mouse.move(upright.x + 2, upright.y + 30);
            await page.mouse.down();
            await page.mouse.move(upright.x + 2 - 90, upright.y + 30, { steps: 4 });
            await page.mouse.up();
            stacked = moved;
            moved = await panes();
            assert.ok(near(moved.editor.width, stacked.editor.width - 90, 3), `the editor is 90 px narrower (${stacked.editor.width} → ${moved.editor.width})`);
            assert.ok(near(moved.vars.width, stacked.vars.width + 90, 3) && near(moved.console.width, moved.vars.width));
            assert.ok(near(moved.vars.height, stacked.vars.height, 2), 'the heights stay');
            const keptStack = JSON.parse(await page.evaluate(() => localStorage.getItem('omv.python.stack')));
            assert.ok(Array.isArray(keptStack) && keptStack.length === 2 && keptStack.every(part => part > 0 && part < 1), 'the shares are kept');
            // The console answers there as anywhere.
            await input.click();
            await page.keyboard.type('print("under the list")');
            await page.keyboard.press('Enter');
            await consoleHas(page, 'under the list');
            await idle(page);

            // It is the editor's company that is laid out: with the editor
            // hidden the two stand side by side, and the button is not there.
            await page.click('.python-btn-editor');
            assert.equal(await layout.isHidden(), true);
            const alone = await panes();
            assert.ok(alone.vars.x >= alone.console.x + alone.console.width - 1 && near(alone.console.height, alone.body.height), 'side by side without the editor');
            assert.equal(await page.locator('.python-col-splitter[data-split="1"]').getAttribute('aria-orientation'), 'vertical');
            await page.click('.python-btn-editor');
            assert.equal(await layout.isVisible(), true);
            const again = await panes();
            assert.ok(again.console.y >= again.vars.y + again.vars.height - 1 && near(again.editor.width, moved.editor.width, 2), 'stacked again, as it was');

            // And back: the three columns as they were.
            await layout.click();
            const back = await panes();
            for (const pane of ['editor', 'console', 'vars']) {
                assert.ok(near(back[pane].x, beside[pane].x, 2) && near(back[pane].width, beside[pane].width, 2) && near(back[pane].height, beside[pane].height, 2),
                    `${pane}: where it was side by side`);
            }
            assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.layout')), 'columns');
            assert.equal(await layout.getAttribute('aria-pressed'), 'false');
        }

        // ── 5. A loop that prints for ever ─────────────────────────────────
        await input.click();
        await page.keyboard.type('while True: print("flood " * 20)');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.app._pythonEngine().state === 'running');
        await consoleHas(page, 'the rest was dropped', 60000);
        assert.equal(await page.locator('.python-btn-stop').isDisabled(), false);
        // The page answers while Python floods it.
        const beat = await page.evaluate(() => new Promise(resolve => {
            const started = performance.now();
            setTimeout(() => resolve(performance.now() - started), 50);
        }));
        assert.ok(beat < 1500, `the page answered in ${Math.round(beat)} ms during the flood`);
        const shown = (await consoleText(page)).length;
        assert.ok(shown < 400000, `the console holds what the budget allows, not the flood (${shown} characters)`);
        await page.waitForFunction(() => /^Running… \d+ s$/.test(document.querySelector('.python-status-text').textContent), null, { timeout: 20000 });
        assert.equal(await lightTurns(page), 'python-working', 'the light turns while Python runs');
        assert.equal(await page.locator('.python-vars-clear').isDisabled(), true, 'nothing is cleared while Python runs');
        await page.click('.python-btn-stop');
        await page.waitForFunction(() => window.app._pythonEngine().state === 'off');
        await consoleHas(page, 'Python stopped.');
        assert.equal((await consoleText(page)).split('Python stopped.').length - 1, 1, 'said once');
        assert.deepEqual(await variables(page), [], 'its variables are gone, and the list says so');
        assert.equal(await page.locator('.python-vars-empty').isVisible(), true);
        assert.equal(await page.locator('.python-status-text').innerText(), 'Python is not started');
        assert.equal(await lightTurns(page), 'none', 'and stops with it');
        // The next run starts a new one.
        await input.click();
        await page.keyboard.type('"again"');
        await page.keyboard.press('Enter');
        await consoleHas(page, "'again'");
        await idle(page);
        await page.keyboard.type('x');
        await page.keyboard.press('Enter');
        await consoleHas(page, "NameError: name 'x' is not defined");
        await idle(page);

        // ── 5b. Restart: a new Python, and a console that starts with it ───
        assert.equal(await page.locator('.python-btn-restart').getAttribute('title'), 'Restart Python: a new one, with no variables. The console is cleared.');
        await page.keyboard.type('before_restart = 1');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.python-vars-table tbody tr[data-name="before_restart"]'));
        await idle(page);
        await page.click('.python-btn-restart');
        await page.waitForFunction(() => /^Starting Python…[^\n]*\nPython 3\.\d+\.\d+ ready in /.test(document.querySelector('.python-console-out').innerText), null, { timeout: 120000 });
        await idle(page);
        assert.doesNotMatch(await consoleText(page), /NameError|flood|again|Python stopped/, 'what the old Python said is gone');
        assert.equal(await page.locator('.python-figure img').count(), 0, 'and its figures');
        assert.deepEqual(await variables(page), [], 'and its variables');
        assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-input', 'the console is ready to be typed in');
        assert.ok((await code.inputValue()).startsWith('import numpy as np\n'), 'the script stays');

        // ── 6. Closing keeps Python and the script; keys stay in the panel ──
        assert.deepEqual(await page.evaluate(() => window.__keysSeen), [], 'no key typed in the panel reached the app');
        await page.keyboard.type('kept = 41 + 1');
        await page.keyboard.press('Enter');
        await idle(page);
        await page.click('.python-btn-close');
        assert.equal(await page.locator('#python-dock').isHidden(), true);
        await page.waitForFunction(([id, before]) => Math.abs((window.app.plotManager.plots.get(id)?.div?._fullLayout?.height || 0) - before) <= 2, [panelId, heightBefore]);
        assert.equal(await state(page), 'ready', 'Python is still there');
        // The top bar's button opens it again, and closes it.
        assert.equal(await page.locator('#python-btn').getAttribute('aria-pressed'), 'false');
        await page.click('#python-btn');
        await page.waitForSelector('#python-dock:not([hidden])');
        assert.equal(await page.locator('#python-btn').getAttribute('aria-pressed'), 'true');
        await page.click('#python-btn');
        assert.equal(await page.locator('#python-dock').isHidden(), true);
        await page.click('#python-btn');
        await page.waitForSelector('#python-dock:not([hidden])');
        assert.ok((await code.inputValue()).startsWith('import numpy as np\n'), 'and so is the script');
        assert.ok((await variables(page)).some(row => row[0] === 'kept' && row[3] === '42'));
        // The script is kept for when the page is opened again (with the
        // other tabs of the editor: e2e-python-editor.mjs).
        await page.waitForFunction(() => {
            const kept = JSON.parse(localStorage.getItem('omv.python.tabs') || 'null');
            return kept?.tabs?.[kept.active]?.text.includes('y = rms("text")');
        });

        // ── 7. Sizes ───────────────────────────────────────────────────────
        const heightOf = async () => Math.round((await page.locator('#python-dock').boundingBox()).height);
        const docked = await heightOf();
        await page.locator('.python-dock-resizer').focus();
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.equal(await heightOf(), docked + 48, 'the edge moves with the keyboard');
        await page.keyboard.press('ArrowDown');
        assert.equal(await heightOf(), docked + 24);
        // Dragged past the top, it leaves the plots a strip.
        const edge = await page.locator('.python-dock-resizer').boundingBox();
        await page.mouse.move(edge.x + 300, edge.y + edge.height / 2);
        await page.mouse.down();
        await page.mouse.move(edge.x + 300, 0, { steps: 6 });
        await page.mouse.up();
        const area = await page.locator('.content-area').boundingBox();
        assert.equal(await heightOf(), Math.round(area.height) - 70);
        await page.click('.python-btn-maximise');
        const full = await page.locator('#python-dock').boundingBox();
        assert.ok(Math.abs(full.height - area.height) <= 1 && Math.abs(full.y - area.y) <= 1, 'the whole content area');
        await page.click('.python-btn-maximise');
        assert.equal(await heightOf(), Math.round(area.height) - 70, 'and back');

        // ── 7b. Put away: one line under the plots ─────────────────────────
        const minimise = page.locator('.python-btn-minimise');
        assert.equal(await minimise.getAttribute('title'), 'Put the panel away: only this bar stays. Python goes on as it is.');
        const plotTall = await plotHeight();
        await minimise.click();
        const bar = await page.locator('#python-dock').boundingBox();
        const toolbar = await page.locator('.python-toolbar').boundingBox();
        assert.ok(bar.height <= toolbar.height + 2 && bar.height < 50, `the dock is its toolbar (${bar.height} px)`);
        assert.equal(await page.locator('.python-body').isHidden(), true);
        assert.equal(await page.locator('.python-dock-resizer').isHidden(), true);
        assert.ok(Math.abs(bar.y + bar.height - (area.y + area.height)) <= 1, 'at the bottom of the content area');
        const plotsNow = await page.locator('#plots-area').boundingBox();
        assert.ok(Math.abs(plotsNow.y + plotsNow.height - bar.y) <= 1, 'the plots end where the line starts');
        await page.waitForFunction(([id, before]) => (window.app.plotManager.plots.get(id)?.div?._fullLayout?.height || 0) > before + 200, [panelId, plotTall]);
        assert.equal(await minimise.getAttribute('title'), 'Show the panel again');
        assert.equal(await minimise.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('.python-btn-editor').isDisabled(), true, 'no editor to show or hide');
        assert.equal(await page.locator('.python-btn-layout').isDisabled(), true, 'nor panes to lay out');
        assert.equal(await page.evaluate(() => document.activeElement?.dataset.act), 'minimise');
        assert.equal(await state(page), 'ready', 'Python is as it was');
        // The state still answers, over the line: there is no room under it.
        await page.click('.python-status');
        await page.waitForSelector('.python-info:not([hidden]) .python-info-main li');
        const over = await page.locator('.python-info').boundingBox();
        const stateBox = await page.locator('.python-status').boundingBox();
        assert.ok(over.y >= 0 && over.y + over.height <= stateBox.y, 'the note opens over the state, inside the window');
        assert.deepEqual(await coveredCorners(page, '.python-info'), [], 'over the plots, not under them');
        await page.keyboard.press('Escape');
        // Run runs from the line: the light turns, and what the console got
        // is said on the button that brings the panel back.
        await page.evaluate(() => window.app._pythonSetScript('import time\ntime.sleep(1.2)\nprint("from the line")\n'));
        await page.click('.python-btn-run');
        await page.waitForFunction(() => window.app._pythonEngine().state === 'running');
        assert.equal(await lightTurns(page), 'python-working');
        assert.equal(await page.locator('.python-btn-stop').isDisabled(), false);
        await page.waitForFunction(() => document.querySelector('.python-btn-minimise').dataset.unseen === 'output', null, { timeout: 60000 });
        await idle(page);
        assert.equal(await minimise.getAttribute('title'), 'Show the panel again: the console has something new');
        await page.evaluate(() => window.app._pythonSetScript('1 / 0\n'));
        await page.click('.python-btn-run');
        await page.waitForFunction(() => document.querySelector('.python-btn-minimise').dataset.unseen === 'error', null, { timeout: 60000 });
        await idle(page);
        assert.equal(await minimise.getAttribute('title'), 'Show the panel again: the console has an error');
        // Back: the height it had, the console at its last line.
        await minimise.click();
        assert.equal(await heightOf(), Math.round(area.height) - 70, 'the height it had');
        assert.equal(await page.locator('.python-body').isVisible(), true);
        assert.equal(await minimise.getAttribute('data-unseen'), null, 'seen now');
        assert.equal(await minimise.getAttribute('title'), 'Put the panel away: only this bar stays. Python goes on as it is.');
        assert.equal(await page.locator('.python-btn-editor').isDisabled(), false);
        assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-code');
        assert.match(await consoleText(page), /from the line\n[\s\S]*ZeroDivisionError/);
        const lastLine = await page.evaluate(() => {
            const out = document.querySelector('.python-console-out');
            return out.scrollHeight - out.clientHeight - out.scrollTop;
        });
        assert.ok(lastLine <= 2, 'the console shows its last line');
        // From the line straight to the whole window, and back to the dock.
        await minimise.click();
        await page.click('.python-btn-maximise');
        const whole = await page.locator('#python-dock').boundingBox();
        assert.ok(Math.abs(whole.height - area.height) <= 1, 'the whole content area');
        await page.click('.python-btn-maximise');
        assert.equal(await heightOf(), Math.round(area.height) - 70);
        // Closed while put away, it opens whole.
        await minimise.click();
        await page.click('#python-btn');
        assert.equal(await page.locator('#python-dock').isHidden(), true);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('#plots-area')).bottom !== '', null);
        await page.click('#python-btn');
        await page.waitForSelector('#python-dock:not([hidden])');
        assert.equal(await heightOf(), Math.round(area.height) - 70, 'asked for again, the panel is whole');
        assert.equal(await page.locator('.python-body').isVisible(), true);

        // ── 8. Languages; the phone layout ─────────────────────────────────
        await page.evaluate(() => window.app.setLanguage('es'));
        assert.equal(await page.locator('.python-btn-run .python-btn-label').innerText(), 'Ejecutar');
        assert.match(await page.locator('.python-status-text').innerText(), /· listo$/);
        assert.equal(await page.locator('.python-vars-title').innerText(), 'Variables');
        assert.equal(await page.locator('.python-vars-clear span').last().innerText(), 'Limpiar');
        assert.equal(await page.locator('.python-btn-restart .python-btn-label').innerText(), 'Reiniciar');
        assert.equal(await page.locator('.python-status').getAttribute('title'), 'Qué incluye este Python');
        assert.equal(await page.locator('#python-btn').getAttribute('title'), 'Escribir y ejecutar Python en la aplicación: un editor, una consola y la lista de variables. Tus datos y tu código quedan en tu computadora.');
        await page.click('.python-status');
        await page.waitForSelector('.python-info:not([hidden]) .python-info-main li');
        assert.match(await page.locator('.python-info').innerText(), /Incluidas[\s\S]*Vienen con ellas[\s\S]*biblioteca estándar/i);
        assert.equal(await input.getAttribute('placeholder'), 'Escribe Python y pulsa Enter');
        assert.equal(await page.locator('.python-btn-stop').getAttribute('title'), 'Detener Python ahora. Sus variables se pierden.');
        for (const language of ['fr', 'it', 'zh', 'en']) {
            await page.evaluate(lang => window.app.setLanguage(lang), language);
            const texts = await page.evaluate(() => [
                ...[...document.querySelectorAll('#python-dock [data-tip]')].map(node => node.title),
                ...[...document.querySelectorAll('#python-dock [data-text]')].map(node => node.textContent),
                document.querySelector('.python-code').placeholder,
                document.querySelector('.python-status-text').textContent,
                document.querySelector('.python-status').title,
                ...[...document.querySelectorAll('.python-info > *')].map(node => node.textContent),
            ]);
            const missing = texts.filter(text => !text || /^(?:python|extra)[A-Z]\w+$/.test(text));
            assert.deepEqual(missing, [], `${language}: every text has a translation`);
        }
        // The toolbar keeps every button in each language, whatever the room:
        // the labels go as it narrows, and when even the icons do not fit it
        // scrolls sideways, as the bar of a plot does — no button leaves it.
        await page.keyboard.press('Escape');
        const measureBar = () => page.evaluate(() => {
            const bar = document.querySelector('.python-toolbar');
            const box = bar.getBoundingClientRect();
            const shown = [...bar.querySelectorAll('button')].filter(button => button.getBoundingClientRect().width > 0);
            return {
                over: bar.scrollWidth - bar.clientWidth,
                last: Math.round(Math.max(...shown.map(button => button.getBoundingClientRect().right)) - box.right),
                first: Math.round(box.left - Math.min(...shown.map(button => button.getBoundingClientRect().left))),
                buttons: shown.map(button => button.className).sort(),
                scrollable: bar.classList.contains('is-scrollable'),
                left: bar.scrollLeft,
                height: Math.round(box.height),
            };
        });
        const settled = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        await page.setViewportSize({ width: 1400, height: 880 });
        await page.evaluate(() => window.app.setLanguage('en'));
        const every = (await measureBar()).buttons;
        assert.ok(every.some(name => name.includes('python-btn-open')) && every.some(name => name.includes('python-btn-layout')));
        let scrolled = 0;
        // The room is the dock's: under 700 px of window the phone layout
        // takes over, so the narrowest are a dock held to that width (as the
        // sidebar and a split of the page leave it).
        const holdDock = width => page.evaluate((px) => { document.querySelector('#python-dock').style.maxWidth = px ? `${px}px` : ''; }, width);
        for (const width of [1400, 1180, 1000, 860, 700, 560, 420]) {
            await page.setViewportSize({ width: Math.max(width, 700), height: 880 });
            await holdDock(width < 700 ? width : 0);
            for (const language of ['es', 'fr', 'it', 'zh', 'en']) {
                await page.evaluate(lang => window.app.setLanguage(lang), language);
                await page.evaluate(() => { document.querySelector('.python-toolbar').scrollLeft = 0; });
                await settled();
                const room = await measureBar();
                // Under 821 px there is no list of variables, so nothing to put the console under.
                const expected = Math.max(width, 700) > 820 ? every : every.filter(name => !name.includes('python-btn-layout'));
                assert.deepEqual(room.buttons, expected, `${language}, ${width} px: no button leaves the toolbar`);
                assert.ok(room.first <= 0, `${language}, ${width} px: the toolbar starts at its first button`);
                assert.equal(room.scrollable, room.over > 1, `${language}, ${width} px: the toolbar says whether it scrolls`);
                if (width >= 1000) assert.ok(room.over <= 0 && room.last <= 0, `${language}, ${width} px: the toolbar holds its ${room.buttons.length} buttons (${room.over} px over)`);
                if (room.over <= 0) {
                    assert.ok(room.last <= 0, `${language}, ${width} px: the last button is inside`);
                    continue;
                }
                // It scrolls: the end of the bar brings its last button in.
                scrolled += 1;
                await page.evaluate(() => { const bar = document.querySelector('.python-toolbar'); bar.scrollLeft = bar.scrollWidth; });
                await settled();
                const end = await measureBar();
                assert.ok(end.left > 0 && end.last <= 0, `${language}, ${width} px: scrolled to its end, the last button is in view (${end.last} px out)`);
            }
        }
        assert.ok(scrolled > 0, 'a width at which the toolbar scrolls was measured');
        // The mouse wheel over the bar scrolls it sideways, and the page stays
        // where it is; what was out of view is then there to click.
        await holdDock(420);
        await page.evaluate(() => { document.querySelector('.python-toolbar').scrollLeft = 0; });
        await settled();
        const narrow = await measureBar();
        assert.ok(narrow.over > 20 && narrow.last > 0, `at 420 px the toolbar is wider than its room (${narrow.over} px)`);
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.python-toolbar')).overflowX), 'auto');
        // Its scrollbar is the thin one of a plot's bar, in the theme's colours in both.
        const barColours = await page.evaluate(() => {
            const theme = getComputedStyle(document.body);
            const probe = document.createElement('i');
            probe.style.scrollbarColor = `${theme.getPropertyValue('--scrollbar-thumb')} ${theme.getPropertyValue('--scrollbar-track')}`;
            document.body.append(probe);
            const wanted = getComputedStyle(probe).scrollbarColor;
            probe.remove();
            const of = selector => { const style = getComputedStyle(document.querySelector(selector)); return [style.scrollbarWidth, style.scrollbarColor]; };
            return { wanted, python: of('.python-toolbar'), plot: of('.layout-panel-toolbar') };
        });
        assert.notEqual(barColours.wanted, 'auto');
        assert.deepEqual(barColours.python, ['thin', barColours.wanted], 'the bar of the Python panel');
        assert.deepEqual(barColours.plot, ['thin', barColours.wanted], 'the bar of a plot');
        const barBox = await page.locator('.python-toolbar').boundingBox();
        await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2 - 2);
        for (let turn = 0; turn < 12; turn++) await page.mouse.wheel(0, 120);
        await page.waitForFunction(() => {
            const bar = document.querySelector('.python-toolbar');
            return bar.scrollLeft >= bar.scrollWidth - bar.clientWidth - 1;
        });
        assert.equal(await page.evaluate(() => window.scrollY + document.scrollingElement.scrollTop), 0, 'the page did not scroll with it');
        assert.ok((await measureBar()).last <= 0, 'the wheel brought the last button in');
        // Put away, the dock is that bar, scrollbar included, and the plots end where it starts.
        await page.locator('.python-btn-minimise').click();
        await page.waitForFunction(() => document.querySelector('#python-dock').classList.contains('python-dock-min'));
        await settled();
        const put = await page.evaluate(() => {
            const dock = document.querySelector('#python-dock');
            const bar = dock.querySelector('.python-toolbar');
            return {
                dock: Math.ceil(dock.getBoundingClientRect().height),
                bar: Math.ceil(bar.getBoundingClientRect().height),
                taken: parseFloat(getComputedStyle(dock.parentElement).getPropertyValue('--python-dock-height')),
                over: bar.scrollWidth - bar.clientWidth,
            };
        });
        assert.ok(put.over > 0, 'put away, the bar still scrolls');
        assert.ok(put.dock >= put.bar && Math.abs(put.taken - put.dock) <= 1, `the plots give up the height of the bar and its scrollbar (${put.taken} of ${put.dock})`);
        await page.evaluate(() => { const bar = document.querySelector('.python-toolbar'); bar.scrollLeft = bar.scrollWidth; });
        await page.locator('.python-btn-minimise').click();
        await page.waitForFunction(() => !document.querySelector('#python-dock').classList.contains('python-dock-min'));
        // Wide again, nothing is left scrolled.
        await holdDock(0);
        await page.setViewportSize({ width: 1400, height: 880 });
        await settled();
        const wide = await measureBar();
        assert.ok(wide.over <= 0 && wide.left === 0 && !wide.scrollable, 'wide again, the toolbar does not scroll');
        await page.setViewportSize({ width: 1400, height: 880 });
        // The phone layout chosen on a computer's window has room for the
        // dock: it stays, and More offers Python. A phone's screen has none.
        await page.evaluate(() => window.app._setCompactLayoutOverride('compact'));
        await page.waitForFunction(() => document.documentElement.classList.contains('compact'));
        assert.equal(await page.locator('#python-dock').isVisible(), true, 'the phone layout on a large window keeps the dock');
        assert.equal(await page.evaluate(() => window.app._pythonIsOffered()), true);
        // While a field of the panel has the focus, a smaller viewport is
        // taken for the on-screen keyboard and the layout waits; it follows
        // once the field lets go.
        await page.setViewportSize({ width: 390, height: 800 });
        await page.evaluate(() => document.activeElement?.blur());
        await page.waitForFunction(() => document.querySelector('#python-dock').hidden);
        assert.equal(await page.evaluate(() => window.app._pythonIsOffered()), false, "a phone's screen has no room for the dock");
        assert.equal(await state(page), 'ready', 'Python itself keeps running');
        await page.setViewportSize({ width: 1400, height: 880 });
        await page.evaluate(() => window.app._setCompactLayoutOverride('auto'));
        await page.waitForFunction(() => !document.documentElement.classList.contains('compact'));
        assert.equal(await page.locator('#python-btn').isVisible(), true, 'back with the full layout');

        assert.deepEqual(requests.slice(opened).filter(url => /^https?:/.test(url) && !url.startsWith(baseUrl)), [], 'no other host was asked for anything');
        assert.deepEqual(errors, []);
        await context.close();
        console.log('the Python panel: editor, console, variables, figures, stop, sizes, languages');
    } else {
        console.log(`e2e python-panel: public/${PYODIDE_DIR}/ is not there (npm run fetch:pyodide), so only the missing-folder path was checked`);
    }

    // ── A build without Python says so, in the console ─────────────────────
    {
        const { context, page, errors } = await openApp({
            route: context => context.route(`**/${PYODIDE_DIR}/**`, route => route.fulfill({ status: 404, body: 'Not found' })),
        });
        await (await openMenuItem(page)).click();
        await page.waitForSelector('#python-dock:not([hidden])');
        await consoleHas(page, 'This copy of the app was built without Python.');
        assert.equal(await state(page), 'off');
        await page.click('.python-status');
        await page.waitForFunction(() => document.querySelector('.python-info')?.textContent.includes('built without Python'));
        await page.keyboard.press('Escape');
        await page.locator('.python-input').click();
        await page.keyboard.type('1 + 1');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.python-console-out').innerText.includes('>>> 1 + 1'));
        await page.waitForTimeout(300);
        assert.equal((await consoleText(page)).split('built without Python').length - 1, 2, 'each attempt says why');
        // What the console says is selected with the mouse, and copied.
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
        const line = await page.locator('.python-out-error', { hasText: 'built without Python' }).first().boundingBox();
        await page.mouse.move(line.x + 1, line.y + 6);
        await page.mouse.down();
        await page.mouse.move(line.x + line.width - 2, line.y + 6, { steps: 8 });
        await page.mouse.up();
        const selected = await page.evaluate(() => String(getSelection()));
        assert.match(selected, /This copy of the app was built without Python/, 'a drag over the console selects its text');
        await page.keyboard.press('ControlOrMeta+c');
        assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trim(), selected.trim(), 'and Ctrl+C copies it');
        // A click lets go of the selection; the next goes to the console's input.
        for (let i = 0; i < 2; i++) {
            await page.waitForTimeout(600);
            await page.mouse.click(line.x + line.width / 2, line.y + 6);
        }
        await page.waitForFunction(() => document.activeElement?.classList.contains('python-input'));
        assert.deepEqual(errors, []);
        await context.close();
        console.log('a build without Python says so in the panel');
    }
    // ── The start screen makes way for the plots ───────────────────────────
    // Python's variables are drawn by dragging them onto a plot, so with the
    // panel open the plots are in sight, with no file open too. Needs no Python.
    {
        const { context, page, errors } = await openApp({
            route: context => context.route(`**/${PYODIDE_DIR}/**`, route => route.fulfill({ status: 404, body: 'Not found' })),
        });
        // What is on top in the middle of the plots: the start screen or a plot.
        const onTop = () => page.evaluate(() => {
            const area = document.querySelector('.layout-panel').getBoundingClientRect();
            const top = document.elementFromPoint(area.x + area.width / 2, area.y + area.height / 2);
            return top?.closest('#drop-zone') ? 'start' : top?.closest('.layout-panel') ? 'plot' : top?.tagName;
        });
        const files = type => page.evaluate(name => {
            const data = new DataTransfer();
            data.items.add(new File(['t,x\n0,1\n'], 'x.csv'));
            document.dispatchEvent(new DragEvent(name, { dataTransfer: data, bubbles: true, cancelable: true }));
        }, type);
        assert.equal(await onTop(), 'start', 'the app opens on its start screen');
        await page.click('#python-btn');
        await page.waitForSelector('#python-dock:not([hidden])');
        assert.equal(await onTop(), 'plot', 'opening Python shows the plots');
        // A file held over the window shows where to drop it, and only then.
        await files('dragenter');
        assert.equal(await onTop(), 'start');
        await files('dragleave');
        assert.equal(await onTop(), 'plot', 'the file taken away, the plots are back');
        // The last file closed: the plots stay while Python is open.
        await page.setInputFiles('#file-input', [{ name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('t,x\n0,1\n1,2\n2,3\n') }]);
        await page.waitForFunction(() => window.app.files.size === 1);
        await page.evaluate(() => window.app.removeFile([...window.app.files.keys()][0], { confirmed: true }));
        await page.waitForFunction(() => window.app.files.size === 0);
        // Once the notice of the load, over the plots, is gone.
        for (let i = 0; i < 50 && !['plot', 'start'].includes(await onTop()); i++) await page.waitForTimeout(100);
        assert.equal(await onTop(), 'plot');
        await page.evaluate(() => window.app.closePythonPanel());
        assert.equal(await onTop(), 'start', 'with Python closed and nothing open, the start screen is back');
        assert.deepEqual(errors, []);
        await context.close();
        console.log('the start screen makes way for the plots while Python is open');
    }
    // ── The phone layout: Python in More where the window has room ────────
    // Needs no Python: the dock opens and says what it lacks.
    {
        const { context, page, errors } = await openApp({
            route: context => context.route(`**/${PYODIDE_DIR}/**`, route => route.fulfill({ status: 404, body: 'Not found' })),
        });
        const moreLabels = async () => {
            await page.locator('.compact-nav-btn[data-sheet="more"]').click();
            await page.waitForSelector('.compact-page-more');
            const labels = await page.locator('.compact-page-more .compact-menu-label').allInnerTexts();
            await page.locator('.compact-sheet-close').click();
            return labels;
        };
        await page.evaluate(() => window.app._setCompactLayoutOverride('compact'));
        await page.waitForFunction(() => document.documentElement.classList.contains('compact'));
        assert.ok((await moreLabels()).includes('Python'), 'on a large window, More offers Python');
        await page.locator('.compact-nav-btn[data-sheet="more"]').click();
        await page.locator('.compact-page-more .compact-menu-btn', { hasText: 'Python' }).click();
        await page.waitForSelector('#python-dock:not([hidden])');
        assert.equal(await page.evaluate(() => window.app._compact.sheet), null, 'the sheet makes way for the dock');
        assert.equal(await page.locator('#python-dock').isVisible(), true, 'the dock is shown in the phone layout');
        const box = await page.evaluate(() => {
            const r = sel => document.querySelector(sel).getBoundingClientRect();
            return { panel: r('.compact-active-panel').bottom, dock: r('#python-dock').top };
        });
        assert.ok(Math.abs(box.panel - box.dock) <= 2, `the plot ends where the dock starts (${box.panel} / ${box.dock})`);
        await consoleHas(page, 'This copy of the app was built without Python.');
        // Made as small as a phone, there is no room: the dock goes, and so
        // does the entry (once the console's field lets go: until then the
        // smaller viewport is taken for the on-screen keyboard).
        await page.setViewportSize({ width: 390, height: 800 });
        await page.evaluate(() => document.activeElement?.blur());
        await page.waitForFunction(() => document.querySelector('#python-dock').hidden);
        assert.equal(await page.evaluate(() => window.app._pythonIsOffered()), false);
        assert.ok(!(await moreLabels()).includes('Python'), "on a phone's screen, More does not offer Python");
        await page.setViewportSize({ width: 1400, height: 880 });
        await page.waitForFunction(() => window.app._pythonIsOffered());
        assert.ok((await moreLabels()).includes('Python'), 'large again, More offers it again');
        assert.deepEqual(errors, []);
        await context.close();
        console.log('the phone layout offers Python where the window has room for it');
    }
    console.log('e2e python-panel: ok');
} finally {
    await browser.close();
    await server.close();
}
