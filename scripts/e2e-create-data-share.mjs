// The link that recreates a generated dataset, in a real browser.
//
//   node scripts/e2e-create-data-share.mjs        (`npm run e2e:create-data-share`)
//
//   · "Copy link" on the Create data page puts an address on the clipboard;
//     opened in a fresh page it makes the dataset — the same doubles — plots
//     it, and keeps the link in the address bar, so a reload gives it again;
//   · the link button on a generated dataset's row gives the link of the
//     dataset as it is now, name included;
//   · "A different seed for each student": two openings of the same link get
//     two seeds and two weathers; each page shows its seed, its address ends
//     with `s` and the seed, a reload keeps the data, and the teacher's link with
//     that seed gives the student's dataset;
//   · a link that cannot be read, one from a newer version, one too large for
//     the device: one plain sentence each, and nothing is created;
//   · the phone: the share sheet is handed the address; the file page offers
//     "Copy link".
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();
const shots = process.env.SHOTS_DIR;
const shot = async (page, name) => {
    if (!shots) return;
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/${name}.png` });
};

const PAGE = '.create-data-page';
const settled = page => page.waitForFunction(() => {
    const state = window.app._createData;
    return state && !state.pending && (state.tooLong || state.results);
}, null, { timeout: 60000 });
const ready = page => page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'));
const newPage = async (options = {}, url = baseUrl) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, ...options });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await ready(page);
    return { context, page, errors };
};
// Every variable of the first dataset, as arrays.
const dataset = page => page.evaluate(() => {
    const [id, entry] = [...window.app.files][0];
    const variables = window.app.plotManager.files.get(id).data.variables;
    return { name: entry.name, variables: Object.fromEntries(Object.entries(variables).map(([name, variable]) => [name, Array.from(variable.data)])) };
});
const opened = async (page) => {
    await page.waitForFunction(() => window.app.files.size === 1, null, { timeout: 60000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.layout-panel .js-plotly-plot')].some(div => div.data?.some(trace => trace.x?.length > 1)), null, { timeout: 60000 });
};
const sameBits = (actual, expected, label) => {
    assert.deepEqual(Object.keys(actual), Object.keys(expected), `${label}: the signals`);
    for (const [name, values] of Object.entries(expected)) {
        assert.equal(actual[name].length, values.length, `${label}: ${name}, length`);
        for (let i = 0; i < values.length; i++) if (!Object.is(actual[name][i], values[i])) assert.fail(`${label}: ${name}[${i}] is ${actual[name][i]}, expected ${values[i]}`);
    }
};
const clipboard = page => page.evaluate(() => navigator.clipboard.readText());
const status = page => page.evaluate(() => document.getElementById('transient-status')?.textContent || '');
const plotted = page => page.evaluate(() => [...window.app.plotManager.plots.values()].map(plot => plot.traces.map(trace => trace.varName)).filter(names => names.length));

try {
    // ── 1. A dataset of formulas: copy the link, open it elsewhere ──
    const { page, errors } = await newPage();
    await page.locator('#welcome-create-btn').click();
    await page.waitForSelector(PAGE);
    assert.equal(await page.locator('.create-data-share').innerText(), 'Copy link');
    assert.equal(await page.locator('.create-data-footer .create-data-share, .create-data-footer .create-data-share-each').count(), 0, 'Copy link and its option are not in the footer');
    assert.equal(await page.locator('.create-data-main > :last-child').evaluate(node => node.contains(document.querySelector('.create-data-share')) && node.contains(document.querySelector('.create-data-share-each'))), true, 'they are the last block of the page: Share');
    assert.equal(await page.locator('.create-data-share-block .create-data-share-hint').innerText(), 'A link that recreates this dataset: whoever opens it gets the same numbers, on any device.');
    assert.equal(await page.locator('.create-data-share-each').innerText(), 'A different seed for each student');
    await page.locator('.create-data-list-name').fill('x');
    await page.locator('.create-data-add-signal').click();
    await page.locator('.create-data-card[data-card="custom"]').click();
    await page.locator('.create-data-list-name').nth(1).fill('y');
    await page.locator('.create-data-formula-input').fill('0.8*x + 0.3*randn()');
    await settled(page);
    await page.locator('.create-data-share').click();
    await page.waitForFunction(() => !!window.app._lastShareLink);
    const link = await clipboard(page);
    assert.equal(link, await page.evaluate(() => window.app._lastShareLink), 'the link is on the clipboard');
    assert.match(link, new RegExp(`^${baseUrl.replace(/[.]/g, '\\.')}#d2[0-9A-Za-z]+$`), 'the recipe is in the fragment — nothing is sent to a server — and the fragment is letters and digits: nothing a messenger touches');
    assert.ok(link.length < 700, `a link of ${link.length} characters`);
    assert.equal(await status(page), 'Link copied: whoever opens it gets this dataset.');
    await shot(page, 'desktop-copy-link');
    await page.locator('.create-data-create').click();
    await page.waitForSelector(PAGE, { state: 'detached' });
    const made = await dataset(page);
    assert.deepEqual(Object.keys(made.variables), ['time', 'x', 'y']);

    const first = await newPage({}, link);
    await opened(first.page);
    const got = await dataset(first.page);
    sameBits(got.variables, made.variables, 'opened from the link');
    assert.deepEqual(await plotted(first.page), [['x', 'y']], 'and plotted, as Create plots it');
    assert.equal(await first.page.evaluate(() => location.href), link, 'the link stays in the address bar');
    assert.equal(await status(first.page), 'Dataset created from the link.');
    assert.equal(await first.page.locator('.file-entry-generated').count(), 1, 'listed as generated');
    // It opens in Create data like one made here: the controls of x are back.
    await first.page.locator('.file-entry-generated-edit').click();
    await first.page.waitForSelector(PAGE);
    assert.deepEqual(await first.page.locator('.create-data-list-name').evaluateAll(nodes => nodes.map(node => node.value)), ['x', 'y']);
    assert.equal(await first.page.locator('.create-data-formula-input').evaluate(node => node.readOnly), true, 'x is still written by its controls');
    await first.page.keyboard.press('Escape');
    // A reload gives the same dataset again.
    await first.page.reload();
    await ready(first.page);
    await opened(first.page);
    sameBits((await dataset(first.page)).variables, made.variables, 'after a reload');
    assert.deepEqual(first.errors, [], 'opened from the link: no page error');
    await shot(first.page, 'desktop-opened-from-link');
    await first.context.close();

    // ── What a messenger does to the link on its way ──
    // WhatsApp, Teams, Moodle, e-mail: each does something to a long address.
    // The link opens to the same dataset, and the address bar shows it clean.
    {
        const fragment = link.slice(baseUrl.length);
        // The link of version 1 for the same dataset: the format of the links
        // already sent, written here as the app wrote them.
        const shared = await page.evaluate(() => window.app._shareDatasetOf(window.app.activeFileId));
        const long = { a: shared.recipe.axis, n: shared.name, i: shared.recipe.input, g: shared.signals.map(signal => (Number.isInteger(signal.seed) ? [signal.name, signal.formula, signal.seed] : [signal.name, signal.formula])), c: shared.recipe.cards, y: shared.recipe.display };
        for (const key of Object.keys(long)) if (long[key] === undefined || (Array.isArray(long[key]) && !long[key].length)) delete long[key];
        const old = `#data=1.${Buffer.from(JSON.stringify(long), 'utf8').toString('base64url')}`;
        const rowFragment = await page.evaluate(() => window.app._shareLinkFor(window.app._shareDatasetOf(window.app.activeFileId)).url.replace(/^[^#]*/, ''));
        const MANGLINGS = [
            ['the fragment percent-encoded', f => `#${encodeURIComponent(f.slice(1))}`],
            ['percent-encoded twice', f => `#${encodeURIComponent(encodeURIComponent(f.slice(1)))}`],
            ['a full stop after it', f => `${f}.`],
            ['a closing bracket after it', f => `${f})`],
            ['a space after it', f => `${f}%20`],
            ['wrapped in <…>', f => `${f}%3E`],
            ['a line break in the middle', f => `${f.slice(0, 70)}%0A${f.slice(70)}`],
            ['wrapped at every 60th character', f => f.replace(/(.{60})/g, '$1%0D%0A')],
            ['= as %3D', f => f.replace(/=/g, '%3D')],
            ['an underscore and a dash put in', f => `${f.slice(0, 40)}_${f.slice(40, 90)}-${f.slice(90)}`, 2],
        ];
        for (const [version, sent] of [[2, rowFragment], [1, old]]) {
            for (const [name, mangle, only] of MANGLINGS) {
                if (only && only !== version) continue;
                const arrived = await newPage({}, `${baseUrl}${mangle(sent)}`);
                await opened(arrived.page);
                sameBits((await dataset(arrived.page)).variables, made.variables, `version ${version}, ${name}`);
                assert.equal(await arrived.page.evaluate(() => location.hash), sent, `version ${version}, ${name}: the address bar shows the link as it was written`);
                assert.equal(await arrived.page.locator('.modal-overlay').count(), 0);
                assert.deepEqual(arrived.errors, [], `version ${version}, ${name}: no page error`);
                await arrived.context.close();
            }
        }
        // A link that lost a part says so, and how much of it arrived.
        for (const [sent, text] of [
            [fragment.slice(0, Math.floor(fragment.length * 0.6)), new RegExp(`This link arrived incomplete: a part of the address was cut off or changed on the way[^]*copy or open it whole[^]*\\(${Math.floor(fragment.length * 0.6) - 1} of its ${fragment.length - 1} characters arrived\\.\\)`)],
            [fragment.slice(0, -1), /arrived incomplete/],
            [`${fragment.slice(0, 80)}${fragment.slice(81)}`, /arrived incomplete/],
            [old.slice(0, Math.floor(old.length / 2)), /arrived incomplete/],
        ]) {
            const bad = await newPage({}, `${baseUrl}${sent}`);
            await bad.page.waitForSelector('.modal-overlay');
            assert.match(await bad.page.locator('.modal-overlay').innerText(), text);
            assert.equal(await bad.page.evaluate(() => window.app.files.size), 0, 'nothing is created from a link that lost a part');
            await bad.context.close();
        }
    }

    // The row's button: the dataset as it is now, with its name.
    await page.locator('.file-entry-generated-link').click();
    await page.waitForFunction(previous => window.app._lastShareLink && window.app._lastShareLink !== previous, link);
    const rowLink = await clipboard(page);
    assert.notEqual(rowLink, link, 'the row\'s link carries the dataset\'s name');
    const second = await newPage({}, rowLink);
    await opened(second.page);
    const named = await dataset(second.page);
    assert.equal(named.name, 'Generated 1', 'the dataset keeps its name');
    sameBits(named.variables, made.variables, 'opened from the row\'s link');
    await second.context.close();
    assert.deepEqual(errors, [], 'no page error on the first page');
    await page.context().close();

    // ── 2. Scenarios, and a different seed for each student ──
    const teacher = await newPage();
    await teacher.page.evaluate(() => window.app.openCreateData({ card: 'solar' }));
    await teacher.page.waitForSelector(PAGE);
    await teacher.page.locator('.create-data-chip', { hasText: 'One week at 1 min' }).click();
    await teacher.page.locator('.create-data-chip', { hasText: 'Papeete' }).click();
    await teacher.page.locator('.create-data-add-signal').click();
    await teacher.page.locator('.create-data-card[data-card="custom"]').click();
    await teacher.page.locator('.create-data-list-name').fill('half');
    await teacher.page.locator('.create-data-formula-input').fill('P_pv / 2 + 0.01*randn()');
    await settled(teacher.page);
    await teacher.page.locator('.create-data-share-each input').check();
    await teacher.page.locator('.create-data-share').click();
    await teacher.page.waitForFunction(() => !!window.app._lastShareLink);
    const classLink = await clipboard(teacher.page);
    assert.equal(await status(teacher.page), 'Link copied: each person who opens it gets a seed of their own.');
    await shot(teacher.page, 'desktop-copy-link-each-student');
    const students = [];
    for (let i = 0; i < 2; i++) {
        const student = await newPage({}, classLink);
        await opened(student.page);
        const href = await student.page.evaluate(() => location.href);
        assert.ok(href.startsWith(`${classLink}s`), `student ${i + 1}: the address is the class link, then an s and the seed (${href.slice(-20)})`);
        const seed = Number(href.slice(classLink.length + 1));
        assert.ok(Number.isInteger(seed) && /^[0-9]+$/.test(href.slice(classLink.length + 1)), 'the seed, in digits');
        assert.match(href.slice(baseUrl.length), /^#d2[0-9A-Za-z]+$/, 'still letters and digits');
        assert.equal(await status(student.page), `Your seed: ${seed}. Give this number to your teacher: it makes these same data again.`, 'the page shows the seed');
        assert.match(await student.page.evaluate(() => window.app._generatedTooltip(window.app.activeFileId)), new RegExp(`Seed of this copy: ${seed}`));
        const data = await dataset(student.page);
        assert.deepEqual(Object.keys(data.variables), ['time', 'GHI', 'T_air', 'P_pv', 'half']);
        assert.deepEqual(await plotted(student.page), [['GHI', 'P_pv', 'half']]);
        students.push({ ...student, seed, data });
        if (i === 0) await shot(student.page, 'desktop-student-seed');
    }
    assert.notEqual(students[0].seed, students[1].seed, 'two openings, two seeds');
    assert.ok(students[0].data.variables.GHI.some((value, index) => value !== students[1].data.variables.GHI[index]), 'two weathers');
    assert.ok(students[0].data.variables.half.some((value, index) => value !== students[1].data.variables.half[index]), 'and two noises');
    assert.deepEqual(students[0].data.variables.time, students[1].data.variables.time, 'on the same axis');
    // A reload keeps a student's data; the teacher's link with the seed gives them too.
    await students[0].page.reload();
    await ready(students[0].page);
    await opened(students[0].page);
    sameBits((await dataset(students[0].page)).variables, students[0].data.variables, 'a student reloads');
    const check = await newPage({}, `${classLink}s${students[1].seed}`);
    await opened(check.page);
    sameBits((await dataset(check.page)).variables, students[1].data.variables, 'the teacher opens the link with the student\'s seed');
    // A student's own link (from the row) is their dataset, with no drawing of seeds.
    await students[1].page.locator('.file-entry-generated-link').click();
    await students[1].page.waitForFunction(() => !!window.app._lastShareLink);
    const ownLink = await students[1].page.evaluate(() => window.app._lastShareLink);
    const own = await newPage({}, ownLink);
    await opened(own.page);
    sameBits((await dataset(own.page)).variables, students[1].data.variables, 'a student\'s own link');
    assert.equal(await own.page.evaluate(() => location.href), ownLink, 'a plain link: no seed is added to it');
    for (const item of [...students, check, own, teacher]) { assert.deepEqual(item.errors, [], 'no page error'); await item.context.close(); }

    // ── 3. Links that cannot be opened ──
    const encode = payload => `#data=1.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
    const refused = async (fragment, text, options = {}) => {
        const bad = await newPage(options, `${baseUrl}${fragment}`);
        await bad.page.waitForSelector('.modal-overlay');
        assert.match(await bad.page.locator('.modal-overlay').innerText(), text);
        assert.equal(await bad.page.evaluate(() => window.app.files.size), 0, 'nothing is created');
        assert.equal(await bad.page.evaluate(() => location.hash), '', 'and the address is cleared');
        await bad.page.locator('.modal-overlay .modal-btn, .modal-overlay button').first().click();
        assert.deepEqual(bad.errors, [], 'no page error');
        await bad.context.close();
    };
    await refused('#data=1.not-a-recipe', /could not be read/);
    await refused(classLink.slice(baseUrl.length).replace('#d2', '#d7'), /newer version of the app/);
    await refused('#data=7.eyJhIjp7fX0', /newer version of the app/);
    await refused(encode({ a: { kind: 'seconds', start: 0, duration: 1, rate: 1000 }, g: [['x', 'sin(t)']], evil: 1 }), /is not valid/);
    await refused(encode({ a: { kind: 'seconds', start: 0, duration: 1, rate: 1000 }, g: [['x', 'fetch("https://example.com")']] }), /is not valid/);
    await refused(encode({ a: { kind: 'seconds', start: 0, duration: 1, rate: 1000 }, g: [['x', 'y + 1'], ['y', 'x + 1']] }), /is not valid/);
    await refused(encode({ a: { kind: 'seconds', start: 0, duration: 1e9, rate: 1e6 }, g: [['x', 't']] }), /too large for this device \(its limit is 16,000,000 values\)/);
    // A page with no link opens as usual; another fragment is left alone.
    const plain = await newPage({}, `${baseUrl}#something`);
    assert.equal(await plain.page.evaluate(() => window.app.files.size), 0);
    assert.equal(await plain.page.locator('.modal-overlay').count(), 0);
    assert.equal(await plain.page.evaluate(() => location.hash), '#something');
    await plain.context.close();

    // ── 4. The phone ──
    const phoneOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: shots ? 2 : 1 };
    const phone = await newPage(phoneOptions, link);
    await phone.page.waitForFunction(() => document.documentElement.classList.contains('compact'));
    await opened(phone.page);
    sameBits((await dataset(phone.page)).variables, made.variables, 'the link opened on a phone');
    assert.equal(await phone.page.locator('.layout-panel .js-plotly-plot').first().isVisible(), true, 'the plot is in sight');
    await shot(phone.page, 'phone-opened-from-link');
    // The share sheet is handed the address.
    await phone.page.evaluate(() => { window.__shared = []; navigator.share = async (data) => { window.__shared.push(data); }; });
    await phone.page.locator('.compact-nav-btn').first().tap();
    await phone.page.evaluate(() => {
        const id = [...window.app.files.keys()][0];
        window.app._compactOpenFileActions(id, document.querySelector(`#files-list .file-entry[data-file-id="${id}"]`));
    });
    const action = phone.page.locator('.compact-file-action', { hasText: 'Copy link' });
    assert.equal(await action.count(), 1, 'the file page offers "Copy link"');
    await shot(phone.page, 'phone-file-page-copy-link');
    await action.tap();
    await phone.page.waitForFunction(() => window.__shared.length === 1);
    const shared = await phone.page.evaluate(() => window.__shared[0]);
    assert.match(shared.url, /#d2[0-9A-Za-z]+$/, 'the phone\'s share sheet gets the address');
    const viaPhone = await newPage({}, shared.url);
    await opened(viaPhone.page);
    sameBits((await dataset(viaPhone.page)).variables, made.variables, 'the link shared from the phone');
    await viaPhone.context.close();
    // On the Create data page of the phone: at the end of the page, not in
    // the footer; the button and its option 44 px tall, nothing sideways.
    await phone.page.evaluate(() => window.app.openCreateData({ card: 'sine' }));
    await phone.page.waitForSelector(`${PAGE}.is-stacked`);
    await settled(phone.page);
    assert.deepEqual(await phone.page.locator('.create-data-footer button').evaluateAll(nodes => nodes.filter(node => node.offsetParent).map(node => node.textContent)), ['Create'], 'the phone\'s footer keeps Create alone');
    await phone.page.locator('.create-data-share').scrollIntoViewIfNeeded();
    const end = await phone.page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const body = document.querySelector('.create-data-body');
        return { share: Math.round(box('.create-data-share').height), each: Math.round(box('.create-data-share-each').height), right: Math.round(box('.create-data-share-block').right), width: window.innerWidth, atEnd: Math.round(body.scrollHeight - body.scrollTop - body.clientHeight), last: document.querySelector('.create-data-share-block').getBoundingClientRect().top > document.querySelector('.create-data-list-section').getBoundingClientRect().bottom - 1 };
    });
    assert.ok(end.share >= 44 && end.each >= 44 && end.right <= end.width, `the phone's Share block: Copy link ${end.share} px, its option ${end.each} px, inside the screen`);
    assert.ok(end.last && end.atEnd < 120, 'at the end of the page, after the list of signals');
    await phone.page.locator('.create-data-share').tap();
    await phone.page.waitForFunction(() => window.__shared.length === 2);
    await shot(phone.page, 'phone-create-data-copy-link');
    // Too large for a phone: said so.
    await refused(encode({ a: { kind: 'seconds', start: 0, duration: 7000, rate: 1000 }, g: [['x', 't']] }), /too large for this device \(its limit is 6,000,000 values\)\. Open it on a computer\./, phoneOptions);
    assert.deepEqual(phone.errors, [], 'the phone: no page error');
    await phone.context.close();

    console.log('create data, share link: copy, open elsewhere with the same values, a seed for each student, refusals and the phone all check out');
} finally {
    await browser.close();
    await server.close();
}
