// The Python panel: a dock under the plots with a script editor, a console
// and the list of variables (docs/python-scripting-engine.md).
//
//   the Python logo of the top bar, or ☰ → Python     opens and closes it (togglePythonPanel)
//
// It talks to the app's one Python (src/python/python-engine.js, through
// _pythonEngine): every run of the editor and every line of the console go to
// the same namespace. Opening the panel starts Python; closing it does not
// stop it, so the variables are there when it is opened again.
//
// What decides anything from text alone — is this input complete, where does
// the name under the caret start, which lines does "run the line" mean — is in
// src/python/console-helpers.js, checked without a page. This file is the DOM.
//
// The editor is a row of tabs, one per script open, over a gutter of line
// numbers and the script of the tab shown: a plain <textarea> per tab, so each
// keeps its text, its caret and its undo ("The editor's tabs", below). Every
// edit the panel makes (Tab, the indentation of a new line, a completion)
// goes through the browser's own "insert text", so Ctrl+Z undoes it like
// typing.
//
// The colours of the code are a layer of <span>s drawn over each textarea
// (src/python/python-highlight.js says what to colour), with the textarea's
// own text made transparent: the caret, the selection and the typing stay the
// browser's. The layer holds only the lines in view.
import { canUseWorkers } from '../../core/worker-pool.js';
import i18n from '../../i18n/index.js';
import {
    InputHistory,
    backspaceEdit,
    commentEdit,
    copyLinesEdit,
    commonPrefix,
    completionLabel,
    completionTarget,
    dotOpensCompletion,
    enterEdit,
    inputIsComplete,
    moveLinesEdit,
    narrowCompletion,
    outputBudget,
    pieceOfScript,
    pipCommand,
    runTarget,
    scriptSections,
    sectionAt,
    tabEdit,
} from '../../python/console-helpers.js';
import {
    PYTHON_NOT_IN_BUILD,
    PYTHON_NO_WORKERS,
    PYTHON_START_FAILED,
    PYTHON_STOPPED,
    PYTHON_WORKER_LOST,
} from '../../python/python-engine.js';
import { PYTHON_VARIABLE_DRAG_TYPE, pythonVariableExpression } from '../../python/python-drag.js';
import { colourSegments, echoSegments, lineWindow, tokenizePython } from '../../python/python-highlight.js';
import { PYODIDE_PACKAGES, PYODIDE_TOOLS, PYODIDE_REMOTE_HOST, PYPI_FILES_HOST, PYPI_HOST, normalisedPackage, packageOfModule } from '../../python/pyodide-assets.js';
import Modal from '../../ui/modal.js';
import { pythonLogo } from '../../ui/python-logo.js';
import { bindToolbarScroll } from '../../ui/toolbar-scroll.js';
import { readLocal, removeLocal, writeLocal } from '../demo-mode.js';
import { pythonDraggable, pythonPlottable } from './python-plot-methods.js';

/** What a drag from the list of variables carries (src/app/methods/tree-methods.js). */
const SIGNALS_DRAG_TYPE = 'application/x-openmodelica-variables';

const HEIGHT_KEY = 'omv.python.height';
const COLUMNS_KEY = 'omv.python.columns';
// The scripts open in the editor's tabs (_pythonKeepTabs). The one script
// of the editor before it had tabs was kept under DRAFT_KEY: read once, as
// the first tab, and then dropped.
const TABS_KEY = 'omv.python.tabs';
const DRAFT_KEY = 'omv.python.draft';
const HISTORY_KEY = 'omv.python.history';
const EDITOR_KEY = 'omv.python.editor';
// The console under the list of variables ('stacked'), or the three side by
// side; and, stacked, the editor's share of the width and the list's share of
// the height.
const LAYOUT_KEY = 'omv.python.layout';
const STACK_KEY = 'omv.python.stack';
const DEFAULT_STACK = [0.55, 0.4];
const MIN_ROW = 70;
// Set once the user has read what `pip install` downloads, and from where.
const PIP_OK_KEY = 'omv.python.pip.ok';
// The size of the panel's code text (editor, console, variables, completion,
// help): the steps A− and A+ go through, in px, 13 being 100%. Only these
// texts change size: the toolbar and the rest of the app stay as they are.
const TEXT_SIZE_KEY = 'omv.python.textSize';
const TEXT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24];
const TEXT_SIZE_DEFAULT = 13;
const PIP_LOADER_NOISE = /^(?:Loaded [^\n]*|[^\n]* already loaded from [^\n]*|No new packages to load)\n?$/;

const MIN_HEIGHT = 150;
/** What stays of the plots above a dock dragged all the way up. */
const MIN_ABOVE = 70;
const MIN_COLUMN = 130;
const DEFAULT_COLUMNS = [0.42, 0.36, 0.22];
/** Characters one run may print before the rest is dropped (and said so). */
const OUTPUT_LIMIT = 300_000;
/** Entries the console keeps; the oldest go first. */
const MAX_ENTRIES = 600;
/** A script longer than this is not kept between visits (its tab is, empty). */
const MAX_DRAFT = 400_000;
const DEFAULT_SCRIPT_NAME = 'script.py';
/** How a figure is saved: the image the console shows, or drawn again by Python. */
const FIGURE_FORMATS = [
    { format: 'png', label: 'pythonFigurePng', type: 'image/png' },
    { format: 'svg', label: 'pythonFigureSvg', type: 'image/svg+xml' },
    { format: 'pdf', label: 'pythonFigurePdf', type: 'application/pdf' },
];

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * The icons the panel draws itself, where no character says it: one 16 × 16
 * drawing each, in the colour of the text around it.
 */
const ICONS = {
    // Lines of text, crossed out: the console emptied.
    clear: ['M2 4h6.5', 'M2 8h12', 'M2 12h12', 'M11 2.2l3.6 3.6', 'M14.6 2.2L11 5.8'],
    // The line a window is put away to.
    minimise: ['M3 12.5h10'],
    // The panel back over its line.
    expand: ['M3 12.5h10', 'M4.5 8L8 4.5 11.5 8'],
    // The editor at the left, the list over the console at the right.
    stack: ['M2 3h12v10H2z', 'M8.5 3v10', 'M8.5 7.5H14'],
    // A run between two rules: the section the cursor is in.
    section: ['M2 2.5h12', 'M2 13.5h12', 'M6 5.2v5.6L10.6 8z'],
    // "i" in a circle: what this Python includes.
    info: ['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8z', 'M8 7.3v3.9', 'M8 4.9v.2'],
};

function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('python-icon');
    for (const d of ICONS[name]) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        svg.append(path);
    }
    return svg;
}

