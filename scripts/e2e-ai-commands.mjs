// The commands an AI assistant calls (src/ai/commands.js), run in the real
// app the way the desktop's MCP server runs them (app._aiRunner(), with the
// app's own confirmation dialog), on the same CSV open in memory and in
// memory-saving (lazy) mode:
//
//   - get_state describes the file (rows, time range, signals) and the plots,
//     the same in both modes but for the mode itself;
//   - add_signal plots a signal, says what was already there, and refuses an
//     unknown signal (with close names) and the time axis;
//   - set_analysis turns on Fourier and the histogram with settings and a
//     range, waits for the result and answers its summary: the same peaks and
//     the same bins in both modes (every row is read on the lazy file);
//     "none" goes back to the time series;
//   - get_analysis_result answers the result on screen, cancel_analysis
//     with nothing computing changes nothing;
//   - on the lazy file, Cancel pressed in the app while set_analysis waits:
//     the answer is cancelled_by_user and the previous settings are back;
//     cancel_analysis does the same without waiting behind set_analysis; a
//     result not done in wait_s is "computing", and get_analysis_result
//     waits for it later;
//   - the privacy level and Pause refuse what they must;
//   - set_x_range zooms (either order, or the whole signal) and undo_view
//     goes back; remove_signal takes one off; create_plot opens a plot to
//     the right, or a grid (asked when a plot shows signals); clear_plot and
//     remove_plot ask (No keeps it), and the only plot cannot be closed;
//     set_plot_options turns the View menu's toggles on and off;
//     capture_plot answers a PNG of the plot (at the highest privacy level);
//     set_plot_type keeps the signals for a dashboard, asks before a 2D plot;
//   - run_python asks once (No, then Yes), runs in the panel and answers the
//     output and the error; its "load" hands the file's signals to Python as
//     the Signals… button does, every row in both modes, the same numbers;
//     plot_python_variable draws a signal of sig and a spectrum over its own
//     axis in new plots, redraws in place, and says what cannot be drawn;
//     run_python's "script" leaves the code in a tab of the assistant's own
//     and runs it as Run does, writes that tab again (asking first when the
//     user edited it: No keeps their text) and never writes a tab of the
//     user (where Pyodide is there: npm run fetch:pyodide);
//   - close_file asks every time, names the assistant, has the focus on No;
//     No keeps the file, Yes closes it.
//   - More ▸ AI assistants ▸ Connect an app (the desktop's side stubbed): the
//     list (the apps still to come greyed out), the connected app first, the
//     manual way folded (the Claude Code command has -s user), Connect and
//     Disconnect saying what came back, HTTP's address and token; the next
//     step under the state, the states read again when the window gets the
//     focus back, and what is left of the section while the server is off.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-commands`.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';
import { PYODIDE_DIR, PYODIDE_MANIFEST } from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const havePyodide = existsSync(path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST));
if (!havePyodide && process.env.OMV_REQUIRE_PYODIDE === '1') {
    throw new Error(`public/${PYODIDE_DIR}/ is missing: npm run fetch:pyodide`);
}

const ROWS = 60000;
const DT = 0.01;
const lines = ['time,a,b'];
for (let i = 0; i < ROWS; i++) {
    const t = i * DT;
    const a = Math.sin(2 * Math.PI * 5 * t) + 0.5 * Math.sin(2 * Math.PI * 12.5 * t) + ((i * 7919) % 101) / 1000;
    lines.push(`${t.toFixed(2)},${a.toFixed(6)},${(1 + t / 100).toFixed(6)}`);
}
const file = { name: 'ai-commands.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
const CLIENT = 'Test Assistant';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();
const results = {};

async function openApp(mode) {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    if (mode === 'lazy') {
        await page.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    }
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 120000 });
    const lazy = await page.evaluate(() => !![...window.app.plotManager.files.values()][0].data._duckdb);
    assert.equal(lazy, mode === 'lazy', `${mode}: the file opened in the mode asked`);
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    const call = (name, args, connection = 'conn-1') => page.evaluate(
        ({ name, args, client, connection }) => window.app._aiRunner().call(name, args, { client, connection }),
        { name, args, client: CLIENT, connection },
    );
    return { page, errors, call };
}

// The app's own question: who asks, focus on No; answered with a click.
async function answerConfirm(page, { yes, expect }) {
    await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const seen = await page.evaluate(() => ({
        requester: document.querySelector('.modal-dialog-ai .modal-requester')?.textContent || '',
        message: document.querySelector('.modal-dialog-ai .modal-message')?.textContent || '',
    }));
    await page.waitForFunction(() => document.activeElement?.classList.contains('modal-btn-cancel'), null, { timeout: 5000 });
    assert.match(seen.requester, new RegExp(CLIENT));
    if (expect) assert.match(seen.message, expect);
    await page.click(`.modal-dialog-ai ${yes ? '.modal-btn-confirm' : '.modal-btn-cancel'}`);
    await page.waitForFunction(() => !document.querySelector('.modal-dialog-ai'), null, { timeout: 5000 });
    return seen;
}

