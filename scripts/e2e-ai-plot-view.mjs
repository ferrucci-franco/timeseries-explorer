// A plot's signals and its view, set by an AI assistant (src/ai/commands.js)
// in the real app, as a user who cannot click the legend or the toolbar would
// have them set:
//
//   - set_trace: a signal's colour, its line (stairs), the right axis, hidden
//     and shown again, "only", its place in the legend; a pair of a 2D plot
//     by its number.
//   - set_plot_options by the plot's type: a time series' line shape, a mark
//     given to every time plot ("apply_to_all"); a 2D plot's points, 1:1 and
//     log scales (1:1 goes off with one log axis); a 3D plot's projection.
//     An option of another type is refused, naming the plot's own.
//   - set_view: a y range and a y2 range, Fit Y and the autoscale of a time
//     series, the x and y ranges of a 2D plot, a 3D plot's camera presets and
//     quarter turns; an x range of a time series is set_x_range's (refused).
//   - set_cursors: "jump" to the maximum and to the next zero crossing (the
//     answer names the cursor that moved), the
//     secant.
//   - compare_across_files: the same signals from the other open file.
//   - get_state with detail "full" says each signal's colour, line and
//     whether it is hidden, and each plot's options by its type.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-plot-view`.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

function csv(name, phase) {
    const lines = ['t,a,b,c'];
    for (let i = 0; i < 2000; i++) {
        const t = i * 0.01;
        lines.push([t.toFixed(2), Math.sin(t + phase).toFixed(6), Math.cos(t + phase).toFixed(6), (1 + (i % 7)).toString()].join(','));
    }
    return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, timezoneId: 'UTC' })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.chooseLanguage('en'));
    await page.setInputFiles('#file-input', [csv('run-1.csv', 0)]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const call = (name, args) => page.evaluate(
        ({ name, args, client }) => window.app._aiRunner().call(name, args, { client, connection: 'conn-1' }),
        { name, args, client: CLIENT },
    );
    const ok = async (name, args) => {
        const answer = await call(name, args);
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.result;
    };
    const refused = async (name, args, code) => {
        const answer = await call(name, args);
        assert.equal(answer.error?.code, code, `${name} ${JSON.stringify(args)} → ${JSON.stringify(answer)}`);
        return answer.error;
    };
    const full = async () => (await ok('get_state', { detail: 'full' }));
    const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} vs ${expected}`);

    let state = await full();
    const f1 = state.files[0].id;
    const A = { file: f1, name: 'a' };
    const B = { file: f1, name: 'b' };
    const C = { file: f1, name: 'c' };
    const plot1 = state.plots[0].id;
    await ok('add_signal', { plot: plot1, signals: [A, B] });

    // ─── set_trace on a time series ──────────────────────────────────────
    let result = await ok('set_trace', { plot: plot1, signal: A, color: '#ff8800', line: 'stairs' });
    let a = result.signals.find(s => s.name === 'a');
    assert.equal(a.color, '#ff8800');
    assert.equal(a.line, 'stairs');
    const drawnColor = await page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()][0];
        return plot.div.data.find(t => t.name?.startsWith('a') && t.showlegend !== false)?.line?.color;
    });
    assert.equal(String(drawnColor).toLowerCase(), '#ff8800', 'the curve is drawn in the colour');
    result = await ok('set_trace', { plot: plot1, signal: A, axis: 'y2' });
    assert.equal(result.signals.find(s => s.name === 'a').axis, 'y2');
    state = await full();
    assert.equal(state.plots[0].options.y2, true, 'the right axis turned on');
    result = await ok('set_trace', { plot: plot1, signal: B, visible: false });
    assert.equal(result.signals.find(s => s.name === 'b').hidden, true);
    assert.equal(await page.evaluate(() => {
        const plot = [...window.app.plotManager.plots.values()][0];
        return plot.div._fullData.find(t => t.name?.startsWith('b') && t.showlegend !== false)?.visible;
    }), 'legendonly', 'hidden in Plotly too, still in the legend');
    result = await ok('set_trace', { plot: plot1, signal: B, only: true });
    assert.equal(result.signals.find(s => s.name === 'a').hidden, true, '"only" hides the others');
    assert.ok(!result.signals.find(s => s.name === 'b').hidden);
    result = await ok('set_trace', { plot: plot1, signal: A, visible: true });
    assert.ok(!result.signals.find(s => s.name === 'a').hidden);
    result = await ok('set_trace', { plot: plot1, signal: B, move: 'first' });
    assert.deepEqual(result.signals.map(s => s.name), ['b', 'a']);
    result = await call('set_trace', { plot: plot1, signal: B, move: 'up' });
    assert.ok(result.ok && /already first/.test(result.result.note), JSON.stringify(result));
    await refused('set_trace', { plot: plot1, signal: C, visible: false }, 'signal_not_in_plot');
    await refused('set_trace', { plot: plot1, pair: 1, visible: false }, 'invalid_arguments');

    // ─── set_plot_options on a time series ───────────────────────────────
    result = await ok('set_plot_options', { plot: plot1, line_shape: 'linear' });
    assert.equal(result.options.line_shape, 'linear');
    await refused('set_plot_options', { plot: plot1, log_x: true }, 'not_available_in_mode');
    const created = await ok('create_plot', { direction: 'right' });
    const plot2 = created.created[0];
    await ok('add_signal', { plot: plot2, signals: [C] });
    // axis "y2" on a plot without a right axis turns it on (issue #583).
    result = await ok('add_signal', { plot: plot2, signals: [A], axis: 'y2' });
    assert.match(result.note || '', /right axis was turned on/, JSON.stringify(result));
    state = await full();
    const onRight = state.plots.find(p => p.id === plot2);
    assert.equal(onRight.options.y2, true, 'the right axis is on');
    assert.equal(onRight.signals.find(s => s.name === 'a')?.axis, 'y2', JSON.stringify(onRight.signals));
    await ok('remove_signal', { plot: plot2, signal: A });
    result = await ok('set_plot_options', { plot: plot1, show_nan: true, apply_to_all: true });
    assert.equal(result.options.show_nan, true);
    state = await full();
    assert.equal(state.plots.find(p => p.id === plot2).options.show_nan, true, 'apply_to_all reached the other time plot');
    result = await ok('set_plot_options', { plot: plot2, line_shape: 'stairs', apply_to_all: true });
    state = await full();
    assert.deepEqual(state.plots.map(p => p.options.line_shape), ['stairs', 'stairs']);

    // ─── set_view on a time series ───────────────────────────────────────
    result = await ok('set_view', { plot: plot1, y_range: { min: -3, max: 3 }, y2_range: { min: -5, max: 5 } });
    near(result.y_range.min, -3, 1e-9, 'y min');
    near(result.y_range.max, 3, 1e-9, 'y max');
    near(result.y2_range.max, 5, 1e-9, 'y2 max');
    result = await ok('set_view', { plot: plot1, fit: 'y' });
    assert.ok(result.y_range.max < 2, `Fit Y fits the data: ${JSON.stringify(result.y_range)}`);
    await ok('set_x_range', { plot: plot1, range: { start: 2, end: 4 } });
    result = await ok('set_view', { plot: plot1, autoscale: true });
    assert.ok(result.x_range.start <= 0.01 && result.x_range.end >= 19.9, `autoscale shows everything: ${JSON.stringify(result.x_range)}`);
    await refused('set_view', { plot: plot1, x_range: { min: 0, max: 1 } }, 'not_available_in_mode');
    await refused('set_view', { plot: plot1, camera: 'top' }, 'not_available_in_mode');

    // ─── Cursors: jump and secant ────────────────────────────────────────
    result = await ok('set_cursors', { plot: plot1, a: 1, b: 10, trace_a: A, trace_b: A, secant: true });
    assert.equal(result.secant, true);
    result = await ok('set_cursors', { plot: plot1, jump: { cursor: 'a', to: 'max' } });
    assert.ok(result.a.y > 0.999, `A on the maximum: ${JSON.stringify(result.a)}`);
    result = await ok('set_cursors', { plot: plot1, jump: { cursor: 'b', to: 'zero' } });
    assert.ok(Math.abs(result.b.y) < 0.02, `B on a zero crossing: ${JSON.stringify(result.b)}`);
    assert.ok(result.b.x > 10, 'the next one, after B');
    assert.deepEqual(result.jumped, { cursor: 'b', to: 'zero', x: result.b.x, y: result.b.y }, 'the answer names the cursor that moved');
    assert.match(result.jumped_note, /Cursor B jumped.*cursor A did not move/);
    assert.equal((await ok('set_cursors', { plot: plot1, a: 2 })).jumped, undefined, 'no jump: nothing to say');
    result = await ok('get_cursors', { plot: plot1 });
    assert.equal(result.secant, true);
    await refused('set_cursors', { plot: plot1, enabled: false, secant: false }, 'invalid_arguments');
    await ok('set_cursors', { plot: plot1, enabled: false });

    // ─── compare_across_files ────────────────────────────────────────────
    await refused('compare_across_files', { plot: plot1 }, 'invalid_arguments');
    await page.setInputFiles('#file-input', [csv('run-2.csv', 0.5)]);
    await page.waitForFunction(() => window.app.plotManager.files.size === 2
        && [...window.app.plotManager.files.values()].every(f => f.data), null, { timeout: 120000 });
    // Two files open, but plot2 shows "c" of one only: "file" can be left
    // out (issue #582). A signal of a plot that no file of it shows still
    // asks for it.
    result = await ok('set_trace', { plot: plot2, signal: { name: 'c' }, color: '#00aa00' });
    assert.equal(result.signals.find(s => s.name === 'c').file, f1);
    result = await ok('remove_signal', { plot: plot2, signal: { name: 'c' } });
    assert.deepEqual(result.removed, { file: f1, name: 'c' });
    await refused('remove_signal', { plot: plot2, signal: { name: 'c' } }, 'file_required');
    await ok('add_signal', { plot: plot2, signals: [C] });
    result = await ok('compare_across_files', { plot: plot1 });
    assert.equal(result.added, 2);
    const f2 = result.signals.find(s => s.file !== f1).file;
    assert.deepEqual(result.signals.filter(s => s.file === f2).map(s => s.name).sort(), ['a', 'b']);
    result = await ok('compare_across_files', { plot: plot1 });
    assert.equal(result.added, 0);
    assert.ok(result.note);

    // ─── A 2D plot ───────────────────────────────────────────────────────
    const p2d = (await ok('create_plot', { direction: 'below' })).created[0];
    await ok('set_plot_type', { plot: p2d, type: 'phase2d' });
    await ok('add_signal', { plot: p2d, pairs: [{ x: A, y: B }, { x: C, y: A }] });
    result = await ok('set_plot_options', { plot: p2d, display: 'lines_points', marker_size: 8, marker_opacity: 0.4, equal_aspect: true });
    assert.deepEqual([result.options.display, result.options.marker_size, result.options.marker_opacity, result.options.equal_aspect],
        ['lines_points', 8, 0.4, true]);
    assert.equal(await page.evaluate(id => window.app.plotManager.plots.get(id).div.data[0].mode, p2d), 'lines+markers');
    result = await ok('set_plot_options', { plot: p2d, log_x: true });
    assert.equal(result.options.log_x, true);
    assert.equal(result.options.equal_aspect, false, '1:1 goes off with one log axis');
    result = await call('set_plot_options', { plot: p2d, equal_aspect: true });
    assert.ok(result.ok && /1:1/.test(result.result.note), JSON.stringify(result));
    await ok('set_plot_options', { plot: p2d, log_x: false });
    await refused('set_plot_options', { plot: p2d, stacked: true }, 'not_available_in_mode');
    result = await ok('set_trace', { plot: p2d, pair: 2, color: '#123456', visible: false });
    assert.equal(result.signals[1].color, '#123456');
    assert.equal(result.signals[1].hidden, true);
    assert.equal(result.signals[1].pair, 2);
    await refused('set_trace', { plot: p2d, pair: 3, visible: true }, 'signal_not_in_plot');
    await refused('set_trace', { plot: p2d, pair: 1, axis: 'y2' }, 'not_available_in_mode');
    result = await ok('set_view', { plot: p2d, x_range: { min: -0.5, max: 0.5 }, y_range: { min: -2, max: 2 } });
    near(result.x_range.min, -0.5, 1e-9, '2D x min');
    near(result.y_range.max, 2, 1e-9, '2D y max');

    // ─── A 3D plot ───────────────────────────────────────────────────────
    const p3d = (await ok('create_plot', { direction: 'right' })).created[0];
    await ok('set_plot_type', { plot: p3d, type: 'phase3d' });
    await ok('add_signal', { plot: p3d, pairs: [{ x: A, y: B, z: C }] });
    result = await ok('set_plot_options', { plot: p3d, projection: 'perspective', display: 'points' });
    assert.deepEqual([result.options.projection, result.options.display], ['perspective', 'points']);
    result = await ok('set_view', { plot: p3d, camera: 'top' });
    near(result.camera.eye.z, 2, 1e-6, 'top camera');
    near(result.camera.eye.x, 0, 1e-6, 'top camera x');
    result = await ok('set_view', { plot: p3d, camera: 'side', rotate: { axis: 'z', quarter_turns: 1 } });
    near(Math.hypot(result.camera.eye.x, result.camera.eye.y), 2, 1e-3, 'a quarter turn keeps the distance');
    assert.ok(Math.abs(result.camera.eye.x) < 0.01, `a quarter turn about z moves the eye from x to y: ${JSON.stringify(result.camera.eye)}`);
    await refused('set_view', { plot: p3d, fit: 'x' }, 'not_available_in_mode');
    await refused('set_view', { plot: p3d, x_range: { min: 0, max: 1 } }, 'not_available_in_mode');

    // get_state says it all.
    state = await full();
    const s3 = state.plots.find(p => p.id === p3d);
    assert.equal(s3.options.projection, 'perspective');
    const s2 = state.plots.find(p => p.id === p2d);
    assert.equal(s2.signals[1].hidden, true);

    await page.waitForTimeout(300);
    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    console.log('AI plot and view e2e passed.');
} finally {
    await browser.close();
    await server.close();
}
