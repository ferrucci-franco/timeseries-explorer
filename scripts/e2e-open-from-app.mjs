// "Open in unditas": another app of the author hands a file to this one, in a
// real browser (docs/open-from-another-app.md).
//
//   node scripts/e2e-open-from-app.mjs        (`npm run e2e:open-from-app`)
//
// The app is served at its published address, https://www.unditas.com, and a
// page at https://ferrucci-lab.com does what Bloquitos does: it opens unditas
// in a tab called `unditas`, waits for "ready", sends the text of a CSV and
// its name. Neither site is reached: the browser's requests for them are
// answered here (the app by the Vite server, the sender by a page of this
// script), and every other request is refused.
//
//   · the file opens as the same CSV picked by hand does: the same names,
//     units, objects and values, to the last bit, under the name it was sent
//     with, and nothing is plotted; the address keeps no trace of it;
//   · it arrives while the app's code is still loading, and is not lost;
//   · sent again, the page is not reloaded and the file already open stays:
//     the second is `name (2).csv`, also after the sender itself was reloaded;
//   · a request sent twice is opened once; one this version cannot read is
//     refused, with a sentence here and an answer there;
//   · a page of another site opens nothing before the user says yes: once, or
//     always, which Settings lists and takes back; a flood of files is one
//     question; a page with no https address is refused, and says why;
//   · the developers' page opens its sample with the very file it offers, its
//     example works as it is written, in an app served from the user's
//     computer, and a CSV is read the way the page says, or the way the app
//     says (`format`), in memory and in memory-saving mode alike;
//   · a page opened to receive says so while it waits, says that nothing
//     came when nothing comes, and takes what comes late;
//   · opened to receive by a page it cannot hear: one sentence, at once;
//   · Reload says there is no file to read, instead of asking for one;
//   · memory-saving mode, and the phone layout.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, devices } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';
import { INCOMING_WAIT_MS } from '../src/app/methods/incoming-data-methods.js';

const UNDITAS = 'https://www.unditas.com';
const SENDER = 'https://ferrucci-lab.com';
const STRANGER = 'https://stranger.example';
const PLAIN = 'http://plain.example';
const LOCAL = 'http://localhost:8050';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
// Every page here gets its files through route.fetch (below), which keeps its
// connections to this server open between requests. Node closes one that has
// been idle for 5 s; a request sent on it at that very moment fails with
// ECONNRESET, a module of the app is missing and the page never starts. It
// happened when a page was opened some 5 s after the one before had loaded
// (about one run in three). So this server keeps its idle connections for the
// whole run, and a request that still fails is sent again.
server.httpServer.keepAliveTimeout = 10 * 60 * 1000;
const viteUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
const unanswered = [];
const browser = await chromium.launch();
const shots = process.env.SHOTS_DIR;
const shot = async (page, name) => {
    if (!shots) return;
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/${name}.png` });
};

// What Bloquitos does, in a page. `window.next` is the message the button
// sends; `window.silent` makes it open the tab and send nothing.
const SENDER_PAGE = `<!doctype html><meta charset="utf-8"><title>sender</title>
<button id="go">Open in unditas</button>
<script>
const UNDITAS = ${JSON.stringify(UNDITAS)};
window.log = [];
window.next = null;
let tab = null;
addEventListener('message', (event) => {
    if (event.origin !== UNDITAS || event.source !== tab) return;
    window.log.push(event.data);
    if (event.data.type === 'unditas:ready' && window.next && !window.silent) {
        tab.postMessage(window.next, UNDITAS);
        window.next = null;
    }
});
document.getElementById('go').addEventListener('click', () => {
    // The tab of an earlier click if it is still there (the page in it is
    // not touched), a new one otherwise.
    tab = window.open('', 'unditas');
    let fresh = false;
    try { void tab.location.href; fresh = true; } catch (e) { /* another site's page: unditas is there */ }
    if (fresh) tab.location.replace(UNDITAS + '/#receive');
    else tab.postMessage({ type: 'unditas:ping', v: 1 }, UNDITAS);
});
</script>`;

// An app that did what the developers' page says: its example, as written there.
const developersFile = name => readFileSync(new URL(`../public/developers/${name}`, import.meta.url), 'utf8');
const OFFERED = developersFile('unditas-open.js');
const LOCAL_PAGE = `<!doctype html><meta charset="utf-8"><title>app</title>
${developersFile('index.html').match(/<pre>([\s\S]*?)<\/pre>/)[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')}`;

// A CSV as Bloquitos writes one for a sweep: a byte order mark, quoted
// headers "k = 10 N/m.x [m]", CRLF.
function sweepCsv({ rows = 2001, values = [2.5, 10, 17.5], gain = 1 } = {}) {
    const signals = [['x', 'm'], ['v', 'm/s'], ['F', 'N'], ['Gain', '']];
    const head = ['t [s]'];
    for (const k of values) for (const [name, unit] of signals) head.push(`k = ${k} N/m.${name}${unit ? ` [${unit}]` : ''}`);
    const lines = [head.map(cell => `"${cell}"`).join(',')];
    for (let i = 0; i < rows; i++) {
        const t = i * 0.005;
        const row = [String(+t.toPrecision(10))];
        values.forEach((k, a) => signals.forEach((_, b) => row.push(String(+(gain * Math.exp(-t * (a + 1)) * Math.cos(t * k * (b + 1))).toPrecision(10)))));
        lines.push(row.join(','));
    }
    return `\uFEFF${lines.join('\r\n')}`;
}

async function newContext(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, ...options });
    const refused = [];
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === UNDITAS) {
            // A page of the app's own files: asking again changes nothing.
            let response = null;
            let why = '';
            for (let attempt = 0; attempt < 3 && !response; attempt++) {
                response = await route.fetch({ url: `${viteUrl}${url.pathname}${url.search}` }).catch((error) => {
                    why = String(error?.message || error).split('\n')[0];
                    return null;
                });
            }
            // Said at the end if the run fails: a page that lacks a file
            // does not start, and the check that waits for it only times out.
            if (!response && !/closed|disposed/i.test(why)) unanswered.push(`${url.pathname}: ${why}`);
            return response ? route.fulfill({ response }) : route.abort().catch(() => {});
        }
        if (url.origin === SENDER || url.origin === STRANGER || url.origin === PLAIN) return route.fulfill({ contentType: 'text/html', body: SENDER_PAGE });
        if (url.origin === LOCAL) return route.fulfill(url.pathname === '/unditas-open.js' ? { contentType: 'text/javascript', body: OFFERED } : { contentType: 'text/html', body: LOCAL_PAGE });
        if (url.origin === viteUrl) return route.continue();
        refused.push(url.origin);
        return route.abort();
    });
    // The Vite client's socket has no server at that address: one that opens
    // and says nothing, so the client neither complains nor reloads the page.
    await context.routeWebSocket(/^wss?:\/\/www\.unditas\.com\//, () => {});
    // Did the file arrive before the app's code had run?
    await context.addInitScript(() => {
        if (window.location.hostname !== 'www.unditas.com') return;
        window.addEventListener('message', (event) => {
            if (event.data?.type === 'unditas:open' && window.__arrivedBeforeApp === undefined) window.__arrivedBeforeApp = !window.app;
        });
    });
    return { context, refused };
}

