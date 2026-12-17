'use strict';

// Claude Code in More ▸ AI assistants ▸ Connect an app: registers the app's stdio
// bridge (electron/mcp-stdio-bridge.cjs) with Claude Code, at user scope, by
// running the `claude` command the user has installed — the documented way,
// rather than writing Claude Code's own configuration file (~/.claude.json),
// which Claude Code itself rewrites while it runs.
//
// Only on the user's click, with a fixed list of arguments: the program is
// the `claude` found on the PATH (or where its installers put it), the
// arguments are the bridge's command line, which the app builds itself. No
// shell, except Windows' cmd.exe for an npm-installed `claude.cmd`, and then
// only with arguments that cmd cannot read as anything but text.
// docs/desktop-security.md, docs/ai-control-design.md (section 13, PR 2b).

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_NAME = 'time-series-explorer';
const RUN_TIMEOUT_MS = 30000;
const OUTPUT_LIMIT = 4000;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat', '.com'];

function defaultIsFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (_) {
    return false;
  }
}

function envValue(env, name) {
  const key = Object.keys(env).find(k => k.toUpperCase() === name);
  return key ? env[key] : '';
}

/**
 * Where `claude` is: the first one on the PATH, then where its installers
 * put it (an app started from the Start menu or the Finder may not have the
 * PATH a terminal has). Null when there is none.
 */
function findClaude({ env = process.env, platform = process.platform, home = os.homedir(), isFile = defaultIsFile } = {}) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const dirs = String(envValue(env, 'PATH') || '')
    .split(win ? ';' : ':')
    .map(dir => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  // The native installer, on every system.
  dirs.push(p.join(home, '.local', 'bin'));
  if (win) {
    const appData = envValue(env, 'APPDATA');
    if (appData) dirs.push(p.join(appData, 'npm'));
  } else {
    dirs.push(p.join(home, '.claude', 'local'));
    if (platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  let names = ['claude'];
  if (win) {
    const listed = String(envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD')
      .split(';').map(ext => ext.trim().toLowerCase()).filter(ext => WINDOWS_EXTENSIONS.includes(ext));
    names = (listed.length ? listed : WINDOWS_EXTENSIONS).map(ext => `claude${ext}`);
  }
  for (const dir of dirs) {
    for (const name of names) {
      const file = p.join(dir, name);
      if (isFile(file)) return file;
    }
  }
  return null;
}

/** The arguments of `claude mcp add` for the bridge, at user scope. */
function registerArgs(bridge) {
  const env = Object.entries(bridge.env || {}).flatMap(([key, value]) => ['--env', `${key}=${value}`]);
  return ['mcp', 'add', '-s', 'user', SERVER_NAME, ...env, '--', bridge.command, ...bridge.args];
}

function removeArgs() {
  return ['mcp', 'remove', '-s', 'user', SERVER_NAME];
}

/** Whether a file is a batch file, which Windows runs through cmd.exe. */
function needsCmd(file, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(file);
}

/**
 * The command line cmd.exe runs for a batch file, every word in double
 * quotes, or null when a word could be read by cmd as more than text: a
 * double quote ends the quoting, % expands a variable, a line break ends the
 * command.
 */
function cmdLine(file, args) {
  const words = [file, ...args];
  if (words.some(word => /["%\r\n\0]/.test(String(word)))) return null;
  return `"${words.map(word => `"${word}"`).join(' ')}"`;
}

function tail(text) {
  const value = String(text || '').trim();
  return value.length > OUTPUT_LIMIT ? `…${value.slice(-OUTPUT_LIMIT)}` : value;
}

/** Runs `file args…` and resolves to { code, stdout, stderr } (code null on a timeout). */
function run(file, args, { platform = process.platform, env = process.env, cwd = os.homedir(), timeoutMs = RUN_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = needsCmd(file, platform)
        ? spawn(envValue(env, 'COMSPEC') || 'cmd.exe', ['/d', '/s', '/c', cmdLine(file, args)], {
          cwd, env, windowsHide: true, windowsVerbatimArguments: true,
        })
        : spawn(file, args, { cwd, env, windowsHide: true });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk).slice(-4 * OUTPUT_LIMIT); });
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4 * OUTPUT_LIMIT); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr || error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? null : code, stdout, stderr: timedOut ? `${stderr}\n(timed out)` : stderr });
    });
  });
}

