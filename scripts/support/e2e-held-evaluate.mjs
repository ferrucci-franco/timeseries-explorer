// `page.evaluate` whose answer the garbage collector cannot take away.
//
// Installed on every page by scripts/support/e2e-navigation-log.mjs, which
// every e2e imports.
//
// Why. A check that awaited a long call in the page — `page.evaluate(() =>
// window.app._aiRunner().call('run_data_tool', …))` — failed now and then on
// CI with "Execution context was destroyed, most likely because of a
// navigation" (e2e:ai-data-tools, e2e:lazy-mat, and #394 before them). Nothing
// had navigated: the same document was still there, with the same time origin,
// the app's call had finished and resolved in the page, and Chromium had
// destroyed no context. The protocol's own answer was "Promise was collected";
// Playwright rewrites every protocol error of an evaluation into that sentence
// about a navigation.
//
// The mechanism, in V8's inspector (src/inspector/injected-script.cc,
// ProtocolPromiseHandler): `Runtime.callFunctionOn` with `awaitPromise` chains
// its callbacks onto the promise it is handed, and holds that promise only
// weakly, to notice one that can never settle. For `page.evaluate`, Playwright
// hands it a promise of its own — an async wrapper around the page function's
// promise that serializes the result — which nothing else holds. When that
// wrapper resolves, its reactions go to the microtask queue and the promise is
// unreachable; if a garbage collection runs before the inspector's callback
// does (the microtasks queued ahead of it are the app's, and allocate, on a
// page holding a 400 MB heap), the weak handle fires first and the answer is
// lost as "Promise was collected". Measured on CI (Chromium 141): ~1 run of
// e2e:lazy-mat in 3 failed so, always on a call whose page side had resolved.
//
// The fix keeps the promise the inspector waits on reachable until the
// inspector has answered: the page function runs inside `evaluateHandle`,
// which hands the inspector that very promise (no wrapper), and the page keeps
// it in a map until Node has the handle. Its value then comes back by value
// through the handle — a synchronous evaluation, with no microtask of the app
// in between. The map forgets each promise on the next call. This is the
// pattern Playwright's own `waitForFunction` uses (it awaits `h.result` of an
// object a handle holds), which is why waits never lost their answer.
//
// A function given as a string, and one whose source navigates (handled by
// the caller), go through the original `evaluate` unchanged.

const HELD = '__e2eHeldEvaluations';

// Playwright's own normalization of a function's source (`String(fn)`), so a
// method shorthand reads as it does there.
function functionSource(fn) {
    let source = String(fn).trim();
    try {
        new Function(`(${source})`);
    } catch {
        source = source.startsWith('async ') ? `async function ${source.slice('async '.length)}` : `function ${source}`;
        new Function(`(${source})`);
    }
    return `(${source})`;
}

/**
 * The `evaluate` to put on `page`, built on its original `evaluate` and
 * `evaluateHandle` (bound).
 */
export function heldEvaluate(evaluate, evaluateHandle) {
    let nextToken = 0;
    // Tokens whose answer has reached Node: the page drops them on the next call.
    const answered = [];
    return async function evaluateHeld(body, arg) {
        if (typeof body !== 'function') return evaluate(body, arg);
        const token = ++nextToken;
        const forget = answered.splice(0);
        let handle;
        try {
            handle = await evaluateHandle(([source, arg, token, forget, key]) => {
                const held = globalThis[key] || (globalThis[key] = new Map());
                for (const done of forget) held.delete(done);
                let promise;
                try {
                    promise = Promise.resolve((0, eval)(source)(arg));
                } catch (error) {
                    promise = Promise.reject(error);
                }
                held.set(token, promise);
                return promise;
            }, [functionSource(body), arg, token, forget, HELD]);
        } catch (error) {
            answered.push(token);
            // Named as the call the script made.
            for (const key of ['message', 'stack']) {
                if (typeof error?.[key] === 'string') error[key] = error[key].replace(/(\w+)\.evaluateHandle:/, '$1.evaluate:');
            }
            throw error;
        }
        answered.push(token);
        try {
            return await handle.evaluate(value => value);
        } finally {
            handle.dispose().catch(() => {});
        }
    };
}
