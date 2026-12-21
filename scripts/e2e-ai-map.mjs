// The map of a gridded file (NetCDF), run by an AI assistant
// (src/ai/commands.js) in the real app, as a user who cannot click it would
// have it run:
//
//   - get_state marks the file "gridded", with its map open or not.
//   - set_map with the file alone reports; "open": false closes the map and
//     anything else opens it again. The variable, the level, the time step
//     (by number, by date, one stride), the stride and the speed, Play, the
//     palette, the colour scale (by hand, fitted, robust, following every
//     step), the zoom, the panel and the results list: each as its control
//     sets it, the control showing it after.
//   - The inspector pinned on a cell reads the file's value there, and
//     "copy_inspector" puts the reading on the clipboard.
//   - Extractions: a point at every level, a bilinear point, a region (mean,
//     min, max), another variable at a place: each a set of signals of the
//     file with the values of the file's formula. Series unchecked, the
//     checked ones plotted in a new tab.
//   - remove_map_places asks the user (No keeps them); export_map asks and
//     hands the map's picture and the series' CSV to the download.
//   - Refusals: a file that is not a map, a step past the end, a level the
//     file does not have, a stride the axis does not offer, an unknown place.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-map`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const CLIENT = 'Test Assistant';
const FIXTURE = resolve('test-files/netcdf/era5-like-new-cds.nc');
// The fixture's values (scripts/e2e-gridded-netcdf.mjs): level index 0 is
// 850 hPa, 1 is 500 hPa; t2m has no level and an offset of 5.
const field = (lat, lon, t, offset = 0, level = 0) => 280 + offset + 0.1 * lat + 0.01 * lon + t - 10 * level;
const steps = 4;
const series = f => Array.from({ length: steps }, (_, t) => f(t));

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();

