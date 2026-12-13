// Put Python inside the app: the Pyodide interpreter and the wheels of numpy,
// pandas, scipy and matplotlib, so Python runs offline and asks no third party
// for anything.
//
//   node scripts/fetch-pyodide.mjs            (warns and carries on if offline)
//   OMV_REQUIRE_PYODIDE=1 node scripts/...    (fails instead; CI and releases)
//
// The interpreter is copied from the npm package `pyodide`. The wheels are not
// in that package: they are downloaded from the folder Pyodide publishes for
// the same version, and each is checked against the SHA-256 the package's own
// lock file records for it, so a wheel that is not the published one is
// refused. Everything lands in public/pyodide/, which Vite copies into the
// built app; src/python/pyodide-assets.js says how the app finds it.
//
// Files already present with the right hash are kept, so repeated builds
// download nothing. Upgrading the npm package fetches the matching wheels and
// removes the old ones. The manifest is written last, and only when every file
// is there: the app reads it to know that Python is whole in this build.
//
//   OMV_PYODIDE_REMOTE   another source for the wheels: a URL, or a local
//                        folder holding them (an unpacked Pyodide release)
//   OMV_PYODIDE_CORE     another folder for the interpreter (the tests)
//   OMV_PYODIDE_OUT      another output folder (the tests)

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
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
    packageCatalogue,
    packageClosure,
    pyodideRemote,
    trimmedLock,
} from '../src/python/pyodide-assets.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = path.resolve(process.env.OMV_PYODIDE_OUT || path.join(projectRoot, 'public', PYODIDE_DIR));
const required = process.argv.includes('--require') || /^(1|true|yes)$/i.test(process.env.OMV_REQUIRE_PYODIDE || '');
const ATTEMPTS = 4;
const TIMEOUT_MS = 180000;

function coreDir() {
    if (process.env.OMV_PYODIDE_CORE) return path.resolve(process.env.OMV_PYODIDE_CORE);
    const require = createRequire(import.meta.url);
    return path.dirname(require.resolve('pyodide/package.json', { paths: [projectRoot] }));
}

function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

async function readJson(file) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
        return null;
    }
}

// The file as it is on disk, when it has the hash it should have.
async function kept(target, expected) {
    if (!existsSync(target)) return null;
    const bytes = await fs.readFile(target);
    return sha256(bytes) === expected ? bytes : null;
}

async function download(source, name) {
    if (!/^https?:\/\//i.test(source)) return new Uint8Array(await fs.readFile(path.join(source, name)));
    const url = `${source}/${name}`;
    let lastError = null;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
            return new Uint8Array(await response.arrayBuffer());
        } catch (err) {
            lastError = err;
            // A refusal will not change on retry (404: no such file for this
            // version; 403: a network policy), a timeout or a 5xx might.
            if (/^HTTP 4(?!08|29)\d\d/.test(err?.message || '')) break;
            if (attempt < ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 2000 * 2 ** (attempt - 1)));
        }
    }
    throw new Error(`${url}: ${lastError?.cause?.message || lastError?.message || lastError}`);
}

