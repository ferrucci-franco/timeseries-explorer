// Data sent by another app ("Open in unditas" in Bloquitos): the rules, with
// no browser (src/app/incoming-data.js, docs/open-from-another-app.md).
//
//   · whose messages are read: the author's sites, and a page of this
//     computer only when this page is itself served from this computer;
//   · what an "open" message has to hold, and what is refused;
//   · the name a second file of the same name is opened under;
//   · "ready" is said to the sites that may send, and to nobody else — by the
//     module and by the few lines of index.html that say it first;
//   · a page that is receiving something is busy: no automatic reload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    INCOMING,
    INCOMING_ALLOWED_ORIGINS,
    INCOMING_HASH,
    INCOMING_PROTOCOL_VERSION,
    announceReady,
    cleanIncomingName,
    isAllowedSender,
    isIncomingMessage,
    isLoopbackHost,
    readOpenRequest,
    senderLabel,
    uniqueIncomingName,
} from '../src/app/incoming-data.js';

// ── Whose messages are read ─────────────────────────────────────────────────
assert.deepEqual([...INCOMING_ALLOWED_ORIGINS], ['https://ferrucci-lab.com', 'https://www.ferrucci-lab.com']);
for (const own of ['www.unditas.com', 'localhost', '']) {
    assert.equal(isAllowedSender('https://ferrucci-lab.com', own), true);
    assert.equal(isAllowedSender('https://www.ferrucci-lab.com', own), true);
}
for (const origin of [
    'http://ferrucci-lab.com',              // not https
    'https://ferrucci-lab.com.evil.example',
    'https://evil.example/ferrucci-lab.com',
    'https://sub.ferrucci-lab.com',
    'https://ferrucci-lab.com:8443',
    'https://www.unditas.com',              // not even the page's own site
    'http://localhost:8000',
    'http://127.0.0.1:5173',
    'null', '', '*', null, undefined, 42,
]) {
    assert.equal(isAllowedSender(origin, 'www.unditas.com'), false, `the published site does not listen to ${origin}`);
}
// A development server or a test, on this computer, listens to this computer.
for (const own of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(isAllowedSender('http://localhost:8000', own), true);
    assert.equal(isAllowedSender('http://127.0.0.1:41234', own), true);
    assert.equal(isAllowedSender('https://evil.example', own), false);
    assert.equal(isAllowedSender('file://', own), false);
}
assert.equal(isLoopbackHost('localhost.evil.example'), false);
assert.equal(senderLabel('https://ferrucci-lab.com'), 'ferrucci-lab.com');
assert.equal(senderLabel('http://localhost:8000'), 'localhost:8000');

// ── The messages ────────────────────────────────────────────────────────────
assert.equal(isIncomingMessage({ type: 'unditas:open' }), true);
assert.equal(isIncomingMessage({ type: 'other:open' }), false);
for (const data of [null, undefined, 'unditas:open', 7, {}, { type: 5 }]) assert.equal(isIncomingMessage(data), false);

const open = (patch = {}) => ({ type: INCOMING.open, v: 1, id: 'a1', name: 'Masa_resorte_k.csv', text: 't [s],x [m]\r\n0,1\r\n', ...patch });
assert.deepEqual(readOpenRequest(open()), { ok: true, id: 'a1', name: 'Masa_resorte_k.csv', text: 't [s],x [m]\r\n0,1\r\n' });
// The text is not touched: the byte order mark of a CSV made for Excel stays.
assert.equal(readOpenRequest(open({ text: '\uFEFFt,x\n0,1\n' })).text, '\uFEFFt,x\n0,1\n');
for (const name of ['run.txt', 'run.TSV', 'a b (2).dat', 'k = 2.5.csv']) assert.equal(readOpenRequest(open({ name })).ok, true, name);

