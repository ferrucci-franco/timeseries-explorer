// What the Python panel's editor and console decide from text alone: where a
// name being typed starts, whether what was typed can run, how Tab, Enter and
// Backspace move the indentation, which lines "run the line" means, where the
// sections of a script (`# %%`) start and end.
//
// Plain functions of strings and offsets, so scripts/test-python-console.mjs
// checks them without a page. An edit is `{ from, to, insert, start, end }`:
// replace value[from..to) with `insert`, then select [start, end).
// src/app/methods/python-panel-methods.js applies it to the textarea.

export const INDENT = '    ';

// ─── Reading Python just enough ───────────────────────────────────────────

/**
 * What is left open at the end of `text`: brackets, a triple-quoted string, a
 * line that ends with a backslash. Strings and comments are skipped, so a
 * bracket inside one does not count.
 * @param {string} text
 * @returns {{ depth: number, inString: boolean, continued: boolean }}
 */
export function openAtEnd(text) {
    const source = String(text ?? '');
    let depth = 0;
    let quote = '';      // the string being read: ' " ''' or """
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (quote) {
            if (char === '\\') { index += 2; continue; }
            if (source.startsWith(quote, index)) { index += quote.length; quote = ''; continue; }
            // A one-line string that reaches the end of its line was never
            // closed: Python calls that a syntax error, and so will the run.
            if (char === '\n' && quote.length === 1) quote = '';
            index++;
            continue;
        }
        if (char === '#') {
            const end = source.indexOf('\n', index);
            index = end < 0 ? source.length : end;
            continue;
        }
        if (char === '"' || char === "'") {
            const triple = char.repeat(3);
            quote = source.startsWith(triple, index) ? triple : char;
            index += quote.length;
            continue;
        }
        if (char === '(' || char === '[' || char === '{') depth++;
        else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
        index++;
    }
    return {
        depth,
        inString: quote.length === 3,
        continued: /\\[ \t]*$/.test(source),
    };
}

/** `line` without its comment and the spaces before it. */
function codeOf(line) {
    let quote = '';
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (quote) {
            if (char === '\\') index++;
            else if (char === quote) quote = '';
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '#') {
            return line.slice(0, index).trimEnd();
        }
    }
    return line.trimEnd();
}

const opensBlock = line => codeOf(line).endsWith(':');
const leading = line => /^[ \t]*/.exec(line)[0];

/**
 * Whether Enter, in the console's input, runs what is there or goes to a new
 * line — the rule of Python's own console:
 *   · nothing typed: nothing to run;
 *   · a bracket, a triple-quoted string or a backslash left open: a new line;
 *   · one line: runs, unless it opens a block (`for x in y:`);
 *   · several lines with a block among them: runs on an empty last line;
 *   · several plain lines (pasted, say): runs.
 * @param {string} text
 * @returns {boolean}
 */
export function inputIsComplete(text) {
    const source = String(text ?? '');
    if (!source.trim()) return false;
    const open = openAtEnd(source);
    if (open.depth > 0 || open.inString || open.continued) return false;
    const lines = source.split('\n');
    const last = lines[lines.length - 1];
    if (lines.length === 1) return !opensBlock(last);
    const hasBlock = lines.some(line => opensBlock(line) || (line.trim() && leading(line).length > 0));
    if (!hasBlock) return true;
    return last.trim() === '';
}

// ─── pip ──────────────────────────────────────────────────────────────────

const PIP_LINE = /^[%!]?pip3?[ \t]+(\S.*)$/;
const PIP_ACTIONS = new Set(['install', 'list', 'uninstall', 'freeze', 'show', 'download', 'help', '--help', '-h', '--version', '-V']);
// A name, with what may follow it: extras and a version ("pandas[excel]>=2").
const REQUIREMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?(?:\[[A-Za-z0-9._,-]+\])?(?:(?:==|>=|<=|~=|!=|<|>)[A-Za-z0-9.*+!_-]+(?:,(?:==|>=|<=|~=|!=|<|>)[A-Za-z0-9.*+!_-]+)*)?$/;

