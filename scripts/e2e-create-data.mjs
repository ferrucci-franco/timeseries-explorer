// "Create data": a signal made in the app, from the welcome screen to a plot.
//
//   npm run e2e:create-data          (SHOTS_DIR=<dir> also saves screenshots)
//
// Desktop: the page opens from the welcome screen, a card is picked, a slider
// moved with the keyboard (the preview and the formula follow), a number
// typed, a preset tapped, the spectrum shown, the formula edited by hand (the
// controls step aside, the engine's own error under a wrong one), a new
// realization drawn, the seed and the name set under More options — then
// Create: the dataset in the Files list, the signal plotted, its values the
// formula's to the last bit. A second signal is added to the same dataset from
// the main menu; another time axis makes another dataset. A saved view and a
// saved project bring the data back identical, with no file. A long signal is
// computed off the main thread: no long task while its slider moves, and past
// the limit Create is refused.
//
// Phone layout: the same flow with a finger — the page stacked, every target
// large enough, nothing wider than the screen, Create fixed at the bottom,
// the signal on the plot in sight, a second one added from the More sheet.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const shots = process.env.SHOTS_DIR;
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
const axisControl = (page, id) => page.locator(`.create-data-control[data-param="${id}"]`).last();
const number = (page, id) => control(page, id).locator('.create-data-number');
// The preview has caught up with the page: no timer, no worker, a drawing.
const previewSettled = page => page.waitForFunction(() => {
    const state = window.app._createData;
    return state && !state.pending && (state.error || state.tooLong || state.preview);
}, null, { timeout: 60000 });
// How much of a canvas is drawn on: the preview is a picture, so this is how
// a test sees that it is there.
const inked = (page, selector) => page.locator(`${selector} canvas`).evaluate((canvas) => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 40) count++;
    return count;
});
const setAxis = async (page, id, value) => {
    const input = axisControl(page, id).locator('.create-data-number');
    await input.fill(String(value));
    await input.dispatchEvent('change');
};
const files = page => page.evaluate(() => [...window.app.files.values()].map(entry => entry.name));
const signalValues = (page, fileName, name) => page.evaluate(([fileName, name]) => {
    const id = [...window.app.files].find(([, entry]) => entry.name === fileName)[0];
    return Array.from(window.app.plotManager.files.get(id).data.variables[name].data);
}, [fileName, name]);
// The same formula through the generator's own function, in the page.
const expectedValues = (page, axis, formulaText, seed) => page.evaluate(async ([axis, formulaText, seed]) => {
    const { generateSignals } = await import('/src/generator/generate.js');
    return Array.from(generateSignals({ axis, signals: [{ formula: formulaText, seed }] }).signals[0].values);
}, [axis, formulaText, seed]);
const sameBits = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: sample ${i} is ${actual[i]}, the formula gives ${expected[i]}`);
    }
};
const plotted = page => page.evaluate(() => [...window.app.plotManager.plots.values()]
    .map(plot => plot.traces.map(trace => trace.varName)).filter(names => names.length));
const watchLongTasks = page => page.evaluate(() => {
    window.__longTasks = [];
    window.__longTaskObserver?.disconnect();
    window.__longTaskObserver = new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.__longTasks.push(Math.round(entry.duration)); });
    window.__longTaskObserver.observe({ entryTypes: ['longtask'] });
});
const longestTask = page => page.evaluate(() => Math.max(0, ...window.__longTasks));

try {
    // ═══ Desktop ══════════════════════════════════════════════════════════
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));

    // ── The way in: beside Select File and Examples ──
    const welcome = page.locator('#welcome-create-btn');
    assert.equal(await welcome.isVisible(), true, 'the welcome screen offers Create data');
    assert.equal((await welcome.innerText()).trim(), 'Create data');
    const row = await page.locator('.welcome-actions').evaluate(node => [...node.children].filter(child => !child.hidden).map(child => child.id));
    assert.deepEqual(row.slice(0, 3), ['file-select-btn', 'welcome-examples-btn', 'welcome-create-btn'], 'beside Select File and Examples');
    await welcome.click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator(PAGE).getAttribute('role'), 'dialog');
    assert.equal(await page.locator('.create-data-title').innerText(), 'Create data');
    const box = await page.locator(PAGE).boundingBox();
    assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 1440, 900], 'one full page');
    // Escape and Back both leave, and nothing was created.
    await page.keyboard.press('Escape');
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.equal(await welcome.evaluate(node => node === document.activeElement), true, 'focus goes back to where the page was opened from');
    await welcome.click();
    await page.locator('.create-data-back').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), [], 'leaving creates nothing');
    await welcome.click();
    await page.waitForSelector(PAGE);

    // ── The gallery ──
    assert.equal(await page.locator('.create-data-card').count(), 11, 'one card per signal');
    assert.deepEqual(await page.locator('.create-data-group-title').allInnerTexts(), ['SIGNALS'].map(text => text), 'one group, Signals; no placeholder for what is not there yet');
    assert.equal(await page.locator('.create-data-card svg path.art-line').count(), 11, 'each card draws its waveform');
    assert.equal(await card(page, 'sine').getAttribute('aria-pressed'), 'true', 'it opens on the sine');
    assert.equal(await card(page, 'sine').evaluate(node => node === document.activeElement), true, 'with the focus on its card');
    assert.equal(await formula(page), 'sin(2*pi*50*time)', 'the controls write the formula');
    await previewSettled(page);
    assert.ok(await inked(page, '.create-data-plot-time') > 3000, 'the preview is drawn');
    assert.equal(await page.locator('.create-data-points').innerText(), '1,000 points');
    assert.equal(await page.locator('.create-data-more').evaluate(node => node.open), false, 'More options is closed');
    assert.equal(await page.locator('.create-data-footer button:visible').count(), 1, 'one action: Create');
    await shot(page, 'desktop-sine');

    // Arrow keys walk the cards; Enter picks.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.equal(await card(page, 'square').evaluate(node => node === document.activeElement), true, 'arrow keys move between cards');
    await page.keyboard.press('Enter');
    assert.equal(await card(page, 'square').getAttribute('aria-pressed'), 'true');
    assert.equal(await formula(page), '2 * step(0.5 - mod(50*time, 1)) - 1', 'another card, another formula');
    assert.deepEqual(await page.locator('.create-data-controls .create-data-control-label').allInnerTexts(), ['Amplitude', 'Frequency', 'Duty cycle', 'Add noise']);

    // ── A slider, with the keyboard: the number, the formula and the preview follow ──
    await previewSettled(page);
    const before = await page.evaluate(() => window.app._createData.run);
    const slider = control(page, 'frequency').locator('.create-data-slider');
    await slider.focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    const frequency = Number(await number(page, 'frequency').inputValue());
    assert.ok(frequency > 50 && frequency < 100, `the slider moved the frequency to ${frequency} Hz`);
    assert.equal(await formula(page), `2 * step(0.5 - mod(${frequency}*time, 1)) - 1`, 'and the formula with it');
    assert.match(await slider.getAttribute('aria-valuetext'), new RegExp(`^${frequency} Hz$`), 'the slider says its value in its unit');
    await previewSettled(page);
    assert.ok(await page.evaluate(() => window.app._createData.run) > before, 'the preview was computed again');
    // A number typed in the field, past what the slider covers.
    await number(page, 'amplitude').fill('12.5');
    assert.equal(await formula(page), `12.5 * (2 * step(0.5 - mod(${frequency}*time, 1)) - 1)`, 'a typed number writes the formula as it is typed');
    await previewSettled(page);
    assert.equal(await page.evaluate(() => window.app._createData.preview.stats.max), 12.5, 'and the preview is that signal');
    await number(page, 'amplitude').fill('abc');
    await number(page, 'amplitude').dispatchEvent('change');
    assert.equal(await number(page, 'amplitude').inputValue(), '12.5', 'what is not a number is put back');

    // ── A preset: one tap ──
    await page.locator('.create-data-chip', { hasText: '50 Hz, 25 % duty' }).click();
    assert.equal(await formula(page), '2 * step(0.25 - mod(50*time, 1)) - 1', 'a preset sets the controls');
    assert.equal(await number(page, 'duty').inputValue(), '25');
    assert.equal(await number(page, 'amplitude').inputValue(), '1');

    // ── The spectrum ──
    assert.equal(await page.locator('.create-data-plot-spectrum').isVisible(), false);
    await page.locator('.create-data-toggle', { hasText: 'Spectrum' }).click();
    await previewSettled(page);
    await page.waitForFunction(() => window.app._createData.preview?.spectrum);
    assert.equal(await page.locator('.create-data-plot-spectrum').isVisible(), true, 'the spectrum is beside the signal');
    const peak = await page.evaluate(() => {
        const { frequencies, amplitudes } = window.app._createData.preview.spectrum;
        let at = 1;
        for (let i = 1; i < amplitudes.length; i++) if (amplitudes[i] > amplitudes[at]) at = i;
        return frequencies[at];
    });
    assert.ok(Math.abs(peak - 50) < 2, `the square wave's first line is at ${peak} Hz`);
    await page.waitForTimeout(100);
    assert.ok(await inked(page, '.create-data-plot-spectrum') > 1500, 'and is drawn');
    await shot(page, 'desktop-square-spectrum');
    await page.locator('.create-data-toggle', { hasText: 'Zoom on the start' }).click();
    assert.equal(await page.evaluate(() => window.app._createData.zoomed), true);
    await page.locator('.create-data-toggle', { hasText: 'Zoom on the start' }).click();

    // ── The formula, by hand ──
    assert.equal(await page.locator('.create-data-realization').isVisible(), false, 'no noise, no "New realization"');
    await page.locator('.create-data-formula-input').fill('sin(2*pi*5*time) + 0.5*randn()');
    await previewSettled(page);
    assert.match(await status(page), /Edited by hand/, 'the page says the controls no longer apply');
    assert.equal(await control(page, 'frequency').locator('.create-data-slider').isDisabled(), true, 'and they step aside');
    assert.equal(await page.locator('.create-data-realization').isVisible(), true, 'a formula with noise offers a new realization');
    assert.ok(await page.evaluate(() => window.app._createData.preview.stats.max) > 1.2, 'the preview follows the typed formula');
    await shot(page, 'desktop-formula-edited');
    // A wrong formula: the engine's own words, and no Create.
    await page.locator('.create-data-formula-input').fill('sin(2*pi*5*tim)');
    assert.equal(await status(page), 'Unknown variable "tim".', 'the engine\'s error, under the line');
    assert.equal(await page.locator('.create-data-create').isDisabled(), true, 'a wrong formula cannot be created');
    await page.locator('.create-data-formula-input').fill('sin(2*pi*5*time');
    assert.match(await status(page), /Missing closing parenthesis/);
    await page.locator('.create-data-formula-input').fill('rand(1.5)');
    assert.match(await status(page), /seed of rand\(\) must be a whole number/);
    await page.locator('.create-data-formula-input').fill('log(-1 - time)');
    await page.waitForFunction(() => /no number/.test(document.querySelector('.create-data-formula-status').textContent));
    assert.equal(await page.locator('.create-data-create').isDisabled(), true, 'nor one that gives no number');
    await page.locator('.create-data-link', { hasText: 'Back to the controls' }).click();
    assert.equal(await formula(page), '2 * step(0.25 - mod(50*time, 1)) - 1', 'back to what the controls say');
    assert.equal(await control(page, 'frequency').locator('.create-data-slider').isDisabled(), false);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false);

    // ── Noise: a new realization, and the seed ──
    await card(page, 'sine').click();
    await page.locator('.create-data-chip', { hasText: '50 Hz + noise' }).click();
    assert.equal(await formula(page), 'sin(2*pi*50*time) + 0.2 * randn()');
    await previewSettled(page);
    const firstDraw = await page.evaluate(() => ({ seed: window.app._createData.seed, max: window.app._createData.preview.stats.max }));
    await page.locator('.create-data-realization').click();
    await previewSettled(page);
    const secondDraw = await page.evaluate(() => ({ seed: window.app._createData.seed, max: window.app._createData.preview.stats.max }));
    assert.notEqual(secondDraw.seed, firstDraw.seed, 'a new realization is a new seed');
    assert.notEqual(secondDraw.max, firstDraw.max, 'and another noise');
    await page.locator('.create-data-more-summary').click();
    assert.equal(await page.locator('.create-data-more input.create-data-text').nth(1).inputValue(), String(secondDraw.seed), 'More options shows the seed');
    await page.locator('.create-data-more input.create-data-text').nth(1).fill('42');
    await page.locator('.create-data-more input.create-data-text').nth(1).dispatchEvent('change');
    assert.equal(await page.evaluate(() => window.app._createData.seed), 42);
    await page.locator('.create-data-more input.create-data-text').nth(0).fill('x');
    assert.equal(await page.locator('.create-data-formula-name').innerText(), 'x =');
    assert.equal(await page.locator('.create-data-summary').innerText(), 'x · 1,000 points');
    await previewSettled(page);
    await shot(page, 'desktop-more-options');

    // ── Create ──
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1'], 'the dataset is in the Files list');
    assert.equal(await page.locator('.file-entry-name').innerText(), 'Generated 1', 'named so that it is clearly generated');
    assert.equal(await page.locator('.file-entry-generated').isVisible(), true, 'with its badge');
    const tooltip = await page.locator('.file-entry-generated').getAttribute('title');
    assert.match(tooltip, /1 s at 1000 Hz, 1,000 points/, 'which says its time axis');
    assert.match(tooltip, /x = sin\(2\*pi\*50\*time\) \+ 0\.2 \* randn\(\) {2}\(seed 42\)/, 'its signals, and their seeds');
    assert.equal(await page.locator('#drop-zone').evaluate(node => node.classList.contains('active')), false, 'the welcome screen is gone');
    await page.waitForFunction(() => document.querySelector('.layout-panel .js-plotly-plot')?.data?.some(trace => trace.x?.length > 1));
    assert.deepEqual(await plotted(page), [['x']], 'the signal is plotted');
    const AXIS = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
    const xValues = await signalValues(page, 'Generated 1', 'x');
    sameBits(xValues, await expectedValues(page, AXIS, 'sin(2*pi*50*time) + 0.2 * randn()', 42), 'x');
    // And against the formula written out here: a 50 Hz sine plus noise of σ 0.2.
    {
        const residual = xValues.map((value, i) => (value - Math.sin(2 * Math.PI * 50 * (i / 1000))) / 0.2);
        const mean = residual.reduce((sum, value) => sum + value, 0) / residual.length;
        const sigma = Math.sqrt(residual.reduce((sum, value) => sum + (value - mean) ** 2, 0) / residual.length);
        assert.ok(Math.abs(mean) < 0.12 && Math.abs(sigma - 1) < 0.1, `the noise has mean ${mean.toFixed(3)} and σ ${sigma.toFixed(3)}`);
    }
    // It is a formula variable: listed as one, editable.
    assert.match(await page.locator('#variables-tree, .variables-tree').first().innerText(), /x/);
    assert.equal(await page.evaluate(() => {
        const [id] = [...window.app.files.keys()];
        const entry = window.app.derivedByFile.get(id).get('x');
        return `${entry.formula}|${entry.seed}`;
    }), 'sin(2*pi*50*time) + 0.2 * randn()|42', 'kept with its formula and its seed');
    await shot(page, 'desktop-created');

    // ── A second signal in the same dataset, from the main menu ──
    await page.locator('#extra-menu-btn').click();
    await page.locator('#extra-menu [data-action="extraCreateData"]').click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator('.create-data-add').isVisible(), true, 'with a generated dataset on the same time axis, the page offers to add to it');
    assert.equal(await page.locator('.create-data-add').innerText(), 'Add to “Generated 1”');
    await card(page, 'noise').click();
    assert.equal(await formula(page), 'randn()');
    await page.locator('.create-data-segment', { hasText: 'Uniform' }).click();
    assert.equal(await formula(page), '2*rand() - 1', 'a choice is a control too');
    await page.locator('.create-data-segment', { hasText: 'Gaussian' }).click();
    assert.equal(await page.locator('.create-data-formula-name').innerText(), 'noise =');
    await previewSettled(page);
    const noiseSeed = await page.evaluate(() => window.app._createData.seed);
    await page.locator('.create-data-add').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1'], 'still one dataset');
    await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.length === 2));
    assert.deepEqual(await plotted(page), [['x', 'noise']], 'the two signals share a panel');
    sameBits(await signalValues(page, 'Generated 1', 'noise'), await expectedValues(page, AXIS, 'randn()', noiseSeed), 'noise');
    // The same name again would clash there: the page proposes the next one.
    await page.evaluate(() => window.app.openCreateData({ card: 'noise' }));
    assert.equal(await page.locator('.create-data-formula-name').innerText(), 'noise_2 =', 'a name the dataset does not hold yet');
    // Another time axis cannot join it: Create alone, and a second dataset.
    await setAxis(page, 'duration', 2);
    assert.equal(await page.locator('.create-data-points').innerText(), '2,000 points', 'the points follow the duration');
    assert.equal(await page.locator('.create-data-add').isVisible(), false, 'another time axis, another dataset');
    assert.equal(await page.locator('.create-data-formula-name').innerText(), 'noise =');
    await card(page, 'chirp').click();
    assert.equal(await formula(page), 'sin(2*pi*(5*time + 23.75*time^2))', 'the chirp sweeps over the new duration');
    await previewSettled(page);
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    assert.deepEqual(await files(page), ['Generated 1', 'Generated 2']);
    await page.waitForFunction(() => [...window.app.plotManager.plots.values()].filter(plot => plot.traces.length).length === 2);
    assert.deepEqual(await plotted(page), [['x', 'noise'], ['chirp']], 'drawn in a panel of its own');

    // A frequency above half the sample rate is said, not hidden.
    await page.evaluate(() => window.app.openCreateData({ card: 'sine' }));
    await number(page, 'frequency').fill('1500');
    assert.match(await page.locator('.create-data-notice').innerText(), /1500 Hz is above half the sample rate \(500 Hz\)/);
    await page.keyboard.press('Escape');

    // ── A saved view: no file, the same data ──
    const snapshot = await page.evaluate(() => {
        const all = {};
        for (const [id, entry] of window.app.files) {
            const variables = window.app.plotManager.files.get(id).data.variables;
            all[entry.name] = Object.fromEntries(Object.entries(variables).map(([name, variable]) => [name, Array.from(variable.data)]));
        }
        return all;
    });
    // What Save view and Save project hand to the browser, read in the page
    // (a real download reads as a navigation in the log of this run).
    const saved = (method) => page.evaluate(async (method) => {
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
    assert.deepEqual(view.files.map(meta => meta.generated?.axis), [
        { kind: 'seconds', start: 0, duration: 1, rate: 1000 },
        { kind: 'seconds', start: 0, duration: 2, rate: 1000 },
    ], 'the view holds each dataset\'s recipe');
    assert.deepEqual(view.files[0].derived, [
        { name: 'x', formula: 'sin(2*pi*50*time) + 0.2 * randn()', seed: 42 },
        { name: 'noise', formula: 'randn()', seed: noiseSeed },
    ], 'and each signal\'s formula and seed');
    assert.ok(viewText.length < 20000, `and no values (${viewText.length} characters)`);
    const projectBytes = Buffer.from(await saved('saveProjectSession'), 'base64');
    assert.ok(projectBytes.length < 20000, `a project keeps the recipe too (${projectBytes.length} bytes)`);

    const restoredMatches = async (target, label) => {
        const restored = await target.evaluate(() => {
            const all = {};
            for (const [id, entry] of window.app.files) {
                const variables = window.app.plotManager.files.get(id).data.variables;
                all[entry.name] = Object.fromEntries(Object.entries(variables).map(([name, variable]) => [name, Array.from(variable.data)]));
            }
            return all;
        });
        assert.deepEqual(Object.keys(restored), Object.keys(snapshot), `${label}: the datasets`);
        for (const [fileName, variables] of Object.entries(snapshot)) {
            assert.deepEqual(Object.keys(restored[fileName]), Object.keys(variables), `${label}: the signals of ${fileName}`);
            for (const [name, values] of Object.entries(variables)) sameBits(restored[fileName][name], values, `${label}: ${fileName}, ${name}`);
        }
    };
    for (const [label, name, payload, type] of [
        ['a view', 'view.json', viewText, 'application/json'],
        ['a project', 'project.zip', projectBytes.toString('base64'), 'application/zip'],
    ]) {
        const fresh = await context.newPage();
        const freshErrors = [];
        fresh.on('pageerror', e => freshErrors.push(e.message));
        await fresh.goto(baseUrl);
        await fresh.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        const loaded = fresh.evaluate(async ([name, payload, type]) => {
            const bytes = type === 'application/zip' ? Uint8Array.from(atob(payload), c => c.charCodeAt(0)) : payload;
            await window.app.loadSessionOrProjectFile(new File([bytes], name, { type }));
        }, [name, payload, type]);
        // The app says the view was applied; its dialog is closed like a user would.
        await fresh.locator('.modal-overlay .modal-btn, .modal-overlay button').first().click();
        await loaded;
        await fresh.waitForFunction(() => window.app.files.size === 2);
        await restoredMatches(fresh, label);
        assert.deepEqual(await plotted(fresh), [['x', 'noise'], ['chirp']], `${label}: the panels come back with their signals`);
        assert.equal(await fresh.locator('.file-entry-generated').count(), 2, `${label}: listed as generated`);
        assert.deepEqual(freshErrors, [], `${label}: no page error`);
        await fresh.close();
    }
    // Reload from the top bar: the same data again.
    await page.locator('.file-entry-name', { hasText: 'Generated 1' }).click();
    await page.locator('#reload-file').click();
    await page.waitForTimeout(300);
    await restoredMatches(page, 'reload');

    // ── A long signal: off the main thread ──
    await page.evaluate(() => window.app.openCreateData({ card: 'tones' }));
    await setAxis(page, 'duration', 1000);
    assert.equal(await page.locator('.create-data-points').innerText(), '1,000,000 points');
    await previewSettled(page);
    await watchLongTasks(page);
    const toneSlider = control(page, 'f2').locator('.create-data-slider');
    await toneSlider.focus();
    for (let i = 0; i < 10; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(40); }
    await previewSettled(page);
    assert.ok(await longestTask(page) <= 250, `moving a slider of a million-point signal held the page for ${await longestTask(page)} ms`);
    // Past the soft limit the page says so and still creates; past the hard one it refuses.
    await setAxis(page, 'duration', 4000);
    assert.match(await page.locator('.create-data-points-warning').innerText(), /A long signal/);
    assert.equal(await page.locator('.create-data-create').isDisabled(), false);
    await setAxis(page, 'duration', 20000);
    assert.match(await page.locator('.create-data-points-warning').innerText(), /Too long: the limit is 10,000,000 points/);
    assert.equal(await page.locator('.create-data-create').isDisabled(), true, 'past the limit, no Create');
    await setAxis(page, 'duration', 1000);
    await previewSettled(page);
    await watchLongTasks(page);
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached', timeout: 60000 });
    assert.equal(await page.evaluate(() => {
        const id = [...window.app.files].find(([, entry]) => entry.name === 'Generated 3')[0];
        return window.app.plotManager.files.get(id).data.variables.tones.data.length;
    }), 1000000, 'a million points, created');
    await page.waitForTimeout(500);
    assert.ok(await longestTask(page) <= 250, `creating a million points held the page for ${await longestTask(page)} ms`);
    assert.deepEqual(errors, [], 'no page error on the desktop');
    await context.close();

    // ═══ Phone layout ═════════════════════════════════════════════════════
    for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
        const phoneContext = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: shots ? 2 : 1 });
        const phone = await phoneContext.newPage();
        const phoneErrors = [];
        phone.on('pageerror', e => phoneErrors.push(e.message));
        await phone.goto(baseUrl);
        await phone.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel') && document.documentElement.classList.contains('compact'));
        const tag = `${viewport.width}x${viewport.height}`;

        // The phone's own way in, under Select File and Try an example.
        const entry = phone.locator('.compact-create-data');
        assert.equal(await entry.isVisible(), true, `${tag}: the phone's welcome screen offers Create data`);
        assert.equal(await phone.locator('#welcome-create-btn').isVisible(), false, `${tag}: once`);
        await shot(phone, `phone-${tag}-welcome`);
        await entry.tap();
        await phone.waitForSelector(`${PAGE}.is-stacked`);
        await previewSettled(phone);
        await shot(phone, `phone-${tag}-gallery`);

        // Stacked: nothing wider than the screen, the cards in a row that scrolls.
        const layout = await phone.evaluate(() => {
            const root = document.querySelector('.create-data-page');
            const body = root.querySelector('.create-data-body');
            const cards = root.querySelector('.create-data-cards');
            const create = root.querySelector('.create-data-create').getBoundingClientRect();
            const wide = [];
            for (const node of root.querySelectorAll('*')) {
                const rect = node.getBoundingClientRect();
                if (!rect.width || node.closest('svg') || node.closest('.create-data-cards') || node.closest('.create-data-presets')) continue;
                if (rect.right > window.innerWidth + 1 || rect.left < -1) wide.push(node.className);
            }
            const small = [];
            for (const node of root.querySelectorAll('button:not([hidden]), input.create-data-slider, input.create-data-number, input.create-data-text, summary')) {
                const rect = node.getBoundingClientRect();
                if (rect.width && rect.height < 44) small.push(`${node.className} ${Math.round(rect.height)}px`);
            }
            return {
                sideways: body.scrollWidth - body.clientWidth,
                cardsScroll: cards.scrollWidth > cards.clientWidth,
                createBottom: Math.round(create.bottom), createWidth: Math.round(create.width),
                wide: [...new Set(wide)], small: [...new Set(small)],
            };
        });
        assert.ok(layout.sideways <= 1, `${tag}: the page does not scroll sideways`);
        assert.deepEqual(layout.wide, [], `${tag}: nothing is wider than the screen`);
        assert.deepEqual(layout.small, [], `${tag}: every control is at least 44 px tall`);
        assert.equal(layout.cardsScroll, true, `${tag}: the cards are a row that scrolls sideways`);
        assert.ok(layout.createBottom <= viewport.height && layout.createWidth > viewport.width * 0.8, `${tag}: Create is fixed at the bottom, full width`);

        // A card further along the row, a preset, a slider.
        await card(phone, 'chirp').scrollIntoViewIfNeeded();
        await card(phone, 'chirp').tap();
        assert.equal(await formula(phone), 'sin(2*pi*(5*time + 47.5*time^2))', `${tag}: a card tapped`);
        await phone.locator('.create-data-chip', { hasText: '100 → 5 Hz' }).tap();
        assert.equal(await formula(phone), 'sin(2*pi*(100*time - 47.5*time^2))', `${tag}: a preset tapped`);
        const phoneSlider = control(phone, 'f1').locator('.create-data-slider');
        await phoneSlider.scrollIntoViewIfNeeded();
        // The preview stays in sight while the page scrolls under it.
        const previewTop = await phone.locator('.create-data-preview').evaluate(node => Math.round(node.getBoundingClientRect().top));
        const headerBottom = await phone.locator('.create-data-header').evaluate(node => Math.round(node.getBoundingClientRect().bottom));
        await phone.locator('.create-data-body').evaluate(node => node.scrollTo(0, 400));
        await phone.waitForTimeout(100);
        assert.equal(await phone.locator('.create-data-preview').evaluate(node => Math.round(node.getBoundingClientRect().top)), headerBottom,
            `${tag}: the preview stays under the header while the controls scroll (it was at ${previewTop})`);
        // A finger on the slider's track: a tap two thirds along.
        const track = await phoneSlider.boundingBox();
        await phone.touchscreen.tap(track.x + track.width * 0.66, track.y + track.height / 2);
        const endFrequency = Number(await number(phone, 'f1').inputValue());
        assert.ok(endFrequency > 5 && endFrequency < 2000, `${tag}: the slider follows the finger (${endFrequency} Hz)`);
        assert.match(await formula(phone), /^sin\(2\*pi\*\(100\*time [-+] [\d.]+\*time\^2\)\)$/, `${tag}: and the formula with it`);
        await previewSettled(phone);
        await shot(phone, `phone-${tag}-controls`);
        // The spectrum goes under the signal.
        await phone.locator('.create-data-toggle', { hasText: 'Spectrum' }).tap();
        await previewSettled(phone);
        const stacked = await phone.evaluate(() => {
            const a = document.querySelector('.create-data-plot-time').getBoundingClientRect();
            const b = document.querySelector('.create-data-plot-spectrum').getBoundingClientRect();
            return b.top >= a.bottom - 1 && Math.abs(a.width - b.width) < 2;
        });
        assert.equal(stacked, true, `${tag}: the spectrum is under the signal`);
        await shot(phone, `phone-${tag}-spectrum`);
        await phone.locator('.create-data-toggle', { hasText: 'Spectrum' }).tap();
        // The formula, typed.
        await phone.locator('.create-data-formula-input').scrollIntoViewIfNeeded();
        await phone.locator('.create-data-formula-input').fill('sin(2*pi*3*time) + 0.1*randn()');
        await previewSettled(phone);
        const phoneSeed = await phone.evaluate(() => window.app._createData.seed);
        await phone.locator('.create-data-create').tap();
        await phone.waitForSelector(PAGE, { state: 'detached' });
        assert.deepEqual(await files(phone), ['Generated 1'], `${tag}: created`);
        await phone.waitForFunction(() => document.querySelector('.layout-panel .js-plotly-plot')?.data?.some(trace => trace.x?.length > 1));
        assert.deepEqual(await plotted(phone), [['chirp']], `${tag}: and plotted in the panel on screen`);
        sameBits(await signalValues(phone, 'Generated 1', 'chirp'),
            await expectedValues(phone, { kind: 'seconds', start: 0, duration: 1, rate: 1000 }, 'sin(2*pi*3*time) + 0.1*randn()', phoneSeed), `${tag}: chirp`);
        assert.equal(await phone.locator('.layout-panel .js-plotly-plot').first().isVisible(), true, `${tag}: the plot is in sight`);
        await shot(phone, `phone-${tag}-created`);

        // A second signal, from the More sheet.
        await phone.locator('.compact-nav-btn').nth(3).tap();
        const menuRow = phone.locator('.compact-sheet .compact-menu-list button', { hasText: 'Create data' });
        await menuRow.scrollIntoViewIfNeeded();
        await menuRow.tap();
        await phone.waitForSelector(PAGE);
        assert.equal(await phone.locator('.create-data-add').isVisible(), true, `${tag}: the page offers to add to the dataset`);
        const actions = await phone.evaluate(() => [...document.querySelectorAll('.create-data-actions button')].map((node) => {
            const rect = node.getBoundingClientRect();
            return { bottom: Math.round(rect.bottom), right: Math.round(rect.right), left: Math.round(rect.left) };
        }));
        assert.ok(actions.every(a => a.bottom <= viewport.height && a.left >= 0 && a.right <= viewport.width), `${tag}: both actions fit at the bottom`);
        await card(phone, 'walk').scrollIntoViewIfNeeded();
        await card(phone, 'walk').tap();
        await previewSettled(phone);
        await phone.locator('.create-data-add').tap();
        await phone.waitForSelector(PAGE, { state: 'detached' });
        assert.deepEqual(await files(phone), ['Generated 1'], `${tag}: one dataset`);
        await phone.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.length === 2));
        assert.deepEqual(await plotted(phone), [['chirp', 'walk']], `${tag}: two signals`);
        assert.deepEqual(phoneErrors, [], `${tag}: no page error`);
        await phoneContext.close();
    }

    // ═══ A tablet: touch, wide ════════════════════════════════════════════
    {
        const tabletContext = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, deviceScaleFactor: shots ? 2 : 1 });
        const tablet = await tabletContext.newPage();
        await tablet.goto(baseUrl);
        await tablet.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
        await tablet.evaluate(() => window.app.openCreateData({ card: 'triangle' }));
        await previewSettled(tablet);
        const sideBySide = await tablet.evaluate(() => {
            const gallery = document.querySelector('.create-data-gallery').getBoundingClientRect();
            const main = document.querySelector('.create-data-main').getBoundingClientRect();
            return { beside: main.left >= gallery.right - 1, sideways: document.querySelector('.create-data-main').scrollWidth - document.querySelector('.create-data-main').clientWidth };
        });
        assert.equal(sideBySide.beside, true, 'on a tablet the gallery sits beside the preview');
        assert.ok(sideBySide.sideways <= 1, 'and nothing scrolls sideways');
        await shot(tablet, 'tablet-triangle');
        await tabletContext.close();
    }
    console.log('create data: the page, the dataset, the saved view and the phone layout all check out');
} finally {
    await browser.close();
    await server.close();
}
