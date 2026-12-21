// The desktop app's static server and file channels (electron/static-path.cjs,
// electron/main.cjs): a request stays inside dist as written and as the disk
// resolves it, and the channels that touch files answer only the app's page.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { isInAsar, isInside, resolveStaticPath } = require('../electron/static-path.cjs');

const base = await mkdtemp(path.join(tmpdir(), 'tse-static-'));
try {
    const dist = path.join(base, 'dist');
    await mkdir(path.join(dist, 'assets'), { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<!doctype html>');
    await writeFile(path.join(dist, 'assets', 'app.js'), '1');
    await writeFile(path.join(base, 'secret.txt'), 'secret');
    await mkdir(path.join(base, 'dist-secret'));
    await writeFile(path.join(base, 'dist-secret', 'x.txt'), 'x');
    let links = true;
    try {
        await symlink(path.join(base, 'secret.txt'), path.join(dist, 'leak.txt'));
        await symlink(base, path.join(dist, 'up'), 'dir');
        await symlink(path.join(dist, 'assets', 'app.js'), path.join(dist, 'alias.js'));
    } catch (error) {
        // Windows without the right to make links: the rest still runs.
        links = false;
        console.log(`static path: links not made here (${error.code}); their checks skipped`);
    }

    const ok = async (pathname, file) => {
        const got = await resolveStaticPath(dist, pathname);
        assert.equal(got.status, 200, `${pathname}: served`);
        assert.equal(await readFile(got.path, 'utf8'), await readFile(file, 'utf8'), `${pathname}: the right file`);
    };
    const status = async (pathname) => (await resolveStaticPath(dist, pathname)).status;

    await ok('/', path.join(dist, 'index.html'));
    await ok('/assets/app.js', path.join(dist, 'assets', 'app.js'));
    await ok('/assets/%61pp.js', path.join(dist, 'assets', 'app.js'));
    assert.equal(await status('/missing.js'), 404);
    assert.equal(await status('/../secret.txt'), 403, 'a .. out of dist');
    assert.equal(await status('/%2e%2e/secret.txt'), 403, 'an encoded .. out of dist');
    assert.equal(await status('/..%2fdist-secret/x.txt'), 403, 'a sibling that starts with the same characters');
    assert.equal(await status('/%E0%A4%A'), 400, 'a path that does not decode');
    assert.equal(await status('/index.html%00.js'), 400, 'a NUL byte');
    if (links) {
        assert.equal(await status('/leak.txt'), 403, 'a link in dist to a file outside');
        assert.equal(await status('/up/secret.txt'), 403, 'a link in dist to a folder outside');
        await ok('/alias.js', path.join(dist, 'assets', 'app.js'));
    }

    assert.equal(isInside('/app/dist', '/app/dist'), true);
    assert.equal(isInside('/app/dist', `/app/dist${path.sep}a`), true);
    assert.equal(isInside('/app/dist', '/app/dist-secret'), false);
    assert.equal(isInAsar('/opt/TSE/resources/app.asar/dist'), true);
    assert.equal(isInAsar('C:\\TSE\\resources\\app.asar\\dist'), true);
    assert.equal(isInAsar('/home/u/timeseries-explorer/dist'), false);
    // In an archive the path as written is held, and the disk is not asked.
    const asarRoot = path.join(base, 'app.asar', 'dist');
    let asked = false;
    const inArchive = await resolveStaticPath(asarRoot, '/index.html', { realpath: async () => { asked = true; return ''; } });
    assert.deepEqual([inArchive.status, asked], [200, false]);
    assert.equal((await resolveStaticPath(asarRoot, '/../../secret.txt')).status, 403);
} finally {
    await rm(base, { recursive: true, force: true });
}

// Every channel that picks, reads, converts or deletes a file goes through the
// check of its sender (handleFileChannel), none straight to ipcMain.
const main = await readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8');
const FILE_CHANNELS = ['select-file-path', 'select-file-paths', 'select-parquet-output-path', 'delete-temporary-parquet', 'read-file', 'stat-file', 'read-file-slice', 'convert-to-parquet'];
for (const channel of FILE_CHANNELS) {
    assert.ok(main.includes(`handleFileChannel('omv:${channel}'`), `omv:${channel} checks its sender`);
    assert.ok(!main.includes(`ipcMain.handle('omv:${channel}'`), `omv:${channel} is not handled unchecked`);
}
const preload = await readFile(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('omv:([a-z-]+)'/g)].map(m => m[1]);
for (const channel of invoked) {
    if (/file|parquet/.test(channel)) assert.ok(FILE_CHANNELS.includes(channel), `the preload's ${channel} is a file channel this test knows`);
}
console.log('electron static path and file channels: inside dist as written and as resolved; file channels answer only the app page');
