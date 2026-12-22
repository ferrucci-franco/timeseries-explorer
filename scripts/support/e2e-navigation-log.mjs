// Say what navigated, and why, when an e2e loses its page.
//
// Imported for its effect by every e2e script. It prints nothing while a run
// goes well; when a page navigates on its own, or the dev server reloads it,
// the line is in the CI log beside the failure.
//
// Why: a browser check failed once in `e2e:gridded-netcdf` with "Execution
// context was destroyed, most likely because of a navigation", while a saved
// project was loading, and left nothing to go on (#394). Two of the three
// candidates have since been ruled out — the version check cannot fire, since
// `vite.config.js` reads GIT_SHA once for both the bundle and the version.json
// the dev server answers; and Vite's dependency optimizer is not it either,
// since with a cold cache the first request already bundles all ten of the
// app's packages whether or not they are declared in `optimizeDeps.include`
// (measured, and again on PR #575: "the scanner found every used
// dependency"). The same message in `e2e:lazy-mat` (PR #575) turned out not to
// be a navigation at all, but the browser dropping an evaluate's answer —
// settleInQuietTask below is why that no longer happens, and the post-mortem
// of a failed evaluate is how it was told apart.
//
// What it prints, each with the seconds since the script started:
//
//   · every main-frame navigation to a new document (not a same-document
//     one: a `history.pushState` replaces nothing), with its URL — a `?build=` address is the
//     version check reloading to another build, the same address is a reload;
//   · the page's own account of it: the Vite client writes "[vite] page
//     reload", an outdated optimize dep or a lost connection to the console
//     before it replaces the page, so the server's reason arrives here;
//   · a crashed page, and a worker that died — a renderer that goes down
//     reads as a destroyed context too.
//
// It patches the `chromium.launch` the scripts already call, which is why
// importing it is enough: the module hands back the same object this wraps.

import { chromium } from 'playwright';

const started = Date.now();
const at = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const say = (what, detail) => console.log(`[e2e ${at()}] ${what}${detail ? `: ${detail}` : ''}`);

// What the Vite client says when the page is about to be replaced. Not its
// "connecting…" and "connected.", which every page load writes and which
// explain nothing: this log is for lines that come before a page goes.
const REASON = /outdated optimize dep|page reload|server connection lost|hmr update|invalidat/i;

const WATCHED = Symbol.for('omv.e2e.navigationLog');

// An evaluate whose function returns a promise answers from a quiet task.
//
// Why: in the Chromium the pinned Playwright runs (141), the browser's
// debugger holds the promise an evaluate waits for only weakly. Once that
// promise has settled, nothing else holds it; if a garbage collection comes
// before the debugger's own callback has run — after the microtasks queued
// ahead of it, which the app's work leaves plenty of — the promise is
// collected and the call fails with "Promise was collected", which Playwright
// reports as "Execution context was destroyed, most likely because of a
// navigation". The page is untouched and the call itself was answered.
// `e2e:lazy-mat` lost its second `run_data_tool` this way in about one run in
// three on CI (PR #575; measured with the protocol log), while newer Chromium,
// which keeps the promise until it is read, never does.
//
// So the answer is handed back from a timer task of its own: by then the app's
// microtasks have run, and between the promise settling and the debugger's
// callback there is nothing left to allocate, so nothing to collect it. The
// function runs exactly as Playwright would run it (the same `String(fn)`, in
// the page, with the same argument); one that does not return a promise is
// answered as before, at once.
function settleInQuietTask({ source, arg, hasArg }) {
    // eslint-disable-next-line no-eval
    const fn = (0, eval)(`(${source})`);
    const value = hasArg ? fn(arg) : fn();
    if (!value || typeof value.then !== 'function') return value;
    return Promise.resolve(value).then(result => new Promise(resolve => setTimeout(() => resolve(result), 0)));
}

