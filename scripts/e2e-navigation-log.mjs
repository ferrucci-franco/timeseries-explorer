// The navigation log says something when a page leaves on its own, and
// nothing when the script asked it to go.
//
//   npm run e2e:navigation-log
//
// It is the helper every e2e imports (scripts/support/e2e-navigation-log.mjs),
// checked on a page of its own so that the next time a browser check loses its
// page the log beside the failure can be trusted — that is the whole point of
// it (#394). Nothing of the app is loaded here: a few pages of a tiny server,
// a navigation asked for (including one asked for from inside the page, which
// several checks do to see what survives a reload), one that nobody asked
// for, a same-document one (`history.pushState`, which replaces nothing), and
// a reload the Vite client would cause, said through the console the way the
// client says it. Then what the helper does to every evaluate whose function
// returns a promise — answer it from a quiet task (settleInQuietTask): the
// answers, the argument, a handle and an error come back as before.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import './support/e2e-navigation-log.mjs';

const server = createServer((request, response) => {
    const name = (request.url || '/').split('?')[0].slice(1) || 'home';
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><title>${name}</title><p>${name}</p><a id="away" href="/away">away</a>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const lines = [];
const log = console.log;
console.log = (...args) => {
    const text = args.join(' ');
    if (text.startsWith('[e2e ')) lines.push(text);
    else log(...args);
};
const since = () => lines.length;
const printed = (from) => lines.slice(from);

const browser = await chromium.launch();
try {
    const page = await browser.newPage();

    // Asked for: silent.
    let mark = since();
    await page.goto(`${base}/one`);
    await page.setContent('<!doctype html><title>one</title><p>one');
    assert.deepEqual(printed(mark), [], `a navigation the script asked for prints nothing: ${printed(mark).join(' | ')}`);

    // Asked for from inside the page — `page.evaluate(() => location.reload())`
    // is how several checks see what survives a reload — is still asked for.
    mark = since();
    await page.goto(`${base}/one`);
    await page.evaluate(() => { window.location.reload(); });
    await page.waitForTimeout(800);
    assert.deepEqual(printed(mark), [], `a reload asked for from inside the page prints nothing: ${printed(mark).join(' | ')}`);

    // That grace lasts two seconds — a navigation asked for from inside the
    // page commits after the call has returned — so the next case waits it out,
    // or it would be covered by it.
    await page.waitForTimeout(2300);

    // An evaluate that does not navigate is not given that grace: whatever the
    // page does right after one still counts.
    mark = since();
    await page.goto(`${base}/two`);
    await page.evaluate(() => document.title);
    await page.evaluate(() => { setTimeout(() => document.getElementById('away').click(), 200); });
    await page.waitForTimeout(1200);
    const navigated = printed(mark).filter(line => line.includes('navigated on its own'));
    assert.equal(navigated.length, 1, `a page that leaves on its own is said once: ${printed(mark).join(' | ')}`);
    assert.match(navigated[0], /\/away/, 'with the address it went to');

    // A same-document navigation replaces nothing: the compact layout's
    // `history.pushState` (Back closes its layers) printed this line twice in
    // every run of `e2e:create-data`, at the page's own address.
    await page.waitForTimeout(2300);
    mark = since();
    await page.evaluate(() => { history.pushState({ layer: 1 }, ''); history.pushState({ layer: 2 }, '', '#sheet'); });
    await page.waitForTimeout(500);
    assert.deepEqual(printed(mark), [], `a same-document navigation prints nothing: ${printed(mark).join(' | ')}`);

    // An evaluate whose function returns a promise is answered from a quiet
    // task — and answered the same: the value, the argument, an element
    // handle, nothing at all, and the page's own error.
    assert.equal(await page.evaluate(async () => 6 * 7), 42, 'an async function\'s value');
    assert.deepEqual(await page.evaluate(async ({ a, b }) => [a + b, typeof window], { a: 2, b: 3 }), [5, 'object'], 'with its argument');
    assert.equal(await page.evaluate(x => Promise.resolve(x), 0), 0, 'a falsy argument is still an argument');
    assert.equal(await page.evaluate(x => x === undefined), true, 'and no argument is none');
    const link = await page.$('#away');
    assert.equal(await page.evaluate(async el => el.textContent, link), 'away', 'an element handle as the argument');
    assert.deepEqual(await page.evaluate(async () => ({ list: [1, null], when: new Date(0) })), { list: [1, null], when: new Date(0) }, 'values Playwright serializes');
    assert.equal(await page.evaluate(() => document.title), 'away', 'a function that returns no promise, at once');
    await assert.rejects(page.evaluate(async () => { throw new Error('from the page'); }), /from the page/, 'the page\'s error');
    const start = Date.now();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
    assert.ok(Date.now() - start >= 300, 'a promise is waited for');

    // A page lost in the middle of an async evaluate: the log says the page
    // was replaced, before the script's error ends it.
    await page.waitForTimeout(2300);
    mark = since();
    await assert.rejects(
        page.evaluate(() => new Promise(() => setTimeout(() => document.getElementById('away').click(), 100))),
        /Execution context was destroyed/,
    );
    const replaced = printed(mark).filter(line => line.includes('the evaluate failed'));
    assert.equal(replaced.length, 1, `the failure is explained: ${printed(mark).join(' | ')}`);
    assert.match(replaced[0], /the page was replaced \(1 navigation/, 'as a page that was replaced');

    // The reason, when the page gives one: the Vite client writes these to the
    // console before it replaces the page.
    mark = since();
    await page.evaluate(() => console.log('[vite] page reload src/app/main.js'));
    await page.waitForTimeout(300);
    const says = printed(mark).filter(line => line.includes('page says'));
    assert.equal(says.length, 1, `the page's own reason is said: ${printed(mark).join(' | ')}`);
    assert.match(says[0], /\[vite\] page reload/, 'with the client\'s words');

    // An ordinary console line is not noise in this log.
    mark = since();
    await page.evaluate(() => console.log('drawing 1.2 M rows'));
    await page.waitForTimeout(300);
    assert.deepEqual(printed(mark), [], `an ordinary console line prints nothing: ${printed(mark).join(' | ')}`);

    console.log = log;
    console.log('e2e navigation log: a page that leaves on its own is named, one that was sent or stayed is not, and an async evaluate answers as before');
} finally {
    console.log = log;
    await browser.close();
    server.close();
}
