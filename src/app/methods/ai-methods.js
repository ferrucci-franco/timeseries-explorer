// AI assistants in the desktop app (docs/ai-control-design.md): the page's
// side of the MCP server of electron/ai-mcp-server.cjs.
//
// The main process hands each tool call over (omvDesktop.ai.onCall); the
// commands of src/ai/commands.js run it here, with the code the GUI runs, and
// the answer goes back. The user turns the server on, picks how much of their
// data the answers may carry, pauses it and sees what was done, in the dialog
// below (AI ▸ Connect your AI app, from the top bar's AI button or ☰ → AI;
// ai-menu-methods.js); a dot on that button says it is on.
// Nothing here exists in the web build: there is no server there.

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { localStore } from '../demo-mode.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import { createCommandRunner } from '../../ai/commands.js';
import { CONFIRM_TIMEOUT_MS, DEFAULT_PRIVACY_LEVEL, PRIVACY_LEVELS } from '../../ai/command-catalog.js';
import { AI_CLIENTS, DEFAULT_AI_CLIENT, aiClientById, aiClientOffered, clientSnippet } from '../../ai/clients.js';

const PRIVACY_KEY = 'omv-ai-privacy';
const CLIENT_KEY = 'omv-ai-client';
// Removing things in the app without asking (IN_APP_REMOVALS): '1' when allowed.
export const REMOVALS_KEY = 'omv-ai-allow-removals';
// The activity log: kept while the app is open, never written anywhere.
const LOG_SIZE = 200;
const LOG_SHOWN = 10; // in the dialog until "Show all"
const LOG_IMAGES_KEPT = 10; // the newest calls keep their pictures
const LOG_TEXT_MAX = 100000; // characters of one call's arguments or answer
// A client is "connected" in the top bar while it called within this time.
const RECENT_MS = 10 * 60 * 1000;

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), i18n.t(key));

function readLocal(key) {
    try { return localStore().getItem(key); } catch (_) { return null; }
}

