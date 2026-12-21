// `pip install` in the Python console, in a real browser
// (src/app/methods/python-panel-methods.js, src/python/python-runtime.js):
//
//  1. Nothing is asked of another server until the user says yes: the first
//     `pip install` shows a notice that names the three hosts; Cancel
//     downloads nothing and the notice comes back the next time; a yes is
//     remembered.
//  2. A package written only in Python comes from Python's package index; a
//     package Pyodide builds comes from the folder Pyodide publishes, by the
//     list the app ships (catalogue.json), checked against its hash, with
//     what it needs still taken from the app (numpy).
//  3. `pip list` tells what the app has from what pip brought; so does the
//     note on this Python (a click on its state), until Python restarts.
//  4. What cannot be done says why: a package with compiled parts and no
//     build for the browser, a name that does not exist, a server that does
//     not answer, an option or a command this pip does not have.
//  5. Stop stops a download. What was installed is gone after a restart.
//  6. The desktop app, which works without the internet, says so and asks
//     nothing.
//
// The three hosts are stood in for here: the browser this runs in reaches
// none (every name but 127.0.0.1 fails to resolve), so a request the app
// should not make fails loudly.
//
// Needs public/pyodide/ (`npm run fetch:pyodide`): without it nothing here can
// run, which OMV_REQUIRE_PYODIDE=1 (CI) makes a failure.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:python-pip`.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

import {
    PYODIDE_CATALOGUE,
    PYODIDE_DIR,
    PYODIDE_MANIFEST,
    PYODIDE_REMOTE_HOST,
    PYPI_FILES_HOST,
    PYPI_HOST,
    pyodideRemote,
    readPyodideManifest,
} from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(projectRoot, 'public', PYODIDE_DIR, PYODIDE_MANIFEST);
const required = /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
const manifest = existsSync(manifestPath) ? readPyodideManifest(JSON.parse(readFileSync(manifestPath, 'utf8'))) : null;
assert.ok(manifest || !required, `${path.relative(projectRoot, manifestPath)} is missing: run npm run fetch:pyodide`);
if (!manifest) {
    console.log(`e2e python-pip: public/${PYODIDE_DIR}/ is not there (npm run fetch:pyodide): nothing checked`);
    process.exit(0);
}
assert.deepEqual(manifest.tools?.map(tool => tool.name), ['micropip'], 'the build ships micropip, which pip install runs');
assert.ok(!manifest.packages.some(entry => entry.name === 'micropip'), 'and does not list it as a library');
assert.ok(manifest.files[PYODIDE_CATALOGUE], 'the build ships the list of what Pyodide publishes');

