// The stage 2f commands an AI assistant calls (src/ai/commands.js), run in the
// real app on the same CSV open in memory and in memory-saving (lazy) mode:
//
//   - get_cursors reads the A|B cursor box as numbers: off until set_cursors
//     turns the cursors on; A and B placed on the axis read the signal there,
//     with Δx, Δy, the slope and 1/Δx as the box shows them; a position past
//     the signal's end is moved to it, as a drag is; a signal not drawn is
//     refused; on a lazy file the cursors read the file's rows (the answer
//     says so), the same at any zoom; in an FFT plot the spectrum's cursors read frequency and period;
//     enabled false turns them off.
//   - export asks the user first (No: nothing is written), then hands the
//     file to the download: a PNG of the plot, its CSV with every row (a lazy
//     file's too, not the overview), under the name asked;
//   - save_view asks, then writes the view (JSON) or, in memory, the project;
//     on a lazy file a project is refused at once (not_available_in_mode)
//     (ZIP);
//   - open_file opens an example with no question (a project example: asked in
//     the assistant's dialog, not the app's), and refuses a path in the
//     browser (the desktop app opens paths);
//   - the activity log of the AI dialog: a line per call, the last ten until
//     "Show all"; opened, what the assistant sent, what the user was asked and
//     answered, and exactly what went back (a picture as a picture); an entry
//     opened stays open as calls arrive; Clear empties it.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-view`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 40000; // over 1 MB, so the lazy run opens it in memory-saving mode
const DT = 0.01;
const lines = ['t,line,wave,flat'];
for (let i = 0; i < ROWS; i++) {
    const t = i * DT;
    lines.push([t.toFixed(2), (2 * t + 1).toFixed(6), Math.sin(2 * Math.PI * 5 * t).toFixed(6), 3].join(','));
}
const file = { name: 'ai-view.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';
const close = (actual, expected, what, tol = 1e-6) => assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${what}: ${actual} vs ${expected}`);

async function answerConfirm(page, { yes, expect }) {
    await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await page.evaluate(() => document.querySelector('.modal-dialog-ai .modal-message')?.textContent || '');
    if (expect) assert.match(message, expect);
    await page.click(`.modal-dialog-ai ${yes ? '.modal-btn-confirm' : '.modal-btn-cancel'}`);
    await page.waitForFunction(() => !document.querySelector('.modal-dialog-ai'), null, { timeout: 5000 });
}

// A command that asks first: answered in the dialog; with yes, the download it
// hands to the browser is caught and read.
async function asked(page, call, name, args, { yes, expect }) {
    const download = yes ? page.waitForEvent('download', { timeout: 120000 }) : null;
    const pending = call(name, args);
    await answerConfirm(page, { yes, expect });
    const answer = await pending;
    if (!yes) return { answer };
    const got = await download;
    const bytes = await (await import('node:fs/promises')).readFile(await got.path());
    return { answer, name: got.suggestedFilename(), bytes };
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

async function openApp(mode) {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    if (mode === 'lazy') {
        await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    }
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const lazy = await page.evaluate(() => !![...window.app.plotManager.files.values()][0].data._duckdb);
    assert.equal(lazy, mode === 'lazy', `${mode}: the file opened in the mode asked`);
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    return { page, errors, call };
}

async function activityLog(page, call, plot) {
    // A picture of a plot goes out at the widest level only.
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'python'));
    // A pane the plot has not: named, with where a scatter is drawn (#584).
    let missing = await call('capture_plot', { plot, chart: 'scatter' });
    assert.equal(missing.error?.code, 'chart_not_found', JSON.stringify(missing));
    assert.match(missing.error.message, /A scatter is a 2D plot with no analysis/);
    const shot = await call('capture_plot', { plot });
    assert.ok(shot.ok, JSON.stringify(shot));
    const status = { enabled: true, running: true, port: 8977, token: 't', url: 'http://127.0.0.1:8977/mcp' };
    await page.evaluate((status) => {
        window.omvDesktop = {
            ai: {
                getStatus: async () => status, setEnabled: async () => status, newToken: async () => status,
                clients: async () => ({ 'claude-code': { state: 'not-connected' }, 'claude-desktop': { state: 'not-connected' } }),
            },
        };
        window.app._aiStatus = status;
        window.app.openAiSettings();
    }, status);
    // What the assistants did: a link at the settings' foot, with the count, to its own dialog.
    await page.waitForSelector('#ai-activity-open');
    assert.match(await page.textContent('#ai-activity-open'), /What the assistants did \(\d+\)/);
    await page.click('#ai-activity-open');
    await page.waitForSelector('.ai-log-dialog #ai-activity-log li details', { timeout: 5000 });
    const lines = () => page.$$eval('#ai-activity-log > li', list => list.map(li => li.querySelector('summary')?.textContent || li.textContent));
    let shown = await lines();
    assert.equal(shown.length, 10, 'the last ten');
    assert.match(shown[0], /Test Assistant · capture_plot · done/);
    const total = await page.evaluate(() => window.app._aiLog.length);
    assert.ok(total > 10, `${total} calls logged`);
    assert.match(await page.textContent('.ai-log-show-all'), new RegExp(`\\(${total}\\)`));
    // The picture that went back is in the log.
    await page.click('#ai-activity-log > li:first-child summary');
    await page.waitForSelector('#ai-activity-log > li:first-child .ai-log-body', { timeout: 5000 });
    assert.equal(await page.$eval('#ai-activity-log > li:first-child .ai-log-image', img => img.naturalWidth > 0), true);
    const answerText = await page.textContent('#ai-activity-log > li:first-child .ai-log-answer');
    const { images, ...rest } = shot;
    assert.deepEqual(JSON.parse(answerText), rest, 'the answer, exactly as it went back');
    assert.equal(JSON.parse(await page.textContent('#ai-activity-log > li:first-child .ai-log-args')).plot, plot);
    // A new call: the entry opened stays open, a line lower.
    await call('get_state', {});
    assert.equal(await page.$eval('#ai-activity-log > li:nth-child(2) details', d => d.open), true);
    // All of them: the export the user said no to, with the question and the no.
    await page.click('.ai-log-show-all');
    shown = await lines();
    assert.equal(shown.length, total + 1);
    const denied = shown.findIndex(line => /export · not done: denied_by_user/.test(line));
    assert.ok(denied >= 0, shown.join('\n'));
    assert.match(shown[denied], /asked you/);
    await page.click(`#ai-activity-log > li:nth-child(${denied + 1}) summary`);
    await page.waitForSelector(`#ai-activity-log > li:nth-child(${denied + 1}) .ai-log-body`, { timeout: 5000 });
    assert.match(await page.textContent(`#ai-activity-log > li:nth-child(${denied + 1}) .ai-log-asked`), /— no/);
    const saved = shown.findIndex(line => /export · done · asked you/.test(line));
    await page.click(`#ai-activity-log > li:nth-child(${saved + 1}) summary`);
    await page.waitForSelector(`#ai-activity-log > li:nth-child(${saved + 1}) .ai-log-body`, { timeout: 5000 });
    assert.match(await page.textContent(`#ai-activity-log > li:nth-child(${saved + 1}) .ai-log-asked`), /— yes/);
    // The log copied is JSON, pictures by their size.
    const copied = JSON.parse(await page.evaluate(() => window.app._aiLogExport()));
    assert.equal(copied.length, total + 1);
    assert.ok(copied[1].images[0].bytes > 0 && !('data' in copied[1].images[0]));
    await page.click('.ai-log-actions button:last-child');
    assert.deepEqual(await lines(), ['None yet.']);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ai-log-dialog'));
    await page.keyboard.press('Escape');
    await page.evaluate(() => { delete window.omvDesktop; });
}

