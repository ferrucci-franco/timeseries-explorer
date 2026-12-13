// The build step that puts Python inside the app, and the rules the app uses
// to find it. Offline: a local server stands in for Pyodide's CDN, and a
// made-up package for the npm one.
//
//   node scripts/test-fetch-pyodide.mjs
//
// Checked: the packages shipped are the four the app names and everything
// they depend on; the interpreter is copied and the wheels downloaded into one
// folder; the lock the app ships lists only what is there; the manifest is
// written last and lists every file with its hash; a second build downloads
// nothing; a changed wheel is fetched again; what is no longer needed is
// removed; a wheel that is not the published one is refused; a failed
// download stops a release build but only warns a local one, and leaves no
// manifest; a local folder can stand in for the CDN; the real package's lock
// has what the build needs; and every build that ships the app is wired.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    PYODIDE_CATALOGUE,
    PYODIDE_CORE_FILES,
    PYODIDE_DIR,
    PYODIDE_LOCK,
    PYODIDE_MANIFEST,
    PYODIDE_PACKAGES,
    PYODIDE_TOOLS,
    catalogueEntries,
    normalisedPackage,
    packageCatalogue,
    packageClosure,
    packageOfModule,
    pyodideIndexUrl,
    pyodideRemote,
    readPyodideManifest,
    trimmedLock,
} from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(projectRoot, 'scripts', 'fetch-pyodide.mjs');
const require = createRequire(import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
let checks = 0;
const check = async (label, fn) => { await fn(); checks++; };

// ─── A made-up Pyodide: four core files, eight wheels, one lock ───────────

const wheelBytes = name => Buffer.from(`wheel of ${name}\n`.repeat(40));
const wheelFile = name => `${name.replace(/-/g, '_')}-1.0-py3-none-any.whl`;
const DEPENDS = {
    numpy: [],
    pandas: ['numpy', 'python-dateutil'],
    'python-dateutil': ['six'],
    six: [],
    scipy: ['numpy'],
    matplotlib: ['numpy', 'pillow'],
    pillow: [],
    // What `pip install` runs: shipped, and not listed as a library.
    micropip: [],
    // In the published lock, in no closure of ours: must not be shipped.
    'scikit-learn': ['numpy', 'scipy'],
};
// The module a package brings is not always named like it.
const IMPORTS = { 'scikit-learn': ['sklearn'], 'python-dateutil': ['dateutil'], pillow: ['PIL'] };
const fakeLock = {
    info: { python: '3.99.1', arch: 'wasm32' },
    packages: Object.fromEntries(Object.entries(DEPENDS).map(([name, depends]) => [name, {
        name, version: '1.0', depends, file_name: wheelFile(name), sha256: sha256(wheelBytes(name)), imports: IMPORTS[name] || [name.replace(/-/g, '_')],
    }])),
};
const SHIPPED = ['matplotlib', 'numpy', 'pandas', 'pillow', 'python-dateutil', 'scipy', 'six'];
// The libraries and the tools, as the build ships them.
const ALL_SHIPPED = [...SHIPPED, ...PYODIDE_TOOLS].sort();

// ─── The rules the app runs in the browser ────────────────────────────────

await check('closure', () => {
    assert.deepEqual(packageClosure(fakeLock, PYODIDE_PACKAGES), SHIPPED, 'the four, what they need, and what that needs; sorted');
    assert.deepEqual(packageClosure(fakeLock, ['numpy']), ['numpy']);
    assert.deepEqual(packageClosure(fakeLock, []), []);
    assert.throws(() => packageClosure(fakeLock, ['numpy', 'tensorflow']), /no package "tensorflow"/, 'a name the lock does not have is an error, not a silent gap');
    assert.throws(() => packageClosure({ packages: { a: { depends: ['b'] } } }, ['a']), /no package "b"/, 'so is a dependency it does not have');
    // A cycle ends.
    assert.deepEqual(packageClosure({ packages: { a: { depends: ['b'] }, b: { depends: ['a'] } } }, ['a']), ['a', 'b']);
});

await check('trimmed lock', () => {
    const trimmed = trimmedLock(fakeLock, PYODIDE_PACKAGES);
    assert.deepEqual(Object.keys(trimmed.packages).sort(), SHIPPED, 'only what the app ships');
    assert.deepEqual(trimmed.info, fakeLock.info, 'the rest of the lock is kept');
    assert.deepEqual(trimmed.packages.pandas, fakeLock.packages.pandas, 'entries are the published ones');
    assert.ok(fakeLock.packages['scikit-learn'], 'the published lock is not changed');
});

await check('the catalogue: what is published and not shipped', () => {
    assert.deepEqual(PYODIDE_TOOLS, ['micropip']);
    const catalogue = packageCatalogue(fakeLock, ALL_SHIPPED, '1.2.3');
    assert.equal(catalogue.pyodide, '1.2.3');
    assert.equal(catalogue.remote, 'https://cdn.jsdelivr.net/pyodide/v1.2.3/full');
    assert.deepEqual(Object.keys(catalogue.packages), ['scikit-learn'], 'everything the app does not ship, and nothing it ships');
    assert.deepEqual(catalogue.packages['scikit-learn'], fakeLock.packages['scikit-learn'], 'entries are the published ones: their hash is what the download is checked against');
    assert.equal(Object.keys(packageCatalogue(fakeLock, [], '1').packages).length, Object.keys(DEPENDS).length);
    assert.deepEqual(packageCatalogue(null, [], '1').packages, {});

    // What a running Pyodide is told: each file by its whole URL.
    const known = { numpy: {}, scipy: {} };
    const entries = catalogueEntries(catalogue, known);
    assert.deepEqual(Object.keys(entries), ['scikit-learn']);
    assert.equal(entries['scikit-learn'].file_name, `https://cdn.jsdelivr.net/pyodide/v1.2.3/full/${wheelFile('scikit-learn')}`);
    assert.equal(entries['scikit-learn'].sha256, fakeLock.packages['scikit-learn'].sha256);
    assert.deepEqual(entries['scikit-learn'].depends, ['numpy', 'scipy'], 'what it needs is still resolved by name: numpy and scipy come from the app');
    assert.equal(catalogue.packages['scikit-learn'].file_name, wheelFile('scikit-learn'), 'the catalogue itself is not changed');
    assert.deepEqual(catalogueEntries(catalogue, { 'scikit-learn': {} }), {}, 'a package Pyodide already knows keeps its own entry');
    assert.deepEqual(catalogueEntries({ ...catalogue, remote: 'http://example.org' }, {}), {}, 'only over https');
    assert.deepEqual(catalogueEntries({ ...catalogue, remote: '' }, {}), {});
    assert.deepEqual(catalogueEntries(null, {}), {});
    assert.deepEqual(catalogueEntries({ remote: 'https://example.org/', packages: { a: { file_name: '../a.whl' }, b: { file_name: 'x/b.whl' }, c: {}, d: { file_name: 'd.whl' } } }, {}),
        { d: { file_name: 'https://example.org/d.whl' } }, 'a file name is a name, not a path');

    // The package of a module that is missing.
    assert.equal(packageOfModule(catalogue, 'sklearn'), 'scikit-learn');
    assert.equal(packageOfModule(catalogue, 'numpy'), '', 'not in the catalogue: the app ships it');
    assert.equal(packageOfModule(catalogue, ''), '');
    assert.equal(packageOfModule(null, 'sklearn'), '');
    const two = { packages: { 'yaml-tests': { name: 'yaml-tests', imports: ['yaml'] }, pyyaml: { name: 'pyyaml', imports: ['yaml', '_yaml'] }, yaml: { name: 'YAML', imports: ['yaml'] } } };
    assert.equal(packageOfModule(two, 'yaml'), 'YAML', 'the package named like the module first');
    delete two.packages.yaml;
    assert.equal(packageOfModule(two, 'yaml'), 'pyyaml', 'then the shortest name: not its tests');
    assert.equal(normalisedPackage('Scikit_Learn'), 'scikit-learn');
    assert.equal(normalisedPackage('python.dateutil'), 'python-dateutil');
    assert.equal(normalisedPackage(null), '');
});

await check('where the app looks', () => {
    assert.equal(PYODIDE_DIR, 'pyodide');
    assert.equal(pyodideIndexUrl('https://example.org/app/index.html'), 'https://example.org/app/pyodide/', 'absolute, next to the page, with the slash Pyodide wants');
    assert.equal(pyodideIndexUrl('http://127.0.0.1:5173/'), 'http://127.0.0.1:5173/pyodide/');
    assert.equal(pyodideIndexUrl('https://example.org/app/?file=x#y'), 'https://example.org/app/pyodide/');
    assert.equal(pyodideIndexUrl(''), null, 'no page URL, no guess');
    assert.equal(pyodideIndexUrl('not a url'), null);
    assert.equal(pyodideRemote('1.2.3'), 'https://cdn.jsdelivr.net/pyodide/v1.2.3/full');
});

await check('manifest reader', () => {
    const files = Object.fromEntries([...PYODIDE_CORE_FILES, PYODIDE_LOCK].map(name => [name, { bytes: 1, sha256: 'x' }]));
    const good = { pyodide: '1.2.3', python: '3.99.1', packages: [{ name: 'numpy', version: '1.0' }], files };
    assert.equal(readPyodideManifest(good), good);
    for (const notAManifest of [null, undefined, '<!doctype html>', 42, {}, { ...good, pyodide: '' }, { ...good, files: null }, { ...good, packages: 'numpy' }]) {
        assert.equal(readPyodideManifest(notAManifest), null, `${JSON.stringify(notAManifest)?.slice(0, 40)} is no manifest`);
    }
    for (const name of [...PYODIDE_CORE_FILES, PYODIDE_LOCK]) {
        const { [name]: _gone, ...rest } = files;
        assert.equal(readPyodideManifest({ ...good, files: rest }), null, `without ${name} Python cannot start`);
    }
});

// ─── The build step, against a stand-in server ────────────────────────────

const work = mkdtempSync(path.join(os.tmpdir(), 'omv-pyodide-'));
const coreDir = path.join(work, 'core');
const outDir = path.join(work, 'out');
const mirrorDir = path.join(work, 'mirror');
mkdirSync(coreDir);
mkdirSync(mirrorDir);
writeFileSync(path.join(coreDir, 'package.json'), JSON.stringify({ name: 'pyodide', version: '9.9.9' }));
writeFileSync(path.join(coreDir, PYODIDE_LOCK), JSON.stringify(fakeLock));
const coreBytes = name => Buffer.from(`core file ${name}\n`.repeat(20));
for (const name of PYODIDE_CORE_FILES) writeFileSync(path.join(coreDir, name), coreBytes(name));
for (const name of Object.keys(DEPENDS)) writeFileSync(path.join(mirrorDir, wheelFile(name)), wheelBytes(name));

const requests = [];
let mode = 'ok';
const server = http.createServer((req, res) => {
    requests.push(req.url);
    const name = Object.keys(DEPENDS).find(candidate => req.url === `/${wheelFile(candidate)}`);
    if (mode === 'missing' || !name) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/zip' });
    res.end(mode === 'other' && name === 'scipy' ? Buffer.from('some other file') : wheelBytes(name));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const remote = `http://127.0.0.1:${server.address().port}`;

// Asynchronous on purpose: the stand-in server lives in this process, and a
// synchronous spawn would stop it from answering the script it is waiting on.
function run(env = {}, args = []) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, ...args], {
            env: {
                ...process.env,
                OMV_PYODIDE_OUT: outDir,
                OMV_PYODIDE_CORE: coreDir,
                OMV_PYODIDE_REMOTE: remote,
                OMV_REQUIRE_PYODIDE: '',
                NO_PROXY: '127.0.0.1,localhost',
                no_proxy: '127.0.0.1,localhost',
                ...env,
            },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', status => resolve({ status, stdout, stderr }));
    });
}
const shippedWheels = ALL_SHIPPED.map(wheelFile);
const expectedFiles = [...PYODIDE_CORE_FILES, PYODIDE_LOCK, PYODIDE_CATALOGUE, ...shippedWheels].sort();
const readManifest = () => JSON.parse(readFileSync(path.join(outDir, PYODIDE_MANIFEST), 'utf8'));