function writeLocal(key, value) {
    try { localStore().setItem(key, value); } catch (_) { /* private mode */ }
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// A call's arguments or answer as the log shows it: the JSON that went over
// the wire, pictures apart (they are shown as pictures).
function logText(value) {
    let textValue;
    try { textValue = JSON.stringify(value, null, 2) ?? ''; } catch (_) { textValue = String(value); }
    if (textValue.length <= LOG_TEXT_MAX) return textValue;
    return `${textValue.slice(0, LOG_TEXT_MAX)}\n${fill('aiActivityTruncated', { count: textValue.length - LOG_TEXT_MAX })}`;
}

const clientName = client => (client.nameKey ? i18n.t(client.nameKey) : client.name);

// The line that says where an app stands. Not installed reads differently
// for each app.
function clientStateKey(id, state) {
    if (state === 'not-installed') {
        return { 'claude-desktop': 'aiConnectStateMissingDesktop', codex: 'aiConnectStateMissingCodex' }[id] || 'aiConnectStateMissingCode';
    }
    if (state === 'invalid' && id === 'codex') return 'aiConnectStateInvalidCodex';
    return {
        checking: 'aiConnectChecking',
        connected: 'aiConnectStateConnected',
        'other-copy': 'aiConnectStateOther',
        'not-connected': 'aiConnectStateOff',
        invalid: 'aiConnectStateInvalid',
    }[state] || 'aiConnectStateUnknown';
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

        _aiRemovalsAllowed() {
            return readLocal(REMOVALS_KEY) === '1';
        },

        _aiSetRemovalsAllowed(on) {
            writeLocal(REMOVALS_KEY, on ? '1' : '0');
            // Every box that shows it, in the settings and in the chat panel.
            for (const box of document.querySelectorAll('.ai-allow-removals-box')) box.checked = !!on;
        },

        /** The box that allows removals in advance, with what it covers. */
        _aiRemovalsRow({ rowClass = 'ai-settings-row', noteClass = 'ai-settings-note' } = {}) {
            const wrap = element('div', 'ai-allow-removals');
            const row = element('label', `${rowClass} ai-allow-removals-row`);
            const box = element('input', 'ai-allow-removals-box');
            box.type = 'checkbox';
            box.checked = this._aiRemovalsAllowed();
            box.addEventListener('change', () => this._aiSetRemovalsAllowed(box.checked));
            row.append(box, element('span', '', i18n.t('aiAllowRemovals')));
            const note = element('p', noteClass, i18n.t('aiAllowRemovalsNote'));
            note.id = `ai-allow-removals-note-${Math.random().toString(36).slice(2, 8)}`;
            box.setAttribute('aria-describedby', note.id);
            wrap.append(row, note);
            return wrap;
        },

        _aiRunner() {
            if (!this._aiCommandRunner) {
                this._aiCommandRunner = createCommandRunner(this, {
                    privacyLevel: () => this._aiPrivacyLevel(),
                    isPaused: () => !!this._aiPaused,
                    removalsAllowed: () => this._aiRemovalsAllowed(),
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
            this._aiLogSeq = (this._aiLogSeq || 0) + 1;
            const { images = [], ...answer } = entry.answer || {};
            this._aiLog.unshift({
                id: this._aiLogSeq,
                at: Date.now(),
                command: entry.command,
                client: entry.client,
                ms: entry.ms,
                ok: entry.ok,
                code: entry.code,
                asked: entry.asked || [],
                args: logText(entry.args ?? {}),
                answer: logText(answer),
                images: images.map(image => ({
                    mimeType: image.mimeType,
                    bytes: Math.round(((image.data || '').length * 3) / 4),
                    data: image.data || null,
                })),
            });
            this._aiLog.length = Math.min(this._aiLog.length, LOG_SIZE);
            for (const old of this._aiLog.slice(LOG_IMAGES_KEPT)) {
                for (const image of old.images) image.data = null;
            }
            this._aiLastClient = entry.client;
            this._aiLastCallAt = Date.now();
            this._aiSyncTopbar();
            this._aiSettingsDialog?.refresh();
            this._aiLogDialog?.refresh();
        },

        /**
         * One call in the log: a line, and opened, what the assistant sent,
         * what the user was asked, and exactly what went back to it.
         */
        _aiLogItem(entry, open = false) {
            const item = element('li', entry.ok ? '' : 'failed');
            const details = element('details', 'ai-log-entry');
            details.dataset.id = String(entry.id);
            const time = new Date(entry.at).toLocaleTimeString();
            const outcome = entry.ok ? i18n.t('aiActivityOk') : fill('aiActivityFailed', { code: entry.code });
            const asked = !entry.asked.length ? ''
                : entry.asked.every(question => question.in_advance) ? ` · ${i18n.t('aiActivityInAdvanceMark')}`
                    : ` · ${i18n.t('aiActivityAskedMark')}`;
            details.append(element('summary', '', `${time} · ${entry.client} · ${entry.command} · ${outcome}${asked}`));
            const fillBody = () => {
                if (details.querySelector('.ai-log-body')) return;
                const body = element('div', 'ai-log-body');
                for (const question of entry.asked) {
                    body.append(element('p', 'ai-log-asked', fill('aiActivityAsked', {
                        title: question.title,
                        answer: i18n.t(question.in_advance ? 'aiActivityAnswerInAdvance' : question.answer === 'yes' ? 'aiActivityAnswerYes' : 'aiActivityAnswerNo'),
                    })));
                }
                body.append(
                    element('div', 'ai-log-label', i18n.t('aiActivityArgs')),
                    element('pre', 'ai-log-json ai-log-args', entry.args),
                    element('div', 'ai-log-label', fill('aiActivityReturned', { ms: entry.ms })),
                    element('pre', 'ai-log-json ai-log-answer', entry.answer),
                );
                for (const image of entry.images) {
                    const kb = Math.max(1, Math.round(image.bytes / 1024));
                    if (image.data) {
                        const picture = element('img', 'ai-log-image');
                        picture.src = `data:${image.mimeType};base64,${image.data}`;
                        picture.alt = fill('aiActivityImage', { size: kb });
                        body.append(element('div', 'ai-log-label', fill('aiActivityImage', { size: kb })), picture);
                    } else {
                        body.append(element('div', 'ai-log-label', fill('aiActivityImageDropped', { size: kb })));
                    }
                }
                details.append(body);
            };
            details.addEventListener('toggle', () => { if (details.open) fillBody(); });
            if (open) {
                fillBody();
                details.open = true;
            }
            item.append(details);
            return item;
        },

        /** The log as text for the clipboard: the pictures by their size. */
        _aiLogExport() {
            const value = (textValue) => { try { return JSON.parse(textValue); } catch (_) { return textValue; } };
            return JSON.stringify((this._aiLog || []).map(entry => ({
                at: new Date(entry.at).toISOString(),
                client: entry.client,
                command: entry.command,
                ok: entry.ok,
                ...(entry.code ? { code: entry.code } : {}),
                ms: entry.ms,
                ...(entry.asked.length ? { asked: entry.asked } : {}),
                arguments: value(entry.args),
                answer: value(entry.answer),
                ...(entry.images.length ? { images: entry.images.map(image => ({ mimeType: image.mimeType, bytes: image.bytes })) } : {}),
            })), null, 2);
        },

        /**
         * The activity log as the dialogs show it: its title, a line per
         * call (the last ten until "Show all"), and Copy and Clear.
         * `refresh()` draws it again, keeping open the entries that were.
         */
        _aiLogSection() {
            const logTitle = element('div', 'ai-settings-section-title', i18n.t('aiActivityTitle'));
            const logNote = element('p', 'ai-log-note', fill('aiActivityKept', { count: LOG_SIZE }));
            const log = element('ol', 'ai-settings-log');
            log.id = 'ai-activity-log';
            const logActions = element('div', 'ai-log-actions');
            const showAll = element('button', 'modal-btn modal-btn-cancel ai-log-show-all');
            showAll.type = 'button';
            const copyLog = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiActivityCopy'));
            copyLog.type = 'button';
            const clearLog = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiActivityClear'));
            clearLog.type = 'button';
            logActions.append(showAll, copyLog, clearLog);
            let logAll = false;
            const refresh = () => {
                // An entry the user opened stays open as calls arrive.
                const open = new Set([...log.querySelectorAll('details[open]')].map(node => node.dataset.id));
                const entries = this._aiLog || [];
                log.replaceChildren(...entries.slice(0, logAll ? LOG_SIZE : LOG_SHOWN)
                    .map(entry => this._aiLogItem(entry, open.has(String(entry.id)))));
                if (!log.childElementCount) log.append(element('li', 'none', i18n.t('aiActivityNone')));
                showAll.hidden = entries.length <= LOG_SHOWN;
                showAll.textContent = logAll ? fill('aiActivityShowRecent', { count: LOG_SHOWN }) : fill('aiActivityShowAll', { count: entries.length });
                copyLog.disabled = !entries.length;
                clearLog.disabled = !entries.length;
            };
            showAll.addEventListener('click', () => { logAll = !logAll; refresh(); });
            copyLog.addEventListener('click', () => this._aiCopy(this._aiLogExport(), copyLog));
            clearLog.addEventListener('click', () => { this._aiLog = []; refresh(); });
            return { nodes: [logTitle, logNote, log, logActions], refresh };
        },

        /** The activity log alone, in a dialog: the web's way to it (no MCP there). */
        openAiActivityLog() {
            this._aiLogDialog?.close();
            const previousActive = document.activeElement;
            const overlay = element('div', 'modal-overlay');
            const modal = element('div', 'modal-dialog ai-settings-dialog ai-log-dialog');
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            const content = element('div', 'modal-content ai-settings-content');
            const section = this._aiLogSection();
            section.nodes[0].id = 'ai-log-dialog-title';
            modal.setAttribute('aria-labelledby', section.nodes[0].id);
            const buttons = element('div', 'modal-buttons');
            const closeBtn = element('button', 'modal-btn modal-btn-confirm', i18n.t('helpClose'));
            closeBtn.type = 'button';
            buttons.append(closeBtn);
            content.append(...section.nodes, buttons);
            modal.append(content);
            overlay.append(modal);
            document.body.append(overlay);
            const escHandler = (event) => {
                if (event.key !== 'Escape') return;
                const top = [...document.querySelectorAll('.modal-overlay.show')].pop();
                if (!top || top === overlay) close();
            };
            const close = () => {
                document.removeEventListener('keydown', escHandler);
                if (this._aiLogDialog === dialog) this._aiLogDialog = null;
                Modal.close(overlay, previousActive);
            };
            const dialog = { refresh: section.refresh, close };
            this._aiLogDialog = dialog;
            closeBtn.addEventListener('click', close);
            overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
            document.addEventListener('keydown', escHandler);
            section.refresh();
            requestAnimationFrame(() => overlay.classList.add('show'));
            setTimeout(() => closeBtn.focus(), 100);
        },

        /**
         * The server's state, on the Assistant button of the top bar
         * (ai-chat-methods.js draws it): a dot while an AI app may connect,
         * that lights up while one works and turns orange when paused. The
         * button's name says it too.
         */
        _aiSyncTopbar() {
            this._aiChatSyncTopbar?.();
        },

        /** What the top bar's Assistant button adds about the server, or null when it is off. */
        _aiTopbarServerState() {
            if (!this._aiDesktop() || !this._aiStatus?.running) return null;
            const recent = !!this._aiLastCallAt && Date.now() - this._aiLastCallAt < RECENT_MS;
            const state = this._aiPaused ? i18n.t('aiTopbarPaused') : i18n.t('aiTopbarOn');
            let title = fill('aiTopbarTitle', { state });
            if (this._aiLastClient) title += ` — ${fill('aiTopbarLastClient', { client: this._aiLastClient })}`;
            return { paused: !!this._aiPaused, active: recent, title };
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

            // On / off: a switch, what it means beside it, and the pause, in
            // one card at the top that takes the state's colour.
            const stateCard = element('div', 'ai-settings-state');
            const enableRow = element('label', 'ai-settings-enable');
            const enable = element('input', 'ai-switch');
            enable.type = 'checkbox';
            enable.id = 'ai-enable';
            enable.setAttribute('role', 'switch');
            const enableText = element('span', 'ai-settings-enable-text');
            enableText.append(element('span', 'ai-settings-enable-label', i18n.t('aiEnable')));
            const statusLine = element('span', 'ai-settings-status');
            statusLine.id = 'ai-settings-status';
            statusLine.setAttribute('role', 'status');
            enable.setAttribute('aria-describedby', statusLine.id);
            enableText.append(statusLine);
            enableRow.append(enable, enableText);

            // The pause belongs to the switch: a toggle beside it.
            const pauseRow = element('label', 'ai-settings-pause');
            pauseRow.title = i18n.t('aiPause');
            const pause = element('input');
            pause.type = 'checkbox';
            pause.id = 'ai-pause';
            pause.setAttribute('aria-label', i18n.t('aiPause'));
            pause.checked = !!this._aiPaused;
            const pauseText = element('span', 'ai-settings-pause-text');
            pauseText.setAttribute('aria-hidden', 'true');
            const showPause = () => {
                pauseText.textContent = pause.checked ? `▶ ${i18n.t('aiPausedChip')}` : `⏸ ${i18n.t('aiPauseChip')}`;
                stateCard.classList.toggle('paused', pause.checked);
            };
            pause.addEventListener('change', () => {
                this._aiPaused = pause.checked;
                showPause();
                this._aiSyncTopbar();
            });
            pauseRow.append(pause, pauseText);
            showPause();
            stateCard.append(enableRow, pauseRow);
            content.append(stateCard);

            // Privacy and permissions, folded under a line that says what is
            // chosen: what the AI app can see, as three cards, what that
            // means, and the removals allowed in advance.
            const privacyFold = element('details', 'ai-settings-privacy');
            privacyFold.id = 'ai-privacy-fold';
            const privacySummary = element('summary');
            const privacySummaryLine = element('span', 'ai-settings-privacy-summary');
            privacySummary.append(element('span', 'ai-settings-section-title', i18n.t('aiPrivacySection')), privacySummaryLine);
            const privacy = element('fieldset', 'ai-privacy-levels');
            privacy.id = 'ai-privacy';
            privacy.setAttribute('aria-describedby', 'ai-privacy-note');
            privacy.append(element('legend', 'ai-privacy-legend', i18n.t('aiPrivacyLabel')));
            const levelCards = element('div', 'ai-privacy-cards');
            for (const level of PRIVACY_LEVELS) {
                const card = element('label', 'ai-privacy-card');
                const radio = element('input');
                radio.type = 'radio';
                radio.name = 'ai-privacy-level';
                radio.value = level;
                radio.checked = level === this._aiPrivacyLevel();
                radio.addEventListener('change', () => {
                    if (!radio.checked) return;
                    writeLocal(PRIVACY_KEY, level);
                    showPrivacy();
                });
                card.append(radio, element('b', 'ai-privacy-card-name', i18n.t(`aiPrivacyName_${level}`)),
                    element('span', 'ai-privacy-card-desc', i18n.t(`aiPrivacyDesc_${level}`)));
                levelCards.append(card);
            }
            privacy.append(levelCards);
            const privacyNote = element('p', 'ai-settings-note', i18n.t('aiSettingsPrivacyNote'));
            privacyNote.id = 'ai-privacy-note';
            const removalsRow = this._aiRemovalsRow();
            const showPrivacy = () => {
                const level = this._aiPrivacyLevel();
                for (const card of levelCards.children) card.classList.toggle('chosen', card.querySelector('input').value === level);
                privacySummaryLine.textContent = fill('aiPrivacySummary', {
                    level: i18n.t(`aiPrivacyName_${level}`),
                    removals: i18n.t(this._aiRemovalsAllowed() ? 'aiPrivacyRemovalsYes' : 'aiPrivacyRemovalsNo'),
                });
            };
            removalsRow.querySelector('input').addEventListener('change', showPrivacy);
            privacyFold.append(privacySummary, privacy, privacyNote, removalsRow);
            // Open while the server is off, so whoever turns it on first sees
            // what it shares; folded once it is on, unless the user opens it.
            let privacyTouched = false;
            privacySummary.addEventListener('click', () => { privacyTouched = true; });
            showPrivacy();

            // Connect an app: one list, and below it what the app picked needs.
            const setup = element('div', 'ai-settings-setup');
            setup.append(element('div', 'ai-settings-section-title', i18n.t('aiConnectTitle')));
            // Off: the section stays, and says what turns it on.
            const setupOff = element('p', 'ai-settings-note ai-connect-off', i18n.t('aiConnectOff'));
            const pickRow = element('label', 'ai-settings-row ai-connect-pick');
            pickRow.append(element('span', 'ai-settings-label', i18n.t('aiConnectApp')));
            const picker = element('select');
            picker.id = 'ai-client';
            // Set up by hand: a snippet to paste, or the address over HTTP.
            const groups = [
                ['aiConnectGroupButton', ['button']],
                ['aiConnectGroupManual', ['snippet', 'manual']],
                ['aiConnectGroupSoon', ['soon']],
            ];
            for (const [key, kinds] of groups) {
                const group = element('optgroup');
                group.label = i18n.t(key);
                for (const client of AI_CLIENTS.filter(entry => kinds.includes(entry.how))) {
                    const option = element('option', '', clientName(client));
                    option.value = client.id;
                    option.disabled = client.how === 'soon';
                    group.append(option);
                }
                if (group.childElementCount) picker.append(group);
            }
            pickRow.append(picker);

            const panel = element('div', 'ai-connect-panel');
            panel.setAttribute('role', 'group');
            const state = element('div', 'ai-connect-state');
            state.id = 'ai-connect-state';
            const hint = element('p', 'ai-connect-hint');
            hint.id = 'ai-connect-hint';
            picker.setAttribute('aria-describedby', `${state.id} ${hint.id}`);
            const actions = element('div', 'ai-connect-actions');
            const connectBtn = element('button', 'modal-btn modal-btn-confirm');
            connectBtn.type = 'button';
            connectBtn.id = 'ai-connect';
            const disconnectBtn = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiDisconnect'));
            disconnectBtn.type = 'button';
            disconnectBtn.id = 'ai-disconnect';
            actions.append(connectBtn, disconnectBtn);
            const result = element('div', 'ai-connect-result');
            result.id = 'ai-connect-result';
            result.setAttribute('role', 'status');

            const codeBlock = (id) => {
                const block = element('div', 'ai-settings-code');
                const pre = element('pre', 'ai-settings-snippet-text');
                pre.id = id;
                const copy = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiCopy'));
                copy.type = 'button';
                copy.addEventListener('click', () => this._aiCopy(pre.textContent, copy));
                block.append(pre, copy);
                return { block, pre };
            };
            // The manual way, folded: what the button does, done by hand.
            const manual = element('details', 'ai-connect-manual');
            manual.id = 'ai-connect-manual';
            manual.append(element('summary', '', i18n.t('aiConnectManual')));
            const manualLabel = element('p', 'ai-connect-manual-label');
            const manualCode = codeBlock('ai-connect-manual-text');
            manual.append(manualLabel, manualCode.block);

            // Over HTTP: the address and the token, nothing to fold.
            const httpBox = element('div', 'ai-connect-http');
            const urlRow = element('div', 'ai-settings-row');
            const urlCode = codeBlock('ai-setup-http');
            urlRow.append(element('span', 'ai-settings-label', i18n.t('aiHttpAddress')), urlCode.block);
            const tokenRow = element('div', 'ai-settings-row ai-settings-token');
            tokenRow.append(element('span', 'ai-settings-label', i18n.t('aiTokenLabel')));
            const tokenValue = element('code', 'ai-settings-token-value');
            const copyToken = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiCopy'));
            copyToken.type = 'button';
            const newToken = element('button', 'modal-btn modal-btn-cancel', i18n.t('aiTokenNew'));
            newToken.type = 'button';
            tokenRow.append(tokenValue, copyToken, newToken);
            httpBox.append(urlRow, tokenRow);

            panel.append(state, hint, actions, result, manual, httpBox);
            setup.append(setupOff, pickRow, panel);

            content.append(setup, privacyFold);

            // What was done: its own dialog, from a link at the foot.
            const buttons = element('div', 'modal-buttons ai-settings-foot');
            const logLink = element('button', 'ai-settings-log-link');
            logLink.type = 'button';
            logLink.id = 'ai-activity-open';
            logLink.addEventListener('click', () => this.openAiActivityLog());
            const closeBtn = element('button', 'modal-btn modal-btn-confirm', i18n.t('helpClose'));
            closeBtn.type = 'button';
            buttons.append(logLink, closeBtn);
            content.append(buttons);
            modal.append(content);
            overlay.append(modal);
            document.body.append(overlay);

            // Which apps run the bridge: asked of the main process once the
            // server is on, and answered again by every change.
            const canChange = typeof desktop.clients === 'function'
                && typeof desktop.connectClient === 'function'
                && typeof desktop.disconnectClient === 'function';
            let statuses = null;
            let loading = false;
            let busy = false;
            let chosen = aiClientOffered(readLocal(CLIENT_KEY)) ? readLocal(CLIENT_KEY) : null;
            // Until the user picks one, the app shown is the first one connected,
            // decided once the statuses are in: it does not jump when they change.
            let settled = null;
            const current = () => {
                if (chosen) return chosen;
                if (settled) return settled;
                const connected = AI_CLIENTS.find(client => statuses?.[client.id]?.state === 'connected')?.id;
                const id = connected || DEFAULT_AI_CLIENT;
                if (statuses) settled = id;
                return id;
            };
            const loadStatuses = (again = false) => {
                if (!canChange || loading || busy || (statuses && !again)) return;
                loading = true;
                desktop.clients().then((answer) => {
                    // A change made meanwhile has the newer answer.
                    if (!busy) statuses = answer || statuses || {};
                }).catch(() => {
                    statuses = statuses || {};
                }).finally(() => {
                    loading = false;
                    refresh();
                });
            };
            // Back from installing an app, or from changing it elsewhere: the
            // states are read again (files only, nothing is written or started).
            const recheck = () => { if (this._aiStatus?.running) loadStatuses(true); };
            window.addEventListener('focus', recheck);

            const showClient = (status) => {
                const id = current();
                const client = aiClientById(id);
                picker.value = id;
                panel.setAttribute('aria-label', clientName(client));
                for (const option of picker.options) {
                    const entry = aiClientById(option.value);
                    const connected = statuses?.[option.value]?.state === 'connected';
                    option.textContent = connected ? `${clientName(entry)} ✓` : clientName(entry);
                }
                const http = client.how === 'manual';
                httpBox.hidden = !http;
                manual.hidden = http;
                state.hidden = http || !canChange;
                actions.hidden = http || !canChange;
                result.hidden = http || !canChange || !result.textContent;
                if (http) {
                    hint.hidden = false;
                    hint.textContent = i18n.t('aiHttpHint');
                    urlCode.pre.textContent = status.url || '';
                    tokenValue.textContent = status.token ? `${status.token.slice(0, 6)}…` : '';
                    return;
                }
                if (client.how === 'snippet') {
                    // Pasted by the user: no state to read, no button.
                    state.hidden = true;
                    actions.hidden = true;
                    result.hidden = true;
                    hint.hidden = false;
                    hint.textContent = `${fill('aiConnectHintSnippet', { app: clientName(client) })} ${i18n.t('aiConnectTry')}`;
                    manualLabel.textContent = i18n.t(`aiManual_${id.replace(/-/g, '_')}`);
                    manualCode.pre.textContent = clientSnippet(client.format, status.bridge);
                    manual.open = true;
                    return;
                }
                const snippets = aiSetupSnippets(status);
                const clientStatus = statuses?.[id] || null;
                const kind = clientStatus?.state || (canChange ? 'checking' : '');
                // Under the state, what comes next: once connected, how the app
                // gets to see it and what to ask; not installed, what to do;
                // otherwise what the button does.
                const suffix = id.replace(/-/g, '_');
                if (kind === 'connected') hint.textContent = `${i18n.t(`aiConnectNext_${suffix}`)} ${i18n.t('aiConnectTry')}`;
                else if (kind === 'not-installed') hint.textContent = i18n.t(`aiConnectMissing_${suffix}`);
                else hint.textContent = i18n.t(`aiConnectHint_${suffix}`);
                hint.hidden = kind === 'invalid';
                state.className = `ai-connect-state ${kind}`;
                state.textContent = kind ? i18n.t(clientStateKey(id, kind)) : '';
                connectBtn.textContent = i18n.t(kind === 'other-copy' ? 'aiConnectThisCopy' : 'aiConnect');
                connectBtn.hidden = kind === 'connected';
                connectBtn.disabled = busy || ['checking', 'not-installed', 'invalid'].includes(kind);
                disconnectBtn.hidden = !['connected', 'other-copy'].includes(kind);
                disconnectBtn.disabled = busy;
                if (id === 'claude-desktop') {
                    manualLabel.textContent = clientStatus?.configPath
                        ? `${i18n.t('aiManualClaudeDesktop')}\n${fill('aiManualConfigPath', { path: clientStatus.configPath })}`
                        : i18n.t('aiManualClaudeDesktop');
                    manualCode.pre.textContent = snippets.desktop;
                } else if (id === 'codex') {
                    manualLabel.textContent = clientStatus?.configPath
                        ? `${i18n.t('aiManual_codex')}\n${fill('aiManualConfigPath', { path: clientStatus.configPath })}`
                        : i18n.t('aiManual_codex');
                    manualCode.pre.textContent = clientSnippet(client.format, status.bridge);
                } else {
                    manualLabel.textContent = i18n.t('aiManualClaudeCode');
                    manualCode.pre.textContent = snippets.code;
                }
                // Without the buttons, or when they cannot help, the manual way is the way.
                if (!canChange || kind === 'invalid') manual.open = true;
            };

            let errorText = '';
            const refresh = () => {
                const status = this._aiStatus || {};
                enable.checked = !!status.enabled;
                statusLine.textContent = errorText
                    ? fill('aiStatusError', { error: errorText })
                    : status.running ? fill('aiStatusOn', { url: status.url }) : i18n.t('aiStatusOff');
                statusLine.classList.toggle('on', !!status.running);
                stateCard.classList.toggle('on', !!status.running);
                // Off: nothing to pause, and nothing to connect yet.
                pause.disabled = !status.running;
                pauseRow.hidden = !status.running;
                if (!privacyTouched) privacyFold.open = !status.running;
                setupOff.hidden = !!status.running;
                pickRow.hidden = !status.running;
                panel.hidden = !status.running;
                if (status.running) {
                    loadStatuses();
                    showClient(status);
                }
                logLink.textContent = `📋 ${fill('aiActivityOpen', { count: (this._aiLog || []).length })}`;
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
            picker.addEventListener('change', () => {
                chosen = picker.value;
                writeLocal(CLIENT_KEY, chosen);
                result.textContent = '';
                manual.open = false;
                refresh();
            });
            const change = async (action) => {
                const id = current();
                busy = true;
                result.className = 'ai-connect-result';
                result.textContent = i18n.t('aiConnectWorking');
                refresh();
                let answer = null;
                try {
                    answer = await (action === 'connect' ? desktop.connectClient(id) : desktop.disconnectClient(id));
                } catch (error) {
                    answer = { ok: false, reason: 'failed', output: error?.message || String(error) };
                } finally {
                    busy = false;
                }
                if (answer?.statuses) statuses = answer.statuses;
                this._aiShowClientResult(result, id, action, answer);
                refresh();
            };
            connectBtn.addEventListener('click', () => change('connect'));
            disconnectBtn.addEventListener('click', () => change('disconnect'));
            copyToken.addEventListener('click', () => this._aiCopy(this._aiStatus?.token || '', copyToken));
            newToken.addEventListener('click', async () => {
                const yes = await Modal.confirm(i18n.t('aiTokenNewConfirm'), { icon: '🔑' });
                if (!yes) return;
                const status = await desktop.newToken();
                if (status) this._aiStatus = status;
                refresh();
            });

            // Escape closes the dialog on top: a question asked from here first.
            const escHandler = (event) => {
                if (event.key !== 'Escape') return;
                const top = [...document.querySelectorAll('.modal-overlay.show')].pop();
                if (!top || top === overlay) close();
            };
            const close = () => {
                document.removeEventListener('keydown', escHandler);
                window.removeEventListener('focus', recheck);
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

        /** What Connect or Disconnect did, in words, under the buttons. */
        _aiShowClientResult(line, id, action, answer) {
            const ok = !!answer?.ok;
            line.className = `ai-connect-result ${ok ? 'ok' : 'failed'}`;
            // Claude Desktop and Codex: a settings file the app edits itself.
            // Claude Code: its own `claude mcp add`.
            const fileKeys = {
                'claude-desktop': { added: 'aiAddedToClaudeDesktop', removed: 'aiRemovedFromClaudeDesktop', missing: 'aiClaudeDesktopNotFound', invalid: 'aiClaudeDesktopInvalid' },
                codex: { added: 'aiAddedToCodex', removed: 'aiRemovedFromCodex', missing: 'aiCodexNotFound', invalid: 'aiCodexInvalid' },
            }[id];
            if (ok && action === 'connect') {
                // The next step is in the panel, under "Connected".
                line.textContent = fileKeys
                    ? [i18n.t(fileKeys.added), answer.backup ? fill('aiConfigBackup', { path: answer.backup }) : '']
                        .filter(Boolean).join('\n')
                    : fill('aiAddedToClaudeCode', { path: answer.claude || 'claude' });
                return;
            }
            if (ok) {
                line.textContent = i18n.t(fileKeys ? fileKeys.removed : 'aiRemovedFromClaudeCode');
                return;
            }
            const reason = answer?.reason;
            if (reason === 'not-found') line.textContent = i18n.t(fileKeys ? fileKeys.missing : 'aiClaudeCodeNotFound');
            else if (reason === 'unsafe') line.textContent = i18n.t('aiClaudeCodeUnsafe');
            else if (reason === 'invalid') line.textContent = fill(fileKeys ? fileKeys.invalid : 'aiClaudeDesktopInvalid', { path: answer.configPath || '' });
            else if (reason === 'busy') line.textContent = i18n.t('aiConnectBusy');
            else line.textContent = fill('aiConnectFailed', { error: answer?.output || '?' });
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
