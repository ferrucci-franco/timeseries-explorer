// The colours of Python text, decided from the text alone.
//
// The panel's editor and console input are plain <textarea>s: what is typed,
// selected, undone and read by a screen reader is the browser's own. The
// colours are a layer drawn under the text (python-panel-methods.js), and this
// module says what to colour: comments, strings, numbers, keywords, the
// names Python comes with, the name a `def` or a `class` gives, decorators.
//
// A scanner, not a parser: one pass over the characters, no backtracking, so a
// script of any length costs what its length costs and a line being typed —
// an open string, half a number — never throws. What is inside an f-string's
// braces is coloured as the string it is in.
//
// Pure: the tests run it without a browser.

/** The kinds of token; a token's kind is an index into this list. */
export const TOKEN_KINDS = Object.freeze([
    'comment',
    'string',
    'number',
    'keyword',
    'constant',
    'builtin',
    'definition',
    'decorator',
]);

const KIND = Object.freeze(Object.fromEntries(TOKEN_KINDS.map((name, index) => [name, index])));

const KEYWORDS = new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
    'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass',
    'raise', 'return', 'try', 'while', 'with', 'yield',
]);

const CONSTANTS = new Set(['True', 'False', 'None']);

// Keywords only where a statement starts: `match x:` and `case 1:`, but not
// `match = 3` or `re.match(...)`.
const SOFT_KEYWORDS = new Set(['match', 'case']);

const BUILTINS = new Set([
    'abs', 'all', 'any', 'ascii', 'bin', 'bool', 'bytearray', 'bytes', 'callable', 'chr', 'classmethod', 'complex',
    'dict', 'dir', 'divmod', 'enumerate', 'filter', 'float', 'format', 'frozenset', 'getattr', 'hasattr', 'hash',
    'help', 'hex', 'id', 'input', 'int', 'isinstance', 'issubclass', 'iter', 'len', 'list', 'map', 'max', 'min',
    'next', 'object', 'oct', 'open', 'ord', 'pow', 'print', 'property', 'range', 'repr', 'reversed', 'round', 'set',
    'setattr', 'slice', 'sorted', 'staticmethod', 'str', 'sum', 'super', 'tuple', 'type', 'vars', 'zip',
    'ArithmeticError', 'AssertionError', 'AttributeError', 'Exception', 'FileNotFoundError', 'ImportError',
    'IndexError', 'KeyError', 'KeyboardInterrupt', 'LookupError', 'MemoryError', 'ModuleNotFoundError', 'NameError',
    'NotImplementedError', 'OSError', 'OverflowError', 'RuntimeError', 'StopIteration', 'SyntaxError', 'TypeError',
    'ValueError', 'ZeroDivisionError',
]);

