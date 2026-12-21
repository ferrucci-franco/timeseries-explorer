// The app's blue against what it sits on meets WCAG 2.2 AA (4.5:1 for
// normal text) in both themes (Codex re-audit B2, 2026-12). White on
// #2196F3 was 3.1:1 on the phone's Select file and Choose signals buttons.
//
//   · --primary-color and --primary-hover under white text (filled buttons);
//   · the primary as a text colour, --primary-text, on each theme's
//     backgrounds;
//   · no rule sets `color: var(--primary-color)` directly any more: text
//     goes through --primary-text, which the dark theme lightens.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const stylesDir = new URL('../src/styles/', import.meta.url);
const base = readFileSync(new URL('base.css', stylesDir), 'utf8');

function block(selector) {
    const start = base.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} is in base.css`);
    return base.slice(start, base.indexOf('\n}', start));
}
function variable(css, name) {
    const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(css);
    assert.ok(match, `${name} is a #rrggbb colour`);
    return match[1];
}
function luminance(hex) {
    const channel = (i) => {
        const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

const root = block(':root');
const light = block('.theme-light');
const dark = block('.theme-dark');
const primary = variable(root, '--primary-color');
const hover = variable(root, '--primary-hover');
const lightText = variable(light, '--primary-text');
const darkText = variable(dark, '--primary-text');
const AA = 4.5;

for (const [label, fg, bg] of [
    ['white on the primary (filled buttons)', '#ffffff', primary],
    ['white on the primary, hovered', '#ffffff', hover],
    ['the primary text on the light background', lightText, variable(light, '--bg-primary')],
    ['the primary text on the light secondary background', lightText, variable(light, '--bg-secondary')],
    ['the primary text on the dark background', darkText, variable(dark, '--bg-primary')],
    ['the primary text on the dark secondary background', darkText, variable(dark, '--bg-secondary')],
    ['the primary text on the dark tertiary background', darkText, variable(dark, '--bg-tertiary')],
]) {
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= AA, `${label}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, under ${AA}:1`);
}

// Text in the primary goes through --primary-text, which the dark theme lightens.
for (const file of readdirSync(stylesDir).filter(name => name.endsWith('.css'))) {
    const css = readFileSync(new URL(file, stylesDir), 'utf8');
    const direct = css.split('\n').map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => /(^|[^-\w])color:\s*var\(--primary-color\)/.test(line));
    assert.deepEqual(direct.map(({ n, line }) => `${file}:${n} ${line.trim()}`), [],
        'a text colour in the primary is written var(--primary-text, var(--primary-color))');
}

// The two phone buttons the audit measured: white on the primary.
const compact = readFileSync(new URL('compact.css', stylesDir), 'utf8');
const placeholder = compact.slice(compact.indexOf('.compact-placeholder-btn {'), compact.indexOf('}', compact.indexOf('.compact-placeholder-btn {')));
assert.match(placeholder, /background: var\(--primary-color\);/);
assert.match(placeholder, /color: #fff;/);

console.log(`UI contrast OK: white on ${primary} ${contrast('#ffffff', primary).toFixed(2)}:1, dark-theme text ${darkText} ${contrast(darkText, variable(dark, '--bg-primary')).toFixed(2)}:1.`);
