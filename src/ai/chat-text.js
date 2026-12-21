/**
 * A model's answer as the Assistant panel shows it, parsed without the DOM
 * (src/app/methods/ai-chat-methods.js draws it; scripts/test-ai-chat-text.mjs
 * checks it): paragraphs and lines, ```code blocks```, lists, simple tables,
 * `code`, **bold** and *italic*, and the LaTeX that models write for
 * formulas ($\omega_n \approx 5\text{ rad/s}$) turned into plain text with
 * Unicode (ωₙ ≈ 5 rad/s). Never HTML: every piece is text.
 */

const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
    theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
    rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const SYMBOLS = {
    approx: '≈', times: '×', cdot: '·', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠',
    infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', sim: '∼', propto: '∝', partial: '∂',
    nabla: '∇', sum: 'Σ', prod: 'Π', int: '∫', degree: '°', circ: '°', ll: '≪', gg: '≫', equiv: '≡', angle: '∠',
    ldots: '…', cdots: '⋯', dots: '…', quad: ' ', qquad: '  ', ',': ' ', ';': ' ', ':': ' ', '!': '', '%': '%',
    '{': '{', '}': '}', '_': '_', '&': '&', '#': '#', '$': '$', left: '', right: '', big: '', Big: '',
};
const SUPER = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', T: 'ᵀ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ' };

/** A braced group at `i` ({...}, nesting kept) or one character: [content, next index]. */
function group(src, i) {
    while (src[i] === ' ') i += 1;
    if (src[i] !== '{') {
        if (src[i] === '\\') {
            const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
            if (m) return [m[0], i + m[0].length];
        }
        return [src[i] ?? '', i + 1];
    }
    let depth = 0;
    for (let j = i; j < src.length; j += 1) {
        if (src[j] === '\\') { j += 1; continue; }
        if (src[j] === '{') depth += 1;
        else if (src[j] === '}') {
            depth -= 1;
            if (depth === 0) return [src.slice(i + 1, j), j + 1];
        }
    }
    return [src.slice(i + 1), src.length];
}

function scripted(text, map, mark) {
    const chars = [...text];
    if (chars.length && chars.every(c => map[c])) return chars.map(c => map[c]).join('');
    return chars.length === 1 ? `${mark}${text}` : `${mark}(${text})`;
}

/** LaTeX as models write it in an answer, as plain text with Unicode. */
export function latexToText(src) {
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (c === '\\') {
            const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
            if (!m) { out += c; i += 1; continue; }
            const name = m[1];
            i += m[0].length;
            if (['text', 'mathrm', 'mathit', 'mathbf', 'textbf', 'operatorname', 'mathsf', 'boldsymbol', 'bm', 'textrm'].includes(name)) {
                const [inner, next] = group(src, i);
                out += name.startsWith('text') ? inner : latexToText(inner);
                i = next;
            } else if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
                const [num, a] = group(src, i);
                const [den, b] = group(src, a);
                const n = latexToText(num);
                const d = latexToText(den);
                const wrap = s => (/^[\w.ωζαβγδθλμπστφΩ]+$/u.test(s) ? s : `(${s})`);
                out += `${wrap(n)}/${wrap(d)}`;
                i = b;
            } else if (name === 'sqrt') {
                const [inner, next] = group(src, i);
                const t = latexToText(inner);
                out += t.length === 1 ? `√${t}` : `√(${t})`;
                i = next;
            } else if (name === 'hat' || name === 'bar' || name === 'overline' || name === 'tilde' || name === 'vec' || name === 'dot') {
                const [inner, next] = group(src, i);
                out += latexToText(inner) + ({ hat: '\u0302', bar: '\u0304', overline: '\u0305', tilde: '\u0303', vec: '\u20d7', dot: '\u0307' }[name]);
                i = next;
            } else if (GREEK[name]) out += GREEK[name];
            else if (name in SYMBOLS) out += SYMBOLS[name];
            else if (/^[A-Za-z]+$/.test(name) && ['sin', 'cos', 'tan', 'log', 'ln', 'exp', 'max', 'min', 'arg', 'det', 'lim'].includes(name)) out += name;
            else if (name === ' ') out += ' ';
            else out += name;
        } else if (c === '^' || c === '_') {
            const [inner, next] = group(src, i + 1);
            const t = latexToText(inner);
            out += t === '°' || inner === '\\circ' ? '°' : scripted(t, c === '^' ? SUPER : SUB, c);
            i = next;
        } else if (c === '{' || c === '}') {
            i += 1;
        } else if (c === '~') {
            out += ' ';
            i += 1;
        } else {
            out += c;
            i += 1;
        }
    }
    return out;
}