/**
 * What a line typed in the console asks of pip, or null when it is not a pip
 * command (it is Python, then). `pip install seaborn`, with or without the
 * `%` or `!` a notebook wants before it.
 *
 * @param {string} text
 * @returns {null
 *   | { action: 'install', requirements: string[] }
 *   | { action: 'list' }
 *   | { action: 'invalid', reason: 'nothing' | 'option' | 'name', what: string }
 *   | { action: 'unsupported', what: string }}
 */
export function pipCommand(text) {
    const line = String(text ?? '').trim();
    if (line.includes('\n')) return null;
    const match = PIP_LINE.exec(line);
    if (!match) return null;
    const words = match[1].trim().split(/\s+/);
    const action = words.shift();
    // `pip = 3`, `pip + 1`: a name of the user's, not the command.
    if (!PIP_ACTIONS.has(action)) return null;
    if (action === 'list' || action === 'freeze') return { action: 'list' };
    if (action !== 'install') return { action: 'unsupported', what: action };
    if (!words.length) return { action: 'invalid', reason: 'nothing', what: '' };
    const requirements = [];
    for (const word of words) {
        // Quotes keep a shell from reading ">" as its own: "pandas>=2".
        const bare = word.replace(/^(['"])(.*)\1$/, '$2');
        if (bare.startsWith('-')) return { action: 'invalid', reason: 'option', what: bare };
        if (!REQUIREMENT.test(bare)) return { action: 'invalid', reason: 'name', what: bare };
        requirements.push(bare);
    }
    return { action: 'install', requirements };
}

// ─── Completion ───────────────────────────────────────────────────────────

// A name, and what can follow it on the way to an object: `.name`, or a
// subscript whose key is written out — a string or a whole number. Not a
// call: completing after `f(x).` would mean running `f`.
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_]*`;
const SUBSCRIPT = String.raw`\[[ \t]*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|-?\d+)[ \t]*\]`;
const CHAIN = `${NAME}(?:\\.${NAME}|${SUBSCRIPT})*`;
// … ending at the caret: `np.linalg.no`, `df.`, `df["speed"].me`.
const NAME_TARGET = new RegExp(`${CHAIN}\\.?$`, 'u');
// … or with a key being typed: `df["sp`, `sig['`.
const KEY_TARGET = new RegExp(`(${CHAIN})\\[[ \\t]*(?:(")((?:[^"\\\\\\n]|\\\\.)*)|(')((?:[^'\\\\\\n]|\\\\.)*))$`, 'u');
const NAME_CHAR = /[\p{L}\p{N}_.]/u;
// How far back on its line the caret's expression is looked for.
const TARGET_REACH = 400;

/**
 * What completion is asked about at `caret`, and what its answer replaces:
 *
 * - the dotted name that ends there — `np.ar`, `df.`, and through a subscript
 *   that is written out, `df["speed"].me`: `{ from, to, token }`;
 * - the key being typed in a subscript — `df["sp`, `sig['`: the same, with
 *   `kind: 'key'`, the `head` the key is asked of and the `quote` in use. The
 *   answer is the whole subscript, so `to` takes the closing quote and
 *   bracket when they are already there.
 *
 * Null when there is neither (after a space, a bracket, a number, a call).
 *
 * @param {string} text
 * @param {number} caret
 * @returns {{ from: number, to: number, token: string, kind?: 'key', head?: string, quote?: string } | null}
 */
export function completionTarget(text, caret) {
    const source = String(text ?? '');
    const to = Math.max(0, Math.min(Number(caret) || 0, source.length));
    const lineStart = source.lastIndexOf('\n', to - 1) + 1;
    const start = Math.max(lineStart, to - TARGET_REACH);
    const before = source.slice(start, to);
    // The name must start where it is found: not in the middle of another
    // name or of a number ("3.14", "1e5"), and not after a dot it has no
    // object for ("f(x).real").
    const starts = index => index === 0 ? start === lineStart || !NAME_CHAR.test(source[start - 1]) : !NAME_CHAR.test(before[index - 1]);

    const key = KEY_TARGET.exec(before);
    if (key && starts(key.index)) {
        const quote = key[2] || key[4];
        const typed = key[2] ? key[3] : key[5];
        let end = to;
        if (source[end] === quote) {
            end++;
            if (source[end] === ']') end++;
        }
        return { from: start + key.index, to: end, token: `${key[1]}[${quote}${typed}`, kind: 'key', head: key[1], quote };
    }
    const name = NAME_TARGET.exec(before);
    if (!name || !starts(name.index)) return null;
    return { from: start + name.index, to, token: name[0] };
}

/**
 * Whether `caret` stands in a string or a comment of `text`: the scan of
 * openAtEnd, which also reads a one-line string and a comment as open.
 * @param {string} text
 * @param {number} caret
 * @returns {boolean}
 */
export function inStringOrComment(text, caret) {
    const source = String(text ?? '').slice(0, Math.max(0, Number(caret) || 0));
    let quote = '';
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (quote) {
            if (char === '\\') { index += 2; continue; }
            if (source.startsWith(quote, index)) { index += quote.length; quote = ''; continue; }
            if (char === '\n' && quote.length === 1) quote = '';
            index++;
            continue;
        }
        if (char === '#') {
            const end = source.indexOf('\n', index);
            if (end < 0) return true;
            index = end;
            continue;
        }
        if (char === '"' || char === "'") {
            const triple = char.repeat(3);
            quote = source.startsWith(triple, index) ? triple : char;
            index += quote.length;
            continue;
        }
        index++;
    }
    return !!quote;
}

/**
 * Whether a dot just typed at `caret` opens the list of names by itself, as
 * in any editor: after a name (`np.`, `df["speed"].`), and not in a number
 * (`3.`), a string (`"file.`) or a comment (`# see np.`).
 * @param {string} text
 * @param {number} caret  where the caret is, just after the dot
 * @returns {boolean}
 */
export function dotOpensCompletion(text, caret) {
    const source = String(text ?? '');
    const at = Number(caret) || 0;
    if (at < 2 || source[at - 1] !== '.') return false;
    const target = completionTarget(source, at);
    if (!target || target.kind === 'key') return false;
    return !inStringOrComment(source, at);
}

/**
 * What the list of completions shows for one answer: of "np.linalg.norm",
 * "norm"; of `df["motor speed"]`, the key.
 */
export function completionLabel(item, target) {
    const text = String(item ?? '');
    if (target?.kind === 'key' && text.startsWith(`${target.head}[`) && text.length >= target.head.length + 4) {
        return text.slice(target.head.length + 2, -2);
    }
    return text.slice(text.lastIndexOf('.') + 1);
}

/**
 * The answer for `target` narrowed to what is typed now (`now`), without
 * asking Python: of the names for `x.a`, those that go on with `x.arg`. A list
 * that follows the typing shows its last answer until the next one is back;
 * narrowed at once, it never lists names the text no longer leads to, and a
 * key pressed in between (Enter, ↓, Tab) picks from what is typed.
 *
 * Null when the old answer cannot say: another place, a token that is not a
 * longer one, a new dot, bracket or quote (another object), and the first
 * underscore after a dot or at the start (Python leaves those names out
 * until one is typed). The caller then waits for Python's answer.
 *
 * @param {string[]} items
 * @param {{ from: number, token: string, kind?: string }} target what `items` answer
 * @param {{ from: number, token: string, kind?: string } | null} now
 * @returns {string[] | null}
 */
export function narrowCompletion(items, target, now) {
    if (!target || !now || now.from !== target.from || (now.kind || '') !== (target.kind || '')) return null;
    if (!now.token.startsWith(target.token)) return null;
    const added = now.token.slice(target.token.length);
    if (/[.[\]"'\\]/.test(added)) return null;
    if (now.kind !== 'key') {
        const tail = target.token.slice(target.token.lastIndexOf('.') + 1);
        if (!tail && added.startsWith('_')) return null;
    }
    return items.filter(item => String(item).startsWith(now.token));
}

/** What every one of `items` starts with. */
export function commonPrefix(items) {
    if (!items.length) return '';
    let prefix = String(items[0]);
    for (const item of items) {
        const text = String(item);
        let length = 0;
        while (length < prefix.length && length < text.length && prefix[length] === text[length]) length++;
        prefix = prefix.slice(0, length);
        if (!prefix) break;
    }
    return prefix;
}

// ─── Help ─────────────────────────────────────────────────────────────────

const NAME_PART = /[\p{L}\p{N}_]/u;

/**
 * The name the help is about at `position`: the dotted name the caret (or
 * the pointer) is in, up to the end of the word it is on — on `linspace` of
 * `np.linspace(0, 1)`, "np.linspace"; on `np`, "np". When `position` is on
 * no name, the function whose parentheses it is in (`np.linspace(0, |`).
 * Null when there is neither, or in a key being written (`df["sp`).
 * @param {string} text
 * @param {number} position
 * @returns {{ from: number, to: number, token: string } | null}
 */
export function helpTarget(text, position) {
    const source = String(text ?? '');
    let end = Math.max(0, Math.min(Number(position) || 0, source.length));
    while (end < source.length && NAME_PART.test(source[end])) end++;
    const name = completionTarget(source, end);
    if (name && name.kind !== 'key') {
        const token = name.token.replace(/\.$/, '');
        if (token) return { from: name.from, to: name.from + token.length, token };
    }
    const call = callAt(source, position);
    return call ? { from: call.from, to: call.from + call.callee.length, token: call.callee } : null;
}

/**
 * The call the caret is in, with what is typed of its arguments: of
 * `np.linspace(0, num=|`, `{ callee: 'np.linspace', open: 11, index: 1,
 * keyword: 'num' }` — `index` counts the arguments before the caret's,
 * `keyword` names the one being written as `name=`. The innermost call
 * whose `(` is still open; a bracket inside it (`f(x[1, |`) is not one.
 * Strings and comments are skipped. Null outside any call, or after a
 * call whose function has no name (`f(x)(|`).
 * @param {string} text
 * @param {number} caret
 * @returns {{ callee: string, from: number, open: number, index: number, keyword: string } | null}
 */
export function callAt(text, caret) {
    const source = String(text ?? '').slice(0, Math.max(0, Number(caret) || 0));
    const open = [];   // { char, at, commas, segment }
    let quote = '';
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (quote) {
            if (char === '\\') { index += 2; continue; }
            if (source.startsWith(quote, index)) { index += quote.length; quote = ''; continue; }
            if (char === '\n' && quote.length === 1) quote = '';
            index++;
            continue;
        }
        if (char === '#') {
            const end = source.indexOf('\n', index);
            if (end < 0) return null;
            index = end;
            continue;
        }
        if (char === '"' || char === "'") {
            const triple = char.repeat(3);
            quote = source.startsWith(triple, index) ? triple : char;
            index += quote.length;
            continue;
        }
        if (char === '(' || char === '[' || char === '{') {
            open.push({ char, at: index, commas: 0, segment: index + 1 });
        } else if (char === ')' || char === ']' || char === '}') {
            open.pop();
        } else if (char === ',' && open.length) {
            const last = open[open.length - 1];
            last.commas++;
            last.segment = index + 1;
        }
        index++;
    }
    if (quote) return null;
    let depth = open.length - 1;
    while (depth >= 0 && open[depth].char !== '(') depth--;
    if (depth < 0) return null;
    const call = open[depth];
    const before = completionTarget(source, call.at);
    if (!before || before.kind === 'key' || before.token.endsWith('.')) return null;
    const segment = source.slice(call.segment, depth === open.length - 1 ? source.length : open[depth + 1].at);
    const keyword = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)/u.exec(segment)?.[1] || '';
    return { callee: before.token, from: before.from, open: call.at, index: call.commas, keyword };
}

/**
 * Which of a signature's parameters the argument being written goes to:
 * by its name when it is written `name=`, by its place otherwise (`*args`
 * takes every place after the ones before it). -1 when none does.
 * @param {Array<{ name: string, kind: string }>} params  inspect's kinds
 * @param {number} index  the arguments before it
 * @param {string} [keyword]
 * @returns {number}
 */
export function activeParameter(params, index, keyword = '') {
    const list = Array.isArray(params) ? params : [];
    if (keyword) {
        const named = list.findIndex(param => param.name === keyword && param.kind !== 'POSITIONAL_ONLY' && !param.kind.startsWith('VAR_'));
        if (named >= 0) return named;
        return list.findIndex(param => param.kind === 'VAR_KEYWORD');
    }
    let place = 0;
    for (let at = 0; at < list.length; at++) {
        const kind = list[at].kind;
        if (kind === 'VAR_POSITIONAL') return at;
        if (kind !== 'POSITIONAL_ONLY' && kind !== 'POSITIONAL_OR_KEYWORD') break;
        if (place === index) return at;
        place++;
    }
    return -1;
}

/**
 * `np.linspace?` (or `?np.linspace`), typed in the console as IPython takes
 * it: the name whose help is asked for. Empty for anything else.
 * @param {string} text
 * @returns {string}
 */
export function helpQuery(text) {
    const typed = String(text ?? '').trim();
    const match = /^\?\s*(.+)$/.exec(typed) || /^(.+?)\s*\?$/.exec(typed);
    if (!match) return '';
    const name = match[1].trim();
    const target = completionTarget(name, name.length);
    return target && target.from === 0 && target.kind !== 'key' && target.token === name ? name : '';
}

// ─── Editing ──────────────────────────────────────────────────────────────

function lineBounds(value, start, end = start) {
    const from = value.lastIndexOf('\n', start - 1) + 1;
    // A selection that ends at the start of a line does not include that line.
    const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
    const next = value.indexOf('\n', last);
    return { from, to: next < 0 ? value.length : next };
}

/**
 * Tab: on a caret, spaces up to the next indentation stop; on a selection of
 * lines (or with Shift), the lines move in or out.
 */
export function tabEdit(value, start, end, { shift = false } = {}) {
    const text = String(value ?? '');
    const multiline = text.slice(start, end).includes('\n');
    if (!shift && !multiline) {
        const lineStart = text.lastIndexOf('\n', start - 1) + 1;
        const column = start - lineStart;
        const insert = ' '.repeat(INDENT.length - (column % INDENT.length));
        return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length };
    }
    const { from, to } = lineBounds(text, start, end);
    const lines = text.slice(from, to).split('\n');
    let firstDelta = 0;
    const moved = lines.map((line, index) => {
        let next = line;
        if (shift) {
            const cut = /^(?: {1,4}|\t)/.exec(line)?.[0].length || 0;
            next = line.slice(cut);
        } else if (line.trim()) {
            next = INDENT + line;
        }
        if (index === 0) firstDelta = next.length - line.length;
        return next;
    });
    const insert = moved.join('\n');
    if (start === end) {
        const caret = Math.max(from, start + firstDelta);
        return { from, to, insert, start: caret, end: caret };
    }
    return { from, to, insert, start: from, end: from + insert.length };
}

