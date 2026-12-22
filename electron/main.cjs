const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, session, shell } = require('electron');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isClient, clientStatuses, connectClient, disconnectClient } = require('./ai-clients.cjs');
const {
  AUDIO_FILE_EXTENSIONS,
  fileInfoPayload,
  isTrustedLoopbackRequest,
  mimeTypes,
  mimeTypeForPath,
  streamLocalFile,
} = require('./local-file-http.cjs');
const {
  appOriginFromUrl,
  isAllowedRendererUrl,
  isExternalOpenUrl,
} = require('./navigation-policy.cjs');
const { resolveStaticPath } = require('./static-path.cjs');
const {
  DEFAULT_ZOOM_FACTOR,
  MAX_ZOOM_FACTOR,
  MIN_ZOOM_FACTOR,
  normalizeZoomFactor,
  stepZoomFactor,
} = require('./zoom-levels.cjs');
const {
  normalizeSpellcheckLanguage,
  resolveSpellcheckLanguage,
  spellcheckMenuItems,
  spellcheckerCodesFor,
} = require('./spellcheck-languages.cjs');
const { createAiMcpServer } = require('./ai-mcp-server.cjs');
const { createKeyStore } = require('./ai-keys.cjs');
const { createDialogPaths } = require('./dialog-paths.cjs');
const { titleSaveDialogs } = require('./save-dialog.cjs');

const projectRoot = path.resolve(__dirname, '..');
const staticRoot = path.join(projectRoot, 'dist');
const desktopIconPath = path.join(projectRoot, 'build', 'icons', 'timeseries-explorer-icon.png');
const host = '127.0.0.1';
const preferredPort = Number(process.env.OMV_DESKTOP_PORT || 8876);
let csvToParquetCorePromise = null;
let mainWindow = null;
// The origin of the app's own page (its loopback server), once it is known.
let mainAppOrigin = '';
const temporaryParquetPaths = new Set();
let temporaryParquetSessionDir = null;
let desktopZoomFactor = DEFAULT_ZOOM_FACTOR;
let zoomWriteTimer = null;

if (process.env.OMV_REMOTE_DEBUGGING_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.OMV_REMOTE_DEBUGGING_PORT));
}

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

ipcMain.on('omv:set-theme', (_event, theme) => {
  nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
});

// ─── Spellchecker ───────────────────────────────────────────────────────────
//
// In a browser the user right-clicks a misspelling and picks another dictionary
// from Chrome's own menu. This app removes the application menu at startup and
// had no context menu at all, so Electron's choice — the OS locale — was final:
// writing English on a French machine underlined every word with no way out
// (#41). The menu below is the way out, and the choice is remembered.
//
// macOS is excluded throughout: there the OS spellchecker runs, detects the
// language itself, and setSpellCheckerLanguages is documented as a no-op.
const SPELLCHECK_SUPPORTED = process.platform !== 'darwin';

// What the renderer last told us: the language the app is being used in, and
// the menu's labels in that language. The labels live in src/i18n so the four
// translations stay in the one file the consistency guard checks.
let rendererSpellcheckState = { uiLanguage: '', labels: {} };
let spellcheckLanguage = null;

function applySpellcheckLanguage(win, language) {
  spellcheckLanguage = resolveSpellcheckLanguage({ stored: language });
  if (!SPELLCHECK_SUPPORTED || !win || win.isDestroyed()) return spellcheckLanguage;
  const session = win.webContents.session;
  const codes = spellcheckerCodesFor(spellcheckLanguage, session.availableSpellCheckerLanguages);
  // No matching dictionary on this machine. Setting an unavailable code throws,
  // and a window that dies because a dictionary is missing is a far worse
  // outcome than a spellchecker left as it was.
  if (!codes.length) return spellcheckLanguage;
  try {
    session.setSpellCheckerLanguages(codes);
  } catch (err) {
    console.error('[desktop] could not set the spellchecker language', err?.message || err);
  }
  return spellcheckLanguage;
}

