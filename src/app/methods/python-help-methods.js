// The help of the Python panel: what a name is, how it is called and its
// documentation, asked of the running Python (help_on in
// src/python/python-helpers.js), as the completion is.
//
// Several ways in, so that nobody has to know a shortcut:
//   · the Help button of the panel's bar: the name at the cursor of the
//     editor or of the console, whichever was used last;
//   · a right-click on a name, in the editor or the console: a menu with
//     "Help on np.linspace", and the editing a right-click offers (cut,
//     copy, paste, select all). Off a name, the browser's own menu;
//   · Ctrl+I (Cmd+I), as in Spyder;
//   · `np.linspace?` in the console, as in IPython: the help is written in
//     the console;
//   · and, without asking, the signature of a function while its arguments
//     are typed: `np.linspace(` shows `linspace(start, stop, num=50, …)`
//     over the line, the argument being written in bold.
//
// The help box, the signature and the menu float on the page with the list of
// names (.python-floats, python-panel-methods.js). What is decided from text
// alone — which name, which call, which argument — is in console-helpers.js.

import i18n from '../../i18n/index.js';
import { activeParameter, callAt, helpQuery, helpTarget } from '../../python/console-helpers.js';

const NAME_CHAR = /[\p{L}\p{N}_]/u;
/** The longest summary the signature shows under itself. */
const SUMMARY_LIMIT = 160;

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), i18n.t(key));

const KIND_KEYS = {
    module: 'pythonHelpModule',
    class: 'pythonHelpClass',
    function: 'pythonHelpFunction',
    value: 'pythonHelpValue',
};

/** `np.linalg.norm` → `norm`; `df["speed"].mean` → `mean`. */
const shortName = name => String(name).slice(String(name).lastIndexOf('.') + 1);

/**
 * The first sentence-like line of a documentation, for under the signature:
 * not the signature itself, which a C function's documentation opens with.
 */
function summaryOf(answer) {
    const lines = String(answer?.doc || '').split('\n').map(line => line.trim());
    const short = shortName(answer?.name || '');
    for (const line of lines) {
        if (!line || (short && line.startsWith(`${short}(`))) continue;
        return line.length > SUMMARY_LIMIT ? `${line.slice(0, SUMMARY_LIMIT - 1)}…` : line;
    }
    return '';
}

/**
 * The pieces of a signature, the active parameter apart: `[before, active,
 * after]`, found in the signature's own text — so its `/`, `*` and defaults
 * are written as Python writes them.
 */
export function signaturePieces(signature, params, active) {
    const text = String(signature || '');
    if (!Array.isArray(params) || active < 0 || active >= params.length) return [text, '', ''];
    let at = 0;
    for (let index = 0; index < params.length; index++) {
        const found = text.indexOf(params[index].text, at);
        if (found < 0) return [text, '', ''];
        if (index === active) {
            const end = found + params[index].text.length;
            return [text.slice(0, found), text.slice(found, end), text.slice(end)];
        }
        at = found + params[index].text.length;
    }
    return [text, '', ''];
}

