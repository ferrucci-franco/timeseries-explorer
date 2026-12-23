// A file and its signals, changed by an AI assistant (src/ai/commands.js,
// stage 5e) in the real app, as a user who cannot click the file list would
// have it done:
//
//   - set_file_transform: a row index instead of the file's time, its step
//     (one of the list, a custom one), shown as seconds or as a calendar from
//     an origin, and back; a time axis of seconds shown as a duration or a
//     calendar; AM/PM on a date-time file; what each refuses.
//   - set_file: the active file, the Reload button's mode, the gap marks' Δt
//     and factor, the time axis' row index as a signal, the live update's
//     view policies (live update itself is the desktop's: refused here), a
//     sheet of a file that is no workbook refused; a reload in the browser,
//     whose notice comes back in app_notices instead of a dialog to close.
//   - set_variable: a unit, the sign inverted (the statistics follow, in
//     memory and in memory-saving mode alike), a formula edited and renamed,
//     a bad formula refused, a file's own signal kept by its name.
//   - set_app_options' variable_list: the buttons above the list.
//   - a notice (Modal.alert) the app shows while a command runs comes back
//     in the answer's app_notices, and no dialog waits for a click.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-file-variables`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 60000; // 1.2 MB: past a 1 MB limit, opened lazily
const lines = ['t,a,b'];
for (let i = 0; i < ROWS; i++) {
    const t = i * 0.5;
    lines.push([t, (1 + Math.sin(i / 40)).toFixed(6), (i % 17).toFixed(1)].join(','));
}
const numericFile = { name: 'ai-filevars.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const dateLines = ['time,p'];
for (let i = 0; i < 200; i++) dateLines.push(`${new Date(Date.UTC(2024, 0, 1, 0, i)).toISOString().slice(0, 19)}Z,${i}`);
const dateFile = { name: 'ai-filevars-dates.csv', mimeType: 'text/csv', buffer: Buffer.from(dateLines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';
const close = (actual, expected, what, tol = 1e-9) => assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${what}: ${actual} vs ${expected}`);

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

async function openApp(mode, files) {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    if (mode === 'lazy') {
        await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    }
    for (const file of files) {
        const before = await page.evaluate(() => window.app.plotManager.files.size);
        await page.setInputFiles('#file-input', [file]);
        await page.waitForFunction(n => window.app.plotManager.files.size > n && [...window.app.plotManager.files.values()].every(f => f.data), before, { timeout: 120000 });
    }
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${mode}: ${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${mode}: ${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.error;
    };
    return { page, errors, call, ok, refused };
}

// The signals: the same in both modes.
async function variables(mode) {
    const { page, errors, ok, refused } = await openApp(mode, [numericFile]);
    const state = await ok('get_state', {});
    const f = state.files[0].id;
    assert.equal(state.files[0].mode, mode, `${mode}: the mode asked ${JSON.stringify(state.files[0])}`);
    const before = (await ok('describe_signal', { signal: { file: f, name: 'a' }, stats: true })).stats;
    let v = await ok('set_variable', { signal: { file: f, name: 'a' }, unit: 'mV' });
    assert.equal(v.unit, 'mV');
    assert.match(v.note || '', /"mV" now shows on every axis.*your guess/, 'a unit is said to be shown as a fact');
    assert.equal((await ok('describe_signal', { signal: { file: f, name: 'a' } })).unit, 'mV');
    v = await ok('set_variable', { signal: { file: f, name: 'a' }, invert_sign: true });
    assert.equal(v.inverted, true);
    const after = (await ok('describe_signal', { signal: { file: f, name: 'a' }, stats: true })).stats;
    close(after.mean, -before.mean, `${mode}: the mean follows the sign`);
    close(after.max, -before.min, `${mode}: the max is the old min`);
    v = await ok('set_variable', { signal: { file: f, name: 'a' }, invert_sign: false, unit: '' });
    assert.deepEqual([v.inverted, v.unit], [false, '']);
    assert.equal(v.note, undefined, 'the file\'s own unit back: nothing to say');
    await refused('set_variable', { signal: { file: f, name: 'a' }, rename: 'alpha' }, 'not_renamable');
    await refused('set_variable', { signal: { file: f, name: 'a' }, formula: 'b' }, 'not_available');
    await refused('set_variable', { signal: { file: f, name: 't' }, invert_sign: true }, 'signal_is_time_axis');
    await refused('set_variable', { signal: { file: f, name: 'a' } }, 'invalid_arguments');
    // A formula: edited, renamed, then a bad one refused.
    await ok('create_formula', { file: f, name: 'twice', formula: 'a * 2' });
    v = await ok('set_variable', { signal: { file: f, name: 'twice' }, formula: 'a * 3' });
    assert.equal(v.formula, 'a * 3');
    const thrice = (await ok('describe_signal', { signal: { file: f, name: 'twice' }, stats: true })).stats;
    close(thrice.mean, 3 * before.mean, `${mode}: the edited formula`, 1e-6);
    v = await ok('set_variable', { signal: { file: f, name: 'twice' }, rename: 'thrice' });
    assert.equal(v.name, 'thrice');
    const names = (await ok('list_variables', { file: f })).variables.map(x => x.name);
    assert.ok(names.includes('thrice') && !names.includes('twice'), JSON.stringify(names));
    await refused('set_variable', { signal: { file: f, name: 'thrice' }, formula: 'a * nope(' }, 'formula_error');
    await refused('set_variable', { signal: { file: f, name: 'thrice' }, rename: 'b' }, 'name_taken');
    await refused('set_variable', { signal: { file: f, name: 'thrice' }, rename: 'a`b' }, 'invalid_arguments');
    assert.equal((await ok('describe_signal', { signal: { file: f, name: 'thrice' } })).name, 'thrice', 'the failed edit left it as it was');
    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return { before: [before.mean, before.min, before.max], thrice: thrice.mean };
}

try {
    const memory = await variables('memory');
    const lazy = await variables('lazy');
    for (let k = 0; k < 3; k++) close(lazy.before[k], memory.before[k], `the statistics ${k}`);
    close(lazy.thrice, memory.thrice, 'the edited formula', 1e-9);
    console.log('e2e ai-file-variables: memory and lazy answer the same');

    // ─── The time axis and the file's own actions ──────────────────────
    const { page, errors, ok, refused } = await openApp('memory', [numericFile, dateFile]);
    let state = await ok('get_state', {});
    const [num, dates] = state.files.map(file => file.id);

    let t = (await ok('set_file_transform', { file: num, numeric_display: 'duration' })).transform;
    assert.deepEqual([t.time_source, t.numeric_display], ['file', 'duration']);
    t = (await ok('set_file_transform', { file: num, numeric_display: 'calendar', origin: '2024-03-01T08:00:00' })).transform;
    assert.deepEqual([t.numeric_display, t.origin], ['calendar', '2024-03-01T08:00:00']);
    let time = (await ok('get_state', {})).files.find(file => file.id === num).time;
    assert.equal(time.kind, 'calendar', JSON.stringify(time));
    assert.equal(Date.parse(time.start), Date.UTC(2024, 2, 1, 8), JSON.stringify(time));
    t = (await ok('set_file_transform', { file: num, origin: '2024-03-02 08:00' })).transform;
    assert.equal(t.origin, '2024-03-02T08:00:00');
    await refused('set_file_transform', { file: num, origin: '2024-02-30T00:00' }, 'invalid_arguments');
    await refused('set_file_transform', { file: num, clock: 'ampm' }, 'not_available');
    await refused('set_file_transform', { file: num, index_step: '1hour' }, 'not_available');
    await refused('set_file_transform', { file: num, numeric_display: 'seconds', time_source: 'row_index' }, 'invalid_arguments');
    t = (await ok('set_file_transform', { file: num, numeric_display: 'seconds' })).transform;
    assert.equal(t.numeric_display, 'seconds');
    t = (await ok('set_file_transform', { file: num, time_source: 'row_index' })).transform;
    assert.deepEqual([t.time_source, t.index_step], ['row_index', 'index']);
    await refused('set_file_transform', { file: num, show_as: 'seconds' }, 'not_available');
    t = (await ok('set_file_transform', { file: num, index_step: '1minute', show_as: 'seconds' })).transform;
    assert.deepEqual([t.index_step, t.show_as], ['1minute', 'seconds']);
    time = (await ok('get_state', {})).files.find(file => file.id === num).time;
    assert.equal(time.end, (ROWS - 1) * 60, `a minute a row: ${JSON.stringify(time)}`);
    t = (await ok('set_file_transform', { file: num, index_step: 'custom', custom_step: { value: 250, unit: 'ms' } })).transform;
    assert.deepEqual([t.index_step, t.custom_step], ['custom', '250 ms']);
    time = (await ok('get_state', {})).files.find(file => file.id === num).time;
    close(time.end, (ROWS - 1) * 0.25, 'a quarter second a row');
    t = (await ok('set_file_transform', { file: num, show_as: 'calendar', origin: '2025-06-01T00:00:00' })).transform;
    assert.deepEqual([t.show_as, t.origin], ['calendar', '2025-06-01T00:00:00']);
    t = (await ok('set_file_transform', { file: num, time_source: 'file' })).transform;
    assert.equal(t.time_source, 'file');
    assert.ok(!('index_step' in t), JSON.stringify(t));
    t = (await ok('set_file_transform', { file: dates, clock: 'ampm' })).transform;
    assert.deepEqual([t.time_display, t.clock], ['calendar', 'ampm']);
    await refused('set_file_transform', { file: dates, numeric_display: 'duration' }, 'not_available');

    // set_file
    let out = await ok('set_file', { file: num, active: true });
    assert.equal(out.active, true);
    assert.equal(await page.evaluate(() => window.app.plotManager.activeFileId), num);
    out = await ok('set_file', { file: num, reload_mode: 'new_version' });
    assert.equal(out.reload_mode, 'new_version');
    assert.equal(await page.evaluate(() => document.getElementById('reload-as-version-toggle')?.checked ?? null) !== false, true);
    out = await ok('set_file', { file: num, reload_mode: 'replace', gaps: { dt: 2, factor: 3 } });
    assert.deepEqual(out.gaps, { dt: 2, factor: 3 });
    out = await ok('set_file', { file: num, gaps: { dt: 0 } });
    assert.equal(out.gaps.dt, 'from the file');
    out = await ok('set_file', { file: num, time_axis_signal: 'index' });
    assert.equal(out.time_axis_signal.kind, 'index');
    const listed = (await ok('list_variables', { file: num })).variables.map(x => x.name);
    assert.ok(listed.includes(out.time_axis_signal.name), JSON.stringify(listed));
    await refused('set_file', { file: num, sheet: 'Sheet2' }, 'not_available');
    await refused('set_variable', { signal: { file: num, name: 'a' }, transpose: true }, 'not_available');
    await refused('convert_to_parquet', { path: '/tmp/big.csv' }, 'not_available_web');
    await refused('open_file', { path: '/tmp/run.json', workspace: true }, 'not_available_web');
    await refused('set_file', { file: num, live: { on: true } }, 'not_available');
    await refused('set_file', { file: num, as_new_version: true }, 'invalid_arguments');
    out = await ok('set_file', { file: num, live: { x: 'sliding', window_s: 30, y: 'keep', phase: 'autoscale', interval_s: 10 } });
    assert.deepEqual(out.live, { on: false, interval_s: 10, x: 'sliding', window_s: 30, y: 'keep', phase: 'autoscale' });
    out = await ok('set_file', { file: num, live: { x: 'autoscale', y: 'expand' } });
    assert.deepEqual([out.live.x, out.live.y, out.live.window_s], ['autoscale', 'expand', undefined]);
    // A reload in the browser: what the app says comes back, no dialog waits.
    out = await ok('set_file', { file: dates, reload: true });
    assert.equal(out.active, true);
    assert.equal(await page.evaluate(() => window.app.plotManager.activeFileId), dates);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.modal-dialog-alert').length), 0, 'no notice left to close');
    console.log(`reload: ${JSON.stringify(out)}`);

    // The buttons above the variable list.
    await ok('set_file', { file: num, active: true });
    let options = (await ok('set_app_options', { variable_list: { numeric_only: true, alphabetical: true, descriptions: true, point_counts: false, filter: 'b' } })).options.variable_list;
    assert.deepEqual(options, { descriptions: true, point_counts: false, numeric_only: true, alphabetical: true, filter: 'b' });
    const shown = await page.evaluate(() => ({
        numeric: document.getElementById('toggle-numeric-only').classList.contains('active'),
        counts: document.getElementById('sidebar').classList.contains('hide-point-counts'),
        leaves: [...document.querySelectorAll('#variables-tree .tree-leaf, #variables-tree [data-var-name]')].map(el => el.dataset.varName || el.textContent.trim()),
    }));
    assert.deepEqual([shown.numeric, shown.counts], [true, true], JSON.stringify(shown));
    options = (await ok('set_app_options', { variable_list: { filter: '', numeric_only: false, alphabetical: false, descriptions: false, point_counts: true, expand: 'none' } })).options.variable_list;
    assert.deepEqual(options, { descriptions: false, point_counts: true, numeric_only: false, alphabetical: false, filter: '' });
    await ok('set_app_options', { variable_list: { expand: 'all' } });

    // A notice the app shows while a command runs comes back in the answer,
    // and no dialog waits for a click.
    const answer = await page.evaluate(async () => {
        const { default: Modal } = await import('/src/ui/modal.js');
        const original = window.app.expandAllTree;
        window.app.expandAllTree = function () { original.call(this); Modal.alert('Heads up', '<b>Done</b> twice', { html: true }); };
        try {
            return await window.app._aiRunner().call('set_app_options', { variable_list: { expand: 'all' } }, { client: 'Test Assistant', connection: 'conn-1' });
        } finally {
            window.app.expandAllTree = original;
        }
    });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.app_notices, [{ title: 'Heads up', text: 'Done twice' }]);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.modal-dialog-alert').length), 0, 'no notice left to close');
    // Outside a command, the dialog is shown as ever.
    await page.evaluate(async () => {
        const { default: Modal } = await import('/src/ui/modal.js');
        Modal.alert('Plain', 'shown');
    });
    await page.waitForSelector('.modal-dialog-alert', { timeout: 5000 });
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('AI file and variables e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