const ready = page => page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 120000 });
const watch = (page, errors) => page.on('pageerror', error => errors.push(error.message));

/** Every file that is open: its name, where it came from, its signals. */
const files = page => page.evaluate(() => [...window.app.files].map(([id, entry]) => {
    const data = window.app.plotManager.files.get(id).data;
    const variables = {};
    for (const [name, variable] of Object.entries(data.variables)) {
        const facts = {};
        for (const [key, value] of Object.entries(variable)) if (['string', 'number', 'boolean'].includes(typeof value)) facts[key] = value;
        variables[name] = { facts, values: variable.data ? Array.from(variable.data) : null };
    }
    return {
        name: window.app._fileDisplayName(entry),
        lazy: !!data._duckdb,
        received: entry.received?.origin || null,
        objects: Object.keys(data.tree?._children || {}),
        variables,
    };
}));
// DuckDB, which reads the file picked by hand, notes the column each signal
// came from; only a file that stays in DuckDB is ever asked for it.
const factsOf = ({ _duckdbCol, ...facts }) => facts;
const sameFile = (actual, expected, label) => {
    assert.deepEqual(actual.objects, expected.objects, `${label}: the objects`);
    assert.deepEqual(Object.keys(actual.variables), Object.keys(expected.variables), `${label}: the signals`);
    for (const [name, variable] of Object.entries(expected.variables)) {
        assert.deepEqual(factsOf(actual.variables[name].facts), factsOf(variable.facts), `${label}: ${name}, name and unit`);
        const values = actual.variables[name].values;
        assert.equal(values.length, variable.values.length, `${label}: ${name}, length`);
        for (let i = 0; i < values.length; i++) if (!Object.is(values[i], variable.values[i])) assert.fail(`${label}: ${name}[${i}] is ${values[i]}, expected ${variable.values[i]}`);
    }
};
const traces = page => page.evaluate(() => [...window.app.plotManager.plots.values()].reduce((sum, plot) => sum + plot.traces.length, 0));
const dialogText = page => page.evaluate(() => [...document.querySelectorAll('.modal-overlay .modal-message')].map(node => node.textContent));
// A closed dialog leaves the page a moment later: gone before the next one is read.
const closeDialog = async (page) => {
    await page.locator('.modal-overlay button').last().click();
    await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
};
const types = page => page.evaluate(() => window.log.map(message => message.type));
const answerTo = (page, id, type) => page.waitForFunction(([wantId, wantType]) => window.log.find(message => message.id === wantId && message.type === wantType), [id, type], { timeout: 120000 })
    .then(handle => handle.jsonValue());

/** Press the sender's button; returns the unditas tab when it opens a new one. */
async function press(sender, { message = null, silent = false, expectTab = false } = {}) {
    await sender.evaluate(([next, quiet]) => { window.next = next; window.silent = quiet; }, [message, silent]);
    if (!expectTab) {
        await sender.locator('#go').click();
        return null;
    }
    const [tab] = await Promise.all([sender.context().waitForEvent('page'), sender.locator('#go').click()]);
    return tab;
}
const openMessage = (id, name, text, patch = {}) => ({ type: 'unditas:open', v: 1, id, name, text, ...patch });