function writeSpellcheckLanguage(language) {
  try {
    const settings = readDesktopSettings();
    settings.spellcheckLanguage = language;
    fs.mkdirSync(path.dirname(desktopSettingsPath()), { recursive: true });
    fs.writeFileSync(desktopSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    // A preference that cannot be remembered is not worth interrupting over.
    console.error('[desktop] could not save the spellchecker language', err?.message || err);
  }
}

// ─── UI language ────────────────────────────────────────────────────────────
//
// The language picked by hand in the app's menu, remembered here rather than
// only in localStorage for the reason given at desktopSettingsPath(): the
// renderer's origin moves with the port, and localStorage with it. Handed to
// the preload as a startup argument so the first frame is already in it.
const UI_LANGUAGES = new Set(['en', 'fr', 'es', 'it', 'zh']);

function storedUiLanguage() {
  const value = readDesktopSettings().uiLanguage;
  return UI_LANGUAGES.has(value) ? value : '';
}

ipcMain.on('omv:set-ui-language', (_event, language) => {
  if (!UI_LANGUAGES.has(language)) return;
  try {
    const settings = readDesktopSettings();
    if (settings.uiLanguage === language) return;
    settings.uiLanguage = language;
    fs.mkdirSync(path.dirname(desktopSettingsPath()), { recursive: true });
    fs.writeFileSync(desktopSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    // A preference that cannot be remembered is not worth interrupting over.
    console.error('[desktop] could not save the UI language', err?.message || err);
  }
});

// ─── Save dialogs ───────────────────────────────────────────────────────────
//
// What the exports' dialog is titled (save-dialog.cjs), in the UI language: the
// page sends it at startup and on every language switch.
let saveDialogTitle = '';

ipcMain.on('omv:set-save-dialog-title', (event, title) => {
  if (!fromMainWindow(event)) return;
  saveDialogTitle = typeof title === 'string' ? title.slice(0, 100) : '';
});

// The renderer pushes this on startup and on every language switch. It only
// moves the spellchecker while the user has not chosen for themselves: an
// explicit menu choice is a setting, and a setting does not follow the UI.
ipcMain.on('omv:set-spellcheck', (event, payload = {}) => {
  const labels = payload && typeof payload.labels === 'object' ? payload.labels : {};
  rendererSpellcheckState = {
    uiLanguage: normalizeSpellcheckLanguage(payload?.uiLanguage) || '',
    labels,
  };
  if (readDesktopSettings().spellcheckLanguage) return;
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  applySpellcheckLanguage(win, rendererSpellcheckState.uiLanguage);
});

// The right-click menu on a text field. Built per event because everything in
// it — the suggestions, which edit actions are possible, which language is
// ticked — describes the click that opened it.
function installSpellcheckContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return;
    const label = (key, fallback) => rendererSpellcheckState.labels?.[key] || fallback;
    const template = [];

    for (const suggestion of params.dictionarySuggestions || []) {
      template.push({
        label: suggestion,
        click: () => win.webContents.replaceMisspelling(suggestion),
      });
    }
    if (params.misspelledWord && !(params.dictionarySuggestions || []).length) {
      template.push({ label: label('spellcheckNoSuggestions', 'No suggestions'), enabled: false });
    }
    if (params.misspelledWord) {
      template.push({
        label: label('spellcheckAddToDictionary', 'Add to dictionary'),
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      template.push({ type: 'separator' });
    }

    // Roles, not handlers: Electron localizes these itself and greys out what
    // the selection does not allow.
    template.push(
      { role: 'cut', enabled: params.editFlags?.canCut !== false },
      { role: 'copy', enabled: params.editFlags?.canCopy !== false },
      { role: 'paste', enabled: params.editFlags?.canPaste !== false },
      { type: 'separator' },
      { role: 'selectAll' },
    );

    if (SPELLCHECK_SUPPORTED) {
      const available = win.webContents.session.availableSpellCheckerLanguages;
      const items = spellcheckMenuItems(spellcheckLanguage, available);
      template.push({ type: 'separator' }, {
        label: label('spellcheckLanguageMenu', 'Spelling language'),
        submenu: items.map(item => ({
          label: item.label,
          type: 'radio',
          checked: item.checked,
          enabled: item.enabled,
          click: () => {
            // Chosen by hand from here on: stored, so it survives a restart and
            // stops following the app's UI language.
            writeSpellcheckLanguage(applySpellcheckLanguage(win, item.code));
          },
        })),
      });
    }

    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

// ─── AI assistants (MCP) ────────────────────────────────────────────────────
//
// Off until the user turns it on in the app (More ▸ AI assistants); then an
// MCP server on 127.0.0.1 (electron/ai-mcp-server.cjs) hands each tool call to
// the page, which asks the user where it must and runs it. The token lives in
// the user's profile, readable by the user alone; the endpoint file the stdio
// bridge reads exists only while the server runs. docs/ai-control-design.md.

const AI_PREFERRED_PORT = Number(process.env.OMV_MCP_PORT || 8977);
let aiCallSeq = 0;
const aiPending = new Map(); // call id -> settle(answer)
let aiRendererReady = false;
let aiTokenValue = '';

// A file of the app as Node can import or run it: out of the asar archive
// in a packaged app (package.json, build.asarUnpack).
function unpackedPath(packedPath) {
  return app.isPackaged
    ? packedPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`)
    : packedPath;
}

function aiTokenPath() {
  return path.join(app.getPath('userData'), 'ai-mcp-token');
}

function aiEndpointPath() {
  return path.join(app.getPath('userData'), 'mcp.json');
}

function writePrivateFile(file, text) {
  fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows: the profile is the user's */ }
}

function aiToken() {
  if (aiTokenValue) return aiTokenValue;
  try { aiTokenValue = fs.readFileSync(aiTokenPath(), 'utf8').trim(); } catch (_) { aiTokenValue = ''; }
  if (!/^[A-Za-z0-9_-]{32,}$/.test(aiTokenValue)) {
    aiTokenValue = crypto.randomBytes(32).toString('base64url');
    writePrivateFile(aiTokenPath(), aiTokenValue);
  }
  return aiTokenValue;
}

function aiDispatch({ name, args, client, connection, signal }) {
  const win = mainWindow;
  if (!win || win.isDestroyed() || !aiRendererReady) {
    return Promise.resolve({ ok: false, error: { code: 'app_not_ready', message: 'The app window is not ready: try again in a moment.' } });
  }
  const id = ++aiCallSeq;
  return new Promise((resolve) => {
    const onAbort = () => {
      if (!win.isDestroyed()) win.webContents.send('omv:ai-cancel', { id });
      settle({ ok: false, error: { code: 'cancelled_by_client', message: 'The call was cancelled.' } });
    };
    const settle = (answer) => {
      if (!aiPending.has(id)) return;
      aiPending.delete(id);
      signal?.removeEventListener?.('abort', onAbort);
      resolve(answer);
    };
    aiPending.set(id, settle);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    win.webContents.send('omv:ai-call', { id, name, args, client, connection });
  });
}

// The page went away (closed, reloaded, crashed): what it was running ends.
function aiPageGone() {
  aiChatPageGone();
  aiRendererReady = false;
  for (const settle of [...aiPending.values()]) {
    settle({ ok: false, error: { code: 'app_closed', message: 'The app window closed or reloaded during the call.' } });
  }
}

const aiServer = createAiMcpServer({
  preferredPort: AI_PREFERRED_PORT,
  getToken: aiToken,
  endpointFile: null, // set on start: app.getPath needs the app ready
  version: app.getVersion(),
  loadCatalog: () => import(pathToFileURL(unpackedPath(path.join(projectRoot, 'src', 'ai', 'command-catalog.js'))).href),
  dispatch: aiDispatch,
  onStatus: () => sendAiStatus(),
});

function aiStatus() {
  const bridge = unpackedPath(path.join(projectRoot, 'electron', 'mcp-stdio-bridge.cjs'));
  return {
    ...aiServer.status(),
    enabled: !!readDesktopSettings().aiEnabled,
    token: aiToken(),
    endpointFile: aiEndpointPath(),
    // What a stdio client starts: the app's own binary, run as Node.
    bridge: {
      command: process.execPath,
      args: [bridge, '--endpoint', aiEndpointPath()],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
  };
}

function sendAiStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('omv:ai-status', aiStatus());
}

async function startAiServer() {
  aiServer.setEndpointFile(aiEndpointPath());
  return aiServer.start();
}

function fromMainWindow(event) {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;
}

ipcMain.on('omv:ai-ready', (event) => {
  if (fromMainWindow(event)) aiRendererReady = true;
});

ipcMain.on('omv:ai-result', (event, payload = {}) => {
  if (!fromMainWindow(event)) return;
  aiPending.get(payload.id)?.(payload.answer);
});

ipcMain.handle('omv:ai-get-status', (event) => (fromMainWindow(event) ? aiStatus() : null));

ipcMain.handle('omv:ai-set-enabled', async (event, enabled) => {
  if (!fromMainWindow(event)) return null;
  const settings = readDesktopSettings();
  settings.aiEnabled = !!enabled;
  fs.writeFileSync(desktopSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  try {
    if (enabled) await startAiServer();
    else await aiServer.stop();
  } catch (error) {
    console.error('[ai-mcp] could not start:', error);
    return { ...aiStatus(), error: error?.message || String(error) };
  }
  return aiStatus();
});

ipcMain.handle('omv:ai-new-token', (event) => {
  if (!fromMainWindow(event)) return null;
  aiTokenValue = crypto.randomBytes(32).toString('base64url');
  writePrivateFile(aiTokenPath(), aiTokenValue);
  aiServer.tokenChanged();
  return aiStatus();
});

// Connect an app (More ▸ AI assistants): whether Claude Code and Claude
// Desktop run the bridge, and putting it there or taking it out
// (electron/ai-clients.cjs). Only from the window, on a click; one change at a
// time.
ipcMain.handle('omv:ai-clients', async (event) => {
  if (!fromMainWindow(event)) return null;
  return clientStatuses({ bridge: aiStatus().bridge });
});

let aiClientChange = null;
for (const [channel, change] of [['omv:ai-client-connect', connectClient], ['omv:ai-client-disconnect', disconnectClient]]) {
  ipcMain.handle(channel, (event, id) => {
    if (!fromMainWindow(event) || !isClient(id)) return null;
    if (aiClientChange) return { ok: false, reason: 'busy' };
    aiClientChange = change(id, { bridge: aiStatus().bridge })
      .finally(() => { aiClientChange = null; });
    return aiClientChange;
  });
}

app.on('before-quit', () => { aiServer.stop().catch(() => {}); });

// ─── AI assistants: the chat panel's requests ───────────────────────────────
//
// The Assistant panel talks to a provider with the user's own key. The page
// cannot reach the network (onBeforeRequest below keeps it offline), so the
// main process sends its requests: only to the provider's own host, only the
// paths and headers src/ai/providers.js allows, and only with a key the user
// gave for that provider, which it adds itself and never hands back.
// docs/desktop-security.md, "AI assistants (chat panel)".

let aiKeyStore = null;
function aiKeys() {
  if (!aiKeyStore) aiKeyStore = createKeyStore({ file: path.join(app.getPath('userData'), 'ai-keys.json'), safeStorage });
  return aiKeyStore;
}

let aiProvidersModule = null;
function aiProviders() {
  if (!aiProvidersModule) {
    aiProvidersModule = import(pathToFileURL(unpackedPath(path.join(projectRoot, 'src', 'ai', 'providers.js'))).href);
  }
  return aiProvidersModule;
}

const aiChatRequests = new Map(); // request id -> AbortController
const AI_CHAT_TIMEOUT_MS = 10 * 60 * 1000;

ipcMain.handle('omv:ai-chat-keys', (event) => (fromMainWindow(event) ? aiKeys().status() : null));

ipcMain.handle('omv:ai-chat-set-key', async (event, { provider, key, remember, base } = {}) => {
  if (!fromMainWindow(event)) return null;
  // The key of "Other" is kept with the address it is given for.
  const keyBase = provider === 'custom' ? (await aiProviders()).customBase(base) || '' : '';
  return aiKeys().set(String(provider || ''), key, !!remember, keyBase);
});

ipcMain.handle('omv:ai-chat-forget-key', (event, provider) => {
  if (!fromMainWindow(event)) return null;
  return aiKeys().forget(String(provider || ''));
});

ipcMain.handle('omv:ai-chat-request', async (event, { id, provider, request, base } = {}) => {
  if (!fromMainWindow(event)) return null;
  const providers = await aiProviders();
  const key = await aiKeys().get(String(provider || ''));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_CHAT_TIMEOUT_MS);
  if (id != null) aiChatRequests.set(id, controller);
  try {
    // `base` counts only for the local provider, and only on this computer
    // (providers.localBase), and for "Other", where it must be the address
    // its key was given for; every other provider goes to its own host.
    let sendBase = typeof base === 'string' ? base : undefined;
    if (provider === 'custom') {
      const keyBase = aiKeys().base('custom');
      if (!keyBase || providers.customBase(base) !== keyBase) {
        return { error: { name: 'ProviderError', code: 'key_elsewhere', message: `The key was given for ${keyBase || 'another address'}: give it again for this one.` } };
      }
      sendBase = keyBase;
    }
    // A streamed reply (the local server's) is told to the page as it comes.
    const sender = event.sender;
    const onProgress = (progress) => {
      if (!sender.isDestroyed()) sender.send('omv:ai-chat-progress', { id, text: String(progress?.text || ''), thinking: Number(progress?.thinking) || 0, calling: String(progress?.calling || '') });
    };
    return await providers.sendProviderRequest({ providerId: provider, request, key, base: sendBase, fetchImpl: fetch, signal: controller.signal, onProgress });
  } catch (error) {
    return {
      error: {
        name: error?.name || 'Error',
        code: error?.code || (controller.signal.aborted ? 'aborted' : 'network'),
        message: String(error?.message || error),
      },
    };
  } finally {
    clearTimeout(timer);
    if (id != null) aiChatRequests.delete(id);
  }
});

ipcMain.on('omv:ai-chat-abort', (event, id) => {
  if (fromMainWindow(event)) aiChatRequests.get(id)?.abort();
});

function aiChatPageGone() {
  for (const controller of aiChatRequests.values()) controller.abort();
  aiChatRequests.clear();
}

// ─── Window zoom ────────────────────────────────────────────────────────────
//
// setZoomFactor() is the same mechanism Ctrl +/- drives in a browser: the
// viewport changes size in CSS pixels, so media queries re-evaluate,
// devicePixelRatio follows, and Plotly re-lays-out through the resize event it
// already listens to -- measured at 125%, a panel went from 484 to 353 CSS px
// and its canvas backing store was rebuilt to match. A CSS transform on a
// wrapper would instead have stretched the bitmap Plotly had already drawn.
//
// The chosen factor is kept by the main process rather than in localStorage
// because the renderer's origin is not stable: the local server starts on 8876
// but walks up to 8877+ when that port is taken (a second instance), and
// per-origin storage would silently lose the setting on that run.

function desktopSettingsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function readDesktopSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(desktopSettingsPath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    // No file yet, or one we cannot parse. Either way the defaults stand.
    return {};
  }
}

function writeZoomFactorNow() {
  zoomWriteTimer = null;
  try {
    const settings = readDesktopSettings();
    settings.zoomFactor = desktopZoomFactor;
    fs.mkdirSync(path.dirname(desktopSettingsPath()), { recursive: true });
    fs.writeFileSync(desktopSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    // A preference that cannot be remembered is not worth interrupting over.
    console.error('[desktop] could not save the zoom factor', err?.message || err);
  }
}

// Holding + walks the ladder in a few clicks; each one should not be its own
// disk write. The timer is deliberately NOT unref'd: in the main process the
// Node loop is pumped by Chromium's, and an unref'd timer does not schedule a
// wake-up of its own -- it simply never fired on an otherwise idle app, and the
// setting was silently never saved. Quitting inside the window still flushes.
function scheduleZoomFactorWrite() {
  if (zoomWriteTimer) clearTimeout(zoomWriteTimer);
  zoomWriteTimer = setTimeout(writeZoomFactorNow, 300);
}

function flushZoomFactorWrite() {
  if (!zoomWriteTimer) return;
  clearTimeout(zoomWriteTimer);
  writeZoomFactorNow();
}

function loadStoredZoomFactor() {
  desktopZoomFactor = normalizeZoomFactor(readDesktopSettings().zoomFactor);
  return desktopZoomFactor;
}

// The single place the zoom changes. The menu buttons and the keyboard
// accelerators both land here, so the window, the stored value and the
// percentage the menu shows can never disagree.
function applyZoomFactor(win, factor) {
  const next = normalizeZoomFactor(factor);
  desktopZoomFactor = next;
  if (win && !win.isDestroyed()) {
    win.webContents.setZoomFactor(next);
    win.webContents.send('omv:zoom-changed', next);
  }
  scheduleZoomFactorWrite();
  return next;
}

ipcMain.handle('omv:get-zoom', () => ({
  factor: desktopZoomFactor,
  min: MIN_ZOOM_FACTOR,
  max: MAX_ZOOM_FACTOR,
}));

// The renderer names a direction, never a factor: the ladder stays in one
// place and there is no arbitrary number to validate coming across the bridge.
ipcMain.handle('omv:set-zoom', (event, options = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  return applyZoomFactor(win, stepZoomFactor(desktopZoomFactor, options?.action));
});

function desktopReadErrorPayload(err) {
  const code = err?.code || '';
  const notFound = code === 'ENOENT' || code === 'ENOTDIR';
  const transient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
  return {
    ok: false,
    name: notFound ? 'NotFoundError' : transient ? 'NotReadableError' : 'Error',
    code,
    message: err?.message || 'The file could not be read',
  };
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function localPathFromUrl(url) {
  const raw = url.searchParams.get('path') || '';
  if (!raw.trim()) return null;
  return path.resolve(raw);
}

function csvFingerprint(filePath, stat) {
  return crypto
    .createHash('sha256')
    .update(path.resolve(filePath))
    .update('\0')
    .update(String(stat.size))
    .update('\0')
    .update(String(stat.mtimeMs))
    .digest('hex')
    .slice(0, 16);
}

function parquetCacheName(filePath, fingerprint) {
  const base = path.basename(filePath, path.extname(filePath));
  return `${base}.omv-${fingerprint}.parquet`;
}

function temporaryParquetRoot() {
  return path.join(app.getPath('userData'), 'temporary-parquet');
}

function temporaryParquetSessionRoot() {
  if (!temporaryParquetSessionDir) {
    const token = crypto.randomBytes(4).toString('hex');
    temporaryParquetSessionDir = path.join(temporaryParquetRoot(), `${process.pid}-${token}`);
  }
  return temporaryParquetSessionDir;
}

function temporaryParquetName(filePath) {
  const base = path.basename(filePath, path.extname(filePath)).replace(/[^a-zA-Z0-9._-]/g, '_') || 'results';
  const token = crypto.randomBytes(8).toString('hex');
  return `${base}.tmp-${process.pid}-${Date.now()}-${token}.parquet`;
}

function isInsideDirectory(candidate, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function canWriteDirectory(dir) {
  try {
    await fsp.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.omv-write-test-${process.pid}-${Date.now()}`);
    await fsp.writeFile(probe, '');
    await fsp.unlink(probe);
    return true;
  } catch (_) {
    return false;
  }
}

async function chooseParquetOutputPath(inputPath, stat, requestedPath = '', options = {}) {
  if (requestedPath && String(requestedPath).trim()) return path.resolve(requestedPath);
  if (options.temporary) {
    const dir = temporaryParquetSessionRoot();
    await fsp.mkdir(dir, { recursive: true });
    return path.join(dir, temporaryParquetName(inputPath));
  }
  const fingerprint = csvFingerprint(inputPath, stat);
  const name = parquetCacheName(inputPath, fingerprint);
  const adjacent = path.resolve(path.dirname(inputPath), name);
  if (await canWriteDirectory(path.dirname(inputPath))) return adjacent;
  const fallbackDir = path.join(app.getPath('userData'), 'parquet-output');
  await fsp.mkdir(fallbackDir, { recursive: true });
  return path.join(fallbackDir, name);
}

async function sweepTemporaryParquetOrphans() {
  const root = temporaryParquetRoot();
  const ownDir = temporaryParquetSessionRoot();
  try {
    await fsp.mkdir(root, { recursive: true });
    const entries = await fsp.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(root, entry.name);
      if (path.resolve(candidate) === path.resolve(ownDir)) continue;

      const match = /^(\d+)-[a-f0-9]+$/i.exec(entry.name);
      if (!match) continue;
      const pid = Number(match[1]);
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (err) {
        alive = err?.code === 'EPERM';
      }
      if (!alive) {
        try { await fsp.rm(candidate, { recursive: true, force: true }); } catch (_) {}
      }
    }
  } catch (_) {
    // Best effort: stale temp Parquets should never block app startup.
  }
  await fsp.mkdir(ownDir, { recursive: true });
}

async function deleteTemporaryParquetPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return { ok: false, message: 'Missing path' };
  const resolved = path.resolve(filePath);
  const sessionRoot = temporaryParquetSessionRoot();
  if (!isInsideDirectory(resolved, sessionRoot)) {
    return { ok: false, message: 'Refusing to delete a file outside this app instance temporary Parquet directory' };
  }
  temporaryParquetPaths.delete(resolved);
  try {
    await fsp.rm(resolved, { force: true });
    return { ok: true, path: resolved };
  } catch (err) {
    return { ok: false, path: resolved, message: err?.message || String(err) };
  }
}

