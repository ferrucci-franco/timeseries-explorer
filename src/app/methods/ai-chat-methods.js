/**
 * The Assistant panel (stage 3 of docs/ai-control-design.md, 9.2): a chat
 * with a model of the user's chosen provider, with the user's own key, that
 * acts on the app through the same commands as an MCP client
 * (src/ai/commands.js, via the runner of ai-methods.js), asks the same
 * questions, and writes the same activity log.
 *
 * Nothing is sent until the user has read what leaves (the panel's first
 * view says it, in those words), given a key and pressed Send. On the web the
 * request leaves from the page (src/ai/chat-transport.js); on the desktop the
 * main process sends it and keeps the key.
 *
 * A local model (stage 4, 9.3) needs no key: the requests go to the user's
 * model server on this computer, and nothing leaves it. A small model is
 * offered a few tools (FEW_TOOLS) unless the user asks for all.
 *
 * A floating window over the plots: dragged by its title, resized from its
 * corner, kept within the window. Or docked: a column at the right of the
 * plots, which make room for it (sized from its left edge); not on a phone,
 * where it is a sheet over the screen either way.
 */

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { DEMO_AI, DEMO_MODE, localStore, sessionStore } from '../demo-mode.js';
import { aiIcon } from '../../ui/ai-icon.js';
import { briefDescriptions, toolList, PRIVACY_LEVELS } from '../../ai/command-catalog.js';
import { parseChatText } from '../../ai/chat-text.js';
import {
    AI_PROVIDERS, DEFAULT_EFFORT, EFFORTS, FEW_TOOLS, LOCAL_DEFAULT_BASE, ProviderError, SUGGESTED_MODELS, addUsage, aiProviderById,
    chatTools, compactTools, customBase, pricesAsOf, emptyUsage, estimateCost, localBase, modelPrices, priceScope, promptLooksCut, providerAdapter,
} from '../../ai/providers.js';
import { CHAT_SYSTEM_PROMPT, MAX_STEPS, runChatTurn } from '../../ai/chat-loop.js';
import {
    ALWAYS_LOADED, LOAD_TOOLS, LOAD_TOOLS_PROMPT, SHARED_TYPES_PROMPT, leanTools, loadTools, loadToolsTool,
    PYTHON_TOOLS, privacyPrompt, pythonPrompt, toolsRefusedAt,
} from '../../ai/lean-catalog.js';
import { createChatTransport } from '../../ai/chat-transport.js';
import { panelIds } from '../../ai/state-summary.js';

const SETTINGS_KEY = 'omv-ai-chat';
// Where the minimised panel was dragged to: { right, bottom } in pixels.
const MINIMIZED_KEY = 'omv-ai-chat-minimized';
// Docked beside the plots or floating over them, and the docked width:
// { docked, width } (width in pixels).
const DOCK_KEY = 'omv-ai-chat-dock';
const DOCK_MIN_WIDTH = 280;
// The plots keep at least this much of the window beside a docked panel.
const DOCK_PLOTS_MIN = 360;
// The sets of tools a conversation offers: every one; every one on demand
// (load_tools); a few, short, for small models.
const TOOL_SETS = ['all', 'lazy', 'few'];
const PRIVACY_KEY = 'omv-ai-privacy';
// The conversation, kept for this tab only (sessionStorage): it survives a
// reload of the page, and goes with the tab. Never the key.
const CONVERSATION_KEY = 'omv-ai-chat-conversation';
const WEB_KEY_PREFIX = 'omv-ai-chat-key-';
const SHOWN_CHARS = 4000; // of a call's arguments or answer, in the panel (the log keeps it all)

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), i18n.t(key));

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function readJson(key) {
    try { return JSON.parse(localStore().getItem(key) || 'null'); } catch (_) { return null; }
}

function writeJson(key, value) {
    try { localStore().setItem(key, JSON.stringify(value)); } catch (_) { /* private mode */ }
}