/** Enter: the new line starts where this one does, one stop further after a colon. */
export function enterEdit(value, start, end) {
    const text = String(value ?? '');
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const before = text.slice(lineStart, start);
    let indent = leading(before);
    const code = codeOf(before);
    if (code.endsWith(':')) indent += INDENT;
    else if (/^[ \t]*(?:return|pass|break|continue|raise)\b/.test(code) && indent.length >= INDENT.length) {
        indent = indent.slice(0, indent.length - INDENT.length);
    }
    const insert = `\n${indent}`;
    return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length };
}

/** Backspace in the indentation takes a whole stop; null leaves it to the browser. */
export function backspaceEdit(value, start, end) {
    if (start !== end) return null;
    const text = String(value ?? '');
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const before = text.slice(lineStart, start);
    if (!before || /[^ ]/.test(before)) return null;
    const cut = before.length % INDENT.length || INDENT.length;
    return { from: start - cut, to: start, insert: '', start: start - cut, end: start - cut };
}

/** Ctrl+/ : comments the lines out, or back in when every one already is. */
export function commentEdit(value, start, end) {
    const text = String(value ?? '');
    const { from, to } = lineBounds(text, start, end);
    const lines = text.slice(from, to).split('\n');
    const real = lines.filter(line => line.trim());
    const all = real.length > 0 && real.every(line => /^[ \t]*#/.test(line));
    const depth = real.reduce((least, line) => Math.min(least, leading(line).length), Infinity);
    const insert = lines.map(line => {
        if (!line.trim()) return line;
        if (all) return line.replace(/^([ \t]*)# ?/, '$1');
        return `${line.slice(0, depth)}# ${line.slice(depth)}`;
    }).join('\n');
    return { from, to, insert, start: from, end: from + insert.length };
}

/**
 * Alt+↑ / Alt+↓, as in VS Code: the lines the selection touches change place
 * with the line above or below, and the selection goes with them. Null at the
 * top or the bottom of the text: there is nowhere to go.
 */
export function moveLinesEdit(value, start, end, { up = false } = {}) {
    const text = String(value ?? '');
    const { from, to } = lineBounds(text, start, end);
    const block = text.slice(from, to);
    if (up) {
        if (from === 0) return null;
        const above = text.lastIndexOf('\n', from - 2) + 1;
        const line = text.slice(above, from - 1);
        const shift = line.length + 1;
        return { from: above, to, insert: `${block}\n${line}`, start: start - shift, end: end - shift };
    }
    if (to >= text.length) return null;
    const next = text.indexOf('\n', to + 1);
    const below = next < 0 ? text.length : next;
    const line = text.slice(to + 1, below);
    const shift = line.length + 1;
    // A selection that ended at the start of the next line ends with the block.
    const last = from + shift + block.length;
    return { from, to: below, insert: `${line}\n${block}`, start: start + shift, end: Math.min(end + shift, last) };
}

/**
 * Shift+Alt+↓ / Shift+Alt+↑, as in VS Code: a copy of the lines the selection
 * touches, under them or over them; the selection is on the copy.
 */
export function copyLinesEdit(value, start, end, { up = false } = {}) {
    const text = String(value ?? '');
    const { from, to } = lineBounds(text, start, end);
    const block = text.slice(from, to);
    if (up) return { from, to: from, insert: `${block}\n`, start, end };
    const shift = block.length + 1;
    return { from: to, to, insert: `\n${block}`, start: start + shift, end: end + shift };
}

// ─── What "run this" means ────────────────────────────────────────────────

/** `code` without the indentation all its lines share. */
export function dedent(code) {
    const lines = String(code ?? '').split('\n');
    const depth = lines.filter(line => line.trim()).reduce((least, line) => Math.min(least, leading(line).length), Infinity);
    if (!Number.isFinite(depth) || depth === 0) return lines.join('\n');
    return lines.map(line => line.slice(Math.min(depth, leading(line).length))).join('\n');
}

/**
 * The code "run selection or line" runs, and where the caret goes after.
 *   · a selection: the lines it touches, whole;
 *   · a caret: its line — and, when that line opens a block or leaves a
 *     bracket open, the lines that belong to it.
 * In both cases without the indentation the lines share, so a piece of a
 * function body runs on its own.
 * @returns {{ code: string, from: number, to: number, next: number }}
 */
export function runTarget(value, start, end) {
    const text = String(value ?? '');
    let { from, to } = lineBounds(text, start, end);
    if (start === end) {
        const first = text.slice(from, to);
        const depth = leading(first).length;
        let cursor = to;
        const takeLine = () => {
            const next = text.indexOf('\n', cursor + 1);
            const lineEnd = next < 0 ? text.length : next;
            const line = text.slice(cursor + 1, lineEnd);
            return { line, lineEnd };
        };
        // A bracket (or a triple-quoted string) left open: up to where it closes.
        let open = openAtEnd(text.slice(from, cursor));
        while ((open.depth > 0 || open.inString || open.continued) && cursor < text.length) {
            cursor = takeLine().lineEnd;
            open = openAtEnd(text.slice(from, cursor));
        }
        // A block: every line after it that is deeper, with the blank ones
        // between them; and what continues it at the same depth (else, except).
        if (opensBlock(text.slice(from, cursor))) {
            let kept = cursor;
            while (cursor < text.length) {
                const { line, lineEnd } = takeLine();
                const inside = leading(line).length > depth;
                const continues = leading(line).length === depth && /^[ \t]*(?:elif|else|except|finally)\b/.test(line);
                if (!line.trim()) { cursor = lineEnd; continue; }
                if (!inside && !continues) break;
                cursor = lineEnd;
                kept = lineEnd;
            }
            cursor = kept;
        }
        to = cursor;
    }
    const code = dedent(text.slice(from, to));
    // The next line that has something to run.
    let next = to;
    while (next < text.length) {
        const lineStart = next + 1;
        const lineEnd = text.indexOf('\n', lineStart);
        const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
        next = lineStart;
        if (line.trim() || lineEnd < 0) break;
        next = lineEnd;
    }
    return { code, from, to, next: Math.min(next, text.length) };
}

// ─── The console's history ────────────────────────────────────────────────

/**
 * What was run from the input line, newest last; ↑ and ↓ walk it. With text
 * on the line, they walk only the entries that start with it: type `x`, and
 * ↑ brings back the lines that began with `x`, most recent first.
 */
export class InputHistory {
    constructor(items = [], limit = 200) {
        this.limit = limit;
        this.items = items.filter(item => typeof item === 'string' && item.trim()).slice(-limit);
        this.reset();
    }

    /** Back to the end: the next ↑ starts a walk of its own. */
    reset() {
        this.position = this.items.length;
        this.draft = '';
        this.prefix = '';
        this.shown = null;
    }

    /** Remembers `text` (not twice in a row) and goes back to the end. */
    add(text) {
        const entry = String(text ?? '').replace(/\s+$/, '');
        if (entry && this.items[this.items.length - 1] !== entry) {
            this.items.push(entry);
            if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
        }
        this.reset();
    }

    /**
     * The entry before that starts with what was typed; `current`, the text
     * on the line, is kept to come back to. Null when there is none further
     * up. A line edited since the last step is something newly typed: the
     * walk starts again from it.
     */
    previous(current) {
        const text = String(current ?? '');
        if (this.position >= this.items.length || text !== this.shown) {
            this.position = this.items.length;
            this.draft = text;
            this.prefix = text;
        }
        for (let at = this.position - 1; at >= 0; at--) {
            const item = this.items[at];
            // The same line twice in a row would look like a key that did nothing.
            if (!item.startsWith(this.prefix) || item === text) continue;
            this.position = at;
            this.shown = item;
            return item;
        }
        return null;
    }

    /**
     * The entry after, of the same walk; what was being typed after the last
     * one. Null when already there, or when the line was edited since.
     */
    next(current) {
        if (this.position >= this.items.length) return null;
        if (current !== undefined && String(current) !== this.shown) {
            this.reset();
            return null;
        }
        for (let at = this.position + 1; at < this.items.length; at++) {
            const item = this.items[at];
            if (!item.startsWith(this.prefix) || item === this.shown) continue;
            this.position = at;
            this.shown = item;
            return item;
        }
        const draft = this.draft;
        this.reset();
        return draft;
    }
}

// ─── Output ───────────────────────────────────────────────────────────────

/**
 * A budget of characters for what one run prints: `take(text)` gives back the
 * part that still fits, and `cut` says the rest was dropped. A loop that
 * prints for ever must not fill the page's memory.
 */
export function outputBudget(limit) {
    let left = limit;
    return {
        cut: false,
        take(text) {
            const value = String(text ?? '');
            if (left <= 0) {
                if (value) this.cut = true;
                return '';
            }
            if (value.length <= left) {
                left -= value.length;
                return value;
            }
            const kept = value.slice(0, left);
            left = 0;
            this.cut = true;
            return kept;
        },
    };
}

/**
 * A piece of the editor as the engine runs it (`target` is runTarget's
 * answer). `code` has empty lines in front, so a traceback counts the
 * editor's lines; `shown` is the editor's text with the piece as it ran,
 * which is what the traceback reads those lines from.
 * @returns {{ code: string, shown: string, firstLine: number, lastLine: number }}
 */
export function pieceOfScript(value, target) {
    const text = String(value ?? '');
    const firstLine = text.slice(0, target.from).split('\n').length;
    return {
        code: '\n'.repeat(firstLine - 1) + target.code,
        shown: text.slice(0, target.from) + target.code + text.slice(target.to),
        firstLine,
        lastLine: firstLine + target.code.split('\n').length - 1,
    };
}

// ─── Sections ─────────────────────────────────────────────────────────────

/** A line that starts a section: `# %%`, `#%%`, with a title or not (Spyder's and VS Code's cells). */
const SECTION_MARK = /^[ \t]*#[ \t]*%%(.*)$/;

/**
 * The sections of a script: the lines from one `# %%` to the next. What is
 * above the first mark, when there is anything, is a section without a mark.
 * None at all without a mark: the script is one piece. Each is
 * `{ from, to, line, lastLine, title, marked }` — [from, to) is its text
 * (the mark's line included, the line break before the next one not), `line`
 * and `lastLine` its first and last lines, counted from 1.
 * @param {string} value
 */
export function scriptSections(value) {
    const text = String(value ?? '');
    const starts = [];
    let offset = 0;
    let line = 1;
    for (const lineText of text.split('\n')) {
        const mark = SECTION_MARK.exec(lineText);
        if (mark) starts.push({ from: offset, line, title: mark[1].trim(), marked: true });
        offset += lineText.length + 1;
        line += 1;
    }
    if (!starts.length) return [];
    const lines = line - 1;
    if (starts[0].from > 0) starts.unshift({ from: 0, line: 1, title: '', marked: false });
    return starts.map((start, index) => {
        const next = starts[index + 1];
        return { ...start, to: next ? next.from - 1 : text.length, lastLine: next ? next.line - 1 : lines };
    });
}

/**
 * The section the caret is in, as runTarget gives a piece of the script (so
 * pieceOfScript takes it): `{ from, to, code, title, index, count, line, lastLine }`.
 * Without a mark the whole script is the section (`count` 0).
 * @param {string} value
 * @param {number} caret
 */
export function sectionAt(value, caret, sections = scriptSections(value)) {
    const text = String(value ?? '');
    if (!sections.length) {
        return { from: 0, to: text.length, code: text, title: '', index: 0, count: 0, line: 1, lastLine: text.split('\n').length };
    }
    let index = 0;
    sections.forEach((section, at) => { if (section.from <= caret) index = at; });
    const section = sections[index];
    return {
        from: section.from,
        to: section.to,
        code: text.slice(section.from, section.to),
        title: section.title,
        index,
        count: sections.length,
        line: section.line,
        lastLine: section.lastLine,
    };
}
