// A plain HDF5 file (.h5, as h5py or a data logger writes it) opens with the
// netCDF4/HDF5 reader, its group a folder of series on its time vector. It
// used to be refused by its name: "Invalid result or text file". Its time
// axis is titled "time", not by the reader's internal key.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const file = name => ({ name, mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../test-files/hdf5/plain-h5py.h5', import.meta.url)) });

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    for (const name of ['logger.h5', 'logger.hdf5']) {
        const page = await browser.newPage();
        await page.goto(baseUrl);
        await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
        await page.setInputFiles('#file-input', [file(name)]);
        await page.waitForFunction(() => window.app.plotManager.files.size === 1 || /Error/.test(document.querySelector('.modal-dialog')?.innerText || ''), null, { timeout: 60000 });
        const seen = await page.evaluate(() => {
            const loaded = [...window.app.plotManager.files.values()][0];
            return {
                error: document.querySelector('.modal-dialog')?.innerText || null,
                variables: loaded ? Object.keys(loaded.data?.variables || {}) : [],
                rows: loaded?.data?.time?.length ?? null,
                axisTitle: loaded ? window.app.plotManager._timeAxisTitle(loaded.id) : null,
            };
        });
        assert.equal(seen.error, null, `${name}: no error`);
        for (const signal of ['acc1', 'acc2']) assert.ok(seen.variables.some(v => v.endsWith(signal)), `${name}: ${signal} is a series (${seen.variables})`);
        // The time axis is titled by its own name, not the reader's internal key
        // ("netcdf:@axis/%2Frun1%2Ftime").
        assert.match(seen.axisTitle, /^time\b/, `${name}: axis title ${seen.axisTitle}`);
        assert.doesNotMatch(seen.axisTitle, /netcdf:|%2F/, `${name}: axis title ${seen.axisTitle}`);
        console.log(`ok - ${name} opens (axis "${seen.axisTitle}"): ${seen.variables.join(', ')}`);
        await page.close();
    }
    console.log('HDF5 open e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
