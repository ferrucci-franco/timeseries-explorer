// The AI button of the top bar (✦) and its chooser: the one place that says
// the app has two ways of working with an AI, and which is which.
//
//   - Chat here (ai-chat-methods.js): a panel in the app that talks to a
//     model with the user's own API key (or a local model). Web and desktop.
//   - Connect your AI app (ai-methods.js): the MCP server of the desktop
//     app, so the AI app the user already pays for (Claude Code, Claude
//     Desktop, Codex…) drives this one, with no API key. On the web the entry
//     stays, marked "Desktop version only", and says why when picked.
//
// The chooser shows each one's state: the chat open or not, the connection
// off, on, at work or paused. The dot on ✦ is the connection's state.
// The ☰ menu offers the same two entries under an "AI" heading (ui-methods.js),
// and the phone layout in a section of its own (compact-methods.js).

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { aiIcon } from '../../ui/ai-icon.js';
import { placeTopBarMenu } from '../../ui/top-bar-scroll.js';

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), i18n.t(key));

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function installAiMenuMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /** The connection of an AI app (MCP) exists here: the desktop app. */
        _aiConnectOffered() {
            return !!(this.capabilities?.isDesktop && globalThis.omvDesktop?.ai);
        },

        /** Where the connection stands, in words, and its kind (off, on, active, paused). */
        _aiConnectSummary() {
            if (!this._aiConnectOffered()) return { kind: 'web', text: i18n.t('aiMenuDesktopOnly') };
            const server = this._aiTopbarServerState?.() || null;
            if (!server) return { kind: 'off', text: i18n.t('aiMenuStateOff') };
            if (server.paused) return { kind: 'paused', text: i18n.t('aiMenuStatePaused') };
            const client = this._aiLastClient;
            if (server.active && client) return { kind: 'active', text: fill('aiMenuStateActive', { client }) };
            if (client) return { kind: 'on', text: fill('aiMenuStateLast', { client }) };
            return { kind: 'on', text: i18n.t('aiMenuStateOn') };
        },

        /**
         * "Connect your AI app": its settings on the desktop; on the web, what
         * it is and where to get it, with the chat named as what works here.
         */
        openAiConnect() {
            if (this._aiConnectOffered()) {
                this.openAiSettings();
                return;
            }
            const canDownload = !this._compactIsActive?.();
            const body = i18n.t('aiConnectWebBody');
            const title = i18n.t('aiConnectWebTitle');
            if (!canDownload) {
                Modal.alert(title, body, { icon: '🔌' });
                return;
            }
            Modal.confirm(body, {
                title,
                icon: '🔌',
                confirmText: i18n.t('aiConnectWebGet'),
                cancelText: i18n.t('helpClose'),
                className: 'ai-connect-web-dialog',
            }).then((yes) => {
                if (yes) this._downloadDesktopPackage?.();
            });
        },

        _aiMenuIsOpen() {
            const menu = document.getElementById('ai-menu');
            return !!menu && !menu.hidden;
        },

        /** The chooser's two entries, drawn anew each time it opens (their state changes). */
        _renderAiMenu() {
            const menu = document.getElementById('ai-menu');
            if (!menu) return;
            menu.replaceChildren();
            menu.setAttribute('aria-label', i18n.t('aiMenuButton'));
            const entry = ({ action, icon, title, note, state, stateKind, onPick }) => {
                const item = element('button', 'example-menu-item ai-menu-item');
                item.type = 'button';
                item.setAttribute('role', 'menuitem');
                item.dataset.aiAction = action;
                const iconBox = element('span', 'ai-menu-icon');
                iconBox.setAttribute('aria-hidden', 'true');
                if (typeof icon === 'string') iconBox.textContent = icon;
                else iconBox.append(icon);
                const text = element('span', 'ai-menu-text');
                const head = element('span', 'ai-menu-head');
                head.append(element('span', 'ai-menu-title', title));
                if (state) {
                    const badge = element('span', 'ai-menu-state', state);
                    badge.dataset.state = stateKind || '';
                    head.append(badge);
                }
                text.append(head, element('span', 'ai-menu-note', note));
                item.append(iconBox, text);
                item.addEventListener('click', () => {
                    this._closeAiMenu();
                    onPick();
                });
                return item;
            };
            const chatOpen = this._aiChatIsOpen?.();
            const items = [];
            if (this._aiChatOffered?.()) {
                items.push(entry({
                    action: 'chat',
                    icon: aiIcon(),
                    title: i18n.t('aiMenuChat'),
                    note: i18n.t('aiMenuChatNote'),
                    state: chatOpen ? i18n.t('aiMenuChatOpen') : '',
                    stateKind: chatOpen ? 'open' : '',
                    onPick: () => this.openAiChat(),
                }));
            }
            const connect = this._aiConnectSummary();
            items.push(entry({
                action: 'connect',
                icon: '🔌',
                title: i18n.t('aiMenuConnect'),
                note: i18n.t('aiMenuConnectNote'),
                state: connect.text,
                stateKind: connect.kind,
                onPick: () => this.openAiConnect(),
            }));
            const shared = element('p', 'ai-menu-shared', i18n.t('aiMenuShared'));
            menu.append(...items, shared);
        },

        _openAiMenu() {
            const menu = document.getElementById('ai-menu');
            const button = document.getElementById('ai-chat-btn');
            if (!menu || !button) return;
            this._closePeerMenus?.('ai');
            this._renderAiMenu();
            menu.hidden = false;
            placeTopBarMenu(menu, button);
            button.setAttribute('aria-expanded', 'true');
            menu.querySelector('.ai-menu-item')?.focus();
        },

        _closeAiMenu({ focusButton = false } = {}) {
            const menu = document.getElementById('ai-menu');
            const button = document.getElementById('ai-chat-btn');
            if (!menu || menu.hidden) return;
            menu.hidden = true;
            button?.setAttribute('aria-expanded', 'false');
            if (focusButton) button?.focus();
        },

        toggleAiMenu() {
            if (this._aiMenuIsOpen()) this._closeAiMenu();
            else this._openAiMenu();
        },

        /** Once: the button opens the chooser; arrows, Escape and a click outside. */
        _initAiMenu() {
            const button = document.getElementById('ai-chat-btn');
            const menu = document.getElementById('ai-menu');
            if (!button || !menu || button.dataset.wired) return;
            button.dataset.wired = '1';
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                this.toggleAiMenu();
            });
            button.addEventListener('keydown', (event) => {
                if (event.key !== 'ArrowDown' || this._aiMenuIsOpen()) return;
                event.preventDefault();
                this._openAiMenu();
            });
            menu.addEventListener('keydown', (event) => {
                const items = [...menu.querySelectorAll('.ai-menu-item')];
                const at = items.indexOf(document.activeElement);
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    items[(at + step + items.length) % items.length]?.focus();
                } else if (event.key === 'Home' || event.key === 'End') {
                    event.preventDefault();
                    (event.key === 'Home' ? items[0] : items.at(-1))?.focus();
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    this._closeAiMenu({ focusButton: true });
                } else if (event.key === 'Tab') {
                    this._closeAiMenu();
                }
            });
            document.addEventListener('click', (event) => {
                if (this._aiMenuIsOpen() && !menu.contains(event.target) && !button.contains(event.target)) this._closeAiMenu();
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && this._aiMenuIsOpen()) this._closeAiMenu({ focusButton: true });
            });
        },
    });
}
