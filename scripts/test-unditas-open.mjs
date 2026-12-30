// The file developers copy into their own site (public/developers/unditas-open.js),
// with a window made by hand: what openInUnditas answers in each case, and what
// it sends, when. The exchange with the real page is in e2e-open-from-app.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/developers/unditas-open.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/developers/index.html', import.meta.url), 'utf8');
const UNDITAS = 'https://www.unditas.com';

// `there`: Unditas is already open in the tab. `blocked`: the browser opens none.
function make({ there = false, blocked = false } = {}) {
    const timers = new Map();
    let last = 0;
    const listeners = [];
    const tab = {
        closed: false,
        sent: [],
        went: [],
        focus() {},
        postMessage(message, target) { this.sent.push({ message, target }); },
        location: { replace: address => tab.went.push(address) },
    };
    Object.defineProperty(tab.location, 'href', { get() { if (there) throw new Error('another site'); return 'about:blank'; } });
    const opened = [];
    const window = {
        addEventListener: (type, listener) => listeners.push(listener),
        open: (address, name) => { opened.push([address, name]); return blocked ? null : tab; },
    };
    const add = kind => (run, ms) => { timers.set(++last, { kind, run, ms }); return last; };
    const clear = id => timers.delete(id);
    new Function('window', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', source)(window, add('timeout'), clear, add('interval'), clear);
    return {
        window,
        tab,
        opened,
        timers,
        say: (data, { origin = UNDITAS, from = tab } = {}) => listeners.forEach(listener => listener({ origin, source: from, data })),
        fire: kind => [...timers.values()].filter(timer => timer.kind === kind).forEach(timer => timer.run()),
        opens: () => tab.sent.filter(({ message }) => message.type === 'unditas:open'),
    };
}
const reasonOf = promise => promise.then(() => 'opened', error => { assert.ok(error instanceof Error); return error.reason; });

{   // A new tab: sent to #receive; the file goes when Unditas is ready, and only to it.
    const page = make();
    const done = page.window.openInUnditas('run.csv', 't,x\n0,1\n');
    assert.deepEqual(page.opened, [['', 'unditas']], 'no address: what is open in the tab stays');
    assert.deepEqual(page.tab.went, [`${UNDITAS}/#receive`]);
    assert.equal(page.tab.sent.length, 0);
    page.say({ type: 'unditas:ready', v: 1 }, { origin: 'https://evil.example' });
    page.say({ type: 'unditas:ready', v: 1 }, { from: {} });
    assert.equal(page.tab.sent.length, 0, 'not to a page that is not Unditas');
    page.say({ type: 'unditas:ready', v: 1 });
    const [{ message, target }] = page.opens();
    assert.equal(target, UNDITAS, 'addressed to Unditas, never to "*"');
    assert.deepEqual({ ...message, id: '' }, { type: 'unditas:open', v: 1, id: '', name: 'run.csv', text: 't,x\n0,1\n' });
    page.say({ type: 'unditas:ready', v: 1 });
    assert.equal(page.opens().length, 2, 'the page loaded itself again: sent again');
    assert.equal(page.opens()[1].message.id, message.id, 'under the same id, so it is opened once');
    // The user reads the question for as long as they like.
    page.say({ type: 'unditas:received', id: message.id });
    assert.equal([...page.timers.values()].filter(timer => timer.kind === 'timeout').length, 0);
    page.say({ type: 'unditas:loaded', id: message.id, name: 'forged' }, { origin: 'https://evil.example' });
    page.say({ type: 'unditas:loaded', id: 'another', name: 'other.csv' });
    page.say({ type: 'unditas:something-new', id: message.id });
    page.say(null);
    page.say({ type: 'unditas:loaded', id: message.id, name: 'run.csv' });
    assert.deepEqual(await done, { name: 'run.csv' });
    assert.equal(page.timers.size, 0, 'nothing is left running');
    page.say({ type: 'unditas:ready', v: 1 });
    assert.equal(page.opens().length, 2, 'a file that is open is not sent again');
}
{   // Unditas is already there: its page is not loaded again.
    const page = make({ there: true });
    page.window.openInUnditas('run.csv', 't,x\n0,1\n');
    assert.deepEqual(page.tab.went, []);
    assert.deepEqual(page.tab.sent, [{ message: { type: 'unditas:ping', v: 1 }, target: UNDITAS }]);
}
{   // Two files in a row: each has its answer.
    const page = make();
    const first = page.window.openInUnditas('a.csv', 't,x\n0,1\n');
    const second = page.window.openInUnditas('b.csv', 't,x\n0,2\n');
    page.say({ type: 'unditas:ready', v: 1 });
    const [a, b] = page.opens().map(({ message }) => message);
    assert.deepEqual([a.name, b.name], ['a.csv', 'b.csv']);
    assert.notEqual(a.id, b.id);
    page.say({ type: 'unditas:error', id: b.id, reason: 'denied' });
    page.say({ type: 'unditas:loaded', id: a.id, name: 'a.csv' });
    assert.deepEqual(await first, { name: 'a.csv' });
    assert.equal(await reasonOf(second), 'denied');
}
{   // What goes wrong.
    assert.equal(await reasonOf(make({ blocked: true }).window.openInUnditas('a.csv', 't\n0\n')), 'blocked');
    const silent = make();
    const noAnswer = silent.window.openInUnditas('a.csv', 't\n0\n');
    silent.fire('timeout');
    assert.equal(await reasonOf(noAnswer), 'silent');
    assert.equal(silent.timers.size, 0);
    const closed = make();
    const gone = closed.window.openInUnditas('a.csv', 't\n0\n');
    closed.fire('interval');
    closed.tab.closed = true;
    closed.fire('interval');
    assert.equal(await reasonOf(gone), 'closed');
    const plain = make();
    const failed = plain.window.openInUnditas('a.csv', 't\n0\n');
    plain.say({ type: 'unditas:ready', v: 1 });
    plain.say({ type: 'unditas:error', id: plain.opens()[0].message.id });
    assert.equal(await reasonOf(failed), 'failed', 'an error with no reason is still an error');
}
{   // How to read it: sent as given, only when given; what does not fit comes back in words.
    const page = make();
    const format = { delimiter: ';', dates: 'DMY', types: { Code: 'text' } };
    const done = page.window.openInUnditas('a.csv', 't;x\n0;1\n', { format });
    page.say({ type: 'unditas:ready', v: 1 });
    const { message } = page.opens()[0];
    assert.deepEqual(message.format, format);
    page.say({ type: 'unditas:error', id: message.id, reason: 'format', detail: 'there is no column "Code"' });
    const error = await done.catch(e => e);
    assert.equal(error.reason, 'format');
    assert.equal(error.detail, 'there is no column "Code"');
    assert.match(error.message, /format \(there is no column "Code"\)$/);
}
{   // Another copy of Unditas, for tests: its own address, and answers from there alone.
    const page = make();
    const done = page.window.openInUnditas('a.csv', 't\n0\n', { address: 'http://localhost:8000/app/' });
    assert.deepEqual(page.tab.went, ['http://localhost:8000/app/#receive']);
    page.say({ type: 'unditas:ready', v: 1 });
    assert.equal(page.opens().length, 0);
    page.say({ type: 'unditas:ready', v: 1 }, { origin: 'http://localhost:8000' });
    page.say({ type: 'unditas:loaded', id: page.opens()[0].message.id, name: 'a.csv' }, { origin: 'http://localhost:8000' });
    assert.deepEqual(await done, { name: 'a.csv' });
}

// Every reason there is, is on the page and in the words of its "Try it".
const module = readFileSync(new URL('../src/app/incoming-data.js', import.meta.url), 'utf8');
const words = readFileSync(new URL('../public/developers/page.js', import.meta.url), 'utf8');
for (const reason of ['denied', 'limit', 'size', 'origin', 'format', 'invalid', 'version', 'failed']) {
    assert.ok(module.includes(`'${reason}'`), reason);
    assert.ok(html.includes(`<td><code>${reason}</code></td>`), `${reason} is explained on the page`);
}
for (const reason of ['blocked', 'silent', 'closed']) assert.ok(html.includes(`<td><code>${reason}</code></td>`), `${reason} is explained on the page`);
for (const reason of ['blocked', 'silent', 'closed', 'denied', 'limit', 'size', 'origin', 'format', 'invalid', 'version', 'failed']) assert.match(words, new RegExp(`\\b${reason}: '`));

console.log('unditas-open.js: ok');
