// How the Assistant panel shows a model's answer (src/ai/chat-text.js):
// LaTeX as models write it becomes Unicode text, lists keep their markers,
// tables become rows of cells, and nothing that is not markup changes
// (prices, snake_case names, products like 2*3).
// Run with `npm run test:ai-chat-text`.
import assert from 'node:assert/strict';
import { latexToText, parseChatText, parseInline } from '../src/ai/chat-text.js';

// Formulas as Gemini wrote them in a real session.
assert.equal(latexToText('\\omega_n \\approx 5.04\\text{ rad/s}'), 'ωₙ ≈ 5.04 rad/s');
assert.equal(latexToText('G(s) = \\frac{K \\omega_n^2}{s^2 + 2\\zeta\\omega_n s + \\omega_n^2}'), 'G(s) = (K ωₙ²)/(s² + 2ζωₙ s + ωₙ²)');
assert.equal(latexToText('3.15 \\times 10^{-14}'), '3.15 × 10⁻¹⁴');
assert.equal(latexToText('39.77\\%'), '39.77%');
assert.equal(latexToText('25^\\circ C'), '25° C');
assert.equal(latexToText('\\frac{1}{2}'), '1/2');
assert.equal(latexToText('\\sqrt{2}'), '√2');
assert.equal(latexToText('x^{ab}'), '^(ab)'.replace('^', 'x^'), 'a superscript Unicode lacks stays readable');

const text = parts => parts.map(p => p.text ?? text(p.parts)).join('');
// Inline math between dollars; money is not math.
assert.equal(text(parseInline('desde $t = 0$ hasta $9.999\\text{ s}$')), 'desde t = 0 hasta 9.999 s');
assert.equal(text(parseInline('cuesta $5 y $10')), 'cuesta $5 y $10');
assert.equal(text(parseInline('\\(\\zeta \\approx 0.3\\)')), 'ζ ≈ 0.3');
// Markup inside markup.
assert.deepEqual(parseInline('**`u`** x'), [{ type: 'strong', parts: [{ type: 'code', text: 'u' }] }, { type: 'text', text: ' x' }]);
assert.deepEqual(parseInline('**bold *it* x**').map(p => p.type), ['strong']);
assert.deepEqual(parseInline('a snake_case_name and 2*3*4'), [{ type: 'text', text: 'a snake_case_name and 2*3*4' }]);
assert.deepEqual(parseInline('*x*').map(p => p.type), ['em']);

// Lists: * - + bullets and numbers, nested by indentation.
const [list] = parseChatText('Métricas:\n* **Final:** $\\approx 2$\n  - sub\n1. uno');
assert.deepEqual(list.lines.map(l => [l.marker, l.indent]), [[null, 0], ['•', 0], ['•', 1], ['1.', 0]]);
assert.equal(text(list.lines[1].parts), 'Final: ≈ 2');

// A table.
const blocks = parseChatText('Picos:\n\n| f (Hz) | A |\n|---|:--:|\n| 50 | 314 |\n| 250 | 12.7 |\n\nFin.');
assert.deepEqual(blocks.map(b => b.type), ['paragraph', 'table', 'paragraph']);
assert.deepEqual(blocks[1].rows.map(r => r.map(text)), [['f (Hz)', 'A'], ['50', '314'], ['250', '12.7']]);

// Code blocks untouched; a display formula on its own lines is one line; rules dropped.
const code = parseChatText('```python\nx = 2*3  # $a$\n```');
assert.deepEqual(code, [{ type: 'code', text: 'x = 2*3  # $a$\n' }]);
const display = parseChatText('$$\n\\zeta = 0.3\n$$\n\n---\n\nok');
assert.deepEqual(display.map(b => b.lines.map(l => text(l.parts))), [['ζ = 0.3'], ['ok']]);

console.log('ai-chat-text: ok');
