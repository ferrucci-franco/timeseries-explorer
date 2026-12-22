// The file commands an AI assistant calls (src/ai/commands.js, stage 2e-1),
// run in the real app on the same CSV open in memory and in memory-saving
// (lazy) mode:
//
//   - list_variables pages through a file with more variables than get_state
//     lists, filters by a substring or a glob, and says a text column is not
//     plottable;
//   - describe_signal answers a signal's unit, type and rows, and with
//     "stats" the panel Σ's figures over every row (missing samples counted),
//     the same bits in both modes; statistics need the privacy level
//     "results", and a text column has none;
//   - set_file_transform scales and moves the values (the statistics follow),
//     crops a calendar axis with ISO date-times and shifts it in seconds
//     (get_state's time range follows), shows it as seconds elapsed (which
//     clears crop and shift, as the panel's Format does) and crops that in
//     seconds; "reset" clears it all.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-files`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 20000;
const EXTRA = 25; // c00…c24: more variables than get_state lists (20)
const T0 = Date.UTC(2024, 0, 1);
const header = ['time', 'a', 'b', 'label', ...Array.from({ length: EXTRA }, (_, k) => `c${String(k).padStart(2, '0')}`)];
const lines = [header.join(',')];
const aValues = [];
for (let i = 0; i < ROWS; i++) {
    const iso = `${new Date(T0 + i * 1000).toISOString().slice(0, 19)}Z`;
    // Every 1000th sample of a is missing.
    const a = i % 1000 === 7 ? NaN : Number((Math.sin(i / 50) * 3 + (i % 13) / 10).toFixed(4));
    aValues.push(a);
    const extras = Array.from({ length: EXTRA }, (_, k) => (i + k) % 7);
    lines.push([iso, Number.isNaN(a) ? '' : a.toFixed(4), (i / 100).toFixed(2), i % 2 ? 'on' : 'off', ...extras].join(','));
}
const file = { name: 'ai-files.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';

// Σ's own arithmetic, over the rows asked (createSeriesStatsAccumulator).
function expectedStats(values) {
    let n = 0, sum = 0, sumSq = 0, min = Infinity, max = -Infinity, missing = 0;
    for (const v of values) {
        if (!Number.isFinite(v)) { missing++; continue; }
        n++; sum += v; sumSq += v * v;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    return { min, max, mean: sum / n, rms: Math.sqrt(sumSq / n), missing, total: values.length };
}
const close = (actual, expected, what, tol = 1e-9) => assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${what}: ${actual} vs ${expected}`);
const checkStats = (stats, expected, what) => {
    for (const key of ['min', 'max', 'mean', 'rms']) close(stats[key], expected[key], `${what} ${key}`);
    assert.equal(stats.missing, expected.missing, `${what} missing`);
    assert.equal(stats.total, expected.total, `${what} total`);
};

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

    // ─── get_state points at list_variables ───────────────────────────
    let state = await call('get_state', {});
    assert.ok(state.ok, JSON.stringify(state));
    const [f] = state.result.files;
    const fileId = f.id;
    assert.equal(f.time.kind, 'calendar');
    assert.equal(f.variables.count, 3 + EXTRA);
    assert.equal(f.variables.first.length, 20);
    assert.match(f.variables.more, /list_variables\(file="f\d+", offset=20\)/);

    // ─── list_variables ───────────────────────────────────────────────
    let answer = await call('list_variables', { file: fileId, limit: 10 });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.total, 3 + EXTRA);
    assert.equal(answer.result.variables.length, 10);
    assert.equal(answer.result.next_offset, 10);
    const all = [];
    for (let offset = 0; offset !== undefined;) {
        const page = await call('list_variables', { file: fileId, offset, limit: 7 });
        all.push(...page.result.variables);
        offset = page.result.next_offset;
    }
    assert.deepEqual(all.map(v => v.name).sort(), header.slice(1).sort(), 'the pages hold every variable once');
    assert.equal(all.find(v => v.name === 'label').not_plottable, 'text');
    answer = await call('list_variables', { file: fileId, filter: 'c1*' });
    assert.deepEqual(answer.result.variables.map(v => v.name), Array.from({ length: 10 }, (_, k) => `c1${k}`), 'a glob');
    assert.equal(answer.result.matched, 10);
    answer = await call('list_variables', { file: fileId, filter: 'C2' });
    assert.deepEqual(answer.result.variables.map(v => v.name), ['c20', 'c21', 'c22', 'c23', 'c24'], 'a substring, any case');
    answer = await call('list_variables', { file: 'f99' });
    assert.equal(answer.error?.code, 'file_not_found');

    // ─── describe_signal ──────────────────────────────────────────────
    answer = await call('describe_signal', { signal: { name: 'a' } });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.type, 'number');
    assert.equal(answer.result.kind, 'signal');
    assert.equal(answer.result.rows, ROWS);
    assert.equal(answer.result.mode, mode);
    assert.equal(answer.result.stats, undefined, 'no statistics unless asked');
    answer = await call('describe_signal', { signal: { name: 'a' }, stats: true });
    assert.ok(answer.ok, JSON.stringify(answer));
    checkStats(answer.result.stats, expectedStats(aValues), 'a');
    // Where the max and min first occur, on the calendar axis: an ISO time, to put a cursor at.
    {
        const finite = aValues.map((v, i) => [v, i]).filter(([v]) => Number.isFinite(v));
        const firstAt = target => new Date(T0 + finite.find(([v]) => v === target)[1] * 1000).toISOString();
        const max = Math.max(...finite.map(([v]) => v));
        const min = Math.min(...finite.map(([v]) => v));
        assert.equal(answer.result.stats.max_at, firstAt(max), `${mode}: max_at`);
        assert.equal(answer.result.stats.min_at, firstAt(min), `${mode}: min_at`);
    }
    out.stats = answer.result.stats;
    answer = await call('describe_signal', { signal: { name: 'label' }, stats: true });
    assert.equal(answer.error?.code, 'not_plottable');
    answer = await call('describe_signal', { signal: { name: 'A' } });
    assert.equal(answer.error?.code, 'signal_not_found');
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'structure'));
    answer = await call('describe_signal', { signal: { name: 'a' }, stats: true });
    assert.equal(answer.error?.code, 'privacy_level', 'statistics are results');
    answer = await call('describe_signal', { signal: { name: 'a' } });
    assert.ok(answer.ok, 'the description alone is structure');
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));

    // ─── set_file_transform: gain and offset ──────────────────────────
    answer = await call('set_file_transform', { file: fileId, gain: 2, y_offset: 1 });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.transform.gain, 2);
    assert.equal(answer.result.transform.y_offset, 1);
    assert.equal(answer.result.transform.time_display, 'calendar');
    answer = await call('describe_signal', { signal: { name: 'a' }, stats: true });
    checkStats(answer.result.stats, expectedStats(aValues.map(v => v * 2 + 1)), 'a × 2 + 1');
    out.scaled = answer.result.stats;

    // ─── crop on the calendar, then shift ─────────────────────────────
    const iso = s => `${new Date(T0 + s * 1000).toISOString().slice(0, 19)}.000Z`;
    answer = await call('set_file_transform', { file: fileId, reset: true, crop_start: iso(100), crop_end: iso(2100) });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.transform.gain, 1, 'reset first');
    assert.equal(answer.result.transform.crop_start, iso(100));
    assert.equal(answer.result.transform.crop_end, iso(2100));
    assert.equal(Date.parse(answer.result.time.start), T0 + 100 * 1000);
    assert.equal(Date.parse(answer.result.time.end), T0 + 2100 * 1000);
    answer = await call('describe_signal', { signal: { name: 'a' }, stats: true });
    checkStats(answer.result.stats, expectedStats(aValues.slice(100, 2101)), 'a over the crop');
    out.cropped = answer.result.stats;
    answer = await call('set_file_transform', { file: fileId, time_shift: 3600 });
    assert.equal(answer.result.transform.time_shift, 3600);
    assert.equal(answer.result.transform.crop_start, iso(100), 'the crop stays on the file\'s own axis');
    assert.equal(Date.parse(answer.result.time.start), T0 + (3600 + 100) * 1000, 'the axis moved by an hour');
    state = await call('get_state', {});
    assert.equal(Date.parse(state.result.files[0].time.end), T0 + (3600 + 2100) * 1000);
    answer = await call('set_file_transform', { file: fileId, crop_start: 100 });
    assert.equal(answer.error?.code, 'invalid_arguments', 'a calendar axis takes date-times');

    // ─── seconds elapsed: crop and shift cleared, cropped in seconds ──
    answer = await call('set_file_transform', { file: fileId, time_display: 'elapsedSeconds' });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.transform.time_display, 'elapsedSeconds');
    assert.equal(answer.result.transform.crop_start, null);
    assert.equal(answer.result.transform.time_shift, 0);
    assert.equal(answer.result.time.kind, 'seconds');
    assert.equal(answer.result.time.start, 0);
    answer = await call('set_file_transform', { file: fileId, crop_start: 10, crop_end: 20 });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual([answer.result.time.start, answer.result.time.end], [10, 20]);
    answer = await call('describe_signal', { signal: { name: 'a' }, stats: true });
    checkStats(answer.result.stats, expectedStats(aValues.slice(10, 21)), 'a over [10 s, 20 s]');
    answer = await call('set_file_transform', { file: fileId, crop_start: '2024-01-01T00:00:00Z' });
    assert.equal(answer.error?.code, 'invalid_arguments', 'a seconds axis takes numbers');
    // "uncrop" takes the crop off and nothing else: the user's gain stays.
    answer = await call('set_file_transform', { file: fileId, gain: 2 });
    assert.equal(answer.result.transform.gain, 2);
    answer = await call('set_file_transform', { file: fileId, uncrop: true });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual([answer.result.transform.crop_start, answer.result.transform.crop_end, answer.result.transform.gain], [null, null, 2], JSON.stringify(answer.result));
    assert.equal(answer.result.time.start, 0, 'the whole file again');
    answer = await call('set_file_transform', { file: fileId, uncrop: true, crop_start: 5 });
    assert.equal(answer.error?.code, 'invalid_arguments', 'uncrop with a crop is a contradiction');

    // ─── back ─────────────────────────────────────────────────────────
    answer = await call('set_file_transform', { file: fileId, reset: true, time_display: 'calendar' });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.transform, {
        time_shift: 0, gain: 1, y_offset: 0, crop_start: null, crop_end: null,
        time_source: 'file', time_display: 'calendar', clock: '24h',
    });
    assert.equal(answer.result.time.kind, 'calendar');
    answer = await call('set_file_transform', { file: fileId });
    assert.equal(answer.error?.code, 'invalid_arguments', 'something to change');
    // The app keeps what the command set: the panel's own fields.
    const kept = await page.evaluate(id => window.app.files.get(id).transform, fileId);
    assert.deepEqual([kept.gain, kept.yOffset, kept.cropStart, kept.cropEnd, kept.timeDisplayMode], [1, 0, null, null, 'calendar']);

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return out;
}

try {
    results.memory = await scenario('memory');
    console.log('e2e ai-files: memory ok');
    results.lazy = await scenario('lazy');
    console.log('e2e ai-files: lazy ok');
    // Σ's figures over every row: the same bits in both modes.
    assert.deepEqual(results.lazy, results.memory);
    console.log('e2e ai-files: memory and lazy answer the same');
} finally {
    await browser.close();
    await server.close();
}