const NAME = /[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)[jJ]?/y;
const DECORATOR = /@[ \t]*[\p{L}_][\p{L}\p{N}_.]*/uy;
// The letters that can stand before a string's quote: r, b, f, u, t, and pairs.
const STRING_PREFIX = /^(?:[rRbBfFuUtT]|[rR][bBfFtT]|[bBfFtT][rR])$/;
// After `match` or `case`: something that is not an assignment or a call of a
// plain name, on a line that ends with a colon.
const SOFT_REST = /^[ \t]+(?![=.,)\]:])[^\n]*:[ \t]*(?:#[^\n]*)?(?:\n|$)/;

/**
 * The tokens of `source`, in order, three numbers each: where it starts,
 * where it ends, and its kind (an index into TOKEN_KINDS). Text between
 * tokens has no colour of its own.
 *
 * @param {string} source
 * @returns {number[]}
 */
export function tokenizePython(source) {
    const text = String(source ?? '');
    const length = text.length;
    const tokens = [];
    let at = 0;
    // Nothing but spaces since the line began.
    let lineStart = true;
    // The next name is the one a `def` or a `class` gives.
    let naming = false;

    const stringEnd = quoteAt => {
        const quote = text[quoteAt];
        if (text[quoteAt + 1] === quote && text[quoteAt + 2] === quote) {
            const closing = quote + quote + quote;
            let from = quoteAt + 3;
            for (;;) {
                const found = text.indexOf(closing, from);
                if (found < 0) return length;
                let slashes = 0;
                while (found - 1 - slashes >= quoteAt + 3 && text[found - 1 - slashes] === '\\') slashes++;
                if (slashes % 2 === 0) return found + 3;
                from = found + 1;
            }
        }
        let index = quoteAt + 1;
        while (index < length) {
            const char = text[index];
            if (char === '\\') {
                index += 2;
                continue;
            }
            if (char === quote) return index + 1;
            // An open string ends with its line.
            if (char === '\n') return index;
            index++;
        }
        return length;
    };

    while (at < length) {
        const char = text[at];
        if (char === '\n') {
            lineStart = true;
            naming = false;
            at++;
            continue;
        }
        if (char === ' ' || char === '\t' || char === '\r' || char === '\f') {
            at++;
            continue;
        }
        if (char === '#') {
            const end = text.indexOf('\n', at);
            const to = end < 0 ? length : end;
            tokens.push(at, to, KIND.comment);
            at = to;
            continue;
        }
        if (char === '"' || char === "'") {
            const to = stringEnd(at);
            tokens.push(at, to, KIND.string);
            at = to;
            lineStart = false;
            naming = false;
            continue;
        }
        NAME.lastIndex = at;
        const name = NAME.exec(text);
        if (name) {
            const word = name[0];
            const end = at + word.length;
            const next = text[end];
            if ((next === '"' || next === "'") && STRING_PREFIX.test(word)) {
                const to = stringEnd(end);
                tokens.push(at, to, KIND.string);
                at = to;
                lineStart = false;
                naming = false;
                continue;
            }
            if (naming) {
                tokens.push(at, end, KIND.definition);
                naming = false;
            } else if (KEYWORDS.has(word)) {
                tokens.push(at, end, KIND.keyword);
                naming = word === 'def' || word === 'class';
            } else if (CONSTANTS.has(word)) {
                tokens.push(at, end, KIND.constant);
            } else if (lineStart && SOFT_KEYWORDS.has(word) && SOFT_REST.test(text.slice(end, end + 400))) {
                tokens.push(at, end, KIND.keyword);
            } else if (BUILTINS.has(word) && text[at - 1] !== '.') {
                tokens.push(at, end, KIND.builtin);
            }
            at = end;
            lineStart = false;
            continue;
        }
        NUMBER.lastIndex = at;
        const number = NUMBER.exec(text);
        if (number && number[0]) {
            tokens.push(at, at + number[0].length, KIND.number);
            at += number[0].length;
            lineStart = false;
            naming = false;
            continue;
        }
        if (char === '@' && lineStart) {
            DECORATOR.lastIndex = at;
            const decorator = DECORATOR.exec(text);
            if (decorator) {
                tokens.push(at, at + decorator[0].length, KIND.decorator);
                at += decorator[0].length;
                lineStart = false;
                continue;
            }
        }
        at++;
        lineStart = false;
        naming = false;
    }
    return tokens;
}

/**
 * The text from `from` to `to` as pieces, each with the kind that colours it
 * ('' for none): what a layer of <span>s is built from. A token that starts
 * before `from` or ends after `to` gives the part inside.
 *
 * @param {string} text
 * @param {number[]} tokens from tokenizePython(text)
 * @param {number} [from]
 * @param {number} [to]
 * @returns {[string, string][]}
 */
export function colourSegments(text, tokens, from = 0, to = text.length) {
    const start = Math.max(0, Math.min(from, text.length));
    const end = Math.max(start, Math.min(to, text.length));
    const pieces = [];
    // The first token that ends after `start`.
    let low = 0;
    let high = tokens.length / 3;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (tokens[middle * 3 + 1] <= start) low = middle + 1;
        else high = middle;
    }
    let at = start;
    for (let index = low * 3; index < tokens.length && tokens[index] < end; index += 3) {
        const tokenFrom = Math.max(tokens[index], start);
        const tokenTo = Math.min(tokens[index + 1], end);
        if (tokenFrom > at) pieces.push(['', text.slice(at, tokenFrom)]);
        if (tokenTo > tokenFrom) pieces.push([TOKEN_KINDS[tokens[index + 2]], text.slice(tokenFrom, tokenTo)]);
        at = Math.max(at, tokenTo);
    }
    if (at < end) pieces.push(['', text.slice(at, end)]);
    return pieces;
}

/**
 * The lines of `text` from line `first` (0-based) up to, not including, line
 * `last`: where they start and end in the text. The end is after the last
 * line's line break, or the end of the text.
 *
 * @returns {{ from: number, to: number, first: number, last: number }}
 */
export function lineWindow(text, first, last) {
    let line = 0;
    let from = 0;
    while (line < first) {
        const next = text.indexOf('\n', from);
        if (next < 0) break;
        from = next + 1;
        line++;
    }
    const firstLine = line;
    let to = from;
    while (line < last) {
        const next = text.indexOf('\n', to);
        if (next < 0) {
            to = text.length;
            line++;
            break;
        }
        to = next + 1;
        line++;
    }
    return { from, to, first: firstLine, last: line };
}

/**
 * What the console shows for code it ran: the code's pieces, with the prompt
 * that stands before each of its lines (">>> " on the first, "... " after).
 *
 * @param {string} code
 * @returns {[string, string][]}
 */
export function echoSegments(code) {
    const text = String(code ?? '');
    const pieces = [['prompt', '>>> ']];
    for (const [kind, piece] of colourSegments(text, tokenizePython(text))) {
        const lines = piece.split('\n');
        lines.forEach((line, index) => {
            if (index) pieces.push(['', '\n'], ['prompt', '... ']);
            if (line) pieces.push([kind, line]);
        });
    }
    return pieces;
}