/** Applies an edit of console-helpers.js so that the browser's undo knows it. */
function applyEdit(textarea, edit) {
    if (!edit) return;
    textarea.focus();
    textarea.setSelectionRange(edit.from, edit.to);
    let done = false;
    try {
        done = edit.insert === ''
            ? (edit.from === edit.to || document.execCommand('delete'))
            : document.execCommand('insertText', false, edit.insert);
    } catch { /* below */ }
    if (!done) {
        textarea.setRangeText(edit.insert, edit.from, edit.to, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    textarea.setSelectionRange(edit.start, edit.end);
}

/** Text nodes and coloured <span>s for the pieces of python-highlight.js. */
function colouredNodes(pieces) {
    const fragment = document.createDocumentFragment();
    for (const [kind, text] of pieces) {
        if (!kind) fragment.append(text);
        else fragment.append(element('span', `py-${kind}`, text));
    }
    return fragment;
}

function replaceAll(textarea, text) {
    applyEdit(textarea, { from: 0, to: textarea.value.length, insert: text, start: 0, end: 0 });
    if (textarea.value !== text) {
        // An empty replacement, or a browser without insertText.
        textarea.value = text;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
}

const fill = (key, values = {}) => Object.entries(values)
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), i18n.t(key));

export function installPythonPanelMethods(ViewerApp) {
    Object.assign(ViewerApp.prototype, {
        /**
         * Whether this page offers Python: it needs a worker (the portable
         * page opened from a file has none for it) and room for a dock (a
         * phone's screen has none; the phone layout chosen on a larger
         * window has, and offers it in More).
         */
        _pythonIsOffered() {
            if (!canUseWorkers('python')) return false;
            return !this._compactIsActive?.() || !!this._compactHasDesktopRoom?.();
        },

        /** Whether leaving the page now would lose something of Python's. */
        _pythonIsBusy() {
            return (!!this._python && this._python.state !== 'off') || !!this._pythonPanel?.open;
        },

        togglePythonPanel() {
            if (this._pythonPanel?.open) this.closePythonPanel();
            else this.openPythonPanel();
        },

        openPythonPanel() {
            if (!this._pythonIsOffered()) return;
            const panel = this._pythonEnsurePanel();
            if (!panel.open) {
                panel.open = true;
                // Asked for again, it is shown whole.
                panel.minimised = false;
                panel.root.hidden = false;
                this._pythonApplyLayout();
                this._pythonUpdateGutter();
                this._pythonSyncTopbar();
                this._syncStartScreen?.();
            }
            (panel.editorHidden ? panel.input : panel.code).focus();
            // The user asked for Python: it starts now, so the first run does
            // not wait for it. A start that fails says why in the console.
            this._pythonStart();
        },

        closePythonPanel() {
            const panel = this._pythonPanel;
            if (!panel?.open) return;
            this._pythonHideCompletion();
            this._pythonHideInfo();
            this._pythonHideFigureMenu();
            this._pythonHideHelpFloats();
            panel.open = false;
            panel.root.hidden = true;
            this._pythonApplyLayout();
            this._pythonSyncTopbar();
            this._syncStartScreen?.();
        },

        /**
         * The Python button of the top bar: there where Python is offered,
         * pressed while the panel is open.
         */
        _pythonSyncTopbar() {
            const button = document.getElementById('python-btn');
            if (!button) return;
            const glyph = button.querySelector('.icon');
            if (glyph && !glyph.firstChild) glyph.append(pythonLogo());
            button.hidden = !this._pythonIsOffered();
            button.setAttribute('aria-pressed', String(!!this._pythonPanel?.open));
        },

        // ─── Building ─────────────────────────────────────────────────────

        _pythonEnsurePanel() {
            if (this._pythonPanel) return this._pythonPanel;
            const host = document.querySelector('.content-area');
            const root = element('section', 'python-dock');
            root.id = 'python-dock';
            root.hidden = true;

            const resizer = element('div', 'python-dock-resizer');
            resizer.setAttribute('role', 'separator');
            resizer.setAttribute('aria-orientation', 'horizontal');
            resizer.tabIndex = 0;

            // Toolbar. `key` is the tooltip; `label`, when there is one, the
            // text beside the icon.
            const toolbar = element('div', 'python-toolbar');
            const buttons = {};
            const button = (name, sign, key, label = '') => {
                const node = element('button', `python-btn python-btn-${name}`);
                node.type = 'button';
                node.dataset.act = name;
                node.dataset.tip = key;
                // `sign` is a character, or the name of a drawing of ICONS.
                const glyph = element('span', 'python-btn-icon');
                glyph.append(ICONS[sign] ? icon(sign) : sign);
                node.append(glyph);
                if (label) {
                    const text = element('span', 'python-btn-label');
                    text.dataset.text = label;
                    node.append(text);
                }
                buttons[name] = node;
                return node;
            };
            const title = element('span', 'python-title');
            title.append(pythonLogo('python-title-icon'), element('span', '', 'Python'));
            // The state of Python: a light that turns while Python works
            // (it starts, it runs, signals go in), and the words for it. A
            // click says what this Python includes: the "i" at the end.
            const status = element('button', 'python-status');
            status.type = 'button';
            status.setAttribute('aria-haspopup', 'dialog');
            status.setAttribute('aria-expanded', 'false');
            const statusLight = element('span', 'python-status-light');
            statusLight.setAttribute('aria-hidden', 'true');
            const statusText = element('span', 'python-status-text');
            statusText.setAttribute('aria-live', 'polite');
            const statusInfo = element('span', 'python-status-info');
            statusInfo.append(icon('info'));
            status.append(statusLight, statusText, statusInfo);
            toolbar.append(
                title,
                button('run', '▶', 'pythonRunTooltip', 'pythonRun'),
                button('run-section', 'section', 'pythonRunSectionTooltip', 'pythonRunSection'),
                button('run-selection', '▷', 'pythonRunSelectionTooltip', 'pythonRunSelection'),
                button('stop', '■', 'pythonStopTooltip', 'pythonStop'),
                button('restart', '↻', 'pythonRestartTooltip', 'pythonRestart'),
                element('span', 'python-toolbar-sep'),
                button('load', '📥', 'pythonLoadTooltip', 'pythonLoad'),
                element('span', 'python-toolbar-sep'),
                button('open', '📂', 'pythonOpenTooltip'),
                button('save', '💾', 'pythonSaveTooltip'),
                button('clear', 'clear', 'pythonClearTooltip'),
                button('help', '?', 'pythonHelpTooltip', 'pythonHelp'),
                status,
                button('editor', '◧', 'pythonHideEditorTooltip'),
                button('layout', 'stack', 'pythonStackTooltip'),
                button('minimise', 'minimise', 'pythonMinimiseTooltip'),
                button('maximise', '⤢', 'pythonMaximiseTooltip'),
                button('close', '✕', 'pythonCloseTooltip'),
            );

            // Editor: a row of tabs, one per script open, over the gutter
            // and the script of the tab chosen. Each script is a textarea of
            // its own (_pythonCreateTab): its text, its caret and its undo
            // stay its own while another is shown.
            const editorPane = element('div', 'python-pane python-editor-pane');
            const tabBar = element('div', 'python-tabs');
            const tabList = element('div', 'python-tabs-scroll');
            tabList.setAttribute('role', 'tablist');
            const tabAdd = element('button', 'python-tab-add', '+');
            tabAdd.type = 'button';
            tabAdd.dataset.tip = 'pythonTabNewTooltip';
            // The size of the text: A−, the size now (a click is 100%), A+.
            const textSize = element('div', 'python-text-size');
            textSize.setAttribute('role', 'group');
            textSize.dataset.tip = 'pythonTextSizeLabel';
            const sizeButton = (act, label, tip) => {
                const node = element('button', `python-text-size-btn python-text-${act}`);
                node.type = 'button';
                node.dataset.textSize = act;
                node.dataset.tip = tip;
                node.append(label);
                return node;
            };
            const textSmaller = sizeButton('smaller', 'A−', 'pythonTextSmallerTooltip');
            const textReset = sizeButton('reset', '100%', 'pythonTextResetTooltip');
            const textLarger = sizeButton('larger', 'A+', 'pythonTextLargerTooltip');
            textSize.append(textSmaller, textReset, textLarger);
            tabBar.append(tabList, tabAdd, textSize);
            const editor = element('div', 'python-editor');
            const gutter = element('div', 'python-gutter');
            gutter.setAttribute('aria-hidden', 'true');
            editor.append(gutter);
            editorPane.append(tabBar, editor);

            // Console.
            const consolePane = element('div', 'python-pane python-console-pane');
            const output = element('div', 'python-console-out');
            output.setAttribute('role', 'log');
            output.tabIndex = 0;
            const inputRow = element('div', 'python-console-in');
            const prompt = element('span', 'python-prompt', '>>>');
            prompt.setAttribute('aria-hidden', 'true');
            const input = element('textarea', 'python-input');
            input.rows = 1;
            input.spellcheck = false;
            input.wrap = 'off';
            input.autocapitalize = 'off';
            input.autocomplete = 'off';
            input.setAttribute('autocorrect', 'off');
            const inputWrap = element('div', 'python-input-wrap');
            inputWrap.append(input);
            inputRow.append(prompt, inputWrap);
            consolePane.append(output, inputRow);

            // Variables.
            const varsPane = element('div', 'python-pane python-vars-pane');
            const varsHead = element('div', 'python-vars-head');
            const varsTitle = element('span', 'python-vars-title');
            varsTitle.dataset.text = 'pythonVariables';
            // The plots drawn from Python's variables take their values again.
            const refreshButton = element('button', 'python-vars-refresh');
            refreshButton.type = 'button';
            refreshButton.dataset.tip = 'pythonRefreshTooltip';
            refreshButton.hidden = true;
            const refreshLabel = element('span');
            refreshLabel.dataset.text = 'pythonRefresh';
            refreshButton.append(element('span', 'python-btn-icon', '⟳'), refreshLabel);
            // The user's variables deleted; Python stays as it is.
            const clearVarsButton = element('button', 'python-vars-clear');
            clearVarsButton.type = 'button';
            clearVarsButton.dataset.tip = 'pythonClearVarsTooltip';
            const clearVarsLabel = element('span');
            clearVarsLabel.dataset.text = 'pythonClearVars';
            clearVarsButton.append(element('span', 'python-btn-icon', '🧹'), clearVarsLabel);
            varsHead.append(varsTitle, refreshButton, clearVarsButton);
            // Said when a file the signals were loaded from changed since.
            const staleNotice = element('div', 'python-stale');
            staleNotice.hidden = true;
            staleNotice.setAttribute('role', 'status');
            const staleText = element('span', 'python-stale-text');
            staleText.dataset.text = 'pythonStaleNotice';
            const staleButton = element('button', 'python-stale-reload');
            staleButton.type = 'button';
            staleButton.dataset.text = 'pythonStaleReload';
            staleNotice.append(staleText, staleButton);
            const varsScroll = element('div', 'python-vars-scroll');
            const table = element('table', 'python-vars-table');
            const thead = element('thead');
            const headRow = element('tr');
            const headCells = ['pythonVarName', 'pythonVarType', 'pythonVarSize', 'pythonVarValue'].map(key => {
                const cell = element('th');
                cell.dataset.text = key;
                return cell;
            });
            headRow.append(...headCells);
            thead.append(headRow);
            const tbody = element('tbody');
            table.append(thead, tbody);
            const varsEmpty = element('div', 'python-vars-empty');
            varsScroll.append(table, varsEmpty);
            // Said while there is a variable to draw: its row carries the
            // same handle.
            const dragHint = element('div', 'python-vars-hint');
            dragHint.hidden = true;
            const dragHintText = element('span');
            dragHintText.dataset.text = 'pythonVarsDragHint';
            // Drawn by the style sheet: it is not part of what the row says.
            const dragHintGrip = element('span', 'python-var-grip');
            dragHintGrip.setAttribute('aria-hidden', 'true');
            dragHint.append(dragHintGrip, dragHintText);
            varsPane.append(varsHead, staleNotice, dragHint, varsScroll);

            const splitters = [0, 1].map(index => {
                const node = element('div', 'python-col-splitter');
                node.dataset.split = String(index);
                node.setAttribute('role', 'separator');
                node.setAttribute('aria-orientation', 'vertical');
                return node;
            });

            const body = element('div', 'python-body');
            body.append(editorPane, splitters[0], consolePane, splitters[1], varsPane);

            const completion = element('div', 'python-complete');
            completion.setAttribute('role', 'listbox');
            completion.hidden = true;

            // What this Python includes, shown under its state.
            const info = element('div', 'python-info');
            info.setAttribute('role', 'dialog');
            info.hidden = true;

            // How to save the figure that was clicked.
            const figureMenu = element('div', 'python-figure-menu');
            figureMenu.setAttribute('role', 'menu');
            figureMenu.hidden = true;

            const fileInput = element('input');
            fileInput.type = 'file';
            fileInput.accept = '.py,.txt,text/x-python,text/plain';
            fileInput.hidden = true;

            root.append(resizer, toolbar, body, fileInput);
            host.append(root);
            // What floats over the page — the list of names, the note on
            // what this Python includes, the menu of a figure — lives on the
            // page itself, not in the dock: the dock is a layer of its own
            // (z-index 12, over the welcome page), and inside it no z-index
            // reaches over the top bar, which then covered the top of the
            // note when it opened upwards.
            const floats = element('div', 'python-floats');
            floats.append(completion, info, figureMenu);
            document.body.append(floats);

            let columns = DEFAULT_COLUMNS;
            try {
                const kept = JSON.parse(readLocal(COLUMNS_KEY) || 'null');
                if (Array.isArray(kept) && kept.length === 3 && kept.every(part => Number.isFinite(part) && part > 0)) columns = kept;
            } catch { /* the defaults */ }
            let stack = DEFAULT_STACK;
            try {
                const kept = JSON.parse(readLocal(STACK_KEY) || 'null');
                if (Array.isArray(kept) && kept.length === 2 && kept.every(part => Number.isFinite(part) && part > 0 && part < 1)) stack = kept;
            } catch { /* the defaults */ }
            let history = [];
            try {
                const kept = JSON.parse(readLocal(HISTORY_KEY) || '[]');
                if (Array.isArray(kept)) history = kept;
            } catch { /* none */ }

            const panel = {
                root, host, resizer, toolbar, buttons, status, statusText, info, body, panes: [editorPane, consolePane, varsPane], splitters,
                gutter, code: null, output, input, prompt, varsHead, varsEmpty, tbody, completion, floats, fileInput, figureMenu,
                figureMenuFor: null,    // { number, url, key, image }
                refreshButton, clearVarsButton, staleNotice, staleButton, dragHint,
                editorHidden: readLocal(EDITOR_KEY) === 'hidden',
                stacked: readLocal(LAYOUT_KEY) === 'stacked', // the console under the list of variables
                stack,                  // stacked: [the editor's share of the width, the list's of the height]
                variables: [],          // the list as Python last gave it
                expandedVars: new Set(), // the tables shown column by column
                open: false,
                maximised: false,
                minimised: false,       // only the toolbar is left
                unseen: '',             // what the console got while put away: '', 'output' or 'error'
                height: Number(readLocal(HEIGHT_KEY)) || 0,
                columns,
                history: new InputHistory(history),
                // The scripts open, in the order of their tabs:
                // { id, name, code, wrap, saved, scroll } (_pythonCreateTab).
                // `code` above is the textarea of the one shown.
                editor, tabBar, tabList, tabAdd,
                textSizeButtons: { smaller: textSmaller, reset: textReset, larger: textLarger },
                textSize: TEXT_SIZE_DEFAULT,
                tabs: [],
                activeTab: null,
                tabSeq: 0,
                pending: [],       // output not yet on the page: [kind, text]
                flushFrame: 0,
                figureUrls: [],
                figureCount: 0,
                runningSince: 0,
                timer: 0,
                lastState: 'off',
                lastEngineError: null,
                complete: null,    // { textarea, items, index }
                completeSeq: 0,
                gutterLines: 0,
                colours: new Map(), // textarea → its layer of colours
            };
            // The name of the script shown: what Run, Save and a traceback say.
            Object.defineProperty(panel, 'scriptName', {
                get: () => this._pythonActiveTab()?.name || DEFAULT_SCRIPT_NAME,
            });
            this._pythonPanel = panel;

            this._pythonAddColours(input, inputWrap);
            this._pythonWirePanel(panel);
            this._pythonSetTextSize(Number(readLocal(TEXT_SIZE_KEY)) || TEXT_SIZE_DEFAULT, { keep: false });
            this._pythonRestoreTabs();
            this._pythonApplyColumns();
            this._pythonApplyEditor();
            this._pythonRefreshTexts();
            this._pythonRenderVariables(this._pythonEngine().variables);
            this._pythonSyncState();
            return panel;
        },

        _pythonWirePanel(panel) {
            const engine = this._pythonEngine();
            engine.subscribe(state => this._pythonOnEngineState(state));
            engine.onVariables(list => this._pythonRenderVariables(list));

            // What is typed here is Python, not a shortcut of the app's — in
            // the dock and in what floats from it (the figure menu's keys).
            for (const type of ['keydown', 'keyup', 'keypress']) {
                panel.root.addEventListener(type, event => event.stopPropagation());
                panel.floats.addEventListener(type, event => event.stopPropagation());
            }
            // Ctrl and + / − / 0: the size of the panel's text.
            panel.root.addEventListener('keydown', event => this._pythonTextSizeKey(event));
            panel.floats.addEventListener('keydown', event => this._pythonTextSizeKey(event));
            panel.tabBar.addEventListener('click', event => {
                const act = event.target.closest?.('button[data-text-size]')?.dataset.textSize;
                if (act) this._pythonStepTextSize(act === 'larger' ? 1 : act === 'smaller' ? -1 : 0);
            });

            panel.toolbar.addEventListener('click', event => {
                const act = event.target.closest?.('button[data-act]')?.dataset.act;
                if (!act) return;
                if (act === 'run') this._pythonRunScript();
                else if (act === 'run-section') this._pythonRunSection();
                else if (act === 'run-selection') this._pythonRunSelection();
                else if (act === 'stop') this._pythonStop();
                else if (act === 'restart') this._pythonRestart();
                else if (act === 'load') this._pythonLoadSignals();
                else if (act === 'open') panel.fileInput.click();
                else if (act === 'save') this._pythonSaveScript();
                else if (act === 'clear') this._pythonClearConsole();
                else if (act === 'help') this._pythonHelpButton();
                else if (act === 'editor') this._pythonToggleEditor();
                else if (act === 'layout') this._pythonToggleStacked();
                else if (act === 'minimise') this._pythonToggleMinimised();
                else if (act === 'maximise') this._pythonToggleMaximised();
                else if (act === 'close') this.closePythonPanel();
            });

            panel.fileInput.addEventListener('change', async () => {
                const file = panel.fileInput.files?.[0];
                panel.fileInput.value = '';
                if (!file) return;
                try {
                    await this._pythonOpenFile(file.name || DEFAULT_SCRIPT_NAME, await file.text());
                } catch (err) {
                    this._pythonAppend('error', `${err?.message || err}\n`);
                }
            });

            // ── The tabs ──
            panel.tabAdd.addEventListener('click', () => this._pythonNewTab());
            panel.tabList.addEventListener('click', event => {
                const node = event.target.closest?.('.python-tab');
                if (!node) return;
                if (event.target.closest('.python-tab-close')) this._pythonCloseTab(node.dataset.id);
                else this._pythonActivateTab(node.dataset.id);
            });
            // The middle button closes a tab, as in a browser.
            panel.tabList.addEventListener('mousedown', event => {
                if (event.button === 1 && event.target.closest?.('.python-tab')) event.preventDefault();
            });
            panel.tabList.addEventListener('auxclick', event => {
                const node = event.target.closest?.('.python-tab');
                if (!node || event.button !== 1) return;
                event.preventDefault();
                this._pythonCloseTab(node.dataset.id);
            });
            // The tabs are one stop of the Tab key; the arrows go from one to
            // the next, Enter or Space shows it, Delete closes it.
            panel.tabList.addEventListener('keydown', event => {
                const node = event.target.closest?.('.python-tab');
                if (!node || event.target.closest('.python-tab-close')) return;
                const nodes = [...panel.tabList.querySelectorAll('.python-tab')];
                const at = nodes.indexOf(node);
                let next = null;
                if (event.key === 'ArrowRight') next = nodes[(at + 1) % nodes.length];
                else if (event.key === 'ArrowLeft') next = nodes[(at + nodes.length - 1) % nodes.length];
                else if (event.key === 'Home') next = nodes[0];
                else if (event.key === 'End') next = nodes[nodes.length - 1];
                if (next) {
                    event.preventDefault();
                    next.focus();
                } else if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    this._pythonActivateTab(node.dataset.id);
                } else if (event.key === 'Delete') {
                    event.preventDefault();
                    this._pythonCloseTab(node.dataset.id);
                }
            });
            bindToolbarScroll(panel.tabList);

            // ── Console ──
            this._pythonWireArea(panel.input);

            panel.input.addEventListener('input', event => {
                this._pythonSizeInput();
                this._pythonColour(panel.input);
                this._pythonCompleteAsTyped(panel.input, event);
                this._pythonHelpAfterInput(panel.input, event);
            });
            panel.input.addEventListener('scroll', () => this._pythonColour(panel.input));
            panel.input.addEventListener('keydown', event => this._pythonInputKey(event));
            panel.input.addEventListener('blur', () => setTimeout(() => {
                if (panel.complete?.textarea === panel.input && document.activeElement !== panel.input) this._pythonHideCompletion();
                if (panel.help?.state?.area === panel.input && document.activeElement !== panel.input) this._pythonHideSignature();
            }, 150));
            panel.input.addEventListener('keyup', () => this._pythonSignatureFollowCaret(panel.input));
            // A click on the console's empty space is a click on its input,
            // unless it selected text to copy.
            panel.output.addEventListener('click', event => {
                if (event.target.closest?.('.python-figure')) return;
                if (String(globalThis.getSelection?.() || '')) return;
                panel.input.focus();
            });

            panel.completion.addEventListener('mousedown', event => {
                // Keeps the focus where the text is.
                event.preventDefault();
                const item = event.target.closest?.('.python-complete-item');
                if (item) this._pythonAcceptCompletion(Number(item.dataset.index));
            });

            panel.tbody.addEventListener('click', event => {
                const row = event.target.closest?.('tr');
                if (!row?.dataset.name) return;
                // A table's arrow shows and hides its columns.
                if (event.target.closest?.('.python-var-toggle')) {
                    const open = panel.expandedVars;
                    if (open.has(row.dataset.name)) open.delete(row.dataset.name);
                    else open.add(row.dataset.name);
                    this._pythonRenderVariables(panel.variables);
                    return;
                }
                const name = pythonVariableExpression({ name: row.dataset.name, column: row.dataset.column ?? null });
                const at = panel.input.selectionStart;
                applyEdit(panel.input, { from: at, to: panel.input.selectionEnd, insert: name, start: at + name.length, end: at + name.length });
            });
            // A variable that can be drawn is dragged to a plot
            // (python-plot-methods.js); dropped on the editor or the console,
            // it writes its name.
            panel.tbody.addEventListener('dragstart', event => {
                const row = event.target.closest?.('tr[draggable="true"]');
                if (!row?.dataset.name || !event.dataTransfer) return;
                const source = { name: row.dataset.name, column: row.dataset.column ?? null };
                event.dataTransfer.setData(PYTHON_VARIABLE_DRAG_TYPE, JSON.stringify(source));
                event.dataTransfer.setData('text/plain', pythonVariableExpression(source));
                event.dataTransfer.effectAllowed = 'copy';
            });
            // Whatever changed a file while the pointer was elsewhere is seen
            // before the user acts here.
            panel.root.addEventListener('pointerenter', () => this._pythonCheckStale?.());
            panel.refreshButton.addEventListener('click', () => this._pythonRefreshPlots());
            panel.clearVarsButton.addEventListener('click', () => this._pythonClearVariables());
            panel.status.addEventListener('click', () => this._pythonToggleInfo());
            // The note closes on a click anywhere else, and on Escape. So
            // does the menu of a figure.
            document.addEventListener('pointerdown', event => {
                if (!panel.figureMenu.hidden && !panel.figureMenu.contains(event.target)) this._pythonHideFigureMenu();
                if (panel.info.hidden || panel.info.contains(event.target) || panel.status.contains(event.target)) return;
                this._pythonHideInfo();
            });
            // In the dock, and in the menu and the note, which float on the
            // page (the menu has the focus while it is open).
            const escape = event => {
                if (event.key === 'Escape' && panel.help && !panel.help.menu.hidden) {
                    this._pythonHideMenu({ focus: true });
                    return;
                }
                if (event.key === 'Escape' && panel.help && !panel.help.box.hidden) {
                    this._pythonHideHelp({ focus: true });
                    return;
                }
                if (event.key === 'Escape' && !panel.figureMenu.hidden) {
                    this._pythonHideFigureMenu({ focus: true });
                    return;
                }
                if (event.key === 'Escape' && !panel.info.hidden) {
                    this._pythonHideInfo();
                    panel.status.focus();
                }
            };
            panel.root.addEventListener('keydown', escape);
            panel.floats.addEventListener('keydown', escape);
            panel.figureMenu.addEventListener('click', event => {
                const format = event.target.closest?.('button[data-format]')?.dataset.format;
                const figure = panel.figureMenuFor;
                if (!format || !figure) return;
                this._pythonHideFigureMenu({ focus: true });
                this._pythonSaveFigure(figure, format);
            });
            panel.figureMenu.addEventListener('keydown', event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const items = [...panel.figureMenu.querySelectorAll('button')];
                const at = items.indexOf(document.activeElement);
                items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
            });
            panel.output.addEventListener('scroll', () => this._pythonHideFigureMenu());
            panel.staleButton.addEventListener('click', () => this._pythonReloadAndRun());

            // ── Sizes ──
            // A bar narrower than its buttons scrolls, as a plot's does
            // (ui/toolbar-scroll.js). Its scrollbar makes it a little taller:
            // put away, the dock is that bar, and the plots follow it.
            bindToolbarScroll(panel.toolbar);
            if (typeof ResizeObserver === 'function') {
                let barHeight = 0;
                new ResizeObserver(() => {
                    const height = panel.toolbar.offsetHeight;
                    if (height === barHeight) return;
                    barHeight = height;
                    if (panel.open && panel.minimised) this._pythonApplyLayout();
                }).observe(panel.toolbar);
            }
            this._pythonWireResizer(panel);
            panel.splitters.forEach((splitter, index) => this._pythonWireSplitter(panel, splitter, index));
            // A real resize closes what floats on the page. A resize event
            // with the window the same size is the app's own notice that the
            // layout changed (a dialog closing, src/ui/modal.js, a sidebar):
            // the note stays open, placed again — a click that reopened it
            // while a dialog was fading out must not lose it.
            let viewport = `${globalThis.innerWidth}x${globalThis.innerHeight}`;
            globalThis.addEventListener('resize', () => {
                const size = `${globalThis.innerWidth}x${globalThis.innerHeight}`;
                const resized = size !== viewport;
                viewport = size;
                if (!panel.open) return;
                if (resized) {
                    this._pythonHideCompletion();
                    this._pythonHideInfo();
                    this._pythonHideFigureMenu();
                }
                this._pythonApplyLayout({ resizePlots: false });
                if (!resized && !panel.info.hidden) this._pythonPlaceInfo();
            });
        },

        // ─── Layout ───────────────────────────────────────────────────────

        /**
         * What the editor's scripts and the console's input share: a signal
         * dragged from the list of variables is written as Python reads it
         * (sig["name"], or df["name"] after a pandas load); the last of them
         * that was used is the one the Help button asks about; a right-click
         * on a name offers its help; a click moves the caret, and a signature
         * shown follows it.
         */
        _pythonWireArea(area) {
            const panel = this._pythonPanel;
            area.addEventListener('dragover', event => {
                if (![...(event.dataTransfer?.types || [])].includes(SIGNALS_DRAG_TYPE)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
            });
            area.addEventListener('drop', event => {
                const text = this._pythonDroppedSignalsText?.(event.dataTransfer);
                if (!text) return;
                event.preventDefault();
                const at = area.selectionStart;
                applyEdit(area, { from: at, to: area.selectionEnd, insert: text, start: at + text.length, end: at + text.length });
            });
            area.addEventListener('focus', () => { panel.lastArea = area; });
            area.addEventListener('contextmenu', event => this._pythonContextMenu(area, event));
            area.addEventListener('mouseup', () => this._pythonSignatureFollowCaret(area));
        },

        /** The keys and the edits of one script's textarea. Only the one shown gets any. */
        _pythonWireCode(code) {
            const panel = this._pythonPanel;
            code.addEventListener('input', event => {
                this._pythonKeepLeft(code);
                this._pythonUpdateGutter();
                this._pythonColour(code);
                this._pythonSyncTabMark(this._pythonTabOfArea(code));
                this._pythonKeepTabs();
                this._pythonCompleteAsTyped(code, event);
                this._pythonHelpAfterInput(code, event);
            });
            code.addEventListener('scroll', () => {
                if (code !== panel.code) return;
                panel.gutter.scrollTop = code.scrollTop;
                this._pythonColour(code);
                this._pythonHideCompletion();
                this._pythonHideHelp();
                this._pythonHideMenu();
                this._pythonSignatureFollowCaret(code);
            });
            code.addEventListener('keydown', event => this._pythonEditorKey(event));
            code.addEventListener('keyup', () => {
                this._pythonKeepLeft(code);
                this._pythonSignatureFollowCaret(code);
                this._pythonSyncSection(code);
            });
            code.addEventListener('mouseup', () => this._pythonSyncSection(code));
            code.addEventListener('focus', () => this._pythonSyncSection(code));
            code.addEventListener('blur', () => setTimeout(() => {
                if (panel.complete?.textarea === code && document.activeElement !== code) this._pythonHideCompletion();
                if (panel.help?.state?.area === code && document.activeElement !== code) this._pythonHideSignature();
            }, 150));
            this._pythonWireArea(code);
        },

        _pythonMaxHeight() {
            const host = this._pythonPanel.host;
            return Math.max(MIN_HEIGHT, (host.clientHeight || 600) - MIN_ABOVE);
        },

        _pythonApplyLayout({ resizePlots = true } = {}) {
            const panel = this._pythonPanel;
            if (!panel) return;
            const minimised = panel.open && panel.minimised;
            const maximised = panel.open && panel.maximised && !minimised;
            const docked = panel.open && !maximised;
            // Put away, the dock is its toolbar: one line under the plots.
            panel.root.classList.toggle('python-dock-min', minimised);
            panel.root.classList.toggle('python-dock-max', maximised);
            panel.body.hidden = minimised;
            panel.resizer.hidden = minimised;
            if (panel.open) {
                const hostHeight = panel.host.clientHeight || 600;
                const wanted = panel.height || Math.round(hostHeight * 0.42);
                const height = Math.round(Math.max(MIN_HEIGHT, Math.min(wanted, this._pythonMaxHeight())));
                panel.root.style.setProperty('--python-dock-height', `${height}px`);
                // What the plots give up: the dock's own height.
                const taken = minimised ? Math.ceil(panel.root.getBoundingClientRect().height) : height;
                panel.host.style.setProperty('--python-dock-height', `${taken}px`);
            }
            // What sits over the whole content area (the welcome page, a map)
            // ends where the dock starts.
            panel.host.classList.toggle('python-docked', docked);
            panel.buttons.maximise.querySelector('.python-btn-icon').textContent = maximised ? '⤡' : '⤢';
            this._pythonSetTip(panel.buttons.maximise, maximised ? 'pythonRestoreTooltip' : 'pythonMaximiseTooltip');
            panel.buttons.minimise.querySelector('.python-btn-icon').replaceChildren(icon(minimised ? 'expand' : 'minimise'));
            this._pythonSetTip(panel.buttons.minimise, minimised ? 'pythonExpandTooltip' : 'pythonMinimiseTooltip');
            panel.buttons.minimise.setAttribute('aria-expanded', String(!minimised));
            // The editor is not there to show or hide.
            panel.buttons.editor.disabled = minimised;
            panel.buttons.layout.disabled = minimised;
            if (!minimised) this._pythonSetUnseen('');
            if (resizePlots) requestAnimationFrame(() => this.plotManager?.resizeAll?.());
        },

        _pythonToggleMaximised() {
            const panel = this._pythonPanel;
            panel.maximised = panel.minimised ? true : !panel.maximised;
            panel.minimised = false;
            this._pythonHideCompletion();
            this._pythonApplyLayout();
            this._pythonUpdateGutter();
        },

        /**
         * The panel put away: its toolbar stays, one line under the plots,
         * and Python goes on as it was — Run, Stop and the state are there.
         * Pressed again, the panel is back at the height it had.
         */
        _pythonToggleMinimised() {
            const panel = this._pythonPanel;
            panel.minimised = !panel.minimised;
            if (panel.minimised) panel.maximised = false;
            this._pythonHideCompletion();
            this._pythonHideInfo();
            this._pythonHideFigureMenu();
            this._pythonHideHelpFloats();
            this._pythonApplyLayout();
            if (panel.minimised) panel.buttons.minimise.focus();
            else {
                this._pythonUpdateGutter();
                this._pythonFlush();
                panel.output.scrollTop = panel.output.scrollHeight;
                (panel.editorHidden ? panel.input : panel.code).focus();
            }
        },

        /**
         * What the console got while the panel is put away, said on the
         * button that brings it back: an error, or just something new.
         */
        _pythonSetUnseen(kind) {
            const panel = this._pythonPanel;
            if (kind === 'output' && panel.unseen === 'error') return;
            if (panel.unseen === kind) return;
            panel.unseen = kind;
            if (kind) panel.buttons.minimise.dataset.unseen = kind;
            else delete panel.buttons.minimise.dataset.unseen;
            if (panel.minimised) {
                this._pythonSetTip(panel.buttons.minimise, kind === 'error' ? 'pythonExpandErrorTooltip' : kind ? 'pythonExpandOutputTooltip' : 'pythonExpandTooltip');
            }
        },

        _pythonWireResizer(panel) {
            let drag = null;
            let frame = 0;
            const setHeight = height => {
                panel.height = Math.round(Math.max(MIN_HEIGHT, Math.min(height, this._pythonMaxHeight())));
                this._pythonApplyLayout({ resizePlots: false });
            };
            panel.resizer.addEventListener('pointerdown', event => {
                if (event.button !== 0 || panel.maximised) return;
                event.preventDefault();
                drag = { y: event.clientY, height: panel.root.getBoundingClientRect().height };
                panel.resizer.setPointerCapture?.(event.pointerId);
                panel.root.classList.add('python-dock-resizing');
            });
            panel.resizer.addEventListener('pointermove', event => {
                if (!drag) return;
                setHeight(drag.height + (drag.y - event.clientY));
                // The plots follow the drag a few times a second, not at
                // every pixel: redrawing all of them is not free.
                if (!frame) {
                    frame = setTimeout(() => {
                        frame = 0;
                        this.plotManager?.resizeAll?.();
                    }, 120);
                }
            });
            const finish = event => {
                if (!drag) return;
                drag = null;
                panel.resizer.releasePointerCapture?.(event.pointerId);
                panel.root.classList.remove('python-dock-resizing');
                writeLocal(HEIGHT_KEY, panel.height);
                this.plotManager?.resizeAll?.();
            };
            panel.resizer.addEventListener('pointerup', finish);
            panel.resizer.addEventListener('pointercancel', finish);
            panel.resizer.addEventListener('dblclick', () => this._pythonToggleMaximised());
            panel.resizer.addEventListener('keydown', event => {
                const step = event.key === 'ArrowUp' ? 24 : event.key === 'ArrowDown' ? -24 : 0;
                if (!step || panel.maximised) return;
                event.preventDefault();
                setHeight(panel.root.getBoundingClientRect().height + step);
                writeLocal(HEIGHT_KEY, panel.height);
                this.plotManager?.resizeAll?.();
            });
        },

        _pythonApplyColumns() {
            const panel = this._pythonPanel;
            // Shares that add up to less than one would leave room unused:
            // with the editor hidden, the other two are counted over what
            // is left.
            const shown = panel.editorHidden ? (1 - panel.columns[0]) || 1 : 1;
            panel.panes.forEach((pane, index) => { pane.style.flex = `${panel.columns[index] / shown} 1 0`; });
        },

        /** The editor shown or hidden; the console and the variables share its room. */
        _pythonApplyEditor() {
            const panel = this._pythonPanel;
            const hidden = panel.editorHidden;
            panel.panes[0].hidden = hidden;
            panel.splitters[0].hidden = hidden;
            panel.root.classList.toggle('python-editor-hidden', hidden);
            this._pythonApplyColumns();
            this._pythonApplyStacked();
            const button = panel.buttons.editor;
            button.setAttribute('aria-pressed', String(!hidden));
            this._pythonSetTip(button, hidden ? 'pythonShowEditorTooltip' : 'pythonHideEditorTooltip');
        },

        /**
         * The console under the list of variables, beside an editor that
         * keeps the whole height — or the three side by side. It is a way to
         * lay out the editor's company: with the editor hidden the console
         * and the list stand side by side, and the button is not shown.
         */
        _pythonApplyStacked() {
            const panel = this._pythonPanel;
            const on = panel.stacked && !panel.editorHidden;
            panel.body.classList.toggle('python-stacked', on);
            const [editor, list] = panel.stack;
            panel.body.style.gridTemplateColumns = on ? `minmax(0, ${editor}fr) 5px minmax(0, ${1 - editor}fr)` : '';
            panel.body.style.gridTemplateRows = on ? `minmax(0, ${list}fr) 5px minmax(0, ${1 - list}fr)` : '';
            panel.splitters[1].setAttribute('aria-orientation', this._pythonIsStacked() ? 'horizontal' : 'vertical');
            const button = panel.buttons.layout;
            button.hidden = panel.editorHidden;
            button.setAttribute('aria-pressed', String(panel.stacked));
            this._pythonSetTip(button, panel.stacked ? 'pythonUnstackTooltip' : 'pythonStackTooltip');
        },

        /** Whether the panes are laid out stacked right now (a narrow window has no list, so no stack). */
        _pythonIsStacked() {
            const body = this._pythonPanel?.body;
            return !!body && body.classList.contains('python-stacked') && getComputedStyle(body).display === 'grid';
        },

        _pythonToggleStacked() {
            const panel = this._pythonPanel;
            panel.stacked = !panel.stacked;
            writeLocal(LAYOUT_KEY, panel.stacked ? 'stacked' : 'columns');
            this._pythonHideCompletion();
            // What the console said last stays in view at its new height.
            const atEnd = panel.output.scrollHeight - panel.output.scrollTop - panel.output.clientHeight < 4;
            this._pythonApplyStacked();
            if (atEnd) panel.output.scrollTop = panel.output.scrollHeight;
            this._pythonUpdateGutter();
        },

        _pythonToggleEditor() {
            const panel = this._pythonPanel;
            panel.editorHidden = !panel.editorHidden;
            writeLocal(EDITOR_KEY, panel.editorHidden ? 'hidden' : 'shown');
            this._pythonHideCompletion();
            this._pythonApplyEditor();
            if (panel.editorHidden) panel.input.focus();
            else {
                this._pythonUpdateGutter();
                panel.code.focus();
            }
        },

        /**
         * The panel laid out as asked (set_layout): open or closed, its
         * height, put away or over the plots, the editor shown, its panes
         * side by side or stacked, and their shares. Each change goes
         * through the code of its own control, and is kept as a drag keeps
         * it. Returns the panel's layout as it is then.
         */
        _pythonSetDock({ open, height, view, layout, editor, columns, stack } = {}) {
            if (open === false) {
                this.closePythonPanel();
                return this._pythonDockState();
            }
            if (open === true) this.openPythonPanel();
            const panel = this._pythonPanel;
            if (!panel?.open) return this._pythonDockState();
            if (editor !== undefined && panel.editorHidden === !!editor) this._pythonToggleEditor();
            if (layout && (layout === 'stacked') !== !!panel.stacked) this._pythonToggleStacked();
            if (view === 'minimised' && !panel.minimised) this._pythonToggleMinimised();
            else if (view === 'maximised' && !panel.maximised) this._pythonToggleMaximised();
            else if (view === 'normal' && panel.minimised) this._pythonToggleMinimised();
            else if (view === 'normal' && panel.maximised) this._pythonToggleMaximised();
            if (Number.isFinite(height)) {
                panel.height = Math.round(Math.max(MIN_HEIGHT, Math.min(height, this._pythonMaxHeight())));
                writeLocal(HEIGHT_KEY, panel.height);
                this._pythonApplyLayout();
            }
            if (Array.isArray(columns) && columns.length === 3) {
                const parts = columns.map(part => Math.max(0.05, Number(part) || 0));
                const total = parts.reduce((sum, part) => sum + part, 0);
                panel.columns = parts.map(part => part / total);
                writeLocal(COLUMNS_KEY, JSON.stringify(panel.columns.map(part => Number(part.toFixed(4)))));
                this._pythonApplyColumns();
            }
            if (Array.isArray(stack) && stack.length === 2) {
                panel.stack = stack.map(part => Math.max(0.1, Math.min(0.9, Number(part))));
                writeLocal(STACK_KEY, JSON.stringify(panel.stack.map(part => Number(part.toFixed(4)))));
                this._pythonApplyStacked();
            }
            this._pythonUpdateGutter();
            return this._pythonDockState();
        },

        /** The panel's layout, as set_layout and get_state give it. */
        _pythonDockState() {
            const panel = this._pythonPanel;
            if (!panel?.open) return { open: false };
            return {
                open: true,
                view: panel.minimised ? 'minimised' : panel.maximised ? 'maximised' : 'normal',
                height_px: Math.round(panel.root.getBoundingClientRect().height),
                editor: !panel.editorHidden,
                layout: panel.stacked ? 'stacked' : 'columns',
                columns: panel.columns.map(part => Number(part.toFixed(3))),
                stack: panel.stack.map(part => Number(part.toFixed(3))),
            };
        },

        _pythonWireSplitter(panel, splitter, index) {
            let drag = null;
            splitter.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;
                event.preventDefault();
                const widths = panel.panes.map(pane => pane.getBoundingClientRect().width);
                drag = { x: event.clientX, y: event.clientY, widths, stacked: this._pythonIsStacked() };
                if (drag.stacked) {
                    const [editorPane, consolePane, varsPane] = panel.panes.map(pane => pane.getBoundingClientRect());
                    drag.sizes = index === 0
                        ? [editorPane.width, consolePane.width]
                        : [varsPane.height, consolePane.height];
                }
                splitter.setPointerCapture?.(event.pointerId);
                this._pythonHideCompletion();
            });
            splitter.addEventListener('pointermove', event => {
                if (!drag) return;
                if (drag.stacked) {
                    // Stacked: the first splitter divides the width between
                    // the editor and the column at its right, the second the
                    // height of that column between the list and the console.
                    const least = index === 0 ? MIN_COLUMN : MIN_ROW;
                    const whole = drag.sizes[0] + drag.sizes[1];
                    if (whole < 2 * least) return;
                    const moved = index === 0 ? event.clientX - drag.x : event.clientY - drag.y;
                    const first = Math.max(least, Math.min(drag.sizes[0] + moved, whole - least));
                    const stack = [...panel.stack];
                    stack[index] = first / whole;
                    panel.stack = stack;
                    this._pythonApplyStacked();
                    return;
                }
                const pair = drag.widths[index] + drag.widths[index + 1];
                if (pair < 2 * MIN_COLUMN) return;
                const left = Math.max(MIN_COLUMN, Math.min(drag.widths[index] + (event.clientX - drag.x), pair - MIN_COLUMN));
                const widths = [...drag.widths];
                widths[index] = left;
                widths[index + 1] = pair - left;
                const total = widths.reduce((sum, width) => sum + width, 0) || 1;
                // A hidden editor has no width: it keeps the share it had,
                // and the other two divide the rest.
                const editorShare = panel.editorHidden ? panel.columns[0] : 0;
                panel.columns = widths.map((width, at) => (panel.editorHidden && at === 0 ? editorShare : (width / total) * (1 - editorShare)));
                this._pythonApplyColumns();
            });
            const finish = event => {
                if (!drag) return;
                const stacked = drag.stacked;
                drag = null;
                splitter.releasePointerCapture?.(event.pointerId);
                if (stacked) writeLocal(STACK_KEY, JSON.stringify(panel.stack.map(part => Number(part.toFixed(4)))));
                else writeLocal(COLUMNS_KEY, JSON.stringify(panel.columns.map(part => Number(part.toFixed(4)))));
            };
            splitter.addEventListener('pointerup', finish);
            splitter.addEventListener('pointercancel', finish);
        },

        // ─── Texts ────────────────────────────────────────────────────────

        _pythonSetTip(node, key) {
            node.dataset.tip = key;
            const text = i18n.t(key);
            node.title = text;
            node.setAttribute('aria-label', text);
        },

        /** Every text of the panel in the current language; also after a change of language. */
        _pythonRefreshTexts() {
            const panel = this._pythonPanel;
            if (!panel) return;
            panel.root.setAttribute('aria-label', i18n.t('extraPython'));
            panel.root.querySelectorAll('[data-tip]').forEach(node => this._pythonSetTip(node, node.dataset.tip));
            panel.root.querySelectorAll('[data-text]').forEach(node => { node.textContent = i18n.t(node.dataset.text); });
            panel.resizer.title = i18n.t('pythonResizeTooltip');
            panel.resizer.setAttribute('aria-label', i18n.t('pythonResizeTooltip'));
            for (const tab of panel.tabs) this._pythonTabTexts(tab);
            panel.tabList.setAttribute('aria-label', i18n.t('pythonTabsLabel'));
            this._pythonRenderTabs();
            panel.input.placeholder = i18n.t('pythonInputPlaceholder');
            panel.input.setAttribute('aria-label', i18n.t('pythonConsoleLabel'));
            panel.output.setAttribute('aria-label', i18n.t('pythonConsoleLabel'));
            panel.varsEmpty.textContent = i18n.t('pythonVarsEmpty');
            // Its own text is the state: the tooltip says what a click shows.
            panel.status.title = i18n.t('pythonInfoTooltip');
            if (!panel.info.hidden) this._pythonRenderInfo();
            this._pythonRenderVariables(panel.variables);
            this._pythonSyncState();
        },

        _pythonErrorText(err) {
            const code = err?.code;
            if (code === PYTHON_NO_WORKERS) return i18n.t('pythonErrNoWorkers');
            if (code === PYTHON_NOT_IN_BUILD) return i18n.t('pythonErrNotInBuild');
            if (code === PYTHON_WORKER_LOST) return i18n.t('pythonErrWorkerLost');
            if (code === PYTHON_START_FAILED) return fill('pythonErrStartFailed', { detail: String(err?.message || '').replace(/^Python did not start: /, '') });
            return String(err?.message || err);
        },

        // ─── The engine's state ───────────────────────────────────────────

        _pythonStart() {
            const engine = this._pythonEngine();
            if (engine.state !== 'off') return;
            engine.start().catch(err => this._pythonSayEngineError(err));
        },

        /** One line per failure of the engine, however many runs it took with it. */
        _pythonSayEngineError(err) {
            const panel = this._pythonPanel;
            if (!panel || err?.code === PYTHON_STOPPED || panel.lastEngineError === err) return;
            panel.lastEngineError = err;
            this._pythonAppend('error', `${this._pythonErrorText(err)}\n`);
        },

        _pythonOnEngineState(state) {
            const panel = this._pythonPanel;
            if (!panel) return;
            const before = panel.lastState;
            panel.lastState = state;
            if (state === 'starting') {
                this._pythonAppend('info', `${i18n.t('pythonInfoStarting')}\n`);
            } else if (before === 'starting' && (state === 'ready' || state === 'running')) {
                const info = this._pythonEngine().info || {};
                this._pythonAppend('info', `${fill('pythonInfoReady', {
                    python: info.python || '',
                    seconds: i18n.formatNumber((info.ms || 0) / 1000, { maximumFractionDigits: 1 }),
                })}\n`);
            }
            // What was loaded went with the interpreter.
            if (state === 'off') this._pythonLoaded = null;
            if (state === 'running') {
                if (!panel.runningSince) panel.runningSince = Date.now();
                if (!panel.timer) panel.timer = setInterval(() => this._pythonSyncState(), 1000);
            } else {
                panel.runningSince = 0;
                clearInterval(panel.timer);
                panel.timer = 0;
            }
            this._pythonSyncState();
        },

        _pythonSyncState() {
            const panel = this._pythonPanel;
            if (!panel) return;
            const engine = this._pythonEngine();
            const state = engine.state;
            let text = i18n.t('pythonStatusOff');
            if (state === 'starting') text = i18n.t('pythonStatusStarting');
            else if (state === 'ready') text = fill('pythonStatusReady', { python: engine.info?.python || '' });
            else if (state === 'running') {
                const seconds = panel.runningSince ? Math.floor((Date.now() - panel.runningSince) / 1000) : 0;
                text = seconds >= 1 ? fill('pythonStatusRunningFor', { seconds }) : i18n.t('pythonStatusRunning');
            }
            // A load of signals says how far it is (python-load-methods.js).
            if (panel.load && state !== 'off') text = this._pythonLoadStatus(panel.load);
            panel.statusText.textContent = text;
            this._pythonSyncClearVars();
            panel.root.dataset.state = state;
            panel.root.dataset.loading = panel.load ? 'true' : 'false';
            // Stop also ends a read of a file that Python is not part of yet
            // (the time of a file as an X axis, python-plot-methods.js).
            panel.buttons.stop.disabled = state !== 'starting' && state !== 'running' && !panel.load;
            const stopTip = panel.load ? 'pythonStopLoadTooltip' : 'pythonStopTooltip';
            if (panel.buttons.stop.dataset.tip !== stopTip) this._pythonSetTip(panel.buttons.stop, stopTip);
            // One thing at a time for Python: signals go in when it is idle.
            panel.buttons.load.disabled = state === 'starting' || state === 'running' || !!panel.load;
            panel.prompt.textContent = state === 'running' || state === 'starting' ? '···' : '>>>';
        },

        /** Variables are cleared when Python is idle and has some. */
        _pythonSyncClearVars() {
            const panel = this._pythonPanel;
            panel.clearVarsButton.disabled = this._pythonEngine().state !== 'ready' || !!panel.load || !panel.variables.length;
        },

        /**
         * Deletes the variables the user's code made. What the app loaded
         * stays, and so do the imports and the functions: Python is not
         * restarted. The plots drawn from Python's variables are snapshots,
         * and stay as they are.
         */
        async _pythonClearVariables() {
            const panel = this._pythonPanel;
            const engine = this._pythonEngine();
            if (engine.state !== 'ready' || panel.load) return;
            let answer = null;
            try {
                answer = await engine.clearVariables();
            } catch (err) {
                this._pythonSayEngineError(err);
                return;
            }
            if (!answer.ok) {
                this._pythonAppend('error', answer.error?.message || '');
                return;
            }
            const said = [answer.removed ? fill('pythonClearedVars', { count: i18n.formatNumber(answer.removed) }) : i18n.t('pythonClearedNone')];
            if (answer.kept.length) said.push(fill('pythonClearedKept', { names: answer.kept.join(', ') }));
            this._pythonAppend('info', `${said.join(' ')}\n`, { force: true });
        },

        // ─── The size of the text ─────────────────────────────────────────

        /**
         * Sets the size of the panel's code text — the editor, the console,
         * the variables, the completion, the help and the signature — and
         * nothing else: the browser's zoom would change the whole app. What
         * was measured at the old size (the line of the layers of colours, the
         * width of a character) is measured again.
         */
        _pythonSetTextSize(size, { keep = true } = {}) {
            const panel = this._pythonPanel;
            if (!panel) return;
            const wanted = TEXT_SIZES.includes(size) ? size : TEXT_SIZE_DEFAULT;
            panel.textSize = wanted;
            const line = Math.round(wanted * 19 / 13);
            for (const node of [panel.root, panel.floats]) {
                node.style.setProperty('--python-font-size', `${wanted}px`);
                node.style.setProperty('--python-line', `${line}px`);
            }
            const { smaller, reset, larger } = panel.textSizeButtons;
            smaller.disabled = wanted === TEXT_SIZES[0];
            larger.disabled = wanted === TEXT_SIZES[TEXT_SIZES.length - 1];
            reset.textContent = `${Math.round(wanted / TEXT_SIZE_DEFAULT * 100)}%`;
            reset.classList.toggle('is-changed', wanted !== TEXT_SIZE_DEFAULT);
            if (keep) {
                if (wanted === TEXT_SIZE_DEFAULT) removeLocal(TEXT_SIZE_KEY);
                else writeLocal(TEXT_SIZE_KEY, String(wanted));
            }
            panel.charWidth = 0;
            this._pythonHideCompletion?.();
            this._pythonHideSignature?.();
            for (const [textarea, state] of panel.colours) {
                state.lineHeight = 0;
                state.value = null;
                this._pythonColour(textarea);
            }
            if (panel.code) this._pythonUpdateGutter();
        },

        /** A− (-1), A+ (+1) or 100% (0): the next step of TEXT_SIZES. */
        _pythonStepTextSize(step) {
            const panel = this._pythonPanel;
            if (!panel) return;
            if (step === 0) return this._pythonSetTextSize(TEXT_SIZE_DEFAULT);
            const at = TEXT_SIZES.indexOf(panel.textSize);
            const next = TEXT_SIZES[Math.max(0, Math.min(TEXT_SIZES.length - 1, at + step))];
            if (next !== panel.textSize) this._pythonSetTextSize(next);
        },

        /**
         * Ctrl and + / − / 0 inside the panel change its text, not the
         * page's zoom, as in a code editor. Outside it they are the browser's.
         */
        _pythonTextSizeKey(event) {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
            const step = (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') ? 1
                : (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') ? -1
                    : (event.key === '0' || event.code === 'Numpad0') ? 0 : null;
            if (step === null) return false;
            event.preventDefault();
            this._pythonStepTextSize(step);
            return true;
        },

        // ─── What this Python includes ────────────────────────────────────

        _pythonToggleInfo() {
            const panel = this._pythonPanel;
            if (!panel.info.hidden) {
                this._pythonHideInfo();
                return;
            }
            this._pythonHideCompletion();
            panel.info.hidden = false;
            panel.status.setAttribute('aria-expanded', 'true');
            this._pythonRenderInfo();
        },

        _pythonHideInfo() {
            const panel = this._pythonPanel;
            if (!panel || panel.info.hidden) return;
            panel.info.hidden = true;
            panel.status.setAttribute('aria-expanded', 'false');
        },

        /**
         * Whether Python may connect to the internet: a box, off unless the
         * user turned it on, and what it means. Off, Python reaches only the
         * app and the package indexes of `pip install`
         * (src/python/python-network-lock.js). No command of an AI assistant
         * turns it on: only this box does.
         */
        _pythonInternetNodes() {
            const allowed = this._pythonInternetAllowed();
            const label = element('label', 'python-info-check');
            const box = element('input', 'python-internet-box');
            box.type = 'checkbox';
            box.checked = allowed;
            label.append(box, element('span', '', i18n.t('pythonInternetAllow')));
            box.addEventListener('change', () => this._pythonInternetBoxChanged(box));
            const nodes = [
                element('div', 'python-info-label', i18n.t('pythonInternetLabel')),
                label,
                element('p', 'python-info-note python-internet-note', i18n.t(allowed ? 'pythonInternetOnNote' : 'pythonInternetOffNote')),
            ];
            const network = this._pythonEngine().network;
            if (!allowed && network?.locked && network.enforced === false) {
                nodes.push(element('p', 'python-info-note python-internet-partial', i18n.t('pythonInternetPartial')));
            }
            return nodes;
        },

        /** The box changed: a Python that runs restarts, after a yes. */
        async _pythonInternetBoxChanged(box) {
            const on = box.checked;
            const engine = this._pythonEngine();
            if (engine.state !== 'off') {
                const ok = await Modal.confirm(i18n.t('pythonInternetRestart'), {
                    title: i18n.t(on ? 'pythonInternetAllow' : 'pythonInternetForbid'),
                    icon: '🌐',
                    confirmText: i18n.t('pythonRestart'),
                });
                if (!ok) {
                    box.checked = !on;
                    return;
                }
            }
            const stopped = this._pythonSetInternetAllowed(on);
            this._pythonAppend('info', `${i18n.t(on ? 'pythonInternetNowOn' : 'pythonInternetNowOff')}\n`, { force: true });
            if (stopped) this._pythonStart();
            if (!this._pythonPanel.info.hidden) this._pythonRenderInfo();
        },

        /**
         * The note under the state: the version of Python, the packages the
         * app ships (the four asked for, then what they bring), and the
         * standard library. Read from the build's own manifest, so it is true
         * of this build and needs no Python started.
         */
        async _pythonRenderInfo() {
            const panel = this._pythonPanel;
            const manifest = await this._pythonEngine().manifest();
            if (panel.info.hidden) return;
            const nodes = [];
            if (!manifest) {
                nodes.push(element('p', 'python-info-note', i18n.t(this._pythonIsOffered() ? 'pythonErrNotInBuild' : 'pythonErrNoWorkers')));
            } else {
                nodes.push(element('div', 'python-info-title', fill('pythonInfoTitle', { python: manifest.python || '', pyodide: manifest.pyodide || '' })));
                const main = manifest.packages.filter(entry => PYODIDE_PACKAGES.includes(entry.name));
                const others = manifest.packages.filter(entry => !PYODIDE_PACKAGES.includes(entry.name));
                main.sort((a, b) => PYODIDE_PACKAGES.indexOf(a.name) - PYODIDE_PACKAGES.indexOf(b.name));
                nodes.push(element('div', 'python-info-label', i18n.t('pythonInfoIncluded')));
                const list = element('ul', 'python-info-main');
                for (const entry of main) {
                    const item = element('li');
                    item.append(element('b', '', entry.name), ` ${entry.version}`);
                    list.append(item);
                }
                nodes.push(list);
                if (others.length) {
                    nodes.push(element('div', 'python-info-label', i18n.t('pythonInfoAlso')));
                    nodes.push(element('p', 'python-info-also', others.map(entry => `${entry.name} ${entry.version}`).join(', ')));
                }
                // What pip added in this session goes over this note, when
                // Python has any (_pythonInfoAddedByPip).
                panel.infoAdded = element('div', 'python-info-added');
                panel.infoStdlib = element('p', 'python-info-note', i18n.t('pythonInfoStdlib'));
                nodes.push(panel.infoStdlib);
                nodes.push(element('p', 'python-info-note', i18n.t('pythonInfoLazy')));
                nodes.push(element('p', 'python-info-note', i18n.t(this.capabilities?.isDesktop ? 'pythonInfoPipDesktop' : 'pythonInfoPip')));
                if (!this.capabilities?.isDesktop) nodes.push(...this._pythonInternetNodes());
            }
            // Whose the name and the logo are (ui/python-logo.js).
            nodes.push(element('p', 'python-info-note python-info-trademark', i18n.t('pythonTrademarkNotice')));
            panel.info.setAttribute('aria-label', i18n.t('pythonInfoTooltip'));
            panel.info.replaceChildren(...nodes);
            this._pythonPlaceInfo();
            if (manifest) this._pythonInfoAddedByPip(manifest);
        },

        /**
         * The packages pip added in this session (the console's `pip install`,
         * or micropip in a script), as `pip list` gives them, under those the
         * app ships. Only a Python that runs can have any; it is not started
         * for this, and micropip is not loaded when nothing imported it.
         */
        async _pythonInfoAddedByPip(manifest) {
            const panel = this._pythonPanel;
            const engine = this._pythonEngine();
            if (engine.state !== 'ready' && engine.state !== 'running') return;
            const box = panel.infoAdded;
            let answer;
            try {
                answer = await engine.pip({ action: 'list', loaded: true });
            } catch {
                return;
            }
            if (panel.info.hidden || panel.infoAdded !== box || !answer?.ok) return;
            const own = new Set([...(manifest.packages || []).map(entry => entry.name), ...PYODIDE_TOOLS].map(normalisedPackage));
            const added = (answer.packages || []).filter(row => !own.has(normalisedPackage(row[0])));
            if (!added.length) return;
            box.replaceChildren(
                element('div', 'python-info-label', i18n.t('pythonInfoAdded')),
                element('p', 'python-info-also', added.map(row => `${row[0]} ${row[1]}`).join(', ')),
            );
            panel.info.insertBefore(box, panel.infoStdlib);
            this._pythonPlaceInfo();
        },

        /** The note on this Python under the state, its right edge on the state's; over it when there is no room below. */
        _pythonPlaceInfo() {
            const panel = this._pythonPanel;
            const anchor = panel.status.getBoundingClientRect();
            const box = panel.info.getBoundingClientRect();
            const left = Math.max(4, Math.min(anchor.right - box.width, globalThis.innerWidth - box.width - 4));
            const below = anchor.bottom + box.height + 6 <= globalThis.innerHeight;
            panel.info.style.left = `${Math.round(left)}px`;
            panel.info.style.top = `${Math.round(below ? anchor.bottom + 4 : Math.max(4, anchor.top - box.height - 4))}px`;
        },

        /**
         * The package a failed import asked for, when this Python does not
         * have it: "No module named 'sklearn'" → "sklearn". Empty for a
         * module of the packages shipped (a typo in `numpy.linlag` is not a
         * missing package).
         */
        _pythonMissingModule(error) {
            if (error?.type !== 'ModuleNotFoundError') return '';
            const name = /No module named '([^']+)'/.exec(String(error.message || ''))?.[1] || '';
            // `a.b` missing means `a` was found: a typo, not a missing package.
            return name && !name.includes('.') && !PYODIDE_PACKAGES.includes(name) ? name : '';
        },

        /**
         * What to do about a module this Python does not have: what it has,
         * and the `pip install` that may add it — by the name of its package
         * when Pyodide builds it (`sklearn` is in scikit-learn), by its own
         * name otherwise. Not in the desktop app, which downloads nothing.
         */
        async _pythonSayMissingModule(name) {
            let text = fill('pythonModuleMissing', { name, list: PYODIDE_PACKAGES.join(', ') });
            if (!this.capabilities?.isDesktop) {
                const known = packageOfModule(await this._pythonEngine().catalogue(), name);
                text += ` ${fill(known ? 'pythonModuleInstall' : 'pythonModuleTry', { package: known || name })}`;
            }
            this._pythonAppend('info', `${text}\n`);
        },

        _pythonStop() {
            // A load of signals is stopped on its own: Python and its
            // variables stay. Pressed again, it is Python that stops.
            const load = this._pythonPanel?.load;
            if (load && !load.controller.signal.aborted) {
                load.controller.abort();
                this._pythonSyncState();
                return;
            }
            if (!this._pythonEngine().stop()) return;
            this._pythonAppend('info', `${i18n.t('pythonInfoStopped')}\n`);
        },

        /** A new Python, and a console that starts with it: what the old one said is cleared. */
        _pythonRestart() {
            const panel = this._pythonPanel;
            this._pythonEngine().stop();
            this._pythonClearConsole({ focus: !panel.minimised });
            this._pythonStart();
        },

        // ─── Running ──────────────────────────────────────────────────────

        /**
         * Runs `code` in the console's namespace and shows what it prints,
         * its figures, and its value or its traceback. The value of the last
         * line comes with the answer; every expression alone on an earlier
         * line shows its value where it runs, as a `value` chunk of the
         * output (`_show_values` in src/python/python-helpers.js). A `;` at
         * the end of a line hides it, as in Jupyter (`plt.plot(x);`).
         */
        //
        // `tap` sees every chunk of output as well as the console does, and
        // `answer: true` returns the engine's answer (or `{ engineError }`)
        // instead of a bool: what a command needs to tell its caller what the
        // run printed and how it ended (src/ai/commands.js).
        async _pythonRunCode(code, { filename = '', shown = '', showValue = true, tap = null, answer: wantAnswer = false } = {}) {
            if (!String(code).trim()) return wantAnswer ? { ok: false, error: { type: '', message: '' } } : false;
            const sink = this._pythonOutputSink();
            const onOutput = tap ? (chunk) => { tap(chunk); sink(chunk); } : sink;
            try {
                const answer = await this._pythonEngine().run(code, { onOutput, filename, shown });
                if (!answer.ok) {
                    this._pythonAppend('error', answer.error?.message || '');
                    // An import of something this Python does not have: what
                    // it has, and how to add it.
                    const missing = this._pythonMissingModule(answer.error);
                    if (missing) this._pythonSayMissingModule(missing);
                } else if (showValue && answer.value !== null) this._pythonAppend('value', `${answer.value}\n`);
                return wantAnswer ? answer : !!answer.ok;
            } catch (err) {
                this._pythonSayEngineError(err);
                return wantAnswer ? { ok: false, engineError: err } : false;
            }
        },

        /** Where a run's output goes: the console, up to its limit. */
        _pythonOutputSink() {
            const budget = outputBudget(OUTPUT_LIMIT);
            let cutSaid = false;
            const onOutput = chunk => {
                if (chunk.stream === 'figure') {
                    this._pythonAppendFigure(chunk.png, chunk.key);
                    return;
                }
                // Of what Pyodide says about packages ("Loading a, b", "Loaded
                // a, b", "a already loaded", "No new packages to load"), only
                // the first is news: it explains a wait.
                if (chunk.stream === 'package' && !/^Loading /.test(chunk.text)) return;
                const kind = chunk.stream === 'package' ? 'info' : chunk.stream;
                const kept = budget.take(chunk.stream === 'package' ? `${chunk.text}\n` : chunk.text);
                if (kept) this._pythonAppend(kind, kept);
                if (budget.cut && !cutSaid) {
                    cutSaid = true;
                    this._pythonAppend('info', `\n${fill('pythonOutputCut', { limit: i18n.formatNumber(OUTPUT_LIMIT) })}\n`);
                }
            };
            return onOutput;
        },

        // ─── pip ──────────────────────────────────────────────────────────

        /**
         * `pip install name` and `pip list`, typed in the console. Installing
         * is the one thing in the app that asks another server for anything,
         * so the first time it says so and waits for a yes; after that it
         * just installs. What is installed lasts until Python restarts.
         */
        async _pythonPip(command) {
            const say = (key, values) => this._pythonAppend('info', `${fill(key, values)}\n`, { force: true });
            if (command.action === 'unsupported') return say('pythonPipUnsupported', { what: command.what });
            if (command.action === 'invalid') {
                return say({ nothing: 'pythonPipNothing', option: 'pythonPipOption', name: 'pythonPipName' }[command.reason], { what: command.what });
            }
            const engine = this._pythonEngine();
            const sink = this._pythonOutputSink();
            // Of what Pyodide's loader says while pip works ("Loading a, b",
            // "Loaded a, b", "a already loaded from default channel"), only
            // the first is news.
            const onOutput = chunk => {
                if (chunk.stream !== 'stdout' || !PIP_LOADER_NOISE.test(chunk.text)) sink(chunk);
            };
            try {
                // What the app ships is not what pip brought, also when pip
                // is what loaded it (a package that needs matplotlib).
                const manifest = await engine.manifest();
                const shipped = (manifest?.packages || []).map(entry => [entry.name, entry.version]);
                const own = new Set([...shipped.map(row => row[0]), ...PYODIDE_TOOLS].map(normalisedPackage));
                if (command.action === 'list') {
                    const answer = await engine.pip({ action: 'list' }, { onOutput });
                    if (!answer.ok) return this._pythonSayPipFailure(answer);
                    const added = (answer.packages || []).filter(row => !own.has(normalisedPackage(row[0])));
                    const width = Math.max(...[...shipped, ...added].map(row => row[0].length), 0) + 2;
                    const lines = rows => rows.map(row => `  ${row[0].padEnd(width)}${row[1]}\n`).join('');
                    say('pythonPipListShipped');
                    this._pythonAppend('stdout', lines(shipped));
                    say(added.length ? 'pythonPipListAdded' : 'pythonPipListNone');
                    if (added.length) this._pythonAppend('stdout', lines(added));
                    return;
                }
                if (this.capabilities?.isDesktop) return say('pythonPipDesktop', { list: PYODIDE_PACKAGES.join(', ') });
                if (readLocal(PIP_OK_KEY) !== '1') {
                    // The panel keeps its key presses to itself: the focus
                    // leaves it, so that Escape and Enter are the notice's
                    // from the first moment, and comes back with the answer.
                    const input = this._pythonPanel.input;
                    const typing = document.activeElement === input;
                    if (typing) input.blur();
                    const ok = await Modal.confirm(fill('pythonPipNotice', { pypi: PYPI_HOST, files: PYPI_FILES_HOST, pyodide: PYODIDE_REMOTE_HOST }), {
                        title: i18n.t('pythonPipNoticeTitle'),
                        icon: '🌐',
                        confirmText: i18n.t('pythonPipNoticeOk'),
                        className: 'python-pip-notice',
                    });
                    if (typing) input.focus({ preventScroll: true });
                    if (!ok) return say('pythonPipCancelled');
                    writeLocal(PIP_OK_KEY, '1');
                }
                const answer = await engine.pip({ action: 'install', requirements: command.requirements }, { onOutput });
                if (!answer.ok) return this._pythonSayPipFailure(answer);
                const installed = (answer.installed || []).filter(row => !own.has(normalisedPackage(row[0]))).map(row => `${row[0]} ${row[1]}`);
                if (installed.length) say('pythonPipInstalled', { list: installed.join(', ') });
                else say('pythonPipAlready');
            } catch (err) {
                this._pythonSayEngineError(err);
            }
        },

        /** Why pip could not: in the user's words when the reason is known, pip's own otherwise. */
        _pythonSayPipFailure(answer) {
            const name = answer.names?.[0] || '';
            const key = { 'no-wheel': 'pythonPipNoWheel', 'not-found': 'pythonPipNotFound', network: 'pythonPipNetwork' }[answer.code];
            // An answer without a code is Python's own error (a traceback).
            if (!key || (answer.code !== 'network' && !name)) {
                this._pythonAppend('error', `${fill('pythonPipFailed', { message: answer.message || answer.error?.message || '' })}\n`, { force: true });
                return;
            }
            this._pythonAppend('error', `${fill(key, { name })}\n`, { force: true });
        },

        /**
         * Runs the editor's script. When it ends well, the plots drawn from
         * Python's variables take their new values (python-plot-methods.js):
         * a script run again is a result asked again.
         *
         * `tap` and `answer` are _pythonRunCode's: a command that runs a tab
         * (src/ai/commands.js) reads what it printed and how it ended.
         */
        async _pythonRunScript(tabId, { tap = null, answer: wantAnswer = false } = {}) {
            const tab = tabId === undefined ? this._pythonActiveTab() : this._pythonTab(tabId);
            const none = wantAnswer ? { ok: false, error: { type: '', message: '' } } : false;
            if (!tab) return none;
            const code = tab.code.value;
            const name = tab.name;
            if (!code.trim()) return none;
            this._pythonAppend('ran', `${name}\n`);
            // The value of the last line, when it is an expression, is shown
            // as the console shows it: `df.describe()` at the end needs no print.
            const answer = await this._pythonRunCode(code, { filename: name, tap, answer: wantAnswer });
            const ok = wantAnswer ? !!answer?.ok : answer;
            if (ok) await this._pythonRefreshPlots?.({ quiet: true });
            return answer;
        },

        /**
         * Runs the section the caret is in: from its `# %%` to the next one
         * (src/python/console-helpers.js, sectionAt); without a mark, the
         * whole script. Its lines are the editor's, so a traceback counts
         * them, and the value of its last line is shown.
         */
        async _pythonRunSection() {
            const tab = this._pythonActiveTab();
            if (!tab) return false;
            const text = tab.code.value;
            const section = sectionAt(text, tab.code.selectionStart);
            if (!section.code.trim()) return false;
            const piece = pieceOfScript(text, section);
            const label = section.title
                ? fill('pythonRanSection', { name: tab.name, title: section.title, from: piece.firstLine, to: piece.lastLine })
                : fill(piece.firstLine === piece.lastLine ? 'pythonRanLine' : 'pythonRanLines', { name: tab.name, from: piece.firstLine, to: piece.lastLine });
            this._pythonAppend('ran', `${label}\n`);
            const ok = await this._pythonRunCode(piece.code, { filename: tab.name, shown: piece.shown });
            if (ok) await this._pythonRefreshPlots?.({ quiet: true });
            return ok;
        },

        _pythonRunSelection() {
            const panel = this._pythonPanel;
            const text = panel.code.value;
            const target = runTarget(text, panel.code.selectionStart, panel.code.selectionEnd);
            if (!target.code.trim()) {
                // An empty line: on to the next one.
                panel.code.setSelectionRange(target.next, target.next);
                return;
            }
            const piece = pieceOfScript(text, target);
            const key = piece.firstLine === piece.lastLine ? 'pythonRanLine' : 'pythonRanLines';
            this._pythonAppend('ran', `${fill(key, { name: panel.scriptName, from: piece.firstLine, to: piece.lastLine })}\n`);
            if (panel.code.selectionStart === panel.code.selectionEnd) {
                panel.code.setSelectionRange(target.next, target.next);
            }
            panel.code.focus();
            this._pythonRunCode(piece.code, { filename: panel.scriptName, shown: piece.shown });
        },

        _pythonRunInput() {
            const panel = this._pythonPanel;
            const code = panel.input.value.replace(/\s+$/, '');
            if (!code) return;
            panel.history.add(code);
            writeLocal(HISTORY_KEY, JSON.stringify(panel.history.items.slice(-100)));
            this._pythonAppend('echo', code, { force: true });
            panel.input.value = '';
            this._pythonSizeInput();
            this._pythonColour(panel.input);
            this._pythonHideCompletion();
            this._pythonHideHelpFloats();
            // `np.linspace?` asks for the help, as in IPython.
            if (this._pythonConsoleHelp(code)) return;
            // `pip install name` is pip's, not Python's.
            const pip = pipCommand(code);
            if (pip) this._pythonPip(pip);
            else this._pythonRunCode(code);
        },

        /** Saves the script shown as a .py file: from then on its tab has no unsaved changes. */
        _pythonSaveScript() {
            const tab = this._pythonActiveTab();
            if (!tab) return;
            const text = tab.code.value;
            this._downloadBlob(new Blob([text.endsWith('\n') || !text ? text : `${text}\n`], { type: 'text/x-python' }), tab.name || DEFAULT_SCRIPT_NAME);
            tab.saved = text;
            this._pythonSyncTabMark(tab);
            this._pythonKeepTabs({ now: true });
        },

        // ─── The console's output ─────────────────────────────────────────

        /**
         * Adds text to the console. What a run prints can come in thousands of
         * pieces a second; they reach the page once per frame, so a loop that
         * prints for ever leaves the Stop button within reach.
         */
        _pythonAppend(kind, text, { force = false } = {}) {
            const panel = this._pythonPanel;
            if (!panel || !text) return;
            const last = panel.pending[panel.pending.length - 1];
            if (last && last[0] === kind && kind !== 'echo' && kind !== 'ran') last[1] += text;
            else panel.pending.push([kind, text]);
            if (force) panel.forceScroll = true;
            if (panel.minimised && (kind === 'stdout' || kind === 'stderr' || kind === 'error')) this._pythonSetUnseen(kind === 'error' ? 'error' : 'output');
            if (!panel.flushFrame) {
                panel.flushFrame = requestAnimationFrame(() => {
                    panel.flushFrame = 0;
                    this._pythonFlush();
                });
            }
        },

        _pythonFlush() {
            const panel = this._pythonPanel;
            if (!panel?.pending.length) return;
            const out = panel.output;
            const atEnd = panel.forceScroll || out.scrollHeight - out.scrollTop - out.clientHeight < 40;
            panel.forceScroll = false;
            for (const entry of panel.pending) {
                if (entry[0] === 'figure') {
                    out.append(entry[1]);
                    continue;
                }
                const [kind, text] = entry;
                if (kind === 'echo') {
                    // The code that was run, with its prompts and its colours.
                    const node = element('pre', 'python-out python-out-echo');
                    node.dataset.kind = kind;
                    node.append(colouredNodes(echoSegments(text)), '\n');
                    out.append(node);
                    continue;
                }
                const lastNode = out.lastElementChild;
                // What one stream prints in a row is one block of text.
                if (lastNode && lastNode.dataset.kind === kind && (kind === 'stdout' || kind === 'stderr' || kind === 'info')) {
                    lastNode.append(text);
                } else {
                    const node = element('pre', `python-out python-out-${kind}`, text);
                    node.dataset.kind = kind;
                    out.append(node);
                }
            }
            panel.pending = [];
            while (out.childElementCount > MAX_ENTRIES) {
                const first = out.firstElementChild;
                const url = first.querySelector?.('img')?.src;
                if (url) this._pythonForgetFigure(url);
                first.remove();
            }
            if (atEnd) out.scrollTop = out.scrollHeight;
        },

        _pythonAppendFigure(png, key = '') {
            const panel = this._pythonPanel;
            if (!panel || !png) return;
            const number = ++panel.figureCount;
            if (panel.minimised) this._pythonSetUnseen('output');
            const url = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
            panel.figureUrls.push(url);
            const wrap = element('div', 'python-out python-figure');
            wrap.dataset.kind = 'figure';
            const image = element('img');
            image.src = url;
            image.alt = fill('pythonFigureAlt', { number });
            image.title = i18n.t('pythonFigureTooltip');
            image.tabIndex = 0;
            image.setAttribute('role', 'button');
            image.setAttribute('aria-haspopup', 'menu');
            // A click asks how to save it: the image, or a drawing.
            const figure = { number, url, key: String(key || ''), image };
            image.addEventListener('click', event => this._pythonShowFigureMenu(figure, event));
            image.addEventListener('keydown', event => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                this._pythonShowFigureMenu(figure, null);
            });
            // Its size is known only once it is read: stay at the end then.
            image.addEventListener('load', () => {
                const out = panel.output;
                if (out.scrollHeight - out.scrollTop - out.clientHeight < image.height + 80) out.scrollTop = out.scrollHeight;
            });
            wrap.append(image);
            panel.pending.push(['figure', wrap]);
            if (!panel.flushFrame) {
                panel.flushFrame = requestAnimationFrame(() => {
                    panel.flushFrame = 0;
                    this._pythonFlush();
                });
            }
        },

        /** The ways to save a figure, at the pointer (or on the image, from the keyboard). */
        _pythonShowFigureMenu(figure, event) {
            const panel = this._pythonPanel;
            const menu = panel.figureMenu;
            panel.figureMenuFor = figure;
            const title = element('div', 'python-figure-menu-title', fill('pythonFigureMenu', { number: figure.number }));
            menu.setAttribute('aria-label', title.textContent);
            menu.replaceChildren(title, ...FIGURE_FORMATS.map(({ format, label }) => {
                const item = element('button', 'python-figure-menu-item', i18n.t(label));
                item.type = 'button';
                item.dataset.format = format;
                item.setAttribute('role', 'menuitem');
                return item;
            }));
            menu.hidden = false;
            const box = menu.getBoundingClientRect();
            const rect = figure.image.getBoundingClientRect();
            const byPointer = event && (event.clientX || event.clientY);
            const x = byPointer ? event.clientX : rect.left + 12;
            const y = byPointer ? event.clientY : rect.top + 12;
            menu.style.left = `${Math.round(Math.max(4, Math.min(x, globalThis.innerWidth - box.width - 4)))}px`;
            menu.style.top = `${Math.round(Math.max(4, Math.min(y, globalThis.innerHeight - box.height - 4)))}px`;
            menu.querySelector('button')?.focus();
        },

        _pythonHideFigureMenu({ focus = false } = {}) {
            const panel = this._pythonPanel;
            if (!panel || panel.figureMenu.hidden) return;
            panel.figureMenu.hidden = true;
            const image = panel.figureMenuFor?.image;
            panel.figureMenuFor = null;
            if (focus && image?.isConnected) image.focus({ preventScroll: true });
        },

        /**
         * Saves a figure. As PNG it is the image the console shows. As SVG or
         * PDF Python draws it again — after what it is running — if it still
         * has it: it keeps the last few figures, and none across a restart.
         */
        async _pythonSaveFigure(figure, format) {
            const kind = FIGURE_FORMATS.find(entry => entry.format === format);
            if (!kind) return;
            const name = `figure-${figure.number}.${format}`;
            if (format === 'png') {
                try {
                    this._downloadBlob(await fetch(figure.url).then(response => response.blob()), name);
                } catch (err) {
                    this._pythonAppend('error', `${fill('pythonFigureFailed', { number: figure.number, format: 'PNG', message: err?.message || err })}\n`);
                }
                return;
            }
            const engine = this._pythonEngine();
            const said = { number: figure.number, format: format.toUpperCase() };
            if (engine.state === 'running') this._pythonAppend('info', `${fill('pythonFigureWaits', said)}\n`, { force: true });
            let answer;
            try {
                answer = figure.key ? await engine.figureFile(figure.key, format) : { ok: false, gone: true };
            } catch {
                // Python was stopped: its figures went with it.
                answer = { ok: false, gone: true };
            }
            if (answer.ok) this._downloadBlob(new Blob([answer.bytes], { type: kind.type }), name);
            else if (answer.gone) this._pythonAppend('info', `${fill('pythonFigureGone', said)}\n`, { force: true });
            else this._pythonAppend('error', `${fill('pythonFigureFailed', { ...said, message: answer.error?.message || '' })}\n`, { force: true });
        },

        _pythonForgetFigure(url) {
            const panel = this._pythonPanel;
            const at = panel.figureUrls.indexOf(url);
            if (at >= 0) panel.figureUrls.splice(at, 1);
            URL.revokeObjectURL(url);
        },

        _pythonClearConsole({ focus = true } = {}) {
            const panel = this._pythonPanel;
            panel.pending = [];
            this._pythonSetUnseen('');
            panel.output.replaceChildren();
            for (const url of panel.figureUrls) URL.revokeObjectURL(url);
            panel.figureUrls = [];
            // Python lets go of the figures it kept to draw them again.
            this._pythonHideFigureMenu();
            this._pythonEngine().forgetFigures();
            if (focus) panel.input.focus();
        },

        // ─── Variables ────────────────────────────────────────────────────

        _pythonRenderVariables(list) {
            const panel = this._pythonPanel;
            if (!panel) return;
            panel.variables = list || [];
            const rows = [];
            // The handle of a row that can be dragged to a plot; the style
            // sheet draws it, so a name copied from the list is the name.
            const grip = () => {
                const node = element('span', 'python-var-grip');
                node.setAttribute('aria-hidden', 'true');
                return node;
            };
            let anyPlottable = false;
            for (const item of panel.variables) {
                const row = element('tr');
                row.dataset.name = item.name;
                row.dataset.kind = item.kind;
                const plottable = pythonPlottable(item);
                row.title = i18n.t(plottable ? 'pythonVarPlotTooltip' : 'pythonVarInsertTooltip');
                // Dragged to a plot, what is not a signal is told why.
                row.draggable = pythonDraggable(item);
                if (plottable) row.classList.add('python-var-plottable');
                const type = item.dtype ? `${item.type} · ${item.dtype}` : item.type;
                const name = element('td', 'python-var-name');
                // A table is drawn column by column: it unfolds.
                const unfolds = (item.kind === 'frame' || item.kind === 'signals') && item.columns?.length > 0;
                const open = unfolds && panel.expandedVars.has(item.name);
                if (unfolds) {
                    const toggle = element('button', 'python-var-toggle', open ? '▾' : '▸');
                    toggle.type = 'button';
                    toggle.title = i18n.t('pythonVarColumnsTooltip');
                    toggle.setAttribute('aria-label', i18n.t('pythonVarColumnsTooltip'));
                    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
                    name.append(toggle);
                }
                if (plottable) name.append(grip());
                name.append(element('span', 'python-var-label', item.name));
                // A narrow list cuts the type and the value short: each says
                // itself whole under the pointer.
                const typeCell = element('td', 'python-var-type', type);
                typeCell.title = type;
                const valueCell = element('td', 'python-var-value', item.preview || '');
                if (item.preview) valueCell.title = item.preview;
                row.append(name, typeCell, element('td', 'python-var-size', item.size || ''), valueCell);
                if (plottable) anyPlottable = true;
                rows.push(row);
                if (!open) continue;
                for (const column of item.columns) {
                    const child = element('tr', 'python-var-column');
                    child.dataset.name = item.name;
                    child.dataset.column = column.name;
                    child.dataset.kind = 'column';
                    const drawable = pythonPlottable(item, column.name);
                    child.title = i18n.t(drawable ? 'pythonVarPlotTooltip' : 'pythonVarInsertTooltip');
                    child.draggable = pythonDraggable(item, column.name);
                    if (drawable) child.classList.add('python-var-plottable');
                    const columnName = element('td', 'python-var-name');
                    if (drawable) {
                        columnName.append(grip());
                        anyPlottable = true;
                    }
                    columnName.append(element('span', 'python-var-label', column.name));
                    child.append(
                        columnName,
                        element('td', 'python-var-type', column.dtype || ''),
                        element('td', 'python-var-size', Number.isInteger(item.length) ? String(item.length) : ''),
                        element('td', 'python-var-value', ''),
                    );
                    rows.push(child);
                }
                if (item.moreColumns > 0) {
                    const more = element('tr', 'python-var-column python-var-more');
                    const cell = element('td', '', fill('pythonVarMoreColumns', { count: i18n.formatNumber(item.moreColumns) }));
                    cell.colSpan = 4;
                    more.append(cell);
                    rows.push(more);
                }
            }
            panel.tbody.replaceChildren(...rows);
            this._pythonSyncClearVars();
            panel.varsEmpty.hidden = rows.length > 0;
            panel.tbody.parentElement.hidden = rows.length === 0;
            panel.dragHint.hidden = !anyPlottable;
        },

        /**
         * A script put in the editor from outside (a view, a project), in a
         * tab of its own: the scripts already open stay as they are. It is
         * not run. The view or the project holds it, so its tab has no
         * unsaved changes.
         */
        _pythonSetScript(text, name = '') {
            if (!this._pythonIsOffered()) return;
            this._pythonEnsurePanel();
            const value = String(text).replace(/\r\n?/g, '\n');
            const same = this._pythonTabNamed(name || DEFAULT_SCRIPT_NAME);
            if (same && same.code.value === value) {
                this._pythonActivateTab(same.id, { focus: false });
                return;
            }
            this._pythonOpenTab({ name: name || DEFAULT_SCRIPT_NAME, text: value, saved: true, focus: false });
        },

        // ─── The colours of the code ──────────────────────────────────────

        /**
         * Gives a textarea its layer of colours. The layer lies over the
         * textarea and lets every pointer event through; the textarea's own
         * text is transparent while the layer is drawn (`python-coloured`),
         * and comes back if drawing ever fails.
         */
        _pythonAddColours(textarea, wrap) {
            const panel = this._pythonPanel;
            const layer = element('div', 'python-colours');
            layer.setAttribute('aria-hidden', 'true');
            const text = element('div', 'python-colours-text');
            layer.append(text);
            wrap.append(layer);
            const state = { wrap, layer, text, value: null, tokens: [], first: 0, last: -1, lineHeight: 0, padding: null, observer: null };
            panel.colours.set(textarea, state);
            // More of it in view when the panel grows; the scrollbars come and go.
            if (typeof ResizeObserver === 'function') {
                state.observer = new ResizeObserver(() => this._pythonColour(textarea));
                state.observer.observe(textarea);
            }
            this._pythonColour(textarea);
        },

        /**
         * Draws the colours of what a textarea shows now: called after every
         * change of its text and every scroll. The text is scanned whole (a
         * string can open many lines above); only the lines in view, and a
         * margin, are on the page.
         */
        _pythonColour(textarea) {
            const state = this._pythonPanel?.colours.get(textarea);
            if (!state) return;
            try {
                const value = textarea.value;
                const changed = value !== state.value;
                if (changed) {
                    state.value = value;
                    state.tokens = tokenizePython(value);
                }
                if (!state.lineHeight) {
                    const style = getComputedStyle(textarea);
                    const lineHeight = parseFloat(style.lineHeight);
                    // Not laid out yet (the panel is closed): the next call measures.
                    if (!(lineHeight > 0) || !textarea.clientHeight) {
                        state.wrap.classList.remove('python-coloured');
                        state.value = null;
                        return;
                    }
                    state.lineHeight = lineHeight;
                    state.padding = { left: parseFloat(style.paddingLeft) || 0, top: parseFloat(style.paddingTop) || 0 };
                    state.text.style.left = `${state.padding.left}px`;
                    state.text.style.top = `${state.padding.top}px`;
                }
                const { lineHeight } = state;
                const top = textarea.scrollTop;
                const firstInView = Math.max(0, Math.floor((top - state.padding.top) / lineHeight));
                const lastInView = Math.ceil((top + textarea.clientHeight) / lineHeight) + 1;
                if (changed || firstInView < state.first || lastInView > state.last) {
                    const wanted = lineWindow(value, Math.max(0, firstInView - 40), lastInView + 40);
                    state.first = wanted.first;
                    // Past the last line there is nothing more to draw.
                    state.last = wanted.to >= value.length ? Infinity : wanted.last;
                    state.text.replaceChildren(colouredNodes(colourSegments(value, state.tokens, wanted.from, wanted.to)));
                }
                // The part of the textarea that is not its scrollbars.
                state.layer.style.width = `${textarea.clientWidth}px`;
                state.layer.style.height = `${textarea.clientHeight}px`;
                state.text.style.transform = `translate(${-textarea.scrollLeft}px, ${state.first * lineHeight - top}px)`;
                if (state.sections) this._pythonDrawSections(textarea, state);
                state.wrap.classList.add('python-coloured');
            } catch (err) {
                // Text with no colours is still text.
                state.wrap.classList.remove('python-coloured');
                console.warn('[python] colours:', err);
            }
        },

        // ─── The editor's tabs ────────────────────────────────────────────
        //
        // Several scripts are open at once, one per tab; one of them is shown,
        // and it is the one Run, Run section, Run selection, Save and the keys of the editor
        // act on. Each has a textarea of its own, so its text, its caret and
        // its undo stay as they were while another is shown. A tab has unsaved
        // changes while its text is not the text it was opened with or last
        // saved as (`saved`; null when that is not known). The tabs and their
        // text are kept in the browser (TABS_KEY) and open again with the page.
        //
        // The AI layer (src/ai/commands.js) uses _pythonOpenTab, _pythonRunTab,
        // _pythonTabText and _pythonReplaceTabText: an assistant leaves its
        // script in a tab of its own, never in the user's.

        /** The tab shown, or null before the panel is built. */
        _pythonActiveTab() {
            const panel = this._pythonPanel;
            return panel?.tabs.find(tab => tab.id === panel.activeTab) || null;
        },

        _pythonTab(id) {
            return this._pythonPanel?.tabs.find(tab => tab.id === id) || null;
        },

        _pythonTabNamed(name) {
            return this._pythonPanel?.tabs.find(tab => tab.name === name) || null;
        },

        _pythonTabOfArea(area) {
            return this._pythonPanel?.tabs.find(tab => tab.code === area) || null;
        },

        /** Whether a tab (its id, or the tab) has changes not saved to a file. */
        _pythonTabIsDirty(idOrTab) {
            const tab = typeof idOrTab === 'string' ? this._pythonTab(idOrTab) : idOrTab;
            if (!tab) return false;
            return tab.saved === null || tab.code.value !== tab.saved;
        },

        /** The tabs open, in their order: { id, name, active, dirty, length }. */
        _pythonTabs() {
            const panel = this._pythonPanel;
            if (!panel) return [];
            return panel.tabs.map(tab => ({
                id: tab.id,
                name: tab.name,
                active: tab.id === panel.activeTab,
                dirty: this._pythonTabIsDirty(tab),
                length: tab.code.value.length,
            }));
        },

        /**
         * `name`, or, when another tab has it, the first of "name 2.py",
         * "name 3.py"… that none has.
         */
        _pythonFreeName(name, except = null) {
            const taken = new Set((this._pythonPanel?.tabs || []).filter(tab => tab !== except).map(tab => tab.name));
            if (!taken.has(name)) return name;
            const [, stem, ext = ''] = name.match(/^(.*?)(\.[^.]*)?$/);
            const base = stem.replace(/ \d+$/, '') || stem;
            for (let n = 2; ; n++) {
                const candidate = `${base} ${n}${ext}`;
                if (!taken.has(candidate)) return candidate;
            }
        },

        /** A name a tab can have: a file's name without its folders, never empty. */
        _pythonTabName(name) {
            const last = String(name ?? '').split(/[\\/]/).pop().trim();
            return last || DEFAULT_SCRIPT_NAME;
        },

        /** Builds a tab, at the end of the row, not shown. */
        _pythonCreateTab({ name, text = '', saved = '' }) {
            const panel = this._pythonPanel;
            const code = element('textarea', 'python-code');
            code.spellcheck = false;
            code.wrap = 'off';
            code.autocapitalize = 'off';
            code.autocomplete = 'off';
            code.setAttribute('autocorrect', 'off');
            code.value = text;
            const wrap = element('div', 'python-code-wrap');
            wrap.hidden = true;
            wrap.append(code);
            panel.editor.append(wrap);
            const tab = { id: `python-tab-${++panel.tabSeq}`, name, code, wrap, saved, scroll: { top: 0, left: 0 } };
            code.id = `${tab.id}-code`;
            wrap.setAttribute('role', 'tabpanel');
            panel.tabs.push(tab);
            this._pythonAddColours(code, wrap);
            // The rules between the sections of a script, and the band of the
            // one the caret is in: under the text of the layer of colours.
            const colours = panel.colours.get(code);
            colours.sections = { marks: element('div', 'python-sections'), list: [], band: element('div', 'python-section-band'), current: -1, value: null, lineHeight: 0 };
            colours.sections.marks.append(colours.sections.band);
            colours.layer.insertBefore(colours.sections.marks, colours.text);
            this._pythonColour(code);
            this._pythonWireCode(code);
            this._pythonTabTexts(tab);
            return tab;
        },

        _pythonTabTexts(tab) {
            tab.code.placeholder = i18n.t('pythonEditorPlaceholder');
            tab.code.setAttribute('aria-label', `${i18n.t('pythonEditorLabel')} — ${tab.name}`);
        },

        /** The row of tabs, drawn again: a tab per script, then +. */
        _pythonRenderTabs() {
            const panel = this._pythonPanel;
            if (!panel) return;
            const focused = panel.tabList.contains(document.activeElement)
                ? document.activeElement.closest('.python-tab')?.dataset.id : null;
            const nodes = panel.tabs.map(tab => {
                const active = tab.id === panel.activeTab;
                const node = element('div', `python-tab${active ? ' is-active' : ''}`);
                node.dataset.id = tab.id;
                node.setAttribute('role', 'tab');
                node.setAttribute('aria-selected', String(active));
                node.setAttribute('aria-controls', tab.code.id);
                node.tabIndex = active ? 0 : -1;
                const label = element('span', 'python-tab-label', tab.name);
                const mark = element('span', 'python-tab-dirty', '●');
                mark.setAttribute('aria-hidden', 'true');
                const close = element('button', 'python-tab-close', '×');
                close.type = 'button';
                close.tabIndex = -1;
                const closeText = fill('pythonTabCloseTooltip', { name: tab.name });
                close.title = closeText;
                close.setAttribute('aria-label', closeText);
                node.append(label, mark, close);
                tab.node = node;
                tab.markShown = null;
                this._pythonSyncTabMark(tab);
                return node;
            });
            panel.tabList.replaceChildren(...nodes);
            panel.tabAdd.setAttribute('aria-label', i18n.t('pythonTabNewTooltip'));
            if (focused) panel.tabs.find(tab => tab.id === focused)?.node.focus();
            panel.tabs.find(tab => tab.id === panel.activeTab)?.node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        },

        /** The mark of unsaved changes on a tab, after its text changed or it was saved. */
        _pythonSyncTabMark(tab) {
            if (!tab?.node) return;
            const dirty = this._pythonTabIsDirty(tab);
            if (tab.markShown === dirty) return;
            tab.markShown = dirty;
            tab.node.classList.toggle('is-dirty', dirty);
            tab.node.title = dirty ? `${tab.name} — ${i18n.t('pythonTabUnsaved')}` : tab.name;
            // The mark makes the tab wider: the tab shown stays whole in view.
            if (tab.id === this._pythonPanel.activeTab) tab.node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        },

        /** Shows a tab's script. `focus` puts the caret in it, when it can be seen. */
        _pythonActivateTab(id, { focus = true } = {}) {
            const panel = this._pythonPanel;
            const tab = this._pythonTab(id);
            if (!tab) return false;
            const before = this._pythonActiveTab();
            if (before !== tab) {
                // What floats over the script shown belongs to it.
                this._pythonHideCompletion();
                this._pythonHideHelpFloats?.();
                if (before) {
                    before.scroll = { top: before.code.scrollTop, left: before.code.scrollLeft };
                    before.wrap.hidden = true;
                }
                panel.activeTab = tab.id;
                panel.code = tab.code;
                tab.wrap.hidden = false;
                // A textarea that was not displayed lost where it was scrolled to.
                tab.code.scrollTop = tab.scroll.top;
                tab.code.scrollLeft = tab.scroll.left;
                panel.gutterLines = -1;
                this._pythonUpdateGutter();
                this._pythonColour(tab.code);
                this._pythonRenderTabs();
                this._pythonKeepTabs({ now: true });
            }
            if (focus && panel.open && !panel.minimised && !panel.editorHidden) tab.code.focus();
            return true;
        },

        /** The + of the row of tabs: an empty script, with a name no other tab has. */
        _pythonNewTab() {
            return this._pythonOpenTab({ focus: true });
        },

        /**
         * Opens a script in a tab of its own, and returns the tab's id. Its
         * name is `name`, or "name 2.py"… when another tab has it. `saved`:
         * true when the text is also somewhere else (a file, a view), so the
         * tab has no unsaved changes; otherwise a text that is not empty is
         * unsaved. `activate: false` leaves the tab shown as it is.
         *
         * The one tab of an editor nobody wrote in yet (empty, nothing to
         * save) takes the script itself: no empty tab is left beside it.
         */
        _pythonOpenTab({ name = DEFAULT_SCRIPT_NAME, text = '', saved = false, activate = true, focus = false } = {}) {
            const panel = this._pythonEnsurePanel();
            const value = String(text ?? '').replace(/\r\n?/g, '\n');
            const savedText = saved === true ? value : (typeof saved === 'string' ? saved : '');
            const wanted = this._pythonTabName(name);
            const lone = panel.tabs.length === 1 ? panel.tabs[0] : null;
            let tab;
            if (lone && value && !lone.code.value && lone.saved === '') {
                tab = lone;
                tab.name = this._pythonFreeName(wanted, tab);
                tab.saved = savedText;
                this._pythonTabTexts(tab);
                this._pythonPutTabText(tab, value);
                this._pythonRenderTabs();
            } else {
                tab = this._pythonCreateTab({ name: this._pythonFreeName(wanted), text: value, saved: savedText });
                if (!activate) this._pythonRenderTabs();
            }
            if (activate) this._pythonActivateTab(tab.id, { focus });
            this._pythonKeepTabs({ now: true });
            return tab.id;
        },

        /**
         * A .py file opened by the user: in a new tab, or in the tab that
         * already has a file of that name (a browser does not say which
         * folder a file came from: the same name is the same file). That tab
         * takes the file's text, as an edit Ctrl+Z undoes — after asking,
         * when it has unsaved changes.
         */
        async _pythonOpenFile(name, text) {
            const value = String(text ?? '').replace(/\r\n?/g, '\n');
            const fileName = this._pythonTabName(name);
            const same = this._pythonTabNamed(fileName);
            if (!same) return this._pythonOpenTab({ name: fileName, text: value, saved: true, focus: true });
            this._pythonActivateTab(same.id);
            if (same.code.value !== value) {
                if (this._pythonTabIsDirty(same)) {
                    const ok = await Modal.confirm(fill('pythonTabReplaceConfirm', { name: fileName }), {
                        icon: '📂',
                        confirmText: i18n.t('pythonTabReplace'),
                    });
                    if (!ok || !this._pythonTab(same.id)) return same.id;
                    this._pythonActivateTab(same.id);
                }
                same.saved = value;
                this._pythonPutTabText(same, value);
            } else {
                same.saved = value;
                this._pythonSyncTabMark(same);
            }
            this._pythonKeepTabs({ now: true });
            return same.id;
        },

        /**
         * Puts a text in a tab. In the tab shown, as an edit (Ctrl+Z brings
         * the text before back); in one that is not seen, the text is set: an
         * edit there would type into whatever has the focus.
         */
        _pythonPutTabText(tab, text) {
            const panel = this._pythonPanel;
            const shown = tab.id === panel.activeTab && panel.open && !panel.minimised && !panel.editorHidden;
            if (shown) {
                replaceAll(tab.code, text);
            } else {
                tab.code.value = text;
            }
            tab.code.setSelectionRange(0, 0);
            tab.code.scrollTop = 0;
            tab.code.scrollLeft = 0;
            tab.scroll = { top: 0, left: 0 };
            if (tab.id === panel.activeTab) {
                this._pythonUpdateGutter();
                this._pythonColour(tab.code);
            }
            this._pythonSyncTabMark(tab);
        },

        /**
         * Closes a tab — after asking, when it has unsaved changes, unless
         * `force`. The last one closed leaves an empty script.py: the editor
         * always has a tab. Resolves to whether the tab was closed.
         */
        async _pythonCloseTab(id, { force = false } = {}) {
            const panel = this._pythonPanel;
            let tab = this._pythonTab(id);
            if (!tab) return false;
            if (!force && this._pythonTabIsDirty(tab)) {
                const ok = await Modal.confirm(fill('pythonTabCloseConfirm', { name: tab.name }), {
                    icon: '📝',
                    confirmText: i18n.t('pythonTabCloseDiscard'),
                });
                tab = this._pythonTab(id);
                if (!ok || !tab) return false;
            }
            const index = panel.tabs.indexOf(tab);
            const wasActive = tab.id === panel.activeTab;
            if (panel.complete?.textarea === tab.code) this._pythonHideCompletion();
            if (panel.help?.state?.area === tab.code) this._pythonHideHelpFloats?.();
            if (panel.lastArea === tab.code) panel.lastArea = null;
            const colours = panel.colours.get(tab.code);
            colours?.observer?.disconnect();
            panel.colours.delete(tab.code);
            tab.wrap.remove();
            panel.tabs.splice(index, 1);
            if (wasActive) {
                panel.activeTab = null;
                panel.code = null;
                if (!panel.tabs.length) this._pythonCreateTab({ name: DEFAULT_SCRIPT_NAME });
                this._pythonActivateTab(panel.tabs[Math.min(index, panel.tabs.length - 1)].id);
            } else {
                this._pythonRenderTabs();
            }
            this._pythonKeepTabs({ now: true });
            return true;
        },

        /**
         * Runs a tab's script the way Run does, whether it is shown or not.
         * `options` are _pythonRunScript's (`tap`, `answer`).
         */
        _pythonRunTab(id, options = {}) {
            if (!this._pythonTab(id)) return this._pythonRunScript(null, options);
            return this._pythonRunScript(id, options);
        },

        /** A tab's text, or null when no tab has that id. */
        _pythonTabText(id) {
            return this._pythonTab(id)?.code.value ?? null;
        },

        /**
         * Shows a tab and puts `text` in it, as an edit Ctrl+Z undoes while
         * the editor is shown. Resolves to whether the tab is there.
         */
        _pythonReplaceTabText(id, text) {
            const tab = this._pythonTab(id);
            if (!tab) return false;
            if (tab.id !== this._pythonPanel.activeTab) this._pythonActivateTab(tab.id, { focus: false });
            this._pythonPutTabText(tab, String(text ?? '').replace(/\r\n?/g, '\n'));
            this._pythonKeepTabs({ now: true });
            return true;
        },

        /**
         * Keeps the tabs in the browser: at once, or (`now` false) once the
         * typing pauses. A script longer than MAX_DRAFT is not kept; its tab
         * is, empty.
         */
        _pythonKeepTabs({ now = false } = {}) {
            const panel = this._pythonPanel;
            if (!panel) return;
            clearTimeout(panel.tabsTimer);
            panel.tabsTimer = 0;
            const write = () => {
                panel.tabsTimer = 0;
                const tabs = panel.tabs.map(tab => {
                    const text = tab.code.value;
                    if (text.length > MAX_DRAFT) return { name: tab.name, text: '' };
                    const entry = { name: tab.name, text };
                    if (tab.saved === text) entry.saved = true;
                    else if (tab.saved !== null && tab.saved.length <= MAX_DRAFT) entry.saved = tab.saved;
                    return entry;
                });
                const active = Math.max(0, panel.tabs.findIndex(tab => tab.id === panel.activeTab));
                writeLocal(TABS_KEY, JSON.stringify({ active, tabs }));
            };
            if (now) write();
            else panel.tabsTimer = setTimeout(write, 400);
        },

        /** The tabs kept in the browser, open again; or the editor's one script of before tabs. */
        _pythonRestoreTabs() {
            const panel = this._pythonPanel;
            let kept = null;
            try {
                kept = JSON.parse(readLocal(TABS_KEY) || 'null');
            } catch { /* none */ }
            const entries = [];
            if (Array.isArray(kept?.tabs)) {
                for (const item of kept.tabs) {
                    if (!item || typeof item.text !== 'string') continue;
                    const saved = item.saved === true ? item.text : (typeof item.saved === 'string' ? item.saved : null);
                    entries.push({ name: this._pythonTabName(item.name), text: item.text, saved });
                }
            } else {
                const draft = readLocal(DRAFT_KEY);
                if (draft) entries.push({ name: DEFAULT_SCRIPT_NAME, text: draft, saved: '' });
            }
            if (!entries.length) entries.push({ name: DEFAULT_SCRIPT_NAME, text: '', saved: '' });
            for (const entry of entries) {
                this._pythonCreateTab({ ...entry, name: this._pythonFreeName(entry.name) });
            }
            const active = Number.isInteger(kept?.active) ? Math.max(0, Math.min(kept.active, panel.tabs.length - 1)) : 0;
            this._pythonActivateTab(panel.tabs[active].id, { focus: false });
            // Kept under its new key now (_pythonActivateTab wrote it).
            removeLocal(DRAFT_KEY);
            // What was typed just before the page goes is kept too.
            globalThis.addEventListener?.('pagehide', () => {
                if (panel.tabsTimer) this._pythonKeepTabs({ now: true });
            });
        },

        /**
         * The sections of a script (`# %%`): a rule over each mark but one on
         * the first line, and a band behind the section the caret is in. None
         * of it without a mark. They scroll with the text.
         */
        _pythonDrawSections(textarea, state) {
            const sections = state.sections;
            if (sections.value !== state.value || sections.lineHeight !== state.lineHeight) {
                sections.value = state.value;
                sections.lineHeight = state.lineHeight;
                sections.list = scriptSections(state.value);
                const rules = sections.list
                    .filter(section => section.marked && section.line > 1)
                    .map(section => {
                        const rule = element('div', 'python-section-rule');
                        rule.style.top = `${state.padding.top + (section.line - 1) * state.lineHeight}px`;
                        return rule;
                    });
                sections.marks.replaceChildren(sections.band, ...rules);
                sections.current = -1;
            }
            sections.marks.style.transform = `translateY(${-textarea.scrollTop}px)`;
            this._pythonSyncSection(textarea);
        },

        /** The band of the section the caret is in, after the caret moved. */
        _pythonSyncSection(textarea) {
            const state = this._pythonPanel?.colours.get(textarea);
            const sections = state?.sections;
            if (!sections || !state.lineHeight) return;
            if (!sections.list.length) {
                sections.band.hidden = true;
                sections.current = -1;
                return;
            }
            const section = sectionAt(textarea.value, textarea.selectionStart, sections.list);
            if (section.index === sections.current && !sections.band.hidden) return;
            sections.current = section.index;
            sections.band.hidden = false;
            sections.band.style.top = `${state.padding.top + (section.line - 1) * state.lineHeight}px`;
            sections.band.style.height = `${(section.lastLine - section.line + 1) * state.lineHeight}px`;
        },

        // ─── The editor ───────────────────────────────────────────────────

        _pythonUpdateGutter() {
            const panel = this._pythonPanel;
            let lines = 1;
            const text = panel.code.value;
            for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) lines++;
            if (lines !== panel.gutterLines) {
                panel.gutterLines = lines;
                let numbers = '';
                for (let line = 1; line <= lines; line++) numbers += `${line}\n`;
                panel.gutter.textContent = numbers;
            }
            panel.gutter.scrollTop = panel.code.scrollTop;
        },

        _pythonEditorKey(event) {
            const panel = this._pythonPanel;
            const area = panel.code;
            const mod = event.ctrlKey || event.metaKey;
            if (this._pythonCompletionKey(event, area)) return;
            if (this._pythonHelpKey(event, area)) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                if (mod && event.shiftKey) this._pythonRunSection();
                else if (mod) this._pythonRunScript();
                else if (event.shiftKey) this._pythonRunSelection();
                else applyEdit(area, enterEdit(area.value, area.selectionStart, area.selectionEnd));
                return;
            }
            if (event.key === 'Tab' && !mod && !event.altKey) {
                event.preventDefault();
                applyEdit(area, tabEdit(area.value, area.selectionStart, area.selectionEnd, { shift: event.shiftKey }));
                return;
            }
            if (event.key === 'Backspace' && !mod && !event.altKey) {
                const edit = backspaceEdit(area.value, area.selectionStart, area.selectionEnd);
                if (edit) {
                    event.preventDefault();
                    applyEdit(area, edit);
                }
                return;
            }
            // As in VS Code: Alt+↑/↓ moves the lines, Shift+Alt+↑/↓ copies them.
            if (event.altKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                event.preventDefault();
                const up = event.key === 'ArrowUp';
                const lines = event.shiftKey ? copyLinesEdit : moveLinesEdit;
                applyEdit(area, lines(area.value, area.selectionStart, area.selectionEnd, { up }));
                return;
            }
            if (mod && event.key === '/') {
                event.preventDefault();
                applyEdit(area, commentEdit(area.value, area.selectionStart, area.selectionEnd));
                return;
            }
            if (mod && event.key.toLowerCase() === 's') {
                event.preventDefault();
                this._pythonSaveScript();
                return;
            }
            if (mod && event.code === 'Space') {
                event.preventDefault();
                this._pythonComplete(area);
            }
        },

        // ─── The console's input ──────────────────────────────────────────

        _pythonSizeInput() {
            const input = this._pythonPanel.input;
            input.rows = Math.max(1, Math.min(8, input.value.split('\n').length));
        },

        _pythonSetInput(text) {
            const input = this._pythonPanel.input;
            input.value = text;
            this._pythonSizeInput();
            input.setSelectionRange(text.length, text.length);
            this._pythonColour(input);
        },

        _pythonInputKey(event) {
            const panel = this._pythonPanel;
            const area = panel.input;
            const mod = event.ctrlKey || event.metaKey;
            if (this._pythonCompletionKey(event, area)) return;
            if (this._pythonHelpKey(event, area)) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                const atEnd = area.selectionStart === area.value.length && area.selectionEnd === area.value.length;
                if (mod || (!event.shiftKey && atEnd && inputIsComplete(area.value))) this._pythonRunInput();
                else applyEdit(area, enterEdit(area.value, area.selectionStart, area.selectionEnd));
                return;
            }
            if (event.key === 'Tab' && !mod && !event.altKey) {
                event.preventDefault();
                if (!event.shiftKey && area.selectionStart === area.selectionEnd && completionTarget(area.value, area.selectionStart)) {
                    this._pythonComplete(area);
                } else {
                    applyEdit(area, tabEdit(area.value, area.selectionStart, area.selectionEnd, { shift: event.shiftKey }));
                }
                return;
            }
            if (event.key === 'ArrowUp' && !mod && !event.shiftKey && !event.altKey) {
                if (area.value.slice(0, area.selectionStart).includes('\n')) return;
                const entry = panel.history.previous(area.value);
                if (entry === null) return;
                event.preventDefault();
                this._pythonSetInput(entry);
                return;
            }
            if (event.key === 'ArrowDown' && !mod && !event.shiftKey && !event.altKey) {
                if (area.value.slice(area.selectionEnd).includes('\n')) return;
                const entry = panel.history.next(area.value);
                if (entry === null) return;
                event.preventDefault();
                this._pythonSetInput(entry);
                return;
            }
            // Escape empties the line (with the list of names open, it closed
            // the list: _pythonCompletionKey). Ctrl+Z brings the text back.
            if (event.key === 'Escape' && !mod && !event.altKey) {
                event.preventDefault();
                panel.history.reset();
                if (area.value) {
                    replaceAll(area, '');
                    this._pythonSizeInput();
                }
                return;
            }
            if (event.key === 'Backspace' && !mod && !event.altKey) {
                const edit = backspaceEdit(area.value, area.selectionStart, area.selectionEnd);
                if (edit) {
                    event.preventDefault();
                    applyEdit(area, edit);
                }
                return;
            }
            if (mod && event.key.toLowerCase() === 'l') {
                event.preventDefault();
                this._pythonClearConsole();
                return;
            }
            if (mod && event.code === 'Space') {
                event.preventDefault();
                this._pythonComplete(area);
            }
        },

        // ─── Completion ───────────────────────────────────────────────────

        /**
         * After a key typed in the editor or the console: an open list follows
         * what is typed, and a dot typed after a name opens it (`np.` lists
         * what numpy has), as in any editor. Nothing is written for the user:
         * the list is only shown. Ctrl+Space (and Tab, in the console) still
         * asks at any point of a name.
         */
        _pythonCompleteAsTyped(textarea, event) {
            const panel = this._pythonPanel;
            if (panel.complete?.textarea === textarea) {
                this._pythonNarrowCompletion(textarea);
                this._pythonComplete(textarea, { typing: true });
                return;
            }
            if (event?.inputType !== 'insertText' || event.data !== '.') return;
            if (textarea.selectionStart !== textarea.selectionEnd) return;
            if (!dotOpensCompletion(textarea.value, textarea.selectionStart)) return;
            // Following the typing from now on, before the answer is back:
            // what is typed while Python answers asks again, with the longer
            // name, instead of losing the list (an answer for `np.` that comes
            // after `np.li` was typed is dropped). The list itself is shown
            // only once there is something in it.
            panel.complete = { textarea, items: [], index: 0, target: null, byDot: true };
            this._pythonComplete(textarea, { typing: true });
        },

        /**
         * The open list, narrowed at once to what is typed now, while Python
         * is asked again: until its answer is back the list would otherwise
         * still show the names for what was typed before (`x.a` lists `all`,
         * `any`, `astype` after `x.arg`), and Enter or ↓ would pick from them.
         * Where the old answer cannot tell (narrowCompletion), the list waits.
         * A list narrowed to nothing is hidden but keeps following the typing.
         */
        _pythonNarrowCompletion(textarea) {
            const panel = this._pythonPanel;
            const state = panel.complete;
            if (!state || state.textarea !== textarea || !state.target || !state.items.length) return;
            if (textarea.selectionStart !== textarea.selectionEnd) return;
            const now = completionTarget(textarea.value, textarea.selectionStart);
            const items = narrowCompletion(state.items, state.target, now);
            if (!items) return;
            const chosen = state.items[state.index];
            state.items = items;
            state.target = now;
            state.index = Math.max(0, items.indexOf(chosen));
            if (items.length) this._pythonShowCompletion();
            else panel.completion.hidden = true;
        },

        /**
         * Asks Python what can follow the name under the caret, or which keys
         * the subscript being typed can take (`df["` lists the columns). One
         * answer is written; several are listed, after writing what they all
         * share.
         * `typing` is the list following what is typed: it writes nothing.
         */
        async _pythonComplete(textarea, { typing = false } = {}) {
            const panel = this._pythonPanel;
            const asked = completionTarget(textarea.value, textarea.selectionStart);
            const seq = ++panel.completeSeq;
            if (!asked || textarea.selectionStart !== textarea.selectionEnd) {
                this._pythonHideCompletion();
                return;
            }
            // A list the dot opened stays the dot's while it follows the
            // typing; Tab, Ctrl+Space or an arrow make it the user's own.
            const byDot = typing && panel.complete?.textarea === textarea && !!panel.complete.byDot;
            const items = await this._pythonEngine().complete(asked.token);
            if (seq !== panel.completeSeq) return;
            const now = completionTarget(textarea.value, textarea.selectionStart);
            if (!now || now.from !== asked.from || now.token !== asked.token) return;
            if (!items.length || (items.length === 1 && items[0] === asked.token)) {
                this._pythonHideCompletion();
                return;
            }
            if (!typing) {
                if (items.length === 1) {
                    this._pythonHideCompletion();
                    applyEdit(textarea, { from: asked.from, to: asked.to, insert: items[0], start: asked.from + items[0].length, end: asked.from + items[0].length });
                    return;
                }
                const shared = commonPrefix(items);
                if (shared.length > asked.token.length && shared.startsWith(asked.token)) {
                    panel.complete = { textarea, items, index: 0, target: asked };
                    applyEdit(textarea, { from: asked.from, to: asked.to, insert: shared, start: asked.from + shared.length, end: asked.from + shared.length });
                    // The edit's own input event asks again, with the longer name.
                    return;
                }
            }
            // An arrow pressed while the answer was on its way chose a name
            // and made the list the user's: the answer keeps both.
            const current = panel.complete?.textarea === textarea ? panel.complete : null;
            const chosen = current?.index > 0 ? items.indexOf(current.items[current.index]) : -1;
            panel.complete = { textarea, items, index: Math.max(0, chosen), target: asked, byDot: byDot && current?.byDot !== false };
            this._pythonShowCompletion();
        },

        _pythonShowCompletion() {
            const panel = this._pythonPanel;
            const state = panel.complete;
            if (!state) return;
            const list = panel.completion;
            list.replaceChildren(...state.items.map((item, index) => {
                // Of "np.linalg.norm", the list shows "norm"; of df["speed"], the key.
                const node = element('div', 'python-complete-item', completionLabel(item, state.target));
                node.setAttribute('role', 'option');
                node.dataset.index = String(index);
                if (index === state.index) node.classList.add('is-selected');
                return node;
            }));
            list.hidden = false;
            // Under the caret, or over it when there is no room below.
            const point = this._pythonCaretPoint(state.textarea);
            const box = list.getBoundingClientRect();
            const left = Math.max(4, Math.min(point.x, globalThis.innerWidth - box.width - 4));
            const below = point.bottom + box.height + 4 <= globalThis.innerHeight;
            list.style.left = `${Math.round(left)}px`;
            list.style.top = `${Math.round(below ? point.bottom + 2 : Math.max(4, point.top - box.height - 2))}px`;
            list.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
        },

        _pythonHideCompletion() {
            const panel = this._pythonPanel;
            if (!panel) return;
            panel.complete = null;
            panel.completion.hidden = true;
        },

        _pythonAcceptCompletion(index) {
            const panel = this._pythonPanel;
            const state = panel.complete;
            if (!state) return;
            const item = state.items[index ?? state.index];
            const textarea = state.textarea;
            const target = completionTarget(textarea.value, textarea.selectionStart);
            this._pythonHideCompletion();
            if (!item || !target) return;
            applyEdit(textarea, { from: target.from, to: target.to, insert: item, start: target.from + item.length, end: target.from + item.length });
        },

        /** The keys the open list takes for itself. True when it took this one. */
        _pythonCompletionKey(event, textarea) {
            const panel = this._pythonPanel;
            const state = panel.complete;
            if (!state || state.textarea !== textarea) return false;
            // Tab on a list the dot opened — shown, or still on its way — is
            // the Tab it would be without that list: the one answer, or what
            // all share, is written, or the list is the user's; the next Tab
            // takes the name chosen. The same keys give the same text however
            // fast Python answered.
            if (event.key === 'Tab' && state.byDot && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                this._pythonComplete(textarea);
                return true;
            }
            if (panel.completion.hidden) return false;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                state.byDot = false;
                const count = state.items.length;
                state.index = (state.index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
                panel.completion.querySelectorAll('.python-complete-item').forEach((node, index) => {
                    node.classList.toggle('is-selected', index === state.index);
                });
                panel.completion.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
                return true;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
                // The list a dot opened is still there when the name is
                // whole (`np.pi`, with np.piecewise below it): Enter on what
                // is already written closes it and is an Enter.
                const now = completionTarget(textarea.value, textarea.selectionStart);
                if (event.key === 'Enter' && now && state.items[state.index] === textarea.value.slice(now.from, now.to)) {
                    this._pythonHideCompletion();
                    return false;
                }
                event.preventDefault();
                this._pythonAcceptCompletion();
                return true;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                this._pythonHideCompletion();
                return true;
            }
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
                this._pythonHideCompletion();
            }
            return false;
        },

        /** The width of one character of the panel's monospaced text. */
        _pythonCharWidth(style) {
            const panel = this._pythonPanel;
            if (!panel.charWidth) {
                const probe = element('span', 'python-char-probe', '0'.repeat(50));
                probe.style.font = style.font;
                panel.root.append(probe);
                panel.charWidth = probe.getBoundingClientRect().width / 50 || 7.8;
                probe.remove();
            }
            return panel.charWidth;
        },

        /**
         * After a long line, the browser brings the caret of a new line back
         * into view and no further: the first characters stay cut off at the
         * left edge. When the caret's line fits up to the caret, the text
         * goes back to the edge, as in any editor.
         */
        _pythonKeepLeft(textarea) {
            if (!textarea.scrollLeft) return;
            const style = getComputedStyle(textarea);
            const before = textarea.value.slice(0, textarea.selectionEnd);
            const column = before.length - (before.lastIndexOf('\n') + 1);
            const caret = parseFloat(style.paddingLeft) + (column + 3) * this._pythonCharWidth(style);
            if (caret <= textarea.clientWidth) textarea.scrollLeft = 0;
        },

        /** Where the caret of a textarea is on the screen (its text is monospaced and not wrapped). */
        _pythonCaretPoint(textarea) {
            const panel = this._pythonPanel;
            const style = getComputedStyle(textarea);
            const lineHeight = parseFloat(style.lineHeight) || 18;
            this._pythonCharWidth(style);
            const before = textarea.value.slice(0, textarea.selectionStart);
            const lineStart = before.lastIndexOf('\n') + 1;
            const line = before.split('\n').length - 1;
            const rect = textarea.getBoundingClientRect();
            const x = rect.left + parseFloat(style.paddingLeft) + (before.length - lineStart) * panel.charWidth - textarea.scrollLeft;
            const top = rect.top + parseFloat(style.paddingTop) + line * lineHeight - textarea.scrollTop;
            return { x, top, bottom: top + lineHeight };
        },
    });
}