const refused = (patch, reason = 'invalid') => {
    const read = readOpenRequest(open(patch));
    assert.equal(read.ok, false, JSON.stringify(patch));
    assert.equal(read.reason, reason, JSON.stringify(patch));
    return read;
};
refused({ type: 'unditas:ping' });
refused({ v: undefined });
refused({ v: '1' });
refused({ v: 0 });
refused({ v: 1.5 });
// A message made for a newer page says so: the page is to be reloaded.
refused({ v: INCOMING_PROTOCOL_VERSION + 1 }, 'version');
assert.equal(refused({ id: '' }).id, '');
refused({ id: 12 });
refused({ id: 'x'.repeat(101) });
refused({ name: '' });
refused({ name: 'curves' });            // no extension: which reader?
refused({ name: 'curves.mat' });        // a text is not a MAT file
refused({ name: 'curves.parquet' });
refused({ name: 'x'.repeat(200) + '.csv' });
refused({ name: 7 });
refused({ text: '' });
refused({ text: '  \n ' });
refused({ text: new Uint8Array(4) });
// The id of a refused request is given back when there is one, so the sender
// knows which.
assert.equal(refused({ name: 'curves.mat' }).id, 'a1');
assert.deepEqual(readOpenRequest(null), { ok: false, id: '', reason: 'invalid' });

// A name is a name: no folder, no control character.
assert.equal(cleanIncomingName('  run 1.csv '), 'run 1.csv');
assert.equal(cleanIncomingName('../../etc/passwd.csv'), '.._.._etc_passwd.csv');
assert.equal(cleanIncomingName('C:\\data\\run.csv'), 'C:_data_run.csv');
assert.equal(cleanIncomingName('a\u0000b\nc.csv'), 'abc.csv');
assert.equal(readOpenRequest(open({ name: 'dir/run.csv' })).name, 'dir_run.csv');

// ── A second file of the same name ──────────────────────────────────────────
assert.equal(uniqueIncomingName('Masa.csv', []), 'Masa.csv');
assert.equal(uniqueIncomingName('Masa.csv', ['Otra.csv', 'Masa.mat']), 'Masa.csv');
assert.equal(uniqueIncomingName('Masa.csv', ['Masa.csv']), 'Masa (2).csv');
assert.equal(uniqueIncomingName('Masa.csv', ['Masa.csv', 'Masa (2).csv']), 'Masa (3).csv');
// A place that was freed is taken again.
assert.equal(uniqueIncomingName('Masa.csv', ['Masa (2).csv']), 'Masa.csv');
assert.equal(uniqueIncomingName('Masa.csv', ['Masa.csv', 'Masa (3).csv']), 'Masa (2).csv');
assert.equal(uniqueIncomingName('k = 2.5.csv', ['k = 2.5.csv']), 'k = 2.5 (2).csv');
assert.equal(uniqueIncomingName('Masa.csv', new Set(['Masa.csv'])), 'Masa (2).csv');

// ── "Ready": to the sites that may send, and to nobody else ─────────────────
const posted = (run) => {
    const calls = [];
    run({ postMessage: (message, target) => calls.push({ message, target }) });
    return calls;
};
const READY = { type: INCOMING.ready, v: INCOMING_PROTOCOL_VERSION };
{
    const calls = posted(opener => announceReady(opener, 'www.unditas.com'));
    assert.deepEqual(calls.map(call => call.target), [...INCOMING_ALLOWED_ORIGINS], 'the published site names each site');
    for (const call of calls) assert.deepEqual(call.message, READY, 'and the message carries nothing');
    assert.deepEqual(posted(opener => announceReady(opener, 'localhost')).map(call => call.target), ['*'], 'a local page cannot know a local sender\'s port');
    announceReady(null, 'www.unditas.com');
    announceReady({ postMessage() { throw new Error('gone'); } }, 'www.unditas.com');
}

