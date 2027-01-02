// Data sent by another app ("Open in unditas" in Bloquitos): the rules, with
// no browser (src/app/incoming-data.js, docs/open-from-another-app.md).
//
//   · whose files open with no question: the author's sites, and a page of
//     this computer only when this page is itself served from this computer;
//     whose the user is asked about, and whose are refused;
//   · what an "open" message has to hold, and what is refused;
//   · the name a second file of the same name is opened under;
//   · "ready" carries nothing, and the module and the few lines of index.html
//     that say it first say the same;
//   · a page that is receiving something is busy: no automatic reload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    INCOMING,
    INCOMING_ALLOWED_ORIGINS,
    INCOMING_HASH,
    INCOMING_MAX_TEXT_LENGTH,
    INCOMING_PROTOCOL_VERSION,
    announceReady,
    cleanIncomingName,
    fillText,
    isAllowedSender,
    isAskableOrigin,
    isIncomingMessage,
    isLoopbackHost,
    parseAllowedSites,
    readOpenRequest,
    senderLabel,
    senderStanding,
    shortName,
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
    assert.equal(isAllowedSender(origin, 'www.unditas.com'), false, `the published site does not open what ${origin} sends without a question`);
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

// Any other site: asked about when it can be named and trusted to be itself.
const LIVE = 'www.unditas.com';
assert.equal(senderStanding('https://ferrucci-lab.com', LIVE), 'own');
for (const origin of ['https://app.example', 'https://app.example:8443', 'https://www.unditas.com', 'http://localhost:8888', 'http://127.0.0.1:5000']) {
    assert.equal(senderStanding(origin, LIVE), 'ask', origin);
    assert.equal(senderStanding(origin, LIVE, [origin]), 'allowed', origin);
}
assert.equal(senderStanding('https://sub.app.example', LIVE, ['https://app.example']), 'ask', 'one site allowed is that one alone');
for (const origin of ['http://app.example', 'null', 'file://', '', '*', 'https://app.example/', 'https://app.example/page', 'data:text/html,x', null, undefined, 42]) {
    assert.equal(isAskableOrigin(origin), false, String(origin));
    assert.equal(senderStanding(origin, LIVE, [origin]), 'refused', String(origin));
}
assert.deepEqual(parseAllowedSites('["https://a.example","https://a.example","null","http://b.example",7]'), ['https://a.example']);
for (const stored of [null, '', '{', '{}', '"https://a.example"']) assert.deepEqual(parseAllowedSites(stored), []);

// What a site sends is shown as it is, and changes nothing around it.
assert.equal(fillText('{source} sent {name}', { source: 'a.example', name: "{source} $& $'.csv" }), "a.example sent {source} $& $'.csv");
assert.equal(fillText('{other}', {}), '{other}');
assert.equal(shortName('run.csv'), 'run.csv');
assert.equal([...shortName('x'.repeat(150) + '.csv')].length, 80);
assert.ok(shortName('x'.repeat(150) + '.csv').endsWith('x.csv'));

// ── The messages ────────────────────────────────────────────────────────────
assert.equal(isIncomingMessage({ type: 'unditas:open' }), true);
assert.equal(isIncomingMessage({ type: 'other:open' }), false);
for (const data of [null, undefined, 'unditas:open', 7, {}, { type: 5 }]) assert.equal(isIncomingMessage(data), false);

const open = (patch = {}) => ({ type: INCOMING.open, v: 1, id: 'a1', name: 'Masa_resorte_k.csv', text: 't [s],x [m]\r\n0,1\r\n', ...patch });
assert.deepEqual(readOpenRequest(open()), { ok: true, id: 'a1', name: 'Masa_resorte_k.csv', content: 't [s],x [m]\r\n0,1\r\n', size: 18, columns: null, format: null });
// A Blob in place of the text; the columns that come with it are handed on as they are.
{
    const blob = new Blob(['t,x\n0,1\n']);
    const columns = [Float64Array.of(0), Float64Array.of(1)];
    const read = readOpenRequest(open({ text: undefined, blob, columns }));
    assert.equal(read.ok, true);
    assert.equal(read.content, blob);
    assert.equal(read.size, 8);
    assert.equal(read.columns, columns);
    assert.equal(readOpenRequest(open({ text: undefined, blob: new Blob([]) })).reason, 'invalid', 'an empty one');
    assert.equal(readOpenRequest(open({ text: undefined, blob: { size: 8 } })).reason, 'invalid', 'not a Blob');
    assert.equal(readOpenRequest(open({ text: undefined, columns })).reason, 'invalid', 'columns without the file');
}
// The text is not touched: the byte order mark of a CSV made for Excel stays.
assert.equal(readOpenRequest(open({ text: '\uFEFFt,x\n0,1\n' })).content, '\uFEFFt,x\n0,1\n');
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

// How to read the file, when the sender says it (csv-declared-format.js): checked here, before any question.
assert.deepEqual(readOpenRequest(open({ format: { dates: 'MDY', later: 1 } })).format, { dates: 'MDY' });
assert.equal(readOpenRequest(open({ format: { dates: 'mdy' } })).detail, '"dates" is one of "YMD", "DMY", "MDY"');
assert.equal(refused({ format: { dates: 'mdy' } }, 'format').id, 'a1');

