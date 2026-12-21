// Codex in More ▸ AI assistants ▸ Connect an app (electron/codex-setup.cjs and
// electron/ai-clients.cjs), without Electron, on real files in a temporary
// folder:
//
//   - where Codex keeps its settings: $CODEX_HOME, or ~/.codex (on Windows,
//     %USERPROFILE%\.codex); none when Codex has never run;
//   - the block it writes is the snippet the panel shows (src/ai/clients.js),
//     so a snippet pasted by hand reads as connected;
//   - adding: every other line stays byte for byte, the file as it was is
//     copied to .bak, a missing file is created, Windows line ends are kept;
//   - another copy of the app is "other-copy", and connecting points the
//     entry at this one, once;
//   - headers are found outside strings and multi-line values;
//   - a file that names the server another way (inline table, dotted keys) is
//     left untouched;
//   - removing takes the server's tables alone, wherever they are, and is a
//     no-op when they are not there;
//   - the registry lists Codex and answers each change with the statuses.
//
// Run with `npm run test:codex-setup`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { clientSnippet } from '../src/ai/clients.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
    SERVER_NAME, codexHome, findCodexConfig, serverBlock, codexStatus, addToCodex, removeFromCodex,
} = require(path.join(root, 'electron', 'codex-setup.cjs'));
const { CLIENT_IDS, isClient, clientStatuses, connectClient, disconnectClient } = require(path.join(root, 'electron', 'ai-clients.cjs'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const bridge = {
    command: 'C:\\Users\\ana\\repos\\timeseries-explorer\\node_modules\\electron\\dist\\electron.exe',
    args: ['C:\\Users\\ana\\repos\\timeseries-explorer\\electron\\mcp-stdio-bridge.cjs', '--endpoint', 'C:\\Users\\ana\\AppData\\Roaming\\Electron\\mcp.json'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
};
const other = { ...bridge, command: 'C:\\Program Files\\Time Series Explorer\\Time Series Explorer.exe' };

/** A home with Codex's folder, and the file's path. */
async function withHome(fn) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-codex-'));
    const dir = path.join(home, '.codex');
    fs.mkdirSync(dir, { recursive: true });
    const where = { platform: 'linux', env: {}, home };
    try {
        return await fn({ home, dir, file: path.join(dir, 'config.toml'), where });
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
}

const USER_SETTINGS = [
    '# my settings',
    'model = "gpt-5-codex"',
    'approval_policy = "on-request"',
    '',
    '[mcp_servers.filesystem]',
    'command = "npx"',
    'args = [',
    '  "-y",',
    '  "@modelcontextprotocol/server-filesystem",',
    '  ["[mcp_servers.time-series-explorer]"],',
    ']',
    'note = """',
    '[mcp_servers.time-series-explorer]',
    '"""',
    '',
    '[profiles.fast]',
    'model = "gpt-5-mini"',
    '',
].join('\n');

test('where its settings are: $CODEX_HOME, or .codex in the home folder', () => {
    assert.equal(codexHome({ platform: 'win32', home: 'C:\\Users\\ana', env: {} }), 'C:\\Users\\ana\\.codex');
    assert.equal(codexHome({ platform: 'darwin', home: '/Users/ana', env: {} }), '/Users/ana/.codex');
    assert.equal(codexHome({ platform: 'linux', home: '/home/ana', env: { CODEX_HOME: '/cfg/codex' } }), '/cfg/codex');
    assert.equal(findCodexConfig({ platform: 'win32', home: 'C:\\Users\\ana', env: {}, isDir: d => d === 'C:\\Users\\ana\\.codex' }),
        'C:\\Users\\ana\\.codex\\config.toml');
    assert.equal(findCodexConfig({ platform: 'darwin', home: '/Users/ana', env: {}, isDir: () => false }), null);
    assert.equal(codexStatus({ bridge, platform: 'darwin', home: '/Users/ana', env: {}, isDir: () => false }).state, 'not-installed');
});

test('the block written is the snippet the panel shows', () => {
    assert.equal(serverBlock(bridge).join('\n'), clientSnippet('codex', bridge));
    assert.equal(SERVER_NAME, 'time-series-explorer');
});

test('adding keeps every other line, copies the file first; removing takes the tables alone', () => withHome(({ file, where }) => {
    fs.writeFileSync(file, USER_SETTINGS);
    assert.equal(codexStatus({ bridge, ...where }).state, 'not-connected', 'strings and nested arrays are not headers');
    const added = addToCodex({ bridge, ...where });
    assert.equal(added.ok, true);
    assert.equal(added.backup, `${file}.bak`);
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), USER_SETTINGS, 'the file as it was');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith(USER_SETTINGS), 'every line before stays byte for byte');
    assert.equal(text, `${USER_SETTINGS}\n${clientSnippet('codex', bridge)}\n`);
    assert.equal(codexStatus({ bridge, ...where }).state, 'connected');

    const removed = removeFromCodex({ ...where });
    assert.equal(removed.ok, true);
    assert.equal(fs.readFileSync(file, 'utf8'), USER_SETTINGS);
    assert.equal(codexStatus({ bridge, ...where }).state, 'not-connected');
    const again = removeFromCodex({ ...where });
    assert.equal(again.ok, true);
    assert.equal(again.changed, false, 'nothing to take out: the file is not written');
}));

