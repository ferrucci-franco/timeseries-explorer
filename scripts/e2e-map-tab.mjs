/**
 * The map of a gridded dataset keeps its tab: with it on screen, another file
 * opened, made or picked in the list goes to the tab of plots seen last (a new
 * one when there is none), which blinks. It used to take the map down and put
 * the plots in its place, on the tab still called "Map 1".
 *
 *   node scripts/e2e-map-tab.mjs
 */
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();

const ERA5 = 'test-files/netcdf/era5-like-new-cds.nc';
const csv = name => ({ name: `${name}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`t,${name}_a\n0,1\n1,2\n2,4\n3,3\n`) });

async function openApp(options = { viewport: { width: 1400, height: 860 } }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager, null, { timeout: 60000 });
    return { context, page, errors };
}
const mapShown = page => page.waitForFunction(() => document.querySelector('#gridded-view:not([hidden]) .gridded-map .main-svg'), null, { timeout: 120000 });
const fileActive = (page, name) => page.waitForFunction(wanted => {
    const app = window.app;
    return app.files.get(app.plotManager.activeFileId)?.name === wanted && !app._tabSwitching && !app._loading;
}, name, { timeout: 60000 });
const pick = async (page, name) => {
    const id = await page.evaluate(wanted => [...window.app.files].find(([, entry]) => entry.name === wanted)[0], name);
    await page.click(`#sidebar [data-file-id="${id}"] .file-entry-name`, { timeout: 10000 });
};
const look = page => page.evaluate(() => {
    const app = window.app;
    return {
        tabs: app.tabs.items.map(item => app._tabDisplayName(item)),
        active: app.tabs.activeIndex,
        map: !document.getElementById('gridded-view')?.hidden && !!document.getElementById('gridded-view'),
        file: app.files.get(app.plotManager.activeFileId)?.name,
        plotted: [...app.plotManager.plots.values()].flatMap(plot => plot.traces.map(trace => trace.varName)),
    };
});
const goTo = async (page, index) => {
    await page.evaluate(at => window.app.switchTab(at), index);
    await page.waitForFunction(at => window.app.tabs.activeIndex === at && !window.app._tabSwitching, index);
};
const plot = (page, file, name) => page.evaluate(([fileName, varName]) => {
    const app = window.app;
    const fileId = [...app.files].find(([, entry]) => entry.name === fileName)[0];
    app._plotDerivedDatasetVariable(fileId, varName);
}, [file, name]);

try {
    // ── A desktop ──
    {
        const { context, page, errors } = await openApp();
        await page.setInputFiles('#file-input', ERA5);
        await mapShown(page);
        assert.deepEqual((await look(page)).tabs, ['Map 1']);

        // Opened: no tab of plots yet, so a new one.
        await page.setInputFiles('#file-input', csv('one'));
        await fileActive(page, 'one');
        await page.waitForFunction(() => window.app.tabs.activeIndex === 1);
        let state = await look(page);
        assert.equal(state.tabs.length, 2, 'a tab of plots, beside the map\'s');
        assert.equal(state.tabs[0], 'Map 1');
        assert.equal(state.map, false, 'no map over the plots');
        assert.ok(await page.evaluate(() => window.app.tabs.items[1].flashUntil > 0), 'the tab the app went to blinks');
        await plot(page, 'one', 'one_a');
        assert.deepEqual((await look(page)).plotted, ['one_a']);

        // The map is where it was.
        await goTo(page, 0);
        await mapShown(page);
        assert.deepEqual((await look(page)).plotted, [], 'with no plot under it');

        // Picked in the list: the tab of plots, as it was left.
        await pick(page, 'one');
        await page.waitForFunction(() => window.app.tabs.activeIndex === 1 && !window.app._tabSwitching);
        state = await look(page);
        assert.equal(state.tabs.length, 2, 'no other tab is made');
        assert.equal(state.file, 'one');
        assert.deepEqual(state.plotted, ['one_a']);

        // Picking the map's file there stays there.
        await pick(page, 'era5-like-new-cds');
        await fileActive(page, 'era5-like-new-cds');
        state = await look(page);
        assert.equal(state.active, 1, 'the map\'s file picked from the plots does not move the app');
        assert.equal(state.map, false);

        // Of several tabs of plots, the one seen last.
        await page.evaluate(() => window.app.addTabAtEnd());
        await goTo(page, 1);
        await goTo(page, 0);
        await mapShown(page);
        await page.setInputFiles('#file-input', csv('two'));
        await fileActive(page, 'two');
        await page.waitForFunction(() => window.app.tabs.activeIndex !== 0 && !window.app._tabSwitching);
        state = await look(page);
        assert.equal(state.active, 1, 'the tab seen last, not the last of the row');
        assert.equal(state.tabs.length, 3);
        assert.deepEqual(state.plotted, ['one_a'], 'its plots are kept');

        // Another map opens on a tab of its own, and leaving it is the same.
        await page.setInputFiles('#file-input', 'test-files/netcdf/era5-like-legacy-cds.nc');
        await page.waitForFunction(() => window.app.tabs.items.some(item => item.mapNumber === 2), null, { timeout: 120000 });
        await mapShown(page);
        const second = await look(page);
        assert.equal(second.tabs[second.active], 'Map 2');
        await pick(page, 'two');
        await page.waitForFunction(() => window.app.tabs.activeIndex === 1 && !window.app._tabSwitching);
        state = await look(page);
        assert.deepEqual(state.tabs, second.tabs, 'both maps keep their tabs');
        assert.equal(state.map, false);
        await goTo(page, second.active);
        await mapShown(page);

        // Data made by the app is a file as the others: drawn on the plots' tab.
        await page.evaluate(() => window.app.openCreateData());
        await page.click('.create-data-create');
        await page.waitForFunction(() => [...window.app.plotManager.plots.values()].some(plot => plot.traces.some(trace => trace.varName === 'sine')), null, { timeout: 60000 });
        state = await look(page);
        assert.equal(state.active, 1, 'Create data draws on the tab of plots');
        assert.equal(state.map, false);
        assert.ok(state.plotted.includes('sine') && state.plotted.includes('one_a'));
        assert.deepEqual(errors, []);
        await context.close();
    }

    // ── A view saved with its map open: the tab does not say it is a map's ──
    {
        const { context, page, errors } = await openApp();
        await page.setInputFiles('#file-input', ERA5);
        await mapShown(page);
        await page.evaluate(() => {
            const item = window.app.tabs.items[0];
            item.mapTabFor = null;
            item.mapNumber = null;
        });
        await page.setInputFiles('#file-input', csv('one'));
        await fileActive(page, 'one');
        await page.waitForFunction(() => window.app.tabs.activeIndex === 1);
        await goTo(page, 0);
        await mapShown(page);
        assert.deepEqual(errors, []);
        await context.close();
    }

    // ── A phone: no tabs on screen, the map comes down as before ──
    {
        const { context, page, errors } = await openApp({ ...devices['Pixel 7'] });
        await page.setInputFiles('#file-input', ERA5);
        await mapShown(page);
        await page.setInputFiles('#file-input', csv('one'));
        await fileActive(page, 'one');
        await page.waitForFunction(() => document.getElementById('gridded-view').hidden);
        assert.equal((await look(page)).tabs.length, 1, 'no tab is made on a phone');
        assert.deepEqual(errors, []);
        await context.close();
    }
    console.log('map tab e2e: PASS');
} finally {
    await browser.close();
    await server.close();
}
