'use strict';

// Codex in More ▸ AI assistants ▸ Connect an app: adds the app's stdio bridge
// (electron/mcp-stdio-bridge.cjs) to Codex's config.toml, or takes it out, as
// a person would by pasting the snippet the panel shows. The Codex app (on
// Windows and macOS) and Codex CLI read the same file: ~/.codex/config.toml,
// or $CODEX_HOME/config.toml.
//
// The file is Codex's, and TOML, which the app has no parser for. So it is
// changed with care, and only on the user's click:
//   - only the tables of the "time-series-explorer" server are touched
//     ([mcp_servers.time-series-explorer] and its sub-tables, such as .env),
//     found line by line, outside strings and multi-line values; every other
//     line stays byte for byte;
//   - a file that names the server some other way (an inline table, dotted
//     keys) is left alone, and the user is told to do it by hand;
//   - the file as it was is copied next to it (.bak) before the change;
//   - the new file is written beside it and renamed over it, so a crash never
//     leaves half a file.
// docs/desktop-security.md, docs/ai-control-design.md (section 15).

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const SERVER_NAME = 'time-series-explorer';
const CONFIG_NAME = 'config.toml';

function defaultIsDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (_) {
    return false;
  }
}

function envValue(env, name) {
  const key = Object.keys(env).find(k => k.toUpperCase() === name);
  return key ? env[key] : '';
}