try {
    await check('first build', async () => {
        mkdirSync(path.join(outDir, 'old-folder'), { recursive: true });
        writeFileSync(path.join(outDir, 'numpy-0.5-py3-none-any.whl'), 'the wheel of the version before');
        const out = await run();
        assert.equal(out.status, 0, out.stderr);
        assert.deepEqual([...requests].sort(), shippedWheels.map(name => `/${name}`).sort(), 'one request per wheel shipped, and none for scikit-learn');
        assert.deepEqual(readdirSync(outDir).sort(), [...expectedFiles, PYODIDE_MANIFEST].sort(), 'one flat folder, with nothing of an earlier version');
        const manifest = readManifest();
        assert.ok(readPyodideManifest(manifest), 'what the build writes is what the app reads');
        assert.equal(manifest.pyodide, '9.9.9');
        assert.equal(manifest.python, '3.99.1');
        assert.equal(manifest.source, remote);
        assert.deepEqual(manifest.packages, SHIPPED.map(name => ({ name, version: '1.0' })), 'the libraries: what the panel lists');
        assert.deepEqual(manifest.tools, PYODIDE_TOOLS.map(name => ({ name, version: '1.0' })), 'micropip is shipped, and is not one of them');
        assert.deepEqual(Object.keys(manifest.files).sort(), expectedFiles);
        for (const name of expectedFiles) {
            const bytes = readFileSync(path.join(outDir, name));
            assert.equal(manifest.files[name].sha256, sha256(bytes), name);
            assert.equal(manifest.files[name].bytes, bytes.length, name);
        }
        for (const name of PYODIDE_CORE_FILES) assert.deepEqual(readFileSync(path.join(outDir, name)), coreBytes(name), `${name} is the package's`);
        for (const name of ALL_SHIPPED) assert.deepEqual(readFileSync(path.join(outDir, wheelFile(name))), wheelBytes(name), `${name} is the published wheel`);
        const lock = JSON.parse(readFileSync(path.join(outDir, PYODIDE_LOCK), 'utf8'));
        assert.deepEqual(lock, trimmedLock(fakeLock, [...PYODIDE_PACKAGES, ...PYODIDE_TOOLS]), 'the lock shipped lists what is shipped');
        const catalogue = JSON.parse(readFileSync(path.join(outDir, PYODIDE_CATALOGUE), 'utf8'));
        assert.deepEqual(catalogue, packageCatalogue(fakeLock, ALL_SHIPPED, '9.9.9'), 'the catalogue lists the rest of what is published');
        assert.deepEqual(Object.keys(catalogue.packages), ['scikit-learn']);
        assert.match(out.stdout, /9\.9\.9 \(Python 3\.99\.1\) with 8 packages/);
    });

    await check('second build downloads nothing', async () => {
        requests.length = 0;
        const out = await run();
        assert.equal(out.status, 0, out.stderr);
        assert.deepEqual(requests, [], 'files with the published hash are kept');
        assert.ok(readPyodideManifest(readManifest()));
    });

    await check('a changed wheel is fetched again', async () => {
        requests.length = 0;
        writeFileSync(path.join(outDir, wheelFile('pandas')), 'tampered');
        writeFileSync(path.join(outDir, 'pyodide.mjs'), 'tampered');
        const out = await run();
        assert.equal(out.status, 0, out.stderr);
        assert.deepEqual(requests, [`/${wheelFile('pandas')}`]);
        assert.deepEqual(readFileSync(path.join(outDir, wheelFile('pandas'))), wheelBytes('pandas'));
        assert.deepEqual(readFileSync(path.join(outDir, 'pyodide.mjs')), coreBytes('pyodide.mjs'), 'and a changed core file is copied again');
    });

    await check('not the published wheel', async () => {
        mode = 'other';
        rmSync(path.join(outDir, wheelFile('scipy')));
        const soft = await run();
        assert.equal(soft.status, 0, 'a local build carries on');
        assert.match(soft.stderr, /not the published file/);
        assert.match(soft.stderr, /this build will have no Python/);
        assert.equal(existsSync(path.join(outDir, PYODIDE_MANIFEST)), false, 'no manifest: the app must not start a Python that lacks a package');
        assert.equal(existsSync(path.join(outDir, wheelFile('scipy'))), false, 'the refused file does not stay');
        const hard = await run({ OMV_REQUIRE_PYODIDE: '1' });
        assert.equal(hard.status, 1, 'a release must not ship it');
        assert.match(hard.stderr, /not the published file/);
    });

    await check('a release build stops', async () => {
        mode = 'missing';
        requests.length = 0;
        const hard = await run({ OMV_REQUIRE_PYODIDE: '1' });
        assert.equal(hard.status, 1);
        assert.match(hard.stderr, /HTTP 404/);
        assert.deepEqual(requests, [`/${wheelFile('scipy')}`], 'a 404 is not retried, and what is there is not asked for again');
        const flag = await run({}, ['--require']);
        assert.equal(flag.status, 1, '--require does the same');
        assert.equal(existsSync(path.join(outDir, PYODIDE_MANIFEST)), false);
    });

    await check('a local folder in the CDN\'s place', async () => {
        requests.length = 0;
        const out = await run({ OMV_PYODIDE_REMOTE: mirrorDir, OMV_REQUIRE_PYODIDE: '1' });
        assert.equal(out.status, 0, out.stderr);
        assert.deepEqual(requests, [], 'no request at all');
        assert.deepEqual(readFileSync(path.join(outDir, wheelFile('scipy'))), wheelBytes('scipy'));
        assert.equal(readManifest().source, mirrorDir);
        assert.ok(readPyodideManifest(readManifest()), 'whole again');
    });

    await check('a package without the interpreter', async () => {
        const out = await run({ OMV_PYODIDE_CORE: path.join(work, 'nowhere'), OMV_REQUIRE_PYODIDE: '1' });
        assert.equal(out.status, 1);
        assert.match(out.stderr, /no Pyodide package/);
    });
} finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
}

