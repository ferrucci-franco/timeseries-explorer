'use strict';

// Claude Desktop in More ▸ AI assistants ▸ Connect an app: adds the app's
// stdio bridge (electron/mcp-stdio-bridge.cjs) to Claude Desktop's
// claude_desktop_config.json, or takes it out, as a person would with
// Settings ▸ Developer ▸ Edit Config.
//
// The file is Claude Desktop's, so it is changed with care, and only on the
// user's click:
//   - only the "time-series-explorer" entry of "mcpServers" is touched; every
//     other key and server stays as it was;
//   - a file that is not a JSON object is left alone (the user is told);
//   - the file as it was is copied next to it (.bak) before the change;
//   - the new file is written beside it and renamed over it, so a crash never
//     leaves half a file.
// docs/desktop-security.md, docs/ai-control-design.md (section 15).

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const SERVER_NAME = 'time-series-explorer';
const CONFIG_NAME = 'claude_desktop_config.json';

function defaultIsDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (_) {
    return false;
  }
}

function defaultListDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
}

function envValue(env, name) {
  const key = Object.keys(env).find(k => k.toUpperCase() === name);
  return key ? env[key] : '';
}

/**
 * The folders Claude Desktop may keep its settings in, most likely first. On
 * Windows the Store (MSIX) package redirects %APPDATA% to its own folder, and
 * the app reads that copy first.
 */
function desktopConfigDirs({ platform = process.platform, env = process.env, home = os.homedir(), listDir = defaultListDir } = {}) {
  if (platform === 'win32') {
    const p = path.win32;
    const dirs = [];
    const local = envValue(env, 'LOCALAPPDATA') || p.join(home, 'AppData', 'Local');
    const packages = p.join(local, 'Packages');
    for (const name of listDir(packages)) {
      if (/^Claude_/i.test(name)) dirs.push(p.join(packages, name, 'LocalCache', 'Roaming', 'Claude'));
    }
    dirs.push(p.join(envValue(env, 'APPDATA') || p.join(home, 'AppData', 'Roaming'), 'Claude'));
    return dirs;
  }
  if (platform === 'darwin') return [path.posix.join(home, 'Library', 'Application Support', 'Claude')];
  return [path.posix.join(envValue(env, 'XDG_CONFIG_HOME') || path.posix.join(home, '.config'), 'Claude')];
}

/** Claude Desktop's settings file, or null when Claude Desktop has never run here. */
function findDesktopConfig({ platform = process.platform, env = process.env, home = os.homedir(), listDir = defaultListDir, isDir = defaultIsDir } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dir = desktopConfigDirs({ platform, env, home, listDir }).find(isDir);
  return dir ? p.join(dir, CONFIG_NAME) : null;
}

/** The server entry Claude Desktop starts the bridge with. */
function serverEntry(bridge) {
  return { command: bridge.command, args: [...bridge.args], env: { ...(bridge.env || {}) } };
}

/** Reads the file: { exists, config } or { invalid: true } when it is not a JSON object. */
function readConfig(file, fsApi = fs) {
  let text;
  try {
    text = fsApi.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, config: {} };
    return { invalid: true, error: error?.message || String(error) };
  }
  if (!String(text).trim()) return { exists: true, config: {} };
  try {
    const config = JSON.parse(String(text).replace(/^\uFEFF/, ''));
    const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
    if (!plain(config) || (config.mcpServers !== undefined && !plain(config.mcpServers))) return { invalid: true };
    return { exists: true, config };
  } catch (error) {
    return { invalid: true, error: error?.message || String(error) };
  }
}

function writeConfig(file, config, { exists, fsApi = fs }) {
  const backup = exists ? `${file}.bak` : null;
  if (backup) fsApi.copyFileSync(file, backup);
  const temp = `${file}.${process.pid}.tmp`;
  fsApi.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  try {
    fsApi.renameSync(temp, file);
  } catch (error) {
    try { fsApi.unlinkSync(temp); } catch (_) { /* gone already */ }
    throw error;
  }
  return backup;
}

function sameBridge(entry, bridge) {
  return !!entry && !!bridge && entry.command === bridge.command
    && JSON.stringify(entry.args || []) === JSON.stringify(bridge.args || []);
}

/**
 * state: 'connected', 'other-copy' (the entry runs another copy of the app),
 * 'not-connected', 'invalid' (the file is not a JSON object) or
 * 'not-installed' (Claude Desktop has never run here). configPath: the file.
 */
function claudeDesktopStatus({ bridge, fsApi = fs, ...where } = {}) {
  const configPath = findDesktopConfig(where);
  if (!configPath) return { state: 'not-installed' };
  const read = readConfig(configPath, fsApi);
  if (read.invalid) return { state: 'invalid', configPath };
  const entry = read.config.mcpServers?.[SERVER_NAME];
  if (!entry) return { state: 'not-connected', configPath };
  return { state: sameBridge(entry, bridge) ? 'connected' : 'other-copy', configPath };
}

function changeConfig(change, { fsApi = fs, ...where }) {
  const configPath = findDesktopConfig(where);
  if (!configPath) return { ok: false, reason: 'not-found' };
  const read = readConfig(configPath, fsApi);
  if (read.invalid) return { ok: false, reason: 'invalid', configPath, output: read.error || '' };
  const config = read.config;
  if (!change(config)) return { ok: true, configPath, changed: false };
  try {
    const backup = writeConfig(configPath, config, { exists: read.exists, fsApi });
    return { ok: true, configPath, backup, changed: true };
  } catch (error) {
    return { ok: false, reason: 'failed', configPath, output: error?.message || String(error) };
  }
}

/** Adds (or points at this copy of the app) the bridge's entry. */
function addToClaudeDesktop({ bridge, ...options } = {}) {
  return changeConfig((config) => {
    config.mcpServers = { ...(config.mcpServers || {}), [SERVER_NAME]: serverEntry(bridge) };
    return true;
  }, options);
}

/** Takes the bridge's entry out; the rest of the file stays. */
function removeFromClaudeDesktop(options = {}) {
  return changeConfig((config) => {
    if (!config.mcpServers?.[SERVER_NAME]) return false;
    delete config.mcpServers[SERVER_NAME];
    return true;
  }, options);
}

module.exports = {
  SERVER_NAME,
  CONFIG_NAME,
  desktopConfigDirs,
  findDesktopConfig,
  serverEntry,
  readConfig,
  claudeDesktopStatus,
  addToClaudeDesktop,
  removeFromClaudeDesktop,
};
