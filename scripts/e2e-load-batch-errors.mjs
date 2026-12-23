// Opening several files at once: one that cannot be opened does not stop the
// others, and the batch ends with a summary — in a real browser.
//
//   · three files, the middle one a CSV with a header and no data: no dialog
//     while the batch loads, the two good files are opened, and a summary at
//     the end names the one that failed with its reason and lists the two
//     that opened;
//   · the same bad file alone: its own error dialog, as before, no summary;
//   · a batch where every file opens: no dialog at all.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:load-batch-errors`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const csv = (name, rows) => {
    const lines = ['t,v'];
    for (let i = 0; i < rows; i++) lines.push(`${i * 0.1},${Math.sin(i / 5).toFixed(4)}`);
    return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
};
const empty = (name) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('t,v\n') });

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const errors = [];

async function fresh() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    // Every dialog the batch opens, in order, with what it says.
    await page.evaluate(() => {
        window.__dialogs = [];
        new MutationObserver(() => {
            for (const dialog of document.querySelectorAll('.modal-dialog:not([data-seen])')) {
                dialog.dataset.seen = '1';
                window.__dialogs.push({
                    title: dialog.querySelector('.modal-title')?.textContent || '',
                    text: dialog.querySelector('.modal-message')?.textContent || '',
                    summary: dialog.classList.contains('load-summary-modal'),
                    files: window.app.plotManager.files.size,
                });
            }
        }).observe(document.body, { childList: true, subtree: true });
    });
    return { context, page };
}

try {
    // ── Three files, the middle one bad ──
    {
        const { context, page } = await fresh();
        await page.setInputFiles('#file-input', [csv('first.csv', 200), empty('broken.csv'), csv('third.csv', 300)]);
        await page.waitForSelector('.load-summary-modal', { timeout: 60000 });
        const state = await page.evaluate(() => ({
            dialogs: window.__dialogs,
            files: [...window.app.files.values()].map(f => f.name),
            failed: [...document.querySelectorAll('.load-summary-failed li')].map(li => li.textContent),
            opened: [...document.querySelectorAll('.load-summary-opened li')].map(li => li.textContent),
        }));
        assert.deepEqual(state.files, ['first', 'third'], 'the files after the bad one are opened too');
        assert.equal(state.dialogs.length, 1, `one dialog, at the end (${JSON.stringify(state.dialogs)})`);
        assert.equal(state.dialogs[0].summary, true, 'the summary');
        assert.equal(state.dialogs[0].files, 2, 'shown once the batch is done');
        assert.equal(state.failed.length, 1, 'one file did not open');
        assert.match(state.failed[0], /broken\.csv/, 'named');
        assert.match(state.failed[0], /at least one data row/i, 'with its reason');
        assert.deepEqual(state.opened, ['first.csv', 'third.csv'], 'and the files that opened are listed');
        // On a computer it takes some 60 % of the window, not the alert's 400 px.
        const width = await page.evaluate(() => document.querySelector('.load-summary-modal').getBoundingClientRect().width / innerWidth);
        assert.ok(width > 0.5 && width < 0.75, `the summary is about 60 % of the window wide (${Math.round(width * 100)} %)`);
        await page.locator('.load-summary-modal .modal-btn, .load-summary-modal button').first().click();
        await page.waitForFunction(() => !document.querySelector('.load-summary-modal'));
        await context.close();
    }

    // ── One bad file alone: its own dialog, no summary ──
    {
        const { context, page } = await fresh();
        await page.setInputFiles('#file-input', [empty('broken.csv')]);
        await page.waitForSelector('.modal-dialog', { timeout: 60000 });
        await page.waitForTimeout(300);
        const dialogs = await page.evaluate(() => window.__dialogs);
        assert.equal(dialogs.length, 1, 'one dialog');
        assert.equal(dialogs[0].summary, false, 'not a summary');
        assert.match(dialogs[0].title, /Error loading file/, 'the error of that file');
        assert.match(dialogs[0].text, /at least one data row/i, 'with its reason');
        await context.close();
    }

    // ── Every file opens: nothing to say ──
    {
        const { context, page } = await fresh();
        await page.setInputFiles('#file-input', [csv('a.csv', 100), csv('b.csv', 120)]);
        await page.waitForFunction(() => window.app.files.size === 2, null, { timeout: 60000 });
        await page.waitForTimeout(800);
        assert.deepEqual(await page.evaluate(() => window.__dialogs), [], 'no dialog when every file opens');
        await context.close();
    }

    assert.deepEqual(errors, [], 'no page error');
    console.log('load batch errors e2e: a bad file is skipped, the batch goes on and ends with a summary; one file keeps its own dialog — ok');
} finally {
    await browser.close();
    await server.close();
}
