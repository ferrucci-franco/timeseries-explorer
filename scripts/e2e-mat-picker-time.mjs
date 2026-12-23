// The MAT picker's time axis, as a MATLAB user meets it: a file with a vector
// named like a time (general-v5.mat has `time`, 1 × 5, rising) opens with
// "Auto-detect" chosen, not the sample index, and imports on that vector.
// A file with no such vector keeps the sample index.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const fixture = name => ({ name, mimeType: 'application/octet-stream', buffer: readFileSync(new URL(`../test-files/matlab/${name}`, import.meta.url)) });

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });

    await page.setInputFiles('#file-input', [fixture('general-v5.mat')]);
    const timeSelect = page.locator('.mat-picker-time-row select');
    await timeSelect.waitFor({ timeout: 60000 });
    assert.equal(await timeSelect.inputValue(), '', 'a vector named time: Auto-detect is chosen');
    await page.locator('.modal-dialog button', { hasText: /Import selected/ }).click();
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });
    const time = await page.evaluate(() => {
        const file = [...window.app.plotManager.files.values()][0];
        return { name: file.data?.metadata?.timeName, keys: Object.keys(file.data || {}), meta: file.data?.metadata };
    });
    assert.equal(time.name, 'time', `imported on its time vector: ${JSON.stringify(time).slice(0, 600)}`);
    console.log('ok - a vector named time is the time axis, unasked');
    console.log('MAT picker time e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
