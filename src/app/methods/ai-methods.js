// AI assistants in the desktop app (docs/ai-control-design.md): the page's
// side of the MCP server of electron/ai-mcp-server.cjs.
//
// The main process hands each tool call over (omvDesktop.ai.onCall); the
// commands of src/ai/commands.js run it here, with the code the GUI runs, and
// the answer goes back. The user turns the server on, picks how much of their
// data the answers may carry, pauses it and sees what was done, in the dialog
// below (More ▸ AI assistants); a button in the top bar says it is on.
// Nothing here exists in the web build: there is no server there.

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import { createCommandRunner } from '../../ai/commands.js';
import { CONFIRM_TIMEOUT_MS, DEFAULT_PRIVACY_LEVEL, PRIVACY_LEVELS } from '../../ai/command-catalog.js';

const PRIVACY_KEY = 'omv-ai-privacy';
const LOG_SIZE = 30;
// A client is "connected" in the top bar while it called within this time.
const RECENT_MS = 10 * 60 * 1000;

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), i18n.t(key));

function readLocal(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
}

function writeLocal(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* private mode */ }
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const quote = value => `"${String(value).replace(/"/g, '\\"')}"`;

/** What a client is told to run or paste, from the main process' status. */
export function aiSetupSnippets(status) {
    const bridge = status?.bridge;
    const desktop = bridge ? JSON.stringify({
        mcpServers: {
            'time-series-explorer': { command: bridge.command, args: bridge.args, env: bridge.env },
        },
    }, null, 2) : '';
    const code = bridge
        // -s user: for every folder, not only the one it is run in.
        ? ['claude mcp add -s user time-series-explorer --env ELECTRON_RUN_AS_NODE=1 --', quote(bridge.command), ...bridge.args.map(quote)].join(' ')
        : '';
    return { desktop, code, url: status?.url || '' };
}

