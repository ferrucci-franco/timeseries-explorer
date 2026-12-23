// What the Python panel does with the code itself, in a real browser
// (src/app/methods/python-panel-methods.js):
//
//  1. Colours. The editor, the console's input and the code the console ran
//     are coloured (src/python/python-highlight.js). The colours are a layer
//     over each textarea: every letter of the layer lies over its own — also
//     after scrolling down and sideways —, only the lines in view are on the
//     page, the textarea still holds the text and takes the typing, and the
//     colours follow the theme.
//  2. Keys. `df["` + Tab lists the columns of a table, `sig["` the loaded
//     signals, `d["` the keys of a dict; a name is completed after a subscript
//     (`df["speed"].me`); the closing quote and bracket already there are not
//     doubled. A dot typed after a name opens the list by itself (`df.`), in
//     the editor and the console, but not in a comment, a string or a number.
//  2b. Help. The signature of a function while its arguments are typed, the
//     argument being written in bold; the help on a name by Ctrl+I, by the
//     Help button and by a right-click on it (a menu, which keeps cut, copy,
//     paste and select all); a name Python does not know says what to do;
//     `name?` in the console writes the help there.
//  3. Figures. A click on a figure asks how to save it: the PNG the console
//     shows, or the figure drawn again by Python as SVG or PDF. Python keeps
//     the last figures only, and none of a Python that was stopped: then the console says
//     that only the PNG is left.
//  4. Tabs. + opens an empty script with a free name; each tab runs with Run,
//     Ctrl+Enter and Shift+Enter, and keeps its text, its caret and its undo;
//     Ctrl+S saves the tab shown and clears its unsaved mark (so does undoing
//     back to the saved text); a tab not shown runs through _pythonRunTab and
//     an assistant's script opens beside the user's (_pythonOpenTab); closing
//     asks only when there are unsaved changes, and the last tab closed
//     leaves an empty script.py; Open takes the empty tab, opens a new one,
//     or shows the tab of a file of that name — which takes the file's text,
//     asking first when it has unsaved changes, and Ctrl+Z brings the text
//     back; the tabs come back after a reload, and the one script of the
//     editor before tabs (omv.python.draft) becomes the first.
//  5. Runs, sections and lines. Run, Run section and Run selection show the
//     value of every expression alone on its line (not one a ";" ends, not
//     what matplotlib returns while drawing), as the console does; `# %%`
//     lines cut the script in sections, drawn as a rule over each mark and a
//     band behind the section of the caret; Run
//     section (its button, Ctrl+Shift+Enter) runs that section alone, with
//     the editor's line numbers in a traceback. Alt+↑/↓ moves lines and
//     Shift+Alt+↑/↓ copies them, as in VS Code, and Ctrl+Z undoes it.
//  6. Text size. A− and A+, and Ctrl+− / Ctrl++ / Ctrl+0 in the panel, change
//     the size of the panel's code text (editor, console, variables,
//     completion, help) and nothing else; the colours stay over their
//     letters; the size is kept for the next visit, 100% is not.
//
// Needs public/pyodide/ (`npm run fetch:pyodide`): without it nothing here can
// run, which OMV_REQUIRE_PYODIDE=1 (CI) makes a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-editor`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

import { PYODIDE_DIR, PYODIDE_MANIFEST, readPyodideManifest } from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST);
const required = /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
const manifest = existsSync(manifestPath) ? readPyodideManifest(JSON.parse(readFileSync(manifestPath, 'utf8'))) : null;
assert.ok(manifest || !required, `${path.relative(projectRoot, manifestPath)} is missing: run npm run fetch:pyodide`);
if (!manifest) {
    console.log(`e2e python-editor: public/${PYODIDE_DIR}/ is not there (npm run fetch:pyodide): nothing checked`);
    process.exit(0);
}

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const csv = () => {
    const rows = ['time,wave,motor speed'];
    for (let i = 0; i < 400; i++) rows.push(`${(i * 0.01).toFixed(2)},${Math.sin(i / 20).toFixed(5)},${(i * 2).toFixed(1)}`);
    return { name: 'signals.csv', mimeType: 'text/csv', buffer: Buffer.from(`${rows.join('\n')}\n`) };
};

const idle = (page, timeout = 180000) => page.waitForFunction(() => {
    const app = window.app;
    return app._pythonEngine().state === 'ready' && !app._pythonPanel?.load;
}, null, { timeout });
const consoleText = page => page.locator('.python-console-out').innerText();
const consoleHas = (page, text, timeout = 120000) => page.waitForFunction(
    wanted => document.querySelector('.python-console-out')?.innerText.includes(wanted), text, { timeout });
/** Puts a script in the editor — the tab shown — the way typing would leave it: one input event. */
const setScript = (page, text) => page.locator('.python-code-wrap:not([hidden]) > .python-code').evaluate((area, value) => {
    area.value = value;
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.setSelectionRange(value.length, value.length);
}, text);
/** The coloured pieces of a textarea's layer, as "kind:text". */
const coloured = (page, selector) => page.evaluate(sel => [...document.querySelector(sel).parentElement.querySelectorAll('.python-colours-text span')]
    .map(span => `${span.className.replace('py-', '')}:${span.textContent}`), selector);
const layerText = (page, selector) => page.evaluate(sel => document.querySelector(sel).parentElement.querySelector('.python-colours-text').textContent, selector);
/**
 * Where the layer draws the first piece that reads `text`, against where the
 * textarea has that same text (its line and column, the textarea's own
 * padding and scroll): the two must be the same point.
 */
const offsetOf = (page, selector, text) => page.evaluate(([sel, wanted]) => {
    const area = document.querySelector(sel);
    const span = [...area.parentElement.querySelectorAll('.python-colours-text span')].find(node => node.textContent === wanted);
    if (!span) return null;
    const at = area.value.indexOf(wanted);
    const before = area.value.slice(0, at);
    const line = before.split('\n').length - 1;
    const column = at - (before.lastIndexOf('\n') + 1);
    const style = getComputedStyle(area);
    // The width of a character, from the layer itself: a run of 40.
    const probe = document.createElement('span');
    probe.textContent = '0'.repeat(40);
    span.parentElement.append(probe);
    const charWidth = probe.getBoundingClientRect().width / 40;
    probe.remove();
    const rect = area.getBoundingClientRect();
    const expected = {
        x: rect.left + area.clientLeft + parseFloat(style.paddingLeft) + column * charWidth - area.scrollLeft,
        y: rect.top + area.clientTop + parseFloat(style.paddingTop) + line * parseFloat(style.lineHeight) - area.scrollTop,
    };
    const drawn = span.getBoundingClientRect();
    // A piece's box is as tall as its letters, in the middle of its line.
    const lineHeight = parseFloat(style.lineHeight);
    return { dx: drawn.left - expected.x, dy: drawn.top - (lineHeight - drawn.height) / 2 - expected.y, visible: drawn.top >= rect.top - 1 && drawn.bottom <= rect.bottom + 1 };
}, [selector, text]);
const near = (offset, what) => {
    assert.ok(offset, `${what}: the piece is drawn`);
    assert.ok(Math.abs(offset.dx) <= 1 && Math.abs(offset.dy) <= 1, `${what}: each letter over its own (off by ${offset.dx.toFixed(2)}, ${offset.dy.toFixed(2)} px)`);
};
const completionItems = page => page.evaluate(() => {
    const list = document.querySelector('.python-complete');
    return list.hidden ? null : [...list.querySelectorAll('.python-complete-item')].map(node => node.textContent);
});
const inputValue = page => page.locator('.python-input').inputValue();
const clearInput = async page => {
    await page.locator('.python-input').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.equal(await inputValue(page), '');
};