function cleanupTrackedTemporaryParquets() {
  for (const filePath of [...temporaryParquetPaths]) {
    try { fs.rmSync(filePath, { force: true }); } catch (_) {}
    temporaryParquetPaths.delete(filePath);
  }
  const sessionRoot = temporaryParquetSessionRoot();
  try { fs.rmSync(sessionRoot, { recursive: true, force: true }); } catch (_) {}
}

async function loadCsvToParquetCore() {
  if (!csvToParquetCorePromise) {
    const packedPath = path.join(projectRoot, 'src', 'data', 'csv-to-parquet-core.js');
    const modulePath = app.isPackaged
      ? packedPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`)
      : packedPath;
    csvToParquetCorePromise = import(pathToFileURL(modulePath).href);
  }
  return csvToParquetCorePromise;
}

async function handleApi(req, res, url, port) {
  // The local API reads the user's disk. Only the app's own renderer may ask.
  if (!isTrustedLoopbackRequest(req, port)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  if (url.pathname === '/__omv_local__/status') {
    sendText(res, 200, JSON.stringify({ ok: true, app: 'openmodelica-viewer', desktop: true }), 'application/json; charset=utf-8');
    return;
  }

  if (url.pathname === '/__omv_local__/file') {
    const filePath = localPathFromUrl(url);
    if (!filePath) {
      sendText(res, 400, 'Missing path');
      return;
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      sendText(res, 404, 'File not found');
      return;
    }

    if (!stat.isFile()) {
      sendText(res, 400, 'Path is not a file');
      return;
    }

    streamLocalFile(req, res, filePath, stat);
    return;
  }

  sendText(res, 404, 'Unknown local API endpoint');
}

async function handleStatic(req, res, url) {
  // Inside dist as written and, past a link, as the disk resolves it
  // (static-path.cjs).
  const resolved = await resolveStaticPath(staticRoot, url.pathname);
  if (resolved.status !== 200) {
    sendText(res, resolved.status, resolved.status === 403 ? 'Forbidden' : resolved.status === 400 ? 'Bad request' : 'Not found');
    return;
  }
  const targetPath = resolved.path;

  let stat;
  try {
    stat = await fsp.stat(targetPath);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }

  if (stat.isDirectory()) {
    const indexPath = path.join(targetPath, 'index.html');
    try {
      stat = await fsp.stat(indexPath);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': stat.size,
        'cache-control': 'no-store',
      });
      fs.createReadStream(indexPath).pipe(res);
    } catch {
      sendText(res, 404, 'Not found');
    }
    return;
  }

  const ext = path.extname(targetPath).toLowerCase();
  res.writeHead(200, {
    'content-type': mimeTypes.get(ext) || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  fs.createReadStream(targetPath).pipe(res);
}

function listenOnAvailablePort(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', `http://${host}`);
      if (url.pathname.startsWith('/__omv_local__/')) {
        handleApi(req, res, url, port).catch(err => sendText(res, 500, err?.message || String(err)));
        return;
      }
      handleStatic(req, res, url).catch(err => sendText(res, 500, err?.message || String(err)));
    });

    server.on('error', err => {
      if (err.code === 'EADDRINUSE' && port < preferredPort + 50) {
        listenOnAvailablePort(port + 1).then(resolve, reject);
      } else {
        reject(err);
      }
    });
    server.listen(port, host, () => resolve({ server, port }));
  });
}

