// The audio strip, the Python panel, a dataset made in the app and the
// integral's bars | pie split, run by an AI assistant (src/ai/commands.js) in
// the real app, as a user who cannot click them would have them run:
//
//   - set_audio: the strip opened by asking anything of it; the signal, the
//     loop, Remove DC, the volume (which unmutes, as the slider does), mute,
//     All | Visible window, a seek by the signal's time, play, pause and
//     stop; the answer reads what the strip shows. A signal that cannot be
//     played says why; "window" is a time series'. On a file in
//     memory-saving mode, play waits for the range to be read from the file
//     and the buffer holds every sample of it.
//   - python_panel: the tabs listed, a new one, its code written (the user
//     asked each time; No keeps it), read back, run as its Run button runs it
//     (run_python's answer), the text size, clear console, clear variables
//     and restart (each asked; No changes nothing), stop, save (a download
//     under the tab's name), close (a tab with unsaved changes: the app asks).
//   - create_dataset: a seconds axis by its rate, two formulas, the second
//     reading the first; a calendar axis with the solar scenario; a wrong
//     formula, a duplicated name, an unknown scenario value and a dataset
//     too large are refused before anything is made; a sine PWM by the
//     page's own shape (its formula, its levels, the card remembered for
//     Edit, stairs), its notes on coarse sampling, a wrong value of a shape.
//   - set_analysis_view "pie_split": the share of the integral's bars beside
//     its pie.
//
// Needs a Chromium for Playwright (and public/pyodide for the Python part).
// Run with `npm run e2e:ai-extras`.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';
import { PYODIDE_DIR, PYODIDE_MANIFEST } from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const havePyodide = existsSync(path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST));
if (!havePyodide && process.env.OMV_REQUIRE_PYODIDE === '1') {
    throw new Error(`public/${PYODIDE_DIR}/ is missing: npm run fetch:pyodide`);
}
const CLIENT = 'Test Assistant';

// A tone at 8 kHz, and a signal that is not uniformly sampled cannot be
// heard: its own column on another time would be needed, so the second file
// of the lazy run carries both on one axis and the check of "not playable"
// uses a calendar file.
const RATE = 8000;
function toneCsv(seconds, name) {
    const lines = ['time,tone,half'];
    for (let i = 0; i < RATE * seconds; i++) {
        const t = i / RATE;
        const v = Math.round((0.2 + Math.sin(2 * Math.PI * 440 * t) + 0.3 * Math.sin(2 * Math.PI * 97 * t)) * 1e5) / 1e5;
        lines.push(`${t.toFixed(6)},${v},${(v / 2).toFixed(6)}`);
    }
    return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}
const calendarCsv = {
    name: 'days.csv', mimeType: 'text/csv',
    buffer: Buffer.from(['date,load', ...Array.from({ length: 48 }, (_, i) => `${new Date(Date.UTC(2025, 0, 1, i)).toISOString()},${(i % 24) + 1}`)].join('\n') + '\n'),
};

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

async function openPage({ lazy = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC', acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    if (lazy) await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    const call = (name, args) => {
        const running = page.evaluate(
            ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
            { name, args, client: CLIENT },
        );
        // A call left waiting on a question while a check fails: its end is not the news.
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
    return { page, errors, call, ok, refused };
}

async function answerConfirm(page, { yes, expect }) {
    const dialog = await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await dialog.evaluate(el => el.querySelector('.modal-message')?.textContent || '');
    if (expect) assert.match(message, expect);
    await (await dialog.$(yes ? '.modal-btn-confirm' : '.modal-btn-cancel')).click();
    // Gone; the next question, if any, is another dialog.
    await page.waitForFunction(el => !el.isConnected, dialog, { timeout: 5000 });
}

async function loadFile(page, files, { lazy = false } = {}) {
    await page.setInputFiles('#file-input', files);
    await page.waitForFunction(n => window.app.plotManager.files.size === n, files.length, { timeout: 120000 });
    if (lazy) await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data?._duckdb, null, { timeout: 120000 });
}