try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 880 }, acceptDownloads: true });
    const requests = [];
    context.on('request', request => requests.push(request.url()));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', message => {
        if (message.type() === 'warning' && message.text().includes('[python]')) errors.push(message.text());
    });
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [csv()]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    // What the page asks for by itself is asked by now.
    await page.waitForLoadState('networkidle');
    const opened = requests.length;
    await page.click('#python-btn');
    await page.waitForSelector('#python-dock:not([hidden])');
    await idle(page);
    const code = page.locator('.python-code');
    const input = page.locator('.python-input');

    // ── 1. Colours ─────────────────────────────────────────────────────────
    const script = [
        'import numpy as np',
        '',
        '# The RMS of a signal',
        'def rms(values, scale=1.5e-3):',
        '    """Root mean',
        '    square."""',
        '    return float(np.sqrt(np.mean(values ** 2))) * scale',
        '',
        '@staticmethod',
        'class Thing(object):',
        '    pass',
        '',
        'ok = True if len("text") > 0x1F else None',
    ].join('\n');
    await code.click();
    await page.keyboard.type('import numpy as np');
    assert.deepEqual(await coloured(page, '.python-code'), ['keyword:import', 'keyword:as'], 'coloured as it is typed');
    await setScript(page, script);
    assert.equal(await code.inputValue(), script, 'the textarea still holds the text');
    assert.equal(await layerText(page, '.python-code'), script, 'and the layer draws the same text');
    assert.deepEqual(await coloured(page, '.python-code'), [
        'keyword:import', 'keyword:as',
        'comment:# The RMS of a signal',
        'keyword:def', 'definition:rms', 'number:1.5e-3',
        'string:"""Root mean\n    square."""',
        'keyword:return', 'builtin:float', 'number:2',
        'decorator:@staticmethod',
        'keyword:class', 'definition:Thing', 'builtin:object',
        'keyword:pass',
        'constant:True', 'keyword:if', 'builtin:len', 'string:"text"', 'number:0x1F', 'keyword:else', 'constant:None',
    ]);
    const look = await page.evaluate(() => {
        const area = document.querySelector('.python-code');
        const wrap = area.parentElement;
        const colour = selector => getComputedStyle(wrap.querySelector(selector)).color;
        return {
            coloured: wrap.classList.contains('python-coloured'),
            own: getComputedStyle(area).color,
            caret: getComputedStyle(area).caretColor,
            plain: getComputedStyle(wrap.querySelector('.python-colours-text')).color,
            keyword: colour('.py-keyword'), string: colour('.py-string'), comment: colour('.py-comment'), number: colour('.py-number'),
            pointer: getComputedStyle(wrap.querySelector('.python-colours')).pointerEvents,
            hidden: wrap.querySelector('.python-colours').getAttribute('aria-hidden'),
        };
    });
    assert.equal(look.coloured, true);
    assert.equal(look.own, 'rgba(0, 0, 0, 0)', 'the textarea\'s own text is not drawn twice');
    assert.notEqual(look.caret, 'rgba(0, 0, 0, 0)', 'the caret is');
    assert.equal(new Set([look.plain, look.keyword, look.string, look.comment, look.number]).size, 5, 'each kind has a colour of its own');
    assert.equal(look.pointer, 'none', 'the layer takes no click');
    assert.equal(look.hidden, 'true', 'and is not read twice');
    for (const piece of ['import', '# The RMS of a signal', 'rms', '@staticmethod', '0x1F']) near(await offsetOf(page, '.python-code', piece), piece);

    // The theme changes the colours, not the text.
    await page.click('#theme-toggle');
    const dark = await page.evaluate(() => getComputedStyle(document.querySelector('.python-code-wrap .py-keyword')).color);
    assert.notEqual(dark, look.keyword, 'the dark theme has its own colours');
    await page.click('#theme-toggle');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.python-code-wrap .py-keyword')).color), look.keyword);

    // Typing goes to the textarea, through the layer: a click in the code
    // puts the caret there.
    const target = await page.evaluate(() => {
        const span = [...document.querySelectorAll('.python-code-wrap .python-colours-text span')].find(node => node.textContent === 'rms');
        const rect = span.getBoundingClientRect();
        return { x: rect.right, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(target.x, target.y);
    await page.keyboard.type('_of');
    assert.ok((await code.inputValue()).includes('def rms_of(values'), 'a click on the layer is a click on the text under it');
    assert.ok((await coloured(page, '.python-code')).includes('definition:rms_of'));
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
    assert.equal(await code.inputValue(), script, 'the browser\'s own undo still works');
    assert.equal(await layerText(page, '.python-code'), script, 'and the colours follow it');

    // A long script: only the lines in view are on the page, and each letter
    // is still over its own after scrolling down and sideways.
    const lines = [];
    for (let i = 0; i < 3000; i++) lines.push(i === 1500 ? `marker_1500 = "${'wide '.repeat(60)}"  # here` : `value_${i} = ${i} + len("text")  # line ${i}`);
    const longScript = lines.join('\n');
    await setScript(page, longScript);
    const drawnLines = await page.evaluate(() => document.querySelector('.python-code-wrap .python-colours-text').textContent.split('\n').length);
    assert.ok(drawnLines > 20 && drawnLines < 400, `only the lines in view are drawn (${drawnLines} of 3000)`);
    near(await offsetOf(page, '.python-code', '# line 3'), 'the top of a long script');
    await code.evaluate(area => { area.scrollTop = area.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('.python-code-wrap .python-colours-text').textContent.includes('value_2999'));
    near(await offsetOf(page, '.python-code', '# line 2999'), 'its last line');
    await code.evaluate(area => { area.scrollTop = 1500 * parseFloat(getComputedStyle(area).lineHeight); });
    await page.waitForFunction(() => document.querySelector('.python-code-wrap .python-colours-text').textContent.includes('marker_1500'));
    const middle = await offsetOf(page, '.python-code', '# line 1502');
    near(middle, 'the middle of the script');
    assert.ok(middle.visible, 'and it is in view');
    assert.ok(!(await layerText(page, '.python-code')).includes('value_10 ='), 'the lines scrolled away are no longer on the page');
    await code.evaluate(area => { area.scrollLeft = 900; });
    // The layer follows a scroll when the browser reports it: the next frame.
    const followed = () => page.waitForFunction(() => {
        const area = document.querySelector('.python-code');
        const [x] = new DOMMatrix(getComputedStyle(area.parentElement.querySelector('.python-colours-text')).transform).transformPoint({ x: 0, y: 0 }).x === -area.scrollLeft ? [true] : [false];
        return x;
    });
    await followed();
    assert.ok(await code.evaluate(area => area.scrollLeft) > 0);
    near(await offsetOf(page, '.python-code', '# here'), 'a long line, scrolled sideways');
    await code.evaluate(area => { area.scrollLeft = 0; area.scrollTop = 0; });
    await followed();
    await page.waitForFunction(() => document.querySelector('.python-code-wrap .python-colours-text').textContent.includes('value_0 ='));
    near(await offsetOf(page, '.python-code', '# line 0'), 'back at the top');
    // A string opened far above colours what is in view.
    await setScript(page, `x = """\n${'inside\n'.repeat(2000)}"""\ny = 1`);
    await code.evaluate(area => { area.scrollTop = 1000 * parseFloat(getComputedStyle(area).lineHeight); });
    await page.waitForFunction(() => !document.querySelector('.python-code-wrap .python-colours-text').textContent.includes('x = '));
    assert.deepEqual([...new Set((await coloured(page, '.python-code')).map(piece => piece.split(':')[0]))], ['string'], 'the middle of a long string is a string');
    // Typing in a long script does not hold the page.
    await setScript(page, longScript);
    await code.click();
    await page.keyboard.press('Control+End');
    const typing = await page.evaluate(async () => {
        const area = document.querySelector('.python-code');
        let worst = 0;
        for (let i = 0; i < 20; i++) {
            const started = performance.now();
            area.setRangeText('x', area.value.length, area.value.length, 'end');
            area.dispatchEvent(new Event('input', { bubbles: true }));
            worst = Math.max(worst, performance.now() - started);
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return worst;
    });
    assert.ok(typing < 250, `a key in a 3,000-line script takes ${typing.toFixed(0)} ms`);
    await setScript(page, script);

    // The console: the line being typed, and the code that was run.
    await input.click();
    await page.keyboard.type('for i in range(2):');
    assert.deepEqual(await coloured(page, '.python-input'), ['keyword:for', 'keyword:in', 'builtin:range', 'number:2']);
    near(await offsetOf(page, '.python-input', 'range'), 'the console\'s input');
    await page.keyboard.press('Enter');
    await page.keyboard.type('print("hi", i)  # twice');
    near(await offsetOf(page, '.python-input', '# twice'), 'its second line');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await consoleHas(page, 'hi 1');
    await idle(page);
    assert.equal(await inputValue(page), '');
    assert.deepEqual(await coloured(page, '.python-input'), [], 'an empty input has no colours left');
    const echo = await page.evaluate(() => {
        const node = [...document.querySelectorAll('.python-out-echo')].pop();
        return { text: node.textContent, pieces: [...node.querySelectorAll('span')].map(span => `${span.className.replace('py-', '')}:${span.textContent}`) };
    });
    assert.equal(echo.text, '>>> for i in range(2):\n...     print("hi", i)  # twice\n', 'the code as it was typed, with its prompts');
    assert.deepEqual(echo.pieces, ['prompt:>>> ', 'keyword:for', 'keyword:in', 'builtin:range', 'number:2', 'prompt:... ', 'builtin:print', 'string:"hi"', 'comment:# twice']);
    // ↑ brings the code back, coloured.
    await page.keyboard.press('ArrowUp');
    assert.ok((await coloured(page, '.python-input')).includes('keyword:for'), 'what the history brings back is coloured');
    await clearInput(page);
    console.log('colours: the editor, the console, each letter over its own, only the lines in view, the theme');

    // ── 2. Keys ────────────────────────────────────────────────────────────
    await setScript(page, [
        'import pandas as pd',
        'df = pd.DataFrame({"motor speed": [1.0, 2.0], "motor torque": [3.0, 4.0], "t": [0, 1]})',
        'd = {"alpha": 1, "beta": {"inner": 2}, 7: "not text"}',
    ].join('\n'));
    await code.click();
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.python-vars-table tbody tr[data-name="df"]', { timeout: 180000 });
    await idle(page);
    await page.evaluate(() => window.app._pythonLoadFile([...window.app.plotManager.files.keys()][0], ['wave', 'motor speed'], 'numpy'));
    await page.waitForSelector('.python-vars-table tbody tr[data-name="sig"]', { timeout: 60000 });
    await idle(page);

    await input.click();
    await page.keyboard.type('df["');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    assert.deepEqual(await completionItems(page), ['motor speed', 'motor torque', 't'], 'the columns, by their names, in the table\'s order');
    await page.keyboard.type('m');
    await page.waitForFunction(() => document.querySelectorAll('.python-complete-item').length === 2);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await inputValue(page), 'df["motor torque"]', 'the whole subscript is written, closed');
    // A name after the subscript.
    await page.keyboard.type('.me');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    const methods = await completionItems(page);
    assert.ok(methods.includes('mean') && methods.includes('median'), `the names of a column: ${methods}`);
    await page.keyboard.type('a');
    await page.waitForFunction(() => document.querySelectorAll('.python-complete-item').length === 1);
    await page.keyboard.press('Enter');
    assert.equal(await inputValue(page), 'df["motor torque"].mean');
    await page.keyboard.type('()');
    await page.keyboard.press('Enter');
    await consoleHas(page, '3.5');
    await idle(page);

    // One answer is written at once; what they all share is written first.
    await page.keyboard.type('x = df["t');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('.python-input').value === 'x = df["t"]');
    await clearInput(page);
    await page.keyboard.type("df['mo");
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('.python-input').value === "df['motor " && !document.querySelector('.python-complete').hidden);
    assert.deepEqual(await completionItems(page), ['motor speed', 'motor torque'], 'with the quote that was typed');
    await page.keyboard.press('Enter');
    assert.equal(await inputValue(page), "df['motor speed']");
    await clearInput(page);

    // The loaded signals, a dict, a dict in a dict.
    await page.keyboard.type('sig["w');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('.python-input').value === 'sig["wave"]');
    await clearInput(page);
    await page.keyboard.type('d["');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    assert.deepEqual(await completionItems(page), ['alpha', 'beta'], 'the text keys of a dict');
    await page.keyboard.press('Escape');
    await clearInput(page);
    await page.keyboard.type('d["beta"]["');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('.python-input').value === 'd["beta"]["inner"]');
    await clearInput(page);
    // The quote and the bracket already there are replaced, not doubled.
    await page.keyboard.type('d["al"] + 1');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.querySelector('.python-input').value === 'd["alpha"] + 1');
    await clearInput(page);
    // Nothing to offer is nothing written.
    await page.keyboard.type('d["zz');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(300);
    assert.equal(await inputValue(page), 'd["zz');
    assert.equal(await completionItems(page), null);
    await clearInput(page);

    // The editor, with Ctrl+Space.
    await setScript(page, 'y = sig["');
    await code.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Space');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    assert.deepEqual(await completionItems(page), ['wave', 'motor speed'], 'the signals, in the order the app loaded them');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await code.inputValue(), 'y = sig["motor speed"]');
    assert.ok((await coloured(page, '.python-code')).includes('string:"motor speed"'), 'and what a completion wrote is coloured');
    // A dot typed after a name opens the list by itself, in the editor and
    // in the console, and the list follows what is typed after it.
    await setScript(page, 'y = df');
    await code.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('.');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    const names = await completionItems(page);
    assert.ok(names.includes('mean') && names.includes('columns'), `the names of a table, after the dot: ${names.slice(0, 8)}`);
    assert.equal(await code.inputValue(), 'y = df.', 'the list writes nothing by itself');
    await page.keyboard.type('mea');
    await page.waitForFunction(() => document.querySelectorAll('.python-complete-item').length === 1);
    await page.keyboard.press('Enter');
    assert.equal(await code.inputValue(), 'y = df.mean');
    // Typed in one go, faster than Python answers for the dot alone.
    await setScript(page, '');
    await code.click();
    await page.keyboard.type('df.medi');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    assert.deepEqual(await completionItems(page), ['median'], 'the list is of what was typed last');
    await page.keyboard.press('Escape');
    // Not in a comment, a string or a number.
    for (const text of ['# see df.', 'f = "df.', 'x = 3.']) {
        await setScript(page, '');
        await code.click();
        await page.keyboard.type(text);
        await page.waitForTimeout(400);
        assert.equal(await completionItems(page), null, `no list after ${text}`);
    }
    await input.click();
    await page.keyboard.type('d.');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden);
    assert.ok((await completionItems(page)).includes('keys'), 'and in the console');
    await page.keyboard.press('Escape');
    await clearInput(page);
    // A name that is whole keeps its Enter, with longer names still listed.
    await page.keyboard.type('import numpy as np');
    await page.keyboard.press('Enter');
    await idle(page);
    await setScript(page, '');
    await code.click();
    await page.keyboard.type('x = np.pi');
    await page.waitForFunction(() => !document.querySelector('.python-complete').hidden
        && document.querySelector('.python-complete-item')?.textContent === 'pi');
    assert.ok((await completionItems(page)).includes('piecewise'), 'np.piecewise is listed under np.pi');
    await page.keyboard.press('Enter');
    assert.equal(await code.inputValue(), 'x = np.pi\n', 'Enter goes to a new line');
    assert.equal(await completionItems(page), null);
    console.log('keys: the columns of a table, the loaded signals, a dict; a name after a subscript; a dot opens the list');

    // ── 2b. Help ───────────────────────────────────────────────────────────
    const helpShown = () => page.evaluate(() => {
        const box = document.querySelector('.python-help');
        if (!box || box.hidden) return null;
        const text = selector => { const node = box.querySelector(selector); return node && !node.hidden ? node.textContent : null; };
        return { name: text('.python-help-name'), kind: text('.python-help-kind'), signature: text('.python-help-signature'), value: text('.python-help-value'), note: text('.python-help-note'), doc: text('.python-help-doc') };
    });
    const signatureShown = () => page.evaluate(() => {
        const hint = document.querySelector('.python-signature');
        return hint && !hint.hidden ? { text: hint.querySelector('.python-signature-line').textContent, active: hint.querySelector('.python-signature-active')?.textContent ?? null } : null;
    });
    // Where on the screen a character of the editor is.
    const charPoint = (index) => code.evaluate((area, at) => {
        const style = getComputedStyle(area);
        const before = area.value.slice(0, at);
        const line = before.split('\n').length - 1;
        const column = at - (before.lastIndexOf('\n') + 1);
        const width = window.app._pythonPanel.charWidth || 7.8;
        const rect = area.getBoundingClientRect();
        return {
            x: rect.left + parseFloat(style.paddingLeft) + (column + 0.5) * width - area.scrollLeft,
            y: rect.top + parseFloat(style.paddingTop) + (line + 0.5) * parseFloat(style.lineHeight) - area.scrollTop,
        };
    }, index);

    // The signature, while the arguments are typed: the argument in bold.
    await setScript(page, 'y = np.linspace');
    await code.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('(0, ');
    await page.waitForFunction(() => !document.querySelector('.python-signature')?.hidden);
    let hint = await signatureShown();
    assert.match(hint.text, /^linspace\(start, stop, num=50, endpoint=True/);
    assert.equal(hint.active, 'stop', 'the second argument');
    await page.keyboard.type('1, endpoint=');
    await page.waitForFunction(() => document.querySelector('.python-signature-active')?.textContent === 'endpoint=True');
    await page.keyboard.type('False');
    await page.keyboard.press('ArrowLeft');
    assert.equal((await signatureShown()).active, 'endpoint=True', 'and it follows the caret');
    await page.keyboard.press('End');
    await page.keyboard.type(')');
    await page.waitForFunction(() => document.querySelector('.python-signature').hidden);
    assert.equal(await code.inputValue(), 'y = np.linspace(0, 1, endpoint=False)', 'the signature writes nothing');
    // Ctrl+I on a name: its help.
    await code.evaluate(area => area.setSelectionRange(9, 9));
    await page.keyboard.press('Control+i');
    await page.waitForFunction(() => !document.querySelector('.python-help')?.hidden && document.querySelector('.python-help-doc')?.textContent);
    let help = await helpShown();
    assert.equal(help.name, 'np.linspace');
    assert.equal(help.kind, 'function');
    assert.match(help.signature, /^linspace\(start, stop, num=50/);
    assert.match(help.doc, /Return evenly spaced numbers over a specified interval/);
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'python-code', 'the caret stays in the editor');
    await page.keyboard.press('Escape');
    assert.equal(await helpShown(), null, 'Escape closes it');
    // The Help button: the name at the cursor.
    await code.evaluate(area => area.setSelectionRange(5, 5));
    await page.click('.python-btn-help');
    await page.waitForFunction(() => document.querySelector('.python-help-name')?.textContent === 'np');
    help = await helpShown();
    assert.equal(help.kind, 'module', 'on np: the module');
    await page.click('.python-btn-help');
    assert.equal(await helpShown(), null, 'pressed again, it closes');
    // A right-click on a name: the menu, the help first.
    let point = await charPoint(10);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.waitForSelector('.python-menu:not([hidden])');
    assert.deepEqual(await page.locator('.python-menu-item').allInnerTexts(), ['Help on np.linspace', 'Cut', 'Copy', 'Paste', 'Select all']);
    assert.equal(await page.locator('.python-menu-cut').isDisabled(), true, 'nothing selected to cut');
    await page.click('.python-menu-help');
    await page.waitForFunction(() => document.querySelector('.python-help-name')?.textContent === 'np.linspace');
    await page.keyboard.press('Escape');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.waitForSelector('.python-menu:not([hidden])');
    await page.click('.python-menu-select-all');
    assert.deepEqual(await code.evaluate(area => [area.selectionStart, area.selectionEnd]), [0, 'y = np.linspace(0, 1, endpoint=False)'.length], 'its editing works');
    // Off a name (past the end of the line), the browser keeps its own menu.
    point = await charPoint(36);
    await page.mouse.click(point.x + 200, point.y, { button: 'right' });
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.python-menu').isHidden(), true);
    await page.keyboard.press('Escape');
    // A name Python does not know yet says what to do.
    await setScript(page, 'w = scipy.signal');
    await code.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+i');
    await page.waitForFunction(() => /scipy\.signal/.test(document.querySelector('.python-help-note')?.textContent || ''));
    assert.match((await helpShown()).note, /^Python does not know scipy\.signal yet: run the line that imports or defines it/);
    await page.keyboard.press('Escape');
    // In the console, `name?` writes the help there; a value says what it is.
    await input.click();
    await page.keyboard.type('level = 3.5');
    await page.keyboard.press('Enter');
    await idle(page);
    await page.keyboard.type('level?');
    await page.keyboard.press('Enter');
    await consoleHas(page, 'level — float');
    await page.keyboard.type('np.linspace?');
    await page.keyboard.press('Enter');
    await consoleHas(page, 'Return evenly spaced numbers over a specified interval');
    const helpOut = await page.locator('.python-out-help').last().innerText();
    assert.match(helpOut, /^np\.linspace — function\nlinspace\(start, stop, num=50/);
    assert.equal(await inputValue(page), '');
    // Ctrl+I in the console, on what is typed.
    await page.keyboard.type('np.sin');
    await page.keyboard.press('Control+i');
    await page.waitForFunction(() => document.querySelector('.python-help-name')?.textContent === 'np.sin');
    assert.match((await helpShown()).signature, /^sin\(x, \/, out=None/, 'a ufunc: its signature from its documentation');
    await page.keyboard.press('Escape');
    assert.equal(await inputValue(page), 'np.sin', 'Escape closed the help, not the line');
    await clearInput(page);
    console.log('help: the signature while typing; Ctrl+I, the Help button and a right-click; name? in the console');

    // ── 3. Figures ─────────────────────────────────────────────────────────
    await page.click('.python-btn-clear');
    await setScript(page, [
        'import matplotlib.pyplot as plt',
        'plt.plot([0, 1, 2], [0, 1, 4], label="curve")',
        'plt.title("A figure")',
        'plt.legend()',
    ].join('\n'));
    await code.click();
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.python-figure img', { timeout: 180000 });
    await idle(page);
    const menuItems = () => page.evaluate(() => {
        const menu = document.querySelector('.python-figure-menu');
        return menu.hidden ? null : [...menu.querySelectorAll('button')].map(button => button.textContent);
    });
    // The menu of a figure. Scrolling the console closes the menu, so the
    // figure is brought into view before the click, not by it.
    const openMenu = async imageIndex => {
        const image = page.locator('.python-figure img').nth(imageIndex);
        await image.scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await image.click();
        await page.waitForSelector('.python-figure-menu:not([hidden])');
    };
    const save = async (imageIndex, format) => {
        await openMenu(imageIndex);
        const download = page.waitForEvent('download', { timeout: 60000 });
        await page.click(`.python-figure-menu button[data-format="${format}"]`);
        const file = await download;
        return { name: file.suggestedFilename(), bytes: await fs.readFile(await file.path()) };
    };
    assert.equal(await menuItems(), null);
    assert.equal(await page.locator('.python-figure img').getAttribute('title'), 'Click to save the figure: PNG, SVG or PDF');
    await openMenu(0);
    assert.deepEqual(await menuItems(), ['PNG — the image', 'SVG — a drawing, sharp at any size', 'PDF — a drawing, sharp at any size']);
    assert.equal(await page.locator('.python-figure-menu-title').innerText(), 'Save figure 1 as');
    const menuBox = await page.locator('.python-figure-menu').boundingBox();
    assert.ok(menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= 1400 && menuBox.y + menuBox.height <= 880, 'the menu is inside the window');
    // Escape closes it and the figure has the focus again; so does a click elsewhere.
    await page.keyboard.press('Escape');
    assert.equal(await menuItems(), null);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IMG');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.python-figure-menu:not([hidden])');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.format), 'png', 'from the keyboard too');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.format), 'svg');
    await page.locator('.python-toolbar .python-title').click();
    assert.equal(await menuItems(), null, 'a click elsewhere closes it');

    const png = await save(0, 'png');
    assert.equal(png.name, 'figure-1.png');
    assert.equal(png.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const svg = await save(0, 'svg');
    assert.equal(svg.name, 'figure-1.svg');
    const svgText = svg.bytes.toString('utf8');
    assert.ok(svgText.includes('<svg') && svgText.trimEnd().endsWith('</svg>'), 'a whole SVG');
    assert.ok(svgText.includes('<path'), 'a drawing, not an image');
    assert.ok(!svgText.includes('<image'), 'with no picture inside');
    const pdf = await save(0, 'pdf');
    assert.equal(pdf.name, 'figure-1.pdf');
    assert.equal(pdf.bytes.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(pdf.bytes.subarray(-1024).toString('latin1').includes('%%EOF'), 'a whole PDF');
    assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'ready');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.python-vars-table tbody tr')].map(row => row.dataset.name).filter(name => name.startsWith('_'))), [],
        'what keeps the figures is not among the variables');

    // While Python runs, the drawing waits for it, and the console says so.
    await input.click();
    await page.keyboard.type('import time; time.sleep(2.5)');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.app._pythonEngine().state === 'running');
    const waited = await save(0, 'svg');
    assert.equal(waited.name, 'figure-1.svg');
    assert.match(await consoleText(page), /Figure 1 will be saved as SVG when Python finishes what it is running\./);
    await idle(page);

    // Python keeps the last twelve: the thirteenth before them is only a PNG.
    await setScript(page, [
        'import matplotlib.pyplot as plt',
        'for i in range(12):',
        '    plt.figure(figsize=(2, 1.5))',
        '    plt.plot([0, i])',
    ].join('\n'));
    await code.click();
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => document.querySelectorAll('.python-figure img').length === 13, null, { timeout: 180000 });
    await idle(page);
    const last = await save(12, 'svg');
    assert.equal(last.name, 'figure-13.svg');
    assert.ok(last.bytes.toString('utf8').includes('<svg'));
    await openMenu(0);
    await page.click('.python-figure-menu button[data-format="svg"]');
    await consoleHas(page, 'Figure 1 can no longer be saved as SVG, only as PNG');
    assert.equal((await save(0, 'png')).name, 'figure-1.png', 'the image the console has is still saved');

    // A Python that was stopped took its figures with it: the console still
    // shows them, as the images they are.
    await setScript(page, 'import time\ntime.sleep(600)');
    await code.click();
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => window.app._pythonEngine().state === 'running');
    await page.click('.python-btn-stop');
    await page.waitForFunction(() => window.app._pythonEngine().state === 'off');
    await page.evaluate(() => window.app._pythonStart());
    await idle(page);
    await openMenu(12);
    await page.click('.python-figure-menu button[data-format="pdf"]');
    await consoleHas(page, 'Figure 13 can no longer be saved as PDF, only as PNG');
    assert.equal((await save(12, 'png')).name, 'figure-13.png');
    // And a new figure of the new Python is its own, not an old one's.
    await setScript(page, 'import matplotlib.pyplot as plt\nplt.plot([5, 6, 7])\nplt.title("after the restart")');
    await code.click();
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => document.querySelectorAll('.python-figure img').length === 14, null, { timeout: 180000 });
    await idle(page);
    const fresh = await save(13, 'svg');
    assert.equal(fresh.name, 'figure-14.svg');
    await openMenu(0);
    await page.click('.python-figure-menu button[data-format="svg"]');
    await page.waitForFunction(() => document.querySelector('.python-console-out').innerText.split('Figure 1 can no longer be saved as SVG').length === 3);

    // In another language.
    await page.evaluate(() => window.app.setLanguage('es'));
    await openMenu(13);
    assert.deepEqual(await menuItems(), ['PNG — la imagen', 'SVG — un dibujo, nítido a cualquier tamaño', 'PDF — un dibujo, nítido a cualquier tamaño']);
    assert.equal(await page.locator('.python-figure-menu-title').innerText(), 'Guardar la figura 14 como');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.app.setLanguage('en'));
    // Restart starts the console again too: no figure of the old Python is left.
    await page.click('.python-btn-restart');
    await idle(page);
    await consoleHas(page, 'ready in');
    assert.equal(await page.locator('.python-figure img').count(), 0, 'Restart clears the console');
    assert.equal(await page.locator('.python-figure-menu').isHidden(), true);
    console.log('figures: PNG, SVG and PDF from a click; the last twelve; none after a stop; Restart clears them');

    // ── 4. Tabs ─────────────────────────────────────────────────────────
    // Several scripts open at once, one tab each; the one shown is the one
    // Run, Run selection, Save and the keys act on.
    const shown = '.python-code-wrap:not([hidden]) > .python-code';
    const tabs = () => page.evaluate(() => window.app._pythonTabs().map(tab => `${tab.name}${tab.active ? '*' : ''}${tab.dirty ? ' ●' : ''}`));
    const tabNode = name => page.locator('.python-tab', { has: page.locator('.python-tab-label', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
    const shownText = () => page.locator(shown).inputValue();
    const marks = () => page.evaluate(() => [...document.querySelectorAll('.python-tab')].map(node => {
        const mark = node.querySelector('.python-tab-dirty');
        return `${node.querySelector('.python-tab-label').textContent}:${getComputedStyle(mark).display !== 'none'}`;
    }));
    const firstScript = await shownText();
    assert.deepEqual(await tabs(), ['script.py* ●'], 'one tab, its script never saved');
    assert.deepEqual(await marks(), ['script.py:true'], 'and its tab says so');

    // + opens an empty script, with a name no other tab has, and the caret in it.
    await page.click('.python-tab-add');
    assert.deepEqual(await tabs(), ['script.py ●', 'script 2.py*']);
    assert.equal(await shownText(), '');
    assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), shown), true, 'the caret is in the new script');
    await page.keyboard.type('a = 1\nprint("first tab", a)');
    assert.deepEqual(await tabs(), ['script.py ●', 'script 2.py* ●'], 'typed in: unsaved');
    assert.equal(await page.locator('.python-gutter').evaluate(node => node.textContent.trim().split('\n').length), 2, 'the gutter counts the lines of the script shown');
    await page.keyboard.press('Control+Enter');
    await consoleHas(page, 'first tab 1');
    await idle(page);
    assert.ok((await consoleText(page)).includes('script 2.py'), 'the run says which script ran');

    // Each tab keeps its text, its caret and its undo.
    await page.locator(shown).evaluate(area => area.setSelectionRange(3, 3));
    await tabNode('script.py').click();
    assert.equal(await shownText(), firstScript, 'the first script is back');
    assert.equal(await page.locator('.python-gutter').evaluate(node => node.textContent.trim().split('\n').length), firstScript.split('\n').length);
    await setScript(page, 'b = 2\nprint("second tab", b)');
    await page.click('.python-btn-run');
    await consoleHas(page, 'second tab 2');
    await idle(page);
    await tabNode('script 2.py').click();
    assert.equal(await shownText(), 'a = 1\nprint("first tab", a)');
    assert.equal(await page.locator(shown).evaluate(area => area.selectionStart), 3, 'where the caret was');
    await page.keyboard.type('X');
    assert.equal(await shownText(), 'a =X 1\nprint("first tab", a)');
    await tabNode('script.py').click();
    await tabNode('script 2.py').click();
    await page.keyboard.press('Control+z');
    assert.equal(await shownText(), 'a = 1\nprint("first tab", a)', 'Ctrl+Z undoes what was typed in this tab');
    // Shift+Enter runs the line under the caret of the script shown.
    await page.locator(shown).evaluate(area => {
        area.value = 'a = 1\nprint("first tab", a)';
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.setSelectionRange(area.value.length, area.value.length);
    });
    await page.locator(shown).focus();
    await page.keyboard.press('Shift+Enter');
    await consoleHas(page, 'script 2.py, line 2');
    await idle(page);
    // Undo stayed in its tab: the first script is as it was set.
    await tabNode('script.py').click();
    assert.equal(await shownText(), 'b = 2\nprint("second tab", b)');

    // Ctrl+S saves the script shown, under its tab's name: no unsaved mark
    // until it changes again — and none once the change is undone.
    let download = page.waitForEvent('download', { timeout: 60000 });
    await page.locator(shown).focus();
    await page.keyboard.press('Control+s');
    let saved = await download;
    assert.equal(saved.suggestedFilename(), 'script.py');
    assert.equal(await fs.readFile(await saved.path(), 'utf8'), 'b = 2\nprint("second tab", b)\n');
    assert.deepEqual(await tabs(), ['script.py*', 'script 2.py ●']);
    assert.deepEqual(await marks(), ['script.py:false', 'script 2.py:true']);
    await page.keyboard.press('End');
    await page.keyboard.type('  # more');
    assert.deepEqual(await tabs(), ['script.py* ●', 'script 2.py ●']);
    // Ctrl+Z, as often as the browser needs for what was typed.
    for (let n = 0; n < 10 && await shownText() !== 'b = 2\nprint("second tab", b)'; n++) await page.keyboard.press('Control+z');
    assert.deepEqual(await tabs(), ['script.py*', 'script 2.py ●'], 'back to the saved text: nothing unsaved');

    // A tab not shown runs as Run would run it (the API the AI layer uses),
    // and stays not shown.
    const second = await page.evaluate(() => window.app._pythonTabs().find(tab => tab.name === 'script 2.py').id);
    assert.equal(await page.evaluate(id => window.app._pythonRunTab(id), second), true);
    await consoleHas(page, 'first tab 1');
    assert.deepEqual(await tabs(), ['script.py*', 'script 2.py ●']);
    // An assistant's script goes in a tab of its own, never in the user's.
    const assistant = await page.evaluate(() => window.app._pythonOpenTab({ name: 'assistant.py', text: 'c = 3\nprint("assistant", c)\n', activate: false }));
    assert.deepEqual(await tabs(), ['script.py*', 'script 2.py ●', 'assistant.py ●'], 'opened beside, not shown, unsaved');
    assert.equal(await page.evaluate(id => window.app._pythonTabIsDirty(id), assistant), true);
    assert.equal(await page.evaluate(id => window.app._pythonRunTab(id), assistant), true);
    await consoleHas(page, 'assistant 3');
    assert.equal(await page.evaluate(() => window.app._pythonRunTab('no-such-tab')), false);
    assert.equal(await shownText(), 'b = 2\nprint("second tab", b)', 'the user\'s script is untouched');
    const again = await page.evaluate(() => window.app._pythonOpenTab({ name: 'assistant.py', text: 'd = 4\n', activate: false }));
    assert.notEqual(again, assistant);
    assert.deepEqual((await tabs()).slice(2), ['assistant.py ●', 'assistant 2.py ●'], 'a name taken gets a number');
    assert.equal(await page.evaluate(id => window.app._pythonCloseTab(id, { force: true }), again), true);

    // Closing: a tab with nothing unsaved goes at once; one with unsaved
    // changes asks first.
    await tabNode('script.py').locator('.python-tab-close').click();
    assert.equal(await page.locator('.modal-dialog').count(), 0, 'nothing to ask: it was saved');
    assert.deepEqual(await tabs(), ['script 2.py* ●', 'assistant.py ●'], 'the next tab is shown');
    await tabNode('script 2.py').locator('.python-tab-close').click();
    await page.waitForSelector('.modal-dialog');
    assert.ok((await page.locator('.modal-message').innerText()).includes('“script 2.py” has unsaved changes'));
    await page.click('.modal-btn-cancel');
    await page.waitForSelector('.modal-dialog', { state: 'detached' });
    assert.deepEqual(await tabs(), ['script 2.py* ●', 'assistant.py ●'], 'Cancel keeps it');
    await tabNode('script 2.py').click({ button: 'middle' });
    await page.waitForSelector('.modal-dialog');
    assert.equal(await page.locator('.modal-btn-confirm').innerText(), 'Close without saving');
    await page.click('.modal-btn-confirm');
    await page.waitForSelector('.modal-dialog', { state: 'detached' });
    assert.deepEqual(await tabs(), ['assistant.py* ●']);
    // The last tab closed leaves an empty script.py: never an editor without one.
    await tabNode('assistant.py').locator('.python-tab-close').click();
    await page.click('.modal-btn-confirm');
    await page.waitForSelector('.modal-dialog', { state: 'detached' });
    assert.deepEqual(await tabs(), ['script.py*']);
    assert.equal(await shownText(), '');
    assert.equal(await page.locator('.python-code').count(), 1, 'the textareas of the tabs closed are gone');

    // Open: in a new tab — the empty script.py nobody wrote in takes it —, or
    // the tab of a file of that name, which takes the file's text.
    const openPy = async (name, text) => {
        await page.setInputFiles('#python-dock > input[type="file"]', { name, mimeType: 'text/x-python', buffer: Buffer.from(text) });
    };
    await openPy('filter.py', 'f = 5\r\nprint("filter", f)\r\n');
    await page.waitForFunction(() => window.app._pythonTabs()[0]?.name === 'filter.py');
    assert.deepEqual(await tabs(), ['filter.py*'], 'the empty tab took the file');
    assert.equal(await shownText(), 'f = 5\nprint("filter", f)\n');
    await openPy('other.py', 'o = 6\n');
    await page.waitForFunction(() => window.app._pythonTabs().length === 2);
    assert.deepEqual(await tabs(), ['filter.py', 'other.py*']);
    await openPy('filter.py', 'f = 5\nprint("filter", f)\n');
    await page.waitForFunction(() => window.app._pythonTabs()[0].active);
    assert.deepEqual(await tabs(), ['filter.py*', 'other.py'], 'already open: its tab is shown');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('# mine\n');
    await openPy('filter.py', 'f = 50\n');
    await page.waitForSelector('.modal-dialog');
    assert.ok((await page.locator('.modal-message').innerText()).includes('“filter.py” is already open, with unsaved changes'));
    await page.click('.modal-btn-cancel');
    await page.waitForSelector('.modal-dialog', { state: 'detached' });
    assert.equal(await shownText(), 'f = 5\nprint("filter", f)\n# mine\n', 'Cancel keeps the changes');
    await openPy('filter.py', 'f = 50\n');
    await page.waitForSelector('.modal-dialog');
    await page.click('.modal-btn-confirm');
    await page.waitForSelector('.modal-dialog', { state: 'detached' });
    assert.equal(await shownText(), 'f = 50\n');
    assert.deepEqual(await tabs(), ['filter.py*', 'other.py']);
    await page.locator(shown).focus();
    await page.keyboard.press('Control+z');
    assert.equal(await shownText(), 'f = 5\nprint("filter", f)\n# mine\n', 'Ctrl+Z brings the replaced text back');
    assert.deepEqual(await tabs(), ['filter.py* ●', 'other.py'], 'and that text is not the file');
    await setScript(page, 'f = 50\n');
    assert.deepEqual(await tabs(), ['filter.py*', 'other.py'], 'the file\'s text again: nothing unsaved');
    // Without unsaved changes it is the file again, without asking.
    await tabNode('other.py').click();
    await openPy('other.py', 'o = 60\n');
    await page.waitForFunction(sel => document.querySelector(sel)?.value === 'o = 60\n', shown);
    assert.equal(await page.locator('.modal-dialog').count(), 0);
    assert.deepEqual(await tabs(), ['filter.py', 'other.py*']);

    // In another language.
    await page.evaluate(() => window.app.setLanguage('es'));
    assert.equal(await tabNode('other.py').locator('.python-tab-close').getAttribute('aria-label'), 'Cerrar other.py');
    assert.equal(await page.locator('.python-tab-add').getAttribute('title'), 'Script nuevo');
    await page.evaluate(() => window.app.setLanguage('en'));
    console.log('tabs: new, run each, run one not shown, caret and undo per tab, save, close with and without unsaved changes, open (new, already open, replace)');

    // ── 5. The value of a run, and sections ───────────────────────────────
    // Run shows the value of the script's last line, as the console does: no
    // print. `# %%` cuts the script in sections; Run section (its button, and
    // Ctrl+Shift+Enter) runs the one the caret is in, and the editor draws a
    // rule over each mark and a band behind that section.
    // What the console writes from now on: earlier runs may hold the same digits.
    let mark = 0;
    const markConsole = async () => { mark = (await consoleText(page)).length; };
    const consoleAdds = (text, timeout = 120000) => page.waitForFunction(
        ([wanted, from]) => document.querySelector('.python-console-out')?.innerText.slice(from).includes(wanted), [text, mark], { timeout });
    await page.click('.python-tab-add');
    await markConsole();
    await page.keyboard.type('25+25+25.25*9');
    await page.keyboard.press('Control+Enter');
    await consoleAdds('277.25');
    await idle(page);
    const sectionsScript = 'x = 2\n# %% Double\ny = x * 2\ny + 1000\n# %%\nz = 3\nz * 100';
    await setScript(page, sectionsScript);
    const area = page.locator(shown);
    const layerOf = () => page.locator('.python-code-wrap:not([hidden]) .python-sections');
    const band = () => layerOf().locator('.python-section-band').evaluate(node => ({
        hidden: node.hidden, top: parseFloat(node.style.top), height: parseFloat(node.style.height),
    }));
    const lineHeight = await area.evaluate(node => parseFloat(getComputedStyle(node).lineHeight));
    const padTop = await area.evaluate(node => parseFloat(getComputedStyle(node).paddingTop));
    // A rule over each mark that is not on the first line: lines 2 and 5.
    const ruleTops = await layerOf().locator('.python-section-rule').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.top)));
    assert.deepEqual(ruleTops, [padTop + lineHeight, padTop + 4 * lineHeight], 'a rule over each # %%');
    // The text above the first mark is a section too: the caret on line 1.
    await area.evaluate(node => { node.focus(); node.setSelectionRange(0, 0); });
    await area.dispatchEvent('mouseup');
    assert.deepEqual(await band(), { hidden: false, top: padTop, height: lineHeight }, 'the band covers line 1 alone');
    await markConsole();
    await page.keyboard.press('Control+Shift+Enter');
    await consoleAdds('line 1');
    await idle(page);
    // The caret in "Double" (line 3): the band covers lines 2–4.
    await area.evaluate(node => { node.focus(); node.setSelectionRange(14, 14); });
    await area.dispatchEvent('mouseup');
    assert.deepEqual(await band(), { hidden: false, top: padTop + lineHeight, height: 3 * lineHeight }, 'the band covers the section the caret is in');
    await markConsole();
    await page.click('.python-btn-run-section');
    await consoleAdds('“Double” (lines 2–4)');
    await consoleAdds('1004');
    await idle(page);
    assert.ok(!(await consoleText(page)).slice(mark).includes('300'), 'only that section ran');
    // Ctrl+Shift+Enter in the last section; the band follows the caret.
    await area.focus();
    await page.keyboard.press('Control+End');
    assert.deepEqual(await band(), { hidden: false, top: padTop + 4 * lineHeight, height: 3 * lineHeight });
    await markConsole();
    await page.keyboard.press('Control+Shift+Enter');
    await consoleAdds('lines 5–7');
    await consoleAdds('300');
    await idle(page);
    assert.equal(await area.inputValue(), sectionsScript, 'the keys left the script as it was');
    // A traceback counts the editor's lines.
    await setScript(page, 'a = 1\n# %%\nb = 2\nundefined_name');
    await area.evaluate(node => { node.focus(); node.setSelectionRange(node.value.length, node.value.length); });
    await markConsole();
    await page.keyboard.press('Control+Shift+Enter');
    await consoleAdds('line 4');
    await idle(page);
    // Without a mark: no rule, no band, and Run section runs the whole script.
    await setScript(page, 'w = 4\nw * 11');
    assert.equal(await layerOf().locator('.python-section-rule').count(), 0);
    assert.equal((await band()).hidden, true, 'no band without a section');
    await markConsole();
    await page.click('.python-btn-run-section');
    await consoleAdds('44');
    await idle(page);
    // An expression alone on its line shows its value where it runs, also
    // when it is not the last line: Run, Run section and Run selection.
    const owner = '25+25+25.25*9\n# %%\nprint(1)\n\n# %%\nprint(2)';
    const newText = async () => (await consoleText(page)).slice(mark);
    await setScript(page, owner);
    await markConsole();
    await page.click('.python-btn-run');
    await consoleAdds('\n2\n');
    await idle(page);
    assert.match(await newText(), /277\.25\n+1\n+2\n/, 'Run: the value of line 1, then what is printed');
    // Line 1 is the section above the first mark: its value alone.
    await area.evaluate(node => { node.focus(); node.setSelectionRange(0, 0); });
    await markConsole();
    await page.keyboard.press('Control+Shift+Enter');
    await consoleAdds('277.25\n');
    await idle(page);
    assert.match(await newText(), /line 1\n+277\.25\n+$/, 'Run section: the section of line 1');
    await area.evaluate(node => { node.focus(); node.setSelectionRange(0, 21); });
    await markConsole();
    await page.click('.python-btn-run-selection');
    await consoleAdds('\n1\n');
    await idle(page);
    assert.match(await newText(), /lines 1–3\n+277\.25\n+1\n/, 'Run selection');
    // What matplotlib returns while a figure is drawn is not shown; a ";" hides a value.
    await setScript(page, 'import matplotlib.pyplot as plt\nplt.plot([1, 2])\nplt.xlabel("t")\n6 * 7;\nplt.close("all")\n5 + 5');
    await markConsole();
    await page.click('.python-btn-run');
    await consoleAdds('\n10\n');
    await idle(page);
    assert.doesNotMatch(await newText(), /Line2D|Text\(|42/, 'no artists, nothing a ; hides');

    // Lines, as in VS Code: Alt+↓/↑ moves them, Shift+Alt+↓/↑ copies them; Ctrl+Z undoes.
    await setScript(page, 'one\ntwo\nthree');
    await area.evaluate(node => { node.focus(); node.setSelectionRange(1, 1); });
    await page.keyboard.press('Alt+ArrowDown');
    assert.equal(await area.inputValue(), 'two\none\nthree');
    assert.equal(await area.evaluate(node => node.selectionStart), 5, 'the caret goes with its line');
    await page.keyboard.press('Alt+ArrowDown');
    assert.equal(await area.inputValue(), 'two\nthree\none');
    await page.keyboard.press('Alt+ArrowUp');
    assert.equal(await area.inputValue(), 'two\none\nthree');
    await page.keyboard.press('Shift+Alt+ArrowDown');
    assert.equal(await area.inputValue(), 'two\none\none\nthree');
    assert.equal(await area.evaluate(node => node.selectionStart), 9, 'the caret on the copy');
    await page.keyboard.press('Control+z');
    assert.equal(await area.inputValue(), 'two\none\nthree', 'Ctrl+Z takes the copy away');
    await area.evaluate(node => node.setSelectionRange(0, 7));
    await page.keyboard.press('Alt+ArrowDown');
    assert.equal(await area.inputValue(), 'three\ntwo\none', 'the lines of a selection move together');
    assert.deepEqual(await area.evaluate(node => [node.selectionStart, node.selectionEnd]), [6, 13]);
    await page.keyboard.press('Shift+Alt+ArrowUp');
    assert.equal(await area.inputValue(), 'three\ntwo\none\ntwo\none');

    await page.evaluate(() => window.app._pythonCloseTab(window.app._pythonActiveTab().id, { force: true }));
    assert.deepEqual(await tabs(), ['filter.py', 'other.py*']);
    console.log('run: the value of every expression alone on its line; sections: rules, the band, Run section by button and keys; lines moved and copied');

    // ── 6. The size of the text ────────────────────────────────────────
    // A− and A+ (and Ctrl+− / Ctrl++ / Ctrl+0 in the panel) change the
    // panel's code text — editor, gutter, console, variables, completion,
    // help — and nothing else; the colours stay over their letters.
    const fontOf = sel => page.evaluate(selector => {
        const node = document.querySelector(selector);
        return node ? parseFloat(getComputedStyle(node).fontSize) : null;
    }, sel);
    const sizes = () => Promise.all([shown, '.python-gutter', '.python-console-out', '.python-vars-table', '.python-complete', '.python-help', '.python-signature', '.python-btn-run'].map(fontOf));
    await page.click('.python-tab-add');
    const before = await sizes();
    assert.deepEqual(before.slice(0, 3), [13, 13, 13], 'the code at 13 px: 100%');
    assert.equal(await page.locator('.python-text-reset').innerText(), '100%');
    await page.click('.python-text-larger');
    await page.click('.python-text-larger');
    assert.equal(await page.locator('.python-text-reset').innerText(), '115%');
    const larger = await sizes();
    assert.deepEqual(larger.slice(0, 3), [15, 15, 15]);
    for (const index of [3, 4, 5, 6]) {
        if (before[index] !== null) assert.ok(larger[index] > before[index], `the ${index}th text grows too`);
    }
    assert.equal(larger[7], before[7], 'the toolbar does not change');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.textSize')), '15', 'kept for the next visit');
    await setScript(page, 'alpha = 1\n# %% two\nbeta = alpha + 42');
    near(await offsetOf(page, shown, '42'), 'at 115%');
    const rule = await page.locator('.python-code-wrap:not([hidden]) .python-section-rule').evaluate(node => parseFloat(node.style.top));
    assert.equal(rule, await page.locator(shown).evaluate(node => parseFloat(getComputedStyle(node).paddingTop) + parseFloat(getComputedStyle(node).lineHeight)), 'the rule of a section on its line');
    // The keys, inside the panel only.
    await page.locator(shown).focus();
    for (let step = 0; step < 3; step++) await page.keyboard.press('Control+-');
    assert.equal(await page.locator('.python-text-reset').innerText(), '92%');
    assert.equal(await fontOf(shown), 12);
    near(await offsetOf(page, shown, '42'), 'at 92%');
    await page.keyboard.press('Control+=');
    assert.equal(await fontOf(shown), 13);
    await page.keyboard.press('Control+-');
    await page.keyboard.press('Control+0');
    assert.equal(await fontOf(shown), 13, 'Ctrl+0: 100%');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.textSize')), null, '100% is not kept');
    for (let step = 0; step < 20; step++) await page.keyboard.press('Control+-');
    assert.equal(await fontOf(shown), 10, 'no smaller than 10 px');
    assert.equal(await page.locator('.python-text-smaller').isDisabled(), true);
    await page.click('.python-text-reset');
    assert.equal(await fontOf(shown), 13, 'a click on the size: 100%');
    await page.evaluate(() => window.app.setLanguage('es'));
    assert.equal(await page.locator('.python-text-larger').getAttribute('title'), 'Texto más grande (Ctrl++)');
    await page.evaluate(() => window.app.setLanguage('en'));
    await page.evaluate(() => window.app._pythonCloseTab(window.app._pythonActiveTab().id, { force: true }));
    assert.deepEqual(await tabs(), ['filter.py', 'other.py*']);
    console.log('text size: A− and A+, the keys in the panel, 10 to 24 px, kept; the toolbar stays');

    // What the page asks for when it is opened again is asked by then: the
    // check of other hosts is for everything up to here.
    const beforeReload = requests.length;

    // Reload: the tabs, their text, the one shown and what is unsaved come back.
    await tabNode('filter.py').click();
    await page.keyboard.type('g = 7\n');
    assert.deepEqual(await tabs(), ['filter.py* ●', 'other.py']);
    await page.reload();
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.click('#python-btn');
    await page.waitForSelector('#python-dock:not([hidden])');
    assert.deepEqual(await tabs(), ['filter.py* ●', 'other.py']);
    assert.equal(await shownText(), 'f = 50\ng = 7\n');
    assert.equal(await page.evaluate(sel => document.activeElement === document.querySelector(sel), shown), true);
    await tabNode('other.py').click();
    assert.equal(await shownText(), 'o = 60\n');
    // The one script of an editor without tabs (omv.python.draft) becomes the first tab.
    await page.evaluate(() => {
        localStorage.removeItem('omv.python.tabs');
        localStorage.setItem('omv.python.draft', 'old = 1\n');
    });
    await page.reload();
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.click('#python-btn');
    await page.waitForSelector('#python-dock:not([hidden])');
    assert.deepEqual(await tabs(), ['script.py* ●']);
    assert.equal(await shownText(), 'old = 1\n');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.draft')), null, 'kept under the new key from now on');
    await idle(page);
    console.log('tabs: kept across a reload; the editor\'s script of before tabs becomes a tab');

    assert.deepEqual(requests.slice(opened, beforeReload).filter(url => /^https?:/.test(url) && !url.startsWith(baseUrl)), [], 'no other host was asked for anything');
    assert.deepEqual(errors, []);
    await context.close();
    console.log('e2e python-editor: ok');
} finally {
    await browser.close();
    await server.close();
}
