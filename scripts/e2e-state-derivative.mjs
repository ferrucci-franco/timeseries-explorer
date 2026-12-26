// The derivative of the state in the state animation, in the real app: a file
// that does not name it (a simulator's CSV, as Bloquitos writes it) gets its
// arrow of dx/dt all the same, and the user chooses where each component
// comes from.
//
//   - A file in memory: the signal that IS the derivative is found (v for x,
//     "auto"), the one nothing matches is computed; the bar never says "not
//     found"; the arrow reads those values; the menu of a derivative puts none,
//     the computed one or another signal (with its filter) there, closes on
//     Escape and on a press outside; a saved view brings the choices back; 3D;
//     a file that names der(x) keeps it; a derivative's signal deleted leaves
//     the animation with another derivative.
//   - On a phone: the buttons and their menu, inside the screen.
//   - The same file in memory-saving mode: the same signal is found, by SQL
//     over every row; the computed derivative at each instant shown is the
//     file's (the value an in-memory file has there), not the overview's
//     slope; the computing pill shows while the file is read, Cancel stops the
//     read and leaves the derivative as it was, and choosing it again reads it.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:state-derivative`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

// A mass, a spring and a damper for two values of k, as a sweep is exported.
function simulate(rows, dt) {
    const out = { t: [], x: [], v: [], F: [], x2: [], v2: [] };
    const state = [[0.05, 0], [0.05, 0]];
    const K = [10, 40];
    for (let i = 0; i < rows; i++) {
        const t = i * dt;
        const F = t < 1 ? 0 : 1;
        out.t.push(t); out.F.push(F);
        out.x.push(state[0][0]); out.v.push(state[0][1]);
        out.x2.push(state[1][0]); out.v2.push(state[1][1]);
        for (let j = 0; j < 2; j++) {
            for (let s = 0; s < 20; s++) {
                const a = F - 0.4 * state[j][1] - K[j] * state[j][0];
                state[j][1] += a * dt / 20;
                state[j][0] += state[j][1] * dt / 20;
            }
        }
    }
    return out;
}
const X = 'k = 10 N/m.x';
const V = 'k = 10 N/m.v';
const FORCE = 'k = 10 N/m.F';
const V2 = 'k = 40 N/m.v';
const HEADER = 't [s],k = 10 N/m.x [m],k = 10 N/m.v [m/s],k = 10 N/m.F [N],k = 40 N/m.x [m],k = 40 N/m.v [m/s]';
const text = value => String(Number(value.toPrecision(12)));
function csvOf(sim, name, decimals) {
    const lines = [HEADER];
    for (let i = 0; i < sim.t.length; i++) {
        lines.push([sim.t[i].toFixed(decimals), text(sim.x[i]), text(sim.v[i]), text(sim.F[i]), text(sim.x2[i]), text(sim.v2[i])].join(','));
    }
    return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}
const small = simulate(2001, 0.005);
const smallFile = csvOf(small, 'Masse_ressort_amortisseur_k.csv', 3);
// What the file holds, as the app reads it back.
const parsed = (sim, decimals) => ({
    t: sim.t.map(value => Number(value.toFixed(decimals))),
    x: sim.x.map(value => Number(text(value))),
    v: sim.v.map(value => Number(text(value))),
});
const centered = (values, times, i) => {
    const a = Math.max(0, i - 1);
    const b = Math.min(values.length - 1, i + 1);
    return (values[b] - values[a]) / (times[b] - times[a]);
};
const modelicaLines = ['time,x,y,der(x),der(y)'];
for (let i = 0; i <= 600; i++) {
    const t = i * 0.01;
    modelicaLines.push([t.toFixed(2), Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t)].map(v => (typeof v === 'number' ? +v.toFixed(8) : v)).join(','));
}
const modelicaFile = { name: 'named.csv', mimeType: 'text/csv', buffer: Buffer.from(modelicaLines.join('\n') + '\n') };

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;