/** The button again, the file sent as a Blob, with its numbers already read (`change`, in the page, spoils them). */
async function pressColumns(sender, id, name, text, change = '') {
    await sender.evaluate(([id, name, text, change]) => {
        const lines = text.split('\r\n');
        let columns = lines[0].split('","').map(() => new Float64Array(lines.length - 1));
        for (let i = 1; i < lines.length; i++) lines[i].split(',').forEach((cell, c) => { columns[c][i - 1] = cell === '' ? NaN : Number(cell); });
        if (change === 'none') columns = undefined;
        else if (change) new Function('columns', change)(columns);
        window.next = { type: 'unditas:open', v: 1, id, name, blob: new Blob([text]), columns };
        window.silent = false;
    }, [id, name, text, change]);
    await sender.locator('#go').click();
}

const NAME = 'Masa_resorte_k.csv';
const csv = sweepCsv();
const errors = [];

try {
    // ── The same CSV, picked by hand ────────────────────────────────────────
    const { context, refused } = await newContext();
    const byHand = await context.newPage();
    watch(byHand, errors);
    await byHand.goto(`${UNDITAS}/`);
    await ready(byHand);
    assert.equal(await byHand.evaluate(() => window.__unditasIncoming), undefined, 'a page nobody opened listens to nobody');
    await byHand.setInputFiles('#file-input', { name: NAME, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await byHand.waitForFunction(() => window.app.files.size === 1 && !document.getElementById('file-loading-overlay'));
    const [expected] = await files(byHand);
    assert.equal(expected.name, NAME);
    assert.deepEqual(expected.objects.slice().sort(), ['k = 10 N/m', 'k = 17.5 N/m', 'k = 2.5 N/m'], 'one object for each value of the parameter');
    assert.equal(expected.variables['k = 10 N/m.x'].facts.description, '[m]', 'with its unit');
    await byHand.close();

    // ── 1. The button: unditas opens with the file in it ────────────────────
    const sender = await context.newPage();
    watch(sender, errors);
    await sender.goto(`${SENDER}/bloquitos/`);
    const tab = await press(sender, { message: openMessage('run-1', NAME, csv), expectTab: true });
    watch(tab, errors);
    const loaded = await answerTo(sender, 'run-1', 'unditas:loaded');
    assert.deepEqual(loaded, { type: 'unditas:loaded', id: 'run-1', name: NAME });
    assert.deepEqual(await types(sender), ['unditas:ready', 'unditas:received', 'unditas:loaded'], 'ready, received, loaded: in that order, once each');
    await ready(tab);
    assert.equal(await tab.evaluate(() => window.__arrivedBeforeApp), true, 'the file arrived while the app\'s code was loading, and was kept');
    await tab.waitForFunction(() => !document.getElementById('file-loading-overlay'));
    let open = await files(tab);
    assert.equal(open.length, 1);
    assert.equal(open[0].name, NAME, 'under the name it was sent with');
    assert.equal(open[0].received, SENDER);
    assert.equal(open[0].lazy, false);
    sameFile(open[0], expected, 'sent, against picked by hand');
    assert.equal(await traces(tab), 0, 'nothing is plotted: the user chooses, as after opening a file');
    assert.equal(await tab.evaluate(() => window.location.href), `${UNDITAS}/`, 'the address keeps no trace of it');
    assert.equal(await tab.evaluate(() => document.getElementById('transient-status')?.textContent), `${NAME} received from ferrucci-lab.com`);
    assert.deepEqual(await dialogText(tab), []);
    await shot(tab, 'open-from-app-1');

    // ── 2. Again, after changing the simulation: nothing is lost ────────────
    await tab.evaluate(() => { window.__mark = 'same page'; });
    const second = sweepCsv({ gain: 3 });
    await press(sender, { message: openMessage('run-2', NAME, second) });
    assert.deepEqual(await answerTo(sender, 'run-2', 'unditas:loaded'), { type: 'unditas:loaded', id: 'run-2', name: 'Masa_resorte_k (2).csv' });
    assert.equal(await tab.evaluate(() => window.__mark), 'same page', 'the page was not opened again');
    assert.equal(context.pages().length, 2, 'and no other tab was');
    open = await files(tab);
    assert.deepEqual(open.map(file => file.name), [NAME, 'Masa_resorte_k (2).csv']);
    sameFile(open[0], expected, 'the first file, after the second came');
    assert.equal(open[1].variables['k = 10 N/m.x'].values[0], 3);
    assert.equal(open[0].variables['k = 10 N/m.x'].values[0], 1);

    // The sender's page reloaded: it has lost the tab, and finds it again.
    await sender.reload();
    await press(sender, { message: openMessage('run-3', NAME, second) });
    assert.equal((await answerTo(sender, 'run-3', 'unditas:loaded')).name, 'Masa_resorte_k (3).csv');
    assert.deepEqual(await types(sender), ['unditas:ready', 'unditas:received', 'unditas:loaded'], 'the ping was answered');
    assert.equal(await tab.evaluate(() => window.__mark), 'same page');
    assert.equal(context.pages().length, 2);

    // The same request twice (the sender did not see the answer): opened once.
    await press(sender, { message: openMessage('run-3', NAME, second) });
    await sender.waitForFunction(() => window.log.filter(message => message.id === 'run-3' && message.type === 'unditas:loaded').length === 2);
    assert.equal((await files(tab)).length, 3);

    // ── 2b. The numbers already read, with the file (incoming-columns.js) ────
    // The same file, to the last bit, and its text is not read whole; columns
    // that are not the file's change nothing of what opens.
    {
        const warned = [];
        const listen = message => { if (/columns sent with the file/.test(message.text())) warned.push(message.text()); };
        tab.on('console', listen);
        assert.deepEqual(await sender.evaluate(() => window.log[0].accepts), ['blob', 'columns'], '"ready" says what can be sent');
        const sent = async (id, change) => {
            await pressColumns(sender, id, `${id}.csv`, csv, change);
            assert.equal((await answerTo(sender, id, 'unditas:loaded')).name, `${id}.csv`);
            await tab.waitForFunction(() => !document.getElementById('file-loading-overlay'));
            const file = (await files(tab)).find(entry => entry.name === `${id}.csv`);
            sameFile(file, expected, id);
            return file;
        };
        const tree = id => tab.evaluate((name) => {
            const [fileId] = [...window.app.files].find(([, entry]) => window.app._fileDisplayName(entry) === name);
            const data = window.app.plotManager.files.get(fileId).data;
            return JSON.stringify([data.tree, data.metadata.csvGrouping], (key, value) => (key === 'data' || key === '_duckdbCol' ? undefined : value));
        }, id);
        await sent('columns');
        assert.deepEqual(warned, [], 'the numbers sent are the ones used');
        assert.equal(await tree('columns.csv'), await tree(NAME), 'the same tree');
        await sent('wrong', 'columns[2][1] = 99;');
        assert.equal(warned.length, 1, 'numbers that are not the file\'s are not used: the file is read');
        await sent('swapped', '[columns[1], columns[2]] = [columns[2], columns[1]];');
        assert.equal(warned.length, 2);
        await sent('blob', 'none');
        assert.equal(warned.length, 2);
        assert.equal(await tree('blob.csv'), await tree(NAME), 'a Blob alone, read as the text is');
        // The file behind it is whole: what reads it again (parsing options, a project) finds the CSV.
        assert.equal(await tab.evaluate(async () => {
            const entry = [...window.app.files.values()].find(item => window.app._fileDisplayName(item) === 'columns.csv');
            return entry.file.text().then(text => text.length);
        }), csv.length - 1);
        // A file made of what is easy to get wrong: 0/1, constant, missing and
        // huge values, names that repeat, numbers as names, other alphabets, a
        // run that stopped early. The same file as text goes through DuckDB.
        const heads = ['t [s]', 'PID Kp = 0.05.q', 'PID Kp = 0.05.vo [V]', 'PID Kp = 1.q', 'PID Kp = 1.vo [V]', 'PID.Int\u00e9grateur [1/s]', 'constant', 'holes', 'big', '2', 'R (1)', 'V_R1 [V]', 'x', 'x_2', '\u03b8 [\u00b0]'];
        const hard = [heads.map(head => `"${head}"`).join(','), ...Array.from({ length: 1500 }, (_, i) => [
            +(i * 1e-6).toPrecision(10), i % 2, Math.sin(i) * 10, i % 7 ? 0 : 1, i > 400 ? '' : i / 3, -i * 1e-9, 5, i % 3 ? i : '', i * 1e300, i, -i, i / 7, i, i + 0.5, i * 30,
        ].join(','))].join('\r\n');
        for (const [id, change] of [['hard-read', 'none'], ['hard-columns', '']]) {
            await pressColumns(sender, id, `${id}.csv`, hard, change);
            await answerTo(sender, id, 'unditas:loaded');
        }
        assert.equal(warned.length, 2, 'the numbers of the hard file are used');
        const byName = async id => (await files(tab)).find(entry => entry.name === `${id}.csv`);
        const read = await byName('hard-read');
        assert.ok(read.variables['PID Kp = 0.05.q'].facts._duckdbCol, 'read by DuckDB, as a file picked by hand');
        sameFile(await byName('hard-columns'), read, 'the hard file');
        assert.equal(await tree('hard-columns.csv'), await tree('hard-read.csv'), 'the same tree, hard file');
        // And its signals are drawn alike: a 0/1 one is a line in both.
        const stairs = name => tab.evaluate((wanted) => {
            const [fileId] = [...window.app.files].find(([, entry]) => window.app._fileDisplayName(entry) === wanted);
            const { plotManager } = window.app;
            return Object.values(plotManager.files.get(fileId).data.variables).map(variable => plotManager._variableDefaultsToStairs(variable));
        }, name);
        assert.deepEqual(await stairs('hard-columns.csv'), await stairs('hard-read.csv'));
        // Closed again, and the file that was active before them is active again.
        await tab.evaluate(async (before) => {
            const { app } = window;
            const idOf = name => [...app.files].find(([, entry]) => app._fileDisplayName(entry) === name)[0];
            for (const name of ['columns.csv', 'wrong.csv', 'swapped.csv', 'blob.csv', 'hard-read.csv', 'hard-columns.csv']) await app.removeFile(idOf(name));
            app.setActiveFile(idOf(before));
        }, 'Masa_resorte_k (3).csv');
        assert.equal((await files(tab)).length, 3);
        tab.off('console', listen);
    }

    // ── 3. A message this version cannot read ───────────────────────────────
    await press(sender, { message: openMessage('bad-1', 'curves.mat', 'not a table') });
    assert.deepEqual(await answerTo(sender, 'bad-1', 'unditas:error'), { type: 'unditas:error', id: 'bad-1', reason: 'invalid' });
    assert.deepEqual(await dialogText(tab), ['The data sent by ferrucci-lab.com could not be read. Reload both pages and try again; if it still does not work, download the file there and open it here.']);
    await closeDialog(tab);
    await press(sender, { message: openMessage('new-1', NAME, csv, { v: 2 }) });
    assert.deepEqual(await answerTo(sender, 'new-1', 'unditas:error'), { type: 'unditas:error', id: 'new-1', reason: 'version' });
    assert.deepEqual(await dialogText(tab), ['The data sent by ferrucci-lab.com is made for a newer version of Unditas. Reload this page to get it, then send the data again.']);
    await closeDialog(tab);
    // A file the reader refuses: the load says why here, and the sender is told.
    await press(sender, { message: openMessage('bad-2', 'empty.csv', 'only a header\r\n') });
    assert.deepEqual(await answerTo(sender, 'bad-2', 'unditas:received'), { type: 'unditas:received', id: 'bad-2' });
    await tab.waitForFunction(() => document.querySelector('.modal-overlay'));
    await closeDialog(tab);
    assert.deepEqual(await answerTo(sender, 'bad-2', 'unditas:error'), { type: 'unditas:error', id: 'bad-2', reason: 'failed' });
    assert.equal((await files(tab)).length, 3, 'none of the three opened anything');

    // ── 4. Reload: there is no file to read ─────────────────────────────────
    await tab.locator('#reload-file').click();
    await tab.waitForFunction(() => document.querySelector('.modal-overlay'));
    assert.deepEqual(await dialogText(tab), ['Masa_resorte_k (3).csv was sent by ferrucci-lab.com, not read from disk, so a reload has no file to read. Send it again from there: it opens beside this one.']);
    await closeDialog(tab);
    assert.equal((await files(tab)).length, 3);
    await shot(tab, 'open-from-app-2');
    await tab.close();
    await sender.close();

    // ── 5. A page of another site: the user is asked ────────────────────────
    const stranger = await context.newPage();
    watch(stranger, errors);
    await stranger.goto(`${STRANGER}/`);
    const strangerTab = await press(stranger, { message: openMessage('ask-1', NAME, csv), expectTab: true });
    watch(strangerTab, errors);
    await ready(strangerTab);
    const question = strangerTab.locator('.modal-dialog-incoming');
    const answer = async (label) => {
        await question.getByRole('button', { name: label, exact: true }).click();
        await strangerTab.waitForFunction(() => !document.querySelector('.modal-overlay'));
    };
    const count = () => strangerTab.evaluate(() => window.app.files.size);
    await question.waitFor();
    const asked = await question.locator('.modal-message').innerText();
    assert.match(asked, /^stranger\.example wants to open a file here:\nMasa_resorte_k\.csv \(\d+(\.\d+)? kB\)/, 'who, what and how much');
    assert.equal(await strangerTab.evaluate(() => !!document.getElementById('file-loading-overlay')?.classList.contains('show')), false, 'the waiting sign does not cover the question');
    await strangerTab.waitForFunction(() => document.activeElement?.textContent === 'Refuse', null, { timeout: 5000 });
    // The focus is on the no; a click beside the buttons is no answer.
    await strangerTab.mouse.click(5, 5);
    assert.equal(await question.count(), 1);
    await shot(strangerTab, 'open-from-app-question');
    // Files sent behind the question do not bring more questions.
    await stranger.evaluate(([message, target]) => {
        const target2 = window.open('', 'unditas');
        for (let i = 0; i < 60; i++) target2.postMessage({ ...message, id: `flood-${i}` }, target);
    }, [openMessage('', 'flood.csv', 't,x\n0,1\n1,2\n'), UNDITAS]);
    assert.equal((await answerTo(stranger, 'flood-59', 'unditas:error')).reason, 'limit');
    await answer('Refuse');
    assert.equal((await answerTo(stranger, 'ask-1', 'unditas:error')).reason, 'denied');
    assert.equal((await answerTo(stranger, 'flood-0', 'unditas:error')).reason, 'denied', 'no to one is no to those that waited');
    await strangerTab.waitForFunction(() => !document.querySelector('.modal-overlay'));
    assert.equal(await count(), 0, 'nothing was opened');
    // Once: opened, and asked again for the next. The name taken here is not told.
    await press(stranger, { message: openMessage('ask-2', NAME, csv) });
    await answer('Open');
    assert.equal((await answerTo(stranger, 'ask-2', 'unditas:loaded')).name, NAME);
    sameFile((await files(strangerTab))[0], expected, 'sent by another site, allowed');
    await press(stranger, { message: openMessage('ask-3', NAME, csv) });
    await answer('Always allow this site');
    assert.equal((await answerTo(stranger, 'ask-3', 'unditas:loaded')).name, NAME, 'that a file of this name was open is not said');
    assert.equal((await files(strangerTab))[1].name, 'Masa_resorte_k (2).csv');
    // What an assistant reads of it: where it came from.
    assert.equal(await strangerTab.evaluate(async () => (await import('/src/ai/state-summary.js')).buildStateSummary(window.app).files[0].received_from), 'stranger.example');
    await press(stranger, { message: openMessage('ask-4', NAME, csv) });
    await answerTo(stranger, 'ask-4', 'unditas:loaded');
    assert.equal(await count(), 3, 'always: no question');
    // Markup in a name and in the data is text, wherever it is shown.
    const markup = '<img src=x onerror="window.__ran=1">';
    await press(stranger, { message: openMessage('markup', `${markup}.csv`, `t,"${markup.replaceAll('"', '""')}"\n0,1\n1,2\n`) });
    await answerTo(stranger, 'markup', 'unditas:loaded');
    await strangerTab.waitForTimeout(300);
    assert.equal(await strangerTab.evaluate(() => window.__ran), undefined);
    // Taken off the list in the settings: asked again.
    await strangerTab.evaluate(() => window.app.showDisplaySettings());
    await strangerTab.locator('#plot-settings-file-tab').click();
    assert.equal(await strangerTab.locator('.incoming-sites li span').innerText(), 'stranger.example');
    await strangerTab.locator('.incoming-sites').scrollIntoViewIfNeeded();
    await shot(strangerTab, 'open-from-app-settings');
    await strangerTab.locator('.incoming-sites li button').click();
    assert.equal(await strangerTab.locator('.incoming-sites li').innerText(), 'No site yet.');
    await strangerTab.locator('.plot-settings-header-close').click();
    await strangerTab.waitForFunction(() => !document.querySelector('.modal-overlay'));
    await press(stranger, { message: openMessage('ask-5', NAME, csv) });
    await answer('Refuse');
    assert.equal((await answerTo(stranger, 'ask-5', 'unditas:error')).reason, 'denied');
    assert.equal(await count(), 4);
    await strangerTab.close();
    await stranger.close();

    // No https: refused, and said on both sides.
    const plain = await context.newPage();
    await plain.goto(`${PLAIN}/`);
    const plainTab = await press(plain, { message: openMessage('plain', NAME, csv), expectTab: true });
    watch(plainTab, errors);
    assert.equal((await answerTo(plain, 'plain', 'unditas:error')).reason, 'origin');
    await plainTab.waitForFunction(() => document.querySelector('.modal-overlay'));
    assert.match((await dialogText(plainTab))[0], /plain\.example\) has no secure address/);
    assert.equal(await plainTab.evaluate(() => window.app.files.size), 0);
    await plainTab.close();
    await plain.close();

    // The developers' page: the file it offers, used as any app would.
    const developers = await context.newPage();
    watch(developers, errors);
    await developers.goto(`${UNDITAS}/developers/index.html`);
    const [sampleTab] = await Promise.all([context.waitForEvent('page'), developers.locator('#try').click()]);
    watch(sampleTab, errors);
    await sampleTab.locator('.modal-dialog-incoming').getByRole('button', { name: 'Open', exact: true }).click();
    await developers.waitForFunction(() => document.getElementById('status').textContent === 'Open in Unditas: oscillation.csv', null, { timeout: 60000 });
    assert.equal((await files(sampleTab))[0].variables.x.values.length, 201);
    await shot(developers, 'developers-page');
    // Again: the same tab, its page not loaded again; a no is told.
    await developers.locator('#try').click();
    await sampleTab.locator('.modal-dialog-incoming').getByRole('button', { name: 'Refuse', exact: true }).click();
    await developers.waitForFunction(() => document.getElementById('status').textContent === 'Not opened: you said no in Unditas.');
    assert.equal(await sampleTab.evaluate(() => window.app.files.size), 1);
    await sampleTab.close();
    await developers.close();

    // Its example, copied into an app served from the user's computer.
    const local = await context.newPage();
    watch(local, errors);
    const said = [];
    local.on('console', message => said.push(message.text()));
    await local.goto(`${LOCAL}/`);
    const [localTab] = await Promise.all([context.waitForEvent('page'), local.locator('#open').click()]);
    watch(localTab, errors);
    const localQuestion = localTab.locator('.modal-dialog-incoming');
    assert.match(await localQuestion.locator('.modal-message').innerText(), /^localhost:8050 wants to open a file here:\nrun\.csv/);
    await localQuestion.getByRole('button', { name: 'Always allow this site', exact: true }).click();
    await localTab.waitForFunction(() => window.app.files.size === 1 && !document.getElementById('file-loading-overlay'));
    assert.deepEqual((await files(localTab))[0].variables.x.values, [1, 0.98, 0.92]);
    assert.equal((await files(localTab))[0].variables.x.facts.description, '[m]');
    // What the page says of the CSV: dates, a comma in a name, a group, an empty cell.
    await local.evaluate(() => {
        document.getElementById('open').addEventListener('click', () => {
            window.openInUnditas('log.csv', 'time,"Water, inlet [degC]",run 1.x [m],run 2.x [m]\n2026-12-01T00:00:00,18.5,1,2\n2026-12-01T00:05:00,,1.5,2.5\n2026-12-01T00:10:00,19,2,\n');
        });
    });
    await local.locator('#open').click();
    await localTab.waitForFunction(() => window.app.files.size === 3 && !document.getElementById('file-loading-overlay'));
    const log = (await files(localTab)).find(file => file.name === 'log.csv');
    assert.deepEqual(log.objects.slice().sort(), ['run 1', 'run 2']);
    assert.deepEqual(log.variables['Water, inlet'].values, [18.5, NaN, 19]);
    assert.equal(log.variables['Water, inlet'].facts.description, '[degC]');
    assert.deepEqual(log.variables['run 2.x'].values, [2, 2.5, NaN]);
    assert.equal(log.variables.time.facts.kind, 'abscissa');
    assert.equal(log.variables.time.facts.timeKind, 'datetime');
    assert.equal(log.variables.time.values[1] - log.variables.time.values[0], 300000);
    assert.ok(said.includes('open: run.csv'), 'the example says it is open');
    // How to read it, said as the page shows; then a file that does not fit it.
    const sendLocal = async (name, text, format) => {
        await local.evaluate(([n, t, f]) => {
            window.sent = null;
            const button = document.createElement('button');
            button.id = 'send';
            document.getElementById('send')?.remove();
            document.body.prepend(button);
            button.addEventListener('click', () => {
                window.openInUnditas(n, t, { format: f }).then(({ name: got }) => { window.sent = { name: got }; }, (e) => { window.sent = { reason: e.reason, detail: e.detail }; });
            });
        }, [name, text, format]);
        await local.locator('#send').click();
        await local.waitForFunction(() => window.sent, null, { timeout: 60000 });
        return local.evaluate(() => window.sent);
    };
    const shown = developersFile('index.html').match(/<pre>\s*openInUnditas\('log\.csv', csv, ([\s\S]*?)\);\s*<\/pre>/)[1];
    const { format: pageFormat } = new Function(`return ${shown}`)();
    assert.deepEqual(await sendLocal('plant.csv', 'Code;Date;Power [kW]\n007;01/02/2026;1.234,5\n008;02/02/2026;2,5\n009;03/02/2026;3\n', pageFormat), { name: 'plant.csv' });
    const plant = (await files(localTab)).find(file => file.name === 'plant.csv');
    assert.deepEqual(plant.variables.Code.values, ['007', '008', '009'], 'codes stay as they are written');
    assert.deepEqual(plant.variables.Power.values, [1234.5, 2.5, 3]);
    assert.deepEqual(plant.variables.Date.values.map(ms => new Date(ms).toISOString().slice(0, 10)), ['2026-02-01', '2026-02-02', '2026-02-03']);
    assert.deepEqual(await localTab.evaluate(async () => (await import('/src/ai/state-summary.js')).buildStateSummary(window.app).files.at(-1).format_declared_by_sender), ['delimiter', 'decimal', 'dates', 'time', 'types']);
    const before = (await files(localTab)).length;
    const misfit = await sendLocal('misfit.csv', 'date,x\n21/02/2026,1\n22/02/2026,2\n', { dates: 'MDY' });
    assert.deepEqual(misfit, { reason: 'format', detail: '2 of the first 2 times cannot be read in the order MDY' });
    assert.match((await dialogText(localTab))[0], /^The file localhost:8050 sent does not match what that site said about its format/);
    await closeDialog(localTab);
    assert.equal((await files(localTab)).length, before);
    // The same file in memory and in memory-saving mode is read the same way.
    let many = 'when;Code;Power [kW]\n';
    for (let i = 0; i < 40000; i++) {
        const [, y, m, d, clock] = new Date(Date.UTC(2026, 0, 1) + i * 20000).toISOString().match(/^(\d+)-(\d+)-(\d+)T([\d:]+)/);
        many += `${m}/${d}/${y} ${clock};${String(i % 100).padStart(3, '0')};${String(i / 8).replace('.', ',')}\n`;
    }
    assert.ok(many.length > 1.2 * 1024 * 1024);
    const manyFormat = { delimiter: ';', decimal: ',', dates: 'MDY', types: { Code: 'text' } };
    const read = {};
    for (const [mode, limit] of [['memory', 500], ['lazy', 1]]) {
        await localTab.evaluate(mb => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: mb }), limit);
        assert.deepEqual(await sendLocal(`${mode}.csv`, many, manyFormat), { name: `${mode}.csv` });
        const file = (await files(localTab)).find(({ name }) => name === `${mode}.csv`);
        const { when, Power, Code } = file.variables;
        // In memory-saving mode these are the points of an overview: each has to be a row of the file.
        const start = Date.UTC(2026, 0, 1);
        assert.ok(when.values.length > 1000 && when.values.every((ms, i) => Power.values[i] === (ms - start) / 20000 / 8), `${mode}: every point is a row of the file`);
        assert.ok(when.values.at(-1) - when.values[0] > 39000 * 20000, `${mode}: from end to end`);
        read[mode] = { code: typeof Code.values?.[0], names: Object.keys(file.variables), kind: when.facts.timeKind };
        assert.equal(file.lazy, mode === 'lazy');
    }
    assert.deepEqual(read.memory, { code: 'string', names: ['when', 'Code', 'Power'], kind: 'datetime' });
    assert.deepEqual(read.lazy, read.memory);
    await localTab.close();
    await local.close();

    // ── 6. Nothing comes, then it comes late ────────────────────────────────
    const late = await context.newPage();
    watch(late, errors);
    await late.goto(`${SENDER}/bloquitos/`);
    const lateTab = await press(late, { silent: true, expectTab: true });
    watch(lateTab, errors);
    await ready(lateTab);
    assert.equal(await lateTab.evaluate(() => window.app._versionCheckBusy()), true, 'a page that waits is not reloaded for a new version');
    await lateTab.waitForFunction(() => document.querySelector('.modal-overlay'), null, { timeout: INCOMING_WAIT_MS + 10000 });
    assert.equal((await dialogText(lateTab))[0].startsWith('Unditas was opened to receive data from another app, but nothing arrived.'), true);
    await shot(lateTab, 'open-from-app-nothing');
    // Memory-saving mode for what comes next: the same path as any file.
    await lateTab.evaluate(() => window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }));
    const large = sweepCsv({ rows: 12000 });
    assert.ok(large.length > 1.2 * 1024 * 1024, 'past the limit just set');
    await press(late, { message: openMessage('late-1', NAME, large) });
    assert.equal((await answerTo(late, 'late-1', 'unditas:loaded')).name, NAME);
    await lateTab.waitForFunction(() => !document.querySelector('.modal-overlay.show') && !document.getElementById('file-loading-overlay'));
    const [lazy] = await files(lateTab);
    assert.equal(lazy.lazy, true, 'a file past the limit opens in memory-saving mode, as one picked by hand');
    assert.deepEqual(lazy.objects, expected.objects);
    assert.deepEqual(Object.keys(lazy.variables), Object.keys(expected.variables));
    await lateTab.close();
    await late.close();

    // ── 7. Opened to receive, by a page it cannot hear ──────────────────────
    const alone = await context.newPage();
    watch(alone, errors);
    await alone.goto(`${UNDITAS}/#receive`);
    await ready(alone);
    await alone.waitForFunction(() => document.querySelector('.modal-overlay'));
    assert.deepEqual(await dialogText(alone), ['Unditas was opened to receive data from another app, but this browser does not let the two pages talk to each other. Go back to that app, download the file there and open it here.']);
    assert.equal(await alone.evaluate(() => window.location.href), `${UNDITAS}/`);
    await alone.close();
    assert.deepEqual([...new Set(refused)].filter(origin => !/goatcounter|zgo\.at/.test(origin)), [], 'the app asked for nothing outside its own site');
    await context.close();

    // ── 8. A phone ──────────────────────────────────────────────────────────
    const { defaultBrowserType: _ignored, ...phoneDevice } = devices['iPhone 13'];
    const phone = await newContext(phoneDevice);
    const phoneSender = await phone.context.newPage();
    watch(phoneSender, errors);
    await phoneSender.goto(`${SENDER}/bloquitos/`);
    const phoneTab = await press(phoneSender, { message: openMessage('phone-1', NAME, csv), expectTab: true });
    watch(phoneTab, errors);
    assert.equal((await answerTo(phoneSender, 'phone-1', 'unditas:loaded')).name, NAME);
    await ready(phoneTab);
    await phoneTab.waitForFunction(() => !document.getElementById('file-loading-overlay'));
    assert.equal(await phoneTab.evaluate(() => document.documentElement.classList.contains('compact')), true);
    const [onPhone] = await files(phoneTab);
    sameFile(onPhone, expected, 'on a phone');
    await shot(phoneTab, 'open-from-app-phone');
    await press(phoneSender, { message: openMessage('phone-2', NAME, csv) });
    assert.equal((await answerTo(phoneSender, 'phone-2', 'unditas:loaded')).name, 'Masa_resorte_k (2).csv');
    assert.equal((await files(phoneTab)).length, 2);
    // The question, on a phone: whole on the screen, each button wide enough for a finger.
    const phoneStranger = await phone.context.newPage();
    watch(phoneStranger, errors);
    await phoneStranger.goto(`${STRANGER}/`);
    const askedOnPhone = await press(phoneStranger, { message: openMessage('phone-3', `${'long name '.repeat(18)}.csv`, csv), expectTab: true });
    watch(askedOnPhone, errors);
    const phoneQuestion = askedOnPhone.locator('.modal-dialog-incoming');
    await phoneQuestion.waitFor();
    await askedOnPhone.waitForTimeout(400);
    const screen = askedOnPhone.viewportSize();
    for (const button of await phoneQuestion.getByRole('button').all()) {
        const box = await button.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= screen.width && box.y >= 0 && box.y + box.height <= screen.height, 'on the screen');
        assert.ok(box.height >= 40, `${box.height} px high`);
    }
    await shot(askedOnPhone, 'open-from-app-question-phone');
    await phoneQuestion.getByRole('button', { name: 'Open', exact: true }).click();
    await answerTo(phoneStranger, 'phone-3', 'unditas:loaded');
    await phone.context.close();

    assert.deepEqual(errors, [], 'no page error');
    assert.deepEqual(unanswered, [], 'every file of the app reached its page');
    console.log('open from another app (e2e): ok');
} catch (error) {
    if (unanswered.length) console.error(`Files of the app that did not reach a page (the page may not have started):\n  ${unanswered.join('\n  ')}`);
    throw error;
} finally {
    await browser.close();
    await server.close();
}