// A name is a name: no folder, no control character.
assert.equal(cleanIncomingName('  run 1.csv '), 'run 1.csv');
assert.equal(cleanIncomingName('../../etc/passwd.csv'), '.._.._etc_passwd.csv');
assert.equal(cleanIncomingName('C:\\data\\run.csv'), 'C:_data_run.csv');
assert.equal(cleanIncomingName('a\u0000b\nc.csv'), 'abc.csv');
assert.equal(cleanIncomingName('run\u202Evsc.exe\u2066.csv'), 'runvsc.exe.csv', 'nothing that reverses the letters');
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

// ── "Ready": to whoever opened the page, carrying nothing ───────────────────
const posted = (run) => {
    const calls = [];
    run({ postMessage: (message, target) => calls.push({ message, target }) });
    return calls;
};
const READY = { type: INCOMING.ready, v: INCOMING_PROTOCOL_VERSION, accepts: ['blob', 'columns'] };
{
    assert.deepEqual(posted(opener => announceReady(opener)), [{ message: READY, target: '*' }]);
    announceReady(null);
    announceReady({ postMessage() { throw new Error('gone'); } });
}

// The lines of index.html that say it before the app's code has loaded say
// the same, and keep what arrives for the app.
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
        assert.deepEqual(calls, posted(opener => announceReady(opener)), `the boot lines and the module agree on ${hostname}`);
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