// ─── Stand-ins: two packages on "PyPI", one in "Pyodide's folder" ──────────

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
/** A wheel: one module, and the three files that make it a package. */
function wheel(name, version, module, source, requires = []) {
    const info = `${name.replace(/-/g, '_')}-${version}.dist-info`;
    const metadata = ['Metadata-Version: 2.1', `Name: ${name}`, `Version: ${version}`, ...requires.map(item => `Requires-Dist: ${item}`), '', ''].join('\n');
    const bytes = Buffer.from(zipSync({
        [`${module}/__init__.py`]: strToU8(source),
        [`${info}/METADATA`]: strToU8(metadata),
        [`${info}/WHEEL`]: strToU8('Wheel-Version: 1.0\nGenerator: e2e\nRoot-Is-Purelib: true\nTag: py3-none-any\n'),
        [`${info}/RECORD`]: strToU8(''),
    }));
    return { file: `${name.replace(/-/g, '_')}-${version}-py3-none-any.whl`, bytes, sha256: sha256(bytes) };
}
const demo = wheel('omvdemo', '1.2.3', 'omvdemo', '__version__ = "1.2.3"\n\ndef double(x):\n    return 2 * x\n');
// Built "by Pyodide": its module is not named like it, and it needs numpy.
const built = wheel('omv-built', '2.0.0', 'omvbuilt', 'import numpy\n\ndef total():\n    return int(numpy.arange(5).sum())\n');
const remote = pyodideRemote(manifest.pyodide);
const catalogue = {
    pyodide: manifest.pyodide,
    remote,
    packages: {
        'omv-built': {
            name: 'omv-built', version: '2.0.0', file_name: built.file, sha256: built.sha256,
            install_dir: 'site', package_type: 'package', imports: ['omvbuilt'], depends: ['numpy'], unvendored_tests: false,
        },
    },
};
const simple = (name, files) => JSON.stringify({
    meta: { 'api-version': '1.1' },
    name,
    versions: [...new Set(files.map(file => file.version))],
    files: files.map(file => ({
        filename: file.file, url: `https://${PYPI_FILES_HOST}/packages/e2e/${file.file}`, hashes: file.sha256 ? { sha256: file.sha256 } : {},
        'requires-python': '>=3.8', yanked: false, size: file.bytes?.length ?? 1000, 'upload-time': '2026-01-01T00:00:00.000000Z',
    })),
});
const INDEX = {
    // What the app asks to tell "no such package" from "no way to ask".
    pip: simple('pip', []),
    omvdemo: simple('omvdemo', [{ ...demo, version: '1.2.3' }]),
    // Only a build for another machine, and its source: nothing for a browser.
    omvcompiled: simple('omvcompiled', [
        { file: 'omvcompiled-1.0-cp314-cp314-manylinux_2_17_x86_64.whl', version: '1.0' },
        { file: 'omvcompiled-1.0.tar.gz', version: '1.0' },
    ]),
};
const cors = { 'access-control-allow-origin': '*' };

const server = await createServer({ root: projectRoot, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const idle = (page, timeout = 180000) => page.waitForFunction(() => window.app._pythonEngine().state === 'ready', null, { timeout });
const consoleText = page => page.locator('.python-console-out').innerText();
/** What the console said since `mark` (a length of its text). */
const since = async (page, mark) => (await consoleText(page)).slice(mark);
const type = async (page, text) => {
    await page.locator('.python-input').fill(text);
    await page.locator('.python-input').press('Enter');
};

/**
 * A page with the panel open and the three hosts stood in for.
 * `net.mode`: 'ok', 'down' (no host answers) or 'hang' (a wheel never comes).
 */
async function open({ language = 'en' } = {}) {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 }, locale: language });
    const net = { mode: 'ok', asked: [], hung: [] };
    const foreign = async (route, answer) => {
        net.asked.push(route.request().url());
        if (net.mode === 'down') return route.abort('internetdisconnected');
        return answer();
    };
    await context.route(`https://${PYPI_HOST}/**`, route => foreign(route, () => {
        const name = /^\/simple\/([^/]+)\/$/.exec(new URL(route.request().url()).pathname)?.[1];
        if (!name || !INDEX[name]) return route.fulfill({ status: 404, headers: cors, body: 'Not Found' });
        return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/vnd.pypi.simple.v1+json' }, body: INDEX[name] });
    }));
    await context.route(`https://${PYPI_FILES_HOST}/**`, route => foreign(route, () => {
        if (net.mode === 'hang') return net.hung.push(route);
        if (!route.request().url().endsWith(`/${demo.file}`)) return route.fulfill({ status: 404, headers: cors, body: 'Not Found' });
        return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/octet-stream' }, body: demo.bytes });
    }));
    await context.route(`https://${PYODIDE_REMOTE_HOST}/**`, route => foreign(route, () => {
        if (route.request().url() !== `${remote}/${built.file}`) return route.fulfill({ status: 404, headers: cors, body: 'Not Found' });
        return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/octet-stream' }, body: built.bytes });
    }));
    // The list the build ships has hundreds of real packages; here, one made up.
    await context.route(`${baseUrl}${PYODIDE_DIR}/${PYODIDE_CATALOGUE}`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(catalogue) }));
    const requests = [];
    context.on('request', request => requests.push(request.url()));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
    if (language !== 'en') await page.evaluate(code => window.app.setLanguage(code), language);
    // What the page asks for by itself is asked by now.
    await page.waitForLoadState('networkidle');
    const opened = requests.length;
    await page.click('#python-btn');
    await idle(page);
    /** Every address another host was asked for since the panel opened. */
    const others = () => requests.slice(opened).filter(url => /^https?:/.test(url) && !url.startsWith(baseUrl));
    /** Types a line, waits for Python to be done with it, and gives what the console said. */
    const say = async (text, wanted) => {
        const mark = (await consoleText(page)).length;
        await type(page, text);
        if (wanted) await page.waitForFunction(([from, piece]) => document.querySelector('.python-console-out').innerText.slice(from).includes(piece), [mark, wanted], { timeout: 180000 });
        await idle(page);
        return since(page, mark);
    };
    return { context, page, net, errors, others, say };
}
// The notice that is up: one that was answered fades for a moment before it leaves the page.
const notice = page => page.locator('.modal-overlay.show .python-pip-notice');
const hosts = urls => [...new Set(urls.map(url => new URL(url).host))].sort();

