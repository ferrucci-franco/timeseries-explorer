'use strict';

// The AI apps More ▸ AI assistants ▸ Connect an app can connect in a click:
// where each one keeps its MCP servers, and how the app's stdio bridge is put
// there or taken out. The page lists more apps (src/ai/clients.js); those not
// here are set up by hand, or are still to come.
// docs/ai-control-design.md (section 15), docs/desktop-security.md.

const {
  addToClaudeCode, claudeCodeStatus, removeFromClaudeCode,
} = require('./claude-code-setup.cjs');
const {
  addToClaudeDesktop, claudeDesktopStatus, removeFromClaudeDesktop,
} = require('./claude-desktop-setup.cjs');
const { addToCodex, codexStatus, removeFromCodex } = require('./codex-setup.cjs');

const CLIENTS = {
  'claude-code': {
    status: options => claudeCodeStatus(options),
    connect: options => addToClaudeCode(options),
    disconnect: options => removeFromClaudeCode(options),
  },
  'claude-desktop': {
    status: options => claudeDesktopStatus(options),
    connect: options => addToClaudeDesktop(options),
    disconnect: options => removeFromClaudeDesktop(options),
  },
  codex: {
    status: options => codexStatus(options),
    connect: options => addToCodex(options),
    disconnect: options => removeFromCodex(options),
  },
};

const isClient = id => Object.prototype.hasOwnProperty.call(CLIENTS, id);

/** { [id]: { state, … } } for every app connected in a click. */
async function clientStatuses(options = {}) {
  const entries = await Promise.all(Object.entries(CLIENTS).map(async ([id, client]) => {
    try {
      return [id, await client.status(options)];
    } catch (error) {
      return [id, { state: 'unknown', error: error?.message || String(error) }];
    }
  }));
  return Object.fromEntries(entries);
}

async function changeClient(id, action, options = {}) {
  if (!isClient(id)) return { ok: false, reason: 'unknown-client' };
  let answer;
  try {
    answer = await CLIENTS[id][action](options);
  } catch (error) {
    answer = { ok: false, reason: 'failed', output: error?.message || String(error) };
  }
  return { ...answer, statuses: await clientStatuses(options) };
}

module.exports = {
  CLIENT_IDS: Object.keys(CLIENTS),
  isClient,
  clientStatuses,
  connectClient: (id, options) => changeClient(id, 'connect', options),
  disconnectClient: (id, options) => changeClient(id, 'disconnect', options),
};