const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label} (${a} vs ${b})`);
const nearAll = (a, b, tolerance, label) => {
    assert.equal(a.length, b.length, `${label}: length`);
    a.forEach((value, i) => near(value, b[i], tolerance, `${label}[${i}]`));
};

async function answerConfirm(page, { yes, expect }) {
    const dialog = await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const message = await dialog.evaluate(el => el.querySelector('.modal-message')?.textContent || '');
    if (expect) assert.match(message, expect);
    await (await dialog.$(yes ? '.modal-btn-confirm' : '.modal-btn-cancel')).click();
    await page.waitForFunction(el => !el.isConnected, dialog, { timeout: 5000 });
}

try {
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC', acceptDownloads: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    const call = (name, args) => {
        const running = page.evaluate(
            ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
            { name, args, client: CLIENT },
        );
        running.catch(() => {});
        return running;
    };
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer).slice(0, 1500)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer).slice(0, 1500)}`);
        return answer.error;
    };
    const values = names => page.evaluate(list => {
        const variables = [...window.app.plotManager.files.values()][0].data.variables;
        return list.map(name => (variables[name] ? Array.from(variables[name].data) : null));
    }, names);
    const dom = selector => page.evaluate(s => {
        const el = document.querySelector(`#gridded-view ${s}`);
        return el ? (el.value ?? el.textContent) : null;
    }, selector);

    // Nothing open: no map.
    await refused('set_map', {}, 'not_available');

    await page.setInputFiles('#file-input', FIXTURE);
    await page.waitForFunction(() => document.querySelector('#gridded-view:not([hidden]) .gridded-map .main-svg'), null, { timeout: 120000 });
    let state = await ok('get_state', {});
    const fileId = state.files[0].id;
    assert.deepEqual(state.files[0].gridded, { map_open: true, places: [] }, 'get_state marks the gridded file and its open map');

    // ─── The report ─────────────────────────────────────────────────────
    let map = await ok('set_map', {});
    assert.equal(map.file, fileId);
    assert.equal(map.open, true);
    assert.deepEqual(map.variables.map(v => v.name).sort(), ['t', 't2m']);
    assert.equal(map.variable, 't');
    assert.equal(map.level.value, '850');
    assert.equal(map.level.units, 'hPa');
    assert.deepEqual(map.level.of, ['850', '500']);
    assert.deepEqual([map.time.step, map.time.steps], [1, 4]);
    assert.match(map.time.label, /^2024-01-01 00:00/);
    assert.deepEqual(map.grid.lat, [-75, 75]);
    assert.deepEqual(map.grid.lon, [-135, 180], 'longitudes as the map draws them, around 0');
    assert.equal(map.zoom, 'whole');
    assert.deepEqual(map.places, []);
    assert.equal(map.extract_levels, 'map');

    // Closed, then opened by anything asked of it.
    map = await ok('set_map', { open: false });
    assert.equal(map.open, false);
    assert.equal(await page.isHidden('#gridded-view'), true, 'the map is closed');
    assert.equal((await ok('get_state', {})).files[0].gridded.map_open, false);
    await refused('set_map', { open: false, step: 2 }, 'invalid_arguments');
    map = await ok('set_map', { step: 3 });
    assert.equal(map.open, true);
    assert.equal(map.time.step, 3);
    assert.equal(await page.isVisible('#gridded-view'), true, 'opened again');
    assert.match(await dom('[data-role="time-label"]'), /\(3\/4\)/, 'the slider shows the step');

    // ─── Time ────────────────────────────────────────────────────────────
    map = await ok('set_map', { time: '2024-01-01T01:10' });
    assert.equal(map.time.step, 2, 'a date goes to the nearest step');
    map = await ok('set_map', { go: 'last' });
    assert.equal(map.time.step, 4);
    map = await ok('set_map', { go: 'prev' });
    assert.equal(map.time.step, 3);
    await refused('set_map', { step: 9 }, 'invalid_arguments');
    await refused('set_map', { step: 1, go: 'next' }, 'invalid_arguments');
    const strides = await refused('set_map', { stride: '1y' }, 'invalid_arguments');
    assert.ok(Array.isArray(strides.strides) && strides.strides.includes('step'), 'a stride the axis does not offer: the ones it does');
    map = await ok('set_map', { stride: 'step', speed: 8 });
    assert.deepEqual([map.stride, map.speed], ['step', 8]);
    assert.equal(await dom('[data-role="speed"]'), '8');
    map = await ok('set_map', { play: true });
    assert.equal(map.playing, true, 'Play');
    map = await ok('set_map', { play: false });
    assert.equal(map.playing, false, 'Pause');

    // ─── Level, palette, scale, zoom, panel ──────────────────────────────
    map = await ok('set_map', { level: '500 hPa', step: 1 });
    assert.equal(map.level.value, '500');
    assert.equal(await dom('select[data-dim="pressure_level"]'), '1', 'the level menu shows it');
    const levels = await refused('set_map', { level: '700' }, 'invalid_arguments');
    assert.deepEqual(levels.levels, ['850', '500']);
    map = await ok('set_map', { level: '850', palette: 'RdBu' });
    assert.equal(map.palette, 'RdBu');
    assert.equal(await dom('[data-role="palette"]'), 'RdBu');
    map = await ok('set_map', { scale: { min: 270, max: 300 } });
    assert.deepEqual([map.scale.min, map.scale.max, map.scale.source], [270, 300, 'manual']);
    assert.equal(await dom('[data-role="range-min"]'), '270');
    map = await ok('set_map', { scale: { fit: 'all', robust: true } });
    assert.equal(map.scale.source, 'all');
    assert.equal(map.scale.robust, true);
    map = await ok('set_map', { scale: { fit: 'follow', robust: false } });
    assert.equal(map.scale.source, 'follow');
    await refused('set_map', { scale: { min: 1 } }, 'invalid_arguments');
    map = await ok('set_map', { scale: { fit: 'sample' } });
    assert.equal(map.scale.source, 'sample');
    map = await ok('set_map', { zoom: { north: 60, south: 0, west: 0, east: 180 } });
    // The box asked, widened to the map's shape: it holds the box.
    assert.ok(map.zoom.west <= 0 && map.zoom.east >= 180 && map.zoom.south <= 0 && map.zoom.north >= 60, JSON.stringify(map.zoom));
    assert.ok(map.zoom.east - map.zoom.west < 300, 'zoomed in');
    map = await ok('set_map', { zoom: { whole: true } });
    assert.equal(map.zoom, 'whole');
    map = await ok('set_map', { panel: false, results_list: 'hide' });
    assert.deepEqual([map.panel, map.results_list], [false, 'hidden']);
    assert.equal(await page.evaluate(() => document.getElementById('gridded-view').classList.contains('is-panel-hidden')), true);
    map = await ok('set_map', { panel: true, results_list: 'show' });
    assert.deepEqual([map.panel, map.results_list], [true, 'shown']);

    // ─── The inspector ───────────────────────────────────────────────────
    map = await ok('set_map', { inspect: { lat: 44, lon: 91 }, copy_inspector: true });
    assert.equal(map.inspect.pinned, true);
    assert.match(map.inspect.at, /45.*N.*90.*E/);
    near(parseFloat(map.inspect.value), field(45, 90, 0), 1e-3, 'the pinned cell reads the file');
    assert.equal(map.copied_to_clipboard, true);
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /t = 285\.4/);
    map = await ok('set_map', { unpin: true });
    assert.equal(map.inspect?.pinned ?? false, false);

    // ─── Extractions ─────────────────────────────────────────────────────
    map = await ok('set_map', { extract: { point: { lat: 45, lon: 90 } }, extract_levels: ['all'] });
    assert.equal(map.extracted.added, true);
    assert.equal(map.extracted.place, 'P1');
    assert.equal(map.extract_levels.length, 2);
    const p1 = map.extracted.series.map(s => s.signals[0]);
    assert.equal(p1.length, 2, 'one series a level');
    let got = await values(p1);
    nearAll(got[0], series(t => field(45, 90, t)), 1e-4, 'P1 at 850 hPa');
    // The series keeps the variable's unit (#590).
    const unitOfMap = map.variables.find(v => v.name === map.variable)?.units;
    const p1Signal = (await ok('describe_signal', { signal: { file: fileId, name: p1[0] } }));
    assert.ok(unitOfMap, 'the fixture\'s t has a unit');
    assert.equal(p1Signal.unit, unitOfMap, `P1 keeps the unit of t: ${JSON.stringify(p1Signal)}`);
    nearAll(got[1], series(t => field(45, 90, t, 0, 1)), 1e-4, 'P1 at 500 hPa');

    map = await ok('set_map', { extract: { point: { lat: 30, lon: 67.5 } }, point_method: 'bilinear', extract_levels: [] });
    assert.equal(map.extracted.place, 'P2');
    assert.equal(map.point_method, 'bilinear');
    assert.equal(map.places.find(p => p.tag === 'P2').method, 'bilinear');
    got = await values([map.extracted.series[0].signals[0]]);
    nearAll(got[0], series(t => field(30, 67.5, t)), 1e-4, 'P2, bilinear, at the map\'s level');

    map = await ok('set_map', { extract: { region: { north: 50, south: 10, west: 40, east: 100 } } });
    assert.equal(map.extracted.place, 'R1');
    const r1 = map.extracted.series[0].signals;
    assert.equal(r1.length, 3, 'mean, min and max');
    got = await values(r1);
    nearAll(got[1], series(t => field(15, 45, t)), 1e-4, 'R1 min');
    nearAll(got[2], series(t => field(45, 90, t)), 1e-4, 'R1 max');
    got[0].forEach((value, t) => assert.ok(value > got[1][t] && value < got[2][t], 'the mean between'));

    map = await ok('set_map', { variable: 't2m', add_to: 'P1' });
    assert.equal(map.variable, 't2m');
    assert.equal(map.extracted.place, 'P1');
    got = await values([map.extracted.series[0].signals[0]]);
    nearAll(got[0], series(t => field(45, 90, t, 5)), 1e-4, 't2m at P1');
    map = await ok('set_map', { add_to: 'P1' });
    assert.equal(map.extracted.added, false, 'already there');
    await refused('set_map', { add_to: 'P9' }, 'place_not_found');
    assert.deepEqual(map.places.map(p => [p.tag, p.series.length]), [['P1', 3], ['P2', 1], ['R1', 1]]);
    state = await ok('get_state', {});
    assert.deepEqual(state.files[0].gridded.places, ['P1', 'P2', 'R1']);

    // ─── Check, plot ─────────────────────────────────────────────────────
    map = await ok('set_map', { series: [{ place: 'P2', checked: false }, { place: 'R1', checked: false }, { place: 'P1', series: 't2m', checked: false }] });
    assert.equal(map.places.find(p => p.tag === 'P2').series[0].checked, false);
    assert.equal(map.places.find(p => p.tag === 'P1').series.find(s => s.label === 't2m').checked, false);
    await refused('set_map', { series: [{ place: 'P1', series: 'u10', checked: true }] }, 'series_not_found');
    const tabsBefore = (await ok('get_state', { detail: 'full' })).tabs.length;
    map = await ok('set_map', { plot: true });
    assert.deepEqual(map.plotted.signals.sort(), [...p1].sort(), 'the checked series, plotted');
    assert.ok(map.plotted.plots.length >= 1);
    state = await ok('get_state', { detail: 'full' });
    assert.equal(state.tabs.length, tabsBefore + 1, 'in a new tab');
    assert.equal(state.files[0].gridded.map_open, false, 'the map stays on its tab');
    const shown = state.plots.flatMap(p => (p.signals || []).map(s => s.name));
    for (const name of p1) assert.ok(shown.includes(name), `${name} is in a plot`);

    // ─── Export ──────────────────────────────────────────────────────────
    let pending = call('export_map', { format: 'png' });
    let download = page.waitForEvent('download', { timeout: 30000 });
    await answerConfirm(page, { yes: true, expect: /the map of “era5-like-new-cds/ });
    let result = await pending;
    assert.ok(result.ok, JSON.stringify(result));
    assert.match((await download).suggestedFilename(), /\.png$/);
    assert.equal((await ok('get_state', {})).files[0].gridded.map_open, true, 'exporting the map opens it');
    pending = call('export_map', { what: 'series', format: 'csv', file_name: 'places' });
    download = page.waitForEvent('download', { timeout: 30000 });
    await answerConfirm(page, { yes: true, expect: /extracted series/ });
    result = await pending;
    assert.ok(result.ok, JSON.stringify(result));
    const csv = readFileSync(await (await download).path(), 'utf8').trim().split('\n');
    assert.equal((await download).suggestedFilename(), 'places.csv');
    assert.equal(csv.length, steps + 1, 'a row a step');
    assert.equal(csv[0].split(',').length, 3, 'time and the two checked series');
    pending = call('export_map', { format: 'svg' });
    await answerConfirm(page, { yes: false });
    assert.equal((await pending).error?.code, 'denied_by_user');

    // ─── Remove ──────────────────────────────────────────────────────────
    pending = call('remove_map_places', { places: ['P2'] });
    await answerConfirm(page, { yes: false, expect: /P2/ });
    assert.equal((await pending).error?.code, 'denied_by_user');
    map = await ok('set_map', {});
    assert.ok(map.places.some(p => p.tag === 'P2'), 'No keeps it');
    const p2 = map.places.find(p => p.tag === 'P2').series[0].signals;
    pending = call('remove_map_places', { places: ['P2'] });
    await answerConfirm(page, { yes: true });
    result = await pending;
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.result.removed, p2);
    assert.deepEqual(await values(p2), [null], 'its signal left the file');
    pending = call('remove_map_places', { series: [{ place: 'P1', series: 't2m' }] });
    await answerConfirm(page, { yes: true, expect: /P1 · t2m/ });
    result = await pending;
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.result.places.find(p => p.tag === 'P1').series.length, 2);
    pending = call('remove_map_places', { all: true });
    await answerConfirm(page, { yes: true, expect: /P1, R1/ });
    result = await pending;
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.result.places, []);
    await refused('remove_map_places', { all: true }, 'not_available');

    // A file that is not a map.
    await page.setInputFiles('#file-input', { name: 'plain.csv', mimeType: 'text/csv', buffer: Buffer.from('t,x\n0,1\n1,2\n2,3\n') });
    await page.waitForFunction(() => window.app.plotManager.files.size === 2, null, { timeout: 60000 });
    state = await ok('get_state', {});
    const plain = state.files.find(f => f.id !== fileId);
    assert.equal(plain.gridded, undefined);
    await refused('set_map', { file: plain.id }, 'not_available');
    map = await ok('set_map', { file: fileId });
    assert.equal(map.file, fileId);

    assert.deepEqual(errors, []);
    await context.close();
    console.log('e2e ai-map ok');
} finally {
    await browser.close();
    await server.close();
}