/** Codex's folder: $CODEX_HOME, or .codex in the home folder. */
function codexHome({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return envValue(env, 'CODEX_HOME') || p.join(home, '.codex');
}

/** Codex's settings file, or null when Codex has never run here (no folder). */
function findCodexConfig({ platform = process.platform, env = process.env, home = os.homedir(), isDir = defaultIsDir } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dir = codexHome({ platform, env, home });
  return isDir(dir) ? p.join(dir, CONFIG_NAME) : null;
}

// A TOML basic string: JSON's escapes (\\, \", \uXXXX) are TOML's too. The
// same as src/ai/clients.js, whose snippet this block must equal.
const tomlString = value => JSON.stringify(String(value));

/** The server's tables, as lines: what the panel's snippet shows. */
function serverBlock(bridge) {
  const lines = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(bridge.command)}`,
    `args = [${(bridge.args || []).map(tomlString).join(', ')}]`,
  ];
  const env = Object.entries(bridge.env || {});
  if (env.length) {
    lines.push('', `[mcp_servers.${SERVER_NAME}.env]`, ...env.map(([key, value]) => `${key} = ${tomlString(value)}`));
  }
  return lines;
}

// ─── Reading the file line by line ───────────────────────────────────────

const KEY = `(?:${SERVER_NAME}|"${SERVER_NAME}"|'${SERVER_NAME}')`;
// A table header of the server: [mcp_servers.time-series-explorer] or a
// sub-table of it, with any quoting of the name and a comment after.
const OUR_HEADER = new RegExp(`^[ \\t]*\\[[ \\t]*mcp_servers[ \\t]*\\.[ \\t]*${KEY}[ \\t]*(?:\\.[^\\]\\r\\n]*)?\\][ \\t]*(?:#.*)?$`);
// The server's own table, not a sub-table.
const MAIN_HEADER = new RegExp(`^[ \\t]*\\[[ \\t]*mcp_servers[ \\t]*\\.[ \\t]*${KEY}[ \\t]*\\][ \\t]*(?:#.*)?$`);
// Any table or array-of-tables header.
const ANY_HEADER = /^[ \t]*\[\[?[ \t]*[A-Za-z0-9_"'-][^\]\r\n]*\]\]?[ \t]*(?:#.*)?$/;
// The server named another way: `time-series-explorer = { … }` under
// [mcp_servers], or `mcp_servers.time-series-explorer.command = …`.
const OTHER_FORM = new RegExp(`^[ \\t]*(?:mcp_servers[ \\t]*\\.[ \\t]*)?${KEY}[ \\t]*[.=]`);

/**
 * For each line, whether it starts outside any value (so a header there is a
 * header): tracks multi-line strings and arrays or inline tables that run on
 * to the next lines. Comments and one-line strings are skipped.
 */
function lineStarts(lines) {
  const starts = [];
  let depth = 0; // open [ and { of a value
  let multi = ''; // '"""' or "'''" while inside one
  for (const line of lines) {
    starts.push(depth === 0 && !multi);
    let i = 0;
    while (i < line.length) {
      if (multi) {
        const end = line.indexOf(multi, i);
        if (end < 0) { i = line.length; break; }
        i = end + 3;
        multi = '';
        continue;
      }
      const c = line[i];
      if (c === '#') break;
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
        multi = line.slice(i, i + 3);
        i += 3;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += (c === '"' && line[j] === '\\') ? 2 : 1;
        i = j + 1;
        continue;
      }
      // A header's own brackets are not a value's.
      if (depth === 0 && starts[starts.length - 1] && ANY_HEADER.test(line)) break;
      if (c === '[' || c === '{') depth += 1;
      else if ((c === ']' || c === '}') && depth > 0) depth -= 1;
      i += 1;
    }
  }
  return starts;
}

/**
 * Splits the file: `rest` (every line but the server's tables), `ours` (the
 * server's tables' lines) and `other` (true when the server is named in a
 * way this file leaves to the user).
 */
function splitConfig(text) {
  const lines = String(text).split(/\r?\n/);
  const starts = lineStarts(lines);
  const rest = [];
  const ours = [];
  let inOurs = false;
  let other = false;
  lines.forEach((line, index) => {
    const start = starts[index];
    if (start && ANY_HEADER.test(line)) inOurs = OUR_HEADER.test(line);
    else if (start && !inOurs && OTHER_FORM.test(line)) other = true;
    (inOurs ? ours : rest).push(line);
  });
  return { rest, ours, other };
}

// A TOML string value as it is written: "basic" or 'literal'.
function decodeString(raw) {
  const value = raw.trim();
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1);
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch (_) { return null; }
  }
  return null;
}

/** command and args of the server's table, as far as one line each says. */
function readEntry(ours) {
  let main = false;
  const entry = {};
  for (const line of ours) {
    if (ANY_HEADER.test(line)) { main = MAIN_HEADER.test(line); continue; }
    if (!main) continue;
    const match = line.match(/^[ \t]*(command|args)[ \t]*=[ \t]*(.*?)[ \t]*$/);
    if (!match) continue;
    if (match[1] === 'command') {
      entry.command = decodeString(match[2].replace(/[ \t]+#.*$/, ''));
    } else {
      const strings = match[2].match(/"(?:[^"\\]|\\.)*"|'[^']*'/g) || [];
      entry.args = strings.map(decodeString);
    }
  }
  return entry;
}

/** Reads the file: { exists, text } or { unreadable: true }. */
function readConfig(file, fsApi = fs) {
  try {
    return { exists: true, text: String(fsApi.readFileSync(file, 'utf8')) };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, text: '' };
    return { unreadable: true, error: error?.message || String(error) };
  }
}

function writeConfig(file, text, { exists, fsApi = fs }) {
  const backup = exists ? `${file}.bak` : null;
  if (backup) fsApi.copyFileSync(file, backup);
  const temp = `${file}.${process.pid}.tmp`;
  fsApi.writeFileSync(temp, text, 'utf8');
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
 * 'not-connected', 'invalid' (the server is named in a way the app does not
 * edit, or the file cannot be read) or 'not-installed' (Codex has never run
 * here). configPath: the file.
 */
function codexStatus({ bridge, fsApi = fs, ...where } = {}) {
  const configPath = findCodexConfig(where);
  if (!configPath) return { state: 'not-installed' };
  const read = readConfig(configPath, fsApi);
  if (read.unreadable) return { state: 'invalid', configPath };
  const { ours, other } = splitConfig(read.text);
  if (other) return { state: 'invalid', configPath };
  if (!ours.length) return { state: 'not-connected', configPath };
  return { state: sameBridge(readEntry(ours), bridge) ? 'connected' : 'other-copy', configPath };
}

/** The file with the rest's lines and, when given, the server's block at the end. */
function joinConfig(rest, block, eol) {
  const lines = [...rest];
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (block) {
    if (lines.length) lines.push('');
    lines.push(...block);
  }
  return lines.length ? `${lines.join(eol)}${eol}` : '';
}

function changeConfig(change, { fsApi = fs, ...where }) {
  const configPath = findCodexConfig(where);
  if (!configPath) return { ok: false, reason: 'not-found' };
  const read = readConfig(configPath, fsApi);
  if (read.unreadable) return { ok: false, reason: 'invalid', configPath, output: read.error || '' };
  const parts = splitConfig(read.text);
  if (parts.other) return { ok: false, reason: 'invalid', configPath, output: '' };
  const eol = /\r\n/.test(read.text) ? '\r\n' : '\n';
  const text = change(parts, eol);
  if (text === null) return { ok: true, configPath, changed: false };
  try {
    const backup = writeConfig(configPath, text, { exists: read.exists, fsApi });
    return { ok: true, configPath, backup, changed: true };
  } catch (error) {
    return { ok: false, reason: 'failed', configPath, output: error?.message || String(error) };
  }
}

/** Adds the server's tables (or points them at this copy of the app), at the end. */
function addToCodex({ bridge, ...options } = {}) {
  return changeConfig(({ rest }, eol) => joinConfig(rest, serverBlock(bridge), eol), options);
}

/** Takes the server's tables out; the rest of the file stays. */
function removeFromCodex(options = {}) {
  return changeConfig(({ rest, ours }, eol) => (ours.length ? joinConfig(rest, null, eol) : null), options);
}

module.exports = {
  SERVER_NAME,
  CONFIG_NAME,
  codexHome,
  findCodexConfig,
  serverBlock,
  splitConfig,
  codexStatus,
  addToCodex,
  removeFromCodex,
};
