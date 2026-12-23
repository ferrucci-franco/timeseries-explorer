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

  // Electron 45 deprecates the synchronous safeStorage calls (removed in 46);
  // the asynchronous ones use the same key stores and read what the
  // synchronous ones wrote. Older Electrons (and the tests' stand-in) may
  // offer only the synchronous ones.
  const hasAsync = () => typeof safeStorage?.encryptStringAsync === 'function'
    && typeof safeStorage?.decryptStringAsync === 'function';
  const encryptionAvailable = async () => {
    if (typeof safeStorage?.isAsyncEncryptionAvailable === 'function' && hasAsync()) {
      return !!(await safeStorage.isAsyncEncryptionAvailable());
    }
    return !!safeStorage?.isEncryptionAvailable?.();
  };
  const encrypt = async (value) => (hasAsync()
    ? safeStorage.encryptStringAsync(value)
    : safeStorage.encryptString(value));
  const decrypt = async (buffer) => {
    if (!hasAsync()) return safeStorage.decryptString(buffer);
    const { result } = await safeStorage.decryptStringAsync(buffer);
    return result;
  };

  // Remembering needs real encryption: on Linux without a keyring, Electron
  // falls back to a fixed password ("basic_text"), which is not.
  const canRemember = async () => {
    try {
      if (!(await encryptionAvailable())) return false;
      const backend = safeStorage.getSelectedStorageBackend?.();
      return backend !== 'basic_text';
    } catch (_) {
      return false;
    }
  };

  async function status() {
    const stored = read();
    const keys = {};
    const bases = {};
    for (const provider of PROVIDERS) {
      keys[provider] = session.has(provider) ? 'session' : stored[provider] ? 'saved' : null;
      if (BOUND.has(provider) && keys[provider]) bases[provider] = base(provider);
    }
    return { keys, bases, canRemember: await canRemember() };
  }

  const setBase = (stored, provider, value) => {
    const bases = { ...(stored.bases || {}) };
    if (value) bases[provider] = value;
    else delete bases[provider];
    if (Object.keys(bases).length) stored.bases = bases;
    else delete stored.bases;
  };

  async function set(provider, key, remember = false, keyBase = '') {
    if (!PROVIDERS.includes(provider)) return { ok: false, reason: 'unknown-provider', ...(await status()) };
    const value = typeof key === 'string' ? key.trim() : '';
    if (!KEY_PATTERN.test(value)) return { ok: false, reason: 'invalid-key', ...(await status()) };
    const bound = BOUND.has(provider) ? String(keyBase || '') : '';
    if (BOUND.has(provider) && !BASE_PATTERN.test(bound)) return { ok: false, reason: 'invalid-base', ...(await status()) };
    const stored = read();
    if (remember) {
      if (!(await canRemember())) return { ok: false, reason: 'no-encryption', ...(await status()) };
      stored[provider] = Buffer.from(await encrypt(value)).toString('base64');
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
    return { ok: true, ...(await status()) };
  }

  /** The address a bound key was given for ('' for any other key). */
  function base(provider) {
    if (!BOUND.has(provider)) return '';
    if (session.has(provider)) return sessionBases.get(provider) || '';
    return read().bases?.[provider] || '';
  }

  async function forget(provider) {
    session.delete(provider);
    sessionBases.delete(provider);
    const stored = read();
    if (stored[provider]) {
      delete stored[provider];
      setBase(stored, provider, '');
      write(stored);
    }
    return { ok: true, ...(await status()) };
  }

  /** The key, for the main process' own requests only (a promise). */
  async function get(provider) {
    if (session.has(provider)) return session.get(provider);
    const stored = read()[provider];
    if (!stored) return '';
    try {
      return String(await decrypt(Buffer.from(stored, 'base64')) ?? '');
    } catch (_) {
      return '';
    }
  }

  return { status, set, forget, get, base, canRemember };
}

module.exports = { createKeyStore, AI_KEY_PROVIDERS: PROVIDERS };