// What the page offers the checks below.
async function open(context, { lazy = false } = {}) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    if (lazy) await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    return { page, errors };
}
const loadFile = async (page, file, { lazy = false } = {}) => {
    const before = await page.evaluate(() => window.app.plotManager.files.size);
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(({ before, lazy }) => {
        const files = [...window.app.plotManager.files.values()];
        return files.length > before && files.at(-1)?.data && (!lazy || files.at(-1).data._duckdb);
    }, { before, lazy }, { timeout: 180000 });
    return page.evaluate(() => [...window.app.plotManager.files.keys()].at(-1));
};
// The first panel as a state animation of `names`, set up as an assistant
// (and so a user) sets it up: the plot type, then its state variables.
const animate = async (page, names, dim = 2, fileId = null) => {
    const answer = await page.evaluate(async ({ names, dim, fileId }) => {
        const pm = window.app.plotManager;
        const key = [...pm.plots.keys()][0];
        pm._clearPanel(key);
        const call = (name, args) => window.app._aiRunner().call(name, args, { client: 'Test', connection: 'c1' });
        const plot = (await call('get_state', {})).result.plots[0].id;
        const file = fileId || [...pm.files.keys()][0];
        const type = await call('set_plot_type', { plot, type: `state-anim-${dim}` });
        const added = await call('add_signal', { plot, signals: names.map(name => ({ file, name })) });
        return { type, added };
    }, { names, dim, fileId });
    assert.ok(answer.added.ok, `the state variables are set: ${JSON.stringify(answer)}`);
    return answer.added.result;
};
const settled = page => page.waitForFunction(() => {
    const pm = window.app.plotManager;
    const plot = [...pm.plots.values()][0];
    if (!plot?.div?.data || !plot.stateSlots?.x?.length) return false;
    if (plot._stateDerivativeWork > 0) return false;
    if (pm._stateTrajectoryReading(plot)) return false;
    return !plot.stateSlots.x.some(name => pm._stateDerivativeFound(plot.stateSlots.fileId, name)?.status === 'pending');
}, null, { timeout: 60000 });
// Which rows the animation plays, as the bar and an assistant read it.
const played = page => page.evaluate(async () => {
    const pm = window.app.plotManager;
    const plot = [...pm.plots.values()][0];
    const note = document.querySelector('.state-anim-slots .sa-slot-row-rows');
    return {
        info: pm._stateAnimationRows(plot),
        note: note ? { text: note.textContent, rows: note.dataset.rows, why: note.dataset.why || '', button: !!note.querySelector('.sa-rows-read') } : null,
        times: Array.from(pm._stateTimes(plot)),
        x: Array.from(pm._stateSeries(plot, plot.stateSlots.x[0])),
        scrubberMax: Number(document.querySelector('.sa-scrubber').max),
        drawn: plot.div.data[0].x.length,
    };
});
const ai = (page, name, args = {}) => page.evaluate(async ({ name, args }) => {
    const call = (n, a) => window.app._aiRunner().call(n, a, { client: 'Test', connection: 'c1' });
    const plot = (await call('get_state', {})).result.plots[0];
    const answer = name === 'get_state' ? { ok: true, result: plot } : await call(name, { plot: plot.id, ...args });
    return answer.ok ? answer.result : { error: answer.error };
}, { name, args });
const bar = page => page.evaluate(() => {
    const plot = [...window.app.plotManager.plots.values()][0];
    return {
        text: document.querySelector('.state-anim-slots')?.textContent || '',
        chips: [...document.querySelectorAll('.sa-der-chip')].map(chip => ({
            name: chip.querySelector('.sa-der-name').textContent,
            tag: chip.querySelector('.sa-der-tag')?.textContent || '',
            source: chip.dataset.source,
        })),
        dx: plot.stateSlots.dx,
        sources: plot.stateSlots.dxSource,
        choices: plot.stateSlots.dxChoice || null,
    };
});
// The arrow of dx/dt as drawn: a 2D annotation, or the 3D trace.
const arrow = page => page.evaluate(() => {
    const plot = [...window.app.plotManager.plots.values()][0];
    const div = plot.div;
    if ((plot.stateAnimDim || 2) === 3) {
        const trace = div.data[plot._arrowDxIdx];
        return !!trace && trace.visible !== false && (trace.x || []).length === 2;
    }
    return (div.layout.annotations || []).some(a => a.arrowcolor === '#9c27b0');
});
const derivativeAt = (page, frame) => page.evaluate((frame) => {
    const pm = window.app.plotManager;
    const plot = [...pm.plots.values()][0];
    pm._stopAnim(plot);
    pm._stateAnimUpdateFrame(plot, frame);
    const dim = plot.stateAnimDim || 2;
    const times = pm._stateTimes(plot);
    return { time: Number(times[frame]), d: pm._stateDerivativeAt(plot, frame, dim), frames: times.length };
}, frame);
const pickFromMenu = async (page, slot, pick) => {
    await page.locator('.sa-der-chip').nth(slot).click();
    await page.waitForSelector('.sa-der-menu');
    await page.locator(`.sa-der-menu [data-pick="${pick}"]`).click();
};
const near = (got, want, tolerance, message) => assert.ok(Math.abs(got - want) <= tolerance * Math.max(1, Math.abs(want)), `${message}: ${got}, expected ${want}`);

