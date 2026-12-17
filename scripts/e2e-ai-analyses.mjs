// The analyses of a calendar file through the AI assistant's set_analysis and
// get_analysis_result (src/ai/commands.js), run in the real app the way the
// desktop's MCP server runs them, on the same CSV open in memory and in
// memory-saving (lazy) mode:
//
//   - heatmap: Day × hour with fixed 1 h rows and the maximum of each cell,
//     a range; the hottest cell is at 12:00 on a weekday, the coolest on a
//     weekend night; the options panel shows what was set;
//   - temporal-profile: the mean day by hour (24 bins, the highest at 12:00),
//     then split by day type (workdays above weekends at noon);
//   - integral: a constant 2 kW over the whole file (2 × its hours, kW·h with
//     the unit named by unitOverride), then by month and the total;
//   - a plot without a calendar axis is refused for the heatmap;
//   - memory and lazy answer the same, within a relative 1e-9 where DuckDB
//     sums in another order.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-analyses`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

// Every 5 minutes for 120 days from Monday 1 January 2024, UTC. "p" peaks at
// 12:30 every day, 3 lower on weekends; "c" is a constant 2.
const STEP_MIN = 5;
const DAYS = 120;
const ROWS = DAYS * 24 * 60 / STEP_MIN;
const T0 = Date.UTC(2024, 0, 1);
const lines = ['time,p,c,n'];
for (let i = 0; i < ROWS; i++) {
    const ms = T0 + i * STEP_MIN * 60000;
    const date = new Date(ms);
    const hours = date.getUTCHours() + date.getUTCMinutes() / 60;
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
    const p = 10 + 5 * Math.sin(2 * Math.PI * (hours - 6.5) / 24) - (weekend ? 3 : 0) + ((i * 7919) % 101) / 10000;
    lines.push(`${date.toISOString().slice(0, 19)}Z,${p.toFixed(6)},2,${i % 7}`);
}
const calendarFile = { name: 'ai-analyses.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const secondsFile = { name: 'ai-seconds.csv', mimeType: 'text/csv', buffer: Buffer.from('time,v\n0,1\n1,2\n2,3\n3,4\n') };
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

async function openApp(mode) {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    if (mode === 'lazy') {
        await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    }
    await page.setInputFiles('#file-input', [calendarFile]);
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

const done = (answer) => {
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.status, 'done', JSON.stringify(answer.result));
    return answer.result;
};

async function scenario(mode) {
    const { page, errors, call } = await openApp(mode);
    const out = {};
    const state = await call('get_state', {});
    const [f] = state.result.files;
    assert.equal(f.rows, ROWS);
    assert.equal(f.time.kind, 'calendar');
    let answer = await call('add_signal', { plot: 'active', signals: [{ name: 'p' }] });
    assert.ok(answer.ok, JSON.stringify(answer));

    // ─── Heatmap ──────────────────────────────────────────────────────
    let result = done(await call('set_analysis', {
        plot: 'active', analysis: 'heatmap', wait_s: 120,
        params: { calendarMode: 'day-hour', rowStepMode: 'fixed', rowStepMinutes: 60, aggregation: 'max' },
    }));
    assert.equal(result.settings.calendarMode, 'day-hour');
    assert.equal(result.settings.rowStepMinutes, 60);
    assert.equal(result.settings.aggregation, 'max');
    let heat = result.result.signals[0];
    assert.deepEqual(heat.signal, { file: f.id, name: 'p' });
    assert.equal(heat.rows, 24);
    assert.equal(heat.columns, DAYS);
    assert.equal(heat.first_column, '2024-01-01');
    assert.equal(heat.max.row, '12:00', JSON.stringify(heat));
    assert.ok(![0, 6].includes(new Date(heat.max.column).getUTCDay()), `the hottest cell is on a weekday: ${heat.max.column}`);
    assert.ok([0, 6].includes(new Date(heat.min.column).getUTCDay()), `the coolest cell is on a weekend: ${heat.min.column}`);
    out.heatmap = result.result;
    // The panel shows what was set.
    const panel = await page.evaluate(() => ({
        aggregation: [...document.querySelectorAll('.heatmap-select')].map(s => s.value),
        rowStep: document.querySelector('[data-heatmap-row-step]')?.value,
    }));
    assert.ok(panel.aggregation.includes('max'), JSON.stringify(panel));
    assert.equal(panel.rowStep, '60');
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'heatmap', wait_s: 120,
        params: { calendarMode: 'week-day', aggregation: 'mean' },
        range: { start: '2024-02-05T00:00:00Z', end: '2024-03-03T23:59:00Z' },
    }));
    assert.deepEqual(result.range, { start: '2024-02-05T00:00:00.000Z', end: '2024-03-03T23:59:00.000Z' });
    assert.equal(result.result.signals[0].columns, 4, 'four whole weeks');
    heat = result.result.signals[0];
    assert.equal(heat.rows, 7);
    assert.equal(heat.first_column, '2024-02-05');
    assert.ok(['Saturday', 'Sunday'].includes(heat.min.row), JSON.stringify(heat));
    out.heatmapRange = result.result;
    answer = await call('get_analysis_result', { plot: 'active' });
    assert.deepEqual(done(answer).result, out.heatmapRange, 'get_analysis_result: the result on screen');

    // ─── Temporal profile ─────────────────────────────────────────────
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'temporal-profile', wait_s: 120, range: { full: true },
        params: { period: 'day', resolutionMinutes: 60 },
    }));
    assert.equal(result.settings.period, 'day');
    assert.equal(result.settings.resolutionMinutes, 60);
    let profile = result.result;
    assert.equal(profile.period, 'day');
    assert.equal(profile.signals.length, 1);
    assert.equal(profile.signals[0].bins, 24);
    assert.equal(profile.signals[0].periods.included, DAYS);
    const noon = bins => bins.find(b => b.bin === '12:00');
    const highest = bins => bins.reduce((a, b) => (b.mean > a.mean ? b : a));
    assert.equal(highest(profile.signals[0].profile).bin, '12:00', JSON.stringify(profile.signals[0].profile));
    out.profile = profile;
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'temporal-profile', wait_s: 120,
        params: { dayGrouping: 'day-type', combineWeekends: true },
    }));
    profile = result.result;
    const byCategory = Object.fromEntries(profile.signals.map(s => [s.category, s]));
    assert.ok(byCategory.workday && byCategory.weekend, JSON.stringify(profile.signals.map(s => s.category)));
    assert.ok(noon(byCategory.workday.profile).mean - noon(byCategory.weekend.profile).mean > 2.9, 'workdays above weekends');
    out.profileByType = profile;

    // ─── Integral ─────────────────────────────────────────────────────
    answer = await call('remove_signal', { plot: 'active', signal: { name: 'p' } });
    answer = await call('set_analysis', { plot: 'active', analysis: 'none' });
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'c' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'integral', wait_s: 120, range: { full: true },
        params: { unitOverride: 'kW', integralUnit: 'hour', extendLastSample: false, scale: '1' },
    }));
    assert.equal(result.settings.unitOverride, 'kW');
    const [total] = result.result.rows;
    assert.equal(total.signal, 'c');
    assert.equal(total.integral_unit, 'kW·h');
    const hours = (ROWS - 1) * STEP_MIN / 60;
    assert.ok(Math.abs(total.integral - 2 * hours) < 1e-5 * 2 * hours, // six significant digits
        `2 kW × ${hours} h: ${total.integral}`);
    out.integral = result.result;
    result = done(await call('set_analysis', { plot: 'active', analysis: 'integral', wait_s: 120, params: { groupBy: 'month' } }));
    const months = result.result.rows.filter(r => r.group === 'month');
    assert.deepEqual(months.map(r => r.period_start?.slice(0, 7)), ['2024-01', '2024-02', '2024-03', '2024-04']);
    assert.ok(Math.abs(months[1].integral - 2 * 29 * 24) < 1e-5 * 2000, `February 2024: ${months[1].integral}`);
    const grandTotal = result.result.rows.find(r => r.group === 'total');
    assert.equal(grandTotal?.integral, total.integral, 'and the total, as the CSV export writes it');
    out.integralByMonth = result.result;
    answer = await call('set_analysis', { plot: 'active', analysis: 'integral', params: { groupBy: 'decade' } });
    assert.equal(answer.error?.code, 'invalid_arguments');

    // ─── No calendar axis: no heatmap ─────────────────────────────────
    await page.setInputFiles('#file-input', [secondsFile]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 2, null, { timeout: 60000 });
    const seconds = (await call('get_state', {})).result.files.find(file => file.name === 'ai-seconds.csv');
    answer = await call('create_plot', {});
    assert.ok(answer.ok, JSON.stringify(answer));
    const [other] = answer.result.created;
    answer = await call('add_signal', { plot: other, signals: [{ file: seconds.id, name: 'v' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('set_analysis', { plot: other, analysis: 'heatmap' });
    assert.equal(answer.error?.code, 'not_available_in_mode', JSON.stringify(answer));
    assert.match(answer.error.message, /calendar/);

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return out;
}

// Equal, numbers within a relative `tol` (DuckDB sums in another order).
function near(a, b, tol, where = '') {
    if (typeof a === 'number' && typeof b === 'number') {
        assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)), `${where}: ${a} vs ${b}`);
        return;
    }
    if (a && b && typeof a === 'object') {
        assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${where}: the same keys`);
        for (const key of Object.keys(a)) near(a[key], b[key], tol, `${where}.${key}`);
        return;
    }
    assert.equal(a, b, where);
}

try {
    const memory = await scenario('memory');
    console.log('e2e ai-analyses: memory ok');
    const lazy = await scenario('lazy');
    console.log('e2e ai-analyses: lazy ok');
    for (const key of Object.keys(memory)) near(lazy[key], memory[key], 1e-9, key);
    console.log('e2e ai-analyses: memory and lazy answer the same');
} finally {
    await browser.close();
    await server.close();
}
