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
//   - curve-fit: a line over ten days of a ramp (its slope per hour, R² = 1,
//     every row of the range) and an exponential over another stretch; a
//     signal the plot does not show is refused, and so is a single "range";
//   - trend: two segments, one with a value band that drops a known number
//     of rows, and the curves drawn as asked;
//   - pairs: a 2D plot filled by add_signal "pairs" (not "signals"; a pair
//     shown already is not added twice), then correlation over ten days: r
//     and q at -1 over every row, r and the constant c undefined; None goes
//     back to the 2D plot with its pairs; a time-series analysis is refused
//     on it, and correlation on a time series; then the 2D fit: a line of q
//     against r over the same days (slope -2, intercept 5, R² = 1, every
//     row), one model per pair, the display asked;
//   - a plot without a calendar axis is refused for the heatmap;
//   - memory and lazy answer the same, within a relative 1e-9 where DuckDB
//     sums in another order (1e-6 for the fits and trends, whose sums are
//     DuckDB's: an exact line's residual is 0 in memory, ~1e-7 there; and
//     for the correlation, DuckDB's own).
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-analyses`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

// Every 5 minutes for 120 days from Monday 1 January 2024, UTC. "p" peaks at
// 12:30 every day, 3 lower on weekends; "c" is a constant 2; "r" a ramp and
// "q" = 5 - 2r exactly (their correlation is -1).
const STEP_MIN = 5;
const DAYS = 120;
const ROWS = DAYS * 24 * 60 / STEP_MIN;
const T0 = Date.UTC(2024, 0, 1);
const lines = ['time,p,c,n,r,q'];
for (let i = 0; i < ROWS; i++) {
    const ms = T0 + i * STEP_MIN * 60000;
    const date = new Date(ms);
    const hours = date.getUTCHours() + date.getUTCMinutes() / 60;
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
    const p = 10 + 5 * Math.sin(2 * Math.PI * (hours - 6.5) / 24) - (weekend ? 3 : 0) + ((i * 7919) % 101) / 10000;
    const r = (1 + i / 1000).toFixed(3);
    lines.push(`${date.toISOString().slice(0, 19)}Z,${p.toFixed(6)},2,${i % 7},${r},${(5 - 2 * Number(r)).toFixed(3)}`);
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
    // Where the panes are, in words, so the reply names them where they are.
    assert.match(result.on_screen || '', /the time series (above|on the left)/, JSON.stringify(result.on_screen));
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

    // ─── Curve fit ────────────────────────────────────────────────────
    answer = await call('set_analysis', { plot: 'active', analysis: 'none' });
    answer = await call('remove_signal', { plot: 'active', signal: { name: 'c' } });
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'r' }, { name: 'p' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    const tenDays = { start: '2024-01-10T00:00:00Z', end: '2024-01-20T00:00:00Z' };
    const rowsOf = days => days * 24 * 60 / STEP_MIN + 1;
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'curve-fit', wait_s: 120,
        params: {
            timeUnit: 'h',
            fits: [
                { signal: { name: 'r' }, model: 'linear', range: tenDays },
                { signal: { name: 'p' }, model: 'quadratic', range: { start: '2024-02-01T06:30:00Z', end: '2024-02-01T18:30:00Z' } },
            ],
        },
    }));
    assert.deepEqual(result.settings.fits[0], { signal: { file: f.id, name: 'r' }, model: 'linear', range: { start: '2024-01-10T00:00:00.000Z', end: '2024-01-20T00:00:00.000Z' } });
    assert.equal(result.settings.timeUnit, 'h');
    const [line, curve] = result.result.fits;
    assert.equal(line.model, 'linear');
    assert.equal(line.status, 'ok', JSON.stringify(line));
    assert.equal(line.n_fit, rowsOf(10), 'every row of the ten days');
    assert.ok(Math.abs(line.linear_slope - 12 / 1000) < 1e-9, `0.001 a step of 5 min: ${line.linear_slope} per hour`);
    assert.equal(line.r_squared, 1);
    assert.equal(line.t_prime_unit, 'h');
    assert.equal(curve.model, 'quadratic');
    assert.ok(curve.quadratic_a < 0, `noon is a maximum: ${JSON.stringify(curve)}`);
    out.curveFit = result.result;
    answer = await call('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: [{ signal: { name: 'c' }, model: 'linear' }] } });
    assert.equal(answer.error?.code, 'signal_not_in_plot', JSON.stringify(answer));
    answer = await call('set_analysis', { plot: 'active', analysis: 'curve-fit', range: { full: true } });
    assert.equal(answer.error?.code, 'invalid_arguments', JSON.stringify(answer));
    answer = await call('set_analysis', { plot: 'active', analysis: 'curve-fit', params: { fits: [{ signal: { name: 'r' }, model: 'cubic' }] } });
    assert.equal(answer.error?.code, 'invalid_arguments');

    // ─── Trend ────────────────────────────────────────────────────────
    result = done(await call('set_analysis', {
        plot: 'active', analysis: 'trend', wait_s: 120,
        params: {
            timeUnit: 'h',
            curves: { mean: true, linear: true, quadratic: false },
            segments: [
                { signal: { name: 'r' }, range: tenDays },
                // r = 1 + i/1000 passes 4.6 at row 3600 (13 Jan 12:00): the band drops what is above.
                { signal: { name: 'r' }, range: tenDays, band: { upper: 4.6 } },
            ],
        },
    }));
    assert.deepEqual(result.settings.curves, { mean: true, linear: true, quadratic: false });
    assert.deepEqual(result.settings.segments[1].band, { lower: null, upper: 4.6 });
    const [whole, banded] = result.result.segments;
    assert.equal(whole.n_used, rowsOf(10));
    assert.equal(whole.n_outliers, 0, 'no band, nothing dropped');
    assert.ok(Math.abs(whole.linear_slope - 12 / 1000) < 1e-9, `slope ${whole.linear_slope}`);
    const first = 9 * 288; // the row of 10 January 00:00
    const kept = Math.floor(3600 - first) + 1;
    assert.equal(banded.n_used, kept, JSON.stringify(banded));
    assert.equal(banded.n_outliers, rowsOf(10) - kept);
    const drawn = await page.evaluate(() => [...document.querySelectorAll('[data-trend-curve]')].map(box => [box.dataset.trendCurve, box.checked]));
    assert.deepEqual(Object.fromEntries(drawn), { mean: true, linear: true, quadratic: false, exp: false }, 'the drawer shows the curves asked');
    out.trend = result.result;

    // ─── Pairs and correlation ────────────────────────────────────────
    answer = await call('set_analysis', { plot: 'active', analysis: 'correlation' });
    assert.equal(answer.error?.code, 'not_available_in_mode', JSON.stringify(answer));
    answer = await call('create_plot', {});
    assert.ok(answer.ok, JSON.stringify(answer));
    const [pairsPlot] = answer.result.created;
    answer = await call('set_plot_type', { plot: pairsPlot, type: 'phase2d' });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.match(answer.result.note, /pairs/);
    answer = await call('add_signal', { plot: pairsPlot, signals: [{ name: 'r' }] });
    assert.equal(answer.error?.code, 'invalid_arguments', JSON.stringify(answer));
    answer = await call('add_signal', { plot: pairsPlot, pairs: [{ x: { name: 'r' }, y: { name: 'q' }, z: { name: 'c' } }] });
    assert.equal(answer.error?.code, 'invalid_arguments', 'no z on a 2D plot');
    const rq = { x: { name: 'r' }, y: { name: 'q' } };
    const rc = { x: { name: 'r' }, y: { name: 'c' } };
    answer = await call('add_signal', { plot: pairsPlot, pairs: [rq, rc] });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.added.map(pair => `${pair.x}/${pair.y}`), ['r/q', 'r/c']);
    answer = await call('add_signal', { plot: pairsPlot, pairs: [rq] });
    assert.deepEqual([answer.result.added.length, answer.result.already_there.length, answer.result.pairs.length], [0, 1, 2]);
    const timePlot = (await call('get_state', {})).result.plots[0].id;
    answer = await call('add_signal', { plot: timePlot, pairs: [rq] });
    assert.equal(answer.error?.code, 'not_available_in_mode', 'pairs on a time series');
    let listed = (await call('get_state', {})).result.plots.find(plot => plot.id === pairsPlot);
    assert.equal(listed.type, 'phase2d');
    assert.deepEqual(listed.signals.map(pair => `${pair.x}/${pair.y}`), ['r/q', 'r/c']);
    answer = await call('set_analysis', { plot: pairsPlot, analysis: 'histogram' });
    assert.equal(answer.error?.code, 'not_available_in_mode', JSON.stringify(answer));
    result = done(await call('set_analysis', { plot: pairsPlot, analysis: 'correlation', range: tenDays, wait_s: 120 }));
    assert.equal(result.analysis, 'correlation');
    assert.ok(!('settings' in result), 'correlation has no settings of its own');
    assert.equal(Date.parse(result.range.start), Date.parse(tenDays.start));
    assert.equal(Date.parse(result.range.end), Date.parse(tenDays.end));
    const [linked, flat] = result.result.pairs;
    assert.equal(linked.status, 'ok', JSON.stringify(linked));
    assert.ok(Math.abs(linked.r + 1) < 1e-9, `r and q: ${linked.r}`);
    assert.equal(linked.n_pair, rowsOf(10), 'every row of the ten days');
    assert.notEqual(flat.status, 'ok', `a constant has no r: ${JSON.stringify(flat)}`);
    assert.ok(!('r' in flat));
    listed = (await call('get_state', {})).result.plots.find(plot => plot.id === pairsPlot);
    assert.deepEqual([listed.type, listed.analysis], ['phase2d', 'correlation']);
    // The same pairs, kept when correlation is turned off.
    answer = await call('set_analysis', { plot: pairsPlot, analysis: 'none' });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.analysis, 'none');
    assert.equal(answer.result.signals.length, 2);
    listed = (await call('get_state', {})).result.plots.find(plot => plot.id === pairsPlot);
    assert.deepEqual([listed.type, listed.analysis], ['phase2d', 'none']);
    // ─── 2D fit ───────────────────────────────────────────────────────
    answer = await call('set_analysis', { plot: pairsPlot, analysis: 'phase2d-fit', params: { models: ['linear', 'none', 'linear'] } });
    assert.equal(answer.error?.code, 'invalid_arguments', 'more models than pairs');
    result = done(await call('set_analysis', {
        plot: pairsPlot, analysis: 'phase2d-fit', range: tenDays, wait_s: 120,
        params: { models: ['linear', 'none'], displayMode: 'markers', markerSize: 6 },
    }));
    assert.equal(result.analysis, 'phase2d-fit');
    assert.deepEqual(result.settings.models, ['linear', 'none']);
    assert.equal(result.settings.displayMode, 'markers');
    assert.equal(result.settings.markerSize, 6);
    assert.equal(Date.parse(result.range.start), Date.parse(tenDays.start));
    const [lineFit, unfitted] = result.result.fits;
    assert.equal(lineFit.model, 'linear');
    assert.equal(lineFit.status, 'ok', JSON.stringify(lineFit));
    assert.ok(Math.abs(lineFit.linear_slope + 2) < 1e-9, `q = 5 - 2r: slope ${lineFit.linear_slope}`);
    assert.ok(Math.abs(lineFit.linear_intercept - 5) < 1e-9, `intercept ${lineFit.linear_intercept}`);
    assert.equal(lineFit.r_squared, 1);
    assert.equal(lineFit.n_pair, rowsOf(10), 'every row of the ten days');
    assert.equal(unfitted.model, 'none');
    const drawerModel = await page.evaluate(id => document.querySelector(`.layout-panel[data-id="${id}"] .phase2d-fit-type-select`)?.value ?? null, pairsPlot);
    assert.equal(drawerModel, 'linear', 'the drawer shows the active pair\'s model');
    listed = (await call('get_state', {})).result.plots.find(plot => plot.id === pairsPlot);
    assert.deepEqual([listed.type, listed.analysis], ['phase2d', 'phase2d-fit']);
    // The fit turned off; the models stay on their pairs.
    answer = await call('set_analysis', { plot: pairsPlot, analysis: 'none' });
    assert.ok(answer.ok, JSON.stringify(answer));
    listed = (await call('get_state', {})).result.plots.find(plot => plot.id === pairsPlot);
    assert.equal(listed.analysis, 'none');
    // n_scope and n_displayed count the rows in memory (on a lazy file, those
    // of its overview); the fit itself is the file's.
    const { n_scope: _fitScope, n_displayed: _shown, ...lineBoth } = lineFit;
    out.phase2dFit = lineBoth;

    // n_scope is counted only in memory (the rows the slice spans).
    const { n_scope: _scope, ...linkedBoth } = linked;
    out.correlation = linkedBoth;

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
    const tolerance = { curveFit: 1e-6, trend: 1e-6, correlation: 1e-6, phase2dFit: 1e-6 };
    for (const key of Object.keys(memory)) near(lazy[key], memory[key], tolerance[key] ?? 1e-9, key);
    console.log('e2e ai-analyses: memory and lazy answer the same');

    // An FFT over unevenly spaced time says what to do in both modes (#591):
    // a step that changes leaves no gap band, in memory or lazy (where no
    // band is drawn at all), so the advice is a span with evenly spaced samples.
    for (const mode of ['memory', 'lazy']) {
        const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
        await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
        await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
        await page.evaluate(() => window.app.chooseLanguage('en'));
        if (mode === 'lazy') await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
        // 1 s steps, then 1.5 s steps: over 1 MB, no step is a multiple of the other.
        const rows = ['time,v'];
        let t = 0;
        for (let i = 0; i < 70000; i++) { rows.push(`${t},${Math.sin(t / 10).toFixed(6)}`); t += i < 35000 ? 1 : 1.5; }
        // Two files with long names: the status then names its file, and the
        // advice at its end must still reach the assistant whole (#591).
        const csv = Buffer.from(rows.join('\n') + '\n');
        await page.setInputFiles('#file-input', [
            { name: 'a_long_recording_name_with_an_uneven_time_axis.csv', mimeType: 'text/csv', buffer: csv },
            { name: 'another_long_recording_name_with_the_same_axis.csv', mimeType: 'text/csv', buffer: csv },
        ]);
        await page.waitForFunction(() => [...window.app.plotManager.files.values()].filter(f => f.data).length === 2, null, { timeout: 120000 });
        assert.equal(await page.evaluate(() => !![...window.app.plotManager.files.values()][0].data._duckdb), mode === 'lazy', `${mode}: opened as asked`);
        const call = (name, args) => page.evaluate(
            ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
            { name, args, client: CLIENT },
        );
        const ids = await page.evaluate(() => [...window.app.plotManager.files.keys()]);
        const added = await call('add_signal', { plot: 'active', signals: ids.map(file => ({ file, name: 'v' })) });
        assert.ok(added.ok, JSON.stringify(added));
        const answer = await call('set_analysis', { plot: 'active', analysis: 'fft', range: { full: true }, wait_s: 60 });
        assert.ok(answer.ok, JSON.stringify(answer));
        const text = answer.result.status_text || '';
        assert.match(text, /not uniform/, `${mode}: ${text}`);
        assert.match(text, /Select a shorter span where the samples are evenly spaced \(Marks ▸ Samples shows them\) to run the FFT\.$/, `${mode}: says what to do, whole: ${text}`);
        assert.ok(text.length > 200, `${mode}: a status longer than the old cut: ${text.length}`);
        const again = await call('get_analysis_result', { plot: 'active' });
        assert.equal(again.result.status_text, text, `${mode}: get_analysis_result gives it whole too`);
        await page.context().close();
    }
    console.log('e2e ai-analyses: an uneven FFT says what to do, in memory and lazy');
} finally {
    await browser.close();
    await server.close();
}
