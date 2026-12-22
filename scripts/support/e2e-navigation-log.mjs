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
// (measured). What is left needs the next occurrence to say something about
// itself, which is what this is for.
//
// What it prints, each with the seconds since the script started:
//
//   · every main-frame navigation, with its URL — a `?build=` address is the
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
    // And so is a reload the script asks for from inside the page, which
    // several checks do to see what survives one:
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
    const LOST = /Execution context was destroyed|Target crashed|Target page, context or browser has been closed/;
    let rootFrameId = '';
    for (const name of ['evaluate', 'evaluateHandle']) {
        const original = page[name]?.bind(page);
        if (!original) continue;
        const guarded = async (body, rest) => {
            try {
                return await original(body, ...rest);
            } catch (error) {
                if (LOST.test(error?.message || '')) await explainLoss(error);
                throw error;
            }
        };
        page[name] = async (body, ...rest) => {
            if (!NAVIGATES.test(typeof body === 'function' ? String(body) : String(body ?? ''))) {
                return guarded(body, rest);
            }
            asked += 1;
            try {
                return await guarded(body, rest);
            } finally {
                setTimeout(() => { asked = Math.max(0, asked - 1); }, NAVIGATION_GRACE_MS).unref?.();
            }
        };
    }
    // The page went while the script was talking to it. Everything above is
    // printed as it happens, but the events of the navigation that destroyed
    // the context can reach Node after the rejection, and a script that dies
    // on it never prints them. So: wait for them, then say what is known.
    const recent = [];
    const remember = (line) => {
        recent.push(`${at()} ${line}`);
        if (recent.length > 40) recent.shift();
    };
    let crashed = false;
    let explained = false;
    async function explainLoss(error) {
        if (explained) return;
        explained = true;
        await new Promise(resolve => setTimeout(resolve, 1000));
        say('page lost', String(error?.message || error).split('\n')[0]);
        let url = '?';
        try { url = page.url(); } catch { /* closed */ }
        console.log(`  url now: ${url}${crashed ? ' (the page crashed)' : ''}${page.isClosed?.() ? ' (the page is closed)' : ''}`);
        try {
            const now = await page.evaluate(() => ({
                timeOrigin: performance.timeOrigin,
                marker: globalThis.__e2eNavigationMarker ?? null,
                readyState: document.readyState,
                app: !!globalThis.app,
                navigationType: performance.getEntriesByType('navigation')[0]?.type ?? null,
                heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
                trace: globalThis.__huntTrace?.slice(-80) ?? null,
            }));
            if (now.trace) { for (const line of now.trace) console.log(`    trace ${line}`); delete now.trace; }
            console.log(`  the page now: ${JSON.stringify(now)} (it was ${JSON.stringify(firstDocument)})`);
        } catch (err) {
            console.log(`  the page does not answer: ${String(err?.message || err).split('\n')[0]}`);
        }
        console.log('  last events (navigations, navigation requests and their initiator, contexts, console):');
        for (const line of recent) console.log(`    ${line}`);
    }
    let firstDocument = null;
    page.on('load', async () => {
        try {
            if (firstDocument) return;
            firstDocument = await page.evaluate(() => {
                globalThis.__e2eNavigationMarker = Math.random();
                return { timeOrigin: performance.timeOrigin, marker: globalThis.__e2eNavigationMarker };
            });
        } catch { /* gone again */ }
    });
    // Who started a navigation: Chromium says, before the navigation commits,
    // why (a script, a reload, a form, a link) and, through the request's
    // initiator, the stack of the script that asked for it.
    (async () => {
        try {
            const cdp = await page.context().newCDPSession(page);
            cdp.on('Page.frameRequestedNavigation', (event) => {
                if (event.frameId !== rootFrameId) return;
                const line = `navigation requested (${event.reason}${event.disposition ? `, ${event.disposition}` : ''}): ${event.url}`;
                remember(line);
                if (asked === 0) say(line);
            });
            cdp.on('Network.requestWillBeSent', (event) => {
                if (event.type !== 'Document' || event.frameId !== rootFrameId) return;
                const frames = (event.initiator?.stack?.callFrames || []).slice(0, 12)
                    .map(f => `${f.functionName || '(anonymous)'} ${f.url.replace(/^https?:\/\/[^/]+/, '')}:${f.lineNumber + 1}`);
                const line = `document request: ${event.request.url} (initiator ${event.initiator?.type || '?'}${frames.length ? `; ${frames.join(' <- ')}` : ''})`;
                remember(line);
                if (asked === 0) say(line);
            });
            for (const name of ['Runtime.executionContextDestroyed', 'Runtime.executionContextsCleared', 'Inspector.targetCrashed',
                'Inspector.detached', 'Page.documentOpened', 'Page.frameStartedLoading', 'Page.loadEventFired', 'Page.frameDetached',
                'Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.lifecycleEvent']) {
                cdp.on(name, (event) => {
                    if (name === 'Page.lifecycleEvent' && !['init', 'load', 'DOMContentLoaded'].includes(event.name)) return;
                    remember(`cdp ${name} ${JSON.stringify(event).slice(0, 200)}`);
                });
            }
            const tree = await cdp.send('Page.getFrameTree');
            rootFrameId = tree.frameTree.frame.id;
            await cdp.send('Page.enable');
            await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true });
            await cdp.send('Runtime.enable');
            await cdp.send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
        } catch {
            // Not Chromium, or the page went first: the rest of the log stands.
        }
    })();
    // Chromium raises this twice for one navigation of its own (the
    // same-document hop and the commit), and a line repeated is a line that
    // reads as two incidents.
    let lastUrl = '';
    let lastAt = 0;
    page.on('framenavigated', (frame) => {
        if (frame !== page.mainFrame()) return;
        if (asked > 0) return;
        const url = frame.url();
        const now = Date.now();
        if (url === lastUrl && now - lastAt < 1000) return;
        lastUrl = url;
        lastAt = now;
        say('main frame navigated on its own', url);
    });
    page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) remember(`main frame navigated${asked > 0 ? ' (asked)' : ''}: ${frame.url()}`);
    });
    page.on('console', (message) => {
        const text = message.text() || '';
        if (/^\[vite\]|error/i.test(text) || message.type() === 'error') remember(`console ${message.type()}: ${text.slice(0, 300)}`);
        if (REASON.test(text)) say('page says', text.slice(0, 300));
    });
    // A renderer that goes down reads as a destroyed context too. Its workers
    // closing is not a signal: the app ends them whenever a file is released.
    page.on('crash', () => { crashed = true; remember('page crashed'); say('page crashed'); });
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
