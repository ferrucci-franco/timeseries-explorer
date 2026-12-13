// The Python logo is the Python Software Foundation's, and stays as it gave it.
//
// The app draws the logo (the two snakes) where it says "this is Python"
// (src/ui/python-logo.js). The PSF's Trademark Usage Policy allows that for
// software that contains the Python programming language, on conditions this
// test keeps anybody from breaking by accident:
//
//   - the unaltered logo: the two shapes and their colours are those of
//     PC/icons/logo.svg in python/cpython, by their digests;
//   - a "™" with it, wherever it is drawn: one function draws it, and nothing
//     else in the app does;
//   - nothing restyles the art (a filter, a fill, a transform…);
//   - the notice of whose trademark it is, in every language and in
//     THIRD_PARTY_LICENSES.md.
//
//   node scripts/test-python-logo.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import translations from '../src/i18n/translations.js';
import { PYTHON_LOGO_SHAPES, PYTHON_LOGO_VIEWBOX, pythonLogo } from '../src/ui/python-logo.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');

// The PSF's file, shape by shape: its colour and the digest of its outline.
{
    const official = [
        ['#366A96', '65a846b939f70b6788fcb7aaeec0851d4bd06f78c2dfbbb468473bba95f45e6a'],
        ['#FFC836', '616e6d885fd5b03059b14dd4f8549910f7aa7652d2c085aa80f93e1798b882f8'],
    ];
    assert.equal(PYTHON_LOGO_SHAPES.length, official.length, 'the two snakes, and nothing else');
    official.forEach(([fill, sha], index) => {
        assert.equal(PYTHON_LOGO_SHAPES[index].fill, fill, `shape ${index + 1} keeps the PSF's colour`);
        assert.equal(digest(PYTHON_LOGO_SHAPES[index].d), sha, `shape ${index + 1} keeps the PSF's outline`);
    });
    // The file's box (238 × 237, moved by its translate(-706 314)).
    assert.equal(PYTHON_LOGO_VIEWBOX, '706 -314 238 237');
}

// What pythonLogo() builds: the art as given, and the mark beside it.
{
    const node = (tag) => ({
        tag,
        className: '',
        textContent: '',
        attributes: {},
        children: [],
        setAttribute(name, value) { this.attributes[name] = String(value); },
        append(...nodes) { this.children.push(...nodes); },
    });
    const before = globalThis.document;
    globalThis.document = { createElement: node, createElementNS: (_ns, tag) => node(tag) };
    try {
        const logo = pythonLogo('somewhere');
        assert.equal(logo.className, 'python-logo somewhere');
        assert.equal(logo.attributes['aria-hidden'], 'true', 'decoration: the control around it has the name');
        const [art, mark] = logo.children;
        assert.equal(logo.children.length, 2);
        assert.equal(art.tag, 'svg');
        assert.equal(art.attributes.viewBox, PYTHON_LOGO_VIEWBOX);
        assert.deepEqual(
            art.children.map(shape => [shape.tag, shape.attributes.d, shape.attributes.fill, shape.attributes['fill-rule']]),
            PYTHON_LOGO_SHAPES.map(shape => ['path', shape.d, shape.fill, 'evenodd']),
            'the shapes of the file, with nothing added',
        );
        assert.deepEqual(Object.keys(art.attributes).sort(), ['class', 'focusable', 'viewBox'], 'no transform, no filter on the art');
        assert.equal(mark.textContent, '™', 'the logo never goes without its mark');
        assert.equal(pythonLogo().className, 'python-logo');
    } finally {
        globalThis.document = before;
    }
}

// Over the sources: one place draws the logo, and nothing restyles it.
{
    const sources = [];
    const walk = (dir) => {
        for (const name of readdirSync(path.join(root, dir))) {
            const file = `${dir}/${name}`;
            if (statSync(path.join(root, file)).isDirectory()) walk(file);
            else if (/\.(js|css|html)$/.test(name)) sources.push(file);
        }
    };
    walk('src');
    sources.push('index.html');

    for (const file of sources) {
        const source = read(file);
        if (file !== 'src/ui/python-logo.js') {
            assert.ok(!source.includes('PYTHON_LOGO_SHAPES'), `${file} draws the logo itself: use pythonLogo(), which adds the ™`);
            for (const shape of PYTHON_LOGO_SHAPES) {
                assert.ok(!source.includes(shape.d.slice(0, 60)), `${file} holds a copy of the logo: use pythonLogo()`);
            }
        }
        // The snake emoji was the icon before the logo: one sign for Python, not two.
        assert.ok(!source.includes('\u{1F40D}'), `${file} still shows the snake emoji for Python`);
        if (!file.endsWith('.css')) continue;
        // A rule that names the art sets its size and nothing else.
        for (const [, selector, body] of source.matchAll(/([^{}]*python-logo-art[^{}]*)\{([^}]*)\}/g)) {
            const properties = body.split(';').map(line => line.split(':')[0].trim()).filter(Boolean);
            for (const property of properties) {
                assert.ok(['display', 'width', 'height'].includes(property), `${file}: "${selector.trim()}" sets ${property} on the logo — it is not ours to restyle`);
            }
        }
        assert.doesNotMatch(source, /python-logo-tm[^{}]*\{[^}]*display\s*:\s*none/, `${file} hides the ™ of the logo`);
    }

    // Each place that says "Python" with an icon uses it.
    for (const file of ['src/app/methods/python-panel-methods.js', 'src/app/methods/ui-methods.js', 'src/ui/python-load-dialog.js']) {
        assert.match(read(file), /pythonLogo\(/, `${file} shows the logo`);
    }
}

// Whose trademark it is: said in the app, in every language, and in the notices.
{
    for (const [language, texts] of Object.entries(translations)) {
        const notice = texts.pythonTrademarkNotice;
        assert.ok(notice, `${language} has the trademark notice`);
        assert.ok(notice.includes('Python Software Foundation'), `${language} names the Foundation`);
        assert.ok(notice.includes('Time Series Explorer'), `${language} says who uses the marks`);
    }
    assert.match(read('src/app/methods/python-panel-methods.js'), /i18n\.t\('pythonTrademarkNotice'\)/, 'the panel shows the notice');
    // Read as one line: the file wraps its paragraphs.
    const notices = read('THIRD_PARTY_LICENSES.md').split(/\s+/).join(' ');
    assert.ok(notices.includes('trademarks or registered trademarks of the Python Software Foundation'), 'THIRD_PARTY_LICENSES.md carries the notice');
    assert.ok(notices.includes('https://www.python.org/psf/trademarks/'), 'and where the policy is');
}

console.log('Python logo tests passed.');