// More ▸ AI assistants, with the desktop's side stubbed (electron/main.cjs
// answers these in the app): the Claude Code command has -s user, and "Add to
// Claude Code" says what claude answered — added, not found, an error.
async function checkConnectClients(page) {
    await page.evaluate(() => {
        const status = {
            enabled: true, running: true, url: 'http://127.0.0.1:8977/mcp', token: 'x'.repeat(43),
            bridge: { command: 'C:\\App\\app.exe', args: ['C:\\App\\bridge.cjs', '--endpoint', 'C:\\Data\\mcp.json'], env: { ELECTRON_RUN_AS_NODE: '1' } },
        };
        const configPath = 'C:\\Users\\ana\\AppData\\Roaming\\Claude\\claude_desktop_config.json';
        const codexPath = 'C:\\Users\\ana\\.codex\\config.toml';
        const statuses = (code, desktop, codex = 'not-connected') => ({
            'claude-code': { state: code, claude: 'C:\\Users\\ana\\.local\\bin\\claude.exe' },
            'claude-desktop': { state: desktop, configPath },
            codex: { state: codex, configPath: codexPath },
        });
        window.__connectAnswers = [
            { ok: false, reason: 'not-found', statuses: statuses('not-connected', 'connected') },
            { ok: false, reason: 'failed', output: 'something broke', statuses: statuses('not-connected', 'connected') },
            { ok: true, claude: 'C:\\Users\\ana\\.local\\bin\\claude.exe', statuses: statuses('connected', 'connected') },
            { ok: true, configPath: codexPath, backup: `${codexPath}.bak`, statuses: statuses('connected', 'connected', 'connected') },
        ];
        window.__disconnectAnswers = [{ ok: true, statuses: statuses('not-connected', 'not-connected') }];
        window.__clientCalls = [];
        window.omvDesktop = {
            ai: {
                getStatus: async () => status,
                setEnabled: async () => status,
                newToken: async () => status,
                clients: async () => { window.__clientCalls.push('status'); return statuses('not-connected', 'connected'); },
                connectClient: async (id) => { window.__clientCalls.push(`connect ${id}`); return window.__connectAnswers.shift(); },
                disconnectClient: async (id) => { window.__clientCalls.push(`disconnect ${id}`); return window.__disconnectAnswers.shift(); },
            },
        };
        localStorage.removeItem('omv-ai-client');
        window.app._aiStatus = status;
        window.app.openAiSettings();
    });
    const shown = sel => page.locator(sel).isVisible();
    const text = sel => page.locator(sel).textContent();
    // Nothing chosen yet: the app that is connected is shown first.
    await page.waitForSelector('.ai-connect-state.connected', { timeout: 5000 });
    assert.equal(await page.inputValue('#ai-client'), 'claude-desktop');
    const options = await page.$$eval('#ai-client option', list => list.map(o => ({ id: o.value, text: o.textContent, disabled: o.disabled })));
    assert.deepEqual(options.filter(o => !o.disabled).map(o => o.id),
        ['claude-code', 'claude-desktop', 'codex', 'gemini-cli', 'cursor', 'vscode', 'windsurf', 'zed', 'cline', 'lm-studio', 'http']);
    assert.ok(options.filter(o => o.disabled).length >= 1, 'the apps still to come are listed, greyed out');
    assert.match(options.find(o => o.id === 'claude-desktop').text, /✓/);
    assert.ok(await shown('#ai-disconnect') && !(await shown('#ai-connect')));
    // Connected: the line under the state says the next step, not what a button does.
    assert.match(await text('#ai-connect-hint'), /Claude Desktop.*Time Series Explorer/s);
    // On: a switch in a card that says so, and the pause beside it.
    assert.equal(await page.getAttribute('#ai-enable', 'role'), 'switch');
    assert.ok(await page.isChecked('#ai-enable'));
    assert.match(await page.getAttribute('.ai-settings-state', 'class'), /\bon\b/);
    assert.ok(await shown('.ai-settings-pause'), 'the pause, once it is on');
    await page.check('#ai-pause');
    assert.equal(await page.evaluate(() => window.app._aiPaused), true);
    assert.match(await page.getAttribute('.ai-settings-state', 'class'), /\bpaused\b/);
    assert.match(await text('.ai-settings-pause'), /Paused/);
    await page.uncheck('#ai-pause');
    assert.equal(await page.evaluate(() => window.app._aiPaused), false);
    // Privacy and permissions: folded once on, under a line that says what is chosen.
    assert.equal(await page.$eval('#ai-privacy-fold', d => d.open), false, 'folded while on');
    const level = await page.evaluate(() => window.app._aiPrivacyLevel());
    const levelName = { structure: 'Structure only', results: '+ Results', python: '+ Python and pictures' }[level];
    assert.equal(await text('.ai-settings-privacy-summary'), `Sees: ${levelName} · asks before removing`);
    await page.click('#ai-privacy-fold > summary');
    // The three levels as cards as wide as the dialog, the one chosen marked.
    assert.ok(await page.$eval('#ai-privacy', el => el.getBoundingClientRect().width > 0.8 * el.closest('.ai-settings-content').clientWidth));
    assert.deepEqual(await page.$$eval('.ai-privacy-card', cards => cards.map(c => [c.querySelector('input').value, c.classList.contains('chosen')])),
        ['structure', 'results', 'python'].map(value => [value, value === level]));
    await page.click('.ai-privacy-card:has(input[value="python"])');
    assert.equal(await page.evaluate(() => window.app._aiPrivacyLevel()), 'python');
    assert.ok(await page.$eval('.ai-privacy-card:has(input[value="python"])', c => c.classList.contains('chosen')));
    await page.check('#ai-privacy-fold .ai-allow-removals-box');
    assert.match(await text('.ai-settings-privacy-summary'), /Sees: \+ Python and pictures · removes without asking/);
    await page.uncheck('#ai-privacy-fold .ai-allow-removals-box');
    await page.click('.ai-privacy-card:has(input[value="results"])');
    assert.equal(await page.evaluate(() => window.app._aiPrivacyLevel()), 'results');
    await page.click(`.ai-privacy-card:has(input[value="${level}"])`);
    // The manual way is folded; opened, it names the file.
    assert.equal(await page.$eval('#ai-connect-manual', d => d.open), false);
    await page.click('#ai-connect-manual summary');
    assert.match(await text('.ai-connect-manual-label'), /claude_desktop_config\.json/);
    assert.match(await text('#ai-connect-manual-text'), /"mcpServers"/);
    await page.click('#ai-disconnect');
    await page.waitForSelector('#ai-connect-result.ok', { timeout: 5000 });
    assert.ok(await shown('#ai-connect') && !(await shown('#ai-disconnect')), 'disconnected: Connect is offered');

    await page.selectOption('#ai-client', 'claude-code');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv-ai-client')), 'claude-code');
    assert.equal(await text('#ai-connect-result'), '', 'another app: no old result');
    await page.click('#ai-connect-manual summary');
    assert.match(await text('#ai-connect-manual-text'), /^claude mcp add -s user time-series-explorer --env ELECTRON_RUN_AS_NODE=1 -- "C:\\App\\app\.exe" "C:\\App\\bridge\.cjs"/);
    const said = async (kind) => {
        await page.click('#ai-connect');
        await page.waitForSelector(`#ai-connect-result.${kind}`, { timeout: 5000 });
        return text('#ai-connect-result');
    };
    assert.match(await said('failed'), /claude/i);
    assert.match(await said('failed'), /something broke/);
    assert.match(await said('ok'), /claude\.exe/);
    assert.match(await text('#ai-connect-state'), /✓/);
    assert.match(await text('#ai-connect-hint'), /\/mcp/, 'connected: how Claude Code gets to see it');

    // Back in the window after installing or changing an app elsewhere: the
    // states are read again, without a click.
    await page.evaluate(() => {
        window.omvDesktop.ai.clients = async () => {
            window.__clientCalls.push('status');
            return { 'claude-code': { state: 'not-installed' }, 'claude-desktop': { state: 'not-connected' } };
        };
        window.dispatchEvent(new Event('focus'));
    });
    await page.waitForSelector('.ai-connect-state.not-installed', { timeout: 5000 });
    assert.ok(await page.isDisabled('#ai-connect'), 'not installed: nothing to connect');
    assert.match(await text('#ai-connect-hint'), /Claude Code/, 'not installed: what to do');

    // Codex (the app and the CLI share config.toml): connected in a click,
    // the snippet folded below with the file it goes in.
    await page.evaluate(() => {
        window.omvDesktop.ai.clients = async () => {
            window.__clientCalls.push('status');
            return {
                'claude-code': { state: 'connected' }, 'claude-desktop': { state: 'not-connected' },
                codex: { state: 'not-connected', configPath: 'C:\\Users\\ana\\.codex\\config.toml' },
            };
        };
        window.dispatchEvent(new Event('focus'));
    });
    await page.selectOption('#ai-client', 'codex');
    await page.waitForSelector('.ai-connect-state.not-connected', { timeout: 5000 });
    assert.ok(await shown('#ai-connect') && !(await page.isDisabled('#ai-connect')));
    assert.match(await text('#ai-connect-hint'), /config\.toml.*Codex CLI/s);
    assert.equal(await page.$eval('#ai-connect-manual', d => d.open), false);
    await page.click('#ai-connect-manual summary');
    assert.match(await text('.ai-connect-manual-label'), /\.codex\\config\.toml/);
    assert.match(await text('#ai-connect-manual-text'), /^\[mcp_servers\.time-series-explorer\]\ncommand = "C:\\\\App\\\\app\.exe"/);
    assert.match(await said('ok'), /Codex.*\n.*config\.toml\.bak/s);
    assert.match(await text('#ai-connect-state'), /✓/);
    assert.match(await text('#ai-connect-hint'), /Codex app/, 'connected: how Codex gets to see it');

    // Set up by hand: the snippet in the app's own format, open, with where it
    // goes; no state, no button.
    await page.selectOption('#ai-client', 'gemini-cli');
    assert.equal(await page.$eval('#ai-connect-manual', d => d.open), true);
    assert.ok(!(await shown('#ai-connect')) && !(await shown('#ai-connect-state')) && !(await shown('.ai-settings-token')));
    assert.match(await text('#ai-connect-hint'), /Gemini CLI is set up by hand/);
    await page.selectOption('#ai-client', 'vscode');
    const vscode = JSON.parse(await text('#ai-connect-manual-text'));
    assert.deepEqual(vscode.servers['time-series-explorer'].args, ['C:\\App\\bridge.cjs', '--endpoint', 'C:\\Data\\mcp.json']);
    assert.equal(vscode.servers['time-series-explorer'].type, 'stdio');
    await page.selectOption('#ai-client', 'cursor');
    assert.ok(JSON.parse(await text('#ai-connect-manual-text')).mcpServers['time-series-explorer']);
    assert.match(await text('.ai-connect-manual-label'), /\.cursor/);

    // Over HTTP: the address and the token, no button.
    await page.selectOption('#ai-client', 'http');
    assert.equal(await text('#ai-setup-http'), 'http://127.0.0.1:8977/mcp');
    assert.ok(await shown('.ai-settings-token') && !(await shown('#ai-connect')) && !(await shown('#ai-connect-manual')));
    assert.deepEqual(await page.evaluate(() => window.__clientCalls),
        ['status', 'disconnect claude-desktop', 'connect claude-code', 'connect claude-code', 'connect claude-code', 'status', 'status', 'connect codex']);

    // Off: the section stays and says what turns it on; nothing to pick or pause.
    await page.evaluate(() => {
        window.app._aiStatus = { enabled: false, running: false };
        window.app._aiSettingsDialog.refresh();
    });
    assert.ok(await shown('.ai-connect-off') && !(await shown('#ai-client')) && !(await shown('.ai-connect-panel')));
    assert.ok(await page.isDisabled('#ai-pause'));
    assert.ok(!(await shown('.ai-settings-pause')), 'off: no pause');
    assert.ok(await shown('#ai-privacy'), 'what the AI app can see is there before it is turned on');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { delete window.omvDesktop; localStorage.removeItem('omv-ai-client'); });
}