// ─── The real package ─────────────────────────────────────────────────────

await check('the installed package has what the build needs', () => {
    const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const pinned = pkg.devDependencies?.pyodide;
    assert.match(pinned || '', /^\d+\.\d+\.\d+$/, 'pinned to one version: the wheels are fetched for exactly it');
    assert.equal(pkg.dependencies?.pyodide, undefined, 'a build-time source, not a runtime dependency of the desktop app');
    const dir = path.dirname(require.resolve('pyodide/package.json', { paths: [projectRoot] }));
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, pinned, 'node_modules has the pinned version');
    for (const name of PYODIDE_CORE_FILES) assert.ok(existsSync(path.join(dir, name)), `the package carries ${name}`);
    const lock = JSON.parse(readFileSync(path.join(dir, PYODIDE_LOCK), 'utf8'));
    const names = packageClosure(lock, [...PYODIDE_PACKAGES, ...PYODIDE_TOOLS]);
    for (const name of [...PYODIDE_PACKAGES, ...PYODIDE_TOOLS]) assert.ok(names.includes(name));
    assert.deepEqual(packageClosure(lock, PYODIDE_TOOLS), PYODIDE_TOOLS, 'micropip brings nothing else');
    const catalogue = packageCatalogue(lock, names, pinned);
    assert.ok(Object.keys(catalogue.packages).length > 100, 'the published lock has far more than the app ships');
    assert.equal(packageOfModule(catalogue, 'sklearn'), 'scikit-learn');
    for (const entry of Object.values(catalogueEntries(catalogue, {}))) assert.match(entry.file_name, /^https:\/\/cdn\.jsdelivr\.net\/pyodide\/v[\d.]+\/full\/[^/]+$/);
    for (const name of names) {
        const entry = lock.packages[name];
        assert.match(entry.file_name || '', /\.whl$/, `${name} is a wheel`);
        assert.match(entry.sha256 || '', /^[0-9a-f]{64}$/, `${name} has the hash the download is checked against`);
    }
    // A package added to this closure by an upgrade is a new thing shipped,
    // with a licence of its own: THIRD_PARTY_LICENSES.md lists each.
    const licenses = readFileSync(path.join(projectRoot, 'THIRD_PARTY_LICENSES.md'), 'utf8');
    for (const name of names) assert.match(licenses, new RegExp(`^\\| ${name.replace(/[-.]/g, '[-_.]')} \\|`, 'mi'), `THIRD_PARTY_LICENSES.md lists ${name}`);
});