try {
    // ═══ A file in memory ═══════════════════════════════════════════════════
    {
        const { page, errors } = await open(await browser.newContext({ viewport: { width: 1300, height: 850 } }));
        await loadFile(page, smallFile);
        await animate(page, [X, V]);
        await settled(page);
        let state = await bar(page);
        assert.doesNotMatch(state.text, /not found/i, 'the bar never says "not found"');
        assert.deepEqual(state.chips, [
            { name: V, tag: 'auto', source: 'match' },
            { name: `d(${V})/dt`, tag: 'computed', source: 'calc' },
        ], 'v is found as the derivative of x; the derivative of v is computed');
        assert.deepEqual(state.dx, [V, null]);
        assert.equal(await arrow(page), true, 'the arrow of dx/dt is drawn');
        // The arrow reads v and the centered derivative of v.
        const file = parsed(small, 3);
        for (const frame of [0, 1, 400, 1999, 2000]) {
            const got = await derivativeAt(page, frame);
            near(got.d[0], file.v[frame], 1e-12, `dx₁/dt at frame ${frame} is v`);
            near(got.d[1], centered(file.v, file.t, frame), 1e-9, `dx₂/dt at frame ${frame} is the derivative of v`);
        }

        // ── The menu ──
        await page.locator('.sa-der-chip').nth(0).click();
        await page.waitForSelector('.sa-der-menu');
        const menu = await page.evaluate(() => {
            const menu = document.querySelector('.sa-der-menu');
            const rect = menu.getBoundingClientRect();
            const chip = document.querySelectorAll('.sa-der-chip')[0].getBoundingClientRect();
            return {
                title: menu.querySelector('.sa-der-menu-title').textContent,
                items: [...menu.querySelectorAll('.sa-der-item')].map(item => ({
                    pick: item.dataset.pick, label: item.querySelector('.sa-der-item-label').textContent,
                    note: item.querySelector('.sa-der-item-note')?.textContent || '', checked: item.getAttribute('aria-checked'),
                })),
                below: rect.top >= chip.bottom,
                inside: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
                expanded: document.querySelectorAll('.sa-der-chip')[0].getAttribute('aria-expanded'),
            };
        });
        assert.equal(menu.title, `Derivative of ${X}`);
        assert.deepEqual(menu.items.map(item => [item.pick, item.label, item.checked]), [
            ['auto', V, 'true'],
            ['computed', `d(${X})/dt`, 'false'],
            ['none', 'None', 'false'],
            ['other', 'Another signal…', null],
        ]);
        assert.match(menu.items[0].note, /matches d\(k = 10 N\/m\.x\)\/dt/);
        assert.ok(menu.below && menu.inside, 'the menu opens under its button, inside the window');
        assert.equal(menu.expanded, 'true');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.sa-der-menu').count(), 0, 'Escape closes the menu');
        await page.locator('.sa-der-chip').nth(0).click();
        await page.waitForSelector('.sa-der-menu');
        await page.mouse.click(700, 600);
        assert.equal(await page.locator('.sa-der-menu').count(), 0, 'a press outside closes it');
        assert.deepEqual((await bar(page)).dx, [V, null], 'and nothing changed');

        // None: no arrow. Computed: the arrow again, from the derivative of x.
        await pickFromMenu(page, 0, 'none');
        state = await bar(page);
        assert.deepEqual(state.chips[0], { name: '—', tag: 'none', source: 'none' });
        assert.deepEqual(state.choices, { [X]: { source: 'none' } });
        assert.equal(await arrow(page), false, 'no derivative for a component: no arrow');
        await pickFromMenu(page, 0, 'computed');
        state = await bar(page);
        assert.deepEqual(state.chips[0], { name: `d(${X})/dt`, tag: 'computed', source: 'computed' });
        assert.equal(await arrow(page), true);
        near((await derivativeAt(page, 400)).d[0], centered(file.x, file.t, 400), 1e-9, 'the computed derivative of x');

        // Another signal, through the filter.
        await page.locator('.sa-der-chip').nth(1).click();
        await page.locator('.sa-der-menu [data-pick="other"]').click();
        assert.deepEqual(await page.locator('.sa-der-signal').allTextContents(), [X, FORCE, 'k = 40 N/m.x', V2], 'every other signal of numbers of the file');
        await page.locator('.sa-der-filter').fill('40 n/m.V');
        assert.deepEqual(await page.locator('.sa-der-signal').allTextContents(), [V2], 'the filter narrows the list');
        await page.locator('.sa-der-filter').fill('zzz');
        assert.equal(await page.locator('.sa-der-menu .sa-der-list .sa-der-menu-note').textContent(), 'No signal matches');
        await page.locator('.sa-der-filter').fill('40 n/m.V');
        await page.locator('.sa-der-signal').first().click();
        state = await bar(page);
        assert.deepEqual(state.chips[1], { name: V2, tag: '', source: 'signal' });
        assert.deepEqual(state.choices, { [X]: { source: 'computed' }, [V]: { source: 'signal', name: V2 } });
        near((await derivativeAt(page, 400)).d[1], Number(text(small.v2[400])), 1e-12, 'the arrow reads the chosen signal');
        // Its menu opens on the list, the signal marked.
        await page.locator('.sa-der-chip').nth(1).click();
        await page.waitForSelector('.sa-der-signal[aria-checked="true"]');
        assert.equal(await page.locator('.sa-der-signal[aria-checked="true"]').textContent(), V2);
        await page.keyboard.press('Escape');
        assert.equal(errors.length, 0, `no page error: ${errors.join(' | ')}`);

        // ── A saved view brings the choices back ──
        const viewJson = await page.evaluate(() => JSON.stringify(window.app._createSessionSnapshot({ includeData: false })));
        assert.deepEqual(JSON.parse(viewJson).plots[0].stateSlots.dxChoice, { [X]: { source: 'computed' }, [V]: { source: 'signal', name: V2 } });
        await pickFromMenu(page, 1, 'none');
        // (Loading a view with a state animation on screen: the settings a
        // view applies to every plot reach a chart that is still to be drawn.)
        const applying = page.evaluate(json => window.app.loadSessionOrProjectFile(new File([json], 'view.json')), viewJson);
        await page.waitForSelector('.modal-dialog-alert');
        await page.click('.modal-dialog-alert .modal-btn');
        assert.equal(await applying, true, 'the view loads');
        await page.waitForFunction(() => document.querySelectorAll('.sa-der-chip').length === 2
            && [...window.app.plotManager.plots.values()][0]?.div?.data, null, { timeout: 30000 });
        await settled(page);
        state = await bar(page);
        assert.deepEqual(state.chips, [
            { name: `d(${X})/dt`, tag: 'computed', source: 'computed' },
            { name: V2, tag: '', source: 'signal' },
        ], 'the view restores what was chosen');

        // Back to what the file gives: "auto" for both.
        await pickFromMenu(page, 0, 'auto');
        await page.locator('.sa-der-chip').nth(1).click();
        await page.locator('.sa-der-menu [data-pick="computed"]').click();
        state = await bar(page);
        assert.deepEqual(state.sources, ['match', 'calc']);
        assert.equal(state.choices, null, 'nothing is chosen any more');

        // ── 3D ──
        await animate(page, [X, V, FORCE], 3);
        await settled(page);
        await page.waitForFunction(() => [...window.app.plotManager.plots.values()][0]._arrowDxIdx !== undefined, null, { timeout: 30000 });
        state = await bar(page);
        assert.equal(state.chips.length, 3);
        assert.deepEqual(state.sources.slice(0, 1), ['match']);
        assert.deepEqual(state.sources.slice(1), ['calc', 'calc'], 'nothing is the derivative of v or of the force: computed');
        await derivativeAt(page, 300);
        assert.equal(await arrow(page), true, 'the 3D arrow of dx/dt is drawn');
        await pickFromMenu(page, 2, 'none');
        await derivativeAt(page, 300);
        assert.equal(await arrow(page), false, 'and not when a component has none');

        // ── A file that names its derivatives keeps them ──
        const named = await loadFile(page, modelicaFile);
        await animate(page, ['x', 'y'], 2, named);
        await settled(page);
        state = await bar(page);
        assert.deepEqual(state.chips, [
            { name: 'der(x)', tag: '', source: 'der' },
            { name: 'der(y)', tag: '', source: 'der' },
        ], 'der(x) is read by its name, as before');
        assert.equal(await arrow(page), true);
        assert.equal(errors.length, 0, `no page error: ${errors.join(' | ')}`);
        await page.context().close();
    }

    // ═══ On a phone ═════════════════════════════════════════════════════════
    {
        const { page, errors } = await open(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
        await loadFile(page, smallFile);
        await animate(page, [X, V]);
        await settled(page);
        assert.equal(await page.evaluate(() => document.documentElement.classList.contains('compact')), true, 'the phone layout');
        const chip = page.locator('.sa-der-chip').nth(1);
        await chip.scrollIntoViewIfNeeded();
        const size = await chip.boundingBox();
        assert.ok(size.height >= 30, `a button a finger can press (${size.height}px)`);
        await chip.tap();
        await page.waitForSelector('.sa-der-menu');
        const fits = await page.evaluate(() => {
            const rect = document.querySelector('.sa-der-menu').getBoundingClientRect();
            const item = document.querySelector('.sa-der-menu .sa-der-item').getBoundingClientRect();
            return { inside: rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight, item: item.height };
        });
        assert.ok(fits.inside, 'the menu is inside the screen');
        assert.ok(fits.item >= 44, 'its items are a finger high');
        await page.locator('.sa-der-menu [data-pick="none"]').tap();
        assert.equal((await bar(page)).chips[1].source, 'none');
        assert.equal(errors.length, 0, `no page error: ${errors.join(' | ')}`);
        await page.context().close();
    }

    // ═══ The same in memory-saving mode ═════════════════════════════════════
    {
        const big = simulate(60000, 0.0005);
        const bigFile = csvOf(big, 'lazy-msd.csv', 4);
        const file = parsed(big, 4);
        const rowOf = new Map(file.t.map((value, i) => [value, i]));
        const { page, errors } = await open(await browser.newContext({ viewport: { width: 1300, height: 850 } }), { lazy: true });
        await loadFile(page, bigFile, { lazy: true });
        // The notice that says the file is in memory-saving mode, read and closed.
        await page.waitForSelector('.dismissible-notice.show .dismissible-notice-close', { timeout: 10000 });
        await page.locator('.dismissible-notice.show .dismissible-notice-close').click();
        const overview = await page.evaluate(() => [...window.app.plotManager.files.values()][0].data.variables['k = 10 N/m.x'].data.length);
        assert.ok(overview < big.t.length / 2, `what is in memory is an overview (${overview} of ${big.t.length} rows)`);

        // Queries that carry a cancel signal hang, while __hang.on, until it
        // is aborted. The overview and the detail run.
        await page.evaluate(() => {
            const source = [...window.app.plotManager.files.values()][0].data._duckdb.source;
            window.__hang = { on: false, started: 0, aborted: 0 };
            // (_interactiveQuery, and the form of it a read that already holds
            // the connection uses.)
            for (const method of ['_interactiveQuery', '_interactiveQueryUnlocked']) {
                const query = source[method].bind(source);
                source[method] = (sql, options = {}) => {
                    if (!window.__hang.on || !options?.signal) return query(sql, options);
                    return new Promise((resolve, reject) => {
                        window.__hang.started++;
                        const fail = () => {
                            window.__hang.aborted++;
                            reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
                        };
                        if (options.signal.aborted) fail();
                        else options.signal.addEventListener('abort', fail, { once: true });
                    });
                };
            }
        });

        await animate(page, [X, V]);
        await settled(page);
        let state = await bar(page);
        assert.deepEqual(state.chips, [
            { name: V, tag: 'auto', source: 'match' },
            { name: `d(${V})/dt`, tag: 'computed', source: 'calc' },
        ], 'the same signal is found over every row of the file, and the other is computed');
        assert.equal(await arrow(page), true);
        // ── The rows it plays ──
        // Not the overview: every row of the file, read from it.
        let rows = await played(page);
        assert.deepEqual(rows.info, { source: 'file', frames: big.t.length, rows: big.t.length, step: 1, reading: false, why: null },
            'the animation plays every row of the file');
        assert.equal(rows.note, null, 'and the bar has nothing to add');
        assert.equal(rows.scrubberMax, big.t.length - 1, 'the scrubber runs over them');
        assert.ok(rows.drawn > 0 && rows.drawn <= 20000, `the full trajectory is drawn thinned (${rows.drawn} points)`);
        assert.deepEqual(rows.times, file.t, 'their instants are the file\'s');
        assert.deepEqual(rows.x, file.x, 'and the values of the state variable, bit for bit');
        let answer = await ai(page, 'set_animation', { speed: 1 });
        assert.deepEqual({ source: answer.rows.source, frames: answer.rows.frames, file_rows: answer.rows.file_rows, step: answer.rows.step },
            { source: 'file', frames: big.t.length, file_rows: big.t.length, step: 1 }, 'an assistant reads it');
        assert.match(answer.rows.note, /every row/);
        assert.deepEqual((await ai(page, 'get_state')).state_rows, { source: 'file', frames: big.t.length, file_rows: big.t.length, step: 1 });
        // At each instant shown, the derivative of the FILE's rows there.
        const frames = (await derivativeAt(page, 0)).frames;
        let checked = 0;
        for (const frame of [1, Math.floor(frames / 3), Math.floor(frames / 2), frames - 2]) {
            const got = await derivativeAt(page, frame);
            const row = rowOf.get(Number(got.time.toFixed(4)));
            assert.ok(row !== undefined, `the instant ${got.time} is a row of the file`);
            near(got.d[1], centered(file.v, file.t, row), 1e-7, `dx₂/dt at t = ${got.time} is the file's derivative of v`);
            checked++;
        }
        assert.equal(checked, 4);
        assert.equal(await page.locator('.analysis-computing-indicator.active').count(), 0, 'no pill once it is read');

        // ── More rows than the animation holds ──
        // (Its budget of frames is lowered: 60 000 rows no longer fit.) It
        // plays the first row, the last and one of every `step`, says so, and
        // stays on the instant it was showing.
        const before = await derivativeAt(page, 30000);
        await page.evaluate(() => {
            const pm = window.app.plotManager;
            const [key, plot] = [...pm.plots.entries()][0];
            pm._stateTrajectoryFrames = 5000;
            pm._ensureStateTrajectory(key, plot);
        });
        await settled(page);
        rows = await played(page);
        const step = rows.info.step;
        assert.ok(step > 1 && rows.info.source === 'file' && rows.info.rows === big.t.length, `one row of every ${step} is played`);
        assert.ok(rows.info.frames <= 5002 && rows.info.frames >= big.t.length / step, `${rows.info.frames} frames`);
        assert.equal(rows.times.length, rows.info.frames);
        assert.equal(rows.scrubberMax, rows.info.frames - 1);
        assert.equal(rows.note.rows, 'file');
        assert.equal(rows.note.text, `1 of every ${step} rows is played: ${rows.info.frames.toLocaleString('en-US')} of 60,000`, 'the bar says which rows are played');
        rows.times.forEach((time, i) => {
            const row = rowOf.get(Number(time.toFixed(4)));
            assert.ok(row !== undefined && (row % step === 0 || row === big.t.length - 1), `frame ${i} is a row of the file on the step (${time})`);
            if (i % 500 === 0) assert.equal(rows.x[i], file.x[row], 'with the file\'s value there');
        });
        const now = await page.evaluate(() => {
            const pm = window.app.plotManager;
            const plot = [...pm.plots.values()][0];
            return { frame: plot.animFrame, time: Number(pm._stateTimes(plot)[plot.animFrame]) };
        });
        assert.ok(now.time >= before.time && now.time - before.time <= step * 0.0005 + 1e-9, `it stayed on its instant (${before.time} → ${now.time})`);
        // The derivative of a row is the one of the FILE's rows next to it, not
        // of the rows kept.
        for (const frame of [1, Math.floor(rows.info.frames / 2), rows.info.frames - 2]) {
            const got = await derivativeAt(page, frame);
            const row = rowOf.get(Number(got.time.toFixed(4)));
            assert.equal(got.d[0], file.v[row], 'dx₁/dt is the signal\'s value on that row');
            near(got.d[1], centered(file.v, file.t, row), 1e-7, `dx₂/dt at t = ${got.time} is the file's derivative of v`);
        }
        assert.equal(await arrow(page), true);
        answer = await ai(page, 'set_animation', { speed: 1 });
        assert.equal(answer.rows.step, step);
        assert.match(answer.rows.note, new RegExp(`one of every ${step} `));

        // ── Cancel of the read of the rows ──
        // Another budget, with the file not answering: the pill, Cancel, the
        // overview with what it is, and a button that reads the file.
        await page.evaluate(() => {
            const pm = window.app.plotManager;
            const [key, plot] = [...pm.plots.entries()][0];
            window.__hang.on = true;
            pm._stateTrajectoryFrames = 7000;
            pm._ensureStateTrajectory(key, plot);
            pm._renderStateSlotBar(key, plot);
        });
        await page.waitForSelector('.analysis-computing-indicator.active', { timeout: 10000 });
        assert.match(await page.locator('.analysis-computing-indicator.active').textContent(), /Reading the trajectory from the file/);
        rows = await played(page);
        assert.equal(rows.info.source, 'overview');
        assert.equal(rows.info.why, 'reading');
        assert.equal(rows.note.text, `Overview: ${overview.toLocaleString('en-US')} rows — reading the file…`);
        await page.locator('.analysis-computing-indicator.active .analysis-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.analysis-computing-indicator.active'), null, { timeout: 10000 });
        let stopped = await page.evaluate(() => ({ ...window.__hang }));
        assert.ok(stopped.started >= 1 && stopped.aborted === stopped.started, 'Cancel stopped the read of the rows');
        await page.waitForSelector('.sa-rows-read', { timeout: 10000 });
        rows = await played(page);
        assert.deepEqual({ source: rows.info.source, why: rows.info.why, frames: rows.info.frames }, { source: 'overview', why: 'cancelled', frames: overview },
            'cancelled, the animation plays the overview');
        assert.equal(rows.note.text, `Overview: ${overview.toLocaleString('en-US')} rows are played Read the file`, 'and the bar says so, with a button');
        assert.equal(rows.scrubberMax, overview - 1);
        answer = await ai(page, 'set_animation', { speed: 1 });
        assert.equal(answer.rows.source, 'overview');
        assert.match(answer.rows.note, /cancelled.*read_file/);
        assert.equal(await page.evaluate(() => window.__hang.started), stopped.started, 'nothing reads the file again by itself');
        assert.equal(await arrow(page), false, 'the computed derivative is not read for the overview meanwhile');
        await page.evaluate(() => { window.__hang.on = false; });
        await page.locator('.sa-rows-read').click();
        await settled(page);
        rows = await played(page);
        assert.ok(rows.info.source === 'file' && rows.info.step > 1 && rows.info.step < step && rows.info.frames <= 7002, 'the button reads the file');
        assert.equal(rows.note.rows, 'file');
        assert.equal(await arrow(page), true);
        // Its own budget again: every row (a read already made is not made twice).
        await page.evaluate(() => {
            const pm = window.app.plotManager;
            const [key, plot] = [...pm.plots.entries()][0];
            window.__hang.started = 0;
            // (Playing: the animation goes on playing over the new rows.)
            pm._stateAnimTogglePlay(key);
            delete pm._stateTrajectoryFrames;
            pm._ensureStateTrajectory(key, plot);
        });
        await settled(page);
        await page.waitForTimeout(400);
        const playing = await page.evaluate(() => {
            const pm = window.app.plotManager;
            const plot = [...pm.plots.values()][0];
            const out = { playing: plot.animPlaying, frame: plot.animFrame, button: document.querySelector('.sa-play-btn').textContent };
            pm._stateAnimTogglePlay([...pm.plots.keys()][0]);
            return out;
        });
        assert.ok(playing.playing && playing.button === '⏸' && playing.frame > 0 && playing.frame < big.t.length, `it goes on playing (${JSON.stringify(playing)})`);
        rows = await played(page);
        assert.deepEqual({ source: rows.info.source, frames: rows.info.frames, step: rows.info.step }, { source: 'file', frames: big.t.length, step: 1 });
        assert.equal(rows.note, null);

        // ── Cancel ──
        // The derivative of x is asked for with the file not answering: the
        // pill shows, Cancel stops the read.
        // (What was read while the search ran is forgotten, as when the file
        // changes: the derivative has to be read again.)
        await page.evaluate(() => {
            window.__hang.on = true;
            window.__hang.started = 0;
            window.__hang.aborted = 0;
        });
        await pickFromMenu(page, 0, 'computed');
        await page.waitForSelector('.analysis-computing-indicator.active', { timeout: 10000 });
        assert.equal(await page.locator('.analysis-computing-indicator.active .analysis-cancel-btn').count(), 1, 'the pill has its Cancel button');
        assert.ok(await page.evaluate(() => window.__hang.started) >= 1, 'the file is being read');
        await page.locator('.analysis-computing-indicator.active .analysis-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.analysis-computing-indicator.active'), null, { timeout: 10000 });
        const hang = await page.evaluate(() => ({ ...window.__hang }));
        assert.equal(hang.aborted, hang.started, 'Cancel stopped every read');
        await page.waitForFunction(() => document.querySelector('.sa-der-chip .sa-der-tag')?.textContent === 'cancelled', null, { timeout: 10000 });
        state = await bar(page);
        assert.deepEqual(state.chips[0], { name: `d(${X})/dt`, tag: 'cancelled', source: 'computed' }, 'the bar says the read was cancelled');
        assert.equal(await arrow(page), false, 'and no arrow is drawn from a derivative that was not read');
        // Nothing starts it again by itself.
        const startedBefore = hang.started;
        await derivativeAt(page, 5);
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.__hang.started), startedBefore, 'a cancelled read is not started again until asked');
        assert.equal((await played(page)).info.source, 'file', 'the rows on screen stay');
        // Asked again, with the file answering: read. (As an assistant asks.)
        await page.evaluate(() => { window.__hang.on = false; });
        answer = await ai(page, 'set_animation', { read_file: true });
        assert.equal(answer.rows.source, 'file');
        await settled(page);
        await page.waitForFunction(() => {
            const pm = window.app.plotManager;
            const plot = [...pm.plots.values()][0];
            return !!pm._stateDerivativeAt(plot, 3, 2);
        }, null, { timeout: 30000 });
        state = await bar(page);
        assert.deepEqual(state.chips[0], { name: `d(${X})/dt`, tag: 'computed', source: 'computed' });
        const got = await derivativeAt(page, Math.floor(frames / 2));
        near(got.d[0], centered(file.x, file.t, rowOf.get(Number(got.time.toFixed(4)))), 1e-7, 'the computed derivative of x is the file\'s');
        assert.equal(await arrow(page), true);

        // The search itself. With the derivative of x chosen, nothing looks for
        // a signal; the menu does when it opens (here the file has "changed":
        // what was found is forgotten). Cancelled, the choice and its arrow stay.
        await page.evaluate(() => {
            window.app.plotManager._stateDerivativeSearches.clear();
            window.__hang.on = true;
            window.__hang.started = 0;
            window.__hang.aborted = 0;
        });
        await page.locator('.sa-der-chip').nth(0).click();
        await page.waitForSelector('.sa-der-menu .sa-der-menu-note');
        assert.equal(await page.locator('.sa-der-menu .sa-der-menu-note').first().textContent(), 'Looking for the derivative among the signals…');
        assert.equal(await page.locator('.sa-der-menu [data-pick="auto"]').count(), 0, 'nothing is offered as found yet');
        await page.waitForSelector('.analysis-computing-indicator.active', { timeout: 10000 });
        await page.locator('.analysis-computing-indicator.active .analysis-cancel-btn').click();
        await page.waitForFunction(() => !document.querySelector('.analysis-computing-indicator.active'), null, { timeout: 10000 });
        const searchHang = await page.evaluate(() => ({ ...window.__hang }));
        assert.ok(searchHang.started >= 1 && searchHang.aborted === searchHang.started, 'Cancel stopped the search');
        assert.deepEqual((await bar(page)).chips[0], { name: `d(${X})/dt`, tag: 'computed', source: 'computed' }, 'a cancelled search leaves the derivative as it was');
        assert.equal(await arrow(page), true, 'and its arrow');
        await page.keyboard.press('Escape');
        const startedAfterCancel = await page.evaluate(() => window.__hang.started);
        await derivativeAt(page, 7);
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.__hang.started), startedAfterCancel, 'a cancelled search is not started again by itself');
        await page.evaluate(() => { window.__hang.on = false; });
        // The menu offers to look again.
        assert.equal(await page.locator('.sa-der-menu').count(), 0);
        await page.locator('.sa-der-chip').nth(0).click();
        await page.waitForSelector('.sa-der-menu [data-pick="search"]');
        await page.locator('.sa-der-menu [data-pick="search"]').click();
        await settled(page);
        assert.deepEqual((await bar(page)).chips[0], { name: V, tag: 'auto', source: 'match' }, 'asked again, the signal is found');
        assert.equal(errors.length, 0, `no page error: ${errors.join(' | ')}`);
        await page.context().close();
    }

    console.log('State derivative e2e passed: found, computed, chosen, saved; phone; memory-saving mode: the file\'s rows, their step, Cancel.');
} finally {
    await browser.close();
    await server.close();
}
