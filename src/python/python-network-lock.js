// Python without the internet (the web version of the app).
//
// The app says the user's data is not sent over the web. Python is the one
// place where code the app did not write runs on that data — code the user
// pasted, or code an AI assistant wrote (src/ai/commands.js, run_python) —
// and a worker may fetch any URL it likes. So unless the user allows it (a
// box in the note on this Python, src/app/methods/python-panel-methods.js),
// Python runs in a worker that can reach nothing but the app itself and the
// package indexes `pip install` downloads from:
//
//   - The rule is a Content-Security-Policy. The app's hosts (GitHub Pages)
//     send no headers the app chooses, and a policy in the page would bind
//     the whole app (its AI providers, its maps, …). So the policy is put in
//     a hidden iframe of its own (`srcdoc`, same origin), and the worker is
//     started there from a blob: URL — a worker started from a blob: URL
//     takes the policy of the document that starts it. The bootstrap then
//     imports the real worker script, which the policy allows ('self').
//   - The worker talks to the page through a MessageChannel made in the
//     page, so what it sends is made of the page's own Arrays and typed
//     arrays, as from any worker.
//   - The bootstrap checks that the browser does apply the policy (a fetch
//     that the policy refuses must raise a `securitypolicyviolation`) and
//     says so: `{ type: 'network', locked: true, enforced }`.
//   - fetch, XMLHttpRequest, WebSocket and EventSource are wrapped so that
//     a refused address fails with a message that says why and what to do,
//     not with the browser's bare "Failed to fetch". The policy, not the
//     wrappers, is the lock: it also covers import(), fonts and the rest.
//
// The desktop app needs none of this: its main process refuses every request
// that is not the app's own (desktop/main.js).
import { PYODIDE_REMOTE_HOST, PYPI_FILES_HOST, PYPI_HOST } from './pyodide-assets.js';

/**
 * Where a locked Python may still connect, beyond the app itself: what
 * `pip install` reads and downloads. Indexes of packages, that show nobody
 * what was asked of them. A path ending in "/" admits what is under it.
 */
export const PYTHON_PACKAGE_SOURCES = Object.freeze([
    `https://${PYPI_HOST}/simple/`,
    `https://${PYPI_HOST}/pypi/`,
    `https://${PYPI_FILES_HOST}/packages/`,
    `https://${PYODIDE_REMOTE_HOST}/pyodide/`,
]);

/**
 * The Content-Security-Policy of the frame the locked worker starts in.
 * @param {string} origin the app's origin ("https://host"), named beside 'self'
 */
export function pythonNetworkPolicy(origin = '') {
    const self = ["'self'", ...(/^https?:\/\/[^/\s;,']+$/.test(origin) ? [origin] : [])].join(' ');
    const local = `${self} blob: data:`;
    return [
        "default-src 'none'",
        // Pyodide compiles WebAssembly, and Python's `js` module may eval.
        `script-src ${self} blob: 'unsafe-eval' 'wasm-unsafe-eval'`,
        `connect-src ${local} ${PYTHON_PACKAGE_SOURCES.join(' ')}`,
        `worker-src ${self} blob:`,
        `img-src ${local}`,
        `font-src ${local}`,
        `media-src ${local}`,
        "base-uri 'none'",
        "form-action 'none'",
    ].join('; ');
}

/**
 * Whether a locked Python may ask `url`: the app's origin, blob: and data:,
 * and the package sources. What the wrappers let through; the policy decides.
 * @param {string} url
 * @param {string} origin the app's origin
 */
export function pythonMayConnect(url, origin) {
    let parsed;
    try {
        parsed = new URL(String(url), origin || undefined);
    } catch {
        return false;
    }
    if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') return true;
    if (origin && parsed.origin === origin) return true;
    const href = parsed.href;
    return PYTHON_PACKAGE_SOURCES.some(prefix => href.startsWith(prefix));
}

// ─── The bootstrap that runs in the worker ──────────────────────────────────
//
// Its first message carries the port to the page, the URL of the worker
// script, the app's origin and the message a refused address raises. It is a
// function so that its text is real code; it runs only in the worker, from
// its source (`String(bootstrap)`), so it may name nothing outside itself.
// `importScript` is given to it as text: a bundler rewrites the dynamic
// imports of the code it serves, which this one must not be.
function bootstrap(importScript) {
    const PROBE = 'https://python-network-lock.invalid/';
    self.addEventListener('message', async function boot(event) {
        const data = event.data && event.data.omvPythonBoot;
        if (!data) return;
        self.removeEventListener('message', boot);
        const port = event.ports[0];
        const { url, origin, sources, message } = data;
        self.postMessage = (reply, transfer) => port.postMessage(reply, transfer || []);

        const may = address => {
            let parsed;
            try { parsed = new URL(String(address), origin); } catch { return false; }
            if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') return true;
            if (parsed.origin === origin) return true;
            return sources.some(prefix => parsed.href.startsWith(prefix));
        };
        const refused = address => new TypeError(`${message} (${String(address).slice(0, 200)})`);
        const fetchOf = self.fetch.bind(self);
        self.fetch = (input, init) => {
            const address = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
            return may(address) ? fetchOf(input, init) : Promise.reject(refused(address));
        };
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, address, ...rest) {
            if (!may(address)) throw refused(address);
            return open.call(this, method, address, ...rest);
        };
        for (const name of ['WebSocket', 'EventSource']) {
            if (typeof self[name] !== 'function') continue;
            const Native = self[name];
            self[name] = function (address, ...rest) {
                if (!may(address)) throw refused(address);
                return new Native(address, ...rest);
            };
        }

        // Does this browser apply the frame's policy to the worker? A refused
        // fetch raises a violation at once; one the browser lets through
        // fails on its own (the name cannot resolve), and carries nothing.
        let violated = false;
        const onViolation = () => { violated = true; };
        self.addEventListener('securitypolicyviolation', onViolation);
        await fetchOf(PROBE, { cache: 'no-store' }).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 50));
        self.removeEventListener('securitypolicyviolation', onViolation);
        port.postMessage({ type: 'network', locked: true, enforced: violated });

        try {
            await importScript(url);
        } catch (err) {
            port.postMessage({ type: 'status', phase: 'failed', error: { message: `The Python worker did not load: ${err?.message || err}` } });
            return;
        }
        port.onmessage = message => self.onmessage?.(message);
    });
}