// Only what this version needs stays: an old wheel would ship in every build
// and never be read.
async function removeStale(expected) {
    let entries = [];
    try { entries = await fs.readdir(outputRoot, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
        if (!expected.has(entry.name)) await fs.rm(path.join(outputRoot, entry.name), { recursive: true, force: true });
    }
}

async function main() {
    const core = coreDir();
    const version = (await readJson(path.join(core, 'package.json')))?.version;
    if (!version) throw new Error(`no Pyodide package in ${core}`);
    const lock = await readJson(path.join(core, PYODIDE_LOCK));
    if (!lock?.packages) throw new Error(`no ${PYODIDE_LOCK} in ${core}`);
    const source = (process.env.OMV_PYODIDE_REMOTE || pyodideRemote(version)).replace(/\/+$/, '');
    // The libraries, and what the app needs beside them (micropip, for
    // `pip install`).
    const shipped = [...PYODIDE_PACKAGES, ...PYODIDE_TOOLS];
    const names = packageClosure(lock, shipped);
    const libraries = packageClosure(lock, PYODIDE_PACKAGES);

    await fs.mkdir(outputRoot, { recursive: true });
    const manifestPath = path.join(outputRoot, PYODIDE_MANIFEST);
    // Gone while the folder is being changed: a build interrupted half way
    // must not leave a manifest that vouches for it.
    await fs.rm(manifestPath, { force: true });

    const files = {};
    const failures = [];
    let fetched = 0;
    let fetchedBytes = 0;

    for (const name of PYODIDE_CORE_FILES) {
        const bytes = await fs.readFile(path.join(core, name));
        const hash = sha256(bytes);
        if (!(await kept(path.join(outputRoot, name), hash))) await fs.writeFile(path.join(outputRoot, name), bytes);
        files[name] = { bytes: bytes.length, sha256: hash };
    }

    const lockBytes = Buffer.from(JSON.stringify(trimmedLock(lock, shipped)));
    await fs.writeFile(path.join(outputRoot, PYODIDE_LOCK), lockBytes);
    files[PYODIDE_LOCK] = { bytes: lockBytes.length, sha256: sha256(lockBytes) };

    // What Pyodide publishes and the app does not ship: read by `pip install`.
    const catalogueBytes = Buffer.from(JSON.stringify(packageCatalogue(lock, names, version)));
    await fs.writeFile(path.join(outputRoot, PYODIDE_CATALOGUE), catalogueBytes);
    files[PYODIDE_CATALOGUE] = { bytes: catalogueBytes.length, sha256: sha256(catalogueBytes) };

    for (const name of names) {
        const { file_name: fileName, sha256: expected } = lock.packages[name];
        const target = path.join(outputRoot, fileName);
        const present = await kept(target, expected);
        if (present) {
            files[fileName] = { bytes: present.length, sha256: expected, package: name };
            continue;
        }
        try {
            const bytes = await download(source, fileName);
            const hash = sha256(bytes);
            if (hash !== expected) throw new Error(`${fileName}: not the published file (SHA-256 ${hash}, the lock file says ${expected})`);
            await fs.writeFile(target, bytes);
            files[fileName] = { bytes: bytes.length, sha256: expected, package: name };
            fetched++;
            fetchedBytes += bytes.length;
        } catch (err) {
            failures.push(err.message);
            await fs.rm(target, { force: true });
        }
    }

    await removeStale(new Set(Object.keys(files)));

    const where = path.relative(projectRoot, outputRoot) || '.';
    if (failures.length) {
        const detail = failures.map(line => `  - ${line}`).join('\n');
        if (required) {
            console.error(`pyodide: could not fetch\n${detail}`);
            process.exit(1);
        }
        console.warn(`pyodide: could not fetch; this build will have no Python\n${detail}`);
        process.exit(0);
    }

    const manifest = {
        pyodide: version,
        python: String(lock.info?.python || ''),
        source,
        packages: libraries.map(name => ({ name, version: String(lock.packages[name].version || '') })),
        tools: names.filter(name => !libraries.includes(name)).map(name => ({ name, version: String(lock.packages[name].version || '') })),
        files,
    };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    const total = Object.values(files).reduce((sum, file) => sum + file.bytes, 0);
    const news = fetched ? `, ${fetched} downloaded (${(fetchedBytes / 1048576).toFixed(1)} MB)` : '';
    console.log(`pyodide: ${version} (Python ${manifest.python}) with ${names.length} packages in ${where}: ${(total / 1048576).toFixed(1)} MB${news}`);
    process.exit(0);
}

main().catch(err => {
    console.error(`pyodide: ${err?.stack || err}`);
    process.exit(required ? 1 : 0);
});