async function scenario(mode) {
    const { page, errors, call } = await openApp(mode);
    const out = {};

    // ─── get_state ────────────────────────────────────────────────────
    let state = await call('get_state', {});
    assert.ok(state.ok, JSON.stringify(state));
    const [f] = state.result.files;
    assert.equal(f.mode, mode === 'lazy' ? 'lazy' : 'memory');
    assert.equal(f.rows, ROWS);
    assert.equal(f.time.kind, 'seconds');
    assert.equal(f.time.start, 0);
    assert.equal(f.time.end, (ROWS - 1) * DT);
    assert.deepEqual(f.variables.first.map(v => v.name).sort(), ['a', 'b']);
    assert.equal(state.result.plots.length, 1);
    assert.equal(state.result.plots[0].empty, true);
    assert.match(state.result.revision, /^[0-9a-f]+$/);
    const fileId = f.id;
    const plotId = state.result.plots[0].id;

    // ─── add_signal ───────────────────────────────────────────────────
    let answer = await call('add_signal', { plot: { index: 1 }, signals: [{ name: 'a' }] });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.added, [{ file: fileId, name: 'a' }]);
    answer = await call('add_signal', { plot: plotId, signals: [{ file: fileId, name: 'a' }] });
    assert.deepEqual(answer.result.already_there, [{ file: fileId, name: 'a' }]);
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'A' }] });
    assert.equal(answer.error.code, 'signal_not_found');
    assert.deepEqual(answer.error.did_you_mean, ['a']);
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'time' }] });
    assert.equal(answer.error.code, 'signal_is_time_axis');
    answer = await call('add_signal', { plot: { index: 7 }, signals: [{ name: 'a' }] });
    assert.equal(answer.error.code, 'plot_not_found');
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'a', color: 'red' }] });
    assert.equal(answer.error.code, 'invalid_arguments');

    // ─── set_analysis: Fourier ────────────────────────────────────────
    answer = await call('set_analysis', { plot: 'active', analysis: 'fft', params: { windowType: 'hann' }, wait_s: 120 });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.status, 'done', JSON.stringify(answer.result));
    assert.equal(answer.result.settings.windowType, 'hann');
    const spectrum = answer.result.result.spectra[0];
    assert.deepEqual(spectrum.signal, { file: fileId, name: 'a' });
    const top = spectrum.peaks.slice(0, 2).map(p => p.frequency).sort((x, y) => x - y);
    assert.ok(Math.abs(top[0] - 5) < 0.05 && Math.abs(top[1] - 12.5) < 0.05, `peaks at 5 and 12.5 Hz: ${JSON.stringify(spectrum.peaks.slice(0, 3))}`);
    out.fft = spectrum;

    // ─── set_analysis: histogram, then a range ────────────────────────
    answer = await call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binMode: 'count', binCount: 40 }, wait_s: 120 });
    assert.equal(answer.result?.status, 'done', JSON.stringify(answer));
    assert.equal(answer.result.result.bins.count, 40);
    assert.equal(answer.result.result.signals[0].binned, ROWS);
    out.histogram = answer.result.result;
    answer = await call('set_analysis', { plot: 'active', analysis: 'histogram', range: { start: 100, end: 200 }, wait_s: 120 });
    assert.equal(answer.result?.status, 'done', JSON.stringify(answer));
    assert.deepEqual(answer.result.range, { start: 100, end: 200 });
    assert.equal(answer.result.result.signals[0].finite, 10001, 'every row of [100 s, 200 s]');
    out.histogramRange = answer.result.result;

    // ─── get_analysis_result, cancel_analysis with nothing computing ──
    answer = await call('get_analysis_result', { plot: 'active' });
    assert.equal(answer.result?.status, 'done', JSON.stringify(answer));
    assert.equal(answer.result.analysis, 'histogram');
    assert.deepEqual(answer.result.result, out.histogramRange, 'the result on screen, as set_analysis answered it');
    answer = await call('cancel_analysis', { plot: 'active' });
    assert.equal(answer.result?.cancelled, false, JSON.stringify(answer));

    // ─── Cancel pressed in the app while the command waits ────────────
    if (mode === 'lazy') {
        await page.evaluate(() => {
            const source = [...window.app.plotManager.files.values()][0].data._duckdb.source;
            window.__hang = true;
            const hang = signal => new Promise((resolve, reject) => {
                const fail = () => { const e = new Error('cancelled'); e.name = 'AbortError'; reject(e); };
                if (signal.aborted) fail(); else signal.addEventListener('abort', fail, { once: true });
            });
            const query = source._interactiveQuery.bind(source);
            source._interactiveQuery = (sql, options = {}) => (window.__hang && options?.signal ? hang(options.signal) : query(sql, options));
            const stream = source.streamColumns.bind(source);
            source.streamColumns = (data, names, options = {}) => (window.__hang && options?.signal
                ? (async function* hung() { await hang(options.signal); })()
                : stream(data, names, options));
        });
        const pending = call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 60 }, wait_s: 120 });
        await page.waitForSelector('.analysis-computing-indicator.active .analysis-cancel-btn', { timeout: 30000 });
        await page.click('.analysis-computing-indicator.active .analysis-cancel-btn');
        answer = await pending;
        assert.equal(answer.result?.status, 'cancelled_by_user', JSON.stringify(answer));
        assert.equal(answer.result.settings.binCount, 40, 'the previous setting is back');

        // cancel_analysis runs beside the set_analysis it stops (not behind it).
        const waiting = call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 70 }, wait_s: 120 });
        await page.waitForSelector('.analysis-computing-indicator.active .analysis-cancel-btn', { timeout: 30000 });
        answer = await call('cancel_analysis', { plot: 'active' });
        assert.equal(answer.result?.cancelled, true, JSON.stringify(answer));
        assert.equal(answer.result.settings.binCount, 40, 'cancel_analysis: the previous setting is back');
        answer = await waiting;
        assert.equal(answer.result?.status, 'cancelled_by_user', JSON.stringify(answer));

        // Not done in wait_s: "computing", and get_analysis_result reads it later.
        answer = await call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 80 }, wait_s: 1 });
        assert.equal(answer.result?.status, 'computing', JSON.stringify(answer));
        assert.match(answer.result.note, /get_analysis_result/);
        answer = await call('get_analysis_result', { plot: 'active', wait_s: 0.5 });
        assert.equal(answer.result?.status, 'computing', JSON.stringify(answer));
        await page.evaluate(() => { window.__hang = false; });
        answer = await call('cancel_analysis', { plot: 'active' });
        assert.equal(answer.result?.cancelled, true, JSON.stringify(answer));
        assert.equal(answer.result.settings.binCount, 40);
        answer = await call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 80 }, wait_s: 1 });
        answer = await call('get_analysis_result', { plot: 'active', wait_s: 120 });
        assert.equal(answer.result?.status, 'done', JSON.stringify(answer));
        assert.equal(answer.result.result.bins.count, 80, 'get_analysis_result waited for the result');
        answer = await call('set_analysis', { plot: 'active', analysis: 'histogram', params: { binCount: 40 }, wait_s: 120 });
        assert.equal(answer.result?.status, 'done', JSON.stringify(answer));
    }

    // ─── Privacy level and Pause ──────────────────────────────────────
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'structure'));
    answer = await call('set_analysis', { plot: 'active', analysis: 'fft' });
    assert.equal(answer.error?.code, 'privacy_level');
    assert.ok((await call('get_state', {})).ok, 'structure still allows get_state');
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));
    await page.evaluate(() => { window.app._aiPaused = true; });
    assert.equal((await call('get_state', {})).error?.code, 'paused');
    await page.evaluate(() => { window.app._aiPaused = false; });

    // ─── Back to the time series ──────────────────────────────────────
    answer = await call('set_analysis', { plot: 'active', analysis: 'none' });
    assert.ok(answer.ok, JSON.stringify(answer));
    state = await call('get_state', { detail: 'full' });
    assert.equal(state.result.plots[0].analysis, 'none');
    assert.deepEqual(state.result.plots[0].signals.map(({ file, name }) => ({ file, name })), [{ file: fileId, name: 'a' }]);
    assert.match(state.result.plots[0].signals[0].color, /^#[0-9a-f]{6}$/i, 'full detail: its colour');
    assert.equal(state.result.plots[0].signals[0].line, 'linear');

    // ─── The view: set_x_range, undo_view ─────────────────────────────
    const near = (range, start, end) => Math.abs(range.start - start) < 1e-6 && Math.abs(range.end - end) < 1e-6;
    answer = await call('set_x_range', { plot: 'active', range: { start: 50, end: 60 } });
    assert.ok(answer.ok && near(answer.result.x_range, 50, 60), JSON.stringify(answer));
    out.xRange = answer.result.x_range;
    answer = await call('set_x_range', { plot: 'active', range: { start: 20, end: 10 } });
    assert.ok(answer.ok && near(answer.result.x_range, 10, 20), `start and end in either order: ${JSON.stringify(answer)}`);
    answer = await call('undo_view', { plot: 'active' });
    assert.ok(answer.ok && answer.result.undone, JSON.stringify(answer));
    assert.ok(near(answer.result.x_range, 50, 60), `back to the zoom before: ${JSON.stringify(answer.result)}`);
    answer = await call('set_x_range', { plot: 'active', range: { full: true } });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.ok(answer.result.x_range.start <= 0 && answer.result.x_range.end >= (ROWS - 1) * DT, `the whole signal: ${JSON.stringify(answer.result)}`);
    answer = await call('set_x_range', { plot: 'active', range: { start: 'yesterday', end: 3 } });
    assert.equal(answer.error?.code, 'invalid_arguments');

    // ─── Signals and plots: remove_signal, create_plot, clear_plot, remove_plot ─
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'b' }] });
    assert.deepEqual(answer.result.added, [{ file: fileId, name: 'b' }]);
    answer = await call('remove_signal', { plot: 'active', signal: { name: 'b' } });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.signals, [{ file: fileId, name: 'a' }]);
    answer = await call('remove_signal', { plot: 'active', signal: { name: 'b' } });
    assert.equal(answer.error?.code, 'signal_not_in_plot');
    answer = await call('create_plot', { direction: 'right' });
    assert.ok(answer.ok, JSON.stringify(answer));
    const side = answer.result.created[0];
    assert.equal(answer.result.plots.length, 2);
    assert.equal(answer.result.next_to, plotId);
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'b' }] });
    assert.equal(answer.result.plot, side, 'the new plot is the active one');
    if (mode === 'memory') {
        const pending = call('clear_plot', { plot: side });
        await answerConfirm(page, { yes: false, expect: /\bb\b/ });
        const denied = await pending;
        assert.equal(denied.error?.code, 'denied_by_user');
        assert.match(denied.error.message, /declined in the app's dialog/, 'a "no" is said as the user\'s decision');
    }
    let pendingPlot = call('clear_plot', { plot: side });
    await answerConfirm(page, { yes: true, expect: /\bb\b/ });
    answer = await pendingPlot;
    assert.ok(answer.ok && answer.result.cleared, JSON.stringify(answer));
    assert.deepEqual(answer.result.removed, [{ file: fileId, name: 'b' }]);
    answer = await call('clear_plot', { plot: side });
    assert.equal(answer.result.cleared, false, 'an empty plot: nothing asked, nothing done');
    pendingPlot = call('remove_plot', { plot: side });
    await answerConfirm(page, { yes: true });
    answer = await pendingPlot;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual(answer.result.plots, [plotId]);
    answer = await call('remove_plot', { plot: plotId });
    assert.equal(answer.error?.code, 'last_plot');
    // A grid replaces every plot: asked, since one shows a signal.
    if (mode === 'memory') {
        const pending = call('create_plot', { grid: { rows: 2, cols: 2 } });
        await answerConfirm(page, { yes: false, expect: /2 × 2/ });
        assert.equal((await pending).error?.code, 'denied_by_user');
    }
    pendingPlot = call('create_plot', { grid: { rows: 1, cols: 2 } });
    await answerConfirm(page, { yes: true, expect: /1 × 2/ });
    answer = await pendingPlot;
    assert.equal(answer.result?.plots.length, 2, JSON.stringify(answer));
    answer = await call('create_plot', { grid: { rows: 1, cols: 1 } });
    assert.equal(answer.result?.plots.length, 1, `no signal shown: not asked ${JSON.stringify(answer)}`);
    answer = await call('add_signal', { plot: { index: 1 }, signals: [{ name: 'a' }] });
    assert.ok(answer.ok, JSON.stringify(answer));

    // ─── set_plot_options: the View menu's toggles ────────────────────
    await call('add_signal', { plot: 'active', signals: [{ name: 'b' }] });
    answer = await call('set_plot_options', { plot: 'active', y2: true, log_y: true, show_gaps: true });
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual([answer.result.options.y2, answer.result.options.log_y, answer.result.options.show_gaps], [true, true, true], JSON.stringify(answer.result));
    // "a" swings below 0: the log axis drops those values, and the answer says so.
    assert.match(answer.result.note || '', /value\(s\) ≤ 0 are not drawn on the log axis/, JSON.stringify(answer.result));
    answer = await call('set_plot_options', { plot: 'active', stacked: true });
    assert.equal(answer.result.options.stacked, true);
    assert.equal(answer.result.options.y2, false, 'stacking turns the right axis off, as in the menu');
    out.options = answer.result.options;
    answer = await call('set_plot_options', { plot: 'active', log_y2: true });
    assert.equal(answer.error?.code, 'invalid_arguments', 'log_y2 needs y2');
    answer = await call('set_plot_options', { plot: 'active', stacked: true, y2: true });
    assert.equal(answer.error?.code, 'invalid_arguments');
    answer = await call('set_plot_options', { plot: 'active', stacked: false, log_y: false, show_gaps: false });
    assert.deepEqual(Object.values(answer.result.options).filter(value => value === true), [], JSON.stringify(answer.result));
    assert.equal(answer.result.options.line_shape, 'auto');
    state = await call('get_state', { detail: 'full' });
    assert.equal(state.result.plots[0].options.stacked, false);
    await call('remove_signal', { plot: 'active', signal: { name: 'b' } });

    // ─── capture_plot: what the user sees, as a PNG ───────────────────
    answer = await call('capture_plot', { plot: 'active' });
    assert.equal(answer.error?.code, 'privacy_level', 'an image shows the data: the highest level only');
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'python'));
    answer = await call('capture_plot', { plot: 'active', width: 640 });
    assert.ok(answer.ok, JSON.stringify(answer).slice(0, 400));
    assert.equal(answer.result.chart, 'plot');
    assert.equal(answer.images?.[0]?.mimeType, 'image/png');
    const png = Buffer.from(answer.images[0].data, 'base64');
    assert.equal(png.readUInt32BE(16), 640, 'a PNG 640 pixels wide');
    assert.equal(answer.result.note, undefined, 'no cursors, no note about them');
    // The cursors are drawn over the plot, not in the image: the answer says so.
    assert.ok((await call('set_cursors', { plot: 'active' })).ok);
    answer = await call('capture_plot', { plot: 'active', width: 640 });
    assert.match(answer.result.note || '', /cursors are on .* an image draws neither them nor their box/, JSON.stringify(answer.result));
    assert.ok((await call('set_cursors', { plot: 'active', enabled: false })).ok);
    answer = await call('capture_plot', { plot: 'active', chart: 'spectrum' });
    assert.equal(answer.error?.code, 'chart_not_found');
    assert.deepEqual(answer.error.charts, ['plot']);
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'results'));

    // ─── set_plot_type: a dashboard keeps the signals, a 2D plot clears ─
    answer = await call('set_plot_type', { plot: 'active', type: 'dashboard' });
    assert.ok(answer.ok && answer.result.changed, JSON.stringify(answer));
    assert.deepEqual(answer.result.signals, [{ file: fileId, name: 'a' }], 'a dashboard shows the same signals');
    answer = await call('set_plot_type', { plot: 'active', type: 'timeseries' });
    assert.deepEqual(answer.result?.signals, [{ file: fileId, name: 'a' }], JSON.stringify(answer));
    answer = await call('set_plot_type', { plot: 'active', type: 'timeseries' });
    assert.equal(answer.result.changed, false);
    if (mode === 'memory') {
        const pending = call('set_plot_type', { plot: 'active', type: 'phase2d' });
        await answerConfirm(page, { yes: false, expect: /\ba\b/ });
        assert.equal((await pending).error?.code, 'denied_by_user');
    }
    pendingPlot = call('set_plot_type', { plot: 'active', type: 'phase2d' });
    await answerConfirm(page, { yes: true, expect: /2D/ });
    answer = await pendingPlot;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.deepEqual([answer.result.type, answer.result.previous], ['phase2d', 'timeseries']);
    assert.deepEqual(answer.result.removed, [{ file: fileId, name: 'a' }]);
    assert.ok(answer.result.note, 'says add_signal does not fill it');
    out.plotType = { type: answer.result.type, signals: answer.result.signals };
    state = await call('get_state', {});
    assert.equal(state.result.plots[0].type, 'phase2d');
    answer = await call('set_plot_type', { plot: 'active', type: 'timeseries' });
    assert.ok(answer.ok && answer.result.changed, `an empty plot: not asked ${JSON.stringify(answer)}`);
    answer = await call('add_signal', { plot: 'active', signals: [{ name: 'a' }] });
    assert.ok(answer.ok, JSON.stringify(answer));

    // ─── run_python ───────────────────────────────────────────────────
    await page.evaluate(() => localStorage.setItem('omv-ai-privacy', 'python'));
    // Before Python runs there is nothing to draw.
    answer = await call('plot_python_variable', { plot: 'new', name: 'x' });
    assert.equal(answer.error?.code, 'python_not_running', JSON.stringify(answer));
    // A wrong name is said before the user is asked anything.
    answer = await call('run_python', { load: { signals: ['A'] }, code: 'pass' });
    assert.equal(answer.error?.code, 'signal_not_found', JSON.stringify(answer));
    assert.deepEqual(answer.error.did_you_mean, ['a']);
    if (mode === 'memory') {
        const pending = call('run_python', { code: 'print(1 + 1)' });
        await answerConfirm(page, { yes: false, expect: /Python/ });
        assert.equal((await pending).error?.code, 'denied_by_user');
    }
    if (havePyodide) {
        let pending = call('run_python', { code: 'print(1 + 1)', timeout_s: 300 });
        await answerConfirm(page, { yes: true, expect: /Python/ });
        answer = await pending;
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.equal(answer.result.ok, true);
        assert.equal(answer.result.stdout, '2\n');
        // Asked once per connection: no dialog from here on.
        answer = await call('run_python', { code: 'value = 3\n1 / 0' });
        assert.equal(answer.result.ok, false);
        assert.equal(answer.result.error.type, 'ZeroDivisionError');
        assert.ok(answer.result.variables.some(v => v.name === 'value'));

        // The file's signals into Python first, as the Signals… button does:
        // every row, also on the lazy file. The time axis is t, not a signal.
        answer = await call('run_python', {
            load: { signals: ['a', 'b', 'time'] },
            code: 'import numpy as np\nprint(len(t), len(sig["a"]))\n(float(np.sum(sig["a"])), float(np.sum(sig["b"])), float(t[0]), float(t[-1]), fs)',
            timeout_s: 300,
        });
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 800));
        assert.deepEqual(answer.result.loaded.signals, ['a', 'b']);
        assert.equal(answer.result.loaded.form, 'numpy');
        assert.equal(answer.result.loaded.rows, ROWS);
        assert.ok(Math.abs(answer.result.loaded.fs - 1 / DT) < 1e-6, `fs ${answer.result.loaded.fs}`);
        assert.equal(answer.result.loaded.not_loaded[0].name, 'time');
        assert.ok(answer.result.loaded.variables.sig && answer.result.loaded.variables.t);
        assert.equal(answer.result.stdout, `${ROWS} ${ROWS}\n`);
        out.python = answer.result.value;
        // "all" in pandas, with no code: only the load.
        answer = await call('run_python', { load: { signals: 'all', form: 'pandas' } });
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.equal(answer.result.loaded.form, 'pandas');
        assert.deepEqual(answer.result.loaded.signals, ['a', 'b']);
        assert.ok(answer.result.variables.some(v => v.name === 'df'));
        answer = await call('run_python', { code: 'df.shape' });
        assert.equal(answer.result.value, `(${ROWS}, 2)`);
        // get_state says what Python holds.
        state = await call('get_state', {});
        assert.deepEqual(state.result.python.loaded.map(l => [l.form, l.file, l.signals]),
            [['numpy', fileId, ['a', 'b']], ['pandas', fileId, ['a', 'b']]]);
        // ─── plot_python_variable ─────────────────────────────────────
        // A signal of sig, over the loaded time, in a new plot below.
        const plotsBefore = (await call('get_state', {})).result.plots.length;
        answer = await call('plot_python_variable', { plot: 'new', name: 'sig', column: 'a' });
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.equal(answer.result.created_plot, true);
        assert.equal(answer.result.in_plot, true);
        assert.equal(answer.result.points, ROWS);
        assert.equal(answer.result.x.kind, 'seconds');
        assert.equal(answer.result.x.start, 0);
        assert.equal(answer.result.x.end, (ROWS - 1) * DT);
        out.pyPlotY = answer.result.y;
        state = await call('get_state', {});
        assert.equal(state.result.plots.length, plotsBefore + 1, 'a plot was opened');
        const newPlot = state.result.plots.find(p => p.id === answer.result.plot);
        assert.ok(newPlot.signals.some(sg => sg.file === answer.result.signal.file && sg.name === answer.result.signal.name), JSON.stringify(newPlot));
        // A spectrum computed in Python, over its own frequency axis, in the same plot? No: its X is
        // another kind, so in a new one; x names the Python array.
        answer = await call('run_python', { code: 'spec = np.abs(np.fft.rfft(sig["a"])) / len(sig["a"])\nf = np.fft.rfftfreq(len(sig["a"]), 1 / fs)' });
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 500));
        answer = await call('plot_python_variable', { plot: 'new', name: 'spec', x: 'f' });
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.equal(answer.result.x.kind, 'other');
        assert.equal(answer.result.x.name, 'f');
        assert.equal(answer.result.points, ROWS / 2 + 1);
        assert.equal(answer.result.x.end, 50);
        // Drawn again after computing it again: in place, no new trace.
        const specPlot = answer.result.plot;
        answer = await call('run_python', { code: 'spec = spec * 2' });
        answer = await call('plot_python_variable', { plot: specPlot, name: 'spec', x: 'f' });
        assert.ok(answer.ok, JSON.stringify(answer));
        assert.equal((await call('get_state', { detail: 'full' })).result.plots.find(p => p.id === specPlot).signals.length, 1);
        // What cannot be drawn, said before anything happens.
        answer = await call('plot_python_variable', { plot: 'active', name: 'spek' });
        assert.equal(answer.error?.code, 'python_variable_not_found');
        assert.deepEqual(answer.error.did_you_mean, ['spec']);
        answer = await call('plot_python_variable', { plot: 'active', name: 'spec', x: 'nothing' });
        assert.equal(answer.error?.code, 'invalid_x');
        assert.ok(answer.error.x_choices.includes('f'), JSON.stringify(answer.error));
        answer = await call('plot_python_variable', { plot: 'active', name: 'value' });
        assert.equal(answer.error?.code, 'not_plottable', JSON.stringify(answer));
        answer = await call('plot_python_variable', { plot: 'active', name: 'sig', column: 'A' });
        assert.equal(answer.error?.code, 'python_variable_not_found');
        assert.deepEqual(answer.error.did_you_mean, ['a']);

        // ─── run_python with "script" ─────────────────────────────────
        // The code goes to a tab of its own and runs as Run runs it.
        const tabs = () => page.evaluate(() => window.app._pythonTabs().map(tab => ({ id: tab.id, name: tab.name })));
        // The editor's one empty tab takes the script, as a file opened in it does.
        const tabsBefore = await page.evaluate(() => {
            const all = window.app._pythonTabs();
            return all.length === 1 && !window.app._pythonTabText(all[0].id) ? 0 : all.length;
        });
        const scriptCode = '# spec, f: from sig (signal a of the CSV), loaded with Signals…\nspec = np.abs(np.fft.rfft(sig["a"])) / len(sig["a"])\nf = np.fft.rfftfreq(len(sig["a"]), 1 / fs)\nprint("peak", float(f[np.argmax(spec[1:]) + 1]))\nfloat(spec.sum())';
        answer = await call('run_python', { script: 'spectrum.py', code: scriptCode });
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 800));
        assert.deepEqual(answer.result.script, { name: 'spectrum.py', tab: 'new' });
        assert.match(answer.result.stdout, /^peak /);
        out.pyScript = [answer.result.stdout, answer.result.value];
        let names = await tabs();
        assert.equal(names.length, tabsBefore + 1, 'the script has a tab of its own');
        const scriptTab = names.find(tab => tab.name === 'spectrum.py');
        assert.equal(await page.evaluate(id => window.app._pythonTabText(id), scriptTab.id), scriptCode);
        assert.match(await page.evaluate(() => document.getElementById('python-dock')?.textContent || ''), /spectrum\.py/,
            'the console says the script ran');
        // The same name again: the same tab, replaced without a question.
        answer = await call('run_python', { script: 'spectrum.py', code: 'spec = spec / 2\nspec.max()' });
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 500));
        assert.equal(answer.result.script.tab, 'replaced');
        assert.equal((await tabs()).length, tabsBefore + 1);
        // A tab of the user is never written: the script takes the next free name.
        await page.evaluate(() => window.app._pythonOpenTab({ name: 'mine.py', text: 'kept = 1\n' }));
        answer = await call('run_python', { script: 'mine.py', code: 'mine = 2' });
        assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 500));
        assert.equal(answer.result.script.name, 'mine 2.py');
        assert.match(answer.result.script.note, /mine\.py/);
        names = await tabs();
        assert.equal(await page.evaluate(id => window.app._pythonTabText(id), names.find(tab => tab.name === 'mine.py').id), 'kept = 1\n');
        if (mode === 'memory') {
            // The user edits the assistant's tab: writing it again asks; No keeps their text.
            await page.evaluate(id => { window.app._pythonTab(id).code.value = '# my notes\n'; }, scriptTab.id);
            let pending = call('run_python', { script: 'spectrum.py', code: 'spec.max()' });
            await answerConfirm(page, { yes: false, expect: /spectrum\.py/ });
            assert.equal((await pending).error?.code, 'denied_by_user');
            assert.equal(await page.evaluate(id => window.app._pythonTabText(id), scriptTab.id), '# my notes\n');
            pending = call('run_python', { script: 'spectrum.py', code: 'spec.max()' });
            await answerConfirm(page, { yes: true, expect: /spectrum\.py/ });
            answer = await pending;
            assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 500));
            assert.equal(answer.result.script.tab, 'replaced');
            assert.equal(await page.evaluate(id => window.app._pythonTabText(id), scriptTab.id), 'spec.max()');
        }
        answer = await call('run_python', { script: 'spectrum.py' });
        assert.equal(answer.error?.code, 'invalid_arguments');
        answer = await call('run_python', { script: '../x.py', code: 'pass' });
        assert.equal(answer.error?.code, 'invalid_arguments');

        // Nothing that can be loaded, and neither code nor load.
        answer = await call('run_python', { load: { signals: ['time'] } });
        assert.equal(answer.error?.code, 'nothing_to_load', JSON.stringify(answer));
        answer = await call('run_python', {});
        assert.equal(answer.error?.code, 'invalid_arguments');

        if (mode === 'memory') {
            // A figure left open goes back as an image.
            answer = await call('run_python', { code: 'import matplotlib.pyplot as plt\nplt.plot([1, 2, 3])', timeout_s: 300 });
            assert.ok(answer.ok && answer.result.ok, JSON.stringify(answer).slice(0, 500));
            assert.equal(answer.result.figures, 1);
            assert.equal(answer.images?.length, 1);
            assert.equal(answer.images[0].mimeType, 'image/png');
            assert.ok(answer.images[0].data.startsWith('iVBOR'), 'a PNG, in base64');
        }
        const shown = await page.evaluate(() => document.getElementById('python-dock')?.textContent || '');
        assert.match(shown, new RegExp(CLIENT), 'the panel says who ran it');
    } else {
        console.log('e2e ai-commands: public/pyodide/ is not there (npm run fetch:pyodide), so run_python was checked up to the question only');
    }

    // ─── close_file ───────────────────────────────────────────────────
    let pending = call('close_file', { file: fileId });
    await answerConfirm(page, { yes: false, expect: new RegExp(file.name.replace('.', '\\.')) });
    assert.equal((await pending).error?.code, 'denied_by_user');
    // The datasets drawn from Python are files too: the user's own is counted.
    const ownFiles = async () => (await call('get_state', {})).result.files.filter(f => f.format !== 'python').length;
    assert.equal(await ownFiles(), 1, 'No keeps the file');
    pending = call('close_file', { file: fileId });
    await answerConfirm(page, { yes: true });
    answer = await pending;
    assert.ok(answer.ok, JSON.stringify(answer));
    assert.equal(answer.result.closed, fileId);
    assert.equal(await ownFiles(), 0);

    if (mode === 'memory') await checkConnectClients(page);

    assert.deepEqual(errors, [], `${mode}: no page errors`);
    await page.context().close();
    return out;
}