// ─── Wired into every build that ships the app ────────────────────────────

await check('wiring', () => {
    const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    assert.match(pkg.scripts['build:web'], /(^| && )node scripts\/fetch-pyodide\.mjs && (?:.+ && )?vite build$/, 'every web build fetches first');
    assert.equal(pkg.scripts['fetch:pyodide'], 'node scripts/fetch-pyodide.mjs');
    const workflow = file => readFileSync(path.join(projectRoot, '.github', 'workflows', file), 'utf8');
    for (const file of ['pages.yml', 'desktop-release.yml', 'ci.yml']) {
        assert.match(workflow(file), /OMV_REQUIRE_PYODIDE: ['"]?1/, `${file} refuses to ship without Python`);
    }
    const ci = workflow('ci.yml');
    // The step that runs the checks, not a comment that names the command.
    const fetchStep = ci.indexOf('run: npm run fetch:pyodide');
    const e2eStep = ci.indexOf('run: npm run e2e');
    assert.ok(fetchStep > 0 && e2eStep > 0 && fetchStep < e2eStep, 'CI fetches before the browser checks, which serve public/ directly');
    const ignored = readFileSync(path.join(projectRoot, '.gitignore'), 'utf8');
    assert.match(ignored, /^\/public\/pyodide\/$/m, 'the fetched binaries are not committed');
    assert.match(readFileSync(path.join(projectRoot, 'scripts', 'verify-packaged-desktop.mjs'), 'utf8'), /dist\\\/pyodide\\\/manifest\\\.json/,
        'a desktop package without Python fails its inspection');
    // The desktop app serves its own files: the loader is a module script and
    // must be served as JavaScript, or the browser refuses to run it.
    const { mimeTypeForPath } = require(path.join(projectRoot, 'electron', 'local-file-http.cjs'));
    assert.match(mimeTypeForPath('/app/dist/pyodide/pyodide.mjs'), /^text\/javascript/);
    assert.match(mimeTypeForPath('/app/dist/pyodide/pyodide.asm.mjs'), /^text\/javascript/);
    assert.equal(mimeTypeForPath('/app/dist/pyodide/pyodide.asm.wasm'), 'application/wasm');
});

console.log(`fetch pyodide: ${checks} checks passed`);
