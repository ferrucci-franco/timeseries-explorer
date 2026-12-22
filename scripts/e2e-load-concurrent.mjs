// Files opened a moment apart, on a page just opened: every one arrives whole.
//
//   node scripts/e2e-load-concurrent.mjs
//
// The loads share one DuckDB connection, and a statement of one used to throw
// away the rows another was still reading: a valid CSV was listed with 0
// points and no error. Checked, in a real browser:
//
//   · three CSVs dropped 0 to 400 ms apart, the engine still starting for the
//     first: every value of every file, and no load that had to be read again;
//   · a query of a file open in memory-saving mode while others load;
//   · a file that is read with no rows: an error that says so, not an entry
//     with 0 points, whether alone, in a batch or on a reload.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();

async function openApp() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => { if (/falling back/.test(message.text())) problems.push(message.text()); });
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.evaluate(() => {
        window.makeCsv = (name, rows) => {
            const lines = ['time,y'];
            for (let i = 0; i < rows; i++) lines.push(`${(i / 100).toFixed(2)},${(i * 7) % 1000}`);
            return new File([`${lines.join('\n')}\n`], `${name}.csv`, { type: 'text/csv' });
        };
        // What is wrong with a file made by makeCsv, as the app holds it.
        window.checkCsv = (name, rows) => {
            const data = [...window.app.plotManager.files.values()].find(file => file.name === name)?.data;
            if (!data) return `${name}: not open`;
            const { time, y } = Object.fromEntries(Object.entries(data.variables).map(([key, v]) => [key, v.data]));
            if (data.metadata.numTimesteps !== rows || time?.length !== rows || y?.length !== rows) return `${name}: ${time?.length} of ${rows} rows`;
            for (let i = 0; i < rows; i++) if (Math.abs(time[i] - i / 100) > 1e-9 || y[i] !== (i * 7) % 1000) return `${name}: row ${i} differs`;
            return '';
        };
    });
    return { context, page, problems };
}

try {
    // ── Three files, one after another ──
    for (const gap of [0, 50, 150, 400]) {
        const { context, page, problems } = await openApp();
        const wrong = await page.evaluate(async (wait) => {
            const files = [['one', 5000], ['two', 9973], ['three', 20000]];
            const loads = [];
            for (const [name, rows] of files) {
                loads.push(window.app.loadFiles([window.makeCsv(name, rows)]));
                await new Promise(resolve => setTimeout(resolve, wait));
            }
            await Promise.all(loads);
            return files.map(([name, rows]) => window.checkCsv(name, rows)).filter(Boolean);
        }, gap);
        assert.deepEqual(wrong, [], `${gap} ms apart`);
        assert.deepEqual(problems, [], `${gap} ms apart: nothing had to be read again`);
        await context.close();
    }

    // ── A lazy file asked for its rows while others load ──
    {
        const { context, page, problems } = await openApp();
        const result = await page.evaluate(async () => {
            const { app } = window;
            const limit = app._csvFullLoadLimitBytes;
            app._csvFullLoadLimitBytes = () => 1;
            await app.loadFiles([window.makeCsv('lazy', 60000)]);
            app._csvFullLoadLimitBytes = limit;
            const { data } = [...app.plotManager.files.values()][0];
            const loads = ['a', 'b', 'c'].map(name => app.loadFiles([window.makeCsv(name, 9973)]));
            let loading = true;
            const loaded = Promise.all(loads).then(() => { loading = false; });
            const counts = [];
            while (loading) {
                const table = await data._duckdb.source._interactiveQuery(`SELECT * FROM ${data._duckdb.tableName}`);
                counts.push(table.numRows);
            }
            await loaded;
            return {
                lazy: !!data._duckdb,
                asked: counts.length,
                short: counts.filter(count => count !== 60000),
                wrong: ['a', 'b', 'c'].map(name => window.checkCsv(name, 9973)).filter(Boolean),
            };
        });
        assert.equal(result.lazy, true);
        assert.ok(result.asked > 0);
        assert.deepEqual(result.short, [], 'every query reads the whole file');
        assert.deepEqual(result.wrong, []);
        assert.deepEqual(problems, []);
        await context.close();
    }

    // ── A file read with no rows ──
    {
        const { context, page } = await openApp();
        await page.evaluate(() => {
            const { app } = window;
            const parse = app._parseResultBuffer;
            app._parseResultBuffer = async function(filename, ...rest) {
                const data = await parse.call(this, filename, ...rest);
                if (window.emptyRead && filename.startsWith('bad')) {
                    data.metadata.numTimesteps = 0;
                    for (const variable of Object.values(data.variables)) variable.data = new Float64Array(0);
                }
                return data;
            };
            window.emptyRead = true;
        });
        const names = () => page.evaluate(() => [...window.app.files.values()].map(file => file.name));
        const closeDialog = async () => {
            await page.locator('.modal-dialog button').last().click();
            await page.waitForFunction(() => !document.querySelector('.modal-dialog'));
        };

        await page.evaluate(() => { void window.app.loadFiles([window.makeCsv('bad', 500)]); });
        await page.waitForSelector('.modal-dialog .modal-message', { timeout: 30000 });
        assert.match(await page.locator('.modal-dialog').innerText(), /No row of this file could be read/);
        assert.deepEqual(await names(), [], 'it is not listed');
        await closeDialog();

        await page.evaluate(() => { void window.app.loadFiles([window.makeCsv('good', 500), window.makeCsv('bad', 500)]); });
        await page.waitForSelector('.load-summary-failed', { timeout: 30000 });
        assert.match(await page.locator('.load-summary-failed').innerText(), /bad\.csv[\s\S]*No row/);
        assert.deepEqual(await names(), ['good']);
        await closeDialog();

        // Open, and read with no rows on a reload: what it had stays.
        const kept = await page.evaluate(async () => {
            window.emptyRead = false;
            await window.app.loadFiles([window.makeCsv('bad', 500)]);
            window.emptyRead = true;
            const outcome = await window.app.reloadActiveFile().then(() => 'accepted', error => error.code);
            return { outcome, wrong: window.checkCsv('bad', 500) };
        });
        assert.deepEqual(kept, { outcome: 'NO_ROWS', wrong: '' });
        await context.close();
    }
    console.log('concurrent loads e2e: PASS');
} finally {
    await browser.close();
    await server.close();
}