async function createWindow(url) {
  const appOrigin = appOriginFromUrl(url);
  mainAppOrigin = appOrigin;
  const startupZoomFactor = loadStoredZoomFactor();
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    icon: fs.existsSync(desktopIconPath) ? desktopIconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      // Electron's default, stated because the menu below depends on it.
      spellcheck: true,
      // Set here so the first frame is already at the right size: applying the
      // zoom only after the load would show the window at 100% and then jump.
      zoomFactor: startupZoomFactor,
      // The UI language picked by hand, for the preload (see storedUiLanguage).
      additionalArguments: [`--omv-ui-language=${storedUiLanguage()}`],
    },
  });

  mainWindow = win;
  win.removeMenu();

  // Before the first load, so the very first thing typed is checked against
  // the right dictionary rather than against the OS locale's.
  applySpellcheckLanguage(win, readDesktopSettings().spellcheckLanguage);
  installSpellcheckContextMenu(win);

  // Belt and braces for the line above: webPreferences.zoomFactor has been
  // unreliable across Electron versions, and a reload after a renderer crash
  // starts from the session's own zoom rather than ours.
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return;
    win.webContents.setZoomFactor(desktopZoomFactor);
  });

  // The zoom accelerators every desktop app is expected to have. Electron gets
  // them from the application menu's zoomIn/zoomOut/resetZoom roles, and this
  // app removes that menu, so without this they simply do nothing.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return;
    const accelerator = process.platform === 'darwin' ? input.meta : input.control;
    if (!accelerator) return;
    // '=' and '_' are the unshifted keys the user actually presses for + and -.
    const action = ['+', '='].includes(input.key) ? 'in'
      : ['-', '_'].includes(input.key) ? 'out'
        : input.key === '0' ? 'reset'
          : null;
    if (!action) return;
    event.preventDefault();
    applyZoomFactor(win, stepZoomFactor(desktopZoomFactor, action));
  });

  // The one failure the renderer cannot report on its own.
  //
  // Everywhere else a failed load ends in an in-app dialog. If the renderer
  // process itself is killed — almost always for memory, on a file too large to
  // hold — no JavaScript runs, so there is nothing left to draw a dialog with
  // and the window simply goes blank. Only the main process is still alive to
  // say what happened. The browser build has no equivalent: this is one of the
  // few things that is genuinely desktop-only.
  win.webContents.on('did-start-loading', aiPageGone);
  win.webContents.on('render-process-gone', (_event, details) => {
    aiPageGone();
    console.error('[desktop] renderer gone', details);
    // 'clean-exit' is a normal shutdown and 'killed' is usually the user or the
    // OS doing it deliberately. Neither deserves an alarming popup.
    if (details?.reason === 'clean-exit' || details?.reason === 'killed') return;

    const outOfMemory = details?.reason === 'oom';
    dialog.showMessageBox(win, {
      type: 'error',
      title: 'Time Series Explorer',
      message: outOfMemory
        ? 'The application ran out of memory and had to restart the view.'
        : 'The application view stopped unexpectedly and was restarted.',
      detail: outOfMemory
        ? 'This normally happens with a file too large to hold in memory all at once.\n\n'
          + 'Converting it to Parquet lets the app read it in pieces instead. You can also lower the '
          + 'full-load limit for that format in Settings → File loading, so the warning comes earlier.'
        : `Reason reported by the system: ${details?.reason || 'unknown'}.\n\n`
          + 'Loaded files were not saved. If this repeats with the same file it is worth reporting.',
      buttons: ['Reload', 'Close'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }).then(({ response }) => {
      if (response === 0 && !win.isDestroyed()) win.reload();
    }).catch(err => {
      console.error('[desktop] could not show the renderer-gone dialog', err);
    });
  });

  // Full Desktop is intentionally offline-first. The packaged renderer may
  // request only its own loopback origin; external network traffic is denied.
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      callback({ cancel: !isAllowedRendererUrl(details.url, appOrigin) });
    },
  );

  const openInSystemBrowser = targetUrl => {
    if (!isExternalOpenUrl(targetUrl, appOrigin)) return;
    shell.openExternal(targetUrl).catch(err => {
      console.error('[desktop] could not open external URL', {
        url: targetUrl,
        message: err?.message || String(err),
      });
    });
  };

  // Never create secondary Electron windows. Web links belong in the user's
  // normal browser; every popup request is denied inside Electron.
  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    openInSystemBrowser(targetUrl);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAllowedRendererUrl(targetUrl, appOrigin)) return;
    event.preventDefault();
    openInSystemBrowser(targetUrl);
  });

  win.on('closed', () => {
    if (mainWindow === win) aiPageGone();
    if (mainWindow === win) mainWindow = null;
  });

  await win.loadURL(url);
  return win;
}

