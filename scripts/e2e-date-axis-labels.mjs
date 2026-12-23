// End-to-end check of a date axis' labels and title, on one plot and on two
// side by side in a narrow window.
//
// The title of the X axis sat over the second line of the labels, and on a
// narrow plot the labels turned 30 degrees, ran into the title and were cut at
// the bottom of the panel. On every plot width and period here: the labels are
// level, none touches the next, the title is below them and all of it is
// inside the plot — when drawn, after a resize, and in the time pane of an
// analysis.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:date-axis-labels`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const lines = ['time,a'];
for (let i = 0; i < 8760; i++) {
    lines.push(`${new Date(Date.UTC(2023, 0, 1) + i * 3600e3).toISOString().slice(0, 19)},${Math.sin(i / 24)}`);
}
const file = { name: 'year.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const PERIODS = [
    ['2023-01-01', '2023-12-31 23:00'], ['2023-02-01', '2023-08-01'], ['2023-03-01', '2023-05-01'],
    ['2023-03-01', '2023-03-10'], ['2023-03-01', '2023-03-06'], ['2023-03-01', '2023-03-03'],
    ['2023-03-01 00:00', '2023-03-01 06:00'], ['2023-03-01 00:00:00', '2023-03-01 00:00:01.5'],
];

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 1, null, { timeout: 60000 });

    // What is wrong with each time plot on screen, over every period.
    const problems = () => page.evaluate(async (periods) => {
        const found = [];
        const divs = [...document.querySelectorAll('.js-plotly-plot')]
            .filter(div => div.offsetParent && div._fullLayout?.xaxis?.type === 'date');
        if (!divs.length) found.push('no time plot on screen');
        for (const div of divs) {
            for (const range of periods) {
                await window.Plotly.relayout(div, { 'xaxis.range': range });
                const box = div.getBoundingClientRect();
                const where = `${Math.round(box.width)} px, ${range.join(' → ')}`;
                const nodes = [...div.querySelectorAll('.xaxislayer-above .xtick text')].filter(node => node.getBoundingClientRect().width);
                const labels = nodes.map(node => node.getBoundingClientRect()).sort((a, b) => a.left - b.left);
                const title = div.querySelector('.g-xtitle text').getBoundingClientRect();
                const bottom = Math.max(...labels.map(label => label.bottom));
                if (!labels.length) found.push(`${where}: no labels`);
                if (nodes.some(node => /rotate\((?!0[,)])/.test(node.getAttribute('transform') || ''))) found.push(`${where}: labels slanted`);
                if (labels.some((label, i) => i && label.left < labels[i - 1].right)) found.push(`${where}: labels overlap`);
                if (title.top < bottom) found.push(`${where}: title over the labels by ${(bottom - title.top).toFixed(1)} px`);
                if (Math.max(bottom, title.bottom) > box.bottom) found.push(`${where}: cut at the bottom`);
            }
        }
        return found;
    }, PERIODS);
    const drawn = count => page.waitForFunction(n => [...document.querySelectorAll('.js-plotly-plot')]
        .filter(div => div.offsetParent && div._fullLayout?.xaxis?._length > 0).length >= n, count);
    // Every plot on screen drawn as `ready` wants it, and none drawn again for
    // half a second: a fixed wait measures half way through on a busy machine.
    const settled = ready => page.waitForFunction((source) => {
        const divs = [...document.querySelectorAll('.js-plotly-plot')].filter(div => div.offsetParent);
        for (const div of divs) {
            if (div._labelsWatched) continue;
            div._labelsWatched = true;
            window._labelsDrawnAt = performance.now();
            div.on('plotly_afterplot', () => { window._labelsDrawnAt = performance.now(); });
        }
        const test = new Function('axis', `return ${source};`);
        const axes = divs.map(div => div._fullLayout?.xaxis).filter(axis => axis?.type === 'date');
        return axes.length > 0 && axes.every(axis => test(axis)) && performance.now() - window._labelsDrawnAt > 500;
    }, ready, { timeout: 60000, polling: 100 });
    const addTraces = () => page.evaluate(() => {
        const pm = window.app.plotManager;
        for (const el of document.querySelectorAll('.layout-panel')) {
            if (!pm.plots.get(el.dataset.id)?.traces?.length) pm.addTrace(el.dataset.id, 'a', el);
        }
    });

    await addTraces();
    await drawn(1);
    assert.deepEqual(await problems(), [], 'one plot, the width of the window');

    await page.evaluate(() => {
        const id = document.querySelector('.layout-panel').dataset.id;
        window.app.layoutManager.splitPanel(id, 'horizontal');
    });
    await addTraces();
    await drawn(2);
    for (const width of [1400, 1330, 1200, 1100]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForFunction(() => [...document.querySelectorAll('.js-plotly-plot')]
            .every(div => Math.abs(div._fullLayout.width - div.clientWidth) < 2));
        assert.deepEqual(await problems(), [], `two side by side in a ${width} px window, resized`);
    }

    await page.setViewportSize({ width: 1600, height: 800 });
    await page.evaluate(() => {
        const el = document.querySelector('.layout-panel');
        window.app.plotManager._setMode(el.dataset.id, 'fft', null, { preserveTimeTraces: true });
    });
    await page.waitForFunction(() => {
        const plot = window.app.plotManager.plots.get(document.querySelector('.layout-panel').dataset.id);
        return plot?.mode === 'fft' && !!plot.fftDiv && plot.div?._fullLayout?.xaxis?._length > 0;
    });
    await settled('axis._length > 0');
    assert.deepEqual(await problems(), [], 'the time pane of an analysis');

    await page.evaluate(() => window.app.chooseLanguage('zh'));
    await settled('/[\\u4e00-\\u9fff]/.test(axis.tickformat || "")');
    assert.deepEqual(await problems(), [], 'a date written in Chinese');

    // A plot made before it is in the page, as a panel drawn again is, has no
    // width to count its labels for: they are counted once it is there.
    const early = await page.evaluate(async () => {
        const div = document.createElement('div');
        div.style.cssText = 'width:632px;height:300px;position:fixed;left:0;top:0';
        const drawn = window.Plotly.newPlot(div, [{ x: ['2023-01-01', '2023-12-31'], y: [0, 1] }], {
            font: { size: 11 }, margin: { l: 55, r: 15, t: 10, b: 46 },
            xaxis: { type: 'date', tickformat: '%H:%M\n%Y年%m月%d日', range: ['2023-02-01', '2023-08-01'], title: { text: 't' } },
        });
        document.body.appendChild(div);
        await drawn;
        await window.Plotly.relayout(div, { 'xaxis.range': ['2023-02-01', '2023-08-01'] });
        const boxes = [...div.querySelectorAll('.xaxislayer-above .xtick text')].map(node => node.getBoundingClientRect()).filter(box => box.width);
        div.remove();
        return { labels: boxes.length, overlap: boxes.some((box, i) => i && box.left < boxes[i - 1].right) };
    });
    assert.ok(early.labels > 1 && early.labels <= 5 && !early.overlap, `a plot made before it is in the page (${JSON.stringify(early)})`);

    // A generated calendar stepped below a millisecond names its own ticks.
    await page.evaluate(() => {
        const { plotManager, files } = window.app;
        plotManager.setFileTransform([...files.keys()][0], {
            timeDisplayMode: 'index', timeStepMode: 'custom', customTimeStep: '100us',
            timeStepOriginMode: 'calendar', timeStepOriginDate: '2024-01-01T00:00',
        });
    });
    const named = () => page.evaluate(() => {
        const divs = [...document.querySelectorAll('.js-plotly-plot')].filter(div => div.offsetParent && div._fullLayout?.xaxis?.ticktext?.[0]?.includes('<br>'));
        return divs.map((div) => {
            const boxes = [...div.querySelectorAll('.xaxislayer-above .xtick text')].map(node => ({ slant: /rotate\((?!0[,)])/.test(node.getAttribute('transform') || ''), box: node.getBoundingClientRect() }));
            const bottom = Math.max(...boxes.map(({ box }) => box.bottom));
            return {
                labels: boxes.length > 1,
                slanted: boxes.some(({ slant }) => slant),
                titleBelow: div.querySelector('.g-xtitle text').getBoundingClientRect().top >= bottom,
            };
        });
    });
    await page.waitForFunction(() => [...document.querySelectorAll('.js-plotly-plot')].some(div => div._fullLayout?.xaxis?.ticktext));
    for (const width of [1600, 1200]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(600);
        const axes = await named();
        assert.ok(axes.length, 'the plots draw the named ticks');
        for (const axis of axes) assert.deepEqual(axis, { labels: true, slanted: false, titleBelow: true }, `a step of 100 µs, ${width} px window`);
    }
    assert.deepEqual(errors, []);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    console.log('date axis labels: PASS');
} finally {
    await browser.close();
    await server.close();
}