try {
    results.memory = await scenario('memory');
    console.log('e2e ai-commands: memory ok');
    results.lazy = await scenario('lazy');
    console.log('e2e ai-commands: lazy ok');

    // The same answers in both modes: every row is read on the lazy file.
    const peaks = r => r.fft.peaks.map(p => [p.frequency, p.amplitude]);
    assert.equal(results.lazy.fft.bins, results.memory.fft.bins);
    assert.equal(results.lazy.fft.resolution_hz, results.memory.fft.resolution_hz);
    peaks(results.lazy).forEach(([fr, amp], i) => {
        const [fm, am] = peaks(results.memory)[i];
        assert.equal(fr, fm, `peak ${i}: frequency`);
        assert.ok(Math.abs(amp - am) <= 1e-6 * Math.max(1, Math.abs(am)), `peak ${i}: amplitude ${amp} vs ${am}`);
    });
    assert.deepEqual(results.lazy.histogram, results.memory.histogram, 'the same bins and counts');
    assert.deepEqual(results.lazy.histogramRange, results.memory.histogramRange, 'the same bins and counts over the range');
    assert.equal(results.lazy.python, results.memory.python, 'Python is given the same numbers');
    assert.deepEqual(results.lazy.pyPlotY, results.memory.pyPlotY, 'the same values drawn from Python');
    assert.deepEqual(results.lazy.xRange, results.memory.xRange, 'the same zoom');
    assert.deepEqual(results.lazy.options, results.memory.options, 'the same options');
    assert.deepEqual(results.lazy.pyScript, results.memory.pyScript, 'the same script output');
    console.log('e2e ai-commands: memory and lazy answer the same');
} finally {
    await browser.close();
    await server.close();
}
