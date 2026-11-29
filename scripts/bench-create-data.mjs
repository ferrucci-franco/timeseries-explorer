// How long a generated dataset takes to create, how much memory it holds, and
// whether creating it holds the page: the numbers behind the limits of
// src/generator/limits.js (docs/data-generator.md, "Limits").
//
//   node scripts/bench-create-data.mjs            the table
//   node scripts/bench-create-data.mjs --energy   the energy scenarios only
//   node scripts/bench-create-data.mjs --check    fail if, on the desktop, a task
//                                                 passes 250 ms at or under the
//                                                 length the page warns about
//
// For each case the "Create data" page is opened in Chromium, its time axis
// set, a card picked, signals added and Create pressed. The cases are one
// signal at four lengths, and the dataset the energy scenarios will make:
// several signals over five years of minutes (2 628 000 points each). Measured: the time from the press to
// the signal being drawn, the longest task on the main thread in between
// (PerformanceObserver "longtask"), and the memory the page holds afterwards
// (JS heap and array buffers, after a collection). Twice: a desktop window,
// and a phone (the phone layout, with the CPU slowed four times).
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';
import { GENERATED_LIMITS } from '../src/generator/limits.js';

const CHECK = process.argv.includes('--check');
const ENERGY_ONLY = process.argv.includes('--energy');
const LONG_TASK_MS = 250;
// The axis is 1 kHz for `duration` seconds: the points are what matter.
const LENGTHS = [
    { label: '1 x 1e5', duration: 100, signals: 1 },
    { label: '1 x 1e6', duration: 1000, signals: 1 },
    { label: '1 x 2.6e6 (5 years of minutes)', duration: 2628, signals: 1 },
    { label: '1 x 1e7', duration: 10000, signals: 1 },
    { label: '2 x 2.6e6', duration: 2628, signals: 2 },
    { label: '4 x 2.6e6 (a scenario)', duration: 2628, signals: 4 },
    { label: '5 x 2.6e6', duration: 2628, signals: 5 },
    // The energy scenarios: a calendar axis, the scenario's signals computed
    // by its model on the worker; two of them are drawn.
    { label: 'solar site, 1 year at 10 min', scenario: 'solar', sampling: 10, years: 1, signals: 3, drawn: 2 },
    { label: 'solar site, 5 years at 1 min', scenario: 'solar', sampling: 1, years: 5, signals: 3, drawn: 2 },
    { label: 'wind site, 5 years at 1 min', scenario: 'wind', sampling: 1, years: 5, signals: 2, drawn: 2 },
].filter(length => !ENERGY_ONLY || length.scenario);
const CARDS = ['sine', 'noise'];

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const rows = [];
let failures = 0;

async function measure(profile, length, card) {
    const context = await browser.newContext(profile.context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager);
    if (profile.throttle) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.throttle });
    const memory = async () => {
        await page.evaluate(() => { globalThis.gc?.(); });
        await page.waitForTimeout(150);
        await page.evaluate(() => { globalThis.gc?.(); });
        // V8's heap, and what it holds outside it: the typed arrays' buffers.
        const usage = await cdp.send('Runtime.getHeapUsage');
        return { total: usage.usedSize + (usage.backingStorageSize || 0) + (usage.embedderHeapUsedSize || 0) };
    };
    await page.evaluate(() => window.app.openCreateData());
    await page.waitForSelector('.create-data-page');
    const input = page.locator('#create-data-duration');
    if (length.scenario) {
        await page.click(`.create-data-card[data-scenario="${length.scenario}"]`);
        const sampling = page.locator('.create-data-axis [data-param="sampling"] .create-data-number');
        await sampling.fill(String(length.sampling));
        await sampling.dispatchEvent('change');
        await input.fill(String(length.years));
        await input.dispatchEvent('change');
    } else {
        await page.click(`.create-data-card[data-card="${card}"]`);
        await input.fill(String(length.duration));
        await input.dispatchEvent('change');
        // Each further signal is the same card again, with a noise of its own.
        for (let i = 1; i < length.signals; i++) await page.locator('.create-data-add-signal').click();
    }
    const points = await page.evaluate(() => window.app._createData.points);
    const refused = await page.evaluate(() => window.app._createData.tooLong);
    if (refused) {
        await context.close();
        return { profile: profile.name, card, length: length.label, points, refused: true };
    }
    // The preview of a long signal runs on the worker; wait for it, so what is
    // measured is Create alone.
    await page.waitForFunction(() => window.app._createData?.results && !window.app._createData.pending, null, { timeout: 180000 });
    const before = await memory();
    await page.evaluate(() => {
        window.__longTasks = [];
        new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__longTasks.push(entry.duration); })
            .observe({ entryTypes: ['longtask'] });
        window.__t0 = performance.now();
    });
    await page.click('.create-data-create');
    await page.waitForFunction((count) => {
        const plots = [...window.app.plotManager.plots.values()];
        const drawn = plots.some(plot => plot.traces.length === count);
        const div = document.querySelector('.layout-panel .js-plotly-plot');
        if (!drawn || (div?.data || []).filter(trace => trace.x?.length > 1).length < count) return false;
        window.__t1 ??= performance.now();
        return true;
    }, length.drawn || length.signals, { timeout: 180000, polling: 50 });
    await page.waitForTimeout(600);
    const result = await page.evaluate(() => ({
        ms: window.__t1 - window.__t0,
        longest: Math.max(0, ...window.__longTasks),
        tasks: window.__longTasks.filter(d => d > 250).length,
        rows: [...window.app.plotManager.files.values()][0].data.variables.time.data.length,
    }));
    const after = await memory();
    assert.equal(result.rows, points, 'the dataset has the points the page announced');
    assert.deepEqual(errors, [], 'no page error');
    await context.close();
    return {
        profile: profile.name, card, length: length.label, points,
        createMs: Math.round(result.ms), longestTaskMs: Math.round(result.longest), tasksOver250: result.tasks,
        memoryMB: Math.round((after.total - before.total) / 1e6),
    };
}

try {
    const profiles = [
        { name: 'desktop', context: { viewport: { width: 1440, height: 900 } } },
        { name: 'phone (CPU ÷4)', context: { ...devices['Pixel 5'] }, throttle: 4 },
    ];
    for (const profile of profiles) {
        for (const length of LENGTHS) {
            for (const card of length.scenario ? [length.scenario] : CARDS) {
                const row = await measure(profile, length, card);
                rows.push(row);
                if (row.refused) {
                    console.log(`${row.profile.padEnd(15)} ${card.padEnd(6)} ${row.length.padEnd(32)} refused: past the limit of this layout`);
                    continue;
                }
                console.log(`${row.profile.padEnd(15)} ${card.padEnd(6)} ${row.length.padEnd(32)} create ${String(row.createMs).padStart(6)} ms   longest task ${String(row.longestTaskMs).padStart(5)} ms   memory +${row.memoryMB} MB`);
                if (CHECK && row.longestTaskMs > LONG_TASK_MS && !profile.throttle && row.points * length.signals <= GENERATED_LIMITS.full.warn) failures++;
            }
        }
    }
} finally {
    await browser.close();
    await server.close();
}
if (CHECK) {
    assert.equal(failures, 0, `creating a signal ran a task of more than ${LONG_TASK_MS} ms on the main thread`);
    console.log('create data: no task over 250 ms on a desktop up to the length the page warns about');
}