export function installPythonHelpMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /** The box, the signature and the menu: made the first time, on the page. */
        _pythonHelpNodes() {
            const panel = this._pythonPanel;
            if (panel.help) return panel.help;
            const box = element('div', 'python-help');
            box.setAttribute('role', 'dialog');
            box.hidden = true;
            const head = element('div', 'python-help-head');
            const name = element('span', 'python-help-name');
            const kind = element('span', 'python-help-kind');
            const close = element('button', 'python-help-close', '✕');
            close.type = 'button';
            head.append(name, kind, close);
            const signature = element('pre', 'python-help-signature');
            const value = element('pre', 'python-help-value');
            const note = element('p', 'python-help-note');
            const doc = element('pre', 'python-help-doc');
            box.append(head, signature, value, note, doc);

            const hint = element('div', 'python-signature');
            hint.setAttribute('role', 'tooltip');
            hint.hidden = true;

            const menu = element('div', 'python-menu');
            menu.setAttribute('role', 'menu');
            menu.hidden = true;

            panel.floats.append(box, hint, menu);
            close.addEventListener('click', () => this._pythonHideHelp({ focus: true }));
            menu.addEventListener('mousedown', event => event.preventDefault());
            menu.addEventListener('click', event => {
                const item = event.target.closest?.('button[data-menu]');
                if (!item || item.disabled) return;
                this._pythonMenuAct(item.dataset.menu);
            });
            menu.addEventListener('keydown', event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const items = [...menu.querySelectorAll('button:not([disabled])')];
                const at = items.indexOf(document.activeElement);
                items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
            });
            document.addEventListener('pointerdown', event => {
                if (!box.hidden && !box.contains(event.target) && !panel.buttons.help?.contains(event.target)) this._pythonHideHelp();
                if (!menu.hidden && !menu.contains(event.target)) this._pythonHideMenu();
            });
            globalThis.addEventListener?.('resize', () => this._pythonHideHelpFloats());
            panel.help = { box, name, kind, close, signature, value, note, doc, hint, menu, seq: 0, hintSeq: 0, state: null, menuFor: null };
            return panel.help;
        },

        /** Closes all of it: the panel closes, is put away, a run starts. */
        _pythonHideHelpFloats() {
            if (!this._pythonPanel?.help) return;
            this._pythonHideHelp();
            this._pythonHideSignature();
            this._pythonHideMenu();
        },

        // ─── The help box ─────────────────────────────────────────────────

        /**
         * The help on the name at `position` of `textarea` (its caret when not
         * given), in the box, under that point — or under `anchor`, the place
         * of a right-click.
         */
        async _pythonShowHelp(textarea, { position, anchor } = {}) {
            const panel = this._pythonPanel;
            const help = this._pythonHelpNodes();
            const at = position ?? textarea.selectionStart;
            const target = helpTarget(textarea.value, at);
            const seq = ++help.seq;
            help.area = textarea;
            const point = anchor || this._pythonCaretPoint(textarea);
            this._pythonHideMenu();
            if (!target) {
                this._pythonRenderHelp({ message: i18n.t('pythonHelpNoName') }, point);
                return;
            }
            const answer = await this._pythonEngine().help(target.token);
            if (seq !== help.seq || !panel.open) return;
            if (!answer?.ok) {
                const message = answer?.reason === 'off' ? i18n.t('pythonHelpOff')
                    : answer?.reason === 'busy' ? i18n.t('pythonHelpBusy')
                        : fill('pythonHelpUnknown', { name: target.token });
                this._pythonRenderHelp({ message, name: target.token }, point);
                return;
            }
            this._pythonRenderHelp({ answer }, point);
        },

        _pythonRenderHelp({ answer = null, message = '', name = '' }, point) {
            const help = this._pythonHelpNodes();
            const title = answer?.name || name;
            help.name.textContent = title;
            help.name.hidden = !title;
            let kind = '';
            if (answer) {
                kind = i18n.t(KIND_KEYS[answer.kind] || 'pythonHelpValue');
                if (answer.kind === 'value') kind = [answer.type, answer.size].filter(Boolean).join(' · ');
            }
            help.kind.textContent = kind;
            help.kind.hidden = !kind;
            const signature = answer?.signature ? `${shortName(answer.name)}${answer.signature}` : '';
            help.signature.textContent = signature;
            help.signature.hidden = !signature;
            help.value.textContent = answer?.kind === 'value' && answer.value ? answer.value : '';
            help.value.hidden = !help.value.textContent;
            const note = message || (answer?.kind === 'value' && answer.doc ? fill('pythonHelpTypeDoc', { type: answer.type }) : '');
            help.note.textContent = note;
            help.note.hidden = !note;
            const doc = answer ? (answer.doc || i18n.t('pythonHelpNoDoc')) : '';
            help.doc.textContent = doc;
            help.doc.hidden = !doc;
            help.doc.classList.toggle('is-empty', !!answer && !answer.doc);
            help.box.setAttribute('aria-label', title ? fill('pythonHelpOn', { name: title }) : i18n.t('pythonHelp'));
            help.close.title = i18n.t('pythonHelpClose');
            help.close.setAttribute('aria-label', i18n.t('pythonHelpClose'));
            help.box.hidden = false;
            help.box.scrollTop = 0;
            this._pythonPlaceHelp(point);
        },

        /**
         * Under the line it is about when it fits there; otherwise over the
         * plots, its bottom on the panel's top edge — so it covers neither
         * the panel's bar (its Help button) nor the code it is about.
         */
        _pythonPlaceHelp(point) {
            const panel = this._pythonPanel;
            const box = panel.help.box;
            box.style.maxHeight = '';
            let height = box.getBoundingClientRect().height;
            if (point.bottom + height + 6 <= globalThis.innerHeight) {
                this._pythonPlaceFloat(box, point);
                return;
            }
            const dockTop = panel.root.getBoundingClientRect().top;
            if (dockTop - 8 < 160) {
                this._pythonPlaceFloat(box, point, { above: true });
                return;
            }
            if (height > dockTop - 8) {
                box.style.maxHeight = `${Math.floor(dockTop - 8)}px`;
                height = box.getBoundingClientRect().height;
            }
            const left = Math.max(4, Math.min(point.x, globalThis.innerWidth - box.getBoundingClientRect().width - 4));
            box.style.left = `${Math.round(left)}px`;
            box.style.top = `${Math.round(dockTop - 4 - height)}px`;
        },

        _pythonHideHelp({ focus = false } = {}) {
            const help = this._pythonPanel?.help;
            if (!help || help.box.hidden) return;
            help.seq++;
            help.box.hidden = true;
            if (focus) help.area?.focus();
        },

        /** A floating box under a point, or over it when there is no room below. */
        _pythonPlaceFloat(node, point, { above = false } = {}) {
            const box = node.getBoundingClientRect();
            const left = Math.max(4, Math.min(point.x, globalThis.innerWidth - box.width - 4));
            const roomBelow = point.bottom + box.height + 6 <= globalThis.innerHeight;
            const roomAbove = point.top - box.height - 6 >= 0;
            const goesAbove = above ? roomAbove || !roomBelow : !roomBelow && (roomAbove || point.top > globalThis.innerHeight - point.bottom);
            const top = goesAbove ? Math.max(4, point.top - box.height - 2) : Math.min(point.bottom + 2, Math.max(4, globalThis.innerHeight - box.height - 4));
            node.style.left = `${Math.round(left)}px`;
            node.style.top = `${Math.round(top)}px`;
        },

        /** The Help button: the name at the cursor of the editor or the console, whichever was used last. */
        _pythonHelpButton() {
            const panel = this._pythonPanel;
            const help = this._pythonHelpNodes();
            if (!help.box.hidden) {
                this._pythonHideHelp({ focus: true });
                return;
            }
            let area = panel.lastArea === panel.input || panel.editorHidden ? panel.input : panel.code;
            if (area === panel.code && panel.editorHidden) area = panel.input;
            this._pythonShowHelp(area);
        },

        // ─── `name?` in the console ───────────────────────────────────────

        /** True when the console's line asked for help (`np.linspace?`); the help is written in the console. */
        _pythonConsoleHelp(code) {
            const name = helpQuery(code);
            if (!name) return false;
            this._pythonEngine().help(name).then(answer => {
                if (!answer?.ok) {
                    const message = answer?.reason === 'off' ? i18n.t('pythonHelpOff')
                        : answer?.reason === 'busy' ? i18n.t('pythonHelpBusy')
                            : fill('pythonHelpUnknown', { name });
                    this._pythonAppend('info', `${message}\n`, { force: true });
                    return;
                }
                const lines = [];
                const kind = answer.kind === 'value' ? [answer.type, answer.size].filter(Boolean).join(' · ') : i18n.t(KIND_KEYS[answer.kind] || 'pythonHelpValue');
                lines.push(`${answer.name} — ${kind}`);
                if (answer.signature) lines.push(`${shortName(answer.name)}${answer.signature}`);
                if (answer.kind === 'value' && answer.value) lines.push(answer.value);
                lines.push('');
                if (answer.kind === 'value' && answer.doc) lines.push(fill('pythonHelpTypeDoc', { type: answer.type }), '');
                lines.push(answer.doc || i18n.t('pythonHelpNoDoc'));
                this._pythonAppend('help', `${lines.join('\n').replace(/\n+$/, '')}\n`, { force: true });
            });
            return true;
        },

        // ─── The signature, while the arguments are typed ─────────────────

        /**
         * After an input in the editor or the console: an opening parenthesis
         * typed after a name asks for the signature; a signature shown
         * follows the caret (the argument in bold; another call, another
         * signature; out of the call, gone).
         */
        _pythonHelpAfterInput(textarea, event) {
            const help = this._pythonPanel?.help;
            // What is typed under the help box is the user moving on.
            if (help && !help.box.hidden && help.area === textarea) this._pythonHideHelp();
            this._pythonSignatureAfterInput(textarea, event);
        },

        _pythonSignatureAfterInput(textarea, event) {
            const help = this._pythonPanel?.help;
            const typedOpen = event?.inputType === 'insertText' && event.data === '(';
            if (!typedOpen && !(help?.state && help.state.area === textarea)) return;
            this._pythonUpdateSignature(textarea, { ask: typedOpen });
        },

        /** The caret moved without typing (arrows, a click): a signature shown follows it. */
        _pythonSignatureFollowCaret(textarea) {
            const state = this._pythonPanel?.help?.state;
            if (state && state.area === textarea) this._pythonUpdateSignature(textarea, { ask: false });
        },

        async _pythonUpdateSignature(textarea, { ask = false } = {}) {
            const help = this._pythonHelpNodes();
            if (textarea.selectionStart !== textarea.selectionEnd) {
                this._pythonHideSignature();
                return;
            }
            const call = callAt(textarea.value, textarea.selectionStart);
            if (!call) {
                this._pythonHideSignature();
                return;
            }
            const state = help.state;
            if (state && state.area === textarea && state.callee === call.callee && state.answer) {
                this._pythonRenderSignature(call);
                return;
            }
            if (!ask && !state) return;
            const seq = ++help.hintSeq;
            const answer = await this._pythonEngine().help(call.callee, { timeoutMs: 1500 });
            if (seq !== help.hintSeq) return;
            const now = callAt(textarea.value, textarea.selectionStart);
            if (!now || now.callee !== call.callee || document.activeElement !== textarea) return;
            if (!answer?.ok || !answer.signature) {
                this._pythonHideSignature();
                return;
            }
            help.state = { area: textarea, callee: call.callee, answer };
            this._pythonRenderSignature(now);
        },

        _pythonRenderSignature(call) {
            const help = this._pythonPanel.help;
            const { answer, area } = help.state;
            const active = activeParameter(answer.params, call.index, call.keyword);
            const [before, current, after] = signaturePieces(answer.signature, answer.params, active);
            const line = element('div', 'python-signature-line');
            line.append(element('span', 'python-signature-name', shortName(answer.name)), before);
            if (current) line.append(element('b', 'python-signature-active', current), after);
            const nodes = [line];
            const summary = summaryOf(answer);
            if (summary) nodes.push(element('div', 'python-signature-summary', summary));
            help.hint.replaceChildren(...nodes);
            help.hint.hidden = false;
            // Over the line being written, where the list of names (under
            // it) does not go.
            // From where the function's name starts, when it is on the line.
            const caret = this._pythonCaretPoint(area);
            const caretLine = area.value.lastIndexOf('\n', area.selectionStart - 1) + 1;
            const x = call.from >= caretLine ? caret.x - (area.selectionStart - call.from) * (this._pythonPanel.charWidth || 7.8) : caret.x;
            this._pythonPlaceFloat(help.hint, { ...caret, x }, { above: true });
        },

        _pythonHideSignature() {
            const help = this._pythonPanel?.help;
            if (!help) return;
            help.hintSeq++;
            help.state = null;
            help.hint.hidden = true;
        },

        // ─── The right-click menu ─────────────────────────────────────────

        /** Where in `textarea`'s text a point of the screen is; null past the end of a line. */
        _pythonOffsetAt(textarea, x, y) {
            const style = getComputedStyle(textarea);
            const lineHeight = parseFloat(style.lineHeight) || 18;
            const charWidth = this._pythonCharWidth(style);
            const rect = textarea.getBoundingClientRect();
            const line = Math.floor((y - rect.top - parseFloat(style.paddingTop) + textarea.scrollTop) / lineHeight);
            const column = Math.floor((x - rect.left - parseFloat(style.paddingLeft) + textarea.scrollLeft) / charWidth);
            const lines = textarea.value.split('\n');
            if (line < 0 || line >= lines.length || column < 0 || column >= lines[line].length) return null;
            let offset = column;
            for (let index = 0; index < line; index++) offset += lines[index].length + 1;
            return offset;
        },

        /**
         * A right-click on a name: the panel's menu, with the help on that
         * name first. Anywhere else, the browser's own menu.
         */
        _pythonContextMenu(textarea, event) {
            const offset = this._pythonOffsetAt(textarea, event.clientX, event.clientY);
            if (offset === null || !NAME_CHAR.test(textarea.value[offset] || '')) return;
            const target = helpTarget(textarea.value, offset);
            if (!target) return;
            event.preventDefault();
            this._pythonHideCompletion?.();
            this._pythonHideSignature();
            const help = this._pythonHelpNodes();
            const selected = textarea.selectionStart !== textarea.selectionEnd;
            const item = (act, key, { disabled = false, values } = {}) => {
                const node = element('button', `python-menu-item python-menu-${act}`, values ? fill(key, values) : i18n.t(key));
                node.type = 'button';
                node.dataset.menu = act;
                node.setAttribute('role', 'menuitem');
                node.disabled = disabled;
                return node;
            };
            help.menu.replaceChildren(
                item('help', 'pythonHelpOn', { values: { name: target.token } }),
                element('div', 'python-menu-sep'),
                item('cut', 'pythonMenuCut', { disabled: !selected }),
                item('copy', 'pythonMenuCopy', { disabled: !selected }),
                item('paste', 'pythonMenuPaste', { disabled: !navigator.clipboard?.readText }),
                item('select-all', 'pythonMenuSelectAll'),
            );
            help.menuFor = { area: textarea, offset, anchor: { x: event.clientX, top: event.clientY, bottom: event.clientY } };
            help.menu.hidden = false;
            this._pythonPlaceFloat(help.menu, help.menuFor.anchor);
            help.menu.querySelector('button')?.focus({ preventScroll: true });
        },

        _pythonHideMenu({ focus = false } = {}) {
            const help = this._pythonPanel?.help;
            if (!help || help.menu.hidden) return;
            help.menu.hidden = true;
            if (focus) help.menuFor?.area.focus();
        },

        async _pythonMenuAct(act) {
            const help = this._pythonPanel.help;
            const { area, offset, anchor } = help.menuFor || {};
            this._pythonHideMenu();
            if (!area) return;
            area.focus();
            if (act === 'help') {
                this._pythonShowHelp(area, { position: offset, anchor });
            } else if (act === 'cut' || act === 'copy') {
                document.execCommand(act);
            } else if (act === 'paste') {
                try {
                    const text = await navigator.clipboard.readText();
                    if (text) document.execCommand('insertText', false, text);
                } catch { /* the browser said no: nothing is pasted */ }
            } else if (act === 'select-all') {
                area.select();
            }
        },

        // ─── Keys ─────────────────────────────────────────────────────────

        /**
         * The keys of the help, in the editor and the console: Ctrl+I asks;
         * Escape closes what is open (the help, the signature) before the key
         * does anything else. True when it took the key.
         */
        _pythonHelpKey(event, textarea) {
            const mod = event.ctrlKey || event.metaKey;
            if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'i') {
                event.preventDefault();
                this._pythonShowHelp(textarea);
                return true;
            }
            if (event.key === 'Escape' && !mod) {
                const help = this._pythonPanel.help;
                if (help && !help.box.hidden) {
                    event.preventDefault();
                    this._pythonHideHelp();
                    return true;
                }
                if (help && !help.hint.hidden) {
                    event.preventDefault();
                    this._pythonHideSignature();
                    return true;
                }
            }
            return false;
        },
    });
}