test('a snippet pasted by hand, in the middle, reads as connected; removing leaves what follows', () => withHome(({ file, where }) => {
    const before = ['model = "o4"', '', clientSnippet('codex', bridge), '', '[profiles.fast]', 'model = "mini"', ''].join('\n');
    fs.writeFileSync(file, before);
    assert.equal(codexStatus({ bridge, ...where }).state, 'connected');
    assert.equal(codexStatus({ bridge: other, ...where }).state, 'other-copy');
    removeFromCodex({ ...where });
    assert.equal(fs.readFileSync(file, 'utf8'), ['model = "o4"', '', '[profiles.fast]', 'model = "mini"', ''].join('\n'));
}));

test('another copy of the app: connecting points the entry at this one, once', () => withHome(({ file, where }) => {
    fs.writeFileSync(file, ['[mcp_servers."time-series-explorer"]  # added by hand', `command = '${other.command}'`,
        `args = ['${other.args.join("', '")}']`, '', '[mcp_servers.time-series-explorer.env]', 'ELECTRON_RUN_AS_NODE = "1"', ''].join('\n'));
    assert.equal(codexStatus({ bridge: other, ...where }).state, 'connected', 'quoted name and literal strings');
    assert.equal(codexStatus({ bridge, ...where }).state, 'other-copy');
    assert.equal(addToCodex({ bridge, ...where }).ok, true);
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text, `${clientSnippet('codex', bridge)}\n`);
    assert.equal(text.match(/\[mcp_servers\.time-series-explorer\]/g).length, 1);
    assert.equal(codexStatus({ bridge, ...where }).state, 'connected');
}));

test('Windows line ends are kept; a missing file is created, with no copy', () => withHome(({ file, where }) => {
    assert.equal(codexStatus({ bridge, ...where }).state, 'not-connected', 'a folder without the file');
    const created = addToCodex({ bridge, ...where });
    assert.equal(created.ok, true);
    assert.equal(created.backup, null);
    assert.equal(fs.readFileSync(file, 'utf8'), `${clientSnippet('codex', bridge)}\n`);
    fs.writeFileSync(file, 'model = "o4"\r\n');
    addToCodex({ bridge, ...where });
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith('model = "o4"\r\n\r\n[mcp_servers.time-series-explorer]\r\n'));
    assert.ok(!/[^\r]\n/.test(text), 'every line ends in CRLF');
}));

test('the server named another way: the file is left alone', () => withHome(async ({ file, where }) => {
    for (const before of [
        '[mcp_servers]\ntime-series-explorer = { command = "x", args = [] }\n',
        'mcp_servers.time-series-explorer.command = "x"\n',
    ]) {
        fs.writeFileSync(file, before);
        assert.equal(codexStatus({ bridge, ...where }).state, 'invalid');
        const answer = addToCodex({ bridge, ...where });
        assert.equal(answer.ok, false);
        assert.equal(answer.reason, 'invalid');
        assert.equal(fs.readFileSync(file, 'utf8'), before, 'byte for byte');
        assert.equal(removeFromCodex({ ...where }).reason, 'invalid');
        assert.ok(!fs.existsSync(`${file}.bak`));
    }
}));

test('the registry lists Codex and answers a change with the statuses after it', () => withHome(async ({ file, where }) => {
    assert.ok(CLIENT_IDS.includes('codex') && isClient('codex'));
    const connected = await connectClient('codex', { bridge, ...where });
    assert.equal(connected.ok, true);
    assert.equal(connected.statuses.codex.state, 'connected');
    assert.equal(connected.statuses.codex.configPath, file);
    assert.equal((await clientStatuses({ bridge, ...where })).codex.state, 'connected');
    const disconnected = await disconnectClient('codex', { bridge, ...where });
    assert.equal(disconnected.statuses.codex.state, 'not-connected');
}));

let failed = 0;
for (const { name, fn } of tests) {
    try {
        await fn();
        console.log(`ok - ${name}`);
    } catch (error) {
        failed += 1;
        console.error(`not ok - ${name}\n${error?.stack || error}`);
    }
}
if (failed) {
    console.error(`${failed} of ${tests.length} Codex setup tests failed`);
    process.exit(1);
}
console.log(`Codex setup tests passed (${tests.length}).`);