// A function written as an expression: an arrow, `function`, `async`. A
// method's shorthand (`name() {}`) is not one, and goes to Playwright as is.
const EXPRESSION = /^\s*(?:async\b\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/;
const settles = body => typeof body === 'function' && EXPRESSION.test(String(body));

function watchPage(page) {
    // Once per page: `browser.newPage()` goes through the public
    // `newContext()` and `context.newPage()`, both wrapped below, so a page
    // created that way arrives here twice — and a listener added twice says
    // everything twice.
    if (!page || page[WATCHED]) return page;
    page[WATCHED] = true;
    // A navigation the script asked for is not news. `goto` and `reload` raise
    // this while they run, so what prints is a page that left on its own.
    let asked = 0;
    for (const name of ['goto', 'reload', 'goBack', 'goForward', 'setContent']) {
        const original = page[name]?.bind(page);
        if (!original) continue;
        page[name] = async (...args) => {
            asked += 1;
            try {
                return await original(...args);
            } finally {
                asked -= 1;
            }
        };
    }
    // "Execution context was destroyed" is not always a navigation:
    // Playwright gives that message to any error the browser answers an
    // evaluate with that is not the page's own exception — "Promise was
    // collected" (see settleInQuietTask below), a result it could not send. So
    // when an evaluate fails with it, wait for the events still on their way
    // (a navigation, a crash) and say which it was, before the script's
    // uncaught error ends the process and takes them with it.
    let documents = 0;
    let crashed = false;
    page.on('crash', () => { crashed = true; });
    const postMortem = async (error, before) => {
        if (!/Execution context was destroyed/.test(error?.message || '')) return;
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (crashed) return say('the evaluate failed because the page crashed');
        if (page.isClosed()) return say('the evaluate failed because the page closed');
        const replaced = documents - before;
        let state = '';
        try {
            state = JSON.stringify(await evaluate(() => ({
                url: location.href,
                app: !!globalThis.app,
                files: globalThis.app?.plotManager?.files?.size ?? null,
                since: Math.round(performance.now()),
            })));
        } catch (inner) {
            state = `unreadable (${inner.message.split('\n')[0]})`;
        }
        say(replaced
            ? `the evaluate failed: the page was replaced (${replaced} navigation${replaced > 1 ? 's' : ''} of the main frame)`
            : 'the evaluate failed but the page was not replaced: the browser dropped the answer, not a navigation', state);
    };
    // And a reload the script asks for from inside the page is not news
    // either, which several checks do to see what survives one:
    // `page.evaluate(() => location.reload())`. That is the same navigation as
    // `page.reload()` as far as this log is concerned, and counting it is what
    // makes the rest of the log mean something: a run of the suite printed
    // seven of those, from a check that passed.
    //
    // Only an evaluate whose own source navigates counts — `String(fn)` is that
    // source — because every check calls evaluate constantly, and a blanket
    // grace after each one would blind this. The grace is for the navigation
    // itself, which commits after the call has returned.
    const NAVIGATES = /location\s*\.\s*(?:reload|replace|assign|href)|\blocation\s*=|\.submit\s*\(/;
    const NAVIGATION_GRACE_MS = 2000;
    const evaluate = page.evaluate.bind(page);
    for (const name of ['evaluate', 'evaluateHandle']) {
        const original = page[name]?.bind(page);
        if (!original) continue;
        page[name] = async (body, ...rest) => {
            if (!NAVIGATES.test(typeof body === 'function' ? String(body) : String(body ?? ''))) {
                const before = documents;
                try {
                    if (name === 'evaluate' && settles(body)) {
                        try {
                            return await original(settleInQuietTask, { source: String(body), arg: rest[0], hasArg: rest.length > 0 });
                        } catch (error) {
                            // A page whose policy forbids eval never ran the
                            // function: Playwright runs it its own way.
                            if (!/EvalError|unsafe-eval/.test(error?.message || '')) throw error;
                        }
                    }
                    return await original(body, ...rest);
                } catch (error) {
                    await postMortem(error, before);
                    throw error;
                }
            }
            asked += 1;
            try {
                return await original(body, ...rest);
            } finally {
                setTimeout(() => { asked = Math.max(0, asked - 1); }, NAVIGATION_GRACE_MS).unref?.();
            }
        };
    }
    // A new document in the main frame is what loses the page, and every new
    // document starts with a navigation request: a reload, the dev server's
    // full reload, a link, a form. `framenavigated` is not that signal — it
    // also fires for a same-document navigation, which leaves the page as it
    // was: the compact layout's `history.pushState`, which gives Back its
    // layers (_pushCompactHistory), printed this line twice in every run of
    // `e2e:create-data` and `e2e:python-panel`, at the same address, on runs
    // that passed — and read as the dev server reloading the page.
    let lastUrl = '';
    let lastAt = 0;
    page.on('request', (request) => {
        if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
        documents += 1;
        if (asked > 0) return;
        const url = request.url();
        const now = Date.now();
        if (url === lastUrl && now - lastAt < 1000) return;
        lastUrl = url;
        lastAt = now;
        say('main frame navigated on its own', url);
    });
    page.on('console', (message) => {
        const text = message.text() || '';
        if (REASON.test(text)) say('page says', text.slice(0, 300));
    });
    // A renderer that goes down reads as a destroyed context too. Its workers
    // closing is not a signal: the app ends them whenever a file is released.
    page.on('crash', () => say('page crashed'));
    return page;
}

function watchBrowser(browser) {
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...args) => watchPage(await newPage(...args));
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...args) => {
        const context = await newContext(...args);
        const contextPage = context.newPage.bind(context);
        context.newPage = async (...inner) => watchPage(await contextPage(...inner));
        return context;
    };
    return browser;
}

const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => watchBrowser(await launch(...args));
