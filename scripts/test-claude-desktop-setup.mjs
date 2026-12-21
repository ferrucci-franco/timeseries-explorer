// Claude Desktop in More ▸ AI assistants ▸ Connect an app
// (electron/claude-desktop-setup.cjs and electron/ai-clients.cjs), without
// Electron, on real files in a temporary folder:
//
//   - where Claude Desktop keeps its settings: %APPDATA%\Claude, the Store
//     package's own folder first; ~/Library/Application Support/Claude;
//     ~/.config/Claude; none when it has never run;
//   - adding: only the app's entry changes, every other key and server stays,
//     the file as it was is copied to .bak, a missing file is created;
//   - another copy of the app is "other-copy", and connecting points the entry
//     at this one;
//   - a file that is not a JSON object is left untouched (byte for byte);
//   - removing takes out the entry alone, and is a no-op when it is not there;
//   - the registry answers each change with the statuses after it.
//
// Run with `npm run test:claude-desktop-setup`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
    SERVER_NAME, desktopConfigDirs, findDesktopConfig, claudeDesktopStatus, addToClaudeDesktop, removeFromClaudeDesktop,
} = require(path.join(root, 'electron', 'claude-desktop-setup.cjs'));
const { CLIENT_IDS, isClient, clientStatuses, connectClient } = require(path.join(root, 'electron', 'ai-clients.cjs'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const bridge = {
    command: '/opt/Time Series Explorer/time-series-explorer',
    args: ['/opt/Time Series Explorer/resources/app.asar.unpacked/electron/mcp-stdio-bridge.cjs', '--endpoint', '/home/ana/.config/tse/mcp.json'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
};

/** A home with Claude Desktop's folder (Linux layout), and the file's path. */
async function withHome(fn) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-claude-desktop-'));
    const dir = path.join(home, '.config', 'Claude');
    fs.mkdirSync(dir, { recursive: true });
    const where = { platform: 'linux', env: {}, home };
    try {
        return await fn({ home, dir, file: path.join(dir, 'claude_desktop_config.json'), where });
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
}

test('where its settings are, on Windows (Store package first), macOS and Linux', () => {
    const win = desktopConfigDirs({
        platform: 'win32', home: 'C:\\Users\\ana',
        env: { APPDATA: 'C:\\Users\\ana\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' },
        listDir: dir => (dir === 'C:\\Users\\ana\\AppData\\Local\\Packages' ? ['Microsoft.Foo_1', 'Claude_pzs8sxrjxfjjc'] : []),
    });
    assert.deepEqual(win, [
        'C:\\Users\\ana\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Roaming\\Claude',
        'C:\\Users\\ana\\AppData\\Roaming\\Claude',
    ]);
    assert.deepEqual(desktopConfigDirs({ platform: 'darwin', home: '/Users/ana', env: {} }), ['/Users/ana/Library/Application Support/Claude']);
    assert.deepEqual(desktopConfigDirs({ platform: 'linux', home: '/home/ana', env: {} }), ['/home/ana/.config/Claude']);
    assert.deepEqual(desktopConfigDirs({ platform: 'linux', home: '/home/ana', env: { XDG_CONFIG_HOME: '/cfg' } }), ['/cfg/Claude']);
    // The first folder that exists; none when Claude Desktop never ran.
    const only = new Set(['C:\\Users\\ana\\AppData\\Roaming\\Claude']);
    assert.equal(findDesktopConfig({ platform: 'win32', home: 'C:\\Users\\ana', env: {}, listDir: () => [], isDir: d => only.has(d) }),
        'C:\\Users\\ana\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
    assert.equal(findDesktopConfig({ platform: 'darwin', home: '/Users/ana', env: {}, isDir: () => false }), null);
});

test('adding keeps everything else, copies the file first; removing takes the entry alone', () => withHome(({ file, where }) => {
    const before = {
        mcpServers: { filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/home/ana'] } },
        preferences: { quickEntryShortcut: 'off' },
    };
    fs.writeFileSync(file, JSON.stringify(before, null, 4));
    const original = fs.readFileSync(file, 'utf8');
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'not-connected');
    const answer = addToClaudeDesktop({ bridge, ...where });
    assert.deepEqual(answer, { ok: true, configPath: file, backup: `${file}.bak`, changed: true });
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), original, 'the file as it was');
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(after.preferences, before.preferences);
    assert.deepEqual(after.mcpServers.filesystem, before.mcpServers.filesystem);
    assert.deepEqual(after.mcpServers[SERVER_NAME], { command: bridge.command, args: bridge.args, env: bridge.env });
    assert.deepEqual(Object.keys(after), ['mcpServers', 'preferences'], 'the keys keep their order');
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'connected');
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['claude_desktop_config.json', 'claude_desktop_config.json.bak'], 'no temporary file left');
    // Removing: the entry goes, the rest stays; again, nothing to do.
    assert.equal(removeFromClaudeDesktop(where).changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), before);
    assert.deepEqual(removeFromClaudeDesktop(where), { ok: true, configPath: file, changed: false });
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'not-connected');
}));

