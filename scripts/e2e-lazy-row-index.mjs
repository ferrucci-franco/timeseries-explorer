// End-to-end check of a memory-saving (lazy) file shown against its row
// number, in a real browser with the DuckDB-WASM the app ships.
//
// A CSV of 200 000 rows with an irregular datetime column (1 s, then a burst
// at 0.1 s, an hour's pause, 1 s again) opens lazily; each row's `s` is its
// own row number. Its axis is switched to "Row index" (set_file_transform
// time_source "row_index", the same update as the panel's Source). Then:
//   · every point drawn sits at its row (x = s), zoomed out and zoomed in to
//     a window around the pause, where the old proportional placement was
//     thousands of rows off;
//   · the A|B cursors read the file (values_from "file"), and read at a row
//     its number;
//   · switched back to the file's time, the dates are drawn again, and the
//     view shows the instants of the rows it showed.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:lazy-row-index`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const ROWS = 200000;
const CLIENT = 'Test Assistant';
function makeCsv() {
    const lines = ['time,s'];
    let ms = Date.UTC(2024, 0, 1);
    for (let i = 0; i < ROWS; i++) {
        ms += i < 60000 ? 1000 : i < 120000 ? 100 : i === 120000 ? 3600000 : 1000;
        lines.push(`${new Date(ms).toISOString()},${i}`);
    }
    return { name: 'irregular.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    await page.setInputFiles('#file-input', [makeCsv()]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data?._duckdb, null, { timeout: 120000 });
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    let answer = await call('add_signal', { plot: 'active', signals: [{ name: 's' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    const plot = answer.result.plot;
    const fileId = await page.evaluate(() => [...window.app.plotManager.files.keys()][0]);

    // The view before: its first and last instants.
    const timeView = await page.evaluate(() => [...window.app.plotManager.plots.values()][0].div.layout.xaxis.range.map(v => Date.parse(v)));
    answer = await call('set_file_transform', { file: fileId, time_source: 'row_index' });
    assert.ok(answer.ok, JSON.stringify(answer));
    // Row mode entered, and the panel drawn again from it.
    await page.waitForFunction(() => {
        const meta = [...window.app.plotManager.files.values()][0].data._duckdb;
        return !!meta.rowAxis && !meta._rowAxisEntering;
    }, null, { timeout: 60000 });

    // Every point drawn at its row: x = s.
    const drawn = () => page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()].find(p => p.traces.some(t => t.varName === 's'));
        const trace = plot.div.data.find(t => Array.isArray(t.x) || ArrayBuffer.isView(t.x));
        const x = Array.from(trace.x).map(Number);
        const y = Array.from(trace.y).map(Number);
        let worst = 0;
        let count = 0;
        for (let i = 0; i < x.length; i++) {
            if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
            worst = Math.max(worst, Math.abs(x[i] - y[i]));
            count++;
        }
        return { worst, count, lo: Math.min(...x.filter(Number.isFinite)), hi: Math.max(...x.filter(Number.isFinite)) };
    });
    const settle = () => page.waitForFunction(() => {
        const plot = [...window.app.plotManager.plots.values()].find(p => p.traces.some(t => t.varName === 's'));
        return plot && !plot._lazyDetailLoading && !plot.div?.querySelector?.('.lazy-detail-loading:not([hidden])');
    }, null, { timeout: 60000 }).then(() => page.waitForTimeout(400));
    await settle();
    // The same instants, now as the rows that hold them: the first row at or
    // after the start, the last at or before the end.
    const rowOf = (ms) => {
        let t = Date.UTC(2024, 0, 1);
        for (let i = 0; i < ROWS; i++) {
            t += i < 60000 ? 1000 : i < 120000 ? 100 : i === 120000 ? 3600000 : 1000;
            if (t >= ms) return i;
        }
        return ROWS;
    };
    const rowView = await page.evaluate(() => [...window.app.plotManager.plots.values()][0].div.layout.xaxis.range.map(Number));
    assert.equal(rowView[0], rowOf(timeView[0]), `the view starts at the row of its first instant (${rowView})`);
    assert.equal(rowView[1], rowOf(timeView[1] + 1) - 1, `the view ends at the row of its last instant (${rowView})`);
    let shown = await drawn();
    assert.ok(shown.count > 100, `the overview is drawn (${shown.count} points)`);
    assert.equal(shown.worst, 0, `zoomed out, every point at its row (off by ${shown.worst})`);

    answer = await call('set_x_range', { plot, range: { start: 119900, end: 120100 } });
    assert.ok(answer.ok, JSON.stringify(answer));
    await settle();
    shown = await drawn();
    assert.equal(shown.worst, 0, `zoomed in at the pause, every point at its row (off by ${shown.worst})`);
    assert.ok(shown.lo <= 119900 + 1 && shown.hi >= 120100 - 1, `the rows of the window are drawn (${shown.lo}…${shown.hi})`);

    // The cursors read the file, and a row's value is its number.
    answer = await call('set_cursors', { plot, a: 119950, b: 120050.5, trace_a: { name: 's' }, trace_b: { name: 's' } });
    assert.ok(answer.ok, JSON.stringify(answer));
    answer = await call('get_cursors', { plot });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.values_from, 'file', JSON.stringify(answer.result));
    assert.equal(answer.result.a.y, 119950, JSON.stringify(answer.result.a));
    assert.equal(answer.result.b.y, 120050.5, JSON.stringify(answer.result.b));

    // Back to the file's time: dates on the axis again, the time overview back.
    answer = await call('set_file_transform', { file: fileId, time_source: 'file' });
    assert.ok(answer.ok, JSON.stringify(answer));
    const back = await page.evaluate(() => {
        const data = [...window.app.plotManager.files.values()][0].data;
        return { rowAxis: data._duckdb.rowAxis, generated: data._duckdb.generatedTime, first: data.variables[data.metadata.timeName].data[0] };
    });
    assert.equal(back.rowAxis, null, 'out of row mode');
    assert.equal(back.generated, false);
    assert.ok(back.first > Date.UTC(2023, 11, 31), `the time overview holds dates again (${back.first})`);
    // The view shows the instants of the rows it showed.
    const timeOf = (row) => {
        let t = Date.UTC(2024, 0, 1);
        for (let i = 0; i <= row; i++) t += i < 60000 ? 1000 : i < 120000 ? 100 : i === 120000 ? 3600000 : 1000;
        return t;
    };
    const want = [timeOf(119900), timeOf(120100)];
    await page.waitForFunction((want) => {
        const range = [...window.app.plotManager.plots.values()][0].div.layout.xaxis.range.map(v => Date.parse(v));
        return range[0] === want[0] && range[1] === want[1];
    }, want, { timeout: 30000 }).catch(async () => {
        const range = await page.evaluate(() => [...window.app.plotManager.plots.values()][0].div.layout.xaxis.range);
        assert.fail(`back to the file's time, the view shows the instants of rows 119900…120100 (${want.map(v => new Date(v).toISOString())}), not ${range}`);
    });
    assert.deepEqual(errors, [], 'no page error');
    console.log(`e2e lazy row index: a lazy file of ${ROWS} rows with an irregular time, shown against its row number, draws every row at its place zoomed out and in, and its cursors read the file; back to the file's time, the dates return.`);
} finally {
    await browser.close();
    await server.close();
}
