// End-to-end check of the analyses' time pane on calendar data, in a real
// browser whose clock is not in UTC.
//
// The app keeps calendar times as floating milliseconds (the wall clock read
// as UTC) and hands Plotly's date axes date strings, which Plotly reads the
// same way in every zone. A NUMBER on a date axis is another matter: Plotly
// takes it for an epoch time and shows it in the browser's local zone. An
// analysis opening its time pane onto its range (_applyPendingAnalysisFocus)
// wrote that range as numbers, so outside UTC the pane was moved by the UTC
// offset — off the data altogether for a short record — and Selection, which
// starts from what is on screen, came out empty ("no data in the range").
// CI runs in UTC, where the offset is zero, and never saw it.
//
// For each zone, each analysis of a time-series panel is turned on over a
// six-hour calendar record and checked:
//   * the time pane shows the record's own range;
//   * Selection gives a range inside the record, not an empty one, with a
//     result drawn;
//   * a zoom lands where it was asked, and the analysis turned off and on
//     again opens on the data again.
// One zone also runs it on a file in memory-saving mode and in the phone
// layout.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:analysis-timezone`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ZONES = [
    { id: 'America/Los_Angeles', offsetMin: 420 },
    { id: 'Pacific/Tahiti', offsetMin: 600 },
    { id: 'Asia/Kolkata', offsetMin: -330 },
    { id: 'UTC', offsetMin: 0 },
];
// The analyses of the Analysis menu, and the pane each draws its result in
// (curve fit and trend draw theirs on the time pane).
const ANALYSES = [
    ['fft', 'fftDiv'],
    ['histogram', 'histogramDiv'],
    ['heatmap', 'heatmapDiv'],
    ['temporal-profile', 'temporalProfileDiv'],
    ['integral', 'integralDiv'],
    ['curve-fit', null],
    ['trend', null],
];

// 2026-05-18 is summer time in Los Angeles: the offsets above hold for it.
const START = Date.UTC(2026, 4, 18, 9, 0, 0);
const STEP_MS = 30000;
const ROWS = 721; // six hours
const END = START + (ROWS - 1) * STEP_MS;
const SPAN = END - START;

function makeCsv(rows = ROWS, step = STEP_MS) {
    const lines = ['timestamp,heat,flow'];
    for (let i = 0; i < rows; i++) {
        const stamp = new Date(START + i * step).toISOString().slice(0, 19).replace('T', ' ');
        lines.push(`${stamp},${(12 + 3 * Math.sin(i / 40)).toFixed(4)},${(5 + Math.cos(i / 25)).toFixed(4)}`);
    }
    return { name: 'thermal.csv', mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) };
}

// What the time pane shows (in the data's own floating ms), the analysed
// range, and whether a result is drawn.
const read = (page, paneDiv) => page.evaluate((pane) => {
    const pm = window.app.plotManager;
    const plot = pm.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
    const axis = plot.div._fullLayout.xaxis;
    const state = pm._analysisStateForMode(plot) || null;
    return {
        mode: plot.mode,
        axisType: axis.type,
        view: axis.range.map(value => axis.r2l(value)),
        rangeFull: state ? !!state.rangeFull : null,
        x1: state ? Number(state.x1) : null,
        x2: state ? Number(state.x2) : null,
        result: pane ? (plot[pane]?.data?.length || 0) : null,
        status: [...document.querySelectorAll('.fft-status, .hist-status, .heatmap-status')]
            .filter(el => plot.div.closest('.layout-panel').contains(el)).map(el => el.textContent.trim()).join(' | '),
    };
}, paneDiv);

const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
function assertShowsRecord(seen, label, end = END) {
    const span = end - START;
    assert.equal(seen.axisType, 'date', `${label}: the time pane is a calendar axis`);
    assert.ok(near(seen.view[0], START, 0.02 * span) && near(seen.view[1], end, 0.02 * span),
        `${label}: the time pane shows the record, ${new Date(START).toISOString()} → ${new Date(end).toISOString()}; `
        + `it shows ${new Date(seen.view[0]).toISOString()} → ${new Date(seen.view[1]).toISOString()}`);
}

