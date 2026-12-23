// Signals of the app into Python, in a real browser
// (src/app/methods/python-load-methods.js, src/ui/python-load-dialog.js).
//
//  1. The panel's "Signals…" button lists the file's columns — text is told
//     apart — and loads the chosen ones as numpy: sig["name"], t and fs. The
//     console says what there is; the list of variables shows it. sig is
//     read-only and says how to work on a copy; a wrong name gets a hint. A
//     signal dragged from the list of variables is written sig["name"].
//  2. What is loaded is what is seen: crop, time shift, gain, offset, sign.
//     A second load replaces the first.
//  3. The pandas form: df["name"], the time as index; the dialog remembers
//     the form and the signals chosen; with two files it says whose sig is
//     still there.
//  4. A calendar file: t counts seconds from the first row, and df's index
//     holds the dates. A time that is not uniform: fs is None, and the
//     console says the range of the step.
//  5. The same big CSV in memory and in memory-saving mode gives Python the
//     same bytes, every row, with a transform on — the lazy file is read from
//     the file, not from its overview.
//  6. A load can be cancelled: Python and its variables stay. Past the limit
//     the dialog says so and the load refuses, in plain words.
//
// Without public/pyodide/ nothing runs. OMV_REQUIRE_PYODIDE=1 (CI) makes
// that a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-load`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
    console.log('e2e python-load: skipped, this checkout has no public/pyodide/');
    process.exit(0);
}

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const file = (name, lines) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) });
// 2 000 rows at 50 Hz, with a hole in `a` at row 5 and a column of text.
const SMALL_ROWS = 2000;
const small = () => {
    const lines = ['t,a,b,label'];
    for (let i = 0; i < SMALL_ROWS; i++) lines.push(`${(i * 0.02).toFixed(2)},${i === 5 ? '' : (i * 0.5).toFixed(1)},${(100 - i).toFixed(0)},${i % 2 ? 'odd' : 'even'}`);
    return file('motor.csv', lines);
};
const START_MS = Date.UTC(2024, 2, 9, 22, 15, 0);
const dated = () => {
    const lines = ['when,level'];
    for (let i = 0; i < 600; i++) lines.push(`${new Date(START_MS + i * 500).toISOString()},${(i % 7).toFixed(0)}`);
    return file('tank.csv', lines);
};
const uneven = () => {
    const lines = ['t,x'];
    let t = 0;
    for (let i = 0; i < 300; i++) { lines.push(`${t.toFixed(3)},${i}`); t += i % 3 === 0 ? 0.05 : 0.01; }
    return file('uneven.csv', lines);
};
// Over 10 MB, so that a 10 MB threshold opens it in memory-saving mode.
const BIG_ROWS = 420_000;
const big = () => {
    // The app reads the unit off the header: the signal is "motor speed", in rpm.
    const lines = ['t,motor speed [rpm],torque,note'];
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < BIG_ROWS; i++) {
        const speed = i % 5003 === 9 ? '' : (1500 + 80 * Math.sin(i / 900) + random()).toFixed(6);
        lines.push(`${(i * 0.001).toFixed(3)},${speed},${((random() - 0.5) * 40).toFixed(6)},n${i % 3}`);
    }
    return file('bench.csv', lines);
};

async function openApp({ csvFullLoadMb = null } = {}) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 880 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    if (csvFullLoadMb !== null) {
        await page.evaluate(mb => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: mb }), csvFullLoadMb);
    }
    return { context, page, errors };
}
async function addFile(page, payload) {
    const before = await page.evaluate(() => window.app.plotManager.files.size);
    await page.setInputFiles('#file-input', [payload]);
    await page.waitForFunction(n => window.app.plotManager.files.size === n + 1, before, { timeout: 120000 });
    return page.evaluate(() => [...window.app.plotManager.files.keys()].pop());
}
async function openPanel(page) {
    await page.evaluate(() => window.app.openPythonPanel());
    await page.waitForSelector('#python-dock:not([hidden])');
    await idle(page);
}
const idle = (page, timeout = 180000) => page.waitForFunction(() => window.app._pythonEngine().state === 'ready' && !window.app._pythonPanel?.load, null, { timeout });
const consoleText = page => page.locator('.python-console-out').innerText();
const consoleHas = (page, text, timeout = 120000) => page.waitForFunction(
    wanted => document.querySelector('.python-console-out')?.innerText.includes(wanted), text, { timeout });
