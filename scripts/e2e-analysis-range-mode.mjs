// End-to-end check that every analysis can go from Full to Selection AND
// back to Full, with its own buttons, in a real browser.
//
// The report: in an analysis, once Selection had been pressed, Full did
// nothing. The shared range block (plots/methods/analysis-range-methods.js)
// decided whether a press changed the mode from the `rangeFull` the block was
// BUILT with. A panel that syncs its block in place instead of rebuilding it
// (_syncAnalysisRangeSection) kept that first value for ever: built in Full,
// every later press on Full was "already on".
//
// So, for each analysis of the time-series menu and of the 2D menu: press
// Selection, check the state and the buttons, press Full, check them again,
// and once more round, since the second lap is the one that used to fail on
// the panels that do rebuild.
//
// And the range the user set stays theirs. A panel is built again whenever its
// data is — a file read again, a transform, a Python dataset refreshed by Run —
// and every build asked the automatic preview what it thought. The report: a
// Fourier analysis of the whole of a long recording, asked for with Full, went
// back to its fast first block when a Python script was run again. So: every
// range gesture notes that the range is the user's (checked in each analysis),
// and a Fourier panel over a signal long enough to be cut for real, set to
// Full, is still on Full after its data changes.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:analysis-range-mode`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

function makeCsv() {
    const lines = ['time,y,z'];
    const start = Date.UTC(2026, 9, 1);
    for (let i = 0; i < 3000; i++) {
        const stamp = new Date(start + i * 60000).toISOString().slice(0, 19).replace('T', ' ');
        lines.push(`${stamp},${(2 + Math.sin(i / 30)).toFixed(4)},${(0.8 * Math.sin(i / 30) + 0.1 * Math.cos(i / 7)).toFixed(4)}`);
    }
    return { name: 'wave.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}

// Not Trend: a segment is always a stretch of the signal, so its drawer has
// the two bounds and no Full / Selection (scripts/e2e-trend.mjs checks that).
const TIME_ANALYSES = ['fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit'];
const PLANE_ANALYSES = ['correlation', 'phase2d-fit'];
// Curve fit keeps a range per fit rather than one for the panel
// (_analysisStateForMode has none for it), so the automatic preview, and the
// widening checked below, never reach it.
const NO_PREVIEW = new Set(['curve-fit']);

// The Full / Selection buttons of a panel that are on screen (an analysis may
// keep a block per fit or per segment; the first visible one is pressed).
const modeButtons = (page, index) => page.evaluate((i) => {
    const panel = document.querySelectorAll('.layout-panel')[i];
    const visible = [...panel.querySelectorAll('[data-analysis-range-full]')].filter(node => node.offsetParent !== null);
    const full = visible.find(node => node.dataset.analysisRangeFull === 'true');
    const selection = visible.find(node => node.dataset.analysisRangeFull === 'false');
    return {
        found: !!full && !!selection,
        full: full?.getAttribute('aria-pressed') === 'true',
        selection: selection?.getAttribute('aria-pressed') === 'true',
    };
}, index);

// A panel may rebuild its options while it recomputes, so the button is looked
// up and pressed in one step, in the page.
async function press(page, index, full) {
    const pressed = await page.evaluate(([i, wantFull]) => {
        const panel = document.querySelectorAll('.layout-panel')[i];
        const button = [...panel.querySelectorAll(`[data-analysis-range-full="${wantFull}"]`)].find(node => node.offsetParent !== null);
        if (!button) return false;
        button.scrollIntoView({ block: 'nearest' });
        button.click();
        return true;
    }, [index, full]);
    assert.equal(pressed, true, `the ${full ? 'Full' : 'Selection'} button is on screen`);
}

async function expectMode(page, index, full, message) {
    try {
        await page.waitForFunction(([i, wantFull]) => {
            const panel = document.querySelectorAll('.layout-panel')[i];
            const visible = [...panel.querySelectorAll('[data-analysis-range-full]')].filter(node => node.offsetParent !== null);
            const on = visible.find(node => node.getAttribute('aria-pressed') === 'true');
            return !!on && on.dataset.analysisRangeFull === String(wantFull);
        }, [index, full], { timeout: 8000 });
    } catch (_) {
        assert.fail(`${message} (buttons: ${JSON.stringify(await modeButtons(page, index))})`);
    }
    // The bounds follow the mode: Full locks them, Selection frees them.
    const locked = await page.evaluate((i) => {
        const panel = document.querySelectorAll('.layout-panel')[i];
        const fields = [...panel.querySelectorAll('[data-analysis-range-key]')].filter(node => node.offsetParent !== null);
        return fields.length ? fields.every(node => node.disabled) : null;
    }, index);
    if (locked !== null) assert.equal(locked, full, `${message}: the bounds are ${full ? 'locked' : 'free'}`);
}

// The other way the mode changes: nobody presses anything. A big file opens an
// analysis on an automatic preview — a cut selection — and the pass over it is
// itself the measurement that decides the whole file was affordable after all,
// so the range is widened back behind the panel's back
// (_reconsiderAutoLimitedRange). The block used to be left as the cut had made
// it: *Selection* pressed, its sliders on the preview's block, over a result of
// the whole file (#387). The state the cut leaves is set up here, since a file
// large enough to be cut for real (over 8 M rows) has no place in this check.
async function widenedPreview(page, index, name) {
    const outcome = await page.evaluate((i) => {
        const pm = window.app.plotManager;
        const panel = document.querySelectorAll('.layout-panel')[i];
        const id = panel.dataset.id;
        const plot = pm.plots.get(id);
        const state = pm._analysisStateForMode(plot, plot.mode);
        if (!state) return 'no state for this mode';
        const trace = (plot.traces || []).find(t => pm._isVisible(t)) || (plot.phaseTraces || [])[0];
        const times = pm._getTransformedTimeDataForVariable(trace.fileId, trace.varName || trace.x);
        const lo = Number(times[0]);
        const hi = Number(times[times.length - 1]);
        Object.assign(state, {
            rangeFull: false,
            x1: lo,
            x2: lo + (hi - lo) * 0.1,
            autoRangeLimited: true,
            autoRangeMeasured: false,
            autoRangeSampleCount: 262144,
            autoRangeFullCount: 1000000,
            autoRangePrevious: { rangeFull: true, x1: null, x2: null },
            autoRangeWarning: 'a preview of the signal',
        });
        // The block as the cut leaves it: on Selection, over the cut bounds.
        pm._syncAnalysisRangeControls(id, plot, plot.mode);
        // 1 ms over 262 144 rows projects to ~4 s over a million: inside the
        // budget, so the cut was unnecessary and the range goes back.
        return pm._reconsiderAutoLimitedRange(id, plot, 1) ? 'widened' : 'left cut';
    }, index);
    assert.equal(outcome, 'widened', `${name}: the measured pass widens the preview back`);
    await expectMode(page, index, true, `${name}: the block follows the widening`);
}

async function roundTrip(page, index, name) {
    try {
        await page.waitForFunction((i) => {
            const panel = document.querySelectorAll('.layout-panel')[i];
            return [...panel.querySelectorAll('[data-analysis-range-full]')].some(node => node.offsetParent !== null);
        }, index, { timeout: 20000 });
    } catch (_) {
        assert.fail(`${name}: no Full / Selection buttons on screen`);
    }
    const start = await modeButtons(page, index);
    assert.equal(start.found, true, `${name}: both buttons are there`);
    // Start from Full, whatever the analysis opens in.
    if (!start.full) {
        await press(page, index, true);
        await expectMode(page, index, true, `${name}: Full from its opening mode`);
    }
    for (const lap of [1, 2]) {
        await press(page, index, false);
        await expectMode(page, index, false, `${name}: Full → Selection (lap ${lap})`);
        await press(page, index, true);
        await expectMode(page, index, true, `${name}: Selection → Full (lap ${lap})`);
    }
    // Whose range it is now: the user's, so no later build of the panel cuts it.
    const owner = await page.evaluate((i) => {
        const pm = window.app.plotManager;
        const plot = pm.plots.get(document.querySelectorAll('.layout-panel')[i].dataset.id);
        const state = pm._analysisStateForMode(plot, plot.mode);
        return state ? state.rangeByUser === true : null;
    }, index);
    if (owner !== null) assert.equal(owner, true, `${name}: the range is noted as the user's`);
}

// A signal long enough for its Fourier analysis to be cut for real: the whole
// of it is a 2^24-point transform, estimated at about 8 s.
const LONG_ROWS = 2 ** 23 + 1024;

async function userRangeSurvivesRebuild(context) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e.stack || e.message)));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    const lines = ['t,y'];
    for (let i = 0; i < 200; i++) lines.push(`${(i * 0.001).toFixed(3)},${Math.sin(i / 9).toFixed(4)}`);
    await page.setInputFiles('#file-input', [{ name: 'long.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') }]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    // The file's data replaced by a long one, as a reload or a refreshed
    // Python dataset replaces it (PlotManager.updateFileData).
    await page.evaluate((rows) => {
        const app = window.app;
        const pm = app.plotManager;
        const fileId = [...pm.files.keys()][0];
        const panelEl = document.querySelector('.layout-panel');
        app.setActiveFile(fileId);
        window.__long = (phase) => {
            const data = pm.files.get(fileId).data;
            const t = new Float64Array(rows);
            const y = new Float64Array(rows);
            for (let i = 0; i < rows; i++) {
                t[i] = i * 0.001;
                y[i] = Math.sin(i / 50 + phase);
            }
            return {
                ...data,
                metadata: { ...data.metadata, numTimesteps: rows, timeStart: 0, timeEnd: t[rows - 1] },
                variables: { ...data.variables, t: { ...data.variables.t, data: t }, y: { ...data.variables.y, data: y } },
            };
        };
        pm.updateFileData(fileId, window.__long(0));
        pm.addTrace(panelEl.dataset.id, 'y', panelEl);
        // Each build of the panel consults the automatic range once.
        window.__builds = 0;
        const prepare = pm._prepareFftAutoRange;
        pm._prepareFftAutoRange = async function(...args) {
            const result = await prepare.apply(this, args);
            if (args[3]?.initial === true) window.__builds += 1;
            return result;
        };
    }, LONG_ROWS);
    await page.locator('.timeseries-analysis-menu-btn').first().waitFor();
    const fftState = () => page.evaluate(() => {
        const pm = window.app.plotManager;
        const plot = pm.plots.get(document.querySelector('.layout-panel').dataset.id);
        const state = plot.fft || {};
        return {
            mode: plot.mode,
            full: state.rangeFull === true,
            preview: state.autoRangeLimited === true,
            notice: !!state.autoRangeWarning,
            byUser: state.rangeByUser === true,
        };
    });
    await page.locator('.timeseries-analysis-menu-btn').first().click();
    await page.locator('.panel-analysis-menu .analysis-card[data-mark="fft"]').click();
    await page.waitForFunction(() => window.__builds === 1, null, { timeout: 60000 });
    // Opened by nobody's choice: the fast first block, and its notice.
    assert.deepEqual(await fftState(), { mode: 'fft', full: false, preview: true, notice: true, byUser: false },
        'a long signal opens on the fast first block');
    await expectMode(page, 0, false, 'Fourier: the preview shows as a selection');

    await press(page, 0, true);
    await expectMode(page, 0, true, 'Fourier: Full, asked for');
    assert.deepEqual(await fftState(), { mode: 'fft', full: true, preview: false, notice: false, byUser: true });
    // The whole of it, computed: the result the user had on screen.
    await page.waitForFunction(() => {
        const status = document.querySelector('.fft-status');
        return !!status && status.classList.contains('fft-status-ready');
    }, null, { timeout: 180000 });
    assert.match(await page.locator('.fft-status').innerText(), /8,389,632/, 'the transform of every sample');

    // The data changes — what running a Python script again does to its
    // datasets — and the panel is built again.
    await page.evaluate(() => {
        const pm = window.app.plotManager;
        pm.updateFileData([...pm.files.keys()][0], window.__long(1));
    });
    await page.waitForFunction(() => window.__builds === 2, null, { timeout: 60000 });
    assert.deepEqual(await fftState(), { mode: 'fft', full: true, preview: false, notice: false, byUser: true },
        'the range the user set is still Full after the panel is built again');
    await expectMode(page, 0, true, 'Fourier: the block still says Full');
    assert.equal(await page.evaluate(() => /262,144/.test(document.querySelector('.layout-panel').innerText)), false,
        'no notice of a block that was not cut');

    // Left and entered again: still the user's.
    await page.locator('.timeseries-analysis-menu-btn').first().click();
    await page.locator('.panel-analysis-menu .analysis-card[data-mark="histogram"]').click();
    await page.waitForFunction(() => window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id).mode === 'histogram');
    await page.locator('.timeseries-analysis-menu-btn').first().click();
    await page.locator('.panel-analysis-menu .analysis-card[data-mark="fft"]').click();
    await page.waitForFunction(() => window.__builds === 3, null, { timeout: 60000 });
    assert.deepEqual(await fftState(), { mode: 'fft', full: true, preview: false, notice: false, byUser: true },
        'and after the analysis is left and entered again');
    assert.deepEqual(errors, [], 'no page error');
    await page.close();
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
    const page = await context.newPage();
    const errors = [];
    // With its stack: a page error here has been a draw onto a panel already
    // rebuilt, and only the stack says whose.
    page.on('pageerror', e => errors.push(String(e.stack || e.message)));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [makeCsv()]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    await page.evaluate(() => {
        const app = window.app;
        const panelEl = document.querySelector('.layout-panel');
        app.setActiveFile([...app.plotManager.files.keys()][0]);
        app.plotManager.addTrace(panelEl.dataset.id, 'y', panelEl);
    });
    await page.locator('.timeseries-analysis-menu-btn').first().waitFor();

    const failures = [];
    const attempt = async (name, index) => {
        try {
            await roundTrip(page, index, name);
            if (!NO_PREVIEW.has(name)) await widenedPreview(page, index, name);
            console.log(`  ${name}: Full ⇄ Selection twice round${NO_PREVIEW.has(name) ? '' : ', and the widened preview'}`);
        } catch (error) {
            failures.push(error.message);
            console.log(`  ${name}: FAILED — ${error.message}`);
        }
    };

    for (const id of TIME_ANALYSES) {
        await page.locator('.timeseries-analysis-menu-btn').first().click();
        await page.locator(`.panel-analysis-menu .analysis-card[data-mark="${id}"]`).click();
        await page.waitForFunction(() => !document.querySelector('.panel-analysis-menu'));
        await attempt(id, 0);
    }

    // The 2D analyses, in a second panel.
    await page.evaluate(() => window.app.layoutManager.splitPanel(document.querySelector('.layout-panel').dataset.id, 'h', false));
    await page.waitForFunction(() => document.querySelectorAll('.layout-panel').length === 2);
    await page.evaluate(() => {
        const panels = [...document.querySelectorAll('.layout-panel')];
        window.app.plotManager._setMode(panels[1].dataset.id, 'phase2d');
    });
    await page.waitForFunction(() => {
        const panel = [...document.querySelectorAll('.layout-panel')][1];
        return window.app.plotManager.plots.get(panel.dataset.id)?.mode === 'phase2d' && panel.querySelector('.timeseries-analysis-menu-btn');
    });
    await page.evaluate(() => {
        const panel = [...document.querySelectorAll('.layout-panel')][1];
        const pm = window.app.plotManager;
        pm.addTrace(panel.dataset.id, 'y', panel);
        pm.addTrace(panel.dataset.id, 'z', panel);
    });
    await page.waitForFunction(() => {
        const panel = [...document.querySelectorAll('.layout-panel')][1];
        return window.app.plotManager.plots.get(panel.dataset.id)?.phaseTraces?.length > 0;
    }, null, { timeout: 30000 });
    for (const id of PLANE_ANALYSES) {
        await page.locator('.timeseries-analysis-menu-btn').last().click();
        await page.locator(`.panel-analysis-menu .analysis-card[data-mark="${id}"]`).click();
        await page.waitForFunction(() => !document.querySelector('.panel-analysis-menu'));
        await attempt(id, 1);
    }

    assert.deepEqual(failures, [], 'every analysis goes to Selection and back to Full');
    assert.deepEqual(errors, [], 'no page error');
    await page.close();

    await userRangeSurvivesRebuild(context);
    console.log('  a Full the user set survives the panel being built again (a long signal, its data changed)');
    console.log('Analysis range mode: Full ⇄ Selection in every analysis, both ways.');
} finally {
    await browser.close();
    await server.close();
}
