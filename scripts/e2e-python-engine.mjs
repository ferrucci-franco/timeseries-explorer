// Python in a real browser, from the app's own folder and nowhere else.
//
// The app's engine (window.app._pythonEngine(), src/python/python-engine.js)
// starts Pyodide in a worker and runs code in it. Every host but the app's own
// is unreachable for the whole run.
//
// 1. Opening the app downloads nothing of Python.
// 2. numpy alone: the first run loads the interpreter and that one wheel, not
//    pandas, scipy or matplotlib.
// 3. One namespace across runs; print() arrives while the code runs; pandas
//    (daily means of a dated series), scipy.signal (a filter) and matplotlib
//    (a figure as a PNG) each load when first imported and give right answers.
// 4. An exception comes back as an answer, with a traceback of the user's code
//    only; a package the app does not ship is a plain ModuleNotFoundError, with
//    no download attempted.
// 5. Stop: a loop that never ends is stopped, the page keeps answering
//    meanwhile, the run rejects with PYTHON_STOPPED, and the next run starts a
//    new interpreter whose namespace is empty.
// 6. A build without the folder says so (PYTHON_NOT_IN_BUILD) instead of
//    hanging — also when the server answers the manifest's address with a
//    page, as a development server does.
//
// Without public/pyodide/ (a checkout that never ran `npm run fetch:pyodide`)
// only part 6 runs. OMV_REQUIRE_PYODIDE=1 (CI) makes a missing folder fail.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-engine`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

import { PYODIDE_DIR, PYODIDE_MANIFEST, readPyodideManifest } from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST);
const required = /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
const manifest = existsSync(manifestPath) ? readPyodideManifest(JSON.parse(readFileSync(manifestPath, 'utf8'))) : null;
assert.ok(manifest || !required, `${path.relative(projectRoot, manifestPath)} is missing: run npm run fetch:pyodide`);

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
// No host but this machine resolves: a request to a CDN would fail, and be seen.
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

async function openApp({ route = null } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const requests = [];
    context.on('request', request => requests.push(request.url()));
    if (route) await route(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager, null, { timeout: 60000 });
    return { context, page, requests, errors };
}

// One run, with what it printed and how long it took.
function run(page, code) {
    return page.evaluate(async source => {
        const output = [];
        const started = performance.now();
        try {
            const result = await window.app._pythonEngine().run(source, { onOutput: chunk => output.push(chunk) });
            return { ...result, output, ms: performance.now() - started };
        } catch (err) {
            return { rejected: err?.code || String(err), message: String(err?.message || err), output, ms: performance.now() - started };
        }
    }, code);
}

const pythonFiles = requests => requests.filter(url => url.includes(`/${PYODIDE_DIR}/`)).map(url => url.split(`/${PYODIDE_DIR}/`)[1]);
const wheels = requests => pythonFiles(requests).filter(name => name.endsWith('.whl')).map(name => name.split('-')[0]).sort();
const foreign = requests => requests.filter(url => /^https?:/.test(url) && !url.startsWith(baseUrl));