const variables = page => page.evaluate(() => Object.fromEntries(window.app._pythonEngine().variables.map(row => [row.name, row])));
/** The value of a Python expression, through JSON (printed: a value comes back as its repr). */
async function py(page, expression) {
    const answer = await page.evaluate(async code => {
        let out = '';
        const result = await window.app._pythonEngine().run(code, { onOutput: chunk => { if (chunk.stream === 'stdout') out += chunk.text; } });
        return { result, out };
    }, `import json as _json\nprint(_json.dumps(${expression}))`);
    assert.ok(answer.result.ok, `Python: ${expression}\n${answer.result.error?.message}`);
    return JSON.parse(answer.out);
}
const pyError = async (page, code) => {
    const answer = await page.evaluate(source => window.app._pythonEngine().run(source), code);
    assert.equal(answer.ok, false, `${code} fails`);
    return answer.error;
};
const DIGEST = names => `__import__("hashlib").sha256(b"".join([t.tobytes()] + [sig[n].tobytes() for n in ${JSON.stringify(names)}])).hexdigest()`;
const dialogRows = page => page.evaluate(() => [...document.querySelectorAll('.python-load-table tbody tr')].map(row => ({
    name: row.children[1].textContent,
    note: row.children[2].textContent,
    checked: row.querySelector('input').checked,
    disabled: row.querySelector('input').disabled,
})));
const openDialog = async page => {
    await page.click('.python-btn-load');
    await page.waitForSelector('.modal-dialog-python-load');
};

