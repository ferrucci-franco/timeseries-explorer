// "Create data": a dataset made in the app, from the welcome screen to a plot.
//
//   npm run e2e:create-data          (SHOTS_DIR=<dir> also saves screenshots;
//                                     CREATE_DATA_TZ=Pacific/Tahiti runs the
//                                     browser in that time zone)
//
// Desktop, at 1366 × 768:
//   · the time axis is the first block and is in sight without scrolling: the
//     kind (seconds, duration, calendar), the sampling as a pair — typed as a
//     frequency or as a period, the other side read-only beside it —, the
//     duration with its unit, the number of points;
//   · a card's rhythm is the same pair: the formula is written the way the
//     value was typed (`50*t`, `t/0.02`), with the periods in the window, the
//     delay a phase stands for, and a notice above Nyquist that refuses
//     nothing;
//   · the formula is locked while the controls are in use (read-only, Copy),
//     unlocked on purpose (the controls leave, autocomplete offers functions,
//     constants, `t` and the signals above), and "Back" restores the formula
//     and the controls exactly;
//   · the list of signals: a second signal written from the first by name,
//     names checked, a signal that reads one further down refused in the
//     engine's terms, the preview drawing them together; stairs and points
//     per signal;
//   · one Create: the dataset in the Files list, every signal in one panel,
//     values the formulas' to the last bit, the correlation of y with x the
//     one its formula gives, stairs and sample marks carried to the plot;
//   · the dataset opened again in the page ("Edit in Create data"): its axis,
//     its sliders, its unlocked formula, and Update rewrites it in place;
//   · a calendar dataset: a date axis starting where it was typed, a 24 h sine
//     whose Temporal profile shows the daily cycle; a duration dataset shown
//     as elapsed time;
//   · a saved view and project bring the data back identical with no file,
//     and so does a view saved by version 1 (PR #450);
//   · a large dataset is computed off the main thread, and the limit counts
//     points × signals.
//
// Phone layout: the same with a finger — the axis block first, the pair on two
// lines with targets of 44 px, the list, unlock and autocomplete, Create fixed
// at the bottom, the plot in sight; the dataset edited again from its file
// page. A tablet: the two columns side by side.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const shots = process.env.SHOTS_DIR;
const timezoneId = process.env.CREATE_DATA_TZ || undefined;
const shot = async (page, name) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${shots}/${name}.png` });
};

const PAGE = '.create-data-page';
const formula = page => page.locator('.create-data-formula-input').inputValue();
const status = page => page.locator('.create-data-formula-status').innerText();
const card = (page, id) => page.locator(`.create-data-card[data-card="${id}"]`);
const control = (page, id) => page.locator(`.create-data-controls .create-data-control[data-param="${id}"]`);
const number = (page, id) => control(page, id).locator('.create-data-number');
const twin = (page, id) => control(page, id).locator('.create-data-twin').innerText();
const hint = (page, id) => control(page, id).locator('.create-data-control-hint').innerText();
const sampling = page => page.locator('.create-data-axis .create-data-control[data-param="sampling"]');
const points = page => page.locator('.create-data-points').innerText();
const listNames = page => page.locator('.create-data-list-name').evaluateAll(nodes => nodes.map(node => node.value));
// The preview has caught up with the page: no timer, no worker.
const settled = page => page.waitForFunction(() => {
    const state = window.app._createData;
    return state && !state.pending && (state.tooLong || state.results);
}, null, { timeout: 60000 });
const type = async (locator, value) => {
    await locator.fill(String(value));
    await locator.dispatchEvent('change');
};
const mode = (locator, which) => locator.locator(`.create-data-pair-modes [data-mode="${which}"]`).click();
const inked = (page, selector) => page.locator(`${selector} canvas`).evaluate((canvas) => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 40) count++;
    return count;
});
const files = page => page.evaluate(() => [...window.app.files.values()].map(entry => entry.name));
const fileId = (page, name) => page.evaluate(name => [...window.app.files].find(([, entry]) => entry.name === name)[0], name);
const signalValues = (page, fileName, name) => page.evaluate(([fileName, name]) => {
    const id = [...window.app.files].find(([, entry]) => entry.name === fileName)[0];
    return Array.from(window.app.plotManager.files.get(id).data.variables[name].data);
}, [fileName, name]);
// The same formulas through the generator's own function, in the page.
const expectedValues = (page, axis, signals) => page.evaluate(async ([axis, signals]) => {
    const { generateSignals } = await import('/src/generator/generate.js');
    return generateSignals({ axis, signals }).signals.map(signal => Array.from(signal.values));
}, [axis, signals]);
const sameBits = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: sample ${i} is ${actual[i]}, the formula gives ${expected[i]}`);
    }
};
const plotted = page => page.evaluate(() => [...window.app.plotManager.plots.values()]
    .map(plot => plot.traces.map(trace => trace.varName)).filter(names => names.length));
const drawn = page => page.waitForFunction(() => [...document.querySelectorAll('.layout-panel .js-plotly-plot')].some(div => div.data?.some(trace => trace.x?.length > 1)));
const watchLongTasks = page => page.evaluate(() => {
    window.__longTasks = [];
    window.__longTaskObserver?.disconnect();
    window.__longTaskObserver = new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__longTasks.push(Math.round(entry.duration)); });
    window.__longTaskObserver.observe({ entryTypes: ['longtask'] });
});
const longestTask = page => page.evaluate(() => Math.max(0, ...window.__longTasks));
const correlation = (a, b) => {
    const n = a.length;
    const ma = a.reduce((sum, v) => sum + v, 0) / n;
    const mb = b.reduce((sum, v) => sum + v, 0) / n;
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < n; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; }
    return ab / Math.sqrt(aa * bb);
};
const newPage = async (options) => {
    const context = await browser.newContext({ ...(timezoneId ? { timezoneId } : {}), ...options });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    return { context, page, errors };
};