async function scenario(mode) {
    const { page, errors, call } = await openApp(mode);
    const out = {};
    let answer = await call('add_signal', { plot: 'active', signals: [{ name: 'line' }, { name: 'flat' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    const plot = answer.result.plot;

    // ─── cursors ──────────────────────────────────────────────────────
    answer = await call('get_cursors', { plot });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.enabled, false, 'off until turned on');

    answer = await call('set_cursors', { plot, a: 10, b: 20, trace_a: { name: 'line' }, trace_b: { name: 'line' } });
    assert.ok(answer.ok, JSON.stringify(answer));
    let r = answer.result;
    assert.equal(r.enabled, true);
    assert.deepEqual(r.a.signal.name, 'line');
    assert.equal(r.a.x, 10);
    assert.equal(r.b.x, 20);
    close(r.a.y, 21, 'A reads the line');
    close(r.b.y, 41, 'B reads the line');
    close(r.dx, 10, 'Δx');
    close(r.dy, 20, 'Δy');
    close(r.slope, 2, 'slope');
    close(r.inverse_dx, 0.1, '1/Δx');
    assert.equal(r.inverse_dx_unit, '', 'an axis with no unit: none, as the box shows');
    if (mode === 'lazy') {
        // The rows around each cursor, read from the file.
        assert.equal(r.values_from, 'file');
        assert.equal(r.note, undefined);
    } else {
        assert.equal(r.values_from, undefined);
    }
    // The box on screen says the same.
    const box = await page.evaluate(() => document.querySelector('.cursor-info-values')?.textContent || '');
    assert.match(box, /21/);
    out.cursors = { a: r.a, b: r.b, dx: r.dx, dy: r.dy, slope: r.slope };

    // The readings do not depend on the zoom (Codex re-audit M4): on "wave"
    // (5 Hz, thinned to the screen on a lazy file seen whole), between rows,
    // read whole, zoomed in on A and zoomed back out, they are the file's.
    {
        const csvValue = (i) => Number(Math.sin(2 * Math.PI * 5 * i * DT).toFixed(6));
        const expected = (x) => {
            const i = Math.floor(x / DT + 1e-9);
            return csvValue(i) + (csvValue(i + 1) - csvValue(i)) * ((x - i * DT) / DT);
        };
        const aX = 100.013;
        const bX = 233.377;
        answer = await call('create_plot', {});
        const wavePlot = answer.result?.created?.[0];
        assert.ok(wavePlot, JSON.stringify(answer));
        answer = await call('add_signal', { plot: wavePlot, signals: [{ name: 'wave' }] });
        assert.ok(answer.ok, JSON.stringify(answer));
        const readings = [];
        for (const range of [{ full: true }, { start: aX - 0.05, end: aX + 0.05 }, { full: true }]) {
            answer = await call('set_x_range', { plot: wavePlot, range });
            assert.ok(answer.ok, JSON.stringify(answer));
            answer = await call('set_cursors', { plot: wavePlot, a: aX, b: bX, trace_a: { name: 'wave' }, trace_b: { name: 'wave' } });
            assert.ok(answer.ok, JSON.stringify(answer));
            const reading = answer.result;
            if (mode === 'lazy') assert.equal(reading.values_from, 'file', 'the file\'s rows');
            close(reading.a.y, expected(aX), `A on wave, ${JSON.stringify(range)}`, 1e-9);
            close(reading.b.y, expected(bX), `B on wave, ${JSON.stringify(range)}`, 1e-9);
            readings.push([reading.a.y, reading.b.y, reading.dy]);
        }
        assert.deepEqual(readings[1], readings[0], 'zoomed in: the same A, B and Δy');
        assert.deepEqual(readings[2], readings[0], 'zoomed back out: the same A, B and Δy');
        const removing = call('remove_plot', { plot: wavePlot });
        await answerConfirm(page, { yes: true });
        answer = await removing;
        assert.ok(answer.ok, JSON.stringify(answer));
    }

    // B on another signal; A past the end is moved to it.
    answer = await call('set_cursors', { plot, a: 1e6, trace_b: { name: 'flat' } });
    r = answer.result;
    // To the file's last row, in memory and on a lazy file alike.
    close(r.a.x, (ROWS - 1) * DT, 'A clamped to the end');
    assert.equal(r.b.signal.name, 'flat');
    close(r.b.y, 3, 'B reads flat');
    answer = await call('get_cursors', { plot });
    assert.deepEqual(answer.result.a, r.a, 'get_cursors reads what set_cursors left');

    answer = await call('set_cursors', { plot, trace_a: { name: 'wave' } });
    assert.equal(answer.error?.code, 'signal_not_in_plot');
    answer = await call('set_cursors', { plot, a: '2024-01-01T00:00:00Z' });
    assert.equal(answer.error?.code, 'invalid_arguments', 'a seconds axis takes numbers');

    answer = await call('set_cursors', { plot, enabled: false });
    assert.ok(answer.ok);
    assert.equal(answer.result.enabled, false);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cursor-info-box')].filter(b => b.style.display !== 'none').length), 0,
        'the box is gone');

    // ─── the spectrum's cursors ───────────────────────────────────────
    answer = await call('create_plot', {});
    const fftPlot = answer.result?.created?.[0];
    assert.ok(fftPlot, JSON.stringify(answer));
    answer = await call('add_signal', { plot: fftPlot, signals: [{ name: 'wave' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('set_analysis', { plot: fftPlot, analysis: 'fft' });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('get_analysis_result', { plot: fftPlot, wait_s: 60 });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('set_cursors', { plot: fftPlot, view: 'spectrum', a: 5, b: 10 });
    assert.ok(answer.ok, JSON.stringify(answer));
    r = answer.result;
    assert.equal(r.view, 'spectrum');
    close(r.a_frequency, 5, 'A at 5 Hz');
    close(r.a_period, 0.2, 'T = 1/f');
    close(r.delta_f, 5, 'Δf');
    assert.equal(r.slope, undefined, 'no slope in a spectrum');
    answer = await call('get_cursors', { plot, view: 'spectrum' });
    assert.equal(answer.error?.code, 'not_available_in_mode', 'a time series has no spectrum');

    // ─── export ───────────────────────────────────────────────────────
    let got = await asked(page, call, 'export', { plot, format: 'png' }, { yes: false, expect: /Test Assistant wants to save plot 1 as/ });
    assert.equal(got.answer.error?.code, 'denied_by_user', JSON.stringify(got.answer));
    got = await asked(page, call, 'export', { plot, format: 'csv', file_name: 'lines' }, { yes: true, expect: /lines\.csv/ });
    assert.ok(got.answer.ok, JSON.stringify(got.answer));
    assert.equal(got.answer.result.file_name, 'lines.csv');
    assert.match(got.answer.result.content || '', /whatever the zoom/, 'the answer says the zoom does not cut the table');
    assert.equal(got.name, 'lines.csv');
    const rows = got.bytes.toString('utf8').trim().split(/\r?\n/);
    assert.equal(rows.length, ROWS + 1, `${mode}: the CSV has every row and its header`);
    assert.match(rows[0], /line/);
    assert.match(rows[0], /flat/);
    out.csvLast = rows.at(-1);
    // "range": part of the time, and the file left as it was.
    got = await asked(page, call, 'export', { plot, format: 'csv', file_name: 'part', range: { start: 100, end: 200 } }, { yes: true, expect: /part\.csv/ });
    assert.ok(got.answer.ok, JSON.stringify(got.answer));
    const part = got.bytes.toString('utf8').trim().split(/\r?\n/).slice(1);
    assert.ok(Math.abs(part.length - 10001) <= 1, `${mode}: the rows of 100 s to 200 s (${part.length})`);
    assert.ok(Math.abs(Number(part[0].split(',')[0]) - 100) < 0.02 && Math.abs(Number(part.at(-1).split(',')[0]) - 200) < 0.02, `${mode}: from 100 s to 200 s: ${part[0]} … ${part.at(-1)}`);
    assert.match(got.answer.result.content, /files are as they were/);
    assert.deepEqual(await page.evaluate(() => [...window.app.files.values()].map(f => [f.transform?.cropStart ?? null, f.transform?.cropEnd ?? null])),
        [...Array(await page.evaluate(() => window.app.files.size))].map(() => [null, null]), 'the crop is back as it was');
    answer = await call('export', { plot, format: 'png', range: { start: 1, end: 2 } });
    assert.equal(answer.error?.code, 'invalid_arguments', 'range goes with a CSV');
    if (mode === 'memory') {
        got = await asked(page, call, 'export', { plot, format: 'png', scale: 1, file_name: 'shot.png' }, { yes: true });
        assert.ok(got.answer.ok, JSON.stringify(got.answer));
        assert.equal(got.name, 'shot.png');
        assert.deepEqual([...got.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'a PNG');
        answer = await call('export', { plot: fftPlot, format: 'svg', chart: 'nope' });
        assert.equal(answer.error?.code, 'chart_not_found');
        assert.ok(answer.error.charts.length >= 1, 'the panes it has are named');
    }

    // ─── save_view ────────────────────────────────────────────────────
    got = await asked(page, call, 'save_view', { kind: 'view', file_name: 'my-view' }, { yes: true, expect: /my-view\.json/ });
    assert.ok(got.answer.ok, JSON.stringify(got.answer));
    assert.equal(got.answer.result.file_name, 'my-view.json');
    assert.equal(got.name, 'my-view.json');
    const view = JSON.parse(got.bytes.toString('utf8'));
    assert.ok(JSON.stringify(view).includes('ai-view.csv'), 'the view names its file');
    if (mode === 'memory') {
        got = await asked(page, call, 'save_view', { kind: 'project' }, { yes: true });
        assert.ok(got.answer.ok && got.answer.result.saved, JSON.stringify(got.answer));
        assert.match(got.name, /\.zip$/);
        assert.deepEqual([...got.bytes.subarray(0, 2)], [0x50, 0x4b], 'a ZIP');
    } else {
        // A project cannot copy a file in memory-saving mode: said at once, with
        // the view as the way, and no dialog left open for nobody (the call
        // waited 25 minutes on the app's own "save a view instead" dialog).
        answer = await call('save_view', { kind: 'project' });
        assert.equal(answer.error?.code, 'not_available_in_mode', JSON.stringify(answer));
        assert.match(answer.error.message, /ai-view\.csv is in memory-saving mode/);
        assert.match(answer.error.message, /Nothing was saved\. .*kind "view"/);
        assert.equal(await page.locator('.modal-overlay, .modal-dialog').count(), 0, 'no dialog opened');
    }

    if (mode === 'memory') await activityLog(page, call, plot);

    // ─── open_file ────────────────────────────────────────────────────
    answer = await call('open_file', { path: '/home/someone/data.csv' });
    assert.equal(answer.error?.code, 'not_available_web', JSON.stringify(answer));
    answer = await call('open_file', { example: 'no-such-example' });
    assert.equal(answer.error?.code, 'invalid_arguments');
    if (mode === 'memory') {
        answer = await call('open_file', { example: 'pendulum' });
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.ok(answer.result.opened.length >= 1);
        assert.equal(answer.result.files.length, answer.result.opened.length, 'each file opened is described');
        assert.ok(answer.result.files[0].name, JSON.stringify(answer.result.files[0]));
        // And the plots on screen after: the example's own, with their ids.
        const state = await call('get_state', {});
        assert.deepEqual(answer.result.plots.map(p => p.id), state.result.plots.map(p => p.id), 'the plots as get_state lists them');
        assert.ok(answer.result.plots.some(p => p.signals?.length), 'the example\'s plots, with what they show');

        // A project example replaces the workspace: asked in the assistant's
        // dialog, which names it, and never again in the app's own.
        const filesBefore = (await call('get_state', {})).result.files.length;
        let pending = call('open_file', { example: 'noisy-chirp-fourier-transform' });
        await answerConfirm(page, { yes: false, expect: /Test Assistant wants to open the example .* It is a project: it replaces your workspace/ });
        answer = await pending;
        assert.equal(answer.error?.code, 'denied_by_user', JSON.stringify(answer));
        assert.equal((await call('get_state', {})).result.files.length, filesBefore, 'declined: the workspace stays');
        pending = call('open_file', { example: 'noisy-chirp-fourier-transform' });
        await answerConfirm(page, { yes: true });
        const appAsked = page.waitForSelector('.modal-overlay.show .modal-dialog:not(.modal-dialog-ai)', { timeout: 3000 }).then(() => true, () => false);
        answer = await pending;
        assert.ok(answer.ok, JSON.stringify(answer).slice(0, 400));
        assert.equal(await appAsked, false, 'the app does not ask a second time');
        assert.ok(answer.result.opened.length >= 1, 'the project\'s files are open');
    }

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return out;
}

try {
    const memory = await scenario('memory');
    console.log('e2e ai-view: memory ok');
    const lazy = await scenario('lazy');
    console.log('e2e ai-view: lazy ok');
    // A line reads the same wherever its rows are kept.
    for (const key of ['dx', 'dy', 'slope']) close(lazy.cursors[key], memory.cursors[key], key, 1e-9);
    assert.equal(lazy.csvLast, memory.csvLast, 'the CSV ends on the same row');
    console.log('e2e ai-view: memory and lazy answer the same');
} finally {
    await browser.close();
    await server.close();
}