export function installAiMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        _aiDesktop() {
            return globalThis.omvDesktop?.ai || null;
        },

        _aiPrivacyLevel() {
            const stored = readLocal(PRIVACY_KEY);
            return PRIVACY_LEVELS.includes(stored) ? stored : DEFAULT_PRIVACY_LEVEL;
        },

        _aiRunner() {
            if (!this._aiCommandRunner) {
                this._aiCommandRunner = createCommandRunner(this, {
                    privacyLevel: () => this._aiPrivacyLevel(),
                    isPaused: () => !!this._aiPaused,
                    confirm: request => this._aiConfirm(request),
                    onActivity: entry => this._aiNoteActivity(entry),
                    text: (key, values) => fill(key, values),
                });
            }
            return this._aiCommandRunner;
        },

        /**
         * The app's own question for a command that needs the user's yes:
         * it names the assistant, the focus is on No, and no answer within
         * CONFIRM_TIMEOUT_MS is a no.
         */
        _aiConfirm({ client, title, message, confirmText, signal }) {
            return Modal.confirm(message, {
                title,
                icon: '🤖',
                requester: fill('aiRequester', { client }),
                confirmText,
                cancelText: i18n.t('aiConfirmDeny'),
                focusCancel: true,
                timeoutMs: CONFIRM_TIMEOUT_MS,
                signal,
                className: 'modal-dialog-ai',
            });
        },

        /** Listens to the main process: once, at startup, on the desktop. */
        _aiInit() {
            const desktop = this._aiDesktop();
            if (!desktop || this._aiListening) return;
            this._aiListening = true;
            this._aiLog = [];
            this._aiCalls = new Map(); // call id -> AbortController
            desktop.onCall(payload => this._aiHandleCall(payload));
            desktop.onCancel(({ id } = {}) => this._aiCalls.get(id)?.abort());
            desktop.onStatus((status) => {
                this._aiStatus = status;
                this._aiSyncTopbar();
                this._aiSettingsDialog?.refresh();
            });
            desktop.ready();
            desktop.getStatus().then((status) => {
                this._aiStatus = status;
                this._aiSyncTopbar();
            }).catch(() => {});
        },

        async _aiHandleCall({ id, name, args, client, connection } = {}) {
            const desktop = this._aiDesktop();
            const controller = new AbortController();
            this._aiCalls.set(id, controller);
            let answer;
            try {
                answer = await this._aiRunner().call(name, args, { signal: controller.signal, client, connection });
            } catch (error) {
                answer = { ok: false, error: { code: 'internal_error', message: String(error?.message || error) } };
            } finally {
                this._aiCalls.delete(id);
            }
            desktop?.reply(id, answer);
        },

        _aiNoteActivity(entry) {
            this._aiLog = this._aiLog || [];
            this._aiLog.unshift({ ...entry, at: Date.now() });
            this._aiLog.length = Math.min(this._aiLog.length, LOG_SIZE);
            this._aiLastClient = entry.client;
            this._aiLastCallAt = Date.now();
            this._aiSyncTopbar();
            this._aiSettingsDialog?.refresh();
        },

        /** The top bar's button: there while the server is on. */
        _aiSyncTopbar() {
            if (!this._aiDesktop()) return;
            let button = document.getElementById('ai-btn');
            if (!button) {
                const anchor = document.getElementById('python-btn') || document.getElementById('fullscreen-btn');
                if (!anchor?.parentNode) return;
                button = element('button', 'icon-btn ai-topbar-btn');
                button.id = 'ai-btn';
                button.type = 'button';
                button.append(element('span', 'ai-topbar-label', 'AI'));
                button.addEventListener('click', () => this.openAiSettings());
                anchor.parentNode.insertBefore(button, anchor);
            }
            const on = !!this._aiStatus?.running;
            button.hidden = !on;
            button.classList.toggle('paused', !!this._aiPaused);
            const recent = this._aiLastCallAt && Date.now() - this._aiLastCallAt < RECENT_MS;
            button.classList.toggle('active', !!recent);
            const state = this._aiPaused ? i18n.t('aiTopbarPaused') : i18n.t('aiTopbarOn');
            let title = fill('aiTopbarTitle', { state });
            if (this._aiLastClient) title += ` — ${fill('aiTopbarLastClient', { client: this._aiLastClient })}`;
            button.title = title;
            button.setAttribute('aria-label', title);
        },

        // ─── The settings dialog ───────────────────────────────────────

        openAiSettings() {
            const desktop = this._aiDesktop();
            if (!desktop) return;
            this._aiSettingsDialog?.close();
            const previousActive = document.activeElement;
            const overlay = element('div', 'modal-overlay');
            const modal = element('div', 'modal-dialog ai-settings-dialog');
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            const content = element('div', 'modal-content ai-settings-content');
            const title = element('div', 'modal-title', i18n.t('aiSettingsTitle'));
            title.id = 'ai-settings-title';
            modal.setAttribute('aria-labelledby', title.id);
            content.append(title, element('p', 'ai-settings-intro', i18n.t('aiSettingsIntro')));
            content.append(element('p', 'ai-settings-note', i18n.t('aiSettingsPrivacyNote')));

            // On / off
            const enableRow = element('label', 'ai-settings-row ai-settings-enable');
            const enable = element('input');
            enable.type = 'checkbox';
            enable.id = 'ai-enable';
            enableRow.append(enable, element('span', '', i18n.t('aiEnable')));
            const statusLine = element('div', 'ai-settings-status');
            content.append(enableRow, statusLine);

            // What the answers may carry
            const privacyRow = element('label', 'ai-settings-row ai-settings-privacy');
            privacyRow.append(element('span', 'ai-settings-label', i18n.t('aiPrivacyLabel')));
            const privacy = element('select');
            privacy.id = 'ai-privacy';
            const privacyKeys = { structure: 'aiPrivacyStructure', results: 'aiPrivacyResults', python: 'aiPrivacyPython' };
            for (const level of PRIVACY_LEVELS) {
                const option = element('option', '', i18n.t(privacyKeys[level]));
                option.value = level;
                privacy.append(option);
            }
            privacy.value = this._aiPrivacyLevel();
            privacy.addEventListener('change', () => writeLocal(PRIVACY_KEY, privacy.value));
            privacyRow.append(privacy);

            const pauseRow = element('label', 'ai-settings-row');
            const pause = element('input');
            pause.type = 'checkbox';
            pause.id = 'ai-pause';
            pause.checked = !!this._aiPaused;
            pause.addEventListener('change', () => {
                this._aiPaused = pause.checked;
                this._aiSyncTopbar();
            });
            pauseRow.append(pause, element('span', '', i18n.t('aiPause')));

            // How a client connects
            const setup = element('div', 'ai-settings-setup');
            const tokenRow = element('div', 'ai-settings-row ai-settings-token');
            tokenRow.append(element('span', 'ai-settings-label', i18n.t('aiTokenLabel')));
            const tokenValue = element('code', 'ai-settings-token-value');
            const copyToken = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiCopy'));
            copyToken.type = 'button';
            const newToken = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiTokenNew'));
            newToken.type = 'button';
            tokenRow.append(tokenValue, copyToken, newToken);
            const snippet = (labelKey, id) => {
                const block = element('div', 'ai-settings-snippet');
                const head = element('div', 'ai-settings-snippet-head');
                const copy = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiCopy'));
                copy.type = 'button';
                head.append(element('span', '', i18n.t(labelKey)), copy);
                const pre = element('pre', 'ai-settings-snippet-text');
                pre.id = id;
                copy.addEventListener('click', () => this._aiCopy(pre.textContent, copy));
                block.append(head, pre);
                return { block, pre };
            };
            const desktopSnippet = snippet('aiSetupClaudeDesktop', 'ai-setup-claude-desktop');
            const codeSnippet = snippet('aiSetupClaudeCode', 'ai-setup-claude-code');
            // Or the app runs that command itself (electron/claude-code-setup.cjs).
            const addRow = element('div', 'ai-settings-add');
            const addBtn = element('button', 'modal-btn modal-btn-confirm', i18n.t('aiAddToClaudeCode'));
            addBtn.type = 'button';
            addBtn.id = 'ai-add-claude-code';
            const addResult = element('div', 'ai-settings-add-result');
            addResult.setAttribute('role', 'status');
            addRow.append(addBtn, addResult);
            codeSnippet.block.insertBefore(addRow, codeSnippet.pre);
            const httpSnippet = snippet('aiSetupHttp', 'ai-setup-http');
            setup.append(tokenRow, desktopSnippet.block, codeSnippet.block, httpSnippet.block);

            // What was done
            const logTitle = element('div', 'ai-settings-label', i18n.t('aiActivityTitle'));
            const log = element('ol', 'ai-settings-log');
            content.append(privacyRow, pauseRow, setup, logTitle, log);

            const buttons = element('div', 'modal-buttons');
            const closeBtn = element('button', 'modal-btn modal-btn-confirm', i18n.t('helpClose'));
            closeBtn.type = 'button';
            buttons.append(closeBtn);
            content.append(buttons);
            modal.append(content);
            overlay.append(modal);
            document.body.append(overlay);

            let errorText = '';
            const refresh = () => {
                const status = this._aiStatus || {};
                enable.checked = !!status.enabled;
                statusLine.textContent = errorText
                    ? fill('aiStatusError', { error: errorText })
                    : status.running ? fill('aiStatusOn', { url: status.url }) : i18n.t('aiStatusOff');
                statusLine.classList.toggle('on', !!status.running);
                setup.hidden = !status.running;
                tokenValue.textContent = status.token ? `${status.token.slice(0, 6)}…` : '';
                const snippets = aiSetupSnippets(status);
                desktopSnippet.pre.textContent = snippets.desktop;
                codeSnippet.pre.textContent = snippets.code;
                httpSnippet.pre.textContent = snippets.url;
                log.replaceChildren(...(this._aiLog || []).slice(0, 10).map((entry) => {
                    const time = new Date(entry.at).toLocaleTimeString();
                    const outcome = entry.ok ? i18n.t('aiActivityOk') : fill('aiActivityFailed', { code: entry.code });
                    return element('li', entry.ok ? '' : 'failed', `${time} · ${entry.client} · ${entry.command} · ${outcome}`);
                }));
                if (!log.childElementCount) log.append(element('li', 'none', i18n.t('aiActivityNone')));
            };
            enable.addEventListener('change', async () => {
                enable.disabled = true;
                try {
                    const status = await desktop.setEnabled(enable.checked);
                    errorText = status?.error || '';
                    if (status) this._aiStatus = status;
                } finally {
                    enable.disabled = false;
                    this._aiSyncTopbar();
                    refresh();
                }
            });
            addBtn.hidden = typeof desktop.addToClaudeCode !== 'function';
            addBtn.addEventListener('click', async () => {
                addBtn.disabled = true;
                addResult.className = 'ai-settings-add-result';
                addResult.textContent = i18n.t('aiAddingToClaudeCode');
                let answer = null;
                try {
                    answer = await desktop.addToClaudeCode();
                } catch (error) {
                    answer = { ok: false, reason: 'failed', output: error?.message || String(error) };
                } finally {
                    addBtn.disabled = false;
                }
                this._aiShowAddResult(addResult, answer);
            });
            copyToken.addEventListener('click', () => this._aiCopy(this._aiStatus?.token || '', copyToken));
            newToken.addEventListener('click', async () => {
                const yes = await Modal.confirm(i18n.t('aiTokenNewConfirm'), { icon: '🔑' });
                if (!yes) return;
                const status = await desktop.newToken();
                if (status) this._aiStatus = status;
                refresh();
            });

            const escHandler = (event) => { if (event.key === 'Escape') close(); };
            const close = () => {
                document.removeEventListener('keydown', escHandler);
                if (this._aiSettingsDialog === dialog) this._aiSettingsDialog = null;
                Modal.close(overlay, previousActive);
            };
            const dialog = { refresh, close };
            this._aiSettingsDialog = dialog;
            closeBtn.addEventListener('click', close);
            overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
            document.addEventListener('keydown', escHandler);
            refresh();
            desktop.getStatus().then((status) => {
                if (!status) return;
                this._aiStatus = status;
                refresh();
            }).catch(() => {});
            requestAnimationFrame(() => overlay.classList.add('show'));
            setTimeout(() => enable.focus(), 100);
        },

        /** What "Add to Claude Code" did, in words, under its button. */
        _aiShowAddResult(line, answer) {
            const ok = !!answer?.ok;
            line.className = `ai-settings-add-result ${ok ? 'ok' : 'failed'}`;
            if (ok) {
                line.textContent = fill('aiAddedToClaudeCode', { path: answer.claude || 'claude' });
                return;
            }
            if (answer?.reason === 'not-found') line.textContent = i18n.t('aiClaudeCodeNotFound');
            else if (answer?.reason === 'unsafe') line.textContent = i18n.t('aiClaudeCodeUnsafe');
            else line.textContent = fill('aiClaudeCodeFailed', { error: answer?.output || '?' });
        },

        async _aiCopy(text, button) {
            try {
                await copyTextToClipboard(text);
                const label = button.textContent;
                button.textContent = i18n.t('aiCopied');
                setTimeout(() => { button.textContent = label; }, 1200);
            } catch (error) {
                console.warn('[ai] copy failed:', error);
            }
        },
    });
}
