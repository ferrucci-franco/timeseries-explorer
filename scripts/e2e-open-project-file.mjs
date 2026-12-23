// A project saved by the app (.zip) opens wherever a file can be given to the
// app, as Menu > Load view/project opens it — in a real browser.
//
//   · dropped on an empty app: its files and plots, no question;
//   · dropped, or picked with Select File, over open files: the menu's
//     confirmation; Cancel changes nothing, OK replaces them;
//   · dropped together with a data file: the project first, then the file;
//   · a project holding a netCDF file is a project, not a ZIP of data;
//   · a ZIP of data (the Copernicus one) still opens as data, and a ZIP that
//     is neither still says it cannot be opened.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:open-project-file`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const read = path => readFileSync(new URL(path, import.meta.url));
const projectBytes = read('../public/examples/correlated_signals_example.zip');
const PROJECT = { name: 'my-project.zip', mimeType: 'application/zip', buffer: projectBytes };
const CSV = { name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from('t,v\n0,1\n1,2\n2,3\n3,4\n') };
const DATA_ZIP = { name: 'era5.zip', mimeType: 'application/zip', buffer: read('../test-files/netcdf/era5-like-instant-accum.zip') };
const OTHER_ZIP = { name: 'photos.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ 'notes.bin': new Uint8Array([0, 1, 2, 0, 255]) })) };
// The project with a netCDF file among its members, as one saved with a map
// open has: the ZIP lists netCDF entries, and is a project all the same.
const members = unzipSync(new Uint8Array(projectBytes));
const PROJECT_WITH_NC = {
    ...PROJECT,
    name: 'with-map.zip',
    buffer: Buffer.from(zipSync({ ...members, 'data/extra.nc': strToU8('CDF\u0001') })),
};
const projectFiles = JSON.parse(strFromU8(members['session.json'])).files.map(file => file.name);

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const errors = [];

async function fresh() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', dialog => { errors.push(`native dialog: ${dialog.message()}`); dialog.dismiss(); });
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    return { context, page };
}

const drop = (page, files) => page.evaluate(list => {
    const data = new DataTransfer();
    for (const { name, mimeType, base64 } of list) {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        data.items.add(new File([bytes], name, { type: mimeType }));
    }
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
}, files.map(({ buffer, ...file }) => ({ ...file, base64: buffer.toString('base64') })));

const fileNames = page => page.evaluate(() => [...window.app.files.values()].map(file => file.name));
const drawn = page => page.evaluate(() => [...window.app.plotManager.plots.values()]
    .reduce((n, plot) => n + (plot.traces?.length || 0) + (plot.phaseTraces?.length || 0), 0));
// The dialog on screen, read and then answered.
async function answer(page, button) {
    await page.waitForSelector('.modal-overlay.show .modal-message', { timeout: 60000 });
    const message = await page.locator('.modal-overlay.show .modal-dialog').innerText();
    await page.locator(`.modal-overlay.show .${button}`).click();
    await page.waitForFunction(() => !document.querySelector('.modal-overlay.show'));
    return message;
}
const LOADED = /complete project was loaded/;
const REPLACE = /replaces the current files and plots/;

try {
    // ── Dropped on an empty app ──
    {
        const { context, page } = await fresh();
        await drop(page, [PROJECT]);
        assert.match(await answer(page, 'modal-btn-confirm'), LOADED, 'an empty app opens it without a question');
        assert.deepEqual(await fileNames(page), projectFiles, 'with its files');
        assert.ok(await drawn(page) > 0, 'and its plots');
        await context.close();
    }

    // ── Over open files, dropped and picked: the menu's confirmation ──
    for (const [how, give] of [
        ['dropped', (page, files) => drop(page, files)],
        ['Select File', (page, files) => page.setInputFiles('#file-input', files)],
    ]) {
        const { context, page } = await fresh();
        await give(page, [CSV]);
        await page.waitForFunction(() => window.app.files.size === 1);
        await give(page, [PROJECT_WITH_NC]);
        assert.match(await answer(page, 'modal-btn-cancel'), REPLACE, `${how}: asks before replacing`);
        await page.waitForTimeout(300);
        assert.deepEqual(await fileNames(page), ['other'], `${how}: Cancel changes nothing`);
        assert.equal(await page.locator('.modal-overlay.show').count(), 0, `${how}: and says nothing more`);
        await give(page, [PROJECT_WITH_NC]);
        assert.match(await answer(page, 'modal-btn-confirm'), REPLACE);
        assert.match(await answer(page, 'modal-btn-confirm'), LOADED, `${how}: opened`);
        assert.deepEqual(await fileNames(page), projectFiles, `${how}: the project's files replace the open ones`);
        await context.close();
    }

    // ── With a data file: the project, then the file ──
    {
        const { context, page } = await fresh();
        await drop(page, [CSV, PROJECT]);
        assert.match(await answer(page, 'modal-btn-confirm'), LOADED);
        await page.waitForFunction(count => window.app.files.size === count, projectFiles.length + 1);
        assert.deepEqual(await fileNames(page), [...projectFiles, 'other'], 'the data file is added to the project');
        await context.close();
    }

    // ── A ZIP of data, and one that is neither ──
    {
        const { context, page } = await fresh();
        await drop(page, [DATA_ZIP]);
        const dialog = await answer(page, 'modal-btn-confirm');
        assert.doesNotMatch(dialog, LOADED, 'a ZIP of netCDF files is not a project');
        await page.waitForFunction(() => window.app.files.size > 0 && [...window.app.files.values()].every(file => file.gridded), null, { timeout: 60000 });
        await context.close();
        const other = await fresh();
        await drop(other.page, [OTHER_ZIP]);
        assert.match(await answer(other.page, 'modal-btn-confirm'), /Invalid result or text file/, 'any other ZIP is refused in words');
        assert.deepEqual(await fileNames(other.page), []);
        await other.context.close();
    }

    assert.deepEqual(errors, [], 'no page error, no native dialog');
    console.log('e2e open project file: a saved project opens dropped or picked, with the menu\'s confirmation; ZIPs of data open as data');
} finally {
    await browser.close();
    await server.close();
}