const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label} (${a} vs ${b})`);

// ─── The audio strip ──────────────────────────────────────────────────────
async function audioScenario({ lazy }) {
    const { page, errors, ok, refused } = await openPage({ lazy });
    // Past 1 MB in memory-saving mode (csvFullLoadMb 1).
    const seconds = lazy ? 8 : 3;
    await loadFile(page, [toneCsv(seconds, 'tone.csv')], { lazy });
    const state = await ok('get_state', {});
    const fileId = state.files[0].id;
    assert.equal(state.files[0].mode, lazy ? 'lazy' : 'memory');
    const plot = state.plots[0].id;
    await ok('add_signal', { plot, signals: [{ name: 'tone' }, { name: 'half' }] });

    // With only the plot: the strip as it is, closed.
    let audio = await ok('set_audio', { plot });
    assert.equal(audio.open, false);
    assert.equal(audio.playable, true);
    assert.deepEqual(audio.sources.map(s => [s.name, s.playable]), [['tone', true], ['half', true]]);
    if (!lazy) near(audio.sources[0].sample_rate, RATE, 1e-6, 'the rate of the tone');

    // Anything asked of it opens it, as the 🔊 button would first.
    audio = await ok('set_audio', { plot, signal: { name: 'half' }, loop: true, remove_dc: false, volume: 40 });
    assert.equal(audio.open, true);
    assert.deepEqual(audio.signal, { file: fileId, name: 'half' });
    assert.equal(audio.loop, true);
    assert.equal(audio.remove_dc, false);
    assert.equal(audio.volume, 40);
    assert.equal(audio.muted, false);
    assert.equal(audio.window, 'all');
    assert.equal(audio.playing, false);
    near(audio.range[0], 0, 1e-9, 'All starts at the start');
    near(audio.range[1], seconds - 1 / RATE, 1e-6, 'and ends at the end');
    const strip = `.layout-panel[data-id="${plot}"] .audio-strip`;
    assert.equal(await page.isVisible(strip), true, 'the strip is on screen');
    assert.equal(await page.evaluate(s => document.querySelector(`${s} .audio-loop`).getAttribute('aria-pressed'), strip), 'true');
    assert.equal(await page.evaluate(s => document.querySelector(`${s} .audio-dc-input`).checked, strip), false);
    assert.equal(await page.evaluate(s => document.querySelector(`${s} .audio-volume`).value, strip), '40');
    const selected = await page.evaluate(s => document.querySelector(`${s} .audio-source`).selectedOptions[0].textContent, strip);
    assert.match(selected, /half/);

    // Mute, then the volume, which unmutes as the slider does.
    audio = await ok('set_audio', { plot, muted: true });
    assert.equal(audio.muted, true);
    audio = await ok('set_audio', { plot, volume: 55 });
    assert.equal(audio.muted, false, 'moving the volume unmutes');
    assert.equal(audio.volume, 55);

    // The visible window: zoomed, it is the window that sounds.
    await ok('set_x_range', { plot, range: { start: 0.5, end: 1.25 } });
    audio = await ok('set_audio', { plot, window: 'visible' });
    assert.equal(audio.window, 'visible');
    near(audio.range[0], 0.5, 1e-6, 'the window\'s left edge');
    near(audio.range[1], 1.25, 1e-6, 'the window\'s right edge');
    near(audio.duration, 0.75, 1e-6, 'its length');

    // A seek by the signal's time, then play from there.
    audio = await ok('set_audio', { plot, time: 1, action: 'play' });
    assert.equal(audio.playing, true, JSON.stringify(audio));
    assert.ok(!audio.loading, 'play waited for the range to be read');
    near(audio.time, 1, 0.3, 'it plays from the instant asked for');
    const frames = await page.evaluate(id => window.app.plotManager.plots.get(id).audio.buffer?.buffer?.length, plot);
    assert.equal(frames, 6001, 'the buffer holds every sample of the window, both ends included');
    audio = await ok('set_audio', { plot, action: 'pause' });
    assert.equal(audio.playing, false);
    const paused = audio.time;
    assert.ok(paused >= 0.5 && paused <= 1.25, `paused inside the window (${paused})`);
    audio = await ok('set_audio', { plot, action: 'stop' });
    near(audio.time, 0.5, 1e-9, 'stop goes back to the start of the range');

    // What does not go together, refused before anything changes.
    await refused('set_audio', { plot, open: false, action: 'play' }, 'invalid_arguments');
    await refused('set_audio', { plot, action: 'stop', time: 1 }, 'invalid_arguments');
    await refused('set_audio', { plot, signal: { name: 'nope' } }, 'signal_not_found');

    // Closed by name.
    audio = await ok('set_audio', { plot, open: false });
    assert.equal(audio.open, false);
    assert.equal(await page.$(strip), null, 'the strip is gone');

    // get_state says when the strip is open.
    await ok('set_audio', { plot, open: true });
    const summary = await ok('get_state', {});
    assert.deepEqual(summary.plots.find(p => p.id === plot).audio, { open: true, playing: false });

    // An FFT has its selection, not All | Visible window.
    await ok('set_analysis', { plot, analysis: 'fft' });
    await refused('set_audio', { plot, window: 'all' }, 'not_available_in_mode');

    assert.deepEqual(errors, []);
    await page.context().close();
}

async function audioNotPlayable() {
    const { page, errors, ok, refused } = await openPage();
    await loadFile(page, [calendarCsv]);
    const plot = (await ok('get_state', {})).plots[0].id;
    await ok('add_signal', { plot, signals: [{ name: 'load' }] });
    const audio = await ok('set_audio', { plot });
    assert.equal(audio.playable, false);
    assert.ok(audio.reason, 'and says why');
    assert.equal(audio.sources[0].playable, false);
    const error = await refused('set_audio', { plot, action: 'play' }, 'not_available');
    assert.ok(error.message.length > 3, JSON.stringify(error));
    assert.deepEqual(errors, []);
    await page.context().close();
}

// ─── A dataset made in the app, and the integral's pie ────────────────────
async function datasetScenario() {
    const { page, errors, ok, refused, call } = await openPage();
    let error;
    let made = await ok('create_dataset', {
        name: 'Waves',
        axis: { kind: 'seconds', duration_s: 2, rate_hz: 1000 },
        signals: [
            { name: 'wave', formula: 'sin(2*pi*5*t)' },
            { name: 'twice', formula: '2*wave + 1' },
        ],
    });
    assert.equal(made.name, 'Waves');
    assert.equal(made.points, 2000);
    assert.deepEqual(made.signals, ['wave', 'twice']);
    assert.ok(made.plotted >= 1, 'its signals are drawn');
    assert.equal(made.plotted_in.length, made.plotted, 'and it says in which plots');
    const drawnIn = (await ok('get_state', {})).plots.find(plot => plot.id === made.plotted_in[0]);
    assert.ok((drawnIn?.signals || []).some(sig => sig.file === made.file), `plotted_in names a plot that shows it: ${JSON.stringify(drawnIn)}`);
    assert.deepEqual(made.axis, { kind: 'seconds', rate_hz: 1000, duration_s: 2, start: 0 });
    let state = await ok('get_state', {});
    assert.equal(state.files.find(f => f.active)?.id, made.file, 'the new dataset is the active file');
    const stats = (await ok('describe_signal', { signal: { file: made.file, name: 'twice' }, stats: true })).stats;
    near(stats.mean, 1, 1e-9, 'twice reads wave: 2·mean(sin) + 1');
    near(stats.max, 3, 1e-9, 'and its peak is 3');
    assert.equal(stats.total ?? stats.points ?? stats.rows, 2000, JSON.stringify(stats));

    // Two open files with a signal of one name: drawing one says the other is
    // there, so the reply can say which file's was drawn.
    const waves = made.file;
    const twin = await ok('create_dataset', {
        name: 'Waves again',
        axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 },
        signals: [{ name: 'wave', formula: 'cos(2*pi*t)' }],
    });
    const fresh = (await ok('create_plot', {})).created[0];
    const drawn = await ok('add_signal', { plot: fresh, signals: [{ file: waves, name: 'wave' }] });
    assert.deepEqual(drawn.same_name, [`"wave" of Waves again.mat (${twin.file})`], JSON.stringify(drawn));
    assert.match(drawn.same_name_note, /say which file/);
    const both = await ok('add_signal', { plot: fresh, signals: [{ file: twin.file, name: 'wave' }] });
    assert.equal(both.same_name, undefined, 'both drawn: nothing to say');
    const lone = await ok('add_signal', { plot: fresh, signals: [{ file: waves, name: 'twice' }] });
    assert.equal(lone.same_name, undefined, 'a name no other file has');

    // A calendar axis with the solar scenario.
    made = await ok('create_dataset', {
        axis: { kind: 'calendar', duration_s: 7 * 86400, step_s: 600, start_date: '2025-06-01T00:00' },
        scenarios: [{ id: 'solar', values: { latitude: 40, peakPower: 10 } }],
    });
    assert.equal(made.points, 1008);
    assert.equal(made.axis.start_date, '2025-06-01T00:00:00.000Z');
    assert.ok(made.signals.length >= 2, JSON.stringify(made.signals));

    // A shape of the page: the sine PWM, as its card makes it. The dataset
    // remembers the card, so Edit opens the signal on its controls.
    made = await ok('create_dataset', {
        name: 'SPWM',
        axis: { kind: 'seconds', duration_s: 0.04, rate_hz: 2e6 },
        signals: [{ name: 'spwm', shape: 'spwm', values: { carrier: { frequency_hz: 1e5 }, modulation: { frequency_hz: 50 }, depth: 45 }, stairs: true }],
    });
    assert.equal(made.points, 80000);
    assert.equal(made.formulas.spwm, await page.evaluate(async () => {
        const { signalFormula } = await import('/src/generator/signals.js');
        return signalFormula('spwm', { amplitude: 2, bias: -1, carrier: { mode: 'frequency', value: 100, unit: 'kHz' }, duty: 50, modulation: { mode: 'frequency', value: 50, unit: 'Hz' }, depth: 45 }, { kind: 'seconds', start: 0, duration: 0.04, rate: 2e6 });
    }), 'the formula the card writes');
    assert.equal(made.notes, undefined, '20 samples a switching period: nothing to say');
    const pwm = (await ok('describe_signal', { signal: { file: made.file, name: 'spwm' }, stats: true })).stats;
    near(pwm.min, -1, 1e-12, 'its low level is the bias');
    near(pwm.max, 1, 1e-12, 'its high level the bias plus the height');
    // Pulse widths come in whole samples (20 a period): near zero, not at it.
    near(pwm.mean, 0, 0.1, 'a duty of 50 % on average');
    const remembered = await page.evaluate(id => {
        const recipe = window.app._generatedRecipe(id);
        return { cards: recipe.cards, display: recipe.display };
    }, made.file);
    assert.equal(remembered.cards?.[0]?.card, 'spwm', JSON.stringify(remembered));
    assert.deepEqual(remembered.cards[0].values.carrier, { mode: 'frequency', value: 100, unit: 'kHz' });
    assert.deepEqual(remembered.display, [{ name: 'spwm', stairs: true }]);
    const edited = await page.evaluate(id => {
        window.app.openCreateData({ fileId: id });
        const state = window.app._createData;
        const signal = state.signals.find(s => s.name === 'spwm');
        const out = { card: signal?.card, depth: signal?.values?.depth, stairs: !!signal?.stairs };
        window.app.closeCreateData();
        return out;
    }, made.file);
    assert.deepEqual(edited, { card: 'spwm', depth: 45, stairs: true }, 'Edit opens it on the card');
    // What the page warns of comes back as notes.
    made = await ok('create_dataset', {
        axis: { kind: 'seconds', duration_s: 0.04, rate_hz: 1e6 },
        signals: [{ name: 'coarse', shape: 'spwm', values: { carrier: { period_s: 1e-5 }, modulation: 50 } }],
    });
    assert.ok(made.notes?.some(note => /samples per switching period/.test(note)), JSON.stringify(made.notes));
    error = await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 1000 }, signals: [{ name: 'x', shape: 'spwm', values: { carrier_hz: 100 } }] }, 'invalid_arguments');
    assert.ok(error.params.some(p => p.id === 'carrier'), 'the shape\'s values are listed');
    await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 1000 }, signals: [{ name: 'x', shape: 'spwm', values: { duty: 150 } }] }, 'invalid_arguments');

    // Refused before anything is made.
    const files = (await ok('get_state', {})).files.length;
    error = await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x', formula: 'sin(' }] }, 'formula_error');
    assert.ok(error.message.length > 10, JSON.stringify(error));
    await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 }, signals: [{ name: 'x', formula: 't' }, { name: 'x', formula: '2*t' }] }, 'name_taken');
    error = await refused('create_dataset', { axis: { kind: 'calendar', duration_s: 86400, step_s: 600 }, scenarios: [{ id: 'wind', values: { speed: 7 } }] }, 'invalid_arguments');
    assert.ok(error.params.some(p => p.id === 'meanSpeed'), 'the scenario\'s values are listed');
    await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1e5, rate_hz: 1000 }, signals: [{ name: 'x', formula: 't' }] }, 'too_large');
    await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100, step_s: 0.01 }, signals: [{ name: 'x', formula: 't' }] }, 'invalid_arguments');
    await refused('create_dataset', { axis: { kind: 'seconds', duration_s: 1, rate_hz: 100 } }, 'invalid_arguments');
    assert.equal((await ok('get_state', {})).files.length, files, 'nothing was made');

    // The integral's bars beside its pie: two positive signals, so each
    // integral is a share of the whole.
    const shares = await ok('create_dataset', {
        axis: { kind: 'seconds', duration_s: 10, rate_hz: 10 },
        signals: [{ name: 'small', formula: '1 + 0*t' }, { name: 'large', formula: '3 + 0*t' }],
    });
    state = await ok('get_state', {});
    const plot = state.plots.find(p => p.signals.some(s => s.file === shares.file && s.name === 'small')).id;
    await ok('set_analysis', { plot, analysis: 'integral', params: { showPie: true } });
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?._integralPieVisible, plot, { timeout: 20000 });
    let view = await ok('set_analysis_view', { plot, pie_split: 0.4 });
    assert.equal(view.view.pie_split, 0.4);
    const css = await page.evaluate(id => window.app.plotManager.plots.get(id).integralContainer.style.getPropertyValue('--integral-pie-split'), plot);
    assert.equal(css.trim(), '40%');
    view = await ok('set_analysis_view', { plot, pie_split: 0.85 });
    assert.equal(view.view.pie_split, 0.85);
    await refused('set_analysis_view', { plot, pie_split: 0.9 }, 'invalid_arguments');
    await ok('set_analysis', { plot, analysis: 'fft' });
    await refused('set_analysis_view', { plot, pie_split: 0.5 }, 'not_available_in_mode');
    void call;
    assert.deepEqual(errors, []);
    await page.context().close();
}

// ─── The Python panel ─────────────────────────────────────────────────────
async function pythonScenario() {
    const { page, errors, ok, refused, call } = await openPage();
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'python'));
    // Listing needs no consent: names only.
    let panel = await ok('python_panel', {});
    assert.ok(Array.isArray(panel.tabs));
    panel = await ok('python_panel', { action: 'new_tab', tab: 'energy.py' });
    assert.equal(panel.tab, 'energy.py');
    assert.ok(panel.tabs.find(t => t.name === 'energy.py')?.active, JSON.stringify(panel.tabs));
    await refused('python_panel', { action: 'new_tab', tab: 'bad/name.py' }, 'invalid_arguments');
    await refused('python_panel', { action: 'show', tab: 'nothing.py' }, 'tab_not_found');
    await refused('python_panel', { action: 'stop', tab: 'energy.py' }, 'invalid_arguments');
    await refused('python_panel', { action: 'write' }, 'invalid_arguments');

    // Writing: Python allowed first (once), then the user asked for the tab.
    let pending = call('python_panel', { action: 'write', tab: 'energy.py', code: 'x = 21\nprint(x * 2)\nx' });
    await answerConfirm(page, { yes: true, expect: /Python/ });
    await answerConfirm(page, { yes: false, expect: /energy\.py/ });
    assert.equal((await pending).error?.code, 'denied_by_user', 'No keeps the tab as it was');
    let read = (await ok('python_panel', { action: 'read', tab: 'energy.py' })).read;
    assert.equal(read.code, '', 'nothing written');
    pending = call('python_panel', { action: 'write', tab: 'energy.py', code: 'x = 21\nprint(x * 2)\nx' });
    await answerConfirm(page, { yes: true, expect: /energy\.py/ });
    panel = (await pending).result;
    assert.ok(panel.tabs.find(t => t.name === 'energy.py')?.unsaved, 'written, not saved');
    read = (await ok('python_panel', { action: 'read' })).read;
    assert.deepEqual(read, { tab: 'energy.py', code: 'x = 21\nprint(x * 2)\nx' });

    // Text size.
    const sizeBefore = panel.text_size_px;
    const sizeAfter = (await ok('python_panel', { text_size: 'larger' })).text_size_px;
    assert.ok(sizeAfter > sizeBefore, `larger text (${sizeBefore} → ${sizeAfter})`);
    assert.equal(await page.evaluate(() => window.app._pythonPanel.textSize), sizeAfter);
    assert.equal((await ok('python_panel', { text_size: 'default' })).text_size_px, sizeBefore);

    // Save: a download under the tab's name.
    const [download] = await Promise.all([page.waitForEvent('download'), ok('python_panel', { action: 'save', tab: 'energy.py' })]);
    assert.equal(download.suggestedFilename(), 'energy.py');
    panel = await ok('python_panel', {});
    assert.ok(!panel.tabs.find(t => t.name === 'energy.py').unsaved, 'saved');

    if (havePyodide) {
        const ran = await ok('python_panel', { action: 'run', tab: 'energy.py', timeout_s: 300 });
        assert.equal(ran.ran, 'energy.py');
        assert.equal(ran.ok, true);
        assert.equal(ran.stdout, '42\n');
        assert.equal(ran.value, '21');
        assert.ok(ran.variables.some(v => v.name === 'x'));
        // Clear variables: asked; No changes nothing.
        pending = call('python_panel', { action: 'clear_variables' });
        await answerConfirm(page, { yes: false, expect: /variables/ });
        assert.equal((await pending).error?.code, 'denied_by_user');
        assert.ok((await ok('python_panel', { action: 'refresh_plots' })).variables.some(v => v.name === 'x'), 'x stays');
        pending = call('python_panel', { action: 'clear_variables' });
        await answerConfirm(page, { yes: true, expect: /variables/ });
        panel = (await pending).result;
        assert.ok(!panel.variables.some(v => v.name === 'x'), 'x is gone');
        // Clear the console.
        await ok('python_panel', { action: 'clear_console' });
        assert.equal(await page.evaluate(() => window.app._pythonPanel.output.textContent.trim()), '');
        // Restart: asked.
        pending = call('python_panel', { action: 'restart' });
        await answerConfirm(page, { yes: true, expect: /restart/i });
        assert.ok((await pending).ok);
        await ok('python_panel', { action: 'stop' });
    }

    // Close: a tab with unsaved changes makes the app ask, as its × does.
    await page.evaluate(() => {
        const tab = window.app._pythonTabs().find(t => t.name === 'energy.py');
        window.app._pythonReplaceTabText(tab.id, 'y = 1');
    });
    pending = call('python_panel', { action: 'close_tab', tab: 'energy.py' });
    await page.waitForSelector('.modal-dialog', { timeout: 10000 });
    await page.click('.modal-dialog .modal-btn-cancel');
    assert.equal((await pending).error?.code, 'denied_by_user');
    pending = call('python_panel', { action: 'close_tab', tab: 'energy.py' });
    await page.waitForSelector('.modal-dialog', { timeout: 10000 });
    await page.click('.modal-dialog .modal-btn-confirm');
    panel = (await pending).result;
    assert.ok(!panel.tabs.some(t => t.name === 'energy.py'), 'closed');
    assert.deepEqual(errors, []);
    await page.context().close();
}

try {
    await audioScenario({ lazy: false });
    console.log('e2e ai-extras: audio in memory ok');
    await audioScenario({ lazy: true });
    console.log('e2e ai-extras: audio lazy ok');
    await audioNotPlayable();
    await datasetScenario();
    console.log('e2e ai-extras: dataset and pie ok');
    await pythonScenario();
    console.log(`e2e ai-extras: python panel ok${havePyodide ? '' : ' (no pyodide: not run)'}`);
} finally {
    await browser.close();
    await server.close();
}
