// Python variables onto the plots, in a real browser
// (src/app/methods/python-plot-methods.js, src/ui/python-axis-dialog.js).
//
//  1. The list of variables: what can be a signal is dragged; a table unfolds
//     into its columns. A numpy array dropped on a plot opens "X axis for …":
//     the arrays of the same length and the row numbers, the time the app
//     loaded chosen when there is one. The trace is drawn from a dataset
//     "Python · t" of the file's time class; a signal of `sig` joins it with
//     no question.
//  2. An array of the user's own as axis: an axis of its own, named after
//     the variable — or time in seconds when the box says so. The row
//     numbers: an index. Each axis has its dataset.
//  3. What is not a signal says why: complex numbers, a matrix, text; an
//     axis that goes back.
//  4. They are snapshots: a console line changes nothing on the plots;
//     "Refresh plots" and Run take the values again; a dataset whose
//     variables are gone stays as it was, and says so; Reload on the dataset
//     refreshes it.
//  5. A file the signals came from changes: the datasets are marked out of
//     date, and "Load again and run" brings them up to date.
//  6. pandas: a column of df and a Series over the loaded index need no
//     question; dates give a calendar axis; a text index is refused; another
//     numeric index asks, with the index chosen.
//  7. A view holds the script, not the values: no Python dataset nor its
//     traces in it; the script comes back in the editor, not run.
//  8. With no file open, a Python variable can still be drawn.
//  9. The time of an open file as the X axis, with nothing loaded into
//     Python: offered for a variable with as many values as the file has
//     rows, and chosen; a dataset of that file's time class; out of date when
//     the file's time moves (not when its gain does), and Refresh reads it
//     again; a long read says how far it is and Stop cancels it; a file that
//     was cropped or closed says so and the dataset stays as it was. A
//     calendar file gives a calendar axis. The same file in memory and in
//     memory-saving mode gives the same axis, bit for bit, whole and cropped.
// 10. A pair (2D, correlation, 3D, state animation) of a file's signal and a
//     Python variable, in either order: both in the Python dataset, every row,
//     in memory and in memory-saving mode alike; out of date when the file's
//     signal changes, and Refresh reads it again. Signals of two files whose
//     rows are not the same say so, and the first still waits.
//
// Without public/pyodide/ nothing runs. OMV_REQUIRE_PYODIDE=1 (CI) makes
// that a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-plot`.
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
    console.log('e2e python-plot: skipped, this checkout has no public/pyodide/');
    process.exit(0);
}

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const file = (name, lines) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) });
// 2 000 rows at 50 Hz.
const ROWS = 2000;
const motor = () => {
    const lines = ['t,a,b'];
    for (let i = 0; i < ROWS; i++) lines.push(`${(i * 0.02).toFixed(2)},${(i * 0.5).toFixed(1)},${(100 - i).toFixed(0)}`);
    return file('motor.csv', lines);
};
const START_MS = Date.UTC(2024, 2, 9, 22, 15, 0);
const tank = () => {
    const lines = ['when,level'];
    for (let i = 0; i < 600; i++) lines.push(`${new Date(START_MS + i * 500).toISOString()},${(i % 7).toFixed(0)}`);
    return file('tank.csv', lines);
};

// Over 1 MB, so that a 1 MB threshold opens it in memory-saving mode.
const LONG_ROWS = 150_000;
const long = () => {
    const lines = ['t,v'];
    for (let i = 0; i < LONG_ROWS; i++) lines.push(`${(i * 0.001).toFixed(3)},${i % 97}`);
    return file('long.csv', lines);
};

async function openApp() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 880 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    return { context, page, errors };
}
async function addFile(page, payload) {
    const before = await page.evaluate(() => window.app.plotManager.files.size);
    await page.setInputFiles('#file-input', [payload]);
    await page.waitForFunction(n => window.app.plotManager.files.size === n + 1, before, { timeout: 120000 });
    return page.evaluate(() => [...window.app.plotManager.files.keys()].pop());
}
const idle = (page, timeout = 180000) => page.waitForFunction(
    () => window.app._pythonEngine().state === 'ready' && !window.app._pythonPanel?.load && !window.app._pythonPanel?.plotting && !window.app._pythonPanel?.reloading,
    null, { timeout });
async function openPanel(page) {
    await page.evaluate(() => window.app.openPythonPanel());
    await page.waitForSelector('#python-dock:not([hidden])');
    await idle(page);
}
const consoleText = page => page.locator('.python-console-out').innerText();
const consoleHas = (page, text, timeout = 60000) => page.waitForFunction(
    wanted => document.querySelector('.python-console-out')?.innerText.includes(wanted), text, { timeout });
/** Runs code as the console does, and waits for Python and the plots to settle. */
async function run(page, code) {
    const answer = await page.evaluate(source => window.app._pythonEngine().run(source), code);
    assert.ok(answer.ok, `Python: ${code}\n${answer.error?.message}`);
    await idle(page);
}
/** The editor's script, run with the panel's button. */
async function runScript(page, code) {
    await page.fill('.python-code', code);
    await page.click('.python-btn-run');
    await page.waitForFunction(() => window.app._pythonEngine().state !== 'ready' || true);
    await consoleHas(page, 'script.py');
    await page.waitForTimeout(50);
    await idle(page);
}
const rowSelector = (name, column = null) => column == null
    ? `.python-vars-table tbody tr[data-name="${name}"]:not([data-column])`
    : `.python-vars-table tbody tr[data-name="${name}"][data-column="${column}"]`;
/** A drag of a row of the list of variables to the first panel, as the browser makes it. */
async function drag(page, name, column = null, target = '.layout-panel') {
    return page.evaluate(([from, to]) => {
        const row = document.querySelector(from);
        const panel = document.querySelector(to);
        const data = new DataTransfer();
        row.dispatchEvent(new DragEvent('dragstart', { dataTransfer: data, bubbles: true, cancelable: true }));
        const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
        panel.dispatchEvent(over);
        panel.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        return { types: [...data.types], text: data.getData('text/plain'), accepted: over.defaultPrevented };
    }, [rowSelector(name, column), target]);
}
const axisOptions = page => page.evaluate(() => [...document.querySelectorAll('.python-axis-option')].map(option => ({
    name: option.querySelector('.python-axis-option-name').textContent,
    note: option.querySelector('.python-axis-option-note')?.textContent || '',
    checked: option.querySelector('input').checked,
})));
/**
 * The same drag with the mouse, moving as a hand does. Not dragTo(): it lets go
 * after one move, and the panel, which writes its hint under the pointer on the
 * first, takes the drop from the second on (any signal, not only Python's).
 */