/**
 * Registers the bridge with Claude Code: the server of that name at user
 * scope is removed first (`claude mcp add` refuses a name that is taken),
 * then added. Resolves to { ok: true, claude } or { ok: false, reason, claude?,
 * output? } with reason 'not-found', 'unsafe' or 'failed'.
 */
async function addToClaudeCode({ bridge, platform = process.platform, env = process.env, home = os.homedir(), isFile = defaultIsFile, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const claude = findClaude({ env, platform, home, isFile });
  if (!claude) return { ok: false, reason: 'not-found' };
  const args = registerArgs(bridge);
  if (needsCmd(claude, platform) && !cmdLine(claude, args)) return { ok: false, reason: 'unsafe', claude };
  const options = { platform, env, cwd: home, timeoutMs };
  await run(claude, removeArgs(), options);
  const added = await run(claude, args, options);
  if (added.code !== 0) return { ok: false, reason: 'failed', claude, output: tail(added.stderr || added.stdout) };
  return { ok: true, claude, output: tail(added.stdout) };
}

/** Where Claude Code keeps its user-scope settings (read here, never written). */
function claudeConfigFile({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dir = envValue(env, 'CLAUDE_CONFIG_DIR');
  return dir ? p.join(dir, '.claude.json') : p.join(home, '.claude.json');
}

/** Whether a registered server runs this copy of the app's bridge. */
function sameBridge(entry, bridge) {
  return !!entry && !!bridge && entry.command === bridge.command
    && JSON.stringify(entry.args || []) === JSON.stringify(bridge.args || []);
}

/**
 * Whether the bridge is registered with Claude Code at user scope, read from
 * its settings file rather than with `claude mcp get`, which starts the
 * server to check it. state: 'connected', 'other-copy' (registered, but to
 * another copy of the app), 'not-connected' or 'not-installed' (no claude).
 */
function claudeCodeStatus({ bridge, platform = process.platform, env = process.env, home = os.homedir(), isFile = defaultIsFile, readFile = file => fs.readFileSync(file, 'utf8') } = {}) {
  const claude = findClaude({ env, platform, home, isFile });
  let entry = null;
  try {
    const settings = JSON.parse(String(readFile(claudeConfigFile({ env, home, platform }))).replace(/^\uFEFF/, ''));
    entry = settings?.mcpServers?.[SERVER_NAME] || null;
  } catch (_) { /* no settings yet, or unreadable: not registered as far as we can tell */ }
  let state = 'not-connected';
  if (entry) state = sameBridge(entry, bridge) ? 'connected' : 'other-copy';
  else if (!claude) state = 'not-installed';
  return { state, claude };
}

/** Removes the bridge's registration from Claude Code (`claude mcp remove -s user`). */
async function removeFromClaudeCode({ platform = process.platform, env = process.env, home = os.homedir(), isFile = defaultIsFile, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const claude = findClaude({ env, platform, home, isFile });
  if (!claude) return { ok: false, reason: 'not-found' };
  const removed = await run(claude, removeArgs(), { platform, env, cwd: home, timeoutMs });
  const output = tail(removed.stderr || removed.stdout);
  // Not registered is what was asked for.
  if (removed.code !== 0 && !/no (mcp )?server/i.test(output)) return { ok: false, reason: 'failed', claude, output };
  return { ok: true, claude };
}

module.exports = {
  SERVER_NAME,
  findClaude,
  registerArgs,
  removeArgs,
  needsCmd,
  cmdLine,
  run,
  addToClaudeCode,
  claudeConfigFile,
  sameBridge,
  claudeCodeStatus,
  removeFromClaudeCode,
};