// netCDF in every encoding, the ZIP the Climate Data Store sends, and GRIB:
// what opens on a map (src/app/methods/gridded-methods.js), plus the series
// netCDF the same extensions cover.
const GRIDDED_FILE_EXTENSIONS = ['nc', 'nc4', 'netcdf', 'cdf', 'zip', 'grib', 'grb', 'grib1', 'grb1', 'grib2', 'grb2'];

const dialogPaths = createDialogPaths();

async function selectResultFilePaths(options = {}, multiple = false) {
  const result = await dialog.showOpenDialog({
    title: typeof options.title === 'string' ? options.title : 'Select result file',
    defaultPath: dialogPaths.defaultPath(options.defaultPath),
    properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
    // A caller that can only handle some of these says so. The Parquet
    // converter has no reader for .mat or .pkl, and offering them in its own
    // dialog would only let the user pick a file it then has to refuse.
    filters: Array.isArray(options.filters) && options.filters.length ? options.filters : [
      { name: 'Result files', extensions: ['csv', 'txt', 'mat', 'parquet', ...GRIDDED_FILE_EXTENSIONS, 'pkl', 'pickle', 'xlsx', 'xlsm', 'xls', 'ods', 'tno', 'ano', 'dno', ...AUDIO_FILE_EXTENSIONS] },
      // Second, not last. A readable file with the wrong extension — a CSV
      // exported as `.000`, a measurement log with no extension at all — is
      // common enough that the way to reach it should be the next entry down,
      // not the one past three format groups. The app never trusts the
      // extension anyway: unknown ones are sniffed, which is exactly why
      // picking one has to be possible.
      { name: 'All files', extensions: ['*'] },
      { name: 'Spreadsheets', extensions: ['xlsx', 'xlsm', 'xls', 'ods'] },
      { name: 'Climate grids (netCDF, GRIB)', extensions: [...GRIDDED_FILE_EXTENSIONS] },
      { name: 'Audio recordings', extensions: [...AUDIO_FILE_EXTENSIONS] },
    ],
  });
  if (result.canceled) return multiple ? [] : null;
  dialogPaths.remember(result.filePaths[0]);
  return multiple ? result.filePaths : result.filePaths[0];
}

