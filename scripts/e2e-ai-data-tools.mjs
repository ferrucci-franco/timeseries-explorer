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
//   - "plot" also draws the new signal.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-data-tools`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 30000; // over 1 MB, so the lazy run opens it in memory-saving mode
const DT = 0.01; // 100 Hz
const SPIKES = new Set([1234, 5000, 12345, 17777]);
const lines = ['t,line,one,noisy,gappy,square'];
for (let i = 0; i < ROWS; i++) {
    const t = i * DT;
    const line = 2 * t + 1;
    const noisy = SPIKES.has(i) ? 100 : Math.sin(2 * Math.PI * 0.5 * t) + 0.3 * Math.sin(2 * Math.PI * 30 * t);
    const gappy = i % 500 >= 10 && i % 500 < 13 ? '' : (3 * t).toFixed(6);
    const square = Math.floor(t / 0.5) % 2;
    lines.push([t.toFixed(2), line.toFixed(6), 1, noisy.toFixed(6), gappy, square].join(','));
}
const file = { name: 'ai-data-tools.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';
const close = (actual, expected, what, tol = 1e-6) => assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${what}: ${actual} vs ${expected}`);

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
    const stats = async (name) => {
        const answer = await call('describe_signal', { signal: { name }, stats: true });
        assert.ok(answer.ok, `${mode} ${name}: ${JSON.stringify(answer)}`);
        out[name] = answer.result.stats;
        return answer.result.stats;
    };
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

    // ─── the user's draft is where they left it ───────────────────────
    const after = await page.evaluate(() => ({
        tool: document.getElementById('data-tool-select').value,
        source: document.getElementById('outlier-variable').value,
        output: document.getElementById('outlier-output-name').value,
    }));
    assert.deepEqual(after, draft, 'the panel shows what the user left in it');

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
