// The API keys of the Assistant panel on the desktop (docs/ai-control-design.md,
// 9.2; docs/desktop-security.md, "AI assistants (chat panel)"). A key the user
// asks to remember is encrypted with Electron's safeStorage (the system's
// keychain) into a file of the user's profile readable by the user alone; any
// other key lives in this process' memory until the app quits. No key is ever
// handed back to the page: it asks whether there is one, and the main process
// adds it to the requests it sends.

const fs = require('node:fs');

const PROVIDERS = ['anthropic', 'openai', 'google', 'mistral', 'openrouter', 'groq', 'deepseek', 'xai', 'custom'];
// The key of "Other" (an OpenAI-compatible service at the user's address) is
// kept with that address, and the main process sends it nowhere else.
const BOUND = new Set(['custom']);
const BASE_PATTERN = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~-]+)*$/;
// What a key may look like: one line of printable characters, no spaces.
const KEY_PATTERN = /^[\x21-\x7e]{8,512}$/;

function createKeyStore({ file, safeStorage }) {
  const session = new Map(); // provider -> key, this run only
  const sessionBases = new Map(); // provider -> the address its key is for

  const read = () => {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return value && typeof value === 'object' ? value : {};
    } catch (_) {
      return {};
    }
  };
  const write = (stored) => {
    if (!Object.keys(stored).length) {
      try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
      return;
    }
    fs.writeFileSync(file, JSON.stringify(stored), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows: the profile is the user's */ }
  };

  // Remembering needs real encryption: on Linux without a keyring, Electron
  // falls back to a fixed password ("basic_text"), which is not.
  const canRemember = () => {
    try {
      if (!safeStorage?.isEncryptionAvailable?.()) return false;
      const backend = safeStorage.getSelectedStorageBackend?.();
      return backend !== 'basic_text';
    } catch (_) {
      return false;
    }
  };

  function status() {
    const stored = read();
    const keys = {};
    const bases = {};
    for (const provider of PROVIDERS) {
      keys[provider] = session.has(provider) ? 'session' : stored[provider] ? 'saved' : null;
      if (BOUND.has(provider) && keys[provider]) bases[provider] = base(provider);
    }
    return { keys, bases, canRemember: canRemember() };
  }

  const setBase = (stored, provider, value) => {
    const bases = { ...(stored.bases || {}) };
    if (value) bases[provider] = value;
    else delete bases[provider];
    if (Object.keys(bases).length) stored.bases = bases;
    else delete stored.bases;
  };

  function set(provider, key, remember = false, keyBase = '') {
    if (!PROVIDERS.includes(provider)) return { ok: false, reason: 'unknown-provider', ...status() };
    const value = typeof key === 'string' ? key.trim() : '';
    if (!KEY_PATTERN.test(value)) return { ok: false, reason: 'invalid-key', ...status() };
    const bound = BOUND.has(provider) ? String(keyBase || '') : '';
    if (BOUND.has(provider) && !BASE_PATTERN.test(bound)) return { ok: false, reason: 'invalid-base', ...status() };
    const stored = read();
    if (remember) {
      if (!canRemember()) return { ok: false, reason: 'no-encryption', ...status() };
      stored[provider] = safeStorage.encryptString(value).toString('base64');
      setBase(stored, provider, bound);
      write(stored);
      session.delete(provider);
      sessionBases.delete(provider);
    } else {
      session.set(provider, value);
      if (bound) sessionBases.set(provider, bound);
      if (stored[provider]) {
        delete stored[provider];
        setBase(stored, provider, '');
        write(stored);
      }
    }
    return { ok: true, ...status() };
  }

  /** The address a bound key was given for ('' for any other key). */
  function base(provider) {
    if (!BOUND.has(provider)) return '';
    if (session.has(provider)) return sessionBases.get(provider) || '';
    return read().bases?.[provider] || '';
  }

  function forget(provider) {
    session.delete(provider);
    sessionBases.delete(provider);
    const stored = read();
    if (stored[provider]) {
      delete stored[provider];
      setBase(stored, provider, '');
      write(stored);
    }
    return { ok: true, ...status() };
  }

  /** The key, for the main process' own requests only. */
  function get(provider) {
    if (session.has(provider)) return session.get(provider);
    const stored = read()[provider];
    if (!stored) return '';
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'));
    } catch (_) {
      return '';
    }
  }

  return { status, set, forget, get, base, canRemember };
}

module.exports = { createKeyStore, AI_KEY_PROVIDERS: PROVIDERS };