// ── A site that is not the author's: the question, and the limits ───────────
{
    const { installIncomingDataMethods } = await import('../src/app/methods/incoming-data-methods.js');
    const { INCOMING_MAX_OPEN, INCOMING_MAX_QUEUED, INCOMING_MAX_STRIKES } = await import('../src/app/incoming-data.js');
    const SITE = 'https://app.example';
    const OWN = 'https://ferrucci-lab.com';
    const make = () => {
        class App {}
        installIncomingDataMethods(App);
        const app = new App();
        const log = { asked: [], opened: [], explained: [], sent: [], answers: [] };
        app.files = new Map();
        app._incoming = { requests: new Map(), senders: new Map(), chain: Promise.resolve(), active: 0, waiting: null, notice: null };
        app._formatFileSize = size => `${size} B`;
        let sites = [];
        app._incomingSites = () => sites;
        app._setIncomingSite = (origin, allowed) => { sites = allowed ? [...sites, origin] : sites.filter(site => site !== origin); };
        app._incomingExplain = (key) => { log.explained.push(key); const close = () => {}; close.isOpen = () => false; return close; };
        app._askIncoming = async (request, origin) => {
            log.asked.push(request.id);
            await Promise.resolve();
            const answer = log.answers.shift() || 'no';
            if (answer === 'always') app._setIncomingSite(origin, true);
            return answer !== 'no';
        };
        app._openIncomingFile = async (request, origin) => {
            log.opened.push(request.id);
            app.files.set(request.id, { received: { origin } });
            return `${request.name} (as open here)`;
        };
        log.send = (id, origin = SITE, patch = {}) => app._onIncomingMessage({ origin, source: { postMessage: (message, target) => log.sent.push({ ...message, target }) }, data: open({ id, ...patch }) });
        log.last = id => log.sent.filter(message => message.id === id).at(-1);
        return { app, log };
    };

    {   // Asked, said yes once: asked again. The name it got here is not told.
        const { app, log } = make();
        log.answers.push('once', 'always');
        log.send('a');
        assert.equal(app._incomingBusy(), true, 'an open question is not reloaded away');
        await app._incoming.chain;
        assert.deepEqual(log.last('a'), { type: INCOMING.loaded, id: 'a', name: 'Masa_resorte_k.csv', target: SITE });
        log.send('b');
        log.send('c');
        await app._incoming.chain;
        assert.deepEqual(log.asked, ['a', 'b'], '"always" holds for the one behind it too');
        assert.deepEqual(log.opened, ['a', 'b', 'c']);
        assert.equal(app._incomingBusy(), false);
        // Taken off the list: asked again.
        app._setIncomingSite(SITE, false);
        log.send('d');
        await app._incoming.chain;
        assert.equal(log.last('d').reason, 'denied');
    }
    {   // The author's sites: no question, no limit, and the name it is open under.
        const { app, log } = make();
        for (let i = 0; i < INCOMING_MAX_OPEN + 5; i++) log.send(`o${i}`, OWN);
        await app._incoming.chain;
        assert.equal(log.opened.length, INCOMING_MAX_OPEN + 5);
        assert.equal(log.asked.length, 0);
        assert.equal(log.last('o0').name, 'Masa_resorte_k.csv (as open here)');
        // An id is of one site: another cannot read the answer to it.
        log.send('o0');
        await app._incoming.chain;
        assert.equal(log.last('o0').reason, 'denied');
    }
    {   // A flood: a few wait, the rest are turned down; one no is a no to all of them.
        const { app, log } = make();
        for (let i = 0; i < 60; i++) log.send(`f${i}`);
        assert.equal(log.sent.filter(message => message.reason === 'limit').length, 60 - INCOMING_MAX_QUEUED);
        await app._incoming.chain;
        assert.deepEqual(log.asked, ['f0'], 'one question');
        assert.deepEqual(log.opened, []);
        assert.deepEqual(log.explained, [], 'and no dialog over it');
        assert.equal(log.last('f4').reason, 'denied');
        // It insists: heard no longer after a few refusals.
        for (let i = 0; i < 10; i++) {
            log.send(`g${i}`);
            await app._incoming.chain;
        }
        assert.equal(log.asked.length, INCOMING_MAX_STRIKES);
        assert.equal(log.last('g9').reason, 'denied');
        log.send('own', OWN);
        await app._incoming.chain;
        assert.deepEqual(log.opened, ['own'], 'the other sites are heard as before');
    }
    {   // Messages it cannot read do not open one dialog after another either.
        const { log } = make();
        for (let i = 0; i < 10; i++) log.send(`x${i}`, SITE, { name: 'x.exe' });
        assert.equal(log.explained.length, INCOMING_MAX_STRIKES);
    }
    {   // Always allowed: opened with no question, up to so many; closing one makes room.
        const { app, log } = make();
        app._setIncomingSite(SITE, true);
        for (let i = 0; i < INCOMING_MAX_OPEN + 3; i++) {
            log.send(`n${i}`);
            await app._incoming.chain;
        }
        assert.equal(log.opened.length, INCOMING_MAX_OPEN);
        assert.equal(log.last(`n${INCOMING_MAX_OPEN}`).reason, 'limit');
        app.files.delete('n0');
        log.send('again');
        await app._incoming.chain;
        assert.equal(log.last('again').type, INCOMING.loaded);
        log.send('long', SITE, { text: 'x'.repeat(INCOMING_MAX_TEXT_LENGTH + 1) });
        assert.equal(log.last('long').reason, 'size');
    }
    {   // "Always" is kept in the browser's storage; where there is none, for as long as the page is open.
        class App {}
        installIncomingDataMethods(App);
        const store = new Map();
        const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const use = value => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });
        try {
            use({ getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) });
            new App()._setIncomingSite(SITE, true);
            new App()._setIncomingSite(SITE, true);
            assert.deepEqual([...store], [['unditas.incoming.sites', JSON.stringify([SITE])]]);
            assert.deepEqual(new App()._incomingSites(), [SITE], 'and read by the next page');
            new App()._setIncomingSite(SITE, false);
            assert.deepEqual(new App()._incomingSites(), []);
            use({ getItem() { throw new Error('private'); }, setItem() { throw new Error('private'); } });
            new App()._setIncomingSite(SITE, true);
            assert.deepEqual(new App()._incomingSites(), [SITE]);
            new App()._setIncomingSite(SITE, false);
            assert.deepEqual(new App()._incomingSites(), []);
        } finally {
            if (before) Object.defineProperty(globalThis, 'localStorage', before);
            else delete globalThis.localStorage;
        }
    }
    {   // A format that does not fit the file, found once the user has said yes: said here and there.
        const { app, log } = make();
        app._setIncomingSite(SITE, true);
        app._openIncomingFile = async () => { throw Object.assign(new Error('x'), { reason: 'format', detail: 'why' }); };
        log.send('fmt');
        await app._incoming.chain;
        assert.deepEqual(log.last('fmt'), { type: INCOMING.error, id: 'fmt', reason: 'format', detail: 'why', target: SITE });
        assert.deepEqual(log.explained, ['incomingFormatBody']);
        log.send('bad', SITE, { format: 'csv' });
        assert.equal(log.last('bad').detail, '"format" is not an object');
    }
    {   // No https: refused, and told so.
        const { app, log } = make();
        log.send('h', 'http://app.example');
        assert.deepEqual(log.last('h'), { type: INCOMING.error, id: 'h', reason: 'origin', target: 'http://app.example' });
        assert.deepEqual(log.explained, [], 'nobody was waiting for it');
        await app._incoming.chain;
        assert.deepEqual(log.asked, []);
    }
}

// ── The Help says it, with the words the buttons have ───────────────────────
{
    const { default: translations } = await import('../src/i18n/translations.js');
    for (const [lang, texts] of Object.entries(translations)) {
        for (const key of ['incomingAskOpen', 'incomingAskAlways', 'incomingAskRefuse', 'incomingSitesTitle', 'incomingSitesRemove', 'displaySettingsTitle', 'fileLoadingSettingsTitle']) {
            assert.ok(texts.helpSec2Body.includes(`<b>${texts[key]}</b>`), `${lang}: the Help names "${texts[key]}" as it is on the screen`);
        }
        assert.ok(texts.helpSec2Body.includes('href="https://www.unditas.com/developers/"'), `${lang}: the Help links the developers' page`);
    }
}

console.log('incoming data rules: ok');