async function selectParquetOutputPath(options = {}) {
  const defaultPath = dialogPaths.defaultPath(options.defaultPath);
  const result = await dialog.showSaveDialog({
    title: typeof options.title === 'string' ? options.title : 'Save Parquet file',
    defaultPath,
    filters: [
      { name: 'Parquet files', extensions: ['parquet'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePath) return null;
  dialogPaths.remember(result.filePath);
  return result.filePath;
}

// The channels that pick, read, convert or delete a file on disk answer only
// the app's own page: the main window's top frame, at the app's origin. Any
// other sender (a frame inside the page, a page that is not the app's) is
// refused before the path is looked at.
function fromAppPage(event) {
  if (!fromMainWindow(event)) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== mainWindow.webContents.mainFrame) return false;
  return !!mainAppOrigin && appOriginFromUrl(frame.url) === mainAppOrigin;
}

function handleFileChannel(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!fromAppPage(event)) throw new Error(`${channel}: refused, not the app's page`);
    return handler(event, ...args);
  });
}

handleFileChannel('omv:select-file-path', async (_event, options = {}) => {
  return selectResultFilePaths(options, false);
});

handleFileChannel('omv:select-file-paths', async (_event, options = {}) => {
  return selectResultFilePaths(options, true);
});

handleFileChannel('omv:select-parquet-output-path', async (_event, options = {}) => {
  return selectParquetOutputPath(options);
});

