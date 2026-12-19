// The rule a Python without the internet runs under
// (src/python/python-network-lock.js):
//
//   node scripts/test-python-network-lock.mjs
//
// Checked: the Content-Security-Policy of its frame refuses everything by
// default, lets the worker reach only the app, blob: and data:, and the
// package indexes of `pip install` (each by a path, never a whole host or a
// scheme), and lets it compile WebAssembly; an origin that is not one is left
// out of it; the address check the worker's wrappers make agrees; and the
// bootstrap's text, which the worker runs, has its import and nothing of the
// module around it. That a browser applies it — and that pip still installs
// through it — is checked in a browser: scripts/e2e-python-network.mjs and
// scripts/e2e-python-pip.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { PYODIDE_REMOTE_HOST, PYPI_FILES_HOST, PYPI_HOST, pyodideRemote } from '../src/python/pyodide-assets.js';
import { PYTHON_PACKAGE_SOURCES, pythonMayConnect, pythonNetworkPolicy } from '../src/python/python-network-lock.js';

let checks = 0;
const check = (label, fn) => { fn(); checks++; };
const directives = policy => Object.fromEntries(policy.split(';').map(part => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
const ORIGIN = 'https://ferrucci-franco.github.io';

check('the package sources are paths of the three hosts pip uses', () => {
    assert.ok(PYTHON_PACKAGE_SOURCES.length > 0);
    for (const source of PYTHON_PACKAGE_SOURCES) {
        const url = new URL(source);
        assert.equal(url.protocol, 'https:', source);
        assert.ok([PYPI_HOST, PYPI_FILES_HOST, PYODIDE_REMOTE_HOST].includes(url.host), source);
        assert.ok(url.pathname.length > 1 && url.pathname.endsWith('/'), `${source}: a folder, not the whole host`);
    }
    assert.ok(PYTHON_PACKAGE_SOURCES.some(source => `${pyodideRemote('0.0.1')}/x.whl`.startsWith(source)), 'Pyodide\'s published wheels');
});

check('the policy', () => {
    const policy = directives(pythonNetworkPolicy(ORIGIN));
    assert.deepEqual(policy['default-src'], ["'none'"], 'nothing that is not named');
    assert.deepEqual(policy['connect-src'], ["'self'", ORIGIN, 'blob:', 'data:', ...PYTHON_PACKAGE_SOURCES]);
    for (const [name, values] of Object.entries(policy)) {
        for (const value of values) {
            assert.ok(!/^\*|^https?:$|^\*\./.test(value), `${name} ${value}: no wildcard and no bare scheme`);
        }
    }
    for (const name of ['script-src', 'worker-src', 'img-src', 'font-src', 'media-src']) {
        assert.ok(policy[name], `${name} is named`);
        assert.ok(policy[name].every(value => value.startsWith("'") || value === ORIGIN || value === 'blob:' || value === 'data:'), `${name} names only the app`);
    }
    assert.ok(policy['script-src'].includes("'wasm-unsafe-eval'"), 'Pyodide compiles WebAssembly');
    assert.deepEqual(policy['base-uri'], ["'none'"]);
    assert.deepEqual(policy['form-action'], ["'none'"]);
});

check('an origin that is not one is left out', () => {
    for (const bad of ['', 'null', 'file://', 'https://a.b; connect-src *', "https://a.b'", 'https://a.b/path', 'https://a b']) {
        const policy = directives(pythonNetworkPolicy(bad));
        assert.deepEqual(policy['connect-src'].slice(0, 2), ["'self'", 'blob:'], JSON.stringify(bad));
        assert.equal(policy['connect-src'].includes('*'), false);
    }
    assert.deepEqual(directives(pythonNetworkPolicy('http://127.0.0.1:5173'))['connect-src'].slice(0, 2), ["'self'", 'http://127.0.0.1:5173'], 'a dev server');
});

check('what the wrappers let through', () => {
    const yes = [
        `${ORIGIN}/timeseries-explorer/pyodide/numpy.whl`,
        '/timeseries-explorer/pyodide/pyodide.asm.wasm',
        'blob:https://ferrucci-franco.github.io/1234',
        'data:text/plain,hi',
        `https://${PYPI_HOST}/simple/omvdemo/`,
        `https://${PYPI_HOST}/pypi/numpy/json`,
        `https://${PYPI_FILES_HOST}/packages/ab/cd/x-1.0-py3-none-any.whl`,
        `${pyodideRemote('0.28.0')}/x.whl`,
    ];
    const no = [
        'https://example.com/data.csv',
        `https://${PYPI_HOST}/account/login/`,
        `https://upload.${PYPI_HOST}/legacy/`,
        `https://${PYODIDE_REMOTE_HOST}/gh/someone/repo/file.js`,
        `https://${PYPI_FILES_HOST}.evil.example/packages/x`,
        `http://${PYPI_HOST}/simple/x/`,
        'wss://example.com/',
        'https://ferrucci-franco.github.io.evil.example/',
        'ftp://example.com/file',
        'https://[::1:bad/',
    ];
    for (const url of yes) assert.equal(pythonMayConnect(url, ORIGIN), true, url);
    for (const url of no) assert.equal(pythonMayConnect(url, ORIGIN), false, url);
});

check('the bootstrap the worker runs', () => {
    const source = readFileSync(new URL('../src/python/python-network-lock.js', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('function bootstrap('), source.indexOf('// ─── The page\'s side'));
    assert.ok(body.length > 200, 'found');
    assert.equal(/\bimport\s*\(/.test(body), false, 'no import() of its own: a bundler would rewrite it (it is handed one as text)');
    assert.match(source, /'address => imp' \+ 'ort\(address\)'/, 'the import it is handed');
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'securitypolicyviolation']) {
        assert.ok(body.includes(name), `it handles ${name}`);
    }
    // Run as text in the worker: it may name nothing of this module.
    for (const name of ['PYTHON_PACKAGE_SOURCES', 'pythonMayConnect', 'pythonNetworkPolicy', 'PYPI_HOST']) {
        assert.equal(body.includes(name), false, `it does not use ${name}`);
    }
});

console.log(`python network lock: ${checks} checks passed`);