test('no file yet: it is created, with no backup', () => withHome(({ file, where }) => {
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'not-connected');
    const answer = addToClaudeDesktop({ bridge, ...where });
    assert.deepEqual(answer, { ok: true, configPath: file, backup: null, changed: true });
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers), [SERVER_NAME]);
}));

test('another copy of the app: other-copy, and connecting points it at this one', () => withHome(({ file, where }) => {
    fs.writeFileSync(file, `\uFEFF${JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: '/old/app', args: ['/old/bridge.cjs'] } } })}`);
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'other-copy', 'read through a BOM');
    addToClaudeDesktop({ bridge, ...where });
    assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'connected');
}));

test('a file that is not a JSON object is left alone', () => withHome(({ file, where }) => {
    for (const text of ['{ "mcpServers": { ', '[1, 2]', '{ "mcpServers": [] }']) {
        fs.writeFileSync(file, text);
        assert.equal(claudeDesktopStatus({ bridge, ...where }).state, 'invalid', text);
        const answer = addToClaudeDesktop({ bridge, ...where });
        assert.equal(answer.ok, false);
        assert.equal(answer.reason, 'invalid');
        assert.equal(removeFromClaudeDesktop(where).reason, 'invalid');
        assert.equal(fs.readFileSync(file, 'utf8'), text, 'byte for byte');
        assert.equal(fs.existsSync(`${file}.bak`), false);
    }
}));

test('Claude Desktop never ran: not installed, and nothing is created', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-claude-desktop-'));
    try {
        const where = { platform: 'linux', env: {}, home };
        assert.deepEqual(claudeDesktopStatus({ bridge, ...where }), { state: 'not-installed' });
        assert.deepEqual(addToClaudeDesktop({ bridge, ...where }), { ok: false, reason: 'not-found' });
        assert.deepEqual(fs.readdirSync(home), []);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('the registry: the apps it knows, and the statuses after a change', async () => withHome(async ({ where }) => {
    assert.deepEqual(CLIENT_IDS, ['claude-code', 'claude-desktop', 'codex']);
    assert.equal(isClient('claude-desktop'), true);
    assert.equal(isClient('constructor'), false);
    assert.equal(isClient('__proto__'), false);
    const options = { bridge, ...where, env: { PATH: '' } };
    assert.equal((await clientStatuses(options))['claude-desktop'].state, 'not-connected');
    const answer = await connectClient('claude-desktop', options);
    assert.equal(answer.ok, true);
    assert.equal(answer.statuses['claude-desktop'].state, 'connected');
    assert.equal(answer.statuses['claude-code'].state, 'not-installed');
    assert.deepEqual(await connectClient('cursor', options), { ok: false, reason: 'unknown-client' });
}));

let failed = 0;
for (const { name, fn } of tests) {
    try {
        await fn();
        console.log(`ok   ${name}`);
    } catch (error) {
        failed++;
        console.error(`FAIL ${name}\n${error.stack}`);
    }
}
if (failed) {
    console.error(`\n${failed} claude-desktop-setup test(s) failed.`);
    process.exit(1);
}
console.log('\nclaude-desktop-setup tests passed.');