// ─── The page's side ────────────────────────────────────────────────────────

let framing = null;

/** The hidden frame the locked workers start in: one for the page's life. */
function lockedFrame(origin) {
    if (framing) return framing;
    framing = new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.className = 'python-network-lock';
        frame.hidden = true;
        frame.tabIndex = -1;
        frame.setAttribute('aria-hidden', 'true');
        const policy = pythonNetworkPolicy(origin).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        frame.srcdoc = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body></body></html>`;
        frame.addEventListener('load', () => (frame.contentWindow ? resolve(frame) : reject(new Error('The frame for Python did not open.'))), { once: true });
        (document.body || document.documentElement).append(frame);
    });
    framing.catch(() => { framing = null; });
    return framing;
}

const bootUrls = new WeakMap();
function bootUrl(win) {
    let url = bootUrls.get(win);
    if (!url) {
        const source = `(${String(bootstrap)})(${'address => imp' + 'ort(address)'});\n`;
        url = win.URL.createObjectURL(new win.Blob([source], { type: 'text/javascript' }));
        bootUrls.set(win, url);
    }
    return url;
}

/**
 * A worker of Python that cannot reach the internet. Made at once, like a
 * Worker; it opens in the background, and what is posted to it meanwhile
 * waits in its port. Has what the engine uses of a Worker: postMessage,
 * terminate, and the events `message` and `error`.
 */
export class LockedPythonWorker extends EventTarget {
    /**
     * @param {object} options
     * @param {() => Promise<string>} options.scriptUrl the URL of the worker script
     * @param {string} options.message what a refused address raises in Python
     * @param {string} [options.origin] the app's origin
     */
    constructor({ scriptUrl, message, origin = globalThis.location?.origin || '' }) {
        super();
        const channel = new MessageChannel();
        this._port = channel.port1;
        this._port.onmessage = event => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        this._worker = null;
        this._closed = false;
        (async () => {
            const [frame, url] = await Promise.all([lockedFrame(origin), scriptUrl()]);
            if (this._closed) return;
            const win = frame.contentWindow;
            const worker = new win.Worker(bootUrl(win), { type: 'module', name: 'python' });
            worker.addEventListener('error', event => {
                event.preventDefault?.();
                this._fail(event.message || 'error');
            });
            worker.postMessage({
                omvPythonBoot: {
                    url: new URL(url, globalThis.document?.baseURI || origin).href,
                    origin,
                    sources: [...PYTHON_PACKAGE_SOURCES],
                    message: String(message || ''),
                },
            }, [channel.port2]);
            this._worker = worker;
        })().catch(err => this._fail(err?.message || String(err)));
    }

    postMessage(message, transfer) {
        if (!this._closed) this._port.postMessage(message, transfer || []);
    }

    terminate() {
        this._closed = true;
        try { this._worker?.terminate(); } catch { /* already gone */ }
        this._worker = null;
        this._port.close();
    }

    _fail(text) {
        if (this._closed) return;
        this.dispatchEvent(new ErrorEvent('error', { message: text, cancelable: true }));
    }
}