handleFileChannel('omv:delete-temporary-parquet', async (_event, options = {}) => {
  const rawPath = typeof options.path === 'string' ? options.path : '';
  return deleteTemporaryParquetPath(rawPath);
});

handleFileChannel('omv:read-file', async (_event, options = {}) => {
  try {
    const rawPath = typeof options.path === 'string' ? options.path : '';
    if (!rawPath.trim()) {
      const err = new Error('Missing path');
      err.code = 'EINVAL';
      throw err;
    }

    const filePath = path.resolve(rawPath);
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      const err = new Error('Path is not a file');
      err.code = 'EINVAL';
      throw err;
    }

    // Each poll opens a read-only handle and closes it immediately; no watcher or
    // long-lived stream is kept against files that simulators are writing.
    const buffer = await fsp.readFile(filePath);
    const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    return {
      ok: true,
      ...fileInfoPayload(filePath, stat),
      bytes,
    };
  } catch (err) {
    return desktopReadErrorPayload(err);
  }
});

handleFileChannel('omv:stat-file', async (_event, options = {}) => {
  try {
    const rawPath = typeof options.path === 'string' ? options.path : '';
    if (!rawPath.trim()) {
      const err = new Error('Missing path');
      err.code = 'EINVAL';
      throw err;
    }
    const filePath = path.resolve(rawPath);
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      const err = new Error('Path is not a file');
      err.code = 'EINVAL';
      throw err;
    }
    return { ok: true, ...fileInfoPayload(filePath, stat) };
  } catch (err) {
    return desktopReadErrorPayload(err);
  }
});

