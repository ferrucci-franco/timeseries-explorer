// What a user who has neither keyboard nor mouse asks an AI assistant for, by
// voice, and the assistant does through the commands (src/ai/commands.js) in
// the real app — the buttons that had no command before:
//
//   - set_app_options: the phone layout on and off; the window zoom and the
//     results kept on disk are refused plainly where they are not offered.
//   - set_view "legend": the small button at the corner of an overlay legend.
//   - copy_to_clipboard: the cursors' readout and a curve fit's result, by
//     their copy buttons; a plot with neither says what is missing.
//   - show_help: the Help on a topic (its text comes back, to be read
//     aloud), the supported formats, the feedback form, the animated guide on
//     one demo, and "close" for whichever is open.
//   - save_view kind "file": a dataset made in the app, written as CSV after
//     the user says yes.
//   - run_data_tool: a filter started from past samples (x[−1], y[−1]), the
//     anchors and the restart gap; "edit" runs a tool again on the signal it
//     made, in place, as the ✎ of its row does.
//
// No file is picked: create_dataset makes the data, as a voice user can.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-voice`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();

const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label} (${a} vs ${b})`);

async function answerConfirm(page, { yes, expect }) {
    const dialog = await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await dialog.evaluate(el => el.querySelector('.modal-message')?.textContent || '');
    if (expect) assert.match(message, expect);
    await (await dialog.$(yes ? '.modal-btn-confirm' : '.modal-btn-cancel')).click();
    await page.waitForFunction(el => !el.isConnected, dialog, { timeout: 5000 });
}

try {
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC', acceptDownloads: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    const call = (name, args) => {
        const running = page.evaluate(
            ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
            { name, args, client: CLIENT },
        );
        running.catch(() => {});
        return running;
    };
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer).slice(0, 1500)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer).slice(0, 1500)}`);
        return answer.error;
    };
    const values = (fileId, name) => page.evaluate(({ fileId, name }) => {
        const v = window.app.plotManager.files.get(fileId)?.data?.variables?.[name];
        return v ? Array.from(v.data) : null;
    }, { fileId, name });

    // ─── Data, without a file picker ─────────────────────────────────────
    const made = await ok('create_dataset', {
        name: 'Voice',
        axis: { kind: 'seconds', duration_s: 2, rate_hz: 100 },
        signals: [
            { name: 'wave', formula: 'sin(2*pi*t)' },
            { name: 'ramp', formula: '3*t + 1' },
        ],
    });
    const file = made.file;
    let state = await ok('get_state', {});
    const plot = state.plots[0].id;
    await ok('add_signal', { plot, signals: [{ file, name: 'wave' }, { file, name: 'ramp' }] });

    // ─── App options a voice user cannot reach otherwise ─────────────────
    state = await ok('get_state', { detail: 'full' });
    assert.equal(state.options.phone_layout, false);
    assert.equal(state.options.window_zoom_percent, null, 'no window zoom in a browser');
    let options = await ok('set_app_options', { window_zoom: 'in' });
    assert.match(options.notes.join(' '), /desktop app/);
    assert.deepEqual(options.changed, []);
    options = await ok('set_app_options', { phone_layout: true });
    assert.deepEqual(options.changed, ['phone_layout']);
    assert.equal(options.options.phone_layout, true);
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('compact')), 'the phone layout is on screen');
    options = await ok('set_app_options', { phone_layout: false });
    assert.equal(options.options.phone_layout, false);
    assert.ok(!await page.evaluate(() => document.documentElement.classList.contains('compact')), 'and off again');
    assert.ok(!options.notes, 'a large screen goes back to the desktop layout with nothing to say');
    options = await ok('set_app_options', { clear_kept_results: true });
    assert.ok(options.changed.includes('clear_kept_results') || /kept/.test(options.notes.join(' ')), JSON.stringify(options));

    // ─── The legend's own button ─────────────────────────────────────────
    await page.waitForFunction(() => document.querySelector('.layout-panel .legend-toggle-btn'), null, { timeout: 20000 });
    const expanded = () => page.evaluate(() => document.querySelector('.layout-panel .legend-toggle-btn')?.getAttribute('aria-expanded'));
    let view = await ok('set_view', { plot, legend: 'hidden' });
    assert.equal(view.legend, 'hidden');
    assert.equal(await expanded(), 'false');
    view = await ok('set_view', { plot, legend: 'shown' });
    assert.equal(view.legend, 'shown');
    assert.equal(await expanded(), 'true');
    view = await ok('set_view', { plot, legend: 'shown' });
    assert.equal(view.legend, 'shown', 'asking again changes nothing');

    // ─── Copy buttons ────────────────────────────────────────────────────
    await refused('copy_to_clipboard', { plot, what: 'cursors' }, 'not_available');
    await ok('set_cursors', { plot, a: 0.25, b: 1.25, trace_a: { file, name: 'ramp' }, trace_b: { file, name: 'ramp' } });
    await page.evaluate(() => navigator.clipboard.writeText(''));
    let copy = await ok('copy_to_clipboard', { plot, what: 'cursors' });
    assert.equal(copy.copied, true);
    assert.equal(copy.text, undefined, 'the text goes to the clipboard, not to the assistant');
    const cursorText = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(cursorText, /1\.75|4\.75/, `the readout of ramp at the cursors: ${cursorText}`);
    await refused('copy_to_clipboard', { plot, what: 'results' }, 'not_available');

    const fit = await ok('create_plot', {});
    const fitPlot = fit.created[0];
    await ok('add_signal', { plot: fitPlot, signals: [{ file, name: 'ramp' }] });
    await ok('set_analysis', { plot: fitPlot, analysis: 'curve-fit', params: { fits: [{ signal: { file, name: 'ramp' }, model: 'linear' }] }, wait_s: 60 });
    await page.evaluate(() => navigator.clipboard.writeText(''));
    copy = await ok('copy_to_clipboard', { plot: fitPlot, what: 'results' });
    assert.equal(copy.copied, true);
    const fitText = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(fitText, /3(\.0+)?\b/, `the fit's slope is 3: ${fitText}`);

    // ─── Help, formats, feedback, guide ──────────────────────────────────
    let help = await ok('show_help', { what: 'help', topic: 'measure' });
    assert.equal(help.title, 'Measure and inspect');
    assert.ok(help.text.length > 200, 'the topic\'s text, to be read aloud');
    assert.ok(help.topics.includes('ai'));
    assert.equal(await page.evaluate(() => document.getElementById('help-topic-8')?.getAttribute('aria-selected')), 'true');
    help = await ok('show_help', { what: 'help', topic: 'ai' });
    assert.equal(help.title, 'AI: chat and your AI app');
    assert.match(help.text, /voice/i, 'the AI topic says how to work by voice');
    help = await ok('show_help', { what: 'close' });
    assert.equal(help.closed, true);
    assert.equal(await page.evaluate(() => !!document.querySelector('.help-backdrop')), false);
    help = await ok('show_help', { what: 'close' });
    assert.equal(help.closed, false);

    help = await ok('show_help', { what: 'formats' });
    assert.match(help.text, /CSV/);
    assert.ok(await page.evaluate(() => !!document.querySelector('.modal-dialog-supported-formats')), 'shown to the user, not turned into a notice');
    await ok('show_help', { what: 'close' });
    await page.waitForFunction(() => !document.querySelector('.modal-dialog-supported-formats'), null, { timeout: 5000 });

    await ok('show_help', { what: 'feedback' });
    assert.ok(await page.evaluate(() => !!document.querySelector('.feedback-dialog')));
    await ok('show_help', { what: 'close' });
    await page.waitForFunction(() => !document.querySelector('.feedback-dialog'), null, { timeout: 5000 });

    await refused('show_help', { what: 'guide', chapter: 'no-such-demo' }, 'invalid_arguments');
    help = await ok('show_help', { what: 'guide', chapter: 'fft' });
    assert.ok(help.chapters.includes('fft'));
    await page.waitForFunction(() => document.querySelector('.guide-x'), null, { timeout: 10000 });
    await ok('show_help', { what: 'close' });
    await refused('show_help', { what: 'formats', topic: 'ai' }, 'invalid_arguments');

    // The CSV options of a time series over several files: refused on one.
    const csv = await refused('export', { plot, format: 'csv', csv_boundary: 'mean' }, 'not_available');
    assert.match(csv.message, /several files/);

    // ─── A dataset made in the app, saved ────────────────────────────────
    await refused('save_view', { kind: 'file' }, 'invalid_arguments');
    let saving = call('save_view', { kind: 'file', file });
    await answerConfirm(page, { yes: false, expect: /Voice/ });
    assert.equal((await saving).error?.code, 'denied_by_user');
    const download = page.waitForEvent('download', { timeout: 20000 });
    saving = call('save_view', { kind: 'file', file, file_name: 'voice data' });
    await answerConfirm(page, { yes: true, expect: /a file made in the app/ });
    const saved = await saving;
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal(saved.result.saved, true);
    assert.equal((await download).suggestedFilename(), 'voice_data.csv', 'named as the app names a file');
    assert.equal(saved.result.file_name, 'voice_data.csv');

    // ─── The filter's past samples, anchors and restart gap ──────────────
    // y[n] = x[n] + 0.5·y[n−1], started from y[−1] = 2 and x[−1] = 0: the
    // first output is x[0] + 1 = 1 (sin 0 = 0).
    let tool = await ok('run_data_tool', {
        tool: 'filter', signal: { file, name: 'wave' }, output_name: 'from past',
        params: { manual: { b: [1], a: [1, -0.5] }, init: 'past', past: { x: [0], y: [2] } },
    });
    const wave = await values(file, 'wave');
    const past = await values(file, 'from past');
    near(past[0], wave[0] + 1, 1e-12, 'y[0] = x[0] + 0.5·y[−1]');
    near(past[1], wave[1] + 0.5 * past[0], 1e-12, 'then the recursion');
    await refused('run_data_tool', { tool: 'filter', signal: { file, name: 'wave' }, params: { manual: { b: [1], a: [1, -0.5] }, init: 'past' } }, 'invalid_arguments');
    await refused('run_data_tool', { tool: 'filter', signal: { file, name: 'wave' }, params: { manual: { b: [1], a: [1, -0.5] }, past: { x: [0], y: [2] } } }, 'invalid_arguments');
    tool = await ok('run_data_tool', {
        tool: 'filter', signal: { file, name: 'wave' }, output_name: 'centred',
        params: { manual: { b: [0.5, 0.5], a: [1] }, anchors: { da: 0, db: 1 }, restart_gap: 0 },
    });
    // Advanced by one sample (db − da = 1): (x[n+1] + x[n]) / 2, the last
    // sample left missing.
    const centred = await values(file, 'centred');
    near(centred[10], (wave[11] + wave[10]) / 2, 1e-12, 'the anchor advances the taps');
    assert.ok(Number.isNaN(centred[centred.length - 1]), 'past the last row: missing, not invented');

    // ─── Edit a made signal in place ─────────────────────────────────────
    tool = await ok('run_data_tool', { tool: 'movingAverage', signal: { file, name: 'wave' }, params: { window: 5 }, output_name: 'smooth' });
    const before = await values(file, 'smooth');
    const count = (await ok('list_variables', { file })).total;
    tool = await ok('run_data_tool', { tool: 'movingAverage', signal: { file, name: 'wave' }, params: { window: 21 }, edit: 'smooth' });
    assert.equal(tool.edited, 'smooth', 'the signal it replaced, by the name it had');
    const after = await values(file, 'smooth');
    assert.notDeepEqual(after, before, 'the wider window changed it');
    assert.equal((await ok('list_variables', { file })).total, count, 'in place: no new signal');
    await refused('run_data_tool', { tool: 'movingAverage', signal: { file, name: 'wave' }, params: { window: 5 }, edit: 'ramp' }, 'signal_not_found');

    // ─── Removals allowed in advance ─────────────────────────────────────
    // The box in the Assistant panel (and in the AI settings): what only
    // changes the app no longer asks; saving a file still does.
    await page.evaluate(() => window.app.openAiChat());
    const box = await page.waitForSelector('.ai-chat .ai-allow-removals-box, .ai-allow-removals-box', { timeout: 10000 });
    assert.equal(await box.isChecked(), false, 'off unless the user ticks it');
    await box.check();
    assert.equal(await page.evaluate(() => window.app._aiRemovalsAllowed()), true);
    const dialogs = () => page.evaluate(() => document.querySelectorAll('.modal-dialog-ai').length);
    const removed = await ok('remove_plot', { plot: fitPlot });
    assert.equal(await dialogs(), 0, 'no question');
    assert.ok(removed, JSON.stringify(removed));
    const logged = await page.evaluate(() => window.app._aiLog[0]);
    assert.equal(logged.command, 'remove_plot');
    assert.deepEqual(logged.asked.map(q => [q.answer, q.in_advance]), [['yes', true]], 'the log says it was allowed in advance');
    await ok('delete_variable', { signal: { file, name: 'centred' } });
    assert.equal(await values(file, 'centred'), null, 'deleted without a question');
    saving = call('save_view', { kind: 'file', file });
    await answerConfirm(page, { yes: false, expect: /Voice/ });
    assert.equal((await saving).error?.code, 'denied_by_user', 'saving a file still asks');
    await box.uncheck();
    const clearing = call('clear_plot', { plot });
    await answerConfirm(page, { yes: false });
    assert.equal((await clearing).error?.code, 'denied_by_user', 'unticked: it asks again');

    assert.deepEqual(errors, []);
    console.log('e2e ai-voice ok');
} finally {
    await browser.close();
    await server.close();
}