try {
    // ── 6. A build without Python ──────────────────────────────────────────
    for (const [label, answer] of [
        ['no folder', route => route.fulfill({ status: 404, body: 'Not found' })],
        ['a page in the manifest\'s place', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>app</title>' })],
    ]) {
        const { context, page, requests, errors } = await openApp({
            route: context => context.route(`**/${PYODIDE_DIR}/**`, answer),
        });
        const out = await run(page, '1 + 1');
        assert.equal(out.rejected, 'PYTHON_NOT_IN_BUILD', `${label}: ${JSON.stringify(out)}`);
        assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'off', label);
        assert.deepEqual(pythonFiles(requests), [PYODIDE_MANIFEST], `${label}: only the manifest was asked for`);
        assert.deepEqual(errors, [], label);
        await context.close();
    }
    console.log('a build without Python says so');

    if (!manifest) {
        console.log(`e2e python-engine: public/${PYODIDE_DIR}/ is not there (npm run fetch:pyodide), so only the missing-folder path was checked`);
    } else {
        const { context, page, requests, errors } = await openApp();

        // ── 1. Nothing before the first use ────────────────────────────────
        await page.waitForLoadState('networkidle');
        assert.deepEqual(pythonFiles(requests), [], 'opening the app asks for nothing of Python');
        assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'off');
        // What the page itself asks of other hosts on opening (its visit
        // counter) is not Python's doing: only what comes after counts.
        const opened = requests.length;

        // ── 2. numpy alone ─────────────────────────────────────────────────
        const states = await page.evaluate(() => {
            window.__pyStates = [];
            window.app._pythonEngine().subscribe(state => window.__pyStates.push(state));
            return window.__pyStates;
        });
        assert.deepEqual(states, []);
        const first = await run(page, 'import numpy as np\nx = np.arange(1_000_000, dtype=float)\nfloat(x.mean())');
        assert.deepEqual({ ok: first.ok, value: first.value }, { ok: true, value: '499999.5' }, JSON.stringify(first));
        assert.deepEqual(wheels(requests), ['numpy'], 'only the wheel the code imports');
        assert.ok(first.output.some(chunk => chunk.stream === 'package' && /numpy/.test(chunk.text)), 'the package being loaded is reported');
        // Ready once started, then running for the run that was waiting for it.
        assert.deepEqual(await page.evaluate(() => window.__pyStates), ['starting', 'ready', 'running', 'ready']);
        const info = await page.evaluate(() => window.app._pythonEngine().info);
        assert.equal(info.pyodide, manifest.pyodide, 'the interpreter the build shipped');
        assert.equal(info.python, manifest.python);
        console.log(`numpy alone: ${(first.ms / 1000).toFixed(1)} s to the first answer (Pyodide ${info.pyodide}, Python ${info.python})`);

        // ── 3. One namespace, live output, the other three packages ────────
        const again = await run(page, 'float(x[-1])');
        assert.deepEqual({ ok: again.ok, value: again.value }, { ok: true, value: '999999.0' }, 'x is still there');
        assert.ok(again.ms < 2000, `a second run does not start anything again (${again.ms.toFixed(0)} ms)`);

        // The first line must arrive while the code is still running.
        const live = await page.evaluate(async () => {
            const seen = [];
            let finished = false;
            const result = await window.app._pythonEngine().run(
                'import time\nprint("one")\ntime.sleep(0.6)\nprint("tw", end="")\nprint("o é")\nNone',
                { onOutput: chunk => seen.push({ ...chunk, finished }) },
            ).finally(() => { finished = true; });
            return { result, seen };
        });
        assert.deepEqual(live.result, { ok: true, value: null }, 'None has no value to show');
        assert.equal(live.seen.filter(chunk => chunk.stream === 'stdout').map(chunk => chunk.text).join(''), 'one\ntwo é\n');
        assert.ok(live.seen.every(chunk => !chunk.finished), 'output arrives before the run ends');

        const stderr = await run(page, 'import sys\nprint("careful", file=sys.stderr)');
        assert.deepEqual(stderr.output, [{ stream: 'stderr', text: 'careful\n' }]);

        const pandas = await run(page, [
            'import pandas as pd',
            'idx = pd.date_range("2024-03-01", periods=3 * 86400, freq="s")',
            'df = pd.DataFrame({"p": np.repeat([1.0, 3.0, 5.0], 86400)}, index=idx)',
            'daily = df["p"].resample("D").mean()',
            '[str(daily.index[1].date()), daily.tolist()]',
        ].join('\n'));
        assert.deepEqual({ ok: pandas.ok, value: pandas.value }, { ok: true, value: "['2024-03-02', [1.0, 3.0, 5.0]]" }, JSON.stringify(pandas));
        assert.deepEqual(wheels(requests), ['numpy', 'pandas', 'python_dateutil', 'pytz', 'six'], 'pandas and what it needs, nothing else');

        const scipy = await run(page, [
            'from scipy import signal',
            'b, a = signal.butter(4, 0.1)',
            't = np.arange(4000)',
            'y = signal.filtfilt(b, a, np.sin(2 * np.pi * t / 400) + np.sin(2 * np.pi * t / 4))',
            // The slow tone passes, the fast one is gone.
            '[round(float(np.abs(y[500:3500] - np.sin(2 * np.pi * t[500:3500] / 400)).max()), 3), [round(float(abs(p)), 4) for p in np.roots(a)][:1]]',
        ].join('\n'));
        assert.equal(scipy.ok, true, JSON.stringify(scipy));
        const [residual] = JSON.parse(scipy.value);
        assert.ok(residual < 0.01, `the filter keeps the slow tone and removes the fast one (residual ${residual})`);

        const figure = await run(page, [
            'import io, matplotlib',
            'import matplotlib.pyplot as plt',
            'fig, ax = plt.subplots()',
            'ax.plot(t[:400], y[:400])',
            'buffer = io.BytesIO()',
            'fig.savefig(buffer, format="png")',
            'plt.close(fig)',
            'png = buffer.getvalue()',
            '[matplotlib.get_backend().lower(), png[:8].hex(), len(png) > 5000]',
        ].join('\n'));
        assert.deepEqual({ ok: figure.ok, value: figure.value }, { ok: true, value: "['agg', '89504e470d0a1a0a', True]" }, JSON.stringify(figure));
        console.log(`pandas ${(pandas.ms / 1000).toFixed(1)} s, scipy ${(scipy.ms / 1000).toFixed(1)} s, matplotlib ${(figure.ms / 1000).toFixed(1)} s on first import`);

        // ── 4. Exceptions and packages that are not there ──────────────────
        const failed = await run(page, 'def half(v):\n    return v / 0\n\nhalf(x)[0] if False else 1 / 0');
        assert.equal(failed.ok, false);
        assert.equal(failed.error.type, 'ZeroDivisionError');
        assert.match(failed.error.message, /^Traceback \(most recent call last\):\n {2}File "<console \d+>", line 4, in <module>\n {4}half\(x\)/, failed.error.message);
        assert.doesNotMatch(failed.error.message, /_pyodide/, 'no frame of Pyodide\'s own machinery');
        const after = await run(page, 'half(4.0) if False else float(x[1])');
        assert.deepEqual({ ok: after.ok, value: after.value }, { ok: true, value: '1.0' }, 'the namespace survives an exception');

        const before = requests.length;
        const missing = await run(page, 'import sklearn');
        assert.equal(missing.ok, false);
        assert.equal(missing.error.type, 'ModuleNotFoundError', JSON.stringify(missing));
        assert.deepEqual(pythonFiles(requests.slice(before)), [], 'no download is attempted for a package the app does not ship');

        // ── 5. Stop ────────────────────────────────────────────────────────
        const stopped = await page.evaluate(async () => {
            const engine = window.app._pythonEngine();
            const endless = engine.run('while True:\n    pass').then(() => 'finished', err => err.code);
            const queued = engine.run('1').then(() => 'finished', err => err.code);
            await new Promise(resolve => setTimeout(resolve, 400));
            // The page itself is not held by the loop.
            const tick = performance.now();
            await new Promise(resolve => setTimeout(resolve, 50));
            const lag = performance.now() - tick - 50;
            const state = engine.state;
            const had = engine.stop();
            return { state, had, lag, endless: await endless, queued: await queued, after: engine.state, info: engine.info };
        });
        assert.deepEqual({ ...stopped, lag: stopped.lag < 100 }, { state: 'running', had: true, lag: true, endless: 'PYTHON_STOPPED', queued: 'PYTHON_STOPPED', after: 'off', info: null }, JSON.stringify(stopped));
        const fresh = await run(page, 'x');
        assert.equal(fresh.ok, false, 'a new interpreter');
        assert.equal(fresh.error.type, 'NameError', 'whose namespace is empty');
        assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'ready');
        assert.equal(await page.evaluate(() => window.app._pythonEngine().stop()), true);
        assert.equal(await page.evaluate(() => window.app._pythonEngine().stop()), false, 'nothing left to stop');

        assert.deepEqual(foreign(requests.slice(opened)), [], 'Python asked nothing of another host');
        assert.deepEqual(errors, []);
        await context.close();
        console.log('one namespace, live output, the four packages on demand, clean tracebacks, Stop');
    }
    console.log('e2e python-engine: ok');
} finally {
    await browser.close();
    await server.close();
}