try {
    // ── 1–4, 6: a file in memory ────────────────────────────────────────────
    {
        const { context, page, errors } = await openApp();
        const motor = await addFile(page, small());
        await openPanel(page);

        // 1. The dialog and the numpy form.
        assert.equal(await page.locator('.python-btn-load').isDisabled(), false, 'signals can be loaded when Python is idle');
        await openDialog(page);
        assert.deepEqual(await dialogRows(page), [
            { name: 'a', note: '', checked: true, disabled: false },
            { name: 'b', note: '', checked: true, disabled: false },
            { name: 'label', note: 'text, not numbers', checked: false, disabled: true },
        ], 'the numbers are offered and checked, the text is told apart');
        assert.equal(await page.locator('.python-load-file').inputValue(), motor);
        assert.equal(await page.locator('input[name="python-load-form"][value="numpy"]').isChecked(), true);
        assert.match(await page.locator('.python-load-size').innerText(), /^2 signals × 2,000 rows: about 0 MB in Python\.$/);
        await page.click('.python-load-none');
        assert.equal(await page.locator('.python-load-confirm').isDisabled(), true, 'nothing to load with nothing chosen');
        assert.equal(await page.locator('.python-load-size').innerText(), 'Choose at least one signal.');
        await page.click('.python-load-all');
        await page.click('.python-load-confirm');
        await consoleHas(page, 'Loaded from “motor.csv”: sig (2 signals), t and fs — 2,000 rows.');
        await idle(page);
        const said = await consoleText(page);
        assert.ok(said.includes('fs = 50 Hz.'), 'the console says the sampling rate');
        assert.ok(said.includes('For example: sig["a"]'), 'and what to type');
        const listed = await variables(page);
        assert.deepEqual(Object.keys(listed).sort(), ['fs', 'sig', 't'], 'the three variables, and nothing of the app\'s own');
        assert.equal(listed.sig.kind, 'signals');
        assert.deepEqual(listed.sig.columns.map(column => column.name), ['a', 'b']);
        assert.equal(listed.sig.length, SMALL_ROWS);
        assert.equal(listed.t.length, SMALL_ROWS);
        assert.deepEqual(await py(page, '[len(t), fs, float(t[0]), float(t[-1]), float(sig["a"][6]), float(sig["b"][10]), str(sig["a"].dtype)]'),
            [SMALL_ROWS, 50, 0, 39.98, 3, 90, 'float64']);
        assert.equal(await py(page, 'float(np.mean(sig["b"][10:11]))'), 90, 'np is there for code written for the data');
        assert.equal(await py(page, 'bool(__import__("numpy").isnan(sig["a"][5]))'), true, 'a hole is NaN');
        assert.deepEqual(await py(page, '[list(sig), len(sig), "a" in sig, repr(sig)]'), [['a', 'b'], 2, true, "<signals of 'motor.csv': 'a', 'b'>"]);
        // Read-only, with the way out.
        const assigned = await pyError(page, 'sig["a"] = 0');
        assert.equal(assigned.type, 'TypeError');
        assert.match(assigned.message, /sig holds the signals as the app shows them and cannot be changed\. Work on a copy: x = sig\["name"\]\.copy\(\)/);
        assert.match((await pyError(page, 'sig["a"][0] = 1')).message, /read-only/, 'nor its arrays');
        assert.match((await pyError(page, 't[0] = 1')).message, /read-only/);
        assert.equal(await py(page, 'float((sig["b"].copy() * 2)[0])'), 200, 'a copy is the user\'s own');
        const missing = await pyError(page, 'sig["A"]');
        assert.match(missing.message, /SignalNotLoaded: 'A' is not one of the loaded signals\. Did you mean 'a'\?\n$/);
        assert.equal(await py(page, '(lambda: [1 for _ in [0] if not sig.get("nope")])() == [1]'), true, 'still a KeyError: get() answers None');

        // A signal dragged from the list is written as Python reads it.
        const drop = (selector, names) => page.evaluate(([target, dragged]) => {
            const data = new DataTransfer();
            data.setData('application/x-openmodelica-variables', JSON.stringify({ type: 'variables', names: dragged }));
            data.setData('text/plain', '`ignored`');
            const node = document.querySelector(target);
            node.focus();
            const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
            node.dispatchEvent(over);
            node.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
            return { accepted: over.defaultPrevented, value: node.value };
        }, [selector, names]);
        assert.deepEqual(await drop('.python-input', ['a', 'b']), { accepted: true, value: 'sig["a"], sig["b"]' });
        await page.fill('.python-input', '');

        // 2. As seen; a second load replaces the first, and the user's own stay.
        await page.evaluate(() => window.app._pythonEngine().run('mine = 123'));
        await page.evaluate(id => {
            const pm = window.app.plotManager;
            pm.setFileTransform(id, { ...pm._fileTransform(id), timeShift: 100, gain: 2, yOffset: 1, cropStart: 10, cropEnd: 20 });
            window.app.plotManager.toggleVariableSign?.(id, 'b');
        }, motor);
        const inverted = await page.evaluate(id => !!window.app.plotManager.isVariableSignInverted?.(id, 'b'), motor);
        const again = await page.evaluate(id => window.app._pythonLoadFile(id, ['a', 'b', 'label', 'nothing'], 'numpy'), motor);
        assert.equal(again.ok, true);
        assert.equal(again.info.rows, 501, 'the crop\'s rows, both ends included');
        const sign = inverted ? -1 : 1;
        assert.deepEqual(await py(page, '[len(t), float(t[0]), float(t[-1]), float(sig["a"][0]), float(sig["b"][0]), fs, mine]'),
            [501, 110, 120, 500 * 0.5 * 2 + 1, sign * (100 - 500) * 2 + 1, 50, 123]);
        await page.evaluate(id => window.app.plotManager.setFileTransform(id, { ...window.app.plotManager._fileTransform(id), timeShift: 0, gain: 1, yOffset: 0, cropStart: null, cropEnd: null }), motor);
        assert.equal(await py(page, 'len(t)'), 501, 'a snapshot: it does not follow the file');

        // 3. pandas, through the dialog; what was chosen is remembered.
        await openDialog(page);
        assert.deepEqual((await dialogRows(page)).map(row => row.checked), [true, true, false]);
        await page.click('.python-load-table tbody tr:nth-child(1)');
        assert.deepEqual((await dialogRows(page)).map(row => row.checked), [false, true, false], 'a click on the row is a click on its box');
        await page.click('input[name="python-load-form"][value="pandas"]');
        await page.keyboard.press('Enter');
        await consoleHas(page, 'Loaded from “motor.csv”: df (1 column, 2,000 rows), with “t” as index.');
        await idle(page);
        assert.ok((await consoleText(page)).includes('For example: df["b"]'));
        assert.ok(!(await consoleText(page)).includes('still hold'), 'sig and df hold the same file: nothing to warn about');
        assert.deepEqual(await py(page, '[list(df.columns), df.index.name, len(df), float(df.index[3]), float(df["b"].iloc[3]), type(df).__name__]'),
            [['b'], 't', SMALL_ROWS, 0.06, 97, 'DataFrame']);
        assert.equal((await variables(page)).df.kind, 'frame');
        assert.equal(await py(page, 'type(pd.DataFrame()).__name__'), 'DataFrame', 'pd is there with the pandas form');
        assert.equal(await py(page, 'len(t)'), 501, 'the numpy variables stay as they were');
        assert.deepEqual(await drop('.python-input', ['b']), { accepted: true, value: 'df["b"]' }, 'after a pandas load a dragged signal is a column of df');
        await page.fill('.python-input', '');

        // 4. A calendar file, and a time that is not uniform.
        const tank = await addFile(page, dated());
        await openDialog(page);
        assert.equal(await page.locator('.python-load-file').isDisabled(), false, 'with two files there is a choice');
        assert.equal(await page.locator('.python-load-file').inputValue(), tank, 'the active file first');
        assert.equal(await page.locator('input[name="python-load-form"][value="pandas"]').isChecked(), true, 'the form chosen last time');
        await page.selectOption('.python-load-file', motor);
        assert.deepEqual((await dialogRows(page)).map(row => row.checked), [false, true, false], 'and each file\'s own choice');
        await page.selectOption('.python-load-file', tank);
        assert.deepEqual(await dialogRows(page), [{ name: 'level', note: '', checked: true, disabled: false }]);
        await page.click('.python-load-confirm');
        await consoleHas(page, 'Loaded from “tank.csv”: df (1 column, 600 rows), with “when” as index.');
        await idle(page);
        assert.ok((await consoleText(page)).includes('Mind that sig, t and fs still hold “motor.csv”.'), 'whose sig is still there');
        assert.deepEqual(await py(page, '[type(df.index).__name__, df.index.name, str(df.index[0]), str(df.index[-1]), float(df["level"].iloc[8])]'),
            ['DatetimeIndex', 'when', '2024-03-09 22:15:00', '2024-03-09 22:19:59.500000', 1]);
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['level'], 'numpy'), tank)).ok, true);
        assert.deepEqual(await py(page, '[len(t), float(t[0]), float(t[1]), float(t[-1]), fs]'), [600, 0, 0.5, 299.5, 2]);
        await consoleHas(page, 't counts seconds from 2024-03-09 22:15:00, the first row. The pandas table keeps the dates.', 10000);

        const jitter = await addFile(page, uneven());
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['x'], 'numpy'), jitter)).ok, true);
        assert.deepEqual(await py(page, '[len(t), fs is None]'), [300, true]);
        await consoleHas(page, 'The time step is not uniform (from 0.01 s to 0.05 s), so fs is None.', 10000);

        // 6. Past the limit: said in the dialog, refused by the load.
        await page.evaluate(() => { window.app._pythonLoadMaxValuesForTest = 3000; });
        await page.evaluate(id => window.app.setActiveFile(id), motor);
        await openDialog(page);
        await page.click('.python-load-all');
        assert.match(await page.locator('.python-load-size').innerText(), /^About 0 MB: more than the 0 MB Python can be given at once\. Choose fewer signals, or crop the file\.$/);
        assert.equal(await page.locator('.python-load-confirm').isDisabled(), true, 'over the limit there is no Load');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.modal-dialog-python-load', { state: 'detached' });
        const refused = await page.evaluate(id => window.app._pythonLoadFile(id, ['a', 'b'], 'numpy'), motor);
        assert.deepEqual(refused, { ok: false, reason: 'too-large' });
        await consoleHas(page, 'Not loaded: the selection is more than the 0 MB Python can be given at once.', 10000);
        assert.deepEqual(await py(page, '[len(t), mine]'), [300, 123], 'what Python had is as it was');
        await page.evaluate(() => { window.app._pythonLoadMaxValuesForTest = 0; });

        // Stopping Python forgets what was loaded.
        assert.notEqual(await page.evaluate(() => window.app._pythonLoaded), null);
        await page.click('.python-btn-restart');
        assert.equal(await page.evaluate(() => window.app._pythonLoaded), null);
        await idle(page);

        // The language.
        await page.evaluate(() => window.app.setLanguage('es'));
        assert.equal(await page.locator('.python-btn-load .python-btn-label').innerText(), 'Señales…');
        await openDialog(page);
        assert.equal(await page.locator('.modal-dialog-python-load .modal-title').innerText(), 'Cargar señales en Python');
        // Its icon is the Python logo, with the ™ it never goes without.
        assert.deepEqual(await page.evaluate(() => {
            const logo = document.querySelector('.modal-dialog-python-load .modal-icon .python-logo');
            const art = logo?.querySelector('svg')?.getBoundingClientRect();
            return logo && { paths: logo.querySelectorAll('svg path').length, shown: art.width > 30 && art.height > 30, mark: logo.querySelector('.python-logo-tm').textContent };
        }), { paths: 2, shown: true, mark: '™' });
        assert.equal((await dialogRows(page))[2].note, 'texto, no números');
        await page.keyboard.press('Escape');

        assert.deepEqual(errors, [], 'no page error');
        await context.close();
    }

    // ── 5–6: the same big file, in memory and in memory-saving mode ─────────
    {
        const payload = big();
        assert.ok(payload.buffer.length > 10 * 1024 * 1024, 'the file is over the threshold');
        const names = ['motor speed', 'torque'];
        const results = {};
        for (const mode of ['memory', 'lazy']) {
            const { context, page, errors } = await openApp({ csvFullLoadMb: mode === 'lazy' ? 10 : 4000 });
            const id = await addFile(page, payload);
            const lazy = await page.evaluate(fileId => !!window.app.plotManager.files.get(fileId).data._duckdb, id);
            assert.equal(lazy, mode === 'lazy', `the file is open ${mode === 'lazy' ? 'in memory-saving mode' : 'in memory'}`);
            await openPanel(page);

            // Whole.
            await openDialog(page);
            assert.deepEqual((await dialogRows(page)).map(row => [row.name, row.note, row.disabled]),
                [['motor speed', 'rpm', false], ['torque', '', false], ['note', 'text, not numbers', true]], 'the names are the app\'s, as they are');
            assert.match(await page.locator('.python-load-size').innerText(), /^2 signals × 420,000 rows: about 10 MB in Python\.$/);
            await page.click('.python-load-confirm');
            await consoleHas(page, 'Loaded from “bench.csv”: sig (2 signals), t and fs — 420,000 rows.');
            await idle(page);
            const whole = await py(page, `[len(t), fs, float(t[-1]), ${DIGEST(names)}, int(__import__("numpy").isnan(sig["motor speed"]).sum())]`);

            // As seen, with every transform on.
            await page.evaluate(fileId => {
                const pm = window.app.plotManager;
                pm.setFileTransform(fileId, { ...pm._fileTransform(fileId), timeShift: 5, gain: 0.5, yOffset: -2, cropStart: 12.3456, cropEnd: 300.5 });
            }, id);
            if (mode === 'lazy') {
                await openDialog(page);
                assert.match(await page.locator('.python-load-size').innerText(), /^2 signals × up to 420,000 rows: at most about 10 MB in Python\.$/, 'with a crop the rows of a lazy file are an upper bound');
                await page.keyboard.press('Escape');
                await page.waitForSelector('.modal-dialog-python-load', { state: 'detached' });
            }
            const seen = await page.evaluate(([fileId, wanted]) => window.app._pythonLoadFile(fileId, wanted, 'numpy'), [id, names]);
            assert.equal(seen.ok, true);
            const transformed = await py(page, `[len(t), fs, float(t[0]), float(t[-1]), float(sig["torque"][0]), ${DIGEST(names)}]`);
            const frame = await page.evaluate(([fileId, wanted]) => window.app._pythonLoadFile(fileId, wanted, 'pandas'), [id, names]);
            assert.equal(frame.ok, true);
            const table = await py(page, '[list(df.columns), df.index.name, __import__("hashlib").sha256(df.to_numpy().tobytes() + df.index.to_numpy().tobytes()).hexdigest()]');
            results[mode] = { whole, transformed, table };

            if (mode === 'lazy') {
                // 6. Cancel: the chunks are slowed down, Stop is pressed mid-way.
                await page.evaluate(() => window.app._pythonEngine().run('kept = "still here"'));
                await page.evaluate(() => {
                    const pm = window.app.plotManager;
                    const original = pm._seenColumns.bind(pm);
                    pm._seenColumns = async function* (...args) {
                        for await (const chunk of original(...args)) {
                            await new Promise(resolve => setTimeout(resolve, 400));
                            yield chunk;
                        }
                    };
                });
                const loading = page.evaluate(([fileId, wanted]) => window.app._pythonLoadFile(fileId, wanted, 'numpy'), [id, names]);
                await page.waitForFunction(() => /Loading signals… [\d,]+ rows/.test(document.querySelector('.python-status')?.textContent || '') && window.app._pythonPanel.load.rows > 0, null, { timeout: 60000 });
                assert.equal(await page.locator('.python-btn-load').isDisabled(), true, 'one load at a time');
                assert.equal(await page.locator('.python-btn-stop').getAttribute('title'), 'Cancel the load. Python keeps its variables.');
                await page.click('.python-btn-stop');
                assert.deepEqual(await loading, { ok: false, reason: 'cancelled' });
                await idle(page);
                await consoleHas(page, 'Load cancelled. Python’s variables are as they were.', 10000);
                assert.deepEqual(await py(page, `[kept, len(t), ${DIGEST(names)}]`), ['still here', transformed[0], transformed[5]], 'Python and what it held are untouched');
                assert.equal(await page.locator('.python-btn-stop').getAttribute('title'), 'Stop Python now. Its variables are lost.');

                // Past the limit with rows that are not known beforehand: the
                // dialog warns, and the load stops when it gets there.
                await page.evaluate(() => { window.app._pythonLoadMaxValuesForTest = 600_000; });
                await openDialog(page);
                assert.match(await page.locator('.python-load-size').innerText(), /^Up to about 10 MB, and Python can be given 4.8 MB at once: the load stops if the file’s crop leaves more than that\.$/);
                assert.equal(await page.locator('.python-load-confirm').isDisabled(), false, 'the crop may leave few enough: the load tells');
                await page.click('.python-load-confirm');
                await consoleHas(page, 'Not loaded: the selection is more than the 4.8 MB Python can be given at once.');
                await idle(page);
                assert.equal(await py(page, 'len(t)'), transformed[0]);
            }
            assert.deepEqual(errors, [], `no page error (${mode})`);
            await context.close();
        }
        assert.equal(results.memory.whole[0], BIG_ROWS, 'every row, in memory');
        assert.equal(results.lazy.whole[0], BIG_ROWS, 'every row of the file in memory-saving mode, not its overview');
        assert.equal(results.memory.whole[1], 1000, 'fs');
        assert.equal(results.memory.whole[4], Math.ceil((BIG_ROWS - 9) / 5003), 'the holes are NaN');
        assert.deepEqual(results.lazy.whole, results.memory.whole, 'Python is handed the same bytes in both modes');
        assert.equal(results.memory.transformed[0], 300500 - 12346 + 1, 'the crop\'s rows: 12.346 s to 300.500 s');
        assert.equal(results.memory.transformed[2], 12.346 + 5, 'from the first row inside the crop, shifted');
        assert.deepEqual(results.lazy.transformed, results.memory.transformed, 'and the same with crop, shift, gain and offset');
        assert.deepEqual(results.lazy.table, results.memory.table, 'the pandas table too');
        assert.deepEqual(results.memory.table.slice(0, 2), [['motor speed', 'torque'], 't']);
    }
    console.log('e2e python-load: ok');
} finally {
    await browser.close();
    await server.close();
}