async function runAnalyses(page, { label, phone = false, end = END, analyses = ANALYSES }) {
    const span = end - START;
    const turnOn = async (mode) => {
        if (phone) {
            await page.evaluate(wanted => window.app._compactSetPlotMode(wanted), mode);
        } else {
            await page.locator('.timeseries-analysis-menu-btn').first().click();
            await page.locator(`.analysis-card.marks-item-${mode}`).click();
        }
        await page.waitForFunction((wanted) => {
            const plot = window.app.plotManager.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
            return plot?.mode === wanted && plot.div?._fullLayout?.xaxis?.range;
        }, mode, { timeout: 30000 });
    };
    const settled = async (paneDiv) => {
        if (paneDiv) {
            await page.waitForFunction((pane) => {
                const plot = window.app.plotManager.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
                return plot?.[pane]?.data?.length > 0;
            }, paneDiv, { timeout: 60000 });
        }
        // The pane is built, its view restored, then its focus applied.
        await page.waitForTimeout(700);
    };
    for (const [mode, paneDiv] of analyses) {
        const name = `${label}, ${mode}`;
        await turnOn(mode);
        await settled(paneDiv);
        let seen = await read(page, paneDiv);
        assertShowsRecord(seen, `${name}, turned on`, end);

        // Selection: a stretch of the record, with a result.
        const selection = page.locator('.layout-panel [data-analysis-range-full="false"], .compact-sheet [data-analysis-range-full="false"]');
        if (seen.rangeFull !== null && await selection.count()) {
            await selection.first().evaluate(button => button.click());
            await page.waitForFunction(() => {
                const pm = window.app.plotManager;
                const plot = pm.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
                return pm._analysisStateForMode(plot)?.rangeFull === false;
            });
            await settled(paneDiv);
            seen = await read(page, paneDiv);
            assert.ok(seen.x2 - seen.x1 >= 0.05 * span,
                `${name}: Selection is a stretch of the record, not an empty range (${new Date(seen.x1).toISOString()} → ${new Date(seen.x2).toISOString()})`);
            assert.ok(seen.x1 >= START - 1 && seen.x2 <= end + 1, `${name}: inside the record`);
            assert.ok(seen.result === null || seen.result > 0, `${name}: with a result drawn`);
            assert.doesNotMatch(seen.status, /no data/i, `${name}: and no "no data in the range"`);
            assert.ok(seen.view[0] <= seen.x1 + 1 && seen.view[1] >= seen.x2 - 1 && seen.view[0] >= START - span && seen.view[1] <= end + span,
                `${name}: the selection is on screen`);
            // Back to the whole record.
            await page.locator('.layout-panel [data-analysis-range-full="true"], .compact-sheet [data-analysis-range-full="true"]')
                .first().evaluate(button => button.click());
            await page.waitForFunction(() => {
                const pm = window.app.plotManager;
                const plot = pm.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
                return pm._analysisStateForMode(plot)?.rangeFull === true;
            });
            await settled(paneDiv);
        }

        // A zoom lands where it is asked.
        const wanted = [START + 0.4 * span, START + 0.6 * span];
        await page.evaluate(({ range }) => {
            const plot = window.app.plotManager.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
            const iso = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
            return Plotly.relayout(plot.div, { 'xaxis.range': range.map(iso) });
        }, { range: wanted });
        await page.waitForTimeout(400);
        seen = await read(page, paneDiv);
        assert.ok(near(seen.view[0], wanted[0], 1000) && near(seen.view[1], wanted[1], 1000), `${name}: a zoom lands where it was asked`);

        // Off, and on again: each time on the data — the zoom where the mode
        // keeps it, the whole record where it opens on its range.
        const onTheData = (state, what) => {
            if (near(state.view[0], wanted[0], 1000) && near(state.view[1], wanted[1], 1000)) return;
            assertShowsRecord(state, `${name}, ${what}`, end);
        };
        await turnOn('timeseries');
        await page.waitForTimeout(500);
        onTheData(await read(page, null), 'turned off');
        await turnOn(mode);
        await settled(paneDiv);
        onTheData(await read(page, paneDiv), 'turned on again');
        // Leave the panel as it was found: the whole record, as a time series.
        await turnOn('timeseries');
        await page.evaluate(({ range }) => {
            const plot = window.app.plotManager.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
            const iso = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
            return Plotly.relayout(plot.div, { 'xaxis.range': range.map(iso) });
        }, { range: [START, end] });
        await page.waitForTimeout(400);
    }
}