try {
    const { context, page, net, errors, others, say } = await open();

    // ── Before any yes: what Python has, and how to add to it ──
    let said = await say('import omvbuilt', 'pip install');
    assert.match(said, /ModuleNotFoundError: No module named 'omvbuilt'/);
    assert.match(said, /“omvbuilt” is not included in this Python\. It has numpy, pandas, scipy, matplotlib and the standard library\. To add it, type: pip install omv-built/,
        'a module of a package Pyodide builds: the package by its own name');
    said = await say('import omvdemo', 'pip install');
    assert.match(said, /If it is a package written only in Python, this may add it: pip install omvdemo/, 'any other module: by its own name, as a maybe');
    said = await say('import numpy.nothing_here', 'ModuleNotFoundError');
    assert.doesNotMatch(said, /pip install/, 'a module missing inside a package that is there is a typo, not something to install');
    await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    const note = await page.locator('.python-info').innerText();
    assert.match(note, /To add another package, type pip install name in the console: it is downloaded from the internet\./);
    assert.doesNotMatch(note, /micropip/, 'the note lists the libraries, not the tool');
    await page.keyboard.press('Escape');

    // What this pip does not do says so, and asks nobody.
    assert.match(await say('pip uninstall numpy', 'Here pip'), /Here pip installs and lists, nothing else \(“pip uninstall” is not available\)\. Type pip install name, or pip list\./);
    assert.match(await say('pip install -U numpy', 'Options'), /Options such as “-U” are not available here\. Type: pip install name/);
    assert.match(await say('pip install', 'Say what'), /Say what to install: pip install name/);
    assert.match(await say('pip install ./local.whl', 'is not the name'), /“\.\/local\.whl” is not the name of a package\./);
    assert.equal(await notice(page).count(), 0, 'none of them shows the notice');
    // A variable named pip is Python's.
    await say('pip = 3');
    assert.match(await say('pip + 1', '4'), /\n4\n/);
    await say('del pip');
    assert.deepEqual(others(), [], 'nothing was asked of another host so far');

    // ── The notice ──
    let mark = (await consoleText(page)).length;
    await type(page, 'pip install omvdemo');
    await notice(page).waitFor();
    const noticeText = await notice(page).innerText();
    assert.match(noticeText, /Download a Python package\?/);
    for (const host of [PYPI_HOST, PYPI_FILES_HOST, PYODIDE_REMOTE_HOST]) assert.ok(noticeText.includes(host), `the notice names ${host}`);
    assert.match(noticeText, /the names of the packages you ask for — not your data, and not your code/);
    assert.match(noticeText, /It stays until Python restarts/);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.python-pip-notice .modal-message')).whiteSpace), 'pre-line', 'its paragraphs are paragraphs');
    await page.click('.python-pip-notice .modal-btn-cancel');
    await page.waitForFunction(from => document.querySelector('.python-console-out').innerText.slice(from).includes('Nothing was downloaded.'), mark);
    assert.deepEqual(others(), [], 'Cancel: nothing was asked of another host');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.pip.ok')), null, 'and a no is not remembered');
    assert.match(await say('import omvdemo', 'ModuleNotFoundError'), /No module named 'omvdemo'/);

    // Escape is a no too; then a yes.
    await type(page, 'pip install omvdemo');
    await notice(page).waitFor();
    // At once: the keys are the notice's, not the console's, from the start.
    await page.keyboard.press('Escape');
    await notice(page).waitFor({ state: 'detached' });
    assert.deepEqual(others(), []);
    await page.waitForFunction(() => document.activeElement === document.querySelector('.python-input'), null, { timeout: 5000 });
    mark = (await consoleText(page)).length;
    await type(page, 'pip install omvdemo');
    await notice(page).waitFor();
    await page.click('.python-pip-notice .modal-btn-confirm');
    await page.waitForFunction(from => document.querySelector('.python-console-out').innerText.slice(from).includes('Installed: omvdemo 1.2.3. It stays until Python restarts.'), mark, { timeout: 180000 });
    await idle(page);
    said = await since(page, mark);
    assert.match(said, /Successfully installed omvdemo-1\.2\.3/, 'what pip itself says is in the console');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv.python.pip.ok')), '1', 'the yes is remembered');
    assert.deepEqual(hosts(others()), [PYPI_FILES_HOST, PYPI_HOST].sort(), 'a package written in Python: the index and its files, nothing else');
    assert.ok(others().includes(`https://${PYPI_HOST}/simple/omvdemo/`) && others().includes(`https://${PYPI_FILES_HOST}/packages/e2e/${demo.file}`));
    assert.match(await say('import omvdemo; omvdemo.double(21)', '42'), /\n42\n/, 'and it is there to import');
    console.log('the notice: nothing asked before a yes; a package from the index');

    // ── A package Pyodide builds: from its folder, by the app's list ──
    mark = (await consoleText(page)).length;
    const before = others().length;
    await type(page, 'pip install omv-built');
    await page.waitForFunction(from => document.querySelector('.python-console-out').innerText.slice(from).includes('Installed: omv-built 2.0.0.'), mark, { timeout: 180000 });
    await idle(page);
    assert.equal(await notice(page).count(), 0, 'no notice the second time');
    assert.deepEqual(others().slice(before), [`${remote}/${built.file}`], 'one file, from the folder Pyodide publishes: numpy came from the app');
    said = await since(page, mark);
    assert.doesNotMatch(said, /Installed:[^\n]*numpy/, 'what the app ships is not what pip brought');
    assert.match(await say('import omvbuilt; omvbuilt.total()', '10'), /\n10\n/, 'it runs, with the app\'s numpy');
    // Asked for again: nothing to do, and nothing downloaded.
    const again = others().length;
    assert.match(await say('pip install omv-built', 'Nothing to install'), /Nothing to install: it is already there\./);
    assert.deepEqual(others().slice(again), []);

    // ── pip list ──
    said = await say('pip list', 'Installed with pip');
    const numpy = manifest.packages.find(entry => entry.name === 'numpy');
    const [shipped, added] = said.split('Installed with pip (until Python restarts):');
    assert.ok(added, 'the two lists');
    assert.match(shipped, /Included in the app:/);
    assert.match(shipped, new RegExp(`numpy\\s+${numpy.version.replace(/\./g, '\\.')}\\n`));
    for (const entry of manifest.packages) assert.ok(shipped.includes(entry.name), `${entry.name} is listed, loaded or not`);
    assert.match(added, /omv-built\s+2\.0\.0\n/);
    assert.match(added, /omvdemo\s+1\.2\.3\n/);
    assert.doesNotMatch(said, /micropip/);
    assert.doesNotMatch(added, /numpy/);
    // The note on this Python lists them too, under what the app ships.
    await page.click('.python-status');
    await page.waitForSelector('.python-info-added:not([hidden])');
    const addedNote = await page.locator('.python-info-added').innerText();
    assert.match(addedNote, /Added in this session with pip/i);
    assert.match(addedNote, /omv-built 2\.0\.0/);
    assert.match(addedNote, /omvdemo 1\.2\.3/);
    assert.doesNotMatch(addedNote, /numpy|micropip/);
    await page.keyboard.press('Escape');
    console.log('a package Pyodide builds comes from its folder, numpy from the app; pip list, and the note on this Python');

    // ── What cannot be installed says why ──
    said = await say('pip install omvcompiled', 'cannot be installed here');
    assert.match(said, /“omvcompiled” cannot be installed here: it has compiled parts and no build for Python in the browser\. What can be installed: packages written only in Python, and the ones Pyodide builds\./);
    said = await say('pip install omvnothing', 'There is no package');
    assert.match(said, /There is no package named “omvnothing” in Python’s package index\./);
    net.mode = 'down';
    said = await say('pip install omvother', 'The download did not work');
    assert.match(said, /The download did not work: the server could not be reached\. Check the connection and try again\./);
    assert.doesNotMatch(said, /There is no package named/, 'no answer is not "no such package"');
    net.mode = 'ok';
    assert.match(await say('omvdemo.double(4) + omvbuilt.total()', '18'), /\n18\n/, 'Python is as it was after each of them');
    console.log('compiled parts, no such name, no network: each says so');

    // ── Stop stops a download ──
    net.mode = 'hang';
    mark = (await consoleText(page)).length;
    // Another version: the file has to be asked for.
    INDEX.omvlater = simple('omvlater', [{ ...demo, file: 'omvlater-1.0-py3-none-any.whl', version: '1.0' }]);
    await type(page, 'pip install omvlater');
    await page.waitForFunction(() => window.app._pythonEngine().state === 'running');
    await assert.doesNotReject(() => page.waitForFunction(() => !document.querySelector('.python-btn-stop').disabled));
    while (!net.hung.length) await page.waitForTimeout(50);
    await page.click('.python-btn-stop');
    await page.waitForFunction(() => window.app._pythonEngine().state === 'off');
    net.mode = 'ok';
    for (const route of net.hung.splice(0)) await route.abort().catch(() => {});
    await page.waitForFunction(from => document.querySelector('.python-console-out').innerText.slice(from).includes('Python stopped.'), mark);
    said = await since(page, mark);
    assert.equal(said.split('Python stopped.').length - 1, 1, 'said once');
    assert.doesNotMatch(said, /Installed:|could not/, 'and nothing else: a stop is not a failure of pip');
    // Stopping ends that Python: the next line starts a new one, without
    // what pip brought.
    said = await say('import omvdemo', 'ModuleNotFoundError');
    assert.match(said, /No module named 'omvdemo'/, 'after a restart Python has what the app ships');
    said = await say('pip list', 'Installed with pip');
    assert.match(said, /Installed with pip: nothing\./);
    // Installed again without a notice: the yes was remembered.
    said = await say('pip install omvdemo', 'Installed: omvdemo 1.2.3.');
    assert.equal(await notice(page).count(), 0);
    // Restart starts the console again with the new Python.
    await page.click('.python-btn-restart');
    await page.waitForFunction(() => /^Starting Python…[^\n]*\nPython [\d.]+ ready/.test(document.querySelector('.python-console-out').innerText), null, { timeout: 180000 });
    await idle(page);
    assert.match(await say('import omvdemo', 'ModuleNotFoundError'), /No module named 'omvdemo'/, 'and gone after Restart');
    // And from the note: this Python has nothing pip added (the note's own
    // question is answered before this one, asked after it).
    await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    await page.evaluate(() => window.app._pythonEngine().pip({ action: 'list', loaded: true }));
    assert.equal(await page.locator('.python-info-added').isHidden(), true, 'nothing added after a restart');
    assert.equal(await page.evaluate(() => window.app._pythonEngine().state), 'ready');
    await page.keyboard.press('Escape');
    console.log('Stop stops a download; a restart leaves what the app ships');

    // ── micropip in code, as a script or the assistant writes it ──
    // Only `pip install` read the app's list, before micropip first read
    // the lock: `await micropip.install("statsmodels")` in code looked for a
    // Pyodide build on the index alone ("Can't find a pure Python 3 wheel").
    {
        const fetched = others().length;
        said = await say('import micropip; await micropip.install("omv-built"); import omvbuilt; omvbuilt.total()', '10');
        assert.match(said, /\n10\n/, 'a package Pyodide builds, installed by micropip in code');
        assert.doesNotMatch(said, /pure Python 3 wheel/);
        assert.deepEqual(others().slice(fetched), [`${remote}/${built.file}`], 'from the folder Pyodide publishes, by the app\'s list');
        // A new Python for what follows, without it.
        await page.click('.python-btn-restart');
        await page.waitForFunction(() => /^Starting Python…[^\n]*\nPython [\d.]+ ready/.test(document.querySelector('.python-console-out').innerText), null, { timeout: 180000 });
        await idle(page);
    }
    console.log('micropip in code finds the packages Pyodide builds');

    // ── The desktop app works without the internet ──
    const asked = others().length;
    await page.evaluate(() => { window.app.capabilities = { ...window.app.capabilities, isDesktop: true }; });
    said = await say('pip install omvdemo', 'The desktop app');
    assert.match(said, /The desktop app works without the internet, so pip cannot download anything in it\. This Python has numpy, pandas, scipy, matplotlib and the standard library\./);
    assert.equal(await notice(page).count(), 0);
    said = await say('import omvbuilt', 'is not included');
    assert.doesNotMatch(said, /pip install/, 'and a missing module is not answered with a pip that cannot work');
    assert.match(await say('pip list', 'Installed with pip'), /Included in the app:/, 'pip list needs no network');
    await page.click('.python-status');
    await page.waitForSelector('.python-info:not([hidden])');
    assert.match(await page.locator('.python-info').innerText(), /The desktop app works without the internet: pip install is not available in it\./);
    await page.keyboard.press('Escape');
    assert.deepEqual(others().slice(asked), [], 'nothing asked of another host');
    console.log('the desktop app says pip cannot download there');

    assert.deepEqual(hosts(others()), [PYODIDE_REMOTE_HOST, PYPI_FILES_HOST, PYPI_HOST].sort(), 'in all: the three hosts the notice names, and no other');
    assert.deepEqual(errors, []);
    await context.close();

    // ── In another language ──
    {
        const { context: spanish, page: pagina, others: otros, errors: errores } = await open({ language: 'es' });
        const from = (await consoleText(pagina)).length;
        await type(pagina, 'pip install omvdemo');
        await notice(pagina).waitFor();
        const text = await notice(pagina).innerText();
        assert.match(text, /¿Descargar un paquete de Python\?/, 'a new browser has not said yes');
        assert.match(text, /Descargar e instalar/);
        await pagina.click('.python-pip-notice .modal-btn-cancel');
        await pagina.waitForFunction(mark => document.querySelector('.python-console-out').innerText.slice(mark).includes('No se descargó nada.'), from);
        assert.deepEqual(otros(), []);
        assert.deepEqual(errores, []);
        await spanish.close();
    }
    console.log('e2e python-pip: ok');
} finally {
    await browser.close();
    await server.close();
}