// The lines of index.html that say it before the app's code has loaded say
// the same, to the same sites, and keep what arrives for the app.
{
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const match = html.match(/<script id="incoming-boot">([\s\S]*?)<\/script>/);
    assert.ok(match, 'index.html says "ready" before the app starts');
    assert.ok(html.indexOf('id="incoming-boot"') < html.indexOf('src="app.js"'), 'before the app\'s code');
    const boot = new Function('window', match[1]);
    const run = ({ hostname = 'www.unditas.com', protocol = 'https:', search = '', opener = true } = {}) => {
        const calls = [];
        const listeners = [];
        const window = {
            location: { hostname, protocol, search },
            addEventListener: (type, listener) => listeners.push({ type, listener }),
        };
        window.opener = opener === true ? { postMessage: (message, target) => calls.push({ message, target }) } : opener;
        boot(window);
        return { calls, listeners, window };
    };
    for (const hostname of ['www.unditas.com', 'localhost', '127.0.0.1']) {
        const { calls, window } = run({ hostname });
        assert.deepEqual(calls, posted(opener => announceReady(opener, hostname)), `the boot lines and the module agree on ${hostname}`);
        assert.deepEqual(window.__unditasIncoming.queue, []);
    }
    // Nobody opened the page, the guide's frame, a page opened from the disk: nothing.
    for (const options of [{ opener: null }, { search: '?demo&lang=fr' }, { protocol: 'file:' }]) {
        const { calls, listeners, window } = run(options);
        assert.equal(calls.length, 0, JSON.stringify(options));
        assert.equal(listeners.length, 0);
        assert.equal(window.__unditasIncoming, undefined);
    }
    // What arrives is kept as it came (the app decides whose it reads), a handful at most.
    const { listeners, window } = run();
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0].type, 'message');
    assert.equal(window.__unditasIncoming.listener, listeners[0].listener);
    const event = { origin: 'https://ferrucci-lab.com', data: { type: INCOMING.open, v: 1, id: 'a', name: 'a.csv', text: 't\n0\n' } };
    listeners[0].listener(event);
    listeners[0].listener({ origin: 'https://ferrucci-lab.com', data: 'not ours' });
    listeners[0].listener({ origin: 'https://ferrucci-lab.com', data: { type: 'other' } });
    listeners[0].listener({ origin: 'https://ferrucci-lab.com', data: null });
    assert.deepEqual(window.__unditasIncoming.queue, [event]);
    for (let i = 0; i < 50; i++) listeners[0].listener(event);
    assert.equal(window.__unditasIncoming.queue.length, 8);
}

assert.equal(INCOMING_HASH, '#receive');

// ── A page that is receiving something is not reloaded under it ─────────────
{
    const { installVersionCheckMethods } = await import('../src/app/methods/version-check-methods.js');
    const { installIncomingDataMethods } = await import('../src/app/methods/incoming-data-methods.js');
    class App {}
    installVersionCheckMethods(App);
    installIncomingDataMethods(App);
    const app = new App();
    app.files = new Map();
    const previousDocument = globalThis.document;
    globalThis.document = { querySelector: () => null };
    try {
        assert.equal(app._versionCheckBusy(), false, 'nothing open, nothing coming');
        app._incoming = { active: 0, waiting: null };
        assert.equal(app._versionCheckBusy(), false, 'a page that only listens is not busy');
        app._incoming.waiting = { timer: 0 };
        assert.equal(app._versionCheckBusy(), true, 'a page opened to receive something waits for it');
        app._incoming.waiting = null;
        app._incoming.active = 1;
        assert.equal(app._versionCheckBusy(), true, 'a file being opened is busy');
        app._incoming.active = 0;
        globalThis.__unditasIncoming = { queue: [{}] };
        assert.equal(app._versionCheckBusy(), true, 'and so is one that arrived before the app took it');
        globalThis.__unditasIncoming.queue.length = 0;
        assert.equal(app._versionCheckBusy(), false);
    } finally {
        delete globalThis.__unditasIncoming;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
}

console.log('incoming data rules: ok');