async function openApp(browser, baseUrl, zone, { phone = false, lazy = false } = {}) {
    const context = await browser.newContext(phone
        ? { timezoneId: zone.id, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
        : { timezoneId: zone.id, viewport: { width: 1366, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    // Guard: the zone really is in effect, or the test proves nothing.
    assert.equal(await page.evaluate(() => new Date(Date.UTC(2026, 4, 18, 12)).getTimezoneOffset()), zone.offsetMin, `browser runs in ${zone.id}`);
    let end = END;
    if (lazy) {
        // Past the limit set here, a CSV is read in memory-saving mode.
        await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
        const rows = 40000;
        const step = 500;
        end = START + (rows - 1) * step;
        await page.setInputFiles('#file-input', [makeCsv(rows, step)]);
        await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data?._duckdb, null, { timeout: 120000 });
    } else {
        await page.setInputFiles('#file-input', [makeCsv()]);
        await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    }
    await page.evaluate(() => {
        const app = window.app;
        const panelEl = document.querySelector('.compact-active-panel, .layout-panel');
        app.setActiveFile([...app.plotManager.files.keys()][0]);
        app.plotManager.addTrace(panelEl.dataset.id, 'heat', panelEl);
    });
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(document.querySelector('.compact-active-panel, .layout-panel').dataset.id);
        return plot?.div?._fullLayout?.xaxis?.type === 'date';
    }, null, { timeout: 30000 });
    await page.waitForTimeout(500);
    return { context, page, errors, end };
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const only = process.env.ANALYSIS_TZ ? ZONES.filter(zone => zone.id === process.env.ANALYSIS_TZ) : ZONES;
try {
    for (const zone of only) {
        const { context, page, errors } = await openApp(browser, baseUrl, zone);
        await runAnalyses(page, { label: zone.id });
        assert.deepEqual(errors, [], `${zone.id}: no page errors`);
        await context.close();
        console.log(`  ok  ${zone.id}`);
    }
    // Memory-saving mode and the phone layout, far from UTC.
    const far = ZONES[1];
    {
        const { context, page, errors, end } = await openApp(browser, baseUrl, far, { lazy: true });
        await runAnalyses(page, { label: `${far.id}, memory-saving`, end, analyses: ANALYSES.filter(([mode]) => ['fft', 'histogram', 'integral'].includes(mode)) });
        assert.deepEqual(errors, [], 'memory-saving: no page errors');
        await context.close();
        console.log(`  ok  ${far.id}, memory-saving mode`);
    }
    {
        const { context, page, errors } = await openApp(browser, baseUrl, far, { phone: true });
        await runAnalyses(page, { label: `${far.id}, phone`, phone: true, analyses: ANALYSES.filter(([mode]) => ['fft', 'histogram', 'integral', 'temporal-profile'].includes(mode)) });
        assert.deepEqual(errors, [], 'phone: no page errors');
        await context.close();
        console.log(`  ok  ${far.id}, phone layout`);
    }
    console.log('Analysis time-zone end-to-end checks passed.');
} finally {
    await browser.close();
    await server.close();
}