const INLINE = /(`[^`\n]+`|\*\*[^\n]+?\*\*|\$\$[^$\n]+?\$\$|\$[^\s$][^$\n]*?(?<=[^\s\\])\$(?!\d)|\\\([^\n]+?\\\)|(?<![\w*])\*(?![\s*])[^*\n]+?(?<![\s*])\*(?![\w*]))/;

/** A line's text as pieces: { type: 'text' | 'code' | 'strong' | 'em', text } or { type, parts } for strong/em. */
export function parseInline(text) {
    const parts = [];
    let rest = String(text);
    while (rest) {
        const m = INLINE.exec(rest);
        if (!m) { parts.push({ type: 'text', text: rest }); break; }
        if (m.index) parts.push({ type: 'text', text: rest.slice(0, m.index) });
        const token = m[0];
        if (token.startsWith('`')) parts.push({ type: 'code', text: token.slice(1, -1) });
        else if (token.startsWith('**')) parts.push({ type: 'strong', parts: parseInline(token.slice(2, -2)) });
        else if (token.startsWith('$$')) parts.push({ type: 'math', text: latexToText(token.slice(2, -2)) });
        else if (token.startsWith('$')) parts.push({ type: 'math', text: latexToText(token.slice(1, -1)) });
        else if (token.startsWith('\\(')) parts.push({ type: 'math', text: latexToText(token.slice(2, -2)) });
        else parts.push({ type: 'em', parts: parseInline(token.slice(1, -1)) });
        rest = rest.slice(m.index + token.length);
    }
    // Neighbouring text pieces (math is text) joined.
    const joined = [];
    for (const part of parts) {
        const piece = part.type === 'math' ? { type: 'text', text: part.text } : part;
        const last = joined[joined.length - 1];
        if (piece.type === 'text' && last?.type === 'text') last.text += piece.text;
        else joined.push(piece);
    }
    return joined;
}

const BULLET = /^(\s*)([-*+•])\s+(.*)$/;
const NUMBERED = /^(\s*)(\d+[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => parseInline(cell.trim()));
}

/**
 * The answer as blocks: { type: 'code', text } | { type: 'table', rows } |
 * { type: 'paragraph', lines } where each line is { parts, bullet, marker,
 * indent } (a list item has a marker: '•' or its number; indent counts levels).
 */
export function parseChatText(text) {
    const blocks = [];
    // A display formula on its own lines ($$ ... $$ or \[ ... \]) is one line.
    const source = String(text || '')
        .replace(/\$\$\s*\n([^$]+?)\n\s*\$\$/g, (_, math) => `$$${math.replace(/\n/g, ' ')}$$`)
        .replace(/\\\[\s*([\s\S]+?)\s*\\\]/g, (_, math) => `$$${math.replace(/\n/g, ' ')}$$`);
    source.split(/```/).forEach((chunk, index) => {
        if (index % 2 === 1) {
            blocks.push({ type: 'code', text: chunk.replace(/^[\w+-]*\n/, '') });
            return;
        }
        for (const paragraph of chunk.split(/\n{2,}/)) {
            if (!paragraph.trim()) continue;
            const raw = paragraph.split('\n');
            let lines = [];
            const flush = () => { if (lines.length) blocks.push({ type: 'paragraph', lines }); lines = []; };
            for (let k = 0; k < raw.length; k += 1) {
                // A table: a row of |cells|, a rule of dashes, then rows.
                if (TABLE_ROW.test(raw[k]) && TABLE_RULE.test(raw[k + 1] || '')) {
                    flush();
                    const rows = [cells(raw[k])];
                    k += 2;
                    while (k < raw.length && TABLE_ROW.test(raw[k])) { rows.push(cells(raw[k])); k += 1; }
                    k -= 1;
                    blocks.push({ type: 'table', rows });
                    continue;
                }
                const line = raw[k].replace(/^\s*#{1,6}\s+/, '');
                if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) { flush(); continue; }
                const bullet = BULLET.exec(line);
                const numbered = !bullet && NUMBERED.exec(line);
                const item = bullet || numbered;
                if (item) {
                    lines.push({
                        parts: parseInline(item[3]),
                        marker: bullet ? '•' : item[2],
                        indent: Math.min(3, Math.floor(item[1].replace(/\t/g, '    ').length / 2)),
                    });
                } else lines.push({ parts: parseInline(line), marker: null, indent: 0 });
            }
            flush();
        }
    });
    return blocks;
}
