// run_data_tool, the command an AI assistant calls to make a new signal with
// a tool of the Data tools panel (src/ai/commands.js, stage 2e-2), run in the
// real app on the same CSV open in memory and in memory-saving (lazy) mode:
//
//   - each variable tool runs through the panel's own code
//     (_runDataToolFromFields) with the settings the command gave, and the
//     signal it makes holds what the tool computes: the slope of a line, the
//     running integral of a constant, a line without its trend, a moving
//     average, a low-pass filter, the samples out of bounds removed, the holes
//     filled, the half-periods of a square wave;
//   - the answers (describe_signal's statistics over every row) are the same
//     bits in both modes (the linear detrend to rounding, as documented);
//   - what the panel shows the user is left as it was: the tool, the source
//     and the name they were typing;
//   - the refusals say why: a name taken, a band filter without its upper
//     cut-off, design and coefficients at once, an unstable filter;
//   - "plot" also draws the new signal;
//   - describe_signal stats: the standard deviation is the population one (÷n) (#580);
//   - resample on a calendar axis by calendar period: monthly means, one
//     value per month labelled at its start; a point method and an axis
//     that is not a calendar are refused by name;
//   - a 0/1 (boolean) signal: a filter made on it opens in the panel with its
//     source and name, and is edited in place; in memory-saving mode too the
//     panel offers it and the command runs on it.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-data-tools`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 30000; // over 1 MB, so the lazy run opens it in memory-saving mode
const DT = 0.01; // 100 Hz
const SPIKES = new Set([1234, 5000, 12345, 17777]);
const LATE = 0.3; // s: "late" is "wave" this much later
const lines = ['t,line,one,noisy,gappy,square,wave,late'];
for (let i = 0; i < ROWS; i++) {
    const t = i * DT;
    const line = 2 * t + 1;
    const noisy = SPIKES.has(i) ? 100 : Math.sin(2 * Math.PI * 0.5 * t) + 0.3 * Math.sin(2 * Math.PI * 30 * t);
    const gappy = i % 500 >= 10 && i % 500 < 13 ? '' : (3 * t).toFixed(6);
    const square = Math.floor(t / 0.5) % 2;
    const wave = Math.sin(2 * Math.PI * 0.37 * t) + 0.5 * Math.sin(2 * Math.PI * 1.13 * t);
    const late = Math.sin(2 * Math.PI * 0.37 * (t - LATE)) + 0.5 * Math.sin(2 * Math.PI * 1.13 * (t - LATE));
    lines.push([t.toFixed(2), line.toFixed(6), 1, noisy.toFixed(6), gappy, square, wave.toFixed(6), late.toFixed(6)].join(','));
}
const file = { name: 'ai-data-tools.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
// Every instant twice (an event in a simulation result): v is the row number.
const PAIRS = 40000;
const repeatLines = ['t,v,w'];
for (let i = 0; i < 2 * PAIRS; i++) repeatLines.push([(Math.floor(i / 2) * 0.01).toFixed(2), i, (i % 2) * 10].join(','));
const repeats = { name: 'ai-repeats.csv', mimeType: 'text/csv', buffer: Buffer.from(repeatLines.join('\n') + '\n') };
// Hourly over 1981–1990 (a calendar axis, over 1 MB): "temp" is the month's
// number since January 1981, plus 1 in the afternoon, so each calendar month
// averages to that number + 0.5 (#585: monthly means).
const hourlyLines = ['date,temp'];
for (let t = Date.UTC(1981, 0, 1); t < Date.UTC(1991, 0, 1); t += 3600e3) {
    const d = new Date(t);
    const month = (d.getUTCFullYear() - 1981) * 12 + d.getUTCMonth();
    hourlyLines.push(`${d.toISOString()},${month + (d.getUTCHours() < 12 ? 0 : 1)}`);
}
const hourly = { name: 'ai-hourly.csv', mimeType: 'text/csv', buffer: Buffer.from(hourlyLines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';
const close = (actual, expected, what, tol = 1e-6) => assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${what}: ${actual} vs ${expected}`);

async function answerConfirm(page, { yes, expect }) {
    await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await page.evaluate(() => document.querySelector('.modal-dialog-ai .modal-message')?.textContent || '');
    await page.waitForFunction(() => document.activeElement?.classList.contains('modal-btn-cancel'), null, { timeout: 5000 });
    if (expect) assert.match(message, expect);
    await page.click(`.modal-dialog-ai ${yes ? '.modal-btn-confirm' : '.modal-btn-cancel'}`);
    await page.waitForFunction(() => !document.querySelector('.modal-dialog-ai'), null, { timeout: 5000 });
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const results = {};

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

async function scenario(mode) {
    const { page, errors, call } = await openApp(mode);
    const out = {};
    const stats = async (name, file = undefined, key = name) => {
        const answer = await call('describe_signal', { signal: { name, ...(file ? { file } : {}) }, stats: true });
        assert.ok(answer.ok, `${mode} ${name}: ${JSON.stringify(answer)}`);
        out[key] = answer.result.stats;
        return answer.result.stats;
    };
    // The standard deviation, and which one (#580): over every row, ÷n. For a
    // signal of 0s and 1s with mean p that is exactly √(p(1 − p)); ÷(n − 1)
    // would be larger by √(n/(n − 1)).
    const sq = await stats('square');
    assert.ok(sq.mean > 0.3 && sq.mean < 0.7, `${mode} square: ${JSON.stringify(sq)}`);
    close(sq.std, Math.sqrt(sq.mean * (1 - sq.mean)), `${mode} std of square, ÷n`, 1e-9);

    const run = async (args) => {
        const answer = await call('run_data_tool', args);
        assert.ok(answer.ok, `${mode} ${args.tool}: ${JSON.stringify(answer)}`);
        return answer.result;
    };

    // The user is half-way through the panel: another tool, another source,
    // a name of their own. No command may touch it.
    const draft = await page.evaluate(() => {
        const set = (id, value) => {
            const el = document.getElementById(id);
            el.value = value;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('data-tool-select', 'detrend');
        set('outlier-variable', 'square');
        document.getElementById('outlier-output-name').value = 'my own name';
        return {
            tool: document.getElementById('data-tool-select').value,
            source: document.getElementById('outlier-variable').value,
            output: document.getElementById('outlier-output-name').value,
        };
    });
    assert.deepEqual(draft, { tool: 'detrend', source: 'square', output: 'my own name' });

    // ─── derivative: the slope of a line ──────────────────────────────
    let made = await run({ tool: 'derivative', signal: { name: 'line' } });
    assert.equal(made.tool, 'derivative');
    assert.equal(made.from, 'line');
    let s = await stats(made.name);
    close(s.min, 2, 'd line min', 1e-4);
    close(s.max, 2, 'd line max', 1e-4);
    assert.equal(s.total, ROWS);

    // ─── integrate: the running integral of a constant ────────────────
    made = await run({ tool: 'integrate', signal: { name: 'one' }, output_name: 'area', params: { method: 'trapezoidal', initial: 5 } });
    assert.equal(made.name, 'area');
    s = await stats('area');
    close(s.min, 5, '∫1 start');
    close(s.max, 5 + (ROWS - 1) * DT, '∫1 end');

    // ─── detrend: a line without its trend ────────────────────────────
    made = await run({ tool: 'detrend', signal: { name: 'line' }, output_name: 'flat', params: { method: 'linear' } });
    s = await stats('flat');
    close(s.rms, 0, 'detrended line', 1e-6);

    // ─── moving average of a line is the line (its middle) ────────────
    made = await run({ tool: 'movingAverage', signal: { name: 'line' }, output_name: 'line ma', params: { window: 5 } });
    s = await stats('line ma');
    close(s.mean, (1 + 2 * (ROWS - 1) * DT + 1) / 2, 'moving average mean', 1e-3);

    // ─── outliers out of bounds ───────────────────────────────────────
    made = await run({ tool: 'removeOutliers', signal: { name: 'noisy' }, output_name: 'clean', params: { method: 'bounds', upper: 10 } });
    assert.equal(made.count, SPIKES.size, 'the spikes counted');
    s = await stats('clean');
    assert.equal(s.missing, SPIKES.size, 'the spikes are holes now');
    assert.ok(s.max < 2);

    // ─── interpolate: the holes filled ────────────────────────────────
    const before = await stats('gappy');
    assert.ok(before.missing > 0);
    made = await run({ tool: 'interpolate', signal: { name: 'gappy' }, output_name: 'filled', params: { method: 'linear' } });
    s = await stats('filled');
    assert.equal(s.missing, 0, 'no hole left');
    close(s.max, 3 * (ROWS - 1) * DT, 'filled max');

    // ─── filter: a Butterworth low-pass removes the 30 Hz ─────────────
    made = await run({
        tool: 'filter', signal: { name: 'clean' }, output_name: 'smooth',
        params: { design: { family: 'butterworth', response: 'lowpass', order: 4, cutoff: 5 }, mode: 'zeroPhase' },
    });
    s = await stats('smooth');
    assert.ok(s.max < 1.1 && s.max > 0.9, `the 0.5 Hz sine stays, the 30 Hz goes: max ${s.max}`);

    // ─── interarrival: the half-periods of a square wave ──────────────
    made = await run({ tool: 'interarrival', signal: { name: 'square' }, output_name: 'half periods', params: { edge: 'both' } });
    s = await stats('half periods');
    close(s.min, 0.5, 'half period min', 1e-6);
    close(s.max, 0.5, 'half period max', 1e-6);

    // ─── the refusals ─────────────────────────────────────────────────
    let answer = await call('run_data_tool', { tool: 'derivative', signal: { name: 'line' }, output_name: 'area' });
    assert.equal(answer.error?.code, 'name_taken');
    answer = await call('run_data_tool', { tool: 'filter', signal: { name: 'line' }, params: { design: { family: 'butterworth', response: 'bandpass', cutoff: 1 } } });
    assert.equal(answer.error?.code, 'invalid_arguments');
    assert.match(answer.error.message, /cutoff_high/);
    answer = await call('run_data_tool', {
        tool: 'filter', signal: { name: 'line' },
        params: { design: { family: 'butterworth', response: 'lowpass', cutoff: 1 }, manual: { b: [1], a: [1] } },
    });
    assert.equal(answer.error?.code, 'invalid_arguments');
    answer = await call('run_data_tool', { tool: 'filter', signal: { name: 'line' }, output_name: 'boom', params: { manual: { b: [1], a: [1, -2] } } });
    assert.equal(answer.error?.code, 'tool_refused', JSON.stringify(answer));
    assert.ok(answer.error.message.length > 0, 'the panel\'s own message says why');
    answer = await call('list_variables', { file: (await call('get_state', {})).result.files[0].id, filter: 'boom' });
    assert.equal(answer.result.matched, 0, 'a refused tool makes nothing');
    answer = await call('run_data_tool', { tool: 'derivative', signal: { name: 'nope' } });
    assert.equal(answer.error?.code, 'signal_not_found');

    // ─── plot ─────────────────────────────────────────────────────────
    made = await run({ tool: 'derivative', signal: { name: 'area' }, output_name: 'rate', plot: 'active' });
    assert.ok(made.plot, JSON.stringify(made));
    const traces = await page.evaluate(() => {
        const pm = window.app.plotManager;
        return [...pm.plots.values()].flatMap(p => (p.traces || []).map(t => t.varName));
    });
    assert.ok(traces.includes('rate'), `drawn: ${traces}`);
    s = await stats('rate');
    close(s.min, 1, 'd/dt of ∫1', 1e-4);
    close(s.max, 1, 'd/dt of ∫1', 1e-4);

    // ─── create_formula ───────────────────────────────────────────────
    let formula = await call('create_formula', { name: 'double', formula: '2 * line - one' });
    assert.ok(formula.ok, JSON.stringify(formula));
    assert.equal(formula.result.warning, undefined, 'it has an SQL form: every row');
    s = await stats('double');
    close(s.min, 1, 'double min');
    close(s.max, 2 * (1 + 2 * (ROWS - 1) * DT) - 1, 'double max');
    formula = await call('create_formula', { name: 'double', formula: 'line' });
    assert.equal(formula.error?.code, 'name_taken');
    formula = await call('create_formula', { name: 'broken', formula: 'line +' });
    assert.equal(formula.error?.code, 'formula_error');
    assert.ok(formula.error.message.length > 0);
    if (mode === 'lazy') {
        // A variable over the overview only (as a generated row index is): a
        // formula over it has no SQL form, and the answer says so.
        await page.evaluate(() => {
            const data = [...window.app.plotManager.files.values()][0].data;
            data.variables.overviewOnly = { ...data.variables.line, name: 'overviewOnly', derived: true, _duckdbCol: undefined };
        });
        formula = await call('create_formula', { name: 'onOverview', formula: 'overviewOnly + 1' });
        assert.ok(formula.ok, JSON.stringify(formula));
        assert.match(formula.result.warning || '', /overview only/, 'no silent sample');
    }
    // A formula built on a tool's output, to go with it.
    formula = await call('create_formula', { name: 'rate2', formula: 'rate * 2' });
    assert.ok(formula.ok, JSON.stringify(formula));

    // ─── delete_variable: asks, and takes what is built on it ─────────
    answer = await call('delete_variable', { signal: { name: 'line' } });
    assert.equal(answer.error?.code, 'not_deletable', 'the file\'s own signal stays');
    let pending = call('delete_variable', { signal: { name: 'area' } });
    await answerConfirm(page, { yes: false, expect: /area/ });
    assert.equal((await pending).error?.code, 'denied_by_user');
    pending = call('delete_variable', { signal: { name: 'area' } });
    await answerConfirm(page, { yes: true, expect: /rate/ });
    answer = await pending;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual([...answer.result.also_deleted].sort(), ['rate', 'rate2']);
    const left = await page.evaluate(() => Object.keys([...window.app.plotManager.files.values()][0].data.variables));
    for (const gone of ['area', 'rate', 'rate2']) assert.ok(!left.includes(gone), `${gone} deleted`);
    assert.ok(left.includes('double'));
    const drawn = await page.evaluate(() => [...window.app.plotManager.plots.values()].flatMap(p => (p.traces || []).map(t => t.varName)));
    assert.ok(!drawn.includes('rate'), 'and off the plot');
    for (const gone of ['area', 'rate']) delete out[gone];

    // ─── resample: one signal on a coarser grid ───────────────────────
    const mainFile = (await call('get_state', {})).result.files[0].id;
    made = await run({ tool: 'resample', signal: { name: 'line' }, params: { step: 0.02, method: 'linear' }, output_name: 'line 50 Hz' });
    assert.equal(made.source_file, mainFile);
    assert.notEqual(made.file, mainFile, 'a dataset of its own');
    assert.deepEqual(made.variables, ['line']);
    assert.equal(made.count, Math.floor(((ROWS - 1) * DT) / 0.02) + 1, 'half the samples');
    const coarse = made.file;
    s = await stats('line', coarse, 'resampled line');
    close(s.min, 1, 'resampled min');
    close(s.max, 1 + 2 * Math.floor((ROWS - 1) / 2) * 0.02, 'resampled max');
    assert.equal(s.total, made.count);
    // Every variable, twice the rate, drawn.
    made = await run({ tool: 'resample', file: mainFile, params: { gridMode: 'factor', factor: 2 }, plot: 'active' });
    assert.ok(made.variables.includes('line') && made.variables.includes('late'), JSON.stringify(made.variables));
    assert.equal(made.count, 2 * ROWS - 1);
    assert.ok(made.plot, 'drawn');
    s = await stats('one', made.file, 'one at 200 Hz');
    assert.deepEqual([s.min, s.max, s.missing], [1, 1, 0]);
    answer = await call('run_data_tool', { tool: 'resample', file: mainFile, params: { gridMode: 'step' } });
    assert.equal(answer.error?.code, 'invalid_arguments', 'a step grid needs its step');
    answer = await call('run_data_tool', { tool: 'resample', file: mainFile, params: { step: 1 }, output_name: 'line 50 Hz' });
    assert.equal(answer.error?.code, 'name_taken', 'a dataset name already open');

    // ─── xcorr: how late "late" is ────────────────────────────────────
    made = await run({ tool: 'xcorr', signal: { file: mainFile, name: 'wave' }, params: { second: 'late', maxLag: 2 }, output_name: 'wave × late' });
    assert.deepEqual(made.variables, ['r_xy']);
    close(Math.abs(made.peak.lag), LATE, 'the peak sits at the delay', 1e-9);
    assert.ok(made.peak.value > 0.99, `coeff peak ${made.peak.value}`);
    assert.equal(made.count, 2 * Math.round(2 / DT) + 1, 'lags −2 s … 2 s');
    s = await stats('r_xy', made.file, 'r_xy');
    close(s.max, made.peak.value, 'the peak is the largest r');
    // Left out: the autocorrelation, over a quarter of the span.
    made = await run({ tool: 'xcorr', signal: { file: mainFile, name: 'wave' } });
    assert.deepEqual(made.variables, ['r_xx']);
    close(made.peak.lag, 0, 'an autocorrelation peaks at 0');
    assert.equal(made.count, 2 * Math.round(Number((((ROWS - 1) * DT) / 4).toPrecision(3)) / DT) + 1);
    answer = await call('run_data_tool', { tool: 'xcorr', signal: { file: mainFile, name: 'wave' }, params: { second: 'nope' } });
    assert.equal(answer.error?.code, 'signal_not_found');

    // ─── collapse: nothing to do here; a file of repeats ──────────────
    answer = await call('run_data_tool', { tool: 'collapse', file: mainFile });
    assert.equal(answer.error?.code, 'tool_refused');
    assert.equal(answer.error.reason, 'dataToolCollapseNothing', JSON.stringify(answer));
    // ─── the user's draft is where they left it (opening another
    // file, next, makes it the active one: the panel starts afresh for it) ───────────────────────
    const after = await page.evaluate(() => ({
        tool: document.getElementById('data-tool-select').value,
        source: document.getElementById('outlier-variable').value,
        output: document.getElementById('outlier-output-name').value,
    }));
    assert.deepEqual(after, draft, 'the panel shows what the user left in it');

    await page.setInputFiles('#file-input', [repeats]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()].some(f => f.data?.variables?.w), null, { timeout: 120000 });
    const repeatFile = (await call('get_state', {})).result.files.find(f => f.name === 'ai-repeats.csv').id;
    assert.equal(await page.evaluate(id => !!window.app.plotManager.files.get(id).data._duckdb, repeatFile), mode === 'lazy');
    made = await run({ tool: 'collapse', file: repeatFile, params: { aggregate: 'mean' } });
    assert.equal(made.count, PAIRS);
    assert.equal(made.collapsed, PAIRS);
    s = await stats('v', made.file, 'collapsed v');
    close(s.min, 0.5, 'the mean of rows 0 and 1');
    close(s.max, 2 * PAIRS - 1.5, 'the mean of the last pair');
    made = await run({ tool: 'collapse', signal: { file: repeatFile, name: 'w' }, params: { aggregate: 'last' }, output_name: 'w last' });
    assert.deepEqual(made.variables, ['w']);
    s = await stats('w', made.file, 'w last');
    assert.deepEqual([s.min, s.max, s.total], [10, 10, PAIRS], 'the last of each pair');

    // ─── resample by calendar month (#585) ─────────────────────────────
    answer = await call('run_data_tool', { tool: 'resample', file: mainFile, params: { gridMode: 'calendar', period: 'month', method: 'mean' } });
    assert.equal(answer.error?.reason, 'dataToolResampleCalendarNotDatetime', `seconds have no months: ${JSON.stringify(answer)}`);
    await page.setInputFiles('#file-input', [hourly]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()].some(f => f.data?.variables?.temp), null, { timeout: 120000 });
    const hourlyFile = (await call('get_state', {})).result.files.find(f => f.name === 'ai-hourly.csv').id;
    assert.equal(await page.evaluate(id => !!window.app.plotManager.files.get(id).data._duckdb, hourlyFile), mode === 'lazy');
    made = await run({ tool: 'resample', file: hourlyFile, params: { gridMode: 'calendar', period: 'month', method: 'mean' }, output_name: 'temp monthly' });
    assert.deepEqual(made.variables, ['temp']);
    assert.equal(made.count, 120, 'ten years of months');
    const span = await page.evaluate(id => {
        const meta = window.app.plotManager.files.get(id).data.metadata;
        return [meta.timeStart, meta.timeEnd, meta.timeKind, meta.resample?.period];
    }, made.file);
    assert.deepEqual(span, [Date.UTC(1981, 0, 1), Date.UTC(1990, 11, 1), 'datetime', 'month'], 'labelled at the start of each month');
    s = await stats('temp', made.file, 'temp monthly');
    assert.deepEqual([s.min, s.max, s.mean, s.total, s.missing], [0.5, 119.5, 60, 120, 0], 'January 1981 is 0.5, December 1990 119.5');
    // Left out, the method is the mean; a point method is refused by name.
    made = await run({ tool: 'resample', file: hourlyFile, params: { gridMode: 'calendar', period: 'year' }, output_name: 'temp yearly' });
    assert.equal(made.count, 10);
    s = await stats('temp', made.file, 'temp yearly');
    // 1981: each month's k + 0.5, weighted by its days.
    let year1981 = 0;
    for (let k = 0; k < 12; k++) year1981 += (k + 0.5) * (Date.UTC(1981, k + 1, 1) - Date.UTC(1981, k, 1)) / 86400e3;
    close(s.min, year1981 / 365, 'the mean of 1981', 1e-12);
    answer = await call('run_data_tool', { tool: 'resample', file: hourlyFile, params: { gridMode: 'calendar', period: 'month', method: 'linear' } });
    assert.equal(answer.error?.code, 'tool_refused');
    assert.equal(answer.error.reason, 'dataToolResampleCalendarBinOnly', JSON.stringify(answer));
    // The panel, on the same file: the option is offered, and its summary
    // names the period and the count; a point method is refused there too.
    const panel = await page.evaluate(async () => {
        const set = (id, value) => {
            const el = document.getElementById(id);
            el.value = value;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const before = {
            tool: document.getElementById('data-tool-select').value,
            mode: document.getElementById('resample-grid-mode').value,
            method: document.getElementById('resample-method').value,
        };
        set('data-tool-select', 'resample');
        const read = async () => {
            for (let i = 0; i < 600 && /…$/.test(document.getElementById('resample-info').textContent); i++) await new Promise(r => setTimeout(r, 100));
            return document.getElementById('resample-info').textContent;
        };
        await read();
        set('resample-grid-mode', 'calendar');
        set('resample-period', 'month');
        set('resample-method', 'mean');
        const option = [...document.getElementById('resample-grid-mode').options].find(o => o.value === 'calendar');
        const out = { disabled: option.disabled, mode: document.getElementById('resample-grid-mode').value, mean: await read() };
        set('resample-method', 'linear');
        out.linear = await read();
        out.invalid = document.getElementById('resample-info').classList.contains('invalid');
        set('resample-method', before.method);
        set('resample-grid-mode', before.mode);
        set('data-tool-select', before.tool);
        return out;
    });
    assert.equal(panel.disabled, false, 'the panel offers calendar periods on a calendar axis');
    assert.equal(panel.mode, 'calendar');
    assert.match(panel.mean, /calendar month/, panel.mean);
    assert.match(panel.mean, /→ 120\b/, panel.mean);
    assert.match(panel.linear, /bin method/, panel.linear);
    assert.equal(panel.invalid, true, 'a point method is refused in the panel');

    // ─── a 0/1 signal: what the panel offers is what the command runs on ─
    if (mode === 'memory') {
        // A step() of a formula holds only 0 and 1, so it is a boolean signal
        // (an SPWM made by hand, as an assistant once did). A filter made on it
        // by the command must open in the panel with its source and name: the
        // ✎ once showed "No numeric variables" and an empty name.
        const made01 = await call('create_dataset', {
            axis: { kind: 'seconds', duration_s: 0.04, rate_hz: 2e5 },
            signals: [{ name: 'pulses', formula: 'step(sin(2*pi*50*t) - (2*abs(2*mod(5000*t, 1) - 1) - 1))' }],
        });
        assert.ok(made01.ok, JSON.stringify(made01));
        const pulsesFile = made01.result.file;
        assert.equal(await page.evaluate(id => window.app.plotManager.files.get(id).data.variables.pulses.dataType, pulsesFile), 'boolean');
        made = await run({ tool: 'filter', signal: { file: pulsesFile, name: 'pulses' }, params: { design: { family: 'butterworth', response: 'lowpass', order: 2, cutoff: 100 } } });
        assert.equal(made.name, 'pulses filtered');
        const form = await page.evaluate(id => {
            window.app._enterDataToolEditing(id, 'pulses filtered');
            const out = {
                tool: document.getElementById('data-tool-select').value,
                source: document.getElementById('outlier-variable').value,
                output: document.getElementById('outlier-output-name').value,
            };
            window.app._exitDataToolEditing();
            return out;
        }, pulsesFile);
        assert.deepEqual(form, { tool: 'filter', source: 'pulses', output: 'pulses filtered' }, 'its ✎ finds the 0/1 source');
        // And the command can edit it in place too.
        made = await run({ tool: 'filter', signal: { file: pulsesFile, name: 'pulses' }, edit: 'pulses filtered', params: { design: { family: 'butterworth', response: 'lowpass', order: 2, cutoff: 200 } } });
        assert.equal(made.edited, 'pulses filtered');
        // "file" beside "signal" naming the same file is the signal form (models
        // keep writing it); another file is refused, and the refusal names it.
        answer = await call('run_data_tool', { file: pulsesFile, signal: { name: 'pulses' }, tool: 'derivative', output_name: 'pulses rate' });
        assert.equal(answer.ok, true, JSON.stringify(answer.error));
        assert.equal(answer.result.name, 'pulses rate');
        answer = await call('run_data_tool', { file: 'f999', signal: { file: pulsesFile, name: 'pulses' }, tool: 'derivative' });
        assert.equal(answer.error?.code, 'invalid_arguments');
        assert.match(answer.error.message, /"file", which does not apply here/, answer.error.message);
    } else {
        // In memory-saving mode a 0/1 signal is a DOUBLE column of the engine:
        // the panel offers it and the command runs on it, as in memory
        // (the values of both are compared in e2e-lazy-mat).
        const offered = await page.evaluate((id) => {
            const data = window.app.plotManager.files.get(id).data;
            window.__squareType = data.variables.square.dataType;
            data.variables.square.dataType = 'boolean';
            const names = window.app._getDataToolSourceEntries(data, 'filter').map(([name]) => name);
            return names.includes('square');
        }, mainFile);
        assert.equal(offered, true, 'the panel offers it');
        made = await run({ tool: 'filter', signal: { file: mainFile, name: 'square' }, output_name: 'square smooth', params: { design: { family: 'butterworth', response: 'lowpass', cutoff: 1 } } });
        assert.equal(made.name, 'square smooth');
        await page.evaluate((id) => { window.app.plotManager.files.get(id).data.variables.square.dataType = window.__squareType; }, mainFile);
    }

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return out;
}

try {
    results.memory = await scenario('memory');
    console.log('e2e ai-data-tools: memory ok');
    results.lazy = await scenario('lazy');
    console.log('e2e ai-data-tools: lazy ok');
    // The same bits in both modes, but for the linear detrend: its fit's sums
    // are added in another order on a lazy file (SQL), so it matches to
    // rounding (docs/any-size-files.md, "Detrend media / lineal / polinomio").
    const { flat: lazyFlat, ...lazyRest } = results.lazy;
    const { flat: memoryFlat, ...memoryRest } = results.memory;
    assert.deepEqual(lazyRest, memoryRest);
    for (const key of ['min', 'max', 'mean', 'rms']) close(lazyFlat[key], memoryFlat[key], `flat ${key}`, 1e-10);
    assert.equal(lazyFlat.missing, memoryFlat.missing);
    console.log('e2e ai-data-tools: memory and lazy answer the same');
} finally {
    await browser.close();
    await server.close();
}
