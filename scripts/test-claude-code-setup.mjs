// "Add to Claude Code" (electron/claude-code-setup.cjs), without Electron:
//
//   - findClaude: the PATH first (PATHEXT on Windows, quoted folders), then
//     where the installers put claude (~/.local/bin, %APPDATA%\npm,
//     ~/.claude/local, Homebrew);
//   - the arguments of `claude mcp add`: user scope, the bridge's env, its
//     command line after "--";
//   - a batch file goes through cmd.exe with every word quoted, and a word cmd
//     could read as more than text (" % a line break) is refused;
//   - with a fake claude on the PATH: it is called to remove the server and
//     then to add it, with exactly those arguments; its error comes back; no
//     claude at all says not-found; removing alone, where "not registered"
//     is no error;
//   - the status, read from Claude Code's settings file (never written):
//     connected, connected to another copy of the app, not connected, no
//     claude.
//
// Run with `npm run test:claude-code-setup`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
    SERVER_NAME, findClaude, registerArgs, removeArgs, needsCmd, cmdLine, addToClaudeCode,
    claudeConfigFile, claudeCodeStatus, removeFromClaudeCode,
} = require(path.join(root, 'electron', 'claude-code-setup.cjs'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const bridge = {
    command: 'C:\\Program Files\\Time Series Explorer\\Time Series Explorer.exe',
    args: ['C:\\Program Files\\Time Series Explorer\\resources\\app.asar.unpacked\\electron\\mcp-stdio-bridge.cjs', '--endpoint', 'C:\\Users\\ana\\AppData\\Roaming\\Time Series Explorer\\mcp.json'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
};

test('findClaude on Windows: the PATH in order, PATHEXT, quoted folders', () => {
    const files = new Set(['C:\\tools\\claude.cmd', 'D:\\other\\claude.exe']);
    const isFile = file => files.has(file);
    const env = { Path: 'C:\\nothing;"C:\\tools";D:\\other', PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1' };
    assert.equal(findClaude({ env, platform: 'win32', home: 'C:\\Users\\ana', isFile }), 'C:\\tools\\claude.cmd');
    // .exe before .cmd in the same folder, as PATHEXT orders them.
    files.add('C:\\tools\\claude.exe');
    assert.equal(findClaude({ env, platform: 'win32', home: 'C:\\Users\\ana', isFile }), 'C:\\tools\\claude.exe');
    // A .ps1 is never run (it needs PowerShell and its execution policy).
    assert.equal(findClaude({ env: { PATH: 'E:\\ps', PATHEXT: '.PS1' }, platform: 'win32', home: 'C:\\Users\\ana', isFile: f => f === 'E:\\ps\\claude.ps1' }), null);
});

test('findClaude on Windows: the installers\' folders when the PATH has none', () => {
    const home = 'C:\\Users\\ana';
    assert.equal(findClaude({ env: { PATH: 'C:\\Windows' }, platform: 'win32', home, isFile: f => f === 'C:\\Users\\ana\\.local\\bin\\claude.exe' }),
        'C:\\Users\\ana\\.local\\bin\\claude.exe');
    assert.equal(findClaude({
        env: { PATH: 'C:\\Windows', APPDATA: 'C:\\Users\\ana\\AppData\\Roaming' }, platform: 'win32', home,
        isFile: f => f === 'C:\\Users\\ana\\AppData\\Roaming\\npm\\claude.cmd',
    }), 'C:\\Users\\ana\\AppData\\Roaming\\npm\\claude.cmd');
    assert.equal(findClaude({ env: {}, platform: 'win32', home, isFile: () => false }), null);
});

test('findClaude on macOS and Linux', () => {
    assert.equal(findClaude({ env: { PATH: '/usr/bin:/home/ana/bin' }, platform: 'linux', home: '/home/ana', isFile: f => f === '/home/ana/bin/claude' }),
        '/home/ana/bin/claude');
    // An app started from the Finder has a short PATH: Homebrew and the installers are looked at too.
    const mac = { env: { PATH: '/usr/bin:/bin' }, platform: 'darwin', home: '/Users/ana' };
    assert.equal(findClaude({ ...mac, isFile: f => f === '/opt/homebrew/bin/claude' }), '/opt/homebrew/bin/claude');
    assert.equal(findClaude({ ...mac, isFile: f => f === '/Users/ana/.local/bin/claude' }), '/Users/ana/.local/bin/claude');
    assert.equal(findClaude({ ...mac, isFile: f => f === '/Users/ana/.claude/local/claude' }), '/Users/ana/.claude/local/claude');
});

test('the arguments: user scope, the env, the bridge after --', () => {
    assert.deepEqual(registerArgs(bridge), [
        'mcp', 'add', '-s', 'user', SERVER_NAME, '--env', 'ELECTRON_RUN_AS_NODE=1', '--', bridge.command, ...bridge.args,
    ]);
    assert.deepEqual(removeArgs(), ['mcp', 'remove', '-s', 'user', SERVER_NAME]);
});

test('a batch file through cmd.exe: every word quoted; " % and line breaks refused', () => {
    assert.equal(needsCmd('C:\\x\\claude.cmd', 'win32'), true);
    assert.equal(needsCmd('C:\\x\\claude.BAT', 'win32'), true);
    assert.equal(needsCmd('C:\\x\\claude.exe', 'win32'), false);
    assert.equal(needsCmd('/x/claude.cmd', 'linux'), false);
    assert.equal(cmdLine('C:\\npm\\claude.cmd', ['mcp', 'add', 'C:\\A & B\\x.exe']),
        '""C:\\npm\\claude.cmd" "mcp" "add" "C:\\A & B\\x.exe""');
    assert.equal(cmdLine('C:\\npm\\claude.cmd', ['C:\\100%\\x']), null);
    assert.equal(cmdLine('C:\\npm\\claude.cmd', ['say "hi"']), null);
    assert.equal(cmdLine('C:\\npm\\claude.cmd', ['a\nb']), null);
});

test('unsafe: a batch claude and a path cmd would expand', async () => {
    const answer = await addToClaudeCode({
        bridge: { ...bridge, command: 'C:\\100%\\app.exe' },
        platform: 'win32', env: { PATH: 'C:\\npm' }, home: 'C:\\Users\\ana',
        isFile: f => f === 'C:\\npm\\claude.cmd',
    });
    assert.deepEqual(answer, { ok: false, reason: 'unsafe', claude: 'C:\\npm\\claude.cmd' });
});

test('the status, read from Claude Code\'s settings: connected, another copy, not connected, not installed', () => {
    const home = '/home/ana';
    const claudeOn = f => f === '/home/ana/.local/bin/claude';
    const settings = servers => () => JSON.stringify({ numStartups: 3, mcpServers: servers });
    const entry = { type: 'stdio', command: bridge.command, args: bridge.args, env: bridge.env };
    const status = (readFile, isFile = claudeOn) => claudeCodeStatus({ bridge, env: { PATH: '' }, platform: 'linux', home, isFile, readFile }).state;
    assert.equal(claudeConfigFile({ env: {}, home, platform: 'linux' }), '/home/ana/.claude.json');
    assert.equal(claudeConfigFile({ env: { CLAUDE_CONFIG_DIR: '/cfg' }, home, platform: 'linux' }), '/cfg/.claude.json');
    assert.equal(status(settings({ [SERVER_NAME]: entry })), 'connected');
    assert.equal(status(() => `\uFEFF${settings({ [SERVER_NAME]: entry })()}`), 'connected', 'a BOM is no matter');
    assert.equal(status(settings({ [SERVER_NAME]: { ...entry, command: 'D:\\old\\app.exe' } })), 'other-copy');
    assert.equal(status(settings({ other: entry })), 'not-connected');
    assert.equal(status(() => { throw Object.assign(new Error('no file'), { code: 'ENOENT' }); }), 'not-connected');
    assert.equal(status(() => '{ not json'), 'not-connected');
    assert.equal(status(settings({}), () => false), 'not-installed');
    // Registered, even if claude itself cannot be found from here.
    assert.equal(status(settings({ [SERVER_NAME]: entry }), () => false), 'connected');
});

if (process.platform !== 'win32') {
    test('a fake claude: removed, then added, with exactly these arguments', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-claude-'));
        try {
            const bin = path.join(dir, 'bin');
            fs.mkdirSync(bin);
            const log = path.join(dir, 'calls.jsonl');
            const fake = path.join(bin, 'claude');
            // Each call: its arguments as one JSON line; "add" fails when FAIL_ADD is set.
            fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.argv[3] === 'add' && process.env.FAIL_ADD) { console.error('MCP server time-series-explorer: something broke'); process.exit(1); }
if (process.argv[3] === 'remove' && process.env.FAIL_REMOVE === 'none') { console.error('No MCP server named "time-series-explorer" in user scope'); process.exit(1); }
if (process.argv[3] === 'remove' && process.env.FAIL_REMOVE === 'broken') { console.error('disk on fire'); process.exit(1); }
console.log('done');
`, { mode: 0o755 });
            const env = { PATH: bin };
            let answer = await addToClaudeCode({ bridge, env, home: dir, platform: process.platform });
            assert.deepEqual(answer, { ok: true, claude: fake, output: 'done' });
            const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
            assert.deepEqual(calls, [removeArgs(), registerArgs(bridge)]);
            // Its error comes back.
            answer = await addToClaudeCode({ bridge, env: { ...env, FAIL_ADD: '1' }, home: dir, platform: process.platform });
            assert.equal(answer.ok, false);
            assert.equal(answer.reason, 'failed');
            assert.match(answer.output, /something broke/);
            // No claude anywhere.
            answer = await addToClaudeCode({ bridge, env: { PATH: path.join(dir, 'none') }, home: path.join(dir, 'nohome'), platform: 'linux' });
            assert.deepEqual(answer, { ok: false, reason: 'not-found' });
            // Removing: the same `mcp remove`; not registered is not an error, another one is.
            fs.writeFileSync(log, '');
            answer = await removeFromClaudeCode({ env, home: dir, platform: process.platform });
            assert.deepEqual(answer, { ok: true, claude: fake });
            assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8').trim()), removeArgs());
            answer = await removeFromClaudeCode({ env: { ...env, FAIL_REMOVE: 'none' }, home: dir, platform: process.platform });
            assert.deepEqual(answer, { ok: true, claude: fake });
            answer = await removeFromClaudeCode({ env: { ...env, FAIL_REMOVE: 'broken' }, home: dir, platform: process.platform });
            assert.equal(answer.reason, 'failed');
            assert.match(answer.output, /disk on fire/);
            answer = await removeFromClaudeCode({ env: { PATH: path.join(dir, 'none') }, home: path.join(dir, 'nohome'), platform: 'linux' });
            assert.deepEqual(answer, { ok: false, reason: 'not-found' });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
}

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
    console.error(`\n${failed} claude-code-setup test(s) failed.`);
    process.exit(1);
}
console.log('\nclaude-code-setup tests passed.');