async function mouseDrag(page, from, to) {
    const start = await page.locator(from).boundingBox();
    const end = await page.locator(to).first().boundingBox();
    const [x, y] = [end.x + end.width / 2, end.y + end.height / 2];
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(x - 60, y - 30, { steps: 5 });
    await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.up();
}
/** Drags, answers "X axis for …" with `axis` (and the seconds box), waits for the plot. */
async function dragOver(page, name, axis, { seconds = false, column = null, mouse = false } = {}) {
    // With the mouse, the drop lands on whatever is on top at that point.
    if (mouse) await mouseDrag(page, rowSelector(name, column), '.layout-panel');
    else await drag(page, name, column);
    await page.waitForSelector('.modal-dialog-python-axis');
    await page.locator('.python-axis-option', { has: page.locator('.python-axis-option-name', { hasText: new RegExp(`^${axis.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).click();
    if (seconds) await page.locator('.python-axis-seconds input').check();
    await page.click('.python-axis-confirm');
    await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
    await idle(page);
}
/** The Python datasets: name → what the app holds of it. */
const datasets = page => page.evaluate(() => Object.fromEntries([...window.app.files].filter(([, entry]) => entry.python).map(([id, entry]) => {
    const data = window.app.plotManager.files.get(id).data;
    const time = data.variables[data.metadata.timeName];
    return [entry.name, {
        id,
        key: entry.python.key,
        stale: entry.python.stale,
        variables: entry.python.variables.map(variable => variable.name),
        timeName: data.metadata.timeName,
        timeKind: data.metadata.timeKind,
        timeUnit: time.description,
        independent: !!data.metadata.independentAxis,
        rows: time.data.length,
        first: time.data[0],
        last: time.data[time.data.length - 1],
    }];
})));
const value = (page, fileId, name, index) => page.evaluate(([id, variable, at]) => window.app.plotManager.files.get(id).data.variables[variable]?.data[at], [fileId, name, index]);
const traces = page => page.evaluate(() => [...window.app.plotManager.plots.values()].flatMap(plot => plot.traces.map(trace => `${trace.fileId}:${trace.varName}`)));
const rowBadge = (page, fileId) => page.evaluate(id => {
    const badge = document.querySelector(`#files-list .file-entry[data-file-id="${id}"] .file-entry-type:not(.file-entry-derived):not(.file-entry-memory)`);
    return badge ? { text: badge.textContent, warning: badge.classList.contains('file-entry-type-warning'), hidden: badge.hidden } : null;
}, fileId);

/** SHA-256 of a dataset's X axis, as the app holds it. */
const axisDigest = (page, fileId) => page.evaluate(async id => {
    const data = window.app.plotManager.files.get(id).data;
    const time = data.variables[data.metadata.timeName].data;
    const hash = await crypto.subtle.digest('SHA-256', new Float64Array(time).buffer);
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}, fileId);
const lightTurns = page => page.evaluate(() => getComputedStyle(document.querySelector('.python-status-light')).animationName);

const SCRIPT = [
    'import numpy as np',
    'y = sig["b"] * 2.0',
    'tsim = np.linspace(0.0, 4.0, 400)',
    'ysim = np.sin(tsim)',
    'f = np.logspace(-1, 2, 300)',
    'H = 1 / (1 + 1j * f / 5)',
    'mag = np.abs(H)',
    'M = np.zeros((4, 3))',
    'words = np.array(["a", "b"])',
    'back = tsim[::-1].copy()',
    '',
].join('\n');

try {
    // ── 1–5, 7: numpy, with a file in memory ────────────────────────────────
    {
        const { context, page, errors } = await openApp();
        const motorId = await addFile(page, motor());
        await openPanel(page);
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['a', 'b'], 'numpy'), motorId)).ok, true);
        await runScript(page, SCRIPT);
        assert.equal(await page.locator('.python-vars-refresh').isHidden(), true, 'nothing of Python is drawn yet');

        // 1. The list: what is a signal, what unfolds.
        const listed = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.python-vars-table tbody tr')].map(row => [
            row.dataset.name, { draggable: row.draggable, plottable: row.classList.contains('python-var-plottable'), toggle: !!row.querySelector('.python-var-toggle') },
        ])));
        for (const name of ['y', 'tsim', 'ysim', 'f', 'mag', 't', 'back']) assert.deepEqual(listed[name], { draggable: true, plottable: true, toggle: false }, `${name} is a signal`);
        for (const name of ['H', 'M', 'words']) assert.deepEqual(listed[name], { draggable: true, plottable: false, toggle: false }, `${name} is dragged to be told why not`);
        assert.deepEqual(listed.fs, { draggable: false, plottable: false, toggle: false });
        assert.deepEqual(listed.sig, { draggable: false, plottable: false, toggle: true }, 'a table unfolds');
        await page.click(`${rowSelector('sig')} .python-var-toggle`);
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.python-vars-table tbody tr.python-var-column')].map(row => [row.dataset.column, row.draggable])),
            [['a', true], ['b', true]], 'into its columns');
        // A click writes the name as Python reads it.
        await page.click(rowSelector('sig', 'b'));
        assert.equal(await page.locator('.python-input').inputValue(), 'sig["b"]');
        await page.fill('.python-input', '');

        // The drag, and the question.
        const dragged = await drag(page, 'y');
        assert.deepEqual(dragged, { types: ['application/x-omv-python-variable', 'text/plain'], text: 'y', accepted: true });
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.equal(await page.locator('.modal-dialog-python-axis .modal-title').innerText(), 'X axis for “y”');
        assert.deepEqual(await axisOptions(page), [
            { name: 't', note: 'time loaded from “motor.csv”', checked: true },
            { name: 'index (0, 1, 2…)', note: '', checked: false },
        ], 'the loaded time, of the same length, is offered first and chosen; no array of another length');
        assert.equal(await page.locator('.python-axis-seconds input').isDisabled(), true, 'what the loaded time is, is known');
        // Escape draws nothing.
        await page.keyboard.press('Escape');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);
        assert.deepEqual(await datasets(page), {});
        await dragOver(page, 'y', 't');
        let sets = await datasets(page);
        assert.deepEqual(Object.keys(sets), ['Python · t']);
        const loaded = sets['Python · t'];
        assert.deepEqual({ ...loaded, id: null }, {
            id: null, key: 'loaded', stale: false, variables: ['y'], timeName: 't', timeKind: 'numeric', timeUnit: '', independent: false, rows: ROWS, first: 0, last: 39.98,
        }, 'a dataset on the file\'s own time');
        assert.equal(await value(page, loaded.id, 'y', 10), 180);
        assert.deepEqual(await traces(page), [`${loaded.id}:y`], 'drawn on the panel it was dropped on');
        assert.equal(await page.evaluate(() => window.app.activeFileId), motorId, 'the file being worked on stays the active one');
        assert.deepEqual(await rowBadge(page, loaded.id), { text: 'Python', warning: false, hidden: false });
        assert.equal(await page.locator('.python-vars-refresh').isVisible(), true);

        // A signal of sig: the loaded time, no question, the same dataset.
        await drag(page, 'sig', 'b');
        await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.length === 2));
        await idle(page);
        assert.equal(await page.locator('.modal-dialog-python-axis').count(), 0);
        sets = await datasets(page);
        assert.deepEqual(sets['Python · t'].variables, ['y', 'sig.b']);
        assert.equal(await value(page, loaded.id, 'sig.b', 10), 90);
        assert.deepEqual(await traces(page), [`${loaded.id}:y`, `${loaded.id}:sig.b`]);

        // 2. An axis of the user's own.
        await drag(page, 'ysim');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.deepEqual(await axisOptions(page), [
            { name: 'back', note: '', checked: false },
            { name: 'tsim', note: '', checked: false },
            { name: 'index (0, 1, 2…)', note: '', checked: true },
        ], 'no array is taken for its time because it has the right length: the row numbers are chosen');
        await page.locator('.python-axis-option', { hasText: 'tsim' }).click();
        assert.equal(await page.locator('.python-axis-seconds input').isDisabled(), false, 'an array of the user\'s own may be time in seconds');
        assert.match(await page.locator('.python-axis-hint').innerText(), /“tsim” is drawn as an axis of its own/);
        await page.click('.python-axis-confirm');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);
        sets = await datasets(page);
        assert.deepEqual({ ...sets['Python · tsim'], id: null }, {
            id: null, key: 'variable:tsim:x', stale: false, variables: ['ysim'], timeName: 'tsim', timeKind: 'numeric', timeUnit: '', independent: true, rows: 400, first: 0, last: 4,
        }, 'an axis of its own, named after the variable');
        // Its title is its name: not seconds ("tsim [s]"), as a frequency drawn
        // from Python was labelled "f [s]" (found with the Assistant).
        const ownTitle = await page.evaluate((id) => window.app.plotManager._timeAxisTitleForVar(id, window.app.plotManager._getTimeVar(id), 'Time', 'seconds'), sets['Python · tsim'].id);
        assert.equal(ownTitle, 'tsim');
        // The same variable over the same array, said to be seconds: another dataset, a time.
        await dragOver(page, 'ysim', 'tsim', { seconds: true });
        sets = await datasets(page);
        assert.deepEqual({ ...sets['Python · tsim (s)'], id: null }, {
            id: null, key: 'variable:tsim:s', stale: false, variables: ['ysim'], timeName: 'tsim', timeKind: 'numeric', timeUnit: '[s]', independent: false, rows: 400, first: 0, last: 4,
        });
        await dragOver(page, 'mag', 'f');
        await dragOver(page, 'ysim', 'index (0, 1, 2…)');
        // Row numbers on a panel that shows time: refused as the app refuses
        // any such mix, with its explanation. The dataset is there, for a
        // panel of its own.
        const mix = page.locator('.modal-overlay', { hasText: 'Row index — a plain count 0, 1, 2' });
        await mix.waitFor();
        await mix.locator('.modal-btn').last().click();
        await mix.waitFor({ state: 'detached' });
        sets = await datasets(page);
        assert.equal((await traces(page)).includes(`${sets['Python · index'].id}:ysim`), false);
        assert.deepEqual(Object.keys(sets), ['Python · t', 'Python · tsim', 'Python · tsim (s)', 'Python · f', 'Python · index']);
        assert.equal(sets['Python · f'].independent, true);
        assert.deepEqual([sets['Python · index'].key, sets['Python · index'].timeKind, sets['Python · index'].first, sets['Python · index'].last], ['rows:400', 'index', 0, 399]);
        // The same drag again adds nothing: the same dataset, the same variable.
        await dragOver(page, 'mag', 'f');
        assert.deepEqual(Object.keys(await datasets(page)).length, 5);
        assert.deepEqual((await datasets(page))['Python · f'].variables, ['mag']);

        // 3. What is not a signal, and why.
        const refused = async (name, text, axis = null) => {
            const before = Object.keys(await datasets(page)).length;
            await drag(page, name);
            if (axis) {
                await page.waitForSelector('.modal-dialog-python-axis');
                await page.locator('.python-axis-option', { hasText: axis }).click();
                await page.click('.python-axis-confirm');
            }
            await consoleHas(page, text);
            await idle(page);
            // No question for what is refused at once; a question answered closes.
            if (axis) await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
            else assert.equal(await page.locator('.modal-dialog-python-axis').count(), 0);
            assert.equal(Object.keys(await datasets(page)).length, before, `${name} drew nothing`);
        };
        await refused('H', 'H is complex and cannot be drawn as one signal. Draw its magnitude and its phase: numpy.abs(…) and numpy.angle(…).');
        await refused('M', 'M is not a list of values along one dimension. Draw one column of it: x[:, 0].');
        await refused('words', 'words is not numbers.');
        await refused('ysim', '“back” cannot be the X axis: its values go back.', 'back');

        // 4. Snapshots.
        await run(page, 'ysim = ysim * 10\n');
        assert.equal(await value(page, sets['Python · tsim'].id, 'ysim', 100), Math.sin(100 * 4 / 399), 'a console line changes nothing on the plots');
        await page.click('.python-vars-refresh');
        await page.waitForFunction(id => window.app.plotManager.files.get(id).data.variables.ysim.data[100] > 5, sets['Python · tsim'].id);
        await idle(page);
        for (const name of ['Python · tsim', 'Python · tsim (s)', 'Python · index']) {
            assert.equal(await value(page, sets[name].id, 'ysim', 100), Math.sin(100 * 4 / 399) * 10, `${name} took the new values`);
        }
        const tracesBefore = await traces(page);
        // Run: the script again, and the plots follow.
        await runScript(page, SCRIPT.replace('sig["b"] * 2.0', 'sig["b"] * 3.0'));
        assert.equal(await value(page, loaded.id, 'y', 10), 270, 'Run refreshes the plots');
        assert.equal(await value(page, sets['Python · tsim'].id, 'ysim', 100), Math.sin(100 * 4 / 399));
        assert.deepEqual(await traces(page), tracesBefore, 'and the traces stay where they are');
        // A variable that is gone: the dataset stays as it was.
        await run(page, 'del mag\n');
        await page.click('.python-vars-refresh');
        await consoleHas(page, '“Python · f” stays as it was: mag is no longer among Python’s variables.');
        await idle(page);
        assert.ok(Math.abs(await value(page, sets['Python · f'].id, 'mag', 0) - 1 / Math.hypot(1, 0.1 / 5)) < 1e-12, 'mag is as it was');
        // Reload on a Python dataset takes its values again.
        await run(page, 'mag = np.abs(H) * 2\n');
        await page.evaluate(id => window.app.setActiveFile(id), sets['Python · f'].id);
        await page.evaluate(() => window.app.reloadActiveFile());
        await idle(page);
        assert.ok(Math.abs(await value(page, sets['Python · f'].id, 'mag', 0) - 2 / Math.hypot(1, 0.1 / 5)) < 1e-12, 'Reload took the new mag');
        await page.evaluate(id => window.app.setActiveFile(id), motorId);

        // 5. Out of date.
        assert.equal(await page.locator('.python-stale').isHidden(), true);
        await page.evaluate(id => window.app._updateFileTransform(id, { gain: 2 }), motorId);
        assert.equal(await page.locator('.python-stale').isVisible(), true, 'the file the signals came from changed');
        assert.match(await page.locator('.python-stale-text').innerText(), /^A file whose signals were loaded into Python has changed since\./);
        assert.deepEqual(await rowBadge(page, loaded.id), { text: 'out of date', warning: true, hidden: false });
        assert.equal((await datasets(page))['Python · f'].stale, true);
        assert.equal(await value(page, loaded.id, 'y', 10), 270, 'nothing is computed again by itself');
        await page.click('.python-stale-reload');
        await page.waitForFunction(id => window.app.plotManager.files.get(id).data.variables.y.data[10] === 540, loaded.id, { timeout: 60000 });
        await idle(page);
        assert.equal(await page.locator('.python-stale').isHidden(), true, 'loaded again and run: up to date');
        assert.deepEqual(await rowBadge(page, loaded.id), { text: 'Python', warning: false, hidden: false });
        assert.equal(Object.values(await datasets(page)).some(set => set.stale), false);
        assert.equal(await value(page, loaded.id, 'sig.b', 10), 180, 'with the file\'s gain');

        // 7. A view: the script, not the values.
        const snapshot = await page.evaluate(() => window.app._createSessionSnapshot({ includeData: false }));
        assert.deepEqual(snapshot.files.map(meta => meta.name), ['motor'], 'no Python dataset in a view');
        assert.deepEqual(snapshot.plots.flatMap(plot => plot.traces), [], 'nor the traces drawn from them');
        assert.equal(snapshot.python.script, SCRIPT.replace('sig["b"] * 2.0', 'sig["b"] * 3.0'));
        assert.equal(await page.evaluate(() => [...window.app.plotManager.plots.values()].reduce((sum, plot) => sum + plot.traces.length, 0)), tracesBefore.length, 'the plots on screen are untouched');
        const restored = await page.evaluate(async view => {
            const app = window.app;
            const ran = app._pythonEngine().variables.length;
            app._pythonRestoreSession({ python: { script: 'x = 41 + 1\n', scriptName: 'saved.py' } });
            await new Promise(resolve => setTimeout(resolve, 100));
            return { code: app._pythonPanel.code.value, name: app._pythonPanel.scriptName, same: app._pythonEngine().variables.length === ran, kept: view.python.scriptName };
        }, snapshot);
        assert.deepEqual(restored, { code: 'x = 41 + 1\n', name: 'saved.py', same: true, kept: 'script.py' }, 'the script comes back in the editor, and is not run');

        // Closing a Python dataset takes its traces, like any file.
        await page.evaluate(id => window.app.removeFile(id, { confirmed: true }), sets['Python · index'].id);
        assert.equal(Object.keys(await datasets(page)).includes('Python · index'), false);
        assert.deepEqual(errors, [], 'no page error');
        await context.close();
    }

    // ── 6: pandas and dates ──────────────────────────────────────────────────
    {
        const { context, page, errors } = await openApp();
        const tankId = await addFile(page, tank());
        await openPanel(page);
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['level'], 'pandas'), tankId)).ok, true);
        await run(page, [
            'import numpy as np, pandas as pd',
            'smooth = df["level"].rolling(5, min_periods=1).mean()',
            'half = df[::2]',
            'by_name = pd.Series([1.0, 2.0], index=["a", "b"])',
            'other = pd.Series([1.0, 2.0, 4.0], index=[10.0, 20.0, 40.0])',
            '',
        ].join('\n'));
        // A column of the table: its index is dates, nothing to ask.
        await page.click(`${rowSelector('df')} .python-var-toggle`);
        const dragged = await drag(page, 'df', 'level');
        assert.equal(dragged.text, 'df["level"]');
        await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.length === 1));
        await idle(page);
        assert.equal(await page.locator('.modal-dialog-python-axis').count(), 0);
        let sets = await datasets(page);
        assert.deepEqual({ ...sets['Python · when'], id: null }, {
            id: null, key: 'index:df:x', stale: false, variables: ['df.level'], timeName: 'when', timeKind: 'datetime', timeUnit: '[datetime]', independent: false,
            rows: 600, first: START_MS, last: START_MS + 599 * 500,
        }, 'a calendar axis, at the file\'s instants');
        assert.equal(await value(page, sets['Python · when'].id, 'df.level', 9), 2);
        // What derives from it keeps its dates: a Series, half the rows.
        await drag(page, 'smooth');
        await page.waitForFunction(() => [...window.app.files.values()].filter(entry => entry.python).length === 2);
        await idle(page);
        await page.click(`${rowSelector('half')} .python-var-toggle`);
        await drag(page, 'half', 'level');
        await page.waitForFunction(() => [...window.app.files.values()].filter(entry => entry.python).length === 3);
        await idle(page);
        assert.equal(await page.locator('.modal-dialog-python-axis').count(), 0);
        sets = await datasets(page);
        assert.deepEqual(Object.keys(sets), ['Python · when', 'Python · when (2)', 'Python · when (3)']);
        assert.deepEqual([sets['Python · when (3)'].timeKind, sets['Python · when (3)'].rows, sets['Python · when (3)'].last], ['datetime', 300, START_MS + 598 * 500]);
        // A text index is not a signal's axis.
        await drag(page, 'by_name');
        await consoleHas(page, 'by_name cannot be drawn as a signal: its index is text, not time or numbers.');
        // Any other numeric index asks, with the index chosen.
        await drag(page, 'other');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.deepEqual(await axisOptions(page), [
            { name: 'index of other', note: 'its index', checked: true },
            { name: 'index (0, 1, 2…)', note: '', checked: false },
        ]);
        assert.equal(await page.locator('.python-axis-seconds input').isDisabled(), false);
        await page.click('.python-axis-confirm');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);
        sets = await datasets(page);
        assert.deepEqual({ ...sets['Python · other.index'], id: null }, {
            id: null, key: 'index:other:x', stale: false, variables: ['other'], timeName: 'other.index', timeKind: 'numeric', timeUnit: '', independent: true, rows: 3, first: 10, last: 40,
        });

        // numpy on a calendar file: t counts seconds, the plot shows the dates.
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['level'], 'numpy'), tankId)).ok, true);
        await run(page, 'up = sig["level"] + 1\n');
        await dragOver(page, 'up', 't');
        sets = await datasets(page);
        const calendar = Object.values(sets).find(set => set.key === 'loaded');
        assert.deepEqual([calendar.timeKind, calendar.timeName, calendar.rows, calendar.first, calendar.last], ['datetime', 'when', 600, START_MS, START_MS + 599 * 500]);
        assert.equal(await value(page, calendar.id, 'up', 9), 3);
        assert.deepEqual(errors, [], 'no page error (pandas)');
        await context.close();
    }

    // ── 8: with no file open ─────────────────────────────────────────────────
    {
        const { context, page, errors } = await openApp();
        await openPanel(page);
        await run(page, 'import numpy as np\nx = np.arange(5.0)\nsquare = x ** 2\n');
        await dragOver(page, 'square', 'x', { mouse: true });
        const sets = await datasets(page);
        assert.deepEqual(Object.keys(sets), ['Python · x']);
        assert.equal(await page.evaluate(() => window.app.activeFileId), sets['Python · x'].id, 'the first file is the active one');
        assert.deepEqual(await traces(page), [`${sets['Python · x'].id}:square`]);
        assert.equal(await page.evaluate(() => document.getElementById('drop-zone').classList.contains('active')), false);
        // The most a drag brings has its own limit, not a load's: at it, drawn;
        // past it (2 columns of 5 rows), said and not drawn.
        await page.evaluate(() => {
            window.app._pythonLoadMaxValuesForTest = 1;
            window.app._pythonPlotMaxValuesForTest = 10;
        });
        await run(page, 'x2 = np.arange(5.0) + 1\nfive = x2 * 3\n');
        await dragOver(page, 'five', 'x2');
        assert.ok((await datasets(page))['Python · x2'], 'as many numbers as the limit are drawn');
        await page.evaluate(() => { window.app._pythonPlotMaxValuesForTest = 9; });
        await run(page, 'x3 = np.arange(5.0) + 2\n');
        await dragOver(page, 'five', 'x3');
        await consoleHas(page, 'Not drawn: 5 rows are more than the app takes from Python at once (9 numbers in all)');
        assert.equal((await datasets(page))['Python · x3'], undefined);
        assert.deepEqual(errors, [], 'no page error (no file)');
        await context.close();
    }

    // ── 9: the time of an open file as the X axis ───────────────────────────
    {
        const { context, page, errors } = await openApp();
        const motorId = await addFile(page, motor());
        await openPanel(page);
        await run(page, 'import numpy as np\ny = np.arange(2000.0) * 2\nshort = np.arange(10.0)\n');
        assert.ok(!(await page.evaluate(() => window.app._pythonLoaded)), 'nothing was loaded into Python');

        // Offered, and chosen: the variable has as many values as the file has rows.
        await drag(page, 'y');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.equal(await page.locator('.modal-dialog-python-axis .modal-message').innerText(), 'What is it drawn over? A variable of the same length, the time of an open file with as many rows, or the row numbers.');
        assert.deepEqual(await axisOptions(page), [
            { name: 't', note: 'time of “motor.csv”', checked: true },
            { name: 'index (0, 1, 2…)', note: '', checked: false },
        ]);
        assert.match(await page.locator('.python-axis-hint').innerText(), /^The time of that file as the app shows it now.*nothing is loaded into Python\.$/);
        assert.equal(await page.locator('.python-axis-seconds input').isDisabled(), true, 'what a file\'s time is, is known');
        await page.click('.python-axis-confirm');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);
        const NAME = 'Python · t (motor.csv)';
        let sets = await datasets(page);
        assert.deepEqual(Object.keys(sets), [NAME], 'the dataset says whose time it is');
        const over = sets[NAME];
        assert.deepEqual({ ...over, id: null }, {
            id: null, key: `file:${motorId}`, stale: false, variables: ['y'], timeName: 't', timeKind: 'numeric', timeUnit: '', independent: false, rows: ROWS, first: 0, last: 39.98,
        }, 'a dataset on the file\'s own time, of its class');
        assert.equal(await value(page, over.id, 'y', 10), 20);
        assert.deepEqual(await traces(page), [`${over.id}:y`]);
        assert.deepEqual(await page.evaluate(() => window.app._pythonEngine().variables.map(item => item.name).sort()), ['short', 'y'], 'the time never went into Python');
        assert.ok(!(await page.evaluate(() => window.app._pythonLoaded)));
        // A variable of another length is not offered that file.
        await drag(page, 'short');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.deepEqual(await axisOptions(page), [{ name: 'index (0, 1, 2…)', note: '', checked: true }]);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);

        // Out of date when the file's time moves — not when its values do.
        await page.evaluate(id => window.app._updateFileTransform(id, { gain: 2 }), motorId);
        assert.equal(await page.locator('.python-stale').isHidden(), true, 'a gain does not move the time');
        assert.equal((await datasets(page))[NAME].stale, false);
        await page.evaluate(id => window.app._updateFileTransform(id, { timeShift: 5 }), motorId);
        assert.equal(await page.locator('.python-stale').isVisible(), true);
        assert.match(await page.locator('.python-stale-text').innerText(), /^A file these Python plots use, for their X axis or for a signal, has changed since\./);
        assert.equal(await page.locator('.python-stale-reload').innerText(), 'Refresh plots', 'nothing to load again or to run');
        assert.deepEqual(await rowBadge(page, over.id), { text: 'out of date', warning: true, hidden: false });
        assert.equal((await datasets(page))[NAME].first, 0, 'nothing is read again by itself');
        await page.click('.python-stale-reload');
        await page.waitForFunction(id => {
            const data = window.app.plotManager.files.get(id).data;
            return data.variables[data.metadata.timeName].data[0] === 5;
        }, over.id, { timeout: 60000 });
        await idle(page);
        sets = await datasets(page);
        assert.deepEqual([sets[NAME].first, sets[NAME].last, sets[NAME].rows, sets[NAME].stale], [5, 44.98, ROWS, false], 'the time as the file shows it now');
        assert.equal(await page.locator('.python-stale').isHidden(), true);
        assert.deepEqual(await rowBadge(page, over.id), { text: 'Python', warning: false, hidden: false });

        // Refreshed with nothing changed — the time read again, the same
        // values from Python — nothing is built again: a panel's analysis is
        // left as it is.
        const epoch = id => page.evaluate(fileId => window.app.plotManager.files.get(fileId).dataEpoch || 0, id);
        const built = await epoch(over.id);
        await page.click('.python-vars-refresh');
        await idle(page);
        assert.equal(await epoch(over.id), built, 'the same values: the dataset is not replaced');

        // A long read says how far it is, and Stop cancels it: Python stays.
        await page.evaluate(() => {
            const pm = window.app.plotManager;
            const original = pm._seenColumns.bind(pm);
            window.__seenColumns = pm._seenColumns;
            pm._seenColumns = async function* slow(id, names, options = {}) {
                for await (const chunk of original(id, names, { ...options, chunkRows: 50 })) {
                    await new Promise(resolve => setTimeout(resolve, 120));
                    if (options.signal?.aborted) {
                        const error = new Error('Aborted');
                        error.name = 'AbortError';
                        throw error;
                    }
                    yield chunk;
                }
            };
        });
        await page.click('.python-vars-refresh');
        await page.waitForFunction(() => /^Reading the time… \d+ %$/.test(document.querySelector('.python-status-text').textContent), null, { timeout: 30000 });
        assert.equal(await lightTurns(page), 'python-working', 'the light turns while the time is read');
        assert.equal(await page.locator('.python-btn-stop').isDisabled(), false);
        await page.click('.python-btn-stop');
        await consoleHas(page, `“${NAME}” stays as it was: Not drawn: reading the time of “motor.csv” was cancelled.`);
        await idle(page);
        assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'ready', 'Python was not stopped');
        assert.equal(await value(page, over.id, 'y', 10), 20);
        await page.evaluate(() => { window.app.plotManager._seenColumns = window.__seenColumns; });

        // A crop: the file has fewer rows than the variable has values.
        await page.evaluate(id => window.app._updateFileTransform(id, { cropStart: 10, cropEnd: 20 }), motorId);
        assert.equal(await page.locator('.python-stale').isVisible(), true);
        await page.click('.python-stale-reload');
        await consoleHas(page, `“${NAME}” stays as it was: y has 2,000 values and its X axis has `);
        await idle(page);
        const kept = Number((await consoleText(page)).match(/y has 2,000 values and its X axis has ([\d,]+)\./)[1].replace(/,/g, ''));
        assert.ok(kept > 400 && kept < 600, `the crop leaves ${kept} rows`);
        assert.equal((await datasets(page))[NAME].rows, ROWS, 'as it was');
        await run(page, `y = y[:${kept}]\n`);
        await page.click('.python-vars-refresh');
        await page.waitForFunction(([id, rows]) => {
            const data = window.app.plotManager.files.get(id).data;
            return data.variables[data.metadata.timeName].data.length === rows;
        }, [over.id, kept], { timeout: 60000 });
        await idle(page);
        sets = await datasets(page);
        assert.deepEqual([sets[NAME].first, sets[NAME].last, sets[NAME].stale], [15, 25, false], 'the rows of the crop, shifted as the file is');

        // The file whose time is in Python as the loaded `t` is not listed twice.
        assert.equal((await page.evaluate(id => window.app._pythonLoadFile(id, ['a'], 'numpy'), motorId)).ok, true);
        await idle(page);
        await drag(page, 'y');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.deepEqual(await axisOptions(page), [
            { name: 't', note: 'time loaded from “motor.csv”', checked: true },
            { name: 'index (0, 1, 2…)', note: '', checked: false },
        ]);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);

        // The file closed: the dataset stays, and says why it cannot be read again.
        await page.evaluate(id => window.app.removeFile(id, { confirmed: true }), motorId);
        assert.equal(Object.keys(await datasets(page)).includes(NAME), true, 'a snapshot outlives its file');
        await page.click('.python-vars-refresh');
        await consoleHas(page, `“${NAME}” stays as it was: The file “motor.csv”, whose time is the X axis, is no longer open.`);
        await idle(page);
        assert.equal(await value(page, over.id, 'y', 10), 20);
        assert.deepEqual(errors, [], 'no page error (the time of a file)');
        await context.close();
    }

    // A calendar file: a calendar axis.
    {
        const { context, page, errors } = await openApp();
        const tankId = await addFile(page, tank());
        await openPanel(page);
        await run(page, 'import numpy as np\nfilled = np.linspace(0.0, 1.0, 600)\n');
        await drag(page, 'filled');
        await page.waitForSelector('.modal-dialog-python-axis');
        assert.deepEqual(await axisOptions(page), [
            { name: 'when', note: 'time of “tank.csv”', checked: true },
            { name: 'index (0, 1, 2…)', note: '', checked: false },
        ]);
        await page.click('.python-axis-confirm');
        await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
        await idle(page);
        const set = (await datasets(page))['Python · when (tank.csv)'];
        assert.deepEqual([set.key, set.timeKind, set.timeName, set.rows, set.first, set.last], [`file:${tankId}`, 'datetime', 'when', 600, START_MS, START_MS + 599 * 500]);
        assert.equal(await value(page, set.id, 'filled', 599), 1);
        assert.deepEqual(errors, [], 'no page error (a calendar file)');
        await context.close();
    }

    // The same file in memory and in memory-saving mode: the same axis.
    {
        const payload = long();
        assert.ok(payload.buffer.length > 1024 * 1024, 'the file is over the threshold');
        const NAME = 'Python · t (long.csv)';
        const results = {};
        for (const mode of ['memory', 'lazy']) {
            const { context, page, errors } = await openApp();
            await page.evaluate(mb => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: mb }), mode === 'lazy' ? 1 : 4000);
            const id = await addFile(page, payload);
            assert.equal(await page.evaluate(fileId => !!window.app.plotManager.files.get(fileId).data._duckdb, id), mode === 'lazy', `the file is open ${mode === 'lazy' ? 'in memory-saving mode' : 'in memory'}`);
            await openPanel(page);
            await run(page, `import numpy as np\nv = np.arange(${LONG_ROWS}.0)\n`);
            await dragOver(page, 'v', 't');
            let set = (await datasets(page))[NAME];
            assert.deepEqual([set.key, set.timeKind, set.rows, set.first, set.last], [`file:${id}`, 'numeric', LONG_ROWS, 0, Number(((LONG_ROWS - 1) * 0.001).toFixed(3))], `${mode}: every row of the file`);
            if (mode === 'lazy') {
                const held = await page.evaluate(fileId => window.app.plotManager.files.get(fileId).data.variables.t.data.length, id);
                assert.ok(held < LONG_ROWS, `what the lazy file holds in memory is an overview (${held} rows): not what was read`);
            }
            const whole = await axisDigest(page, set.id);

            // As seen: cropped and shifted.
            await page.evaluate(fileId => window.app._updateFileTransform(fileId, { timeShift: 5, cropStart: 12.3456, cropEnd: 100.5 }), id);
            assert.equal(await page.locator('.python-stale').isVisible(), true);
            if (mode === 'lazy') {
                // Its rows are not counted until they are read: offered while
                // it may fit, not chosen, and the dialog says so.
                await drag(page, 'v');
                await page.waitForSelector('.modal-dialog-python-axis');
                assert.deepEqual(await axisOptions(page), [
                    { name: 't', note: 'time of “long.csv”', checked: false },
                    { name: 'index (0, 1, 2…)', note: '', checked: true },
                ]);
                await page.locator('.python-axis-option').first().click();
                assert.match(await page.locator('.python-axis-hint').innerText(), /its rows are counted when it is drawn\.$/);
                await page.keyboard.press('Escape');
                await page.waitForSelector('.modal-dialog-python-axis', { state: 'detached' });
                await idle(page);
            }
            await page.click('.python-stale-reload');
            await consoleHas(page, `“${NAME}” stays as it was: v has 150,000 values and its X axis has `);
            await idle(page);
            const rows = Number((await consoleText(page)).match(/v has 150,000 values and its X axis has ([\d,]+)\./)[1].replace(/,/g, ''));
            await run(page, `v = v[:${rows}]\n`);
            await page.click('.python-vars-refresh');
            await page.waitForFunction(([fileId, wanted]) => {
                const data = window.app.plotManager.files.get(fileId).data;
                return data.variables[data.metadata.timeName].data.length === wanted;
            }, [set.id, rows], { timeout: 120000 });
            await idle(page);
            set = (await datasets(page))[NAME];
            assert.equal(set.stale, false);
            results[mode] = { whole, rows, first: set.first, last: set.last, cropped: await axisDigest(page, set.id) };
            assert.deepEqual(errors, [], `no page error (${mode})`);
            await context.close();
        }
        assert.ok(results.lazy.rows > 80000 && results.lazy.rows < 90000, `the crop leaves ${results.lazy.rows} rows`);
        assert.deepEqual(results.lazy, results.memory, 'the same axis in both modes, bit for bit: whole, and cropped and shifted');
    }

    // ─── 10. A signal of a file paired with a Python variable ─────────────
    {
        const payload = long();
        const results = {};
        const setMode = (page, mode) => page.evaluate(async wanted => {
            const pm = window.app.plotManager;
            const id = document.querySelector('.layout-panel').dataset.id;
            const plot = pm.plots.get(id);
            if (plot) Object.assign(plot, { traces: [], phaseTraces: [], phasePending: { x: null, y: null, z: null, fileId: null } });
            await pm.setModeAsync(id, wanted);
        }, mode);
        const dropSignal = (page, name) => page.evaluate(wanted => {
            const data = new DataTransfer();
            data.setData('application/x-openmodelica-variables', JSON.stringify({ type: 'variables', names: [wanted] }));
            document.querySelector('.layout-panel').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        }, name);
        const state = page => page.evaluate(() => {
            const plot = window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id);
            return {
                pairs: plot.phaseTraces.map(({ x, y, z, fileId }) => ({ x, y, z, fileId })),
                pending: { x: plot.phasePending.x, fileId: plot.phasePending.fileId },
                slots: { x: plot.stateSlots?.x, fileId: plot.stateSlots?.fileId },
            };
        });
        const pairs = async (page, count) => {
            await page.waitForFunction(n => window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id).phaseTraces.length === n, count, { timeout: 60000 });
            await idle(page);
            return (await state(page)).pairs;
        };
        /** Every row of the pair: y = x² + 1, and a digest of x. */
        const check = (page, pair) => page.evaluate(({ x, y, fileId }) => {
            const { variables } = window.app.plotManager.files.get(fileId).data;
            const [a, b] = [variables[x].data, variables[y].data];
            let wrong = 0;
            let sum = 0;
            for (let i = 0; i < a.length; i++) {
                if (b[i] !== a[i] * a[i] + 1) wrong++;
                sum = (sum * 31 + a[i]) % 1000003;
            }
            return { rows: a.length, wrong, sum };
        }, pair);
        for (const mode of ['memory', 'lazy']) {
            const { context, page, errors } = await openApp();
            await page.evaluate(mb => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: mb }), mode === 'lazy' ? 1 : 4000);
            const id = await addFile(page, payload);
            assert.equal(await page.evaluate(fileId => !!window.app.plotManager.files.get(fileId).data._duckdb, id), mode === 'lazy');
            await openPanel(page);
            assert.equal((await page.evaluate(fileId => window.app._pythonLoadFile(fileId, ['v'], 'numpy'), id)).ok, true);
            await idle(page);
            await run(page, 'w = sig["v"]**2 + 1\n');

            // X of the file, Y of Python.
            await setMode(page, 'phase2d');
            await dropSignal(page, 'v');
            await page.waitForFunction(() => window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id).phasePending.x === 'v');
            await dragOver(page, 'w', 't');
            const [pair] = await pairs(page, 1);
            const python = Object.values(await datasets(page))[0];
            assert.deepEqual(pair, { x: 'v', y: 'w', z: null, fileId: python.id }, `${mode}: the pair is in the Python dataset`);
            const first = await check(page, pair);
            assert.deepEqual([first.rows, first.wrong], [LONG_ROWS, 0], `${mode}: every row, each with its own`);
            assert.ok(await page.evaluate(() => {
                const plot = window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id);
                return plot.div.data[0].x.length > 10 && plot.div.data[0].y.length > 10;
            }), 'and it is drawn');

            // X of Python, Y of the file; the column is there already.
            await setMode(page, 'correlation');
            await dragOver(page, 'w', 't');
            await page.waitForFunction(() => window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id).phasePending.x === 'w');
            await dropSignal(page, 'v');
            assert.deepEqual(await pairs(page, 1), [{ x: 'w', y: 'v', z: null, fileId: python.id }]);
            assert.deepEqual(Object.values(await datasets(page))[0].variables.sort(), ['v', 'w'], 'one copy of the signal');

            // The state variables of an animation, the same.
            await setMode(page, 'state-anim');
            await dropSignal(page, 'v');
            await dragOver(page, 'w', 't');
            assert.deepEqual((await state(page)).slots, { x: ['v', 'w'], fileId: python.id });

            // The signal changes in its file: said, and Refresh reads it again.
            await page.evaluate(fileId => window.app._updateFileTransform(fileId, { gain: 2 }), id);
            assert.equal(Object.values(await datasets(page))[0].stale, true);
            assert.equal((await page.evaluate(fileId => window.app._pythonLoadFile(fileId, ['v'], 'numpy'), id)).ok, true);
            await run(page, 'w = sig["v"]**2 + 1\n');
            await page.click('.python-vars-refresh');
            await page.waitForFunction(fileId => window.app.plotManager.files.get(fileId).data.variables.v.data[1] === 2, python.id, { timeout: 60000 });
            await idle(page);
            const again = await check(page, pair);
            assert.deepEqual([again.rows, again.wrong], [LONG_ROWS, 0], `${mode}: both read again`);
            assert.equal(Object.values(await datasets(page))[0].stale, false);
            results[mode] = { first, again };

            // Another file, of other rows: said, and the X still waits.
            const motorId = await addFile(page, motor());
            await page.evaluate(fileId => window.app.setActiveFile(fileId), motorId);
            await setMode(page, 'phase2d');
            await dropSignal(page, 'a');
            await page.waitForFunction(() => window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id).phasePending.x === 'a');
            await page.evaluate(fileId => window.app.setActiveFile(fileId), id);
            for (const drop of [() => dropSignal(page, 'v'), () => dragOver(page, 'w', 't')]) {
                await drop();
                await page.getByText('The two signals come from different files').waitFor();
                await page.keyboard.press('Escape');
                await page.getByText('The two signals come from different files').waitFor({ state: 'detached' });
                await idle(page);
                const now = await state(page);
                assert.deepEqual([now.pairs, now.pending], [[], { x: 'a', fileId: motorId }]);
            }
            assert.deepEqual(errors, [], `no page error (${mode})`);
            await context.close();
        }
        assert.deepEqual(results.lazy, results.memory, 'the same values in both modes');
    }

    console.log('e2e python-plot: ok');
} finally {
    await browser.close();
    await server.close();
}
