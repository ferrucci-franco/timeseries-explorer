// An analysis' panes and actions, run by an AI assistant
// (src/ai/commands.js) in the real app, as a user who cannot click them
// would have them run:
//
//   - set_analysis_view on an FFT: side by side, the time pane folded and
//     back, the splitter, the options panel, a log frequency axis, the
//     frequency limits and "auto", Reset, the pane framed, its x range;
//     what it refuses (a setting of another analysis, nothing to change).
//   - set_trace on an analysis' legend: a signal hidden and shown.
//   - a curve fit: its residual pane folded, the active fit, the fit saved
//     as a new signal (save_fit_as_signal), the fit's CSV by its table
//     (export csv_table), with no question but the export's own.
//   - a trend: its table folded, a segment active and zoomed, the band from
//     the result at a given sigma.
//   - a correlation: a pair swapped, hidden from its legend, removed.
//   - export WAV of a signal the audio strip can play, mono and stereo.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-analysis-view`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

// 8 kHz for half a second: a signal the audio strip plays.
const RATE = 8000;
const ROWS = 4000;
const lines = ['t,s,r,q,u'];
for (let i = 0; i < ROWS; i++) {
    const t = i / RATE;
    const r = 1 + i / 1000;
    lines.push([t.toFixed(6), Math.sin(2 * Math.PI * 440 * t).toFixed(6), r.toFixed(6), (5 - 2 * r).toFixed(6), Math.cos(2 * Math.PI * 220 * t).toFixed(6)].join(','));
}
const file = { name: 'ai-analysis-view.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
    };
    // A command that asks first: Allow pressed, the download caught and read.
    const exported = async (args) => {
        const download = page.waitForEvent('download', { timeout: 120000 });
        const pending = call('export', args);
        await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
        await page.click('.modal-dialog-ai .modal-btn-confirm');
        const answer = await pending;
        assert.ok(answer.ok, `export ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        const got = await download;
        await page.waitForFunction(() => !document.querySelector('.modal-dialog-ai'), null, { timeout: 5000 });
        const open = await page.evaluate(() => [...document.querySelectorAll('.modal-dialog')].map(d => d.className + ': ' + d.textContent.slice(0, 80)));
        assert.deepEqual(open, [], 'no other question was asked');
        return { answer: answer.result, name: got.suggestedFilename(), bytes: await readFile(await got.path()) };
    };
    const done = (result) => {
        assert.equal(result.status, 'done', JSON.stringify(result));
        return result;
    };

    let state = await ok('get_state', {});
    const plot1 = state.plots[0].id;
    await ok('add_signal', { plot: plot1, signals: [{ name: 's' }, { name: 'u' }] });

    // ─── WAV, from a time series ─────────────────────────────────────────
    let got = await exported({ plot: plot1, format: 'wav', wav: { signal: { name: 's' } }, file_name: 'tone' });
    assert.equal(got.name, 'tone.wav');
    assert.equal(got.bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(got.bytes.readUInt16LE(22), 1, 'mono');
    assert.equal(got.bytes.readUInt32LE(24), RATE, 'the rate of the file');
    assert.equal(got.bytes.readUInt16LE(34), 16, 'PCM 16 by default');
    got = await exported({ plot: plot1, format: 'wav', wav: { channels: 'stereo', left: { name: 's' }, right: { name: 'u' }, encoding: 'float32' } });
    assert.match(got.name, /\.wav$/);
    assert.equal(got.bytes.readUInt16LE(22), 2, 'stereo');
    assert.equal(got.bytes.readUInt16LE(34), 32, 'float');
    await refused('export', { plot: plot1, format: 'wav', wav: { signal: { name: 'r' } } }, 'signal_not_in_plot');
    await refused('export', { plot: plot1, format: 'wav', wav: { left: { name: 's' } } }, 'invalid_arguments');
    await refused('export', { plot: plot1, format: 'csv', csv_table: 'curve' }, 'not_available_in_mode');

    // ─── An FFT's panes ─────────────────────────────────────────────────
    done(await ok('set_analysis', { plot: plot1, analysis: 'fft', wait_s: 120 }));
    let view = (await ok('set_analysis_view', { plot: plot1, layout: 'side_by_side' })).view;
    assert.equal(view.layout, 'side_by_side');
    view = (await ok('set_analysis_view', { plot: plot1, layout: 'stacked', time_series: false })).view;
    assert.deepEqual([view.layout, view.time_series], ['stacked', false]);
    view = (await ok('set_analysis_view', { plot: plot1, time_series: true, split: 0.4 })).view;
    assert.equal(view.time_series, true);
    assert.equal(view.split, 0.4);
    await refused('set_analysis_view', { plot: plot1, split: 2 }, 'invalid_arguments');
    view = (await ok('set_analysis_view', { plot: plot1, split: 0.85 })).view;
    assert.equal(view.split, 0.8, 'held to the FFT\'s own maximum');
    view = (await ok('set_analysis_view', { plot: plot1, options_panel: false })).view;
    assert.equal(view.options_panel, false);
    view = (await ok('set_analysis_view', { plot: plot1, options_panel: true, fft: { log_frequency: true } })).view;
    assert.equal(view.options_panel, true);
    assert.equal(view.fft.log_frequency, true);
    view = (await ok('set_analysis_view', { plot: plot1, fft: { log_frequency: false, frequency_range: { min: 100, max: 1000 } } })).view;
    assert.equal(view.fft.log_frequency, false);
    assert.deepEqual(view.fft.frequency_range, { min: 100, max: 1000 });
    assert.deepEqual(view.fft.amplitude_range, 'auto');
    view = (await ok('set_analysis_view', { plot: plot1, fft: { frequency_range: 'auto' } })).view;
    assert.equal(view.fft.frequency_range, 'auto');
    view = (await ok('set_analysis_view', { plot: plot1, pane_x_range: { min: 0.1, max: 0.2 } })).view;
    assert.ok(Math.abs(view.pane_x_range.min - 0.1) < 1e-9 && Math.abs(view.pane_x_range.max - 0.2) < 1e-9, JSON.stringify(view));
    view = (await ok('set_analysis_view', { plot: plot1, fit_pane: 'x' })).view;
    assert.ok(view.pane_x_range.max - view.pane_x_range.min > 0.4, `the pane framed again: ${JSON.stringify(view.pane_x_range)}`);
    view = (await ok('set_analysis_view', { plot: plot1, reset: true })).view;
    assert.equal(view.layout, 'stacked');
    await refused('set_analysis_view', { plot: plot1 }, 'invalid_arguments');
    await refused('set_analysis_view', { plot: plot1, residuals: false }, 'not_available_in_mode');
    await refused('set_analysis_view', { plot: plot1, update: true }, 'not_available_in_mode');
    await refused('set_analysis_view', { plot: plot1, pane_x_range: { min: 2, max: 1 } }, 'invalid_arguments');
    // The analysis' legend.
    let signals = (await ok('set_trace', { plot: plot1, signal: { name: 'u' }, visible: false })).signals;
    assert.equal(signals.find(s => s.name === 'u').hidden, true, JSON.stringify(signals));
    signals = (await ok('set_trace', { plot: plot1, signal: { name: 'u' }, visible: true })).signals;
    assert.ok(!signals.find(s => s.name === 'u').hidden, JSON.stringify(signals));
    await refused('set_trace', { plot: plot1, signal: { name: 'u' }, color: '#ff0000' }, 'not_available_in_mode');
    // A WAV of the FFT's signal: the range the strip plays there.
    got = await exported({ plot: plot1, format: 'wav' });
    assert.equal(got.bytes.toString('ascii', 8, 12), 'WAVE');

    // ─── A curve fit ───────────────────────────────────────────────────
    const plot2 = (await ok('create_plot', {})).created[0];
    await ok('add_signal', { plot: plot2, signals: [{ name: 'r' }, { name: 'q' }] });
    let result = done(await ok('set_analysis', {
        plot: plot2, analysis: 'curve-fit', wait_s: 120,
        params: { fits: [{ signal: { name: 'r' }, model: 'linear' }, { signal: { name: 'q' }, model: 'linear' }] },
    }));
    assert.equal(result.result.fits.length, 2);
    view = (await ok('set_analysis_view', { plot: plot2, residuals: false })).view;
    assert.equal(view.residuals, false);
    view = (await ok('set_analysis_view', { plot: plot2, residuals: true, active: 2 })).view;
    assert.deepEqual([view.residuals, view.active], [true, 2]);
    await refused('set_analysis_view', { plot: plot2, active: 3 }, 'invalid_arguments');
    await refused('set_analysis_view', { plot: plot2, active: 0 }, 'invalid_arguments');
    await refused('set_analysis_view', { plot: plot2, time_series: false }, 'not_available_in_mode');
    const saved = await ok('save_fit_as_signal', { plot: plot2 });
    assert.equal(saved.created.name.length > 0, true, JSON.stringify(saved));
    assert.match(saved.formula, /t/, JSON.stringify(saved));
    const variables = await ok('list_variables', { file: saved.created.file });
    assert.ok(JSON.stringify(variables).includes(saved.created.name), `the new signal is listed: ${saved.created.name}`);
    const residual = await ok('save_fit_as_signal', { plot: plot2, kind: 'residual' });
    assert.notEqual(residual.created.name, saved.created.name);
    await refused('save_fit_as_signal', { plot: plot1 }, 'not_available_in_mode');
    got = await exported({ plot: plot2, format: 'csv', csv_table: 'curve', file_name: 'fit' });
    assert.equal(got.answer.csv_table, 'curve');
    assert.match(got.name, /^fit_curve\.csv$/);
    got = await exported({ plot: plot2, format: 'csv', file_name: 'fit' });
    assert.equal(got.answer.csv_table, 'summary');
    assert.match(got.name, /^fit_summary\.csv$/);
    assert.match(got.bytes.toString('utf8').split(/\r?\n/)[0], /fit/);
    await refused('export', { plot: plot2, format: 'csv', csv_table: 'displayed' }, 'invalid_arguments');

    // ─── A trend ───────────────────────────────────────────────────────
    result = done(await ok('set_analysis', {
        plot: plot2, analysis: 'trend', wait_s: 120,
        params: { segments: [{ signal: { name: 'r' }, range: { start: 0.1, end: 0.2 } }, { signal: { name: 'q' } }] },
    }));
    assert.equal(result.result.segments.length, 2);
    view = (await ok('set_analysis_view', { plot: plot2, table: false })).view;
    assert.equal(view.table, false);
    view = (await ok('set_analysis_view', { plot: plot2, table: true, active: 0 })).view;
    assert.deepEqual([view.table, view.active], [true, 0]);
    const zoomNote = await ok('set_analysis_view', { plot: plot2, zoom_active: true });
    assert.match(zoomNote.note, /active/);
    await ok('set_analysis_view', { plot: plot2, active: 1, zoom_active: true });
    const zoomed = await page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()].find(p => p.mode === 'trend');
        return plot.div?._fullLayout?.xaxis?.range;
    });
    assert.ok(zoomed && zoomed[0] >= 0.05 && zoomed[1] <= 0.25, `the segment zoomed: ${JSON.stringify(zoomed)}`);
    view = (await ok('set_analysis_view', { plot: plot2, band_sigma: 2 })).view;
    assert.equal(view.band_sigma, 2);
    result = await ok('get_analysis_result', { plot: plot2, wait_s: 120 });
    assert.ok(result.settings.segments[0].band, `the band is on: ${JSON.stringify(result.settings.segments[0])}`);

    // ─── A correlation ─────────────────────────────────────────────────
    const plot3 = (await ok('create_plot', {})).created[0];
    await ok('set_plot_type', { plot: plot3, type: 'phase2d' });
    await ok('add_signal', { plot: plot3, pairs: [{ x: { name: 'r' }, y: { name: 'q' } }, { x: { name: 's' }, y: { name: 'u' } }] });
    done(await ok('set_analysis', { plot: plot3, analysis: 'correlation', wait_s: 120 }));
    await ok('set_analysis_view', { plot: plot3, swap_pair: 1 });
    result = await ok('get_analysis_result', { plot: plot3, wait_s: 120 });
    assert.deepEqual([result.result.pairs[0].x, result.result.pairs[0].y], ['q', 'r'], JSON.stringify(result.result.pairs[0]));
    await refused('set_analysis_view', { plot: plot3, swap_pair: 3 }, 'invalid_arguments');
    signals = (await ok('set_trace', { plot: plot3, pair: 2, visible: false })).signals;
    assert.equal(signals[1].hidden, true, JSON.stringify(signals));
    await refused('set_trace', { plot: plot3, signal: { name: 's' }, visible: false }, 'invalid_arguments');
    await ok('remove_signal', { plot: plot3, pair: 2 });
    state = await ok('get_state', {});
    assert.equal(state.plots.find(p => p.id === plot3).signals.length, 1);

    assert.deepEqual(errors, [], 'no page errors');
    console.log('AI analysis view e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