function shown(value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

const formatTokens = count => Number(count || 0).toLocaleString();

function formatCost(cost) {
    if (cost == null) return '';
    if (cost < 0.01) return cost.toFixed(4);
    return cost.toFixed(cost < 1 ? 3 : 2);
}

function appendInline(node, parts) {
    for (const part of parts) {
        if (part.type === 'code') node.append(element('code', '', part.text));
        else if (part.type === 'strong' || part.type === 'em') {
            const inner = element(part.type);
            appendInline(inner, part.parts);
            node.append(inner);
        } else node.append(document.createTextNode(part.text));
    }
}

/**
 * A model's text as the panel shows it (src/ai/chat-text.js): paragraphs and
 * lines kept, lists, tables, `code`, **bold**, *italic*, formulas as Unicode;
 * everything as text (never HTML).
 */
export function renderChatText(text) {
    const box = document.createElement('div');
    box.className = 'ai-chat-text';
    for (const block of parseChatText(text)) {
        if (block.type === 'code') {
            box.append(element('pre', 'ai-chat-code', block.text));
        } else if (block.type === 'table') {
            const wrap = element('div', 'ai-chat-table-wrap');
            const table = element('table', 'ai-chat-table');
            block.rows.forEach((row, index) => {
                const tr = element('tr');
                for (const cell of row) {
                    const td = element(index === 0 ? 'th' : 'td');
                    appendInline(td, cell);
                    tr.append(td);
                }
                table.append(tr);
            });
            wrap.append(table);
            box.append(wrap);
        } else {
            const p = element('p');
            block.lines.forEach((line, index) => {
                if (line.marker) {
                    const item = element('span', 'ai-chat-li');
                    item.style.setProperty('--ai-chat-indent', String(line.indent));
                    item.append(element('span', 'ai-chat-li-marker', line.marker));
                    const body = element('span', 'ai-chat-li-body');
                    appendInline(body, line.parts);
                    item.append(body);
                    p.append(item);
                } else {
                    appendInline(p, line.parts);
                    if (index < block.lines.length - 1 && !block.lines[index + 1].marker) p.append(document.createElement('br'));
                }
            });
            box.append(p);
        }
    }
    return box;
}

export function installAiChatMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /** Offered everywhere but in the guide's demos, unless the demo is about it. */
        _aiChatOffered() {
            return !DEMO_MODE || DEMO_AI;
        },

        _aiChatSettings() {
            const stored = readJson(SETTINGS_KEY) || {};
            const provider = aiProviderById(stored.provider) ? stored.provider : AI_PROVIDERS[0].id;
            return {
                on: !!stored.on,
                provider,
                models: { ...Object.fromEntries(AI_PROVIDERS.map(entry => [entry.id, entry.defaultModel])), ...(stored.models || {}) },
                prices: stored.prices || {},
                localBase: localBase(stored.localBase) || LOCAL_DEFAULT_BASE,
                // The address of "Other" (an OpenAI-compatible service).
                customBase: customBase(stored.customBase) || '',
                toolSets: stored.toolSets || {},
                // Providers whose key the user said is on the free tier: no price shown.
                freeTiers: stored.freeTiers || {},
                effort: EFFORTS.includes(stored.effort) ? stored.effort : DEFAULT_EFFORT,
            };
        },

        /** Whether the user said their key for `provider` is on its free tier (Gemini, Groq). */
        _aiChatFree(provider, settings = this._aiChatSettings()) {
            return !!aiProviderById(provider)?.freeTier && !!settings.freeTiers?.[provider];
        },

        /** The text field's hint: the keys to press only where there is a keyboard with Shift. */
        _aiChatPlaceholder() {
            const touch = this._aiChatIsSheet() || !!globalThis.matchMedia?.('(pointer: coarse)').matches;
            return i18n.t(touch ? 'aiChatPlaceholderShort' : 'aiChatPlaceholder');
        },

        /**
         * 'all', 'lazy' (on demand) or 'few': what the user chose, else few for
         * a local model (its context is often too small for more), on demand
         * for a provider whose free tokens a minute are few (Groq), all else.
         */
        _aiChatToolSet(settings, provider) {
            const chosen = settings.toolSets?.[provider];
            if (TOOL_SETS.includes(chosen)) return chosen;
            const entry = aiProviderById(provider);
            if (entry?.local) return 'few';
            return entry?.fewTools ? 'lazy' : 'all';
        },

        /**
         * The tools a request offers: the set chosen, and every tool the
         * conversation already called, so that its history names only tools
         * the request defines when the set changes in the middle of it.
         */
        _aiChatTools(toolSet, used = null, loaded = null, level = this._aiPrivacyLevel()) {
            // Every tool, lean (src/ai/lean-catalog.js): the shared types said
            // once in the instructions, the bounds left to the app's check.
            this._aiChatLeanTools = this._aiChatLeanTools || leanTools(toolList());
            // Those the user's privacy level refuses, and Python's where the
            // app offers none, are not offered (the instructions say so),
            // unless the history already names them.
            const refused = new Set(this._aiChatUnavailable(level));
            const offered = tool => !refused.has(tool.name) || !!used?.has(tool.name);
            this._aiChatLoadTools = this._aiChatLoadTools || {};
            const key = [...refused].join(',');
            this._aiChatLoadTools[key] = this._aiChatLoadTools[key]
                || loadToolsTool(toolList().filter(tool => !refused.has(tool.name)));
            const loadTool = this._aiChatLoadTools[key];
            // A conversation that loaded tools on demand names load_tools in its history.
            const loader = used?.has(LOAD_TOOLS) ? [loadTool] : [];
            if (toolSet === 'lazy') {
                return [loadTool, ...this._aiChatLeanTools.filter(tool => offered(tool) && (ALWAYS_LOADED.includes(tool.name)
                    || loaded?.has(tool.name) || used?.has(tool.name)))];
            }
            if (toolSet !== 'few') return [...this._aiChatLeanTools.filter(offered), ...loader];
            // A small model reads them short (the app still checks every call
            // against the whole schema).
            this._aiChatFewTools = this._aiChatFewTools || compactTools(chatTools(toolList()), briefDescriptions());
            return [...this._aiChatFewTools.filter(tool => offered(tool) && (FEW_TOOLS.includes(tool.name) || used?.has(tool.name))), ...loader];
        },

        /** The instructions for a set of tools: the same from request to request (a provider's cache). */
        _aiChatSystem(toolSet, level = this._aiPrivacyLevel()) {
            const parts = [CHAT_SYSTEM_PROMPT];
            if (toolSet !== 'few') parts.push(SHARED_TYPES_PROMPT);
            if (toolSet === 'lazy') parts.push(LOAD_TOOLS_PROMPT);
            // The settings as the user reads them, in their language.
            const setting = i18n.t('aiPrivacyLabel');
            // Python: there for what the app cannot do; when the model cannot
            // run it, what the user would do to let it (its own line, so the
            // privacy line leaves its tools out).
            const python = pythonPrompt({
                offered: !!this._pythonIsOffered?.(),
                allowed: !toolsRefusedAt(level).includes('run_python'),
                setting,
                level: i18n.t('aiPrivacyPython'),
            });
            const refused = toolsRefusedAt(level).filter(name => !python || !PYTHON_TOOLS.includes(name));
            const privacy = privacyPrompt(level, refused, setting);
            if (privacy) parts.push(privacy);
            if (python) parts.push(python);
            return parts.join('\n\n');
        },

        /** The tools not offered to the model here: refused by the privacy level, or Python's where there is none. */
        _aiChatUnavailable(level = this._aiPrivacyLevel()) {
            const out = new Set(toolsRefusedAt(level));
            if (!this._pythonIsOffered?.()) PYTHON_TOOLS.forEach(name => out.add(name));
            return [...out];
        },

        /** The conversation and what the panel shows of it, for a reload of the page. */
        _aiChatPersist() {
            const chat = this._aiChat;
            try {
                if (!chat?.conversation) {
                    sessionStore().removeItem(CONVERSATION_KEY);
                    return;
                }
                const { used, ...conversation } = chat.conversation;
                sessionStore().setItem(CONVERSATION_KEY, JSON.stringify({
                    conversation: { ...conversation, used: [...(used || [])], loaded: [...(conversation.loaded || [])] },
                    log: chat.log.innerHTML,
                }));
            } catch (_) {
                // Too big for the tab's storage (pictures of plots): the
                // conversation goes on, only a reload loses it.
                try { sessionStore().removeItem(CONVERSATION_KEY); } catch (__) { /* */ }
            }
        },

        /** Back after a reload of the page: true when there was one to bring back. */
        _aiChatRestore() {
            const chat = this._aiChat;
            let stored = null;
            try { stored = JSON.parse(sessionStore().getItem(CONVERSATION_KEY) || 'null'); } catch (_) { stored = null; }
            const conversation = stored?.conversation;
            if (!conversation || !Array.isArray(conversation.history) || !aiProviderById(conversation.provider)) return false;
            chat.conversation = { ...conversation, used: new Set(conversation.used || []), loaded: new Set(conversation.loaded || []) };
            // One kept before conversations kept their address: the one set then.
            if (!chat.conversation.base && aiProviderById(conversation.provider)?.local) chat.conversation.base = this._aiChatSettings().localBase;
            // What the panel showed, less what only worked then: a turn at
            // work and its Continue button.
            chat.log.innerHTML = typeof stored.log === 'string' ? stored.log : '';
            chat.log.querySelectorAll('.ai-chat-status, .ai-chat-continue').forEach(node => node.remove());
            this._aiChatLine('ai-chat-note', i18n.t('aiChatRestored'));
            this._aiChatShowTotal();
            return true;
        },

        /** Asks before a conversation is cleared; true when there is none to lose. */
        async _aiChatMayDrop(titleKey, bodyKey, yesKey) {
            if (!this._aiChat?.conversation?.history?.length) return true;
            return Modal.confirm(i18n.t(bodyKey), { title: i18n.t(titleKey), icon: '💬', confirmText: i18n.t(yesKey) });
        },

        /** The page's own origin, when it is not on this computer (web). */
        _aiChatRemoteOrigin() {
            if (this._aiChatDesktop()) return '';
            const { origin, hostname } = globalThis.location || {};
            return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? '' : origin || '';
        },

        _aiChatSaveSettings(settings) {
            writeJson(SETTINGS_KEY, settings);
        },

        // ─── Keys ─────────────────────────────────────────────────────────
        // Desktop: in the main process (electron/ai-keys.cjs); the page asks
        // only whether there is one. Web: in memory, or in this browser.

        _aiChatDesktop() {
            return globalThis.omvDesktop?.ai?.chat || null;
        },

        // The key of "Other" is kept with the address it was given for
        // (`base`), and goes to that address alone.

        async _aiChatKeyState(provider) {
            const desktop = this._aiChatDesktop();
            if (desktop) {
                const status = await desktop.keys().catch(() => null);
                return { state: status?.keys?.[provider] || null, base: status?.bases?.[provider] || '', canRemember: !!status?.canRemember };
            }
            if (this._aiChatMemoryKeys?.[provider]) return { state: 'memory', base: this._aiChatMemoryBases?.[provider] || '', canRemember: true };
            let stored = '';
            let base = '';
            try {
                stored = localStore().getItem(WEB_KEY_PREFIX + provider) || '';
                base = localStore().getItem(`${WEB_KEY_PREFIX}${provider}-base`) || '';
            } catch (_) { /* private mode */ }
            return { state: stored ? 'browser' : null, base: stored ? base : '', canRemember: true };
        },

        /** Whether the provider has a key for this request: for "Other", one given for `base`. */
        async _aiChatHasKey(provider, base = '') {
            const { state, base: keyBase } = await this._aiChatKeyState(provider);
            if (!state) return false;
            return !aiProviderById(provider)?.custom || (!!keyBase && keyBase === customBase(base));
        },

        async _aiChatSetKey(provider, key, remember, base = '') {
            const bound = aiProviderById(provider)?.custom ? customBase(base) : '';
            if (aiProviderById(provider)?.custom && !bound) return { ok: false, reason: 'invalid-base' };
            const desktop = this._aiChatDesktop();
            if (desktop) return desktop.setKey(provider, key, remember, bound || '');
            this._aiChatMemoryKeys = this._aiChatMemoryKeys || {};
            this._aiChatMemoryBases = this._aiChatMemoryBases || {};
            const keepBase = (value) => {
                if (value) this._aiChatMemoryBases[provider] = value;
                else delete this._aiChatMemoryBases[provider];
            };
            try {
                if (remember) {
                    localStore().setItem(WEB_KEY_PREFIX + provider, key);
                    if (bound) localStore().setItem(`${WEB_KEY_PREFIX}${provider}-base`, bound);
                    else localStore().removeItem(`${WEB_KEY_PREFIX}${provider}-base`);
                    delete this._aiChatMemoryKeys[provider];
                    keepBase('');
                } else {
                    this._aiChatMemoryKeys[provider] = key;
                    keepBase(bound);
                    localStore().removeItem(WEB_KEY_PREFIX + provider);
                    localStore().removeItem(`${WEB_KEY_PREFIX}${provider}-base`);
                }
            } catch (_) {
                this._aiChatMemoryKeys[provider] = key;
                keepBase(bound);
            }
            return { ok: true };
        },

        async _aiChatForgetKey(provider) {
            const desktop = this._aiChatDesktop();
            if (desktop) return desktop.forgetKey(provider);
            if (this._aiChatMemoryKeys) delete this._aiChatMemoryKeys[provider];
            if (this._aiChatMemoryBases) delete this._aiChatMemoryBases[provider];
            try {
                localStore().removeItem(WEB_KEY_PREFIX + provider);
                localStore().removeItem(`${WEB_KEY_PREFIX}${provider}-base`);
            } catch (_) { /* private mode */ }
            return { ok: true };
        },

        /** The key a request on the web carries: for "Other", only to the address it was given for. */
        _aiChatWebKey(provider, base = '') {
            let key = this._aiChatMemoryKeys?.[provider] || '';
            let keyBase = key ? this._aiChatMemoryBases?.[provider] || '' : '';
            if (!key) {
                try {
                    key = localStore().getItem(WEB_KEY_PREFIX + provider) || '';
                    keyBase = localStore().getItem(`${WEB_KEY_PREFIX}${provider}-base`) || '';
                } catch (_) { return ''; }
            }
            if (!aiProviderById(provider)?.custom) return key;
            return keyBase && keyBase === customBase(base) ? key : '';
        },

        _aiChatTransport(provider, base = '') {
            // In the guide's frame the demo answers for the model
            // (src/ui/guide-ai-model.js): nothing is sent from there, ever.
            if (DEMO_MODE) {
                return {
                    send: async (request, signal) => {
                        if (!this._aiDemoModel) throw new ProviderError('No model in a demo.', { code: 'no_answer' });
                        return this._aiDemoModel(request, signal);
                    },
                    listModels: async () => [],
                };
            }
            const entry = aiProviderById(provider);
            const settings = () => this._aiChatSettings();
            const getBase = () => (entry?.local ? base || settings().localBase
                : entry?.custom ? base || settings().customBase
                    : '');
            return createChatTransport({
                providerId: provider,
                desktopChat: this._aiChatDesktop(),
                getKey: () => this._aiChatWebKey(provider, getBase()),
                getBase,
            });
        },

        /** A provider's name as the panel shows it (a local model's, translated). */
        _aiChatProviderName(provider) {
            const entry = aiProviderById(provider);
            if (!entry) return provider;
            if (entry.local) return i18n.t('aiChatLocalName');
            return entry.custom ? i18n.t('aiChatCustomName') : entry.name;
        },

        _aiChatClientName(provider) {
            return fill('aiChatClient', { provider: this._aiChatProviderName(provider) });
        },

        // ─── The panel ────────────────────────────────────────────────────

        /**
         * The AI button of the top bar (ai-menu-methods.js opens its chooser):
         * there where the chat is offered, marked while the chat panel is
         * open. On the desktop it also carries the state of the connection of
         * an AI app (_aiTopbarServerState in ai-methods.js): a dot, and a line
         * of its name. An open chooser is drawn again with the new state.
         */
        _aiChatSyncTopbar() {
            const button = document.getElementById('ai-chat-btn');
            if (!button) return;
            this._initAiMenu?.();
            const glyph = button.querySelector('.icon');
            if (glyph && !glyph.firstChild) glyph.append(aiIcon());
            const hidden = !this._aiChatOffered();
            if (button.hidden !== hidden) {
                button.hidden = hidden;
                // The bar weighs its room again (top-bar-scroll.js).
                button.closest('.top-bar')?.dispatchEvent(new Event('top-bar-content-change'));
            }
            button.classList.toggle('ai-chat-open', this._aiChatIsOpen());
            const server = this._aiTopbarServerState?.() || null;
            button.classList.toggle('ai-server-on', !!server);
            button.classList.toggle('ai-server-active', !!server?.active && !server.paused);
            button.classList.toggle('ai-server-paused', !!server?.paused);
            const name = i18n.t('aiMenuButton');
            const tip = i18n.t('aiMenuButtonTooltip');
            button.title = server ? `${tip}\n${server.title}` : tip;
            button.setAttribute('aria-label', server ? `${name} — ${server.title}` : name);
            if (this._aiMenuIsOpen?.()) {
                const focused = document.activeElement?.dataset?.aiAction;
                this._renderAiMenu();
                if (focused) document.querySelector(`#ai-menu [data-ai-action="${focused}"]`)?.focus();
            }
        },

        toggleAiChat() {
            if (this._aiChatIsOpen()) this.closeAiChat();
            else this.openAiChat();
        },

        /** Open and not minimised. */
        _aiChatIsOpen() {
            const root = this._aiChat?.root;
            return !!root?.isConnected && !root.hidden && !root.classList.contains('is-minimized');
        },

        /**
         * Down to its title bar in the bottom right corner: the conversation
         * and a turn at work go on; its title bar, or AI ▸ Chat here, brings it back where
         * it was.
         */
        minimizeAiChat() {
            const chat = this._aiChat;
            if (!chat || chat.root.hidden) return;
            chat.root.classList.add('is-minimized');
            chat.root.querySelector('.ai-chat-btn-minimize')?.setAttribute('aria-pressed', 'true');
            this._aiChatKeepMinimizedInside();
            this._aiChatDockChanged();
            this._aiChatSyncTopbar();
        },

        /**
         * Minimised, its title bar sits where the user last dragged it (the
         * bottom right corner until then), kept within the window: on a
         * phone the corner is over the app's own buttons.
         */
        _aiChatPlaceMinimized(right, bottom, { save = false } = {}) {
            const root = this._aiChat?.root;
            if (!root) return;
            const box = root.getBoundingClientRect();
            const clamp = (value, room) => Math.round(Math.min(Math.max(0, value), Math.max(0, room)));
            const place = { right: clamp(right, innerWidth - box.width), bottom: clamp(bottom, innerHeight - box.height) };
            root.style.setProperty('--ai-chat-min-right', `${place.right}px`);
            root.style.setProperty('--ai-chat-min-bottom', `${place.bottom}px`);
            if (save) writeJson(MINIMIZED_KEY, place);
        },

        _aiChatKeepMinimizedInside() {
            const root = this._aiChat?.root;
            if (!root || root.hidden || !root.classList.contains('is-minimized')) return;
            const box = root.getBoundingClientRect();
            this._aiChatPlaceMinimized(innerWidth - box.right, innerHeight - box.bottom);
        },

        closeAiChat() {
            const chat = this._aiChat;
            if (!chat) return;
            chat.root.hidden = true;
            this._aiChatDockChanged();
            this._aiChatSyncTopbar();
        },

        /** Docked beside the plots (what the user chose last; never as a sheet). */
        _aiChatIsDocked() {
            const root = this._aiChat?.root;
            return !!root && root.classList.contains('is-docked') && !this._aiChatIsSheet();
        },

        /**
         * Docks the panel at the right of the plots, or floats it over them
         * again, and remembers the choice. The plots resize to the room left.
         */
        _aiChatSetDocked(docked, { save = true } = {}) {
            const chat = this._aiChat;
            if (!chat) return;
            if (save) writeJson(DOCK_KEY, { ...(readJson(DOCK_KEY) || {}), docked: !!docked });
            this._aiChatPlaceDock();
        },

        /**
         * Puts the panel where the stored choice says: in the main container,
         * after the plots, when docked, so the layout gives it a column; in
         * the page's body when it floats.
         */
        _aiChatPlaceDock() {
            const chat = this._aiChat;
            if (!chat) return;
            const root = chat.root;
            const stored = readJson(DOCK_KEY) || {};
            const docked = !!stored.docked;
            const container = document.querySelector('.main-container');
            const home = docked && container ? container : document.body;
            if (root.parentElement !== home) home.appendChild(root);
            root.classList.toggle('is-docked', docked);
            const button = root.querySelector('.ai-chat-btn-dock');
            if (button) {
                const key = docked ? 'aiChatUndock' : 'aiChatDock';
                button.textContent = docked ? '❐' : '◨';
                button.title = i18n.t(key);
                button.setAttribute('aria-label', i18n.t(key));
                button.setAttribute('aria-pressed', docked ? 'true' : 'false');
            }
            this._aiChatSetDockWidth(stored.width);
            this._aiChatDockChanged();
        },

        /** The docked width, within what the window leaves the plots. */
        _aiChatSetDockWidth(width, { save = false } = {}) {
            const root = this._aiChat?.root;
            if (!root) return null;
            const room = Math.max(DOCK_MIN_WIDTH, innerWidth - DOCK_PLOTS_MIN);
            const wanted = Number.isFinite(width) ? width : 416;
            const px = Math.round(Math.min(Math.max(DOCK_MIN_WIDTH, wanted), room));
            root.style.setProperty('--ai-chat-dock-width', `${px}px`);
            if (save) writeJson(DOCK_KEY, { ...(readJson(DOCK_KEY) || {}), width: px });
            return px;
        },

        /** The plots take the width the panel gives or takes back. */
        _aiChatDockChanged({ force = false } = {}) {
            const chat = this._aiChat;
            const root = chat?.root;
            if (!root) return;
            const takesRoom = root.classList.contains('is-docked') && !root.hidden
                && !root.classList.contains('is-minimized') && !this._aiChatIsSheet();
            if (!force && !!chat.tookRoom === takesRoom) return;
            chat.tookRoom = takesRoom;
            // The panels' own observers resize them too; this settles them at once.
            requestAnimationFrame(() => {
                this.plotManager?.resizeAll?.();
                this._updateSidebarResizeProxy?.();
            });
        },

        openAiChat() {
            if (!this._aiChatOffered()) return;
            if (!this._aiChat) this._aiChatBuild();
            const chat = this._aiChat;
            chat.root.hidden = false;
            chat.root.classList.remove('is-minimized');
            chat.root.querySelector('.ai-chat-btn-minimize')?.setAttribute('aria-pressed', 'false');
            this._aiChatPlaceDock();
            this._aiChatKeepInside();
            const settings = this._aiChatSettings();
            this._aiChatShow(settings.on ? 'chat' : 'setup');
            this._aiChatSyncTopbar();
            setTimeout(() => (chat.view === 'chat' ? chat.input : chat.providerSelect).focus(), 50);
        },

        _aiChatBuild() {
            const root = element('section', 'ai-chat');
            root.id = 'ai-chat';
            root.setAttribute('role', 'dialog');
            root.setAttribute('aria-labelledby', 'ai-chat-title');
            root.hidden = true;

            // Title bar: drag handle and buttons.
            const header = element('div', 'ai-chat-header');
            const title = element('span', 'ai-chat-title', i18n.t('aiChatTitle'));
            title.id = 'ai-chat-title';
            const modelLabel = element('span', 'ai-chat-model');
            const tools = element('div', 'ai-chat-header-buttons');
            const headerButton = (name, glyph, key) => {
                const button = element('button', `ai-chat-icon-btn ai-chat-btn-${name}`, glyph);
                button.type = 'button';
                button.title = i18n.t(key);
                button.setAttribute('aria-label', i18n.t(key));
                tools.append(button);
                return button;
            };
            const newButton = headerButton('new', '＋', 'aiChatNew');
            const logButton = headerButton('log', '📋', 'aiChatActivity');
            const settingsButton = headerButton('settings', '⚙', 'aiChatSettings');
            const dockButton = headerButton('dock', '◨', 'aiChatDock');
            const minButton = headerButton('minimize', '–', 'aiChatMinimize');
            const closeButton = headerButton('close', '✕', 'aiChatClose');
            header.append(aiIcon('ai-chat-title-icon'), title, modelLabel, tools);
            // Docked, its left edge sizes it (the plots take the rest).
            const dockHandle = element('div', 'ai-chat-dock-handle');
            dockHandle.title = i18n.t('aiChatDockResize');
            dockHandle.setAttribute('aria-hidden', 'true');

            // Setup: what leaves, then the provider, model and key.
            const setup = element('div', 'ai-chat-setup');
            const privacy = element('p', 'ai-chat-privacy', i18n.t('aiChatPrivacy'));
            privacy.id = 'ai-chat-privacy';
            const field = (labelKey, control, id) => {
                const row = element('label', 'ai-chat-field');
                control.id = id;
                row.append(element('span', 'ai-chat-field-label', i18n.t(labelKey)), control);
                return row;
            };
            const providerSelect = element('select');
            for (const provider of AI_PROVIDERS) {
                const option = element('option', '', this._aiChatProviderName(provider.id));
                option.value = provider.id;
                providerSelect.append(option);
            }
            // The model: one list to pick from. Its last entry, "Other", opens
            // a field for a name the list does not have; with nothing to list
            // (a local server not asked yet), the field alone. The field holds
            // the model either way.
            const MODEL_OTHER = '\u0000other';
            const modelInput = element('input');
            modelInput.type = 'text';
            modelInput.autocomplete = 'off';
            modelInput.spellcheck = false;
            modelInput.setAttribute('autocapitalize', 'off');
            const modelPick = element('select', 'ai-chat-model-pick');
            const modelPickField = field('aiChatModel', modelPick, 'ai-chat-model-pick');
            const modelOther = field('aiChatModelName', modelInput, 'ai-chat-model-input');
            modelOther.classList.add('ai-chat-model-other');
            const modelOtherLabel = modelOther.querySelector('.ai-chat-field-label');
            /** The list on the model in the field, or on Other with the field open. */
            const syncModelPick = () => {
                const typed = modelInput.value.trim();
                const listed = [...modelPick.options].some(option => option.value === typed && option.value !== MODEL_OTHER);
                modelPick.value = listed ? typed : MODEL_OTHER;
                modelOther.hidden = listed;
            };
            const fillModelPick = (ids) => {
                const other = Object.assign(element('option', '', i18n.t('aiChatModelOther')), { value: MODEL_OTHER });
                modelPick.replaceChildren(...ids.map(id => Object.assign(element('option', '', id), { value: id })), other);
                modelPickField.hidden = !ids.length;
                modelOtherLabel.textContent = i18n.t(ids.length ? 'aiChatModelName' : 'aiChatModel');
                syncModelPick();
            };
            modelPick.addEventListener('change', () => {
                if (modelPick.value === MODEL_OTHER) {
                    modelOther.hidden = false;
                    modelInput.select();
                    modelInput.focus();
                    return;
                }
                modelOther.hidden = true;
                modelInput.value = modelPick.value;
                modelInput.dispatchEvent(new Event('input', { bubbles: true }));
            });
            // Every model of the account (or of the local server), not only
            // the suggested ones: asked for, as it takes the key.
            const listModels = element('button', 'ai-chat-link-btn ai-chat-list-models');
            listModels.type = 'button';
            const modelsLine = element('div', 'ai-chat-note ai-chat-models-line');
            modelsLine.setAttribute('role', 'status');
            const modelRow = element('div', 'ai-chat-model-row');
            modelRow.append(modelPickField, modelOther, listModels, modelsLine);

            // A local model: its server's address instead of a key.
            const localBox = element('div', 'ai-chat-local');
            const localInput = element('input');
            localInput.type = 'url';
            localInput.autocomplete = 'off';
            localInput.spellcheck = false;
            localInput.placeholder = LOCAL_DEFAULT_BASE;
            const localNote = element('div', 'ai-chat-note ai-chat-local-note');
            localBox.append(field('aiChatLocalUrl', localInput, 'ai-chat-local-url'), localNote);

            // "Other": an OpenAI-compatible service at the user's address.
            const customBox = element('div', 'ai-chat-custom');
            const customInput = element('input');
            customInput.type = 'url';
            customInput.autocomplete = 'off';
            customInput.spellcheck = false;
            customInput.setAttribute('autocapitalize', 'off');
            customInput.placeholder = 'https://api.example.com/v1';
            customBox.append(field('aiChatCustomUrl', customInput, 'ai-chat-custom-url'), element('div', 'ai-chat-note', i18n.t('aiChatCustomNote')));

            const toolsSelect = element('select');
            for (const [value, key, count] of [['all', 'aiChatToolsAll', toolList().length], ['lazy', 'aiChatToolsLazy', toolList().length], ['few', 'aiChatToolsFew', FEW_TOOLS.length]]) {
                const option = element('option', '', fill(key, { count }));
                option.value = value;
                toolsSelect.append(option);
            }
            const toolsNote = element('div', 'ai-chat-note ai-chat-tools-note');
            // What the set chosen means.
            const showToolsNote = () => {
                const value = toolsSelect.value;
                toolsNote.textContent = value === 'few' ? fill('aiChatToolsNote', { names: FEW_TOOLS.join(', ') })
                    : value === 'lazy' ? i18n.t('aiChatToolsNoteLazy') : i18n.t('aiChatToolsNoteAll');
            };
            toolsSelect.addEventListener('change', showToolsNote);

            // How hard the model thinks: low unless the user asks for more.
            const effortSelect = element('select');
            for (const value of EFFORTS) {
                const option = element('option', '', i18n.t(`aiChatEffort_${value}`));
                option.value = value;
                effortSelect.append(option);
            }
            const effortBox = element('div', 'ai-chat-effort');
            effortBox.append(field('aiChatEffort', effortSelect, 'ai-chat-effort'), element('div', 'ai-chat-note', i18n.t('aiChatEffortNote')));

            const keyInput = element('input');
            keyInput.type = 'password';
            keyInput.autocomplete = 'off';
            keyInput.spellcheck = false;
            keyInput.placeholder = i18n.t('aiChatKeyPlaceholder');
            const keyState = element('div', 'ai-chat-note ai-chat-key-state');
            keyState.setAttribute('role', 'status');
            const forgetKey = element('button', 'modal-btn modal-btn-cancel ai-chat-forget', i18n.t('aiChatKeyForget'));
            forgetKey.type = 'button';
            const keyLink = element('a', 'ai-chat-key-link');
            keyLink.target = '_blank';
            keyLink.rel = 'noopener noreferrer';
            const rememberRow = element('label', 'ai-chat-check');
            const remember = element('input');
            remember.type = 'checkbox';
            remember.id = 'ai-chat-remember';
            const rememberText = element('span');
            rememberRow.append(remember, rememberText);
            const rememberNote = element('div', 'ai-chat-note ai-chat-remember-note');

            const prices = element('div', 'ai-chat-prices');
            const priceNote = element('div', 'ai-chat-note');
            const priceInputs = element('div', 'ai-chat-price-inputs');
            const priceInput = (key, id) => {
                const input = element('input');
                input.type = 'number';
                input.min = '0';
                input.step = 'any';
                input.id = id;
                const label = element('label', 'ai-chat-price', i18n.t(key));
                label.append(input);
                priceInputs.append(label);
                return input;
            };
            const priceIn = priceInput('aiChatPriceInput', 'ai-chat-price-in');
            const priceOut = priceInput('aiChatPriceOutput', 'ai-chat-price-out');
            prices.append(priceNote, priceInputs);

            const levelSelect = element('select');
            const levelKeys = { structure: 'aiPrivacyStructure', results: 'aiPrivacyResults', python: 'aiPrivacyPython' };
            for (const level of PRIVACY_LEVELS) {
                const option = element('option', '', i18n.t(levelKeys[level]));
                option.value = level;
                levelSelect.append(option);
            }
            const levelNote = element('div', 'ai-chat-note', i18n.t('aiSettingsPrivacyNote'));

            const setupError = element('div', 'ai-chat-error ai-chat-setup-error');
            setupError.setAttribute('role', 'alert');
            const start = element('button', 'modal-btn modal-btn-confirm ai-chat-start');
            start.type = 'button';
            // Back to the conversation, the settings as they were: the way out
            // of this view besides ⚙ again.
            const back = element('button', 'modal-btn modal-btn-cancel ai-chat-back', i18n.t('aiChatBack'));
            back.type = 'button';
            const setupButtons = element('div', 'ai-chat-setup-buttons');
            setupButtons.append(back, start);
            // Gemini's free tier: a key without a card, within limits, and what
            // Google may do with what is sent on it.
            const freeNote = element('div', 'ai-chat-note ai-chat-free-note');
            // The user's word that their key is on that free tier: then no
            // price is shown, since none is charged (the app cannot tell).
            const freeRow = element('label', 'ai-chat-check ai-chat-free-row');
            const freeTier = element('input');
            freeTier.type = 'checkbox';
            freeTier.id = 'ai-chat-free-tier';
            freeRow.append(freeTier, element('span', '', i18n.t('aiChatFreeTier')));
            const keyBox = element('div', 'ai-chat-keybox');
            keyBox.append(field('aiChatKey', keyInput, 'ai-chat-key'), keyState, forgetKey, rememberRow, rememberNote, keyLink, freeNote, freeRow);
            setup.append(
                privacy,
                field('aiChatProvider', providerSelect, 'ai-chat-provider'),
                localBox,
                customBox,
                modelRow,
                keyBox,
                field('aiChatTools', toolsSelect, 'ai-chat-tools'), toolsNote,
                effortBox,
                prices,
                field('aiPrivacyLabel', levelSelect, 'ai-chat-level'), levelNote,
                this._aiRemovalsRow({ rowClass: 'ai-chat-check', noteClass: 'ai-chat-note' }),
                setupError, setupButtons,
            );

            // The conversation.
            const body = element('div', 'ai-chat-body');
            const log = element('div', 'ai-chat-log');
            log.setAttribute('role', 'log');
            log.setAttribute('aria-live', 'polite');
            const total = element('div', 'ai-chat-total');
            const form = element('div', 'ai-chat-form');
            const input = element('textarea', 'ai-chat-input');
            input.rows = 2;
            input.placeholder = this._aiChatPlaceholder();
            input.setAttribute('aria-label', i18n.t('aiChatPlaceholder'));
            const send = element('button', 'modal-btn modal-btn-confirm ai-chat-send', i18n.t('aiChatSend'));
            send.type = 'button';
            const stop = element('button', 'modal-btn modal-btn-cancel ai-chat-stop', i18n.t('aiChatStop'));
            stop.type = 'button';
            stop.hidden = true;
            form.append(input, send, stop);
            body.append(log, total, form);

            root.append(dockHandle, header, setup, body);
            document.body.append(root);

            const chat = {
                root, header, setup, body, log, total, input, send, stop, modelLabel,
                providerSelect, modelInput, modelPick, modelsLine, keyInput, keyState, forgetKey, keyLink, back,
                localBox, localInput, customInput, toolsSelect, keyBox,
                remember, rememberText, rememberNote, prices, priceNote, priceIn, priceOut, levelSelect,
                setupError, start, view: 'setup',
                conversation: null, busy: null,
            };
            this._aiChat = chat;

            // ── Setup ──
            const showProvider = async () => {
                const settings = this._aiChatSettings();
                const provider = providerSelect.value;
                const entry = aiProviderById(provider);
                modelInput.value = settings.models[provider] || '';
                fillModelPick(SUGGESTED_MODELS[provider] || []);
                modelsLine.textContent = '';
                listModels.textContent = entry.local ? i18n.t('aiChatListModelsLocal')
                    : entry.custom ? i18n.t('aiChatListModelsCustom')
                        : fill('aiChatListModels', { provider: entry.name });
                toolsSelect.value = this._aiChatToolSet(settings, provider);
                showToolsNote();
                effortSelect.value = settings.effort;
                // The compatible services take no setting for it.
                effortBox.hidden = !!entry.local || !!entry.compatible;
                if (entry.local) privacy.textContent = i18n.t('aiChatPrivacyLocal');
                else if (!entry.compatible) privacy.textContent = i18n.t('aiChatPrivacy');
                else {
                    // A service whose terms the app does not know: said so.
                    const text = entry.custom ? i18n.t('aiChatPrivacyCustom') : fill('aiChatPrivacyOther', { provider: entry.name });
                    privacy.textContent = entry.inChina ? `${text} ${fill('aiChatPrivacyChina', { provider: entry.name })}` : text;
                }
                localBox.hidden = !entry.local;
                customBox.hidden = !entry.custom;
                if (entry.custom) customInput.value = settings.customBase;
                keyBox.hidden = !!entry.local;
                prices.hidden = !!entry.local;
                setupError.textContent = '';
                if (entry.local) {
                    localInput.value = settings.localBase;
                    const remote = this._aiChatRemoteOrigin();
                    localNote.textContent = remote
                        ? `${i18n.t('aiChatLocalNote')} ${fill('aiChatLocalNoteWeb', { origin: remote })}`
                        : i18n.t('aiChatLocalNote');
                    return;
                }
                keyLink.href = entry.keyPage || '#';
                keyLink.hidden = !entry.keyPage;
                keyLink.textContent = fill('aiChatKeyGet', { provider: entry.name });
                // A free key, and what it implies (Gemini, Groq).
                const free = { google: 'aiChatGeminiFree', groq: 'aiChatGroqFree' }[provider];
                freeNote.hidden = !free;
                freeNote.textContent = free ? i18n.t(free) : '';
                freeRow.hidden = !entry.freeTier;
                freeTier.checked = this._aiChatFree(provider, settings);
                keyInput.value = '';
                setupError.textContent = '';
                await showKeyState();
                showPrices();
            };
            /** Whether there is a key, and where it is kept; for "Other", for which address. */
            const showKeyState = async () => {
                const provider = providerSelect.value;
                const entry = aiProviderById(provider);
                if (!entry || entry.local) return;
                const { state, base: keyBase, canRemember } = await this._aiChatKeyState(provider);
                if (providerSelect.value !== provider) return;
                const stateKeys = { saved: 'aiChatKeySaved', session: 'aiChatKeySession', browser: 'aiChatKeyBrowser', memory: 'aiChatKeyMemory' };
                const elsewhere = !!state && !!entry.custom && keyBase !== customBase(customInput.value);
                keyState.textContent = elsewhere ? fill('aiChatKeyOtherBase', { base: keyBase }) : i18n.t(stateKeys[state] || 'aiChatKeyNone');
                keyState.classList.toggle('set', !!state && !elsewhere);
                forgetKey.hidden = !state;
                const desktop = !!this._aiChatDesktop();
                rememberText.textContent = i18n.t(desktop ? 'aiChatRememberDesktop' : 'aiChatRememberWeb');
                remember.disabled = !canRemember;
                remember.checked = canRemember && (state === 'saved' || state === 'browser');
                rememberNote.textContent = !canRemember ? i18n.t('aiChatNoEncryption') : desktop ? '' : i18n.t('aiChatRememberWebWarning');
            };
            customInput.addEventListener('change', showKeyState);
            const showPrices = () => {
                const provider = providerSelect.value;
                const model = modelInput.value.trim();
                const settings = this._aiChatSettings();
                // "Other"'s own prices are those of the address typed (src/ai/providers.js, priceScope).
                const scope = priceScope(provider, customInput.value);
                const own = scope ? settings.prices?.[scope]?.[model] : null;
                const builtIn = !own && modelPrices(provider, model);
                // A free key is charged nothing: no prices to show or ask for.
                prices.hidden = !!aiProviderById(provider)?.local || (!freeRow.hidden && freeTier.checked);
                priceInputs.hidden = !!builtIn;
                if (builtIn) {
                    priceNote.textContent = fill('aiChatPrices', { model, date: pricesAsOf(provider), input: builtIn.input, output: builtIn.output });
                } else {
                    priceNote.textContent = model ? fill('aiChatPricesOwn', { model }) : '';
                    priceInputs.hidden = !model;
                    priceIn.value = own?.input ?? '';
                    priceOut.value = own?.output ?? '';
                }
            };
            providerSelect.addEventListener('change', showProvider);
            modelInput.addEventListener('input', showPrices);
            customInput.addEventListener('change', showPrices);
            freeTier.addEventListener('change', showPrices);
            levelSelect.addEventListener('change', () => { try { localStore().setItem(PRIVACY_KEY, levelSelect.value); } catch (_) { /* */ } });
            /**
             * The server's address (a local one, or "Other"'s), checked, and
             * the key typed, kept: null when one is wrong (said in the panel).
             */
            const takeBase = (provider) => {
                const entry = aiProviderById(provider);
                const local = !!entry?.local;
                setupError.textContent = '';
                const base = local ? localBase(localInput.value) : entry?.custom ? customBase(customInput.value) : '';
                if ((local || entry?.custom) && !base) {
                    setupError.textContent = i18n.t(local ? 'aiChatLocalInvalid' : 'aiChatCustomInvalid');
                    (local ? localInput : customInput).focus();
                    return null;
                }
                return { base, local };
            };
            const takeBaseAndKey = async (provider) => {
                const taken = takeBase(provider);
                if (!taken) return null;
                const { base, local } = taken;
                const typed = local ? '' : keyInput.value.trim();
                if (typed) {
                    const saved = await this._aiChatSetKey(provider, typed, remember.checked && !remember.disabled, base);
                    if (saved && saved.ok === false) {
                        setupError.textContent = i18n.t(saved.reason === 'invalid-key' ? 'aiChatKeyInvalid'
                            : saved.reason === 'invalid-base' ? 'aiChatCustomInvalid' : 'aiChatNoEncryption');
                        return null;
                    }
                    keyInput.value = '';
                    await showKeyState();
                }
                return { base, local };
            };
            listModels.addEventListener('click', async () => {
                const provider = providerSelect.value;
                const taken = await takeBaseAndKey(provider);
                if (!taken) return;
                const { base, local } = taken;
                listModels.disabled = true;
                modelsLine.textContent = i18n.t('aiChatWorking');
                try {
                    const ids = await this._aiChatTransport(provider, base).listModels();
                    // No model yet (a local server): the first one it has.
                    if (!modelInput.value.trim() && ids.length) {
                        modelInput.value = ids[0];
                        modelInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    fillModelPick(ids);
                    modelsLine.textContent = fill('aiChatModelsListed', { count: ids.length });
                } catch (error) {
                    modelsLine.textContent = fill('aiChatModelsFailed', { error: this._aiChatErrorText(provider, error, base) });
                } finally {
                    listModels.disabled = false;
                }
            });
            forgetKey.addEventListener('click', async () => {
                await this._aiChatForgetKey(providerSelect.value);
                showProvider();
            });
            start.addEventListener('click', async () => {
                const provider = providerSelect.value;
                const custom = !!aiProviderById(provider)?.custom;
                const model = modelInput.value.trim();
                // Checked before anything is kept: a key typed for another
                // address replaces the one of this provider, so it waits for
                // the user's yes below.
                const checked = takeBase(provider);
                if (!checked) return;
                const typed = checked.local ? '' : keyInput.value.trim();
                if (!checked.local && !typed && !await this._aiChatHasKey(provider, checked.base)) {
                    setupError.textContent = i18n.t('aiChatNeedKey');
                    keyInput.focus();
                    return;
                }
                if (!model) {
                    setupError.textContent = i18n.t('aiChatNeedModel');
                    modelInput.focus();
                    return;
                }
                // Another provider, or another address of one (two "Other"
                // services, two local servers), cannot read this conversation's
                // history, and must not be sent it: a new one, after the
                // user's yes. Cancel keeps the conversation, its address and
                // its key. Nothing else clears it.
                const conversation = chat.conversation;
                const otherProvider = !!conversation && conversation.provider !== provider;
                const otherAddress = !!conversation && !otherProvider && (checked.local || custom)
                    && (conversation.base || '') !== checked.base;
                if (otherProvider && !await this._aiChatMayDrop('aiChatSwitchTitle', 'aiChatSwitchBody', 'aiChatSwitchYes')) return;
                if (otherAddress && !await this._aiChatMayDrop('aiChatMoveTitle', 'aiChatMoveBody', 'aiChatMoveYes')) return;
                const taken = await takeBaseAndKey(provider);
                if (!taken) return;
                const { base, local } = taken;
                if (!local && !await this._aiChatHasKey(provider, base)) {
                    setupError.textContent = i18n.t('aiChatNeedKey');
                    keyInput.focus();
                    return;
                }
                const settings = this._aiChatSettings();
                settings.on = true;
                settings.provider = provider;
                settings.models[provider] = model;
                settings.toolSets = { ...settings.toolSets, [provider]: toolsSelect.value };
                if (aiProviderById(provider)?.freeTier) settings.freeTiers = { ...settings.freeTiers, [provider]: freeTier.checked };
                if (!local) settings.effort = effortSelect.value;
                if (local) settings.localBase = base;
                if (custom) settings.customBase = base;
                const scope = priceScope(provider, base);
                if (!local && scope && !priceInputs.hidden) {
                    const input = Number.parseFloat(priceIn.value);
                    const output = Number.parseFloat(priceOut.value);
                    settings.prices[scope] = settings.prices[scope] || {};
                    if (Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) settings.prices[scope][model] = { input, output };
                    else delete settings.prices[scope][model];
                }
                this._aiChatSaveSettings(settings);
                if (otherProvider || otherAddress) {
                    chat.conversation = null;
                    this._aiChatPersist();
                }
                if (chat.conversation) {
                    chat.conversation.model = model;
                    // Another set of tools: from the next message on.
                    chat.conversation.toolSet = toolsSelect.value;
                    if (!local) chat.conversation.effort = effortSelect.value;
                    this._aiChatShowTotal();
                }
                this._aiChatShow('chat');
                input.focus();
            });

            // ── Conversation ──
            const submit = () => {
                const text = input.value.trim();
                if (!text || chat.busy) return;
                input.value = '';
                this._aiChatSend(text);
            };
            send.addEventListener('click', submit);
            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                    event.preventDefault();
                    submit();
                }
            });
            stop.addEventListener('click', () => chat.busy?.abort());
            newButton.addEventListener('click', async () => {
                if (!await this._aiChatMayDrop('aiChatNewTitle', 'aiChatNewBody', 'aiChatNewYes')) return;
                chat.busy?.abort();
                chat.conversation = null;
                this._aiChatPersist();
                this._aiChatShow('chat');
                input.focus();
            });
            logButton.addEventListener('click', () => this.openAiActivityLog());
            settingsButton.addEventListener('click', () => this._aiChatShow(chat.view === 'setup' && this._aiChatSettings().on ? 'chat' : 'setup'));
            back.addEventListener('click', () => {
                setupError.textContent = '';
                this._aiChatShow('chat');
                input.focus();
            });
            closeButton.addEventListener('click', () => this.closeAiChat());
            dockButton.addEventListener('click', () => this._aiChatSetDocked(!root.classList.contains('is-docked')));
            let dockDrag = null;
            dockHandle.addEventListener('pointerdown', (event) => {
                if (event.button !== 0 || !this._aiChatIsDocked()) return;
                dockDrag = { x: event.clientX, width: root.getBoundingClientRect().width };
                dockHandle.setPointerCapture(event.pointerId);
                root.classList.add('is-dock-resizing');
                event.preventDefault();
            });
            dockHandle.addEventListener('pointermove', (event) => {
                if (!dockDrag) return;
                this._aiChatSetDockWidth(dockDrag.width + dockDrag.x - event.clientX);
            });
            const endDockDrag = () => {
                if (!dockDrag) return;
                dockDrag = null;
                root.classList.remove('is-dock-resizing');
                this._aiChatSetDockWidth(root.getBoundingClientRect().width, { save: true });
                this._aiChatDockChanged({ force: true });
            };
            dockHandle.addEventListener('pointerup', endDockDrag);
            dockHandle.addEventListener('pointercancel', endDockDrag);
            minButton.addEventListener('click', () => (root.classList.contains('is-minimized') ? this.openAiChat() : this.minimizeAiChat()));
            // Minimised, the title bar is the button that brings it back (a
            // click; a drag only moves it).
            let movedMinimized = false;
            header.addEventListener('click', (event) => {
                if (movedMinimized) {
                    movedMinimized = false;
                    return;
                }
                if (root.classList.contains('is-minimized') && !event.target.closest('button')) this.openAiChat();
            });
            root.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && !document.querySelector('.modal-overlay.show')) {
                    if (chat.busy) chat.busy.abort();
                    else this.closeAiChat();
                }
            });

            // ── Moving and sizing ──
            let drag = null;
            // Minimised, by a finger or the mouse, on a phone too.
            let minimizedDrag = null;
            header.addEventListener('pointerdown', (event) => {
                if (event.target.closest('button')) return;
                if (root.classList.contains('is-minimized')) {
                    const box = root.getBoundingClientRect();
                    movedMinimized = false;
                    minimizedDrag = { x: event.clientX, y: event.clientY, right: innerWidth - box.right, bottom: innerHeight - box.bottom, moved: false };
                    header.setPointerCapture(event.pointerId);
                    return;
                }
                if (this._aiChatIsSheet() || this._aiChatIsDocked()) return;
                const box = root.getBoundingClientRect();
                drag = { x: event.clientX - box.left, y: event.clientY - box.top };
                header.setPointerCapture(event.pointerId);
            });
            header.addEventListener('pointermove', (event) => {
                if (minimizedDrag) {
                    const dx = event.clientX - minimizedDrag.x;
                    const dy = event.clientY - minimizedDrag.y;
                    // A few pixels are still a tap.
                    if (!minimizedDrag.moved && Math.hypot(dx, dy) < 6) return;
                    minimizedDrag.moved = true;
                    this._aiChatPlaceMinimized(minimizedDrag.right - dx, minimizedDrag.bottom - dy);
                    return;
                }
                if (!drag) return;
                root.style.left = `${event.clientX - drag.x}px`;
                root.style.top = `${event.clientY - drag.y}px`;
                root.style.right = 'auto';
                root.style.bottom = 'auto';
                this._aiChatKeepInside();
            });
            const endDrag = () => {
                if (minimizedDrag?.moved) {
                    movedMinimized = true;
                    const box = root.getBoundingClientRect();
                    this._aiChatPlaceMinimized(innerWidth - box.right, innerHeight - box.bottom, { save: true });
                }
                minimizedDrag = null;
                drag = null;
            };
            header.addEventListener('pointerup', endDrag);
            header.addEventListener('pointercancel', endDrag);
            globalThis.addEventListener('resize', () => {
                if (root.classList.contains('is-docked')) {
                    this._aiChatSetDockWidth(readJson(DOCK_KEY)?.width);
                    // Into or out of the phone's sheet: the plots get the room back, or give it.
                    this._aiChatDockChanged();
                }
                this._aiChatKeepInside();
                this._aiChatKeepMinimizedInside();
            });
            // Where the user last left it minimised.
            const minimizedAt = readJson(MINIMIZED_KEY);
            if (Number.isFinite(minimizedAt?.right) && Number.isFinite(minimizedAt?.bottom)) {
                root.style.setProperty('--ai-chat-min-right', `${minimizedAt.right}px`);
                root.style.setProperty('--ai-chat-min-bottom', `${minimizedAt.bottom}px`);
            }
            this._aiChatPlaceDock();
            this._aiChatRestore();
        },

        /**
         * On a phone, or in the app's phone layout, the panel is a sheet over
         * the whole screen (ai.css): not dragged, not sized.
         */
        _aiChatIsSheet() {
            return document.documentElement.classList.contains('compact')
                || !!globalThis.matchMedia?.('(max-width: 640px)').matches;
        },

        /** Where the panel is and how big, when it is open (get_state, set_layout). */
        _aiChatGeometry() {
            const root = this._aiChat?.root;
            if (!root || root.hidden) return null;
            if (root.classList.contains('is-minimized')) return { open: true, minimized: true, docked: root.classList.contains('is-docked') };
            const box = root.getBoundingClientRect();
            if (this._aiChatIsDocked()) return { open: true, docked: true, width_px: Math.round(box.width) };
            return { open: true, docked: false, x_px: Math.round(box.left), y_px: Math.round(box.top), width_px: Math.round(box.width), height_px: Math.round(box.height) };
        },

        /**
         * The panel opened or closed, moved and sized as a drag of its title
         * and of its corner would: kept within the window.
         */
        _aiChatSetGeometry({ open, minimized, docked, x, y, width, height } = {}) {
            if (open === false) {
                this.closeAiChat();
                return null;
            }
            if (docked !== undefined) {
                if (!this._aiChat) this._aiChatBuild();
                this._aiChatSetDocked(docked);
            }
            if (minimized === true) {
                if (!this._aiChat?.root || this._aiChat.root.hidden) this.openAiChat();
                this.minimizeAiChat();
                return this._aiChatGeometry();
            }
            if (minimized === false) open = true;
            if (open === true || x !== undefined || y !== undefined || width !== undefined || height !== undefined) {
                if (!this._aiChatIsOpen()) this.openAiChat();
            }
            const root = this._aiChat?.root;
            if (!root || root.hidden) return null;
            if (root.classList.contains('is-docked')) {
                // Docked: only the width, from the left edge.
                if (Number.isFinite(width)) this._aiChatSetDockWidth(width, { save: true });
                this._aiChatDockChanged({ force: true });
                return this._aiChatGeometry();
            }
            if (Number.isFinite(width)) root.style.width = `${Math.round(Math.max(280, Math.min(width, innerWidth)))}px`;
            if (Number.isFinite(height)) root.style.height = `${Math.round(Math.max(240, Math.min(height, innerHeight)))}px`;
            if (Number.isFinite(x) || Number.isFinite(y)) {
                const box = root.getBoundingClientRect();
                root.style.left = `${Math.round(Number.isFinite(x) ? x : box.left)}px`;
                root.style.top = `${Math.round(Number.isFinite(y) ? y : box.top)}px`;
                root.style.right = 'auto';
                root.style.bottom = 'auto';
            }
            this._aiChatKeepInside();
            return this._aiChatGeometry();
        },

        /** The panel stays within the window, its title bar always reachable. */
        _aiChatKeepInside() {
            const root = this._aiChat?.root;
            if (!root || root.hidden || root.style.left === '' || root.classList.contains('is-minimized') || root.classList.contains('is-docked')) return;
            const box = root.getBoundingClientRect();
            const left = Math.min(Math.max(0, box.left), Math.max(0, innerWidth - box.width));
            const top = Math.min(Math.max(0, box.top), Math.max(0, innerHeight - 40));
            root.style.left = `${left}px`;
            root.style.top = `${top}px`;
        },

        _aiChatShow(view) {
            const chat = this._aiChat;
            const settings = this._aiChatSettings();
            chat.view = view;
            // The window may have changed size since: a phone has no Shift key to name.
            chat.input.placeholder = this._aiChatPlaceholder();
            chat.setup.hidden = view !== 'setup';
            chat.body.hidden = view !== 'chat';
            const provider = chat.conversation?.provider || settings.provider;
            const model = chat.conversation?.model || settings.models[provider];
            chat.modelLabel.textContent = settings.on ? `${this._aiChatProviderName(provider)} · ${model}` : '';
            if (view === 'setup') {
                chat.providerSelect.value = settings.provider;
                chat.levelSelect.value = PRIVACY_LEVELS.includes(localStore().getItem(PRIVACY_KEY)) ? localStore().getItem(PRIVACY_KEY) : 'results';
                chat.start.textContent = i18n.t(settings.on ? 'aiChatSave' : 'aiChatStart');
                chat.back.hidden = !settings.on;
                chat.root.querySelector('.ai-chat-btn-settings').setAttribute('aria-pressed', 'true');
                // Showing the provider asks for the key's state: the fields
                // are filled once that answers.
                chat.providerSelect.dispatchEvent(new Event('change'));
            } else {
                chat.root.querySelector('.ai-chat-btn-settings').setAttribute('aria-pressed', 'false');
                if (!chat.conversation) {
                    // Floating, it covers part of the plots: where to dock it
                    // (ai.css hides the line docked and on a phone).
                    chat.log.replaceChildren(element('p', 'ai-chat-empty', i18n.t('aiChatEmpty')),
                        element('p', 'ai-chat-empty ai-chat-dock-hint', i18n.t('aiChatDockHint')));
                    chat.total.textContent = '';
                }
            }
        },

        /** A provider's error in words for the panel. */
        _aiChatErrorText(provider, error, base = '') {
            const entry = aiProviderById(provider);
            const name = this._aiChatProviderName(provider);
            const said = String(error?.message || error);
            if (entry?.local && (error?.code === 'network' || error?.code === 'request_refused')) {
                const url = base || this._aiChatSettings().localBase;
                const text = fill('aiChatErrorLocal', { url, error: said });
                const remote = this._aiChatRemoteOrigin();
                return remote && error?.code === 'network' ? `${text} ${fill('aiChatErrorLocalWeb', { origin: remote })}` : text;
            }
            switch (error?.code) {
            case 'bad_key': return fill('aiChatErrorKey', { provider: name });
            case 'no_key': return i18n.t('aiChatNeedKey');
            case 'too_large': return fill('aiChatErrorTooLarge', { provider: name, error: said });
            case 'key_elsewhere': return i18n.t('aiChatKeyElsewhere');
            case 'rate_limited': {
                // A daily allowance used up: waiting a moment is no use, and
                // another model has an allowance of its own.
                if (/per ?day|daily/i.test(said)) {
                    const wait = /retry in (?:(\d+)h)?(?:(\d+)m)?/i.exec(said);
                    const hours = wait && (wait[1] || wait[2]) ? Math.max(1, Math.round(Number(wait[1] || 0) + Number(wait[2] || 0) / 60)) : null;
                    return fill('aiChatErrorRateDaily', { provider: name, wait: hours ? fill('aiChatErrorRateDailyWait', { hours }) : '' });
                }
                const text = fill('aiChatErrorRate', { provider: name });
                const free = { google: 'aiChatErrorRateFree', groq: 'aiChatErrorRateFreeGroq' }[provider];
                return free ? `${text} ${i18n.t(free)}` : text;
            }
            case 'provider_down': return fill('aiChatErrorDown', { provider: name, error: said });
            case 'network': {
                const text = fill('aiChatErrorNetwork', { provider: name, error: said });
                return this._aiChatDesktop() ? text : `${text} ${i18n.t('aiChatErrorNetworkWeb')}`;
            }
            default: return fill('aiChatError', { provider: name, error: said });
            }
        },

        _aiChatLine(className, text) {
            const chat = this._aiChat;
            chat.log.querySelectorAll('.ai-chat-empty').forEach(node => node.remove());
            const line = element('div', `ai-chat-msg ${className}`);
            if (text !== undefined) line.append(className.includes('assistant') ? renderChatText(this._aiChatNamePlots(text)) : element('div', 'ai-chat-text', text));
            chat.log.append(line);
            chat.log.scrollTop = chat.log.scrollHeight;
            return line;
        },

        /**
         * A plot's id in a reply (p_ and seven letters, for the tools), named
         * as the app names it to the user ("plot 2", its place in the
         * layout): a small model writes ids however it is told not to. Only
         * what the panel shows; the conversation keeps the model's text.
         */
        _aiChatNamePlots(text) {
            if (typeof text !== 'string' || !text.includes('p_')) return text;
            const ids = panelIds(this);
            return text.replace(/`?\b(p_[a-z0-9]{7})\b`?/g, (whole, id) => {
                const index = ids.indexOf(id);
                return index < 0 ? whole : fill('aiChatPlotName', { index: index + 1 });
            });
        },

        _aiChatToolLine(call) {
            const line = this._aiChatLine('ai-chat-tool');
            const details = element('details', 'ai-chat-tool-details');
            const summary = element('summary', '', `⚙ ${call.name} …`);
            details.append(summary);
            line.append(details);
            return {
                done: (answer, ms) => {
                    const ok = answer?.ok !== false;
                    line.classList.toggle('failed', !ok);
                    summary.textContent = `⚙ ${call.name} · ${ok ? i18n.t('aiChatToolOk') : fill('aiChatToolFailed', { code: answer?.error?.code || '?' })} · ${ms} ms`;
                    const { images = [], ...rest } = answer || {};
                    details.append(
                        element('div', 'ai-log-label', i18n.t('aiActivityArgs')),
                        element('pre', 'ai-log-json', shown(call.args || {})),
                        element('div', 'ai-log-label', fill('aiActivityReturned', { ms })),
                        element('pre', 'ai-log-json', shown(rest)),
                    );
                    for (const image of images) {
                        if (!image?.data) continue;
                        const picture = element('img', 'ai-log-image');
                        picture.src = `data:${image.mimeType};base64,${image.data}`;
                        picture.alt = call.name;
                        details.append(picture);
                    }
                },
            };
        },

        _aiChatUsageText(provider, model, usage, base = '') {
            const settings = this._aiChatSettings();
            // The service sent no counts: no tokens and no price to say.
            if (usage.unreported) return { text: i18n.t('aiChatUsageUnreported'), cost: null };
            const tokensIn = usage.input + usage.cacheRead + usage.cacheWrite;
            let text = usage.cacheRead
                ? fill('aiChatUsageCached', { input: formatTokens(tokensIn), cached: formatTokens(usage.cacheRead), output: formatTokens(usage.output) })
                : fill('aiChatUsage', { input: formatTokens(tokensIn), output: formatTokens(usage.output) });
            const cost = estimateCost(provider, model, usage, settings.prices, base);
            // On a free key nothing is charged: no price beside the tokens.
            if (cost != null && !this._aiChatFree(provider, settings)) text += ` · ${fill('aiChatCost', { cost: formatCost(cost) })}`;
            return { text, cost };
        },

        _aiChatShowTotal() {
            const chat = this._aiChat;
            const conversation = chat.conversation;
            if (!conversation) return;
            const tokens = conversation.usage.input + conversation.usage.cacheRead + conversation.usage.cacheWrite + conversation.usage.output;
            let text = fill('aiChatTotalNoCost', { tokens: formatTokens(tokens) });
            // Some reply came without its counts: the tokens said are a part, and no cost.
            if (conversation.usageUnreported) text = fill('aiChatTotalPartial', { tokens: formatTokens(tokens) });
            else if (this._aiChatFree(conversation.provider)) text = fill('aiChatTotalFree', { tokens: formatTokens(tokens) });
            else if (conversation.costKnown) text = fill('aiChatTotal', { tokens: formatTokens(tokens), cost: formatCost(conversation.cost) });
            chat.total.textContent = text;
        },

        /** One turn: the user's text, the model's calls run here, its answer. */
        /**
         * Sends the user's text and runs the turn. With `again`, sends the
         * conversation as it stands once more (after a busy provider), with
         * no new text: the history already ends with the last request's.
         */
        async _aiChatSend(text, { again = false } = {}) {
            const chat = this._aiChat;
            const settings = this._aiChatSettings();
            if (!chat.conversation) {
                this._aiChatSeq = (this._aiChatSeq || 0) + 1;
                chat.log.replaceChildren();
                chat.conversation = {
                    id: `chat-${Date.now()}-${this._aiChatSeq}`,
                    provider: settings.provider,
                    model: settings.models[settings.provider],
                    toolSet: this._aiChatToolSet(settings, settings.provider),
                    effort: settings.effort,
                    base: aiProviderById(settings.provider)?.local ? settings.localBase
                        : aiProviderById(settings.provider)?.custom ? settings.customBase : '',
                    history: [],
                    usage: emptyUsage(),
                    used: new Set(),
                    // Tools the model loaded on demand (load_tools).
                    loaded: new Set(),
                    cost: 0,
                    costKnown: true,
                };
            }
            const conversation = chat.conversation;
            const { provider, model } = conversation;
            const client = this._aiChatClientName(provider);
            // A Try again or Continue left from before is stale now; the error a
            // Try again answers goes with it (if it fails again, it says so anew).
            if (again) chat.log.querySelectorAll('.ai-chat-error-retryable').forEach(node => node.remove());
            chat.log.querySelectorAll('.ai-chat-continue').forEach(node => node.remove());
            if (!again) this._aiChatLine('ai-chat-user', text);
            const controller = new AbortController();
            chat.busy = controller;
            chat.root.classList.add('is-busy');
            chat.send.hidden = true;
            chat.stop.hidden = false;
            const working = this._aiChatLine('ai-chat-status', i18n.t('aiChatWorking'));
            const workingText = working.querySelector('.ai-chat-text');
            // How long the turn has run, past a few seconds (a local model on
            // a CPU can take minutes).
            const elapsed = element('span', 'ai-chat-elapsed');
            working.append(elapsed);
            const started = Date.now();
            const clock = setInterval(() => {
                const seconds = Math.floor((Date.now() - started) / 1000);
                elapsed.textContent = seconds >= 3 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
            }, 1000);
            // A streamed reply, shown as it comes until the whole one replaces it.
            let live = null;
            const runner = this._aiRunner();
            const pending = new Map();
            try {
                const outcome = await runChatTurn({
                    adapter: providerAdapter(provider),
                    model,
                    // Asked at each step: a tool loaded on demand is offered from the next.
                    tools: () => this._aiChatTools(conversation.toolSet, conversation.used, conversation.loaded),
                    system: this._aiChatSystem(conversation.toolSet),
                    effort: conversation.effort || settings.effort,
                    history: conversation.history,
                    text: again ? '' : text,
                    send: this._aiChatTransport(provider, conversation.base).send,
                    signal: controller.signal,
                    // The waits before asking a busy provider again (the e2e shortens them).
                    ...(this._aiChatRetryDelays ? { retryDelays: this._aiChatRetryDelays } : {}),
                    runTool: (name, args, signal) => {
                        workingText.textContent = fill('aiChatRunning', { command: name });
                        if (name === LOAD_TOOLS) {
                            conversation.loaded = conversation.loaded || new Set();
                            return loadTools(args, conversation.loaded, toolList().map(tool => tool.name), this._aiChatUnavailable());
                        }
                        return runner.call(name, args, { signal, client, connection: conversation.id });
                    },
                    onEvent: (event) => {
                        // A new conversation started meanwhile: this one is gone from view.
                        if (chat.conversation !== conversation) return;
                        if (event.type === 'progress') {
                            if (event.text) {
                                if (!live) {
                                    live = this._aiChatLine('ai-chat-assistant ai-chat-live', '');
                                    chat.log.append(working);
                                }
                                live.querySelector('.ai-chat-text').textContent = event.text;
                            }
                            if (event.calling) workingText.textContent = fill('aiChatWriting', { command: event.calling });
                            else if (event.thinking && !event.text) workingText.textContent = fill('aiChatThinking', { count: formatTokens(event.thinking) });
                            else workingText.textContent = i18n.t('aiChatWorking');
                        } else if (event.type === 'reply') {
                            live?.remove();
                            live = null;
                            if (event.text) this._aiChatLine('ai-chat-assistant', event.text);
                            const served = event.model || model;
                            const usage = this._aiChatUsageText(provider, served, event.usage, conversation.base);
                            const meta = this._aiChatLine('ai-chat-meta', usage.text);
                            if (served && served !== model) meta.append(element('div', '', fill('aiChatServedBy', { model: served })));
                            addUsage(conversation.usage, event.usage);
                            if (event.usage.unreported) conversation.usageUnreported = true;
                            if (usage.cost == null) conversation.costKnown = false;
                            else conversation.cost += usage.cost;
                            this._aiChatShowTotal();
                            // A local server whose context is smaller than the conversation
                            // drops its start: said once per conversation.
                            const cut = aiProviderById(provider)?.local && !conversation.cutWarned && !event.usage.unreported
                                ? promptLooksCut(event.usage.input + event.usage.cacheRead, event.promptChars)
                                : null;
                            if (cut) {
                                conversation.cutWarned = true;
                                const number = formatTokens;
                                this._aiChatLine('ai-chat-note ai-chat-context-cut', fill('aiChatContextCut', { read: number(cut.read), sent: number(cut.sent) }));
                            }
                            for (const call of event.calls) {
                                conversation.used.add(call.name);
                                pending.set(call, this._aiChatToolLine(call));
                            }
                            chat.log.append(working);
                            workingText.textContent = i18n.t('aiChatWorking');
                        } else if (event.type === 'retry') {
                            // The provider was busy: said while the turn waits to ask again.
                            workingText.textContent = fill(event.code === 'malformed' ? 'aiChatMalformedRetry' : 'aiChatRetrying', {
                                provider: this._aiChatProviderName(provider),
                                seconds: Math.round(event.ms / 1000), attempt: event.attempt, total: event.total,
                            });
                        } else if (event.type === 'tool') {
                            pending.get(event.call)?.done(event.answer, event.ms);
                            workingText.textContent = i18n.t('aiChatWorking');
                            chat.log.append(working);
                        }
                        chat.log.scrollTop = chat.log.scrollHeight;
                    },
                });
                working.remove();
                if (chat.conversation !== conversation) return;
                if (outcome.stop === 'steps') {
                    const line = this._aiChatLine('ai-chat-note', fill('aiChatSteps', { count: MAX_STEPS }));
                    const more = element('button', 'modal-btn modal-btn-cancel ai-chat-continue', i18n.t('aiChatContinue'));
                    more.type = 'button';
                    more.addEventListener('click', () => {
                        more.disabled = true;
                        if (!chat.busy) this._aiChatSend(i18n.t('aiChatContinueText'));
                    });
                    line.append(more);
                } else if (outcome.stop === 'refusal') {
                    this._aiChatLine('ai-chat-note', i18n.t('aiChatRefusal'));
                } else if (outcome.stop === 'length') {
                    this._aiChatLine('ai-chat-note', i18n.t('aiChatLength'));
                } else if (outcome.stop === 'malformed') {
                    this._aiChatLine('ai-chat-note', i18n.t('aiChatMalformed'));
                } else if (outcome.stop === 'empty') {
                    this._aiChatLine('ai-chat-note', i18n.t('aiChatNoAnswer'));
                }
            } catch (error) {
                working.remove();
                if (chat.conversation !== conversation) return;
                if (error?.name === 'AbortError') this._aiChatLine('ai-chat-note', i18n.t('aiChatStopped'));
                else {
                    const line = this._aiChatLine('ai-chat-error', this._aiChatErrorText(provider, error, conversation.base));
                    // Busy, a limit or the network: the conversation is kept, and
                    // the same request can go again without retyping anything.
                    if (['provider_down', 'rate_limited', 'network', 'no_answer'].includes(error?.code)) {
                        const again = element('button', 'modal-btn modal-btn-cancel ai-chat-continue ai-chat-try-again', i18n.t('aiChatTryAgain'));
                        again.type = 'button';
                        again.addEventListener('click', () => {
                            again.disabled = true;
                            if (!chat.busy && chat.conversation === conversation) this._aiChatSend('', { again: true });
                        });
                        line.classList.add('ai-chat-error-retryable');
                        line.append(again);
                    }
                }
            } finally {
                clearInterval(clock);
                live?.remove();
                if (chat.busy === controller) chat.busy = null;
                chat.root.classList.toggle('is-busy', !!chat.busy);
                if (chat.conversation === conversation) this._aiChatPersist();
                chat.send.hidden = false;
                chat.stop.hidden = true;
                if (chat.conversation === conversation && !chat.root.hidden) chat.input.focus();
            }
        },
    });
}