handleFileChannel('omv:read-file-slice', async (_event, options = {}) => {
  let handle = null;
  try {
    const rawPath = typeof options.path === 'string' ? options.path : '';
    if (!rawPath.trim()) {
      const err = new Error('Missing path');
      err.code = 'EINVAL';
      throw err;
    }
    const filePath = path.resolve(rawPath);
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      const err = new Error('Path is not a file');
      err.code = 'EINVAL';
      throw err;
    }

    const start = Math.max(0, Math.floor(Number(options.start) || 0));
    const end = Math.min(stat.size, Math.max(start, Math.floor(Number(options.end ?? stat.size))));
    const length = Math.max(0, end - start);
    const buffer = Buffer.allocUnsafe(length);

    handle = await fsp.open(filePath, 'r');
    const read = length ? await handle.read(buffer, 0, length, start) : { bytesRead: 0 };
    const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + read.bytesRead);
    return {
      ok: true,
      ...fileInfoPayload(filePath, stat),
      start,
      end: start + read.bytesRead,
      bytes,
    };
  } catch (err) {
    return desktopReadErrorPayload(err);
  } finally {
    if (handle) {
      try { await handle.close(); } catch (_) {}
    }
  }
});

// Spreadsheets have no path the converter can read: the app turns the chosen
// sheet into CSV text in a worker, so what it holds is bytes, not a file. Those
// are staged into a temp file here — in the main process, where the cleanup
// already lives — converted, and removed again. Staging in the renderer would
// mean a second IPC and a temp file nobody owns if the window closes mid-way.
async function stageBytesForConversion(bytes, suggestedName = 'sheet.csv') {
  const dir = path.join(temporaryParquetSessionRoot(), 'staged');
  await fsp.mkdir(dir, { recursive: true });
  const safe = String(suggestedName).replace(/[^A-Za-z0-9._-]/g, '_') || 'sheet.csv';
  const staged = path.join(dir, `${Date.now()}-${safe}`);
  await fsp.writeFile(staged, Buffer.from(bytes));
  return staged;
}

handleFileChannel('omv:convert-to-parquet', async (_event, options = {}) => {
  let stagedInput = '';
  try {
    const rawPath = typeof options.path === 'string' ? options.path : '';
    if (!rawPath.trim() && !options.bytes) {
      const err = new Error('Missing path');
      err.code = 'EINVAL';
      throw err;
    }
    if (!rawPath.trim()) {
      stagedInput = await stageBytesForConversion(options.bytes, options.sourceName || 'sheet.csv');
    }

    const filePath = path.resolve(stagedInput || rawPath);
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      const err = new Error('Path is not a file');
      err.code = 'EINVAL';
      throw err;
    }

    const temporary = options.temporary === true;
    const outputPath = await chooseParquetOutputPath(filePath, stat, options.outputPath, { temporary });
    const fingerprint = csvFingerprint(filePath, stat);
    const overwrite = options.overwrite === true;
    let outputStat = null;
    try { outputStat = await fsp.stat(outputPath); } catch (_) { outputStat = null; }
    if (!overwrite && outputStat?.isFile() && outputStat.mtimeMs >= stat.mtimeMs) {
      if (temporary) temporaryParquetPaths.add(outputPath);
      return {
        ok: true,
        cached: true,
        temporary,
        fingerprint,
        inputPath: filePath,
        outputPath,
        inputBytes: stat.size,
        outputBytes: outputStat.size,
        elapsedMs: 0,
      };
    }

    await fsp.mkdir(path.dirname(outputPath), { recursive: true });
    const { convertCsvToParquet } = await loadCsvToParquetCore();
    const result = await convertCsvToParquet({
      inputPath: filePath,
      outputPath,
      csvProfile: options.csvProfile || null,
      compression: options.compression || 'zstd',
      overwrite: true,
    });

    if (temporary) temporaryParquetPaths.add(result.outputPath);
    return {
      ok: true,
      cached: false,
      temporary,
      fingerprint,
      ...result,
    };
  } catch (err) {
    return {
      ok: false,
      name: err?.name || 'Error',
      code: err?.code || '',
      message: err?.message || 'CSV-to-Parquet conversion failed',
    };
  } finally {
    // The staged CSV is an implementation detail of this call and must not
    // outlive it, whether the conversion succeeded or not.
    if (stagedInput) {
      try { await fsp.rm(stagedInput, { force: true }); } catch (_) { /* best effort */ }
    }
  }
});

app.on('before-quit', cleanupTrackedTemporaryParquets);
app.on('will-quit', cleanupTrackedTemporaryParquets);
app.on('before-quit', flushZoomFactorWrite);

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  titleSaveDialogs(session.defaultSession, () => saveDialogTitle);
  await sweepTemporaryParquetOrphans();
  await fsp.access(path.join(staticRoot, 'index.html'));
  const { port } = await listenOnAvailablePort(preferredPort);
  await createWindow(`http://${host}:${port}/index.html`);
  if (readDesktopSettings().aiEnabled) {
    startAiServer().catch(error => console.error('[ai-mcp] could not start:', error));
  }
}).catch(err => {
  console.error('[desktop] startup failed', {
    projectRoot,
    staticRoot,
    message: err?.message || String(err),
    stack: err?.stack || '',
  });
  try {
    dialog.showErrorBox('Time Series Explorer startup failed', err?.message || String(err));
  } catch (_) {}
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', async () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    const { port } = await listenOnAvailablePort(preferredPort);
    await createWindow(`http://${host}:${port}/index.html`);
  }
});