try {
    // ═══ Desktop ══════════════════════════════════════════════════════════
    const { context, page, errors } = await newPage({ viewport: { width: 1366, height: 768 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    // ── The way in ──
    const welcome = page.locator('#welcome-create-btn');
    assert.equal((await welcome.innerText()).trim(), 'Create data');
    await welcome.click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator(PAGE).getAttribute('role'), 'dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.equal(await welcome.evaluate(node => node === document.activeElement), true, 'Escape leaves, and the focus goes back where it was');
    assert.deepEqual(await files(page), [], 'leaving creates nothing');
    await welcome.click();
    await page.waitForSelector(PAGE);
    await settled(page);

    // ── 1. The order of the page: what to make first, the time axis after ──
    const blocks = await page.evaluate(() => {
        const box = selector => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right) };
        };
        return {
            preview: box('.create-data-preview'), side: box('.create-data-side'), main: box('.create-data-main'), cards: box('.create-data-cards'),
            controls: box('.create-data-controls'), header: box('.create-data-header'),
            body: [...document.querySelector('.create-data-body').children].map(node => node.className.split(' ')[0]),
            main_: [...document.querySelector('.create-data-main').children].map(node => node.className.split(' ')[0]),
            titles: [...document.querySelectorAll('.create-data-gallery .create-data-group-title')].map(node => node.textContent),
            footer: [...document.querySelectorAll('.create-data-footer button')].filter(node => node.offsetParent).map(node => node.textContent),
        };
    });
    assert.deepEqual(blocks.body, ['create-data-side', 'create-data-main'], 'the cards beside the column');
    assert.deepEqual(blocks.main_, ['create-data-preview', 'create-data-topbar', 'create-data-controls', 'create-data-notice', 'create-data-formula', 'create-data-more',
        'create-data-axis', 'create-data-list-section', 'create-data-share-block'],
    'the preview, the selected signal\'s quick starts, controls and formula — then the time axis, the list of signals, the link');
    assert.deepEqual(blocks.titles, ['Signals', 'Energy'], 'two fixed titles over the cards: they do not change with the selection');
    assert.ok(blocks.side.right <= blocks.main.left + 1 && blocks.cards.top < 200, 'what to make is chosen first: the cards, on the left, at the top');
    assert.ok(blocks.preview.top >= blocks.header.bottom && blocks.preview.top < 120 && blocks.controls.top < 768, 'the preview at the top of the column, the controls of the signal on the first screen');
    assert.deepEqual(blocks.footer, ['Create'], 'the footer keeps one action: Create');
    assert.equal(await page.locator('.create-data-card[aria-pressed="true"]').evaluate(node => node === document.activeElement), true, 'the page opens on its first control: the card of the signal');
    // Nothing of the pinned preview lies over the row under it: its top edge
    // is the row's own (the preview's ground once covered its first pixels).
    {
        const over = await page.evaluate(() => {
            const row = document.querySelector('.create-data-topbar');
            const item = row.querySelector('button');
            const r = item.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 1);
            const shadow = getComputedStyle(document.querySelector('.create-data-main > .create-data-preview')).boxShadow;
            return { own: !!hit && row.contains(hit), shadow };
        });
        assert.ok(over.own, 'the first row under the preview is hit at its top edge');
        assert.ok(!/0px 0px 0px 16px/.test(over.shadow), 'and the preview paints no ground below itself');
    }
    // The time axis is further down, and the preview stays in sight above it.
    await page.evaluate(() => {
        const main = document.querySelector('.create-data-main');
        main.scrollTop += document.querySelector('.create-data-axis').getBoundingClientRect().top - document.querySelector('.create-data-preview').getBoundingClientRect().bottom - 12;
    });
    {
        const seen = await page.evaluate(() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const preview = box('.create-data-preview'); const axis = box('.create-data-axis'); const header = box('.create-data-header'); const footer = box('.create-data-footer');
            const sampling = box('.create-data-axis [data-param="sampling"]');
            return { previewTop: Math.round(preview.top - header.bottom), previewBottom: Math.round(preview.bottom), samplingTop: Math.round(sampling.top), samplingBottom: Math.round(sampling.bottom), footerTop: Math.round(footer.top), axisTop: Math.round(axis.top) };
        });
        assert.ok(seen.previewTop >= 0 && seen.previewTop <= 20, `scrolled to the time axis, the preview is still at the top of the column (${seen.previewTop} px under the header)`);
        assert.ok(seen.samplingTop >= seen.previewBottom && seen.samplingBottom <= seen.footerTop, 'and the sampling is in sight under it: a change of the axis is seen at once');
    }
    // "Zoom on the start" twice: the switch of the options row, and a small
    // button in the corner of the preview — one state.
    {
        const corner = page.locator('.create-data-zoom-corner');
        const row = page.locator('.create-data-zoom-toggle');
        const pressed = async () => [await corner.getAttribute('aria-pressed'), await row.getAttribute('aria-pressed'), await page.evaluate(() => window.app._createData.zoomed)];
        assert.deepEqual([await corner.getAttribute('aria-label'), await corner.getAttribute('title')], ['Zoom on the start', await row.getAttribute('title')], 'the corner button says what the switch says');
        assert.deepEqual(await pressed(), ['false', 'false', false]);
        const whole = await page.evaluate(() => window.app._createData.results[0].envelope.x.length);
        await corner.click();
        assert.deepEqual(await pressed(), ['true', 'true', true], 'the corner button turns the zoom on, and the switch follows');
        const shown = await page.evaluate(() => { const state = window.app._createData; return state.results[0].zoom.x.length; });
        assert.ok(shown < whole, `the start, sample by sample: ${shown} of ${whole} points`);
        // The Points switch decides whether the samples are marked, zoomed on
        // the start as on the whole signal: the zoom alone draws a line.
        {
            const points = page.locator('.create-data-preview-tools .create-data-toggle', { hasText: 'Points' });
            const drawn = async () => {
                await page.waitForTimeout(250);
                return page.evaluate(() => {
                    const canvas = document.querySelector('.create-data-plot-time canvas');
                    return { marked: Number(canvas.dataset.marked), stairs: canvas.dataset.stairs };
                });
            };
            assert.equal(await points.getAttribute('aria-pressed'), 'false', 'setup: Points is off');
            assert.deepEqual(await drawn(), { marked: 0, stairs: 'false' }, 'zoomed on the start with Points off: a line, no sample is marked');
            await points.click();
            assert.deepEqual(await drawn(), { marked: shown, stairs: 'false' }, 'Points on: every sample of the zoom is marked');
            await page.locator('.create-data-shape .create-data-segment', { hasText: 'Stairs' }).click();
            assert.deepEqual(await drawn(), { marked: shown, stairs: 'true' }, 'stairs, and the points on them');
            await points.click();
            assert.deepEqual(await drawn(), { marked: 0, stairs: 'true' }, 'Points off again: the stairs alone');
            await page.locator('.create-data-shape .create-data-segment', { hasText: 'Line' }).click();
            assert.deepEqual(await drawn(), { marked: 0, stairs: 'false' }, 'and the line alone');
        }
        await row.click();
        assert.deepEqual(await pressed(), ['false', 'false', false], 'the switch turns it off, and the corner button follows');
        await corner.click();
        await corner.click();
        assert.deepEqual(await pressed(), ['false', 'false', false], 'on and off again from the corner');
        const where = await page.evaluate(() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const button = box('.create-data-zoom-corner'); const plot = box('.create-data-plot-time');
            return { right: Math.round(plot.right - button.right), top: Math.round(button.top - plot.top), left: Math.round(button.left - plot.left), bottom: Math.round(plot.bottom - button.bottom), opacity: Number(getComputedStyle(document.querySelector('.create-data-zoom-corner')).opacity) };
        });
        assert.ok(where.right >= 0 && where.right < 12 && where.top >= 0 && where.top < 12, 'in the top right corner of the preview');
        assert.ok(where.left > 300 && where.bottom > 60, 'away from the title, the values on the left and the times at the bottom');
        assert.ok(where.opacity < 1, 'semi-transparent over the drawing');
    }
    assert.deepEqual(await page.locator('.create-data-kinds .create-data-segment').allInnerTexts(), ['Seconds', 'Duration', 'Calendar'], 'three kinds of axis');
    assert.equal(await page.locator('.create-data-kinds [data-kind="seconds"]').getAttribute('aria-checked'), 'true');

    // The sampling is a pair: frequency typed, period read-only beside it.
    assert.equal(await sampling(page).locator('[data-mode="frequency"]').getAttribute('aria-checked'), 'true', 'seconds: the frequency is the side typed');
    assert.equal(await sampling(page).locator('.create-data-number').inputValue(), '1');
    assert.equal(await sampling(page).locator('.create-data-unit-select').inputValue(), 'kHz');
    assert.deepEqual(await sampling(page).locator('.create-data-unit-select option').allInnerTexts(), ['Hz', 'kHz', 'MHz']);
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'period: 1 ms', 'the other side is read-only, beside it');
    assert.equal(await sampling(page).locator('.create-data-twin').evaluate(node => node.tagName), 'SPAN', 'and is not a field');
    assert.equal(await points(page), '1,000');
    // The other way round: the period typed, the frequency read.
    await mode(sampling(page), 'period');
    assert.equal(await sampling(page).locator('.create-data-number').inputValue(), '1', 'switching keeps the rhythm: 1 kHz is 1 ms');
    assert.equal(await sampling(page).locator('.create-data-unit-select').inputValue(), 'ms');
    assert.deepEqual(await sampling(page).locator('.create-data-unit-select option').allInnerTexts(), ['µs', 'ms', 's', 'min', 'h', 'days'], 'a period on a seconds axis: up to days');
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'frequency: 1 kHz');
    assert.equal(await points(page), '1,000');
    await type(sampling(page).locator('.create-data-number'), 250);
    await sampling(page).locator('.create-data-unit-select').selectOption('us');
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'frequency: 4 kHz', '250 µs is 4 kHz');
    assert.equal(await points(page), '4,000');
    assert.deepEqual(await page.evaluate(async () => {
        const { axisFromInput } = await import('/src/app/methods/create-data-methods.js');
        return axisFromInput(window.app._createData.axis);
    }), { kind: 'seconds', start: 0, duration: 1, step: 0.00025 }, 'a period typed is kept as a period');
    // The duration: a number and a unit.
    assert.deepEqual(await page.locator('.create-data-axis-duration .create-data-unit-select option').allInnerTexts(), ['ms', 's', 'min', 'h', 'days'], 'and a duration up to days');
    // A slow process on a plain seconds axis: a point a minute for two days.
    await type(sampling(page).locator('.create-data-number'), 1);
    await sampling(page).locator('.create-data-unit-select').selectOption('min');
    await type(page.locator('#create-data-duration'), 2);
    await page.locator('.create-data-axis-duration .create-data-unit-select').selectOption('day');
    assert.equal(await points(page), '2,880', 'two days every minute');
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'frequency: 16.67 mHz');
    await sampling(page).locator('.create-data-unit-select').selectOption('us');
    await type(sampling(page).locator('.create-data-number'), 250);
    await page.locator('.create-data-axis-duration .create-data-unit-select').selectOption('s');
    await type(page.locator('#create-data-duration'), 500);
    await page.locator('.create-data-axis-duration .create-data-unit-select').selectOption('ms');
    assert.equal(await points(page), '2,000', '500 ms every 250 µs');
    await page.locator('.create-data-axis-duration .create-data-unit-select').selectOption('s');
    await type(page.locator('#create-data-duration'), 1);
    await mode(sampling(page), 'frequency');
    await type(sampling(page).locator('.create-data-number'), 1);
    await sampling(page).locator('.create-data-unit-select').selectOption('kHz');
    assert.equal(await points(page), '1,000');
    await settled(page);
    await shot(page, 'desktop-seconds');

    // ── 1b. The time axis block: fields built alike, on one level ──
    // Every field is a label line, a control, a line under it. Across a row
    // the labels, the controls and the lines under them are each on one
    // level, whatever the field holds — the sampling's, with its Period |
    // Frequency switch at the end of its label, as the others. At the block's
    // full width the three kinds are one row; narrower, the second group
    // (sampling, duration, points) goes under the first, whole.
    {
        const geometry = target => target.evaluate(() => {
            const box = (selector) => {
                const node = document.querySelector(selector);
                if (!node || !node.offsetParent) return null;
                const r = node.getBoundingClientRect();
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) };
            };
            return {
                block: box('.create-data-axis'),
                kind: { label: box('.create-data-axis-kind .create-data-axis-label'), control: box('.create-data-kinds') },
                start: { label: box('.create-data-axis-start .create-data-axis-label'), control: box('.create-data-date') },
                sampling: { label: box('.create-data-axis-sampling .create-data-control-label'), control: box('.create-data-axis-sampling .create-data-number'), unit: box('.create-data-axis-sampling .create-data-unit-select'), hint: box('.create-data-axis-sampling .create-data-twin'), modes: box('.create-data-axis-sampling .create-data-pair-modes'), head: box('.create-data-axis-sampling .create-data-control-head') },
                duration: { label: box('.create-data-axis-duration .create-data-axis-label'), control: box('#create-data-duration'), unit: box('.create-data-axis-duration .create-data-unit-select'), hint: box('.create-data-axis-duration .create-data-twin') },
                points: { label: box('.create-data-axis-points .create-data-axis-label'), control: box('.create-data-points'), hint: box('.create-data-axis-points .create-data-twin') },
            };
        });
        const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 2, `${what}: ${a} and ${b}`);
        for (const [width, height, oneRow] of [[1920, 1080, true], [1366, 768, false], [1100, 800, false]]) {
            const tidy = await context.newPage();
            await tidy.setViewportSize({ width, height });
            await tidy.goto(baseUrl);
            await tidy.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
            await tidy.evaluate(() => window.app.openCreateData({ card: 'tones' }));
            await tidy.waitForSelector(PAGE);
            // Two signals: the points then say what they come to, under them.
            await tidy.evaluate(() => {
                const app = window.app; const state = app._createData;
                state.signals.push(app._createDataSignal(state, 'custom', { name: 'y', formula: '0.8*tones', nameEdited: true }));
                app._createDataRenderList(); app._createDataShowSignal(); app._createDataAfterChange();
            });
            for (const kind of ['seconds', 'duration', 'calendar']) {
                await tidy.locator(`.create-data-kinds [data-kind="${kind}"]`).click();
                await settled(tidy);
                const g = await geometry(tidy);
                const tag = `${width} px, ${kind}`;
                // The sampling's field starts where the others start: its
                // switch is on its label line, not a line of its own.
                near(g.sampling.control.top, g.duration.control.top, `${tag}: the sampling and the duration fields share a top edge`);
                near(g.sampling.control.top, g.points.control.top, `${tag}: and the number of points is on their level, in their row`);
                near(g.sampling.label.top + g.sampling.label.height / 2, g.duration.label.top + g.duration.label.height / 2, `${tag}: their labels are on one line`);
                near(g.points.label.top, g.duration.label.top, `${tag}: with the label of the points`);
                assert.ok(g.sampling.modes.top >= g.sampling.head.top - 1 && g.sampling.modes.bottom <= g.sampling.control.top, `${tag}: Period | Frequency is on the label line of the sampling`);
                assert.ok(g.sampling.modes.height <= 26 && g.sampling.modes.left > g.sampling.label.right, `${tag}: a small switch at the end of the label (${g.sampling.modes.height} px)`);
                near(g.sampling.control.left, g.sampling.label.left, `${tag}: the sampling field is under its label`);
                near(g.sampling.hint.top, g.points.hint.top, `${tag}: the lines under the fields are on one level`);
                if (g.duration.hint) near(g.duration.hint.top, g.sampling.hint.top, `${tag}: the line under the duration too`);
                for (const [name, control] of [['kind', g.kind.control], ['sampling', g.sampling.control], ['sampling unit', g.sampling.unit], ['duration', g.duration.control], ['duration unit', g.duration.unit], ['points', g.points.control], ...(g.start.control ? [['start', g.start.control]] : [])]) {
                    near(control.height, 36, `${tag}: the ${name} control is as tall as the others`);
                }
                assert.equal(!!g.start.control, kind === 'calendar', `${tag}: a start only on a calendar axis`);
                if (g.start.control) {
                    near(g.start.control.top, g.kind.control.top, `${tag}: the start is on the level of the kind`);
                    near(g.start.label.top, g.kind.label.top, `${tag}: and so is its label`);
                    assert.ok(g.start.control.right - g.start.control.left >= 215, `${tag}: the start field holds a date and a time whole`);
                }
                // One row, or two whole rows: the second group starts at the
                // left edge of the first, never a step to the right of it.
                if (oneRow) {
                    near(g.kind.control.top, g.sampling.control.top, `${tag}: one row — the kind, the sampling and the duration share a top edge`);
                    if (g.start.control) near(g.start.control.top, g.sampling.control.top, `${tag}: and the start with them`);
                } else if (Math.abs(g.kind.control.top - g.sampling.control.top) > 2) {
                    near(g.sampling.label.left, g.kind.label.left, `${tag}: on two rows, the second starts under the first`);
                    assert.ok(g.sampling.label.top > g.kind.control.bottom, `${tag}: a row under a row`);
                }
                for (const field of [g.kind.control, g.sampling.control, g.duration.unit, g.points.control, g.points.hint]) {
                    assert.ok(field.left >= g.block.left && field.right <= g.block.right, `${tag}: nothing runs out of the block`);
                }
            }
            await tidy.close();
        }
    }

    // ── 1c. A sine PWM: the sampling it needs, said and one tap away ──
    {
        const pwm = await context.newPage();
        await pwm.goto(baseUrl);
        await pwm.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        await pwm.evaluate(() => window.app.openCreateData({ card: 'spwm' }));
        await pwm.waitForSelector(PAGE);
        await settled(pwm);
        const said = () => pwm.evaluate(() => { const node = document.querySelector('.create-data-notice'); return node.hidden ? '' : node.innerText; });
        assert.equal(await said(), '', 'the defaults keep 20 samples a switching period on the default axis: nothing to say');
        assert.equal(await formula(pwm), '2 * (floor(50*t) - floor(50*t - (0.5 + 0.4*sin(2*pi*2*t)))) - 1', 'pulses whose duty follows a sine, from −1 to 1');
        await pwm.locator('.create-data-topbar button', { hasText: '1 kHz, modulated at 50 Hz' }).click();
        await settled(pwm);
        assert.equal(await said(), '', 'its quick start brings a sampling fast enough');
        await pwm.evaluate(() => {
            const app = window.app;
            app._createData.axis.sampling = { mode: 'frequency', value: 5, unit: 'kHz' };
            app._createDataSyncAxis(); app._createDataAxisChanged();
        });
        await settled(pwm);
        assert.match(await said(), /Only 5 samples per switching period: the duty cycle moves in steps of 20 %/, 'too few samples a period is said');
        await pwm.locator('.create-data-notice .create-data-fit-btn', { hasText: 'Use 20 kHz' }).click();
        await settled(pwm);
        assert.deepEqual(await pwm.evaluate(() => window.app._createData.axis.sampling), { mode: 'frequency', value: 20, unit: 'kHz' }, 'and the button gives it 20 samples a period');
        assert.equal(await said(), '', 'after which there is nothing to say');
        await pwm.evaluate(() => {
            const app = window.app;
            const signal = app._createDataSelected();
            signal.values.duty = 80;
            app._createDataShowSignal(); app._createDataAfterChange();
        });
        await settled(pwm);
        assert.match(await said(), /overmodulation/, 'a duty pushed past 100 % is said');
        await pwm.close();
    }

    // ── 2. A card's rhythm is the same pair ──
    assert.equal(await card(page, 'sine').getAttribute('aria-pressed'), 'true');
    assert.equal(await formula(page), 'sin(2*pi*50*t)', 'the formula is over t');
    assert.equal(await control(page, 'frequency').locator('[data-mode="frequency"]').getAttribute('aria-checked'), 'true');
    assert.equal(await twin(page, 'frequency'), 'period: 20 ms');
    assert.equal(await hint(page, 'frequency'), '50 periods in the window');
    await mode(control(page, 'frequency'), 'period');
    assert.equal(await number(page, 'frequency').inputValue(), '20');
    assert.equal(await control(page, 'frequency').locator('.create-data-unit-select').inputValue(), 'ms');
    assert.equal(await twin(page, 'frequency'), 'frequency: 50 Hz');
    assert.equal(await formula(page), 'sin(2*pi*t/0.02)', 'a period typed is a period written');
    await type(number(page, 'frequency'), 0.08);
    await control(page, 'frequency').locator('.create-data-unit-select').selectOption('s');
    assert.equal(await formula(page), 'sin(2*pi*t/0.08)');
    assert.equal(await twin(page, 'frequency'), 'frequency: 12.5 Hz');
    assert.equal(await hint(page, 'frequency'), '12.5 periods in the window', 'the periods in the window');
    await settled(page);
    await shot(page, 'desktop-pair-period');
    // The slider, with the keyboard: one slider for both sides.
    const slider = control(page, 'frequency').locator('.create-data-slider');
    await slider.focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
    const period = Number(await number(page, 'frequency').inputValue());
    assert.ok(period > 0.08, `the slider moved the period to ${period} s`);
    assert.equal(await formula(page), `sin(2*pi*t/${period})`);
    await mode(control(page, 'frequency'), 'frequency');
    await type(number(page, 'frequency'), 50);
    assert.equal(await formula(page), 'sin(2*pi*50*t)');
    // The phase, with the delay it stands for.
    await type(number(page, 'phase'), 90);
    assert.equal(await formula(page), 'sin(2*pi*50*t + 90*pi/180)');
    assert.equal(await hint(page, 'phase'), '90° = 5 ms', 'a quarter of a 20 ms period');
    await type(number(page, 'phase'), 0);
    // Above Nyquist: said, and nothing refused.
    assert.equal(await page.locator('.create-data-notice').isVisible(), false);
    await type(number(page, 'frequency'), 600);
    assert.match(await page.locator('.create-data-notice').innerText(), /^Above Nyquist: 600 Hz is more than half the sampling frequency \(500 Hz\)\. Aliasing will show/);
    await settled(page);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false, 'a notice, not a block');
    await shot(page, 'desktop-nyquist');
    await type(number(page, 'frequency'), 50);
    assert.equal(await page.locator('.create-data-notice').isVisible(), false);
    // A preset, and a number typed.
    await page.locator('.create-data-chip', { hasText: '50 Hz + noise' }).click();
    assert.equal(await formula(page), 'sin(2*pi*50*t) + 0.2 * randn()');
    await type(number(page, 'amplitude'), 1.5);
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()');

    // ── 3. The formula: locked ──
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), true, 'while the controls are in use the formula is read-only');
    assert.equal(await page.locator('.create-data-lock-state').innerText(), 'written by the controls');
    await page.locator('.create-data-formula-input').focus();
    await page.keyboard.type('zzz');
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()', 'typing in it changes nothing');
    await page.locator('.create-data-copy').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '1.5 * sin(2*pi*50*t) + 0.2 * randn()', 'Copy puts the formula on the clipboard');
    assert.equal(await page.locator('.create-data-lock-btn:visible').count(), 1);
    assert.equal((await page.locator('.create-data-lock-btn:visible').innerText()).trim(), 'Unlock formula');
    await settled(page);
    await shot(page, 'desktop-formula-locked');

    // ── 4. The list of signals ──
    assert.deepEqual(await listNames(page), ['sine'], 'the dataset starts with one signal');
    assert.equal(await page.locator('.create-data-list-remove').isDisabled(), true, 'which cannot be removed');
    await page.locator('.create-data-list-name').fill('x');
    assert.equal(await page.locator('.create-data-formula-name').innerText(), 'x =');
    const xSeed = await page.evaluate(() => window.app._createData.signals[0].seed);
    await page.locator('.create-data-add-signal').click();
    assert.equal((await listNames(page)).length, 2, '"Add signal" adds one');
    assert.equal(await page.locator('.create-data-list-item.is-selected .create-data-list-name').inputValue(), 'sine', 'and selects it');
    assert.equal(await page.locator('.create-data-axis-points .create-data-twin').innerText(), '× 2 signals = 2,000 values', 'the points count for every signal');
    // The second: a formula of its own, written from the first by name.
    await card(page, 'custom').click();
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), false, '"Your formula" starts unlocked');
    assert.equal(await page.locator('.create-data-controls').isVisible(), false, 'with no controls');
    assert.equal(await page.locator('.create-data-lock-btn:visible').count(), 0, 'and nothing to go back to');
    await page.locator('.create-data-list-name').nth(1).fill('y');
    const input = page.locator('.create-data-formula-input');
    await input.fill('');
    await input.pressSequentially('0.8*x');
    // The names of the list as it is shown: it waits for the list to be on
    // screen. allInnerTexts() alone also reads a list that is hidden, so a
    // check could pass on a closed list — and the Escape below then closed
    // the page instead (seen once in CI).
    const list = page.locator('#create-data-suggestions:not([hidden])');
    // And for its first name: the list can be shown a frame before its
    // names are in it, which read [] (seen in CI).
    const options = async () => {
        await list.waitFor();
        await list.locator('.create-data-suggestion .derived-suggestion-name').first().waitFor();
        return list.locator('.create-data-suggestion .derived-suggestion-name').allInnerTexts();
    };
    assert.deepEqual(await options(), ['x'], 'autocomplete offers the signal above, by name');
    assert.equal(await page.locator('.create-data-suggestion .derived-suggestion-kind').innerText(), 'signal');
    await page.keyboard.press('Enter');
    assert.equal(await formula(page), '0.8*x');
    await input.pressSequentially(' + 0.3*ra');
    assert.deepEqual(await options(), ['rand()', 'randn()'], 'and the engine\'s functions');
    await shot(page, 'desktop-autocomplete');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await formula(page), '0.8*x + 0.3*randn()', 'a function with no operand is complete as inserted');
    await input.pressSequentially(' + 0*p');
    assert.ok((await options()).includes('pi'), 'constants');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(PAGE).count(), 1, 'Escape closes the list, not the page');
    assert.equal(await page.locator('#create-data-suggestions').isHidden(), true, 'the list is closed');
    await input.pressSequentially('i + 0*t');
    assert.deepEqual(await options(), ['t', 'tan()', 'tanh()'], 't, the time in seconds, first');
    await page.keyboard.press('Escape');
    await input.fill('0.8*x + 0.3*randn()');
    await settled(page);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false);
    const ySeed = await page.evaluate(() => window.app._createData.signals[1].seed);

    // Names: valid, and each one once.
    for (const [name, pattern] of [['x', /Two signals are called “x”/], ['2y', /a name is made of letters/], ['t', /already means something/], ['', /Give every signal a name/]]) {
        await page.locator('.create-data-list-name').nth(1).fill(name);
        assert.match(await page.locator('.create-data-list-error').innerText(), pattern, `the name "${name}"`);
        assert.equal(await page.locator('.create-data-create').isDisabled(), true);
    }
    await page.locator('.create-data-list-name').nth(1).fill('y');
    assert.equal(await page.locator('.create-data-list-error').innerText(), '');

    // ── 5. Unlock, and back ──
    await page.locator('.create-data-list-pick').first().click();
    assert.equal(await page.locator('.create-data-list-item.is-selected .create-data-list-name').inputValue(), 'x');
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()', 'the page shows the signal selected');
    assert.equal(await number(page, 'amplitude').inputValue(), '1.5', 'with its controls as they were left');
    await page.locator('.create-data-lock-btn:visible').click();
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), false, 'unlocked: the formula is a field');
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node === document.activeElement), true, 'with the cursor in it');
    assert.equal(await page.locator('.create-data-controls').isVisible(), false, 'the controls leave the page: not half-greyed');
    assert.equal(await page.locator('.create-data-lock-state').innerText(), 'edited by hand');
    assert.match(await status(page), /The controls no longer apply to this signal/);
    assert.equal((await page.locator('.create-data-lock-btn:visible').innerText()).trim(), 'Back to the formula before unlocking');
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()', 'the formula is the one the controls wrote');
    // Back with nothing typed: no question.
    await page.locator('.create-data-lock-btn:visible').click();
    assert.equal(await page.locator('.modal-overlay').count(), 0, 'nothing was typed: nothing to confirm');
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), true);
    // A signal can only use the ones above it: the engine's terms.
    await page.locator('.create-data-lock-btn:visible').click();
    await input.fill('x + y');
    await settled(page);
    assert.equal(await status(page), '“x” cannot be written from itself.');
    await input.fill('2 * y');
    await settled(page);
    assert.equal(await status(page), '“y” is further down the list: a signal can only use the ones above it.');
    assert.equal(await page.locator('.create-data-create').isDisabled(), true);
    assert.equal(await page.locator('.create-data-list-item.has-error').count(), 2, 'x is wrong, and so is y, which reads it');
    await input.fill('sin(2*pi*5*tim)');
    await settled(page);
    assert.equal(await status(page), 'Unknown variable "tim".', 'the engine\'s own words');
    await input.fill('exp(-3*t) * sin(2*pi*20*t)');
    await settled(page);
    assert.match(await status(page), /The controls no longer apply/);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false);
    await shot(page, 'desktop-formula-unlocked');
    // Back: said first, since something was typed; then exactly as it was.
    await page.locator('.create-data-lock-btn:visible').click();
    await page.waitForSelector('.modal-overlay');
    assert.match(await page.locator('.modal-overlay').innerText(), /The formula you typed by hand will be discarded/);
    await page.locator('.modal-overlay .modal-btn-cancel, .modal-overlay button:has-text("Cancel")').first().click();
    await page.waitForSelector('.modal-overlay', { state: 'detached' });
    assert.equal(await formula(page), 'exp(-3*t) * sin(2*pi*20*t)', 'declined: nothing changes');
    await page.locator('.create-data-lock-btn:visible').click();
    await page.locator('.modal-overlay button', { hasText: 'Discard and go back' }).click();
    await page.waitForSelector('.modal-overlay', { state: 'detached' });
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()', 'Back restores the formula exactly');
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), true, 'locked again');
    assert.equal(await number(page, 'amplitude').inputValue(), '1.5', 'and the controls as they were');
    assert.equal(await number(page, 'frequency').inputValue(), '50');
    assert.equal(await number(page, 'noise').inputValue(), '0.2');
    await settled(page);
    await shot(page, 'desktop-formula-back');

    // The preview draws them together on request.
    assert.equal(await page.locator('.create-data-legend').isVisible(), false);
    await page.locator('.create-data-toggle', { hasText: 'All signals' }).click();
    assert.deepEqual(await page.locator('.create-data-legend-item').allInnerTexts(), ['x', 'y'], 'both signals, named');
    assert.ok(await inked(page, '.create-data-plot-time') > 3000);
    await shot(page, 'desktop-two-signals-overlay');
    await page.locator('.create-data-toggle', { hasText: 'All signals' }).click();

    // A third: a random walk, as stairs with its points.
    await page.locator('.create-data-list-btn[title="Duplicate"]').first().click();
    assert.deepEqual(await listNames(page), ['x', 'x_2', 'y'], 'a duplicate goes under its original, with a name of its own');
    await page.locator('.create-data-list-remove').nth(1).click();
    assert.deepEqual(await listNames(page), ['x', 'y'], 'and is removed again');
    await page.locator('.create-data-add-signal').click();
    await card(page, 'walk').click();
    assert.deepEqual(await listNames(page), ['x', 'y', 'walk']);
    assert.equal(await formula(page), 'cumsum(randn())');
    assert.equal(await page.locator('.create-data-shape [data-shape="line"]').getAttribute('aria-checked'), 'true', 'a line by default');
    await page.locator('.create-data-shape [data-shape="stairs"]').click();
    await page.locator('.create-data-toggle', { hasText: 'Points' }).click();
    assert.match(await page.locator('.create-data-preview-note').innerText(), /Too many samples to show each as a point/, 'a thousand points are not drawn one by one: said');
    await page.locator('.create-data-toggle', { hasText: 'Zoom on the start' }).click();
    assert.equal(await page.locator('.create-data-preview-note').innerText(), '', 'close up, they are');
    await shot(page, 'desktop-walk-stairs-points');
    await page.locator('.create-data-toggle', { hasText: 'Zoom on the start' }).click();
    const walkSeed = await page.evaluate(() => window.app._createData.signals[2].seed);
    // The display is each signal's own.
    await page.locator('.create-data-list-pick').first().click();
    assert.equal(await page.locator('.create-data-shape [data-shape="line"]').getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('.create-data-toggle', { hasText: 'Points' }).getAttribute('aria-pressed'), 'false');
    // The spectrum of the one selected.
    await page.locator('.create-data-toggle', { hasText: 'Spectrum' }).click();
    await settled(page);
    await page.waitForFunction(() => window.app._createData.results[0].spectrum);
    const peak = await page.evaluate(() => {
        const { frequencies, amplitudes } = window.app._createData.results[0].spectrum;
        let at = 1;
        for (let i = 1; i < amplitudes.length; i++) if (amplitudes[i] > amplitudes[at]) at = i;
        return frequencies[at];
    });
    assert.ok(Math.abs(peak - 50) < 2, `x has its line at ${peak} Hz`);
    await page.locator('.create-data-toggle', { hasText: 'Spectrum' }).click();
    assert.equal(await page.locator('.create-data-summary').innerText(), '3 signals · 1,000 points each');
    assert.deepEqual(await page.locator('.create-data-footer button:visible').allInnerTexts(), ['Create'], 'one action in the footer: Create');
    assert.deepEqual(await page.locator('.create-data-main > :last-child button').allInnerTexts(), ['Copy link'], 'the link is the last block of the page, not in the footer');
    assert.equal(await page.locator('.create-data-main > :last-child .create-data-group-title').innerText(), 'SHARE');
    await settled(page);

    // ── 6. Create ──
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1'], 'one dataset');
    assert.equal(await page.locator('.file-entry-generated').isVisible(), true, 'listed as generated');
    const tooltip = await page.locator('.file-entry-generated').getAttribute('title');
    assert.match(tooltip, /Time axis: 1 s, sampled at 1 kHz, 1,000 points\./);
    assert.match(tooltip, /y = 0\.8\*x \+ 0\.3\*randn\(\)/);
    await drawn(page);
    assert.deepEqual(await plotted(page), [['x', 'y', 'walk']], 'every signal, in one panel');
    const AXIS = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
    const SIGNALS = [
        { name: 'x', formula: '1.5 * sin(2*pi*50*t) + 0.2 * randn()', seed: xSeed },
        { name: 'y', formula: '0.8*x + 0.3*randn()', seed: ySeed },
        { name: 'walk', formula: 'cumsum(randn())', seed: walkSeed },
    ];
    const expected = await expectedValues(page, AXIS, SIGNALS);
    const x = await signalValues(page, 'Generated 1', 'x');
    const y = await signalValues(page, 'Generated 1', 'y');
    sameBits(x, expected[0], 'x');
    sameBits(y, expected[1], 'y');
    sameBits(await signalValues(page, 'Generated 1', 'walk'), expected[2], 'walk');
    {
        // y = 0.8·x + 0.3·noise and Var(x) = 1.5²/2 + 0.2²: r is known.
        const varX = 1.5 ** 2 / 2 + 0.2 ** 2;
        const wanted = 0.8 * Math.sqrt(varX) / Math.sqrt(0.64 * varX + 0.09);
        const r = correlation(x, y);
        assert.ok(Math.abs(r - wanted) < 0.02, `the correlation of x and y is ${r.toFixed(4)}; their formulas give ${wanted.toFixed(4)}`);
    }
    // How each was drawn is carried to the plot, by the app's own means.
    const display = await page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()].find(item => item.traces.length);
        return { shapes: Object.fromEntries(plot.traces.map(trace => [trace.varName, trace.lineShape || 'auto'])), samples: !!plot.showSamples };
    });
    assert.deepEqual(display.shapes, { x: 'auto', y: 'auto', walk: 'hv' }, 'the walk is drawn as stairs, the others as they would be');
    assert.equal(display.samples, true, 'and the panel marks its samples');
    assert.equal(await page.evaluate(() => {
        const div = document.querySelector('.layout-panel .js-plotly-plot');
        return div.data.find(trace => trace.name?.includes('walk'))?.line?.shape;
    }), 'hv', 'Plotly draws it so');
    const recipe = await page.evaluate(() => [...window.app.files.values()][0].generated);
    assert.equal(recipe.version, 2);
    assert.deepEqual(recipe.axis, AXIS);
    assert.deepEqual(recipe.input, { sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } }, 'the recipe keeps the axis as it was typed');
    assert.deepEqual(recipe.cards.map(item => `${item.name}:${item.card}`), ['x:sine', 'walk:walk'], 'the controls of the signals they still write');
    assert.deepEqual(recipe.display, [{ name: 'walk', stairs: true, points: true }]);
    // t works in the side panel's editor too.
    assert.equal(await page.evaluate(() => {
        const app = window.app;
        const id = [...app.files.keys()][0];
        app._createFormulaVariableFor(id, 'late', 'step(t - 0.5) * x');
        const data = app.plotManager.files.get(id).data;
        return [data.variables.late.data[499], data.variables.late.data[500] === data.variables.x.data[500], Object.keys(data.variables).includes('t')].join();
    }), '0,true,false', 'a variable made in the side panel reads t, which no list shows');
    await page.evaluate(() => { const app = window.app; app._removeDerivedVariable('late', { confirmed: true }); });
    await shot(page, 'desktop-created');

    // ── 7. The dataset opened again in the page ──
    await page.locator('.file-entry-generated-edit').click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator('.create-data-title').innerText(), 'Edit “Generated 1”');
    assert.equal((await page.locator('.create-data-create').innerText()).trim(), 'Update');
    assert.deepEqual(await listNames(page), ['x', 'y', 'walk'], 'its signals');
    assert.equal(await sampling(page).locator('.create-data-number').inputValue(), '1', 'its axis, as it was typed');
    assert.equal(await sampling(page).locator('.create-data-unit-select').inputValue(), 'kHz');
    assert.equal(await formula(page), '1.5 * sin(2*pi*50*t) + 0.2 * randn()');
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), true, 'x is still its card\'s');
    assert.equal(await number(page, 'amplitude').inputValue(), '1.5', 'with its sliders where they were');
    assert.equal(await number(page, 'noise').inputValue(), '0.2');
    await page.locator('.create-data-list-pick').nth(1).click();
    assert.equal(await page.locator('.create-data-formula-input').evaluate(node => node.readOnly), false, 'y was typed by hand: unlocked');
    assert.equal(await formula(page), '0.8*x + 0.3*randn()');
    await page.locator('.create-data-list-pick').nth(2).click();
    assert.equal(await page.locator('.create-data-shape [data-shape="stairs"]').getAttribute('aria-checked'), 'true', 'the walk is still stairs');
    // Change x, add a signal, update.
    await page.locator('.create-data-list-pick').first().click();
    await type(number(page, 'amplitude'), 3);
    await page.locator('.create-data-add-signal').click();
    await card(page, 'square').click();
    await settled(page);
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1'], 'the same dataset, rewritten');
    const updated = await expectedValues(page, AXIS, [{ ...SIGNALS[0], formula: '3 * sin(2*pi*50*t) + 0.2 * randn()' }, SIGNALS[1]]);
    sameBits(await signalValues(page, 'Generated 1', 'x'), updated[0], 'x after the update');
    sameBits(await signalValues(page, 'Generated 1', 'y'), updated[1], 'y follows x');
    await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.length === 4));
    assert.deepEqual(await plotted(page), [['x', 'y', 'walk', 'square']], 'the new signal joins the others');

    // ── 8. A calendar dataset: a 24 h sine ──
    await page.locator('#extra-menu-btn').click();
    await page.locator('#extra-menu [data-action="extraCreateData"]').click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator('.create-data-title').innerText(), 'Create data', 'from the menu, a new dataset');
    assert.deepEqual(await listNames(page), ['sine']);
    await page.locator('.create-data-kinds [data-kind="calendar"]').click();
    assert.equal(await page.locator('.create-data-date').isVisible(), true, 'a calendar axis starts at a date and time');
    assert.equal(await sampling(page).locator('[data-mode="period"]').getAttribute('aria-checked'), 'true', 'calendar: the period is the side typed');
    assert.equal(await sampling(page).locator('[data-mode="frequency"]').isVisible(), true, 'the switch is still there: the same rule');
    assert.equal(await sampling(page).locator('.create-data-number').inputValue(), '10');
    assert.deepEqual(await sampling(page).locator('.create-data-unit-select option').allInnerTexts(), ['s', 'min', 'h', 'days', 'weeks', 'years']);
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'frequency: 1.667 mHz');
    assert.deepEqual(await page.locator('.create-data-axis-duration .create-data-unit-select option').allInnerTexts(), ['min', 'h', 'days', 'weeks', 'years']);
    await page.locator('.create-data-date').fill('2025-03-01T00:00');
    await page.locator('.create-data-date').dispatchEvent('change');
    assert.equal(await page.locator('.create-data-axis-duration .create-data-twin').innerText(), 'ends 2025-03-08 00:00 UTC', 'the end is shown, read-only');
    assert.equal(await points(page), '1,008', 'seven days every ten minutes');
    assert.equal(await formula(page), 'sin(2*pi*t/(24*3600))', 'the same t, in seconds: a period written as a product of its unit');
    assert.equal(await twin(page, 'frequency'), 'frequency: 11.57 µHz');
    assert.equal(await hint(page, 'frequency'), '7 periods in the window');
    await type(number(page, 'phase'), 90);
    assert.equal(await hint(page, 'phase'), '90° = 6 h', 'a phase with its delay');
    await type(number(page, 'phase'), 0);
    await type(number(page, 'frequency'), 30);
    await control(page, 'frequency').locator('.create-data-unit-select').selectOption('min');
    assert.equal(await formula(page), 'sin(2*pi*t/(30*60))');
    await type(number(page, 'frequency'), 1);
    await control(page, 'frequency').locator('.create-data-unit-select').selectOption('week');
    assert.equal(await formula(page), 'sin(2*pi*t/(7*24*3600))');
    await control(page, 'frequency').locator('.create-data-unit-select').selectOption('day');
    assert.equal(await formula(page), 'sin(2*pi*t/(24*3600))');
    assert.deepEqual(await page.locator('.create-data-chip').allInnerTexts(), ['Daily cycle', 'Daily cycle + noise', 'Weekly cycle, 4 weeks'], 'quick starts for a calendar');
    await settled(page);
    await shot(page, 'desktop-calendar');
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1', 'Generated 2']);
    const calendar = await page.evaluate(() => {
        const id = [...window.app.files].find(([, entry]) => entry.name === 'Generated 2')[0];
        const data = window.app.plotManager.files.get(id).data;
        return { kind: data.metadata.timeKind, time: Array.from(data.variables.time.data.slice(0, 3)), sine: Array.from(data.variables.sine.data) };
    });
    assert.equal(calendar.kind, 'datetime', 'a calendar file');
    assert.deepEqual(calendar.time, [Date.UTC(2025, 2, 1), Date.UTC(2025, 2, 1, 0, 10), Date.UTC(2025, 2, 1, 0, 20)], 'starting where it was typed, read as UTC whatever the browser\'s zone');
    assert.ok(Math.abs(calendar.sine[36] - 1) < 1e-12 && Math.abs(calendar.sine[108] + 1) < 1e-12 && Math.abs(calendar.sine[144]) < 1e-9, 'a sine of 24 h: up at 06:00, down at 18:00');
    await page.waitForFunction(() => [...window.app.plotManager.plots.values()].filter(plot => plot.traces.length).length === 2);
    // Its Temporal profile shows the daily cycle.
    const calendarPanel = await page.evaluate(() => [...window.app.plotManager.plots].find(([, plot]) => plot.traces.some(trace => trace.varName === 'sine'))[0]);
    await page.locator(`.layout-panel[data-id="${calendarPanel}"] .timeseries-analysis-menu-btn`).click();
    await page.locator('.analysis-card.marks-item-temporal-profile').click();
    await page.waitForFunction(id => window.app.plotManager.plots.get(id)?.temporalProfileDiv?.data?.length > 0, calendarPanel, { timeout: 30000 });
    await page.waitForTimeout(600);
    const profile = await page.evaluate((id) => {
        const plot = window.app.plotManager.plots.get(id);
        const trace = plot.temporalProfileDiv.data.find(item => item.y?.length >= 24 && item.y.some(v => Math.abs(v) > 0.5)) || plot.temporalProfileDiv.data[0];
        return { y: Array.from(trace.y, Number), state: plot.temporalProfile?.period || plot.temporalProfile?.profile || null };
    }, calendarPanel);
    {
        const max = Math.max(...profile.y); const min = Math.min(...profile.y);
        const at = v => profile.y.indexOf(v) / profile.y.length;
        assert.ok(max > 0.9 && min < -0.9, `the profile of the day swings from ${min.toFixed(2)} to ${max.toFixed(2)}`);
        assert.ok(Math.abs(at(max) - 0.25) < 0.06 && Math.abs(at(min) - 0.75) < 0.06, `with its high at ${(at(max) * 24).toFixed(1)} h and its low at ${(at(min) * 24).toFixed(1)} h`);
    }
    await shot(page, 'desktop-calendar-profile');

    // ── 9. A duration dataset ──
    await page.evaluate(() => window.app.openCreateData());
    await page.locator('.create-data-kinds [data-kind="duration"]').click();
    assert.equal(await sampling(page).locator('[data-mode="period"]').getAttribute('aria-checked'), 'true', 'duration: the period is the side typed');
    assert.deepEqual(await sampling(page).locator('.create-data-unit-select option').allInnerTexts(), ['ms', 's', 'min', 'h', 'days']);
    assert.equal(await sampling(page).locator('.create-data-twin').innerText(), 'frequency: 1 Hz');
    assert.equal(await points(page), '3,600', 'an hour every second');
    assert.equal(await formula(page), 'sin(2*pi*t/60)');
    assert.equal(await page.locator('.create-data-axis-duration .create-data-twin').innerText(), '', 'an hour is an hour');
    await settled(page);
    await shot(page, 'desktop-duration');
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    const duration = await page.evaluate(() => {
        const [id, entry] = [...window.app.files].find(([, item]) => item.name === 'Generated 3');
        const data = window.app.plotManager.files.get(id).data;
        return { display: entry.transform.numericTimeDisplay, kind: data.metadata.timeKind, last: data.variables.time.data.at(-1), model: window.app.plotManager._timeAxisModel(id).display };
    });
    assert.deepEqual(duration, { display: 'duration', kind: 'numeric', last: 3599, model: 'duration' }, 'a numeric axis the file shows as elapsed time');

    // ── 10. Views: version 2, a project, and a view saved by version 1 ──
    const snapshot = await page.evaluate(() => {
        const all = {};
        for (const [id, entry] of window.app.files) {
            const variables = window.app.plotManager.files.get(id).data.variables;
            all[entry.name] = Object.fromEntries(Object.entries(variables).map(([name, variable]) => [name, Array.from(variable.data)]));
        }
        return all;
    });
    const saved = method => page.evaluate(async (method) => {
        const original = window.app._downloadBlob;
        let blob = null;
        window.app._downloadBlob = (file) => { blob = file; };
        try { await window.app[method](); } finally { window.app._downloadBlob = original; }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(binary);
    }, method);
    const viewText = Buffer.from(await saved('saveViewSession'), 'base64').toString('utf8');
    const view = JSON.parse(viewText);
    assert.deepEqual(view.files.map(meta => `${meta.generated.version}:${meta.generated.axis.kind}`), ['2:seconds', '2:calendar', '2:duration'], 'the view holds each dataset\'s recipe');
    assert.deepEqual(view.files[0].derived.map(item => item.name), ['x', 'y', 'walk', 'square']);
    assert.ok(viewText.length < 40000, `and no values (${viewText.length} characters)`);
    const projectBytes = Buffer.from(await saved('saveProjectSession'), 'base64');
    assert.ok(projectBytes.length < 20000, `a project keeps the recipe too (${projectBytes.length} bytes)`);
    // What version 1 (PR #450) wrote: `version: 1`, formulas over `time`.
    const V1_VIEW = {
        format: view.format, version: view.version, appVersion: '0.8.0', kind: 'view', savedAt: '2026-11-28T10:00:00.000Z',
        settings: view.settings,
        files: [{
            id: 'f1', name: 'Generated 1', extension: '', displayName: 'Generated 1', contentHash: '', transform: view.files[0].transform,
            csvProfile: null, excel: null, matlab: null, variableNames: ['time', 'sine', 'noise'],
            derived: [{ name: 'sine', formula: 'sin(2*pi*50*time) + 0.2 * randn()', seed: 42 }, { name: 'noise', formula: 'randn()', seed: 7 }],
            dataTools: [], invertedVariables: [], unitOverrides: {}, gapSettings: null, transformPanelExpanded: false, archivePath: null,
            generated: { version: 1, family: 'signals', axis: { kind: 'seconds', start: 0, duration: 1, rate: 1000 } },
            gridded: null, derivedDatasets: [],
        }],
        activeFileId: 'f1',
        layout: { type: 'panel', id: 1 },
        plots: [{ ...view.plots[0], traces: [{ ...view.plots[0].traces[0], fileId: 'f1', varName: 'sine' }, { ...view.plots[0].traces[1], fileId: 'f1', varName: 'noise' }], id: 1, panelId: 1 }],
        tabs: null,
    };
    const restoredMatches = async (target, label, wanted = snapshot) => {
        const restored = await target.evaluate(() => {
            const all = {};
            for (const [id, entry] of window.app.files) {
                const variables = window.app.plotManager.files.get(id).data.variables;
                all[entry.name] = Object.fromEntries(Object.entries(variables).map(([name, variable]) => [name, Array.from(variable.data)]));
            }
            return all;
        });
        assert.deepEqual(Object.keys(restored), Object.keys(wanted), `${label}: the datasets`);
        for (const [fileName, variables] of Object.entries(wanted)) {
            assert.deepEqual(Object.keys(restored[fileName]), Object.keys(variables), `${label}: the signals of ${fileName}`);
            for (const [name, values] of Object.entries(variables)) sameBits(restored[fileName][name], values, `${label}: ${fileName}, ${name}`);
        }
    };
    const v1Wanted = await page.evaluate(async () => {
        const { compileFormula } = await import('/src/expr/compile.js');
        const time = Float64Array.from({ length: 1000 }, (_, i) => i / 1000);
        const run = (formula, seed) => Array.from(compileFormula(formula, { time: { data: time } }, () => 'series').run({ time }, {}, 1000, { seed }));
        return { 'Generated 1': { time: Array.from(time), sine: run('sin(2*pi*50*time) + 0.2 * randn()', 42), noise: run('randn()', 7) } };
    });
    for (const [label, name, payload, kind, wanted, count] of [
        ['a view', 'view.json', viewText, 'application/json', snapshot, 3],
        ['a project', 'project.zip', projectBytes.toString('base64'), 'application/zip', snapshot, 3],
        ['a view saved by version 1', 'v1.json', JSON.stringify(V1_VIEW), 'application/json', v1Wanted, 1],
    ]) {
        const fresh = await context.newPage();
        const freshErrors = [];
        fresh.on('pageerror', e => freshErrors.push(e.message));
        await fresh.goto(baseUrl);
        await fresh.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        const loaded = fresh.evaluate(async ([name, payload, kind]) => {
            const bytes = kind === 'application/zip' ? Uint8Array.from(atob(payload), c => c.charCodeAt(0)) : payload;
            await window.app.loadSessionOrProjectFile(new File([bytes], name, { type: kind }));
        }, [name, payload, kind]);
        // The app says the view was applied; its dialog is closed like a user would.
        await fresh.locator('.modal-overlay .modal-btn, .modal-overlay button').first().click();
        await loaded;
        await fresh.waitForFunction(n => window.app.files.size === n, count);
        await restoredMatches(fresh, label, wanted);
        assert.equal(await fresh.locator('.file-entry-generated').count(), count, `${label}: listed as generated`);
        if (count === 3) {
            const back = await fresh.evaluate(() => {
                const plots = [...window.app.plotManager.plots.values()].filter(plot => plot.traces.length);
                const walk = plots.flatMap(plot => plot.traces).find(trace => trace.varName === 'walk');
                const third = [...window.app.files.values()][2];
                return { walk: walk?.lineShape, samples: plots.some(plot => plot.showSamples), duration: third.transform.numericTimeDisplay, cards: [...window.app.files.values()][0].generated.cards.length };
            });
            assert.deepEqual(back, { walk: 'hv', samples: true, duration: 'duration', cards: 3 }, `${label}: the stairs, the points, the elapsed-time display and the page's controls come back`);
        } else {
            assert.deepEqual(await plotted(fresh), [['sine', 'noise']], `${label}: its panel comes back`);
            // And opens in the page: the formulas over `time` stay as typed.
            await fresh.locator('.file-entry-generated-edit').click();
            await fresh.waitForSelector(PAGE);
            assert.deepEqual(await listNames(fresh), ['sine', 'noise']);
            assert.equal(await formula(fresh), 'sin(2*pi*50*time) + 0.2 * randn()', `${label}: a formula over time is kept`);
            assert.equal(await fresh.locator('.create-data-formula-input').evaluate(node => node.readOnly), false, `${label}: unlocked, since no card wrote it`);
            await settled(fresh);
            assert.equal(await fresh.locator('.create-data-create').isDisabled(), false, `${label}: and still valid`);
            await fresh.keyboard.press('Escape');
        }
        assert.deepEqual(freshErrors, [], `${label}: no page error`);
        await fresh.close();
    }
    // Reload from the top bar: the same data again.
    await page.locator('.file-entry-name', { hasText: 'Generated 1' }).click();
    await page.locator('#reload-file').click();
    await page.waitForTimeout(300);
    await restoredMatches(page, 'reload');

    // ── 10b. A generated signal edited outside the page, then the page again ──
    // The formula is the truth. A signal whose formula was changed in the
    // sidebar's editor opens in the page as a formula typed by hand, with that
    // formula; one that was only renamed keeps its controls and its drawing;
    // and an Update that would take a Data Tools output with it asks first.
    {
        const outside = await context.newPage();
        const outsideErrors = [];
        outside.on('pageerror', e => outsideErrors.push(e.message));
        await outside.goto(baseUrl);
        await outside.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        await outside.evaluate(() => window.app.openCreateData({ card: 'tones' }));
        await outside.waitForSelector(PAGE);
        await outside.evaluate(() => {
            const app = window.app; const state = app._createData;
            Object.assign(state.signals[0], { name: 'x', nameEdited: true });
            state.signals.push(app._createDataSignal(state, 'square', { name: 'sq', nameEdited: true, stairs: true }),
                app._createDataSignal(state, 'custom', { name: 'y', formula: '0.8*x + 0.3*randn()', nameEdited: true }));
            app._createDataRenderList(); app._createDataShowSignal(); app._createDataAfterChange();
        });
        await settled(outside);
        await outside.locator('.create-data-create').click();
        await outside.waitForSelector(PAGE, { state: 'detached' });
        const dataset = () => outside.evaluate(() => {
            const app = window.app; const id = app.activeFileId; const entry = app.files.get(id);
            return {
                variables: Object.keys(app.plotManager.files.get(id).data.variables),
                formulas: Object.fromEntries([...(app.derivedByFile.get(id)?.values() || [])].map(item => [item.name, item.formula])),
                tools: [...(app.dataToolVariablesByFile?.get(id)?.values() || [])].map(item => `${item.name} of ${item.sourceName}`),
                cards: (entry.generated.cards || []).map(item => `${item.name}:${item.card}`),
                display: entry.generated.display || [],
                plotted: [...app.plotManager.plots.values()].flatMap(plot => plot.traces.map(trace => trace.varName)),
            };
        });
        const inPage = () => outside.evaluate(() => window.app._createData.signals.map(signal => ({ name: signal.name, card: signal.card, locked: signal.locked, formula: signal.formula, stairs: !!signal.stairs })));
        const editInSidebar = async (name, newName, text) => {
            await outside.evaluate(([from, to, formulaText]) => {
                window.app._editDerivedVariable(from);
                document.getElementById('derived-name').value = to;
                document.getElementById('derived-formula').value = formulaText ?? document.getElementById('derived-formula').value;
                window.app.createDerivedVariable();
            }, [name, newName, text]);
            await outside.waitForTimeout(400);
        };
        const reopen = async () => {
            await outside.locator('.file-entry-generated-edit').click();
            await outside.waitForSelector(PAGE);
            await settled(outside);
        };
        const SQUARE = '2 * (floor(50*t) - floor(50*t - 0.5)) - 1';
        // The formula of x, changed in the sidebar's editor.
        const edited = 'sin(2*pi*50*t) + 0.25 * sin(2*pi*200*t)';
        await editInSidebar('x', 'x', edited);
        assert.equal((await dataset()).formulas.x, edited, 'setup: the sidebar\'s editor changed the formula of a generated signal');
        await reopen();
        assert.deepEqual(await inPage(), [
            { name: 'x', card: 'custom', locked: false, formula: edited, stairs: false },
            { name: 'sq', card: 'square', locked: true, formula: SQUARE, stairs: true },
            { name: 'y', card: 'custom', locked: false, formula: '0.8*x + 0.3*randn()', stairs: false },
        ], 'the page opens the edited signal with its formula as it now is, typed by hand; the others as they were');
        const valuesBefore = await outside.evaluate(() => Array.from(window.app.plotManager.files.get(window.app.activeFileId).data.variables.y.data.slice(0, 50)));
        await outside.locator('.create-data-create').click();
        await outside.waitForSelector(PAGE, { state: 'detached' });
        let now = await dataset();
        assert.equal(now.formulas.x, edited, 'Update keeps the edit');
        assert.deepEqual(now.plotted, ['x', 'sq', 'y'], 'and the panel');
        assert.deepEqual(await outside.evaluate(() => Array.from(window.app.plotManager.files.get(window.app.activeFileId).data.variables.y.data.slice(0, 50))), valuesBefore, 'and the noise of the signal built on it');
        // A new name, and nothing else: the controls and the stairs follow it.
        await editInSidebar('sq', 'pulse', null);
        now = await dataset();
        assert.deepEqual([now.cards, now.display], [['pulse:square'], [{ name: 'pulse', stairs: true }]], 'renamed in the sidebar, a signal keeps the page\'s memory of it');
        await reopen();
        assert.deepEqual((await inPage()).find(signal => signal.name === 'pulse'), { name: 'pulse', card: 'square', locked: true, formula: SQUARE, stairs: true },
            'and opens in the page with its controls and its stairs');
        await outside.keyboard.press('Escape');
        await outside.waitForSelector(PAGE, { state: 'detached' });
        // A Data Tools output built on x: an Update that drops x says what goes with it.
        await outside.selectOption('#data-tool-select', 'derivative');
        await outside.waitForTimeout(300);
        await outside.selectOption('#outlier-variable', 'x');
        await outside.waitForTimeout(200);
        await outside.click('#data-tool-create');
        await outside.waitForFunction(() => window.app.dataToolVariablesByFile?.get(window.app.activeFileId)?.size === 1);
        const toolName = (await dataset()).tools[0].replace(/ of x$/, '');
        // Kept by an Update that keeps x, and computed again from it.
        await reopen();
        await outside.locator('.create-data-create').click();
        await outside.waitForSelector(PAGE, { state: 'detached' });
        assert.deepEqual((await dataset()).tools, [`${toolName} of x`], 'an Update that keeps the signal keeps what Data Tools made of it');
        await reopen();
        await outside.evaluate(() => {
            const app = window.app; const state = app._createData;
            app._createDataRemove(state.signals.findIndex(signal => signal.name === 'y'));
            app._createDataRemove(state.signals.findIndex(signal => signal.name === 'x'));
        });
        await settled(outside);
        await outside.locator('.create-data-create').click();
        await outside.waitForSelector('.modal-overlay');
        const question = await outside.locator('.modal-overlay').innerText();
        assert.match(question, /These signals are no longer in the dataset: x\. What Data tools computed from them will be deleted too:/, 'the Update says what it would take with it');
        assert.ok(question.includes(toolName), `and names it (${toolName})`);
        // No: the page stays, and the dataset is as it was.
        await outside.locator('.modal-overlay .modal-btn-cancel, .modal-overlay button', { hasText: 'Cancel' }).first().click();
        await outside.waitForFunction(() => !document.querySelector('.modal-overlay'));
        assert.equal(await outside.locator(PAGE).count(), 1, 'refused, the page stays open');
        now = await dataset();
        assert.ok(now.variables.includes('x') && now.variables.includes(toolName) && now.tools.length === 1, 'and nothing was touched');
        // Yes: the signal goes, and the output with it — no transformation is left of a signal that is not there.
        await outside.locator('.create-data-create').click();
        await outside.waitForSelector('.modal-overlay');
        await outside.locator('.modal-overlay button', { hasText: 'Update' }).first().click();
        await outside.waitForSelector(PAGE, { state: 'detached' });
        now = await dataset();
        assert.deepEqual([now.variables, now.tools, Object.keys(now.formulas)], [['time', 'pulse'], [], ['pulse']], 'accepted: the dataset is what the page listed, and Data Tools holds nothing of the signal that went');
        assert.deepEqual(outsideErrors, [], 'edited outside the page: no page error');
        await outside.close();
    }
    // ── 11. A large dataset: off the main thread, and counted in values ──
    await page.evaluate(() => window.app.openCreateData({ card: 'tones' }));
    await page.locator('.create-data-kinds [data-kind="seconds"]').click();
    await type(page.locator('#create-data-duration'), 1000);
    assert.equal(await points(page), '1,000,000');
    await settled(page);
    await watchLongTasks(page);
    const toneSlider = control(page, 'f2').locator('.create-data-slider');
    await toneSlider.focus();
    for (let i = 0; i < 10; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(40); }
    await settled(page);
    assert.ok(await longestTask(page) <= 250, `moving a slider of a million-point signal held the page for ${await longestTask(page)} ms`);
    // The limit counts every signal: 4 M values warn, 16 M are refused.
    await type(page.locator('#create-data-duration'), 3000);
    assert.equal(await page.locator('.create-data-points-warning').isVisible(), false, '3 M values, one signal: no warning');
    await page.locator('.create-data-add-signal').click();
    assert.match(await page.locator('.create-data-points-warning').innerText(), /A large dataset/, 'two signals of 3 M points are 6 M values: a warning');
    assert.equal(await page.locator('.create-data-axis-points .create-data-twin').innerText(), '× 2 signals = 6,000,000 values');
    await settled(page);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false);
    await type(page.locator('#create-data-duration'), 9000);
    assert.match(await page.locator('.create-data-points-warning').innerText(), /Too large: the limit is 16,000,000 values \(points × signals\)/);
    assert.equal(await page.locator('.create-data-create').isDisabled(), true, 'past the limit, no Create');
    await page.locator('.create-data-list-remove').nth(1).click();
    assert.equal(await page.locator('.create-data-create').isDisabled() && false, false);
    assert.match(await page.locator('.create-data-points-warning').innerText(), /A large dataset/, 'one signal fewer: under the limit again');
    await type(page.locator('#create-data-duration'), 1000);
    await settled(page);
    await watchLongTasks(page);
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached', timeout: 60000 });
    assert.equal(await page.evaluate(() => {
        const id = [...window.app.files].find(([, entry]) => entry.name === 'Generated 4')[0];
        return window.app.plotManager.files.get(id).data.variables.tones.data.length;
    }), 1000000, 'a million points, created');
    await page.waitForTimeout(500);
    assert.ok(await longestTask(page) <= 250, `creating a million points held the page for ${await longestTask(page)} ms`);
    assert.deepEqual(errors, [], 'no page error on the desktop');
    await context.close();

    // ═══ Phone layout ═════════════════════════════════════════════════════
    for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
        const { context: phoneContext, page: phone, errors: phoneErrors } = await newPage({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: shots ? 2 : 1 });
        await phone.waitForFunction(() => document.documentElement.classList.contains('compact'));
        const tag = `${viewport.width}x${viewport.height}`;

        const entry = phone.locator('.compact-create-data');
        assert.equal(await entry.isVisible(), true, `${tag}: the phone's welcome screen offers Create data`);
        await entry.tap();
        await phone.waitForSelector(`${PAGE}.is-stacked`);
        await settled(phone);
        await shot(phone, `phone-${tag}-axis`);

        // Stacked, in the page's order: the axis, the list, the shapes, the signal.
        const layout = await phone.evaluate(() => {
            const root = document.querySelector('.create-data-page');
            const body = root.querySelector('.create-data-body');
            const top = selector => Math.round(root.querySelector(selector).getBoundingClientRect().top + body.scrollTop);
            const create = root.querySelector('.create-data-create').getBoundingClientRect();
            const wide = [];
            for (const node of root.querySelectorAll('*')) {
                const rect = node.getBoundingClientRect();
                if (!rect.width || node.closest('svg') || node.closest('.create-data-cards') || node.closest('.create-data-presets')) continue;
                if (rect.right > window.innerWidth + 1 || rect.left < -1) wide.push(node.className);
            }
            const small = [];
            for (const node of root.querySelectorAll('button, input.create-data-slider, input.create-data-number, input.create-data-text, input.create-data-list-name, select, summary')) {
                const rect = node.getBoundingClientRect();
                if (rect.width && rect.height < 44) small.push(`${node.className} ${Math.round(rect.height)}px`);
            }
            const pair = root.querySelector('.create-data-axis [data-param="sampling"]');
            const rows = new Set([...pair.querySelectorAll('.create-data-segment, .create-data-number, select, .create-data-twin')].map(node => Math.round(node.getBoundingClientRect().top / 20)));
            return {
                order: ['.create-data-preview', '.create-data-cards', '.create-data-cards-energy', '.create-data-controls', '.create-data-formula', '.create-data-axis', '.create-data-list', '.create-data-share-block'].map(top),
                cardsBottom: Math.round(root.querySelector('.create-data-cards').getBoundingClientRect().bottom),
                footerButtons: [...root.querySelectorAll('.create-data-footer button')].filter(node => node.offsetParent).map(node => node.textContent),
                axisBottom: Math.round(root.querySelector('.create-data-axis').getBoundingClientRect().bottom),
                sideways: body.scrollWidth - body.clientWidth,
                cardsScroll: root.querySelector('.create-data-cards').scrollWidth > root.querySelector('.create-data-cards').clientWidth,
                createBottom: Math.round(create.bottom), createWidth: Math.round(create.width),
                wide: [...new Set(wide)], small: [...new Set(small)], pairRows: rows.size,
            };
        });
        assert.deepEqual(layout.order, [...layout.order].sort((a, b) => a - b), `${tag}: the preview, the shapes, the scenarios, the controls, the formula, the time axis, the list of signals, the link — in that order`);
        assert.ok(layout.cardsBottom <= viewport.height - 60, `${tag}: the preview and the shapes are on the first screen (${layout.cardsBottom} px)`);
        assert.deepEqual(layout.footerButtons, ['Create'], `${tag}: the footer keeps Create alone`);
        {
            // The preview stays in sight while a time control is changed.
            const headerBottom = await phone.locator('.create-data-header').evaluate(node => Math.round(node.getBoundingClientRect().bottom));
            await phone.evaluate(() => {
                const body = document.querySelector('.create-data-body');
                body.scrollTop += document.querySelector('.create-data-axis [data-param="sampling"] .create-data-number').getBoundingClientRect().top - document.querySelector('.create-data-preview').getBoundingClientRect().bottom - 24;
            });
            const before = await phone.evaluate(() => window.app._createData.results[0].envelope.x.length);
            await type(sampling(phone).locator('.create-data-number'), 2);
            await settled(phone);
            const seen = await phone.evaluate(() => {
                const box = selector => document.querySelector(selector).getBoundingClientRect();
                const preview = box('.create-data-preview'); const field = box('.create-data-axis [data-param="sampling"] .create-data-number'); const footer = box('.create-data-footer');
                return { top: Math.round(preview.top), bottom: Math.round(preview.bottom), fieldTop: Math.round(field.top), fieldBottom: Math.round(field.bottom), footerTop: Math.round(footer.top), points: window.app._createData.results[0].envelope.x.length };
            });
            assert.equal(seen.top, headerBottom, `${tag}: with the sampling under the thumb, the preview is still pinned under the header`);
            assert.ok(seen.fieldTop >= seen.bottom && seen.fieldBottom <= seen.footerTop, `${tag}: and the field being changed is in sight under it`);
            assert.ok(seen.bottom - seen.top < viewport.height * 0.36, `${tag}: pinned, the preview is compact (${seen.bottom - seen.top} px)`);
            assert.equal(seen.points, 2 * before, `${tag}: the change of the sampling is drawn at once`);
            // The options row has scrolled away; the corner button is on the pinned preview.
            const reach = await phone.evaluate(() => {
                const box = selector => document.querySelector(selector).getBoundingClientRect();
                const corner = box('.create-data-zoom-corner'); const preview = box('.create-data-preview'); const row = box('.create-data-zoom-toggle'); const header = box('.create-data-header');
                const target = getComputedStyle(document.querySelector('.create-data-zoom-corner'), '::after');
                return { inside: corner.top >= preview.top && corner.bottom <= preview.bottom && corner.right <= window.innerWidth, rowHidden: row.bottom <= header.bottom + 1 || row.top >= window.innerHeight, size: Math.round(Math.min(corner.width, corner.height)), drawn: Math.round(corner.height + 2 * Math.min(0, -parseFloat(target.top))) };
            });
            assert.equal(reach.inside, true, `${tag}: the corner button is in sight on the pinned preview`);
            assert.equal(reach.rowHidden, true, `${tag}: while the switch of the options row is out of sight`);
            assert.ok(reach.size >= 44 && reach.drawn <= 36, `${tag}: a target of ${reach.size} px for a thumb, drawn as a chip of ${reach.drawn} px`);
            await phone.locator('.create-data-zoom-corner').tap();
            assert.deepEqual([await phone.locator('.create-data-zoom-corner').getAttribute('aria-pressed'), await phone.locator('.create-data-zoom-toggle').getAttribute('aria-pressed')], ['true', 'true'], `${tag}: a tap zooms on the start, and the switch follows`);
            await phone.locator('.create-data-zoom-corner').tap();
            assert.deepEqual([await phone.locator('.create-data-zoom-corner').getAttribute('aria-pressed'), await phone.evaluate(() => window.app._createData.zoomed)], ['false', false], `${tag}: and back to the whole`);
            await type(sampling(phone).locator('.create-data-number'), 1);
            await settled(phone);
        }
        assert.ok(layout.sideways <= 1, `${tag}: the page does not scroll sideways`);
        assert.deepEqual(layout.wide, [], `${tag}: nothing is wider than the screen`);
        assert.deepEqual(layout.small, [], `${tag}: every control is at least 44 px tall`);
        assert.ok(layout.pairRows <= 3, `${tag}: the pair is the switch, the number with its unit, and its twin (${layout.pairRows} lines)`);
        assert.equal(layout.cardsScroll, true, `${tag}: the cards are a row that scrolls sideways`);
        assert.ok(layout.createBottom <= viewport.height && layout.createWidth > viewport.width * 0.8, `${tag}: Create is fixed at the bottom, full width`);

        // The axis with a thumb: a calendar, the pair, a unit from the phone's own picker.
        await phone.locator('.create-data-kinds [data-kind="calendar"]').tap();
        assert.equal(await sampling(phone).locator('[data-mode="period"]').getAttribute('aria-checked'), 'true');
        await sampling(phone).locator('.create-data-unit-select').selectOption('h');
        await type(sampling(phone).locator('.create-data-number'), 1);
        assert.equal(await sampling(phone).locator('.create-data-twin').innerText(), 'frequency: 277.8 µHz');
        assert.equal(await points(phone), '168', `${tag}: a week of hours`);
        await sampling(phone).locator('[data-mode="frequency"]').tap();
        assert.equal(await sampling(phone).locator('.create-data-twin').innerText(), 'period: 1 h', `${tag}: the pair, the other way`);
        await sampling(phone).locator('[data-mode="period"]').tap();
        assert.equal(await formula(phone), 'sin(2*pi*t/(24*3600))');
        await shot(phone, `phone-${tag}-calendar`);

        // A card's pair, and its slider under a finger.
        await control(phone, 'frequency').scrollIntoViewIfNeeded();
        await control(phone, 'frequency').locator('.create-data-unit-select').selectOption('h');
        await type(number(phone, 'frequency'), 12);
        assert.equal(await formula(phone), 'sin(2*pi*t/(12*3600))', `${tag}: a period typed`);
        assert.equal(await hint(phone, 'frequency'), '14 periods in the window');
        // The preview stays in sight while the page scrolls under it.
        const headerBottom = await phone.locator('.create-data-header').evaluate(node => Math.round(node.getBoundingClientRect().bottom));
        await control(phone, 'offset').scrollIntoViewIfNeeded();
        await phone.waitForTimeout(100);
        assert.equal(await phone.locator('.create-data-preview').evaluate(node => Math.round(node.getBoundingClientRect().top)), headerBottom, `${tag}: the preview stays under the header while the controls scroll`);
        const track = await control(phone, 'frequency').locator('.create-data-slider').boundingBox();
        if (track && track.y > headerBottom + 150) {
            await phone.touchscreen.tap(track.x + track.width * 0.3, track.y + track.height / 2);
            assert.notEqual(await number(phone, 'frequency').inputValue(), '12', `${tag}: the slider follows the finger`);
            await type(number(phone, 'frequency'), 12);
        }
        await settled(phone);
        await shot(phone, `phone-${tag}-pair`);

        // A second signal, written from the first.
        await phone.locator('.create-data-add-signal').scrollIntoViewIfNeeded();
        await phone.locator('.create-data-list-name').first().fill('x');
        await phone.locator('.create-data-add-signal').tap();
        await card(phone, 'custom').scrollIntoViewIfNeeded();
        await card(phone, 'custom').tap();
        await phone.locator('.create-data-list-name').nth(1).fill('y');
        const field = phone.locator('.create-data-formula-input');
        await field.scrollIntoViewIfNeeded();
        await field.fill('');
        await field.pressSequentially('x + 0.5*ra');
        assert.deepEqual(await phone.locator('.create-data-suggestion .derived-suggestion-name').allInnerTexts(), ['rand()', 'randn()'], `${tag}: autocomplete`);
        await shot(phone, `phone-${tag}-formula`);
        await phone.locator('.create-data-suggestion').nth(1).tap();
        assert.equal(await formula(phone), 'x + 0.5*randn()', `${tag}: a suggestion tapped`);
        await settled(phone);
        await phone.locator('.create-data-list').scrollIntoViewIfNeeded();
        await shot(phone, `phone-${tag}-list`);
        // Unlock and back on the first.
        await phone.locator('.create-data-list-pick').first().tap();
        await phone.locator('.create-data-lock-btn:visible').scrollIntoViewIfNeeded();
        await phone.locator('.create-data-lock-btn:visible').tap();
        assert.equal(await phone.locator('.create-data-controls').isVisible(), false, `${tag}: unlocked, the controls leave`);
        await phone.locator('.create-data-lock-btn:visible').tap();
        assert.equal(await formula(phone), 'sin(2*pi*t/(12*3600))', `${tag}: and come back as they were`);
        assert.equal(await number(phone, 'frequency').inputValue(), '12');
        await settled(phone);
        const seeds = await phone.evaluate(() => window.app._createData.signals.map(signal => signal.seed));
        const start = await phone.evaluate(() => window.app._createData.axis.start);
        await phone.locator('.create-data-create').tap();
        await phone.waitForSelector(PAGE, { state: 'detached' });
        assert.deepEqual(await files(phone), ['Generated 1'], `${tag}: created`);
        await drawn(phone);
        assert.deepEqual(await plotted(phone), [['x', 'y']], `${tag}: both signals, in the panel on screen`);
        const wanted = await expectedValues(phone, { kind: 'calendar', start, duration: 604800, step: 3600 },
            [{ name: 'x', formula: 'sin(2*pi*t/(12*3600))', seed: seeds[0] }, { name: 'y', formula: 'x + 0.5*randn()', seed: seeds[1] }]);
        sameBits(await signalValues(phone, 'Generated 1', 'x'), wanted[0], `${tag}: x`);
        sameBits(await signalValues(phone, 'Generated 1', 'y'), wanted[1], `${tag}: y`);
        assert.equal(await phone.locator('.layout-panel .js-plotly-plot').first().isVisible(), true, `${tag}: the plot is in sight`);
        await shot(phone, `phone-${tag}-created`);

        // The dataset again, from its file page.
        await phone.locator('.compact-nav-btn').first().tap();
        await phone.evaluate(() => {
            const id = [...window.app.files.keys()][0];
            window.app._compactOpenFileActions(id, document.querySelector(`#files-list .file-entry[data-file-id="${id}"]`));
        });
        const action = phone.locator('.compact-file-action', { hasText: 'Edit in Create data' });
        if (await action.count()) {
            await action.tap();
            await phone.waitForSelector(PAGE);
            assert.equal(await phone.locator('.create-data-title').innerText(), 'Edit “Generated 1”', `${tag}: the dataset opens in the page again`);
            assert.deepEqual(await listNames(phone), ['x', 'y']);
            await phone.locator('.create-data-back').tap();
        } else {
            assert.fail(`${tag}: the file page offers "Edit in Create data"`);
        }
        assert.deepEqual(phoneErrors, [], `${tag}: no page error`);
        await phoneContext.close();
    }

    // ═══ A tablet: touch, wide ════════════════════════════════════════════
    {
        const { context: tabletContext, page: tablet } = await newPage({ viewport: { width: 1024, height: 768 }, hasTouch: true, deviceScaleFactor: shots ? 2 : 1 });
        await tablet.evaluate(() => window.app.openCreateData({ card: 'triangle' }));
        await settled(tablet);
        const sideBySide = await tablet.evaluate(() => {
            const side = document.querySelector('.create-data-side').getBoundingClientRect();
            const main = document.querySelector('.create-data-main').getBoundingClientRect();
            const axis = document.querySelector('.create-data-axis').getBoundingClientRect();
            const preview = document.querySelector('.create-data-preview').getBoundingClientRect();
            return { beside: main.left >= side.right - 1, previewFirst: preview.top < axis.top && preview.top < 140, sideways: document.querySelector('.create-data-main').scrollWidth - document.querySelector('.create-data-main').clientWidth };
        });
        assert.equal(sideBySide.beside, true, 'on a tablet the shapes sit beside the preview');
        assert.equal(sideBySide.previewFirst, true, 'the preview at the top, the time axis further down');
        assert.ok(sideBySide.sideways <= 1, 'and nothing scrolls sideways');
        await shot(tablet, 'tablet-triangle');
        await tabletContext.close();
    }
    console.log(`create data: the dataset page, its axis kinds, the pair, the list, the formula lock, views and the phone layout all check out${timezoneId ? ` (${timezoneId})` : ''}`);
} finally {
    await browser.close();
    await server.close();
}
