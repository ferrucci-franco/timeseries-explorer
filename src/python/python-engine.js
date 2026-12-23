// Python, from the page's side: starts the worker, sends it code, hands back
// what it printed and what it answered, and stops it.
//
//   const engine = createPythonEngine();
//   const out = await engine.run('import numpy as np\nnp.arange(5).sum()', {
//       onOutput: ({ stream, text }) => ...   // 'stdout' | 'stderr' | 'package' | 'value'
//   });                                       // or { stream: 'figure', png, key }
//   out  ->  { ok: true, value: '10' }
//        ->  { ok: false, error: { type: 'ZeroDivisionError', message: <traceback> } }
//
// A Python exception is an answer (`ok: false`), as in any console. run()
// rejects only when there is no Python to answer: a PythonEngineError whose
// `code` says why.
//
// Nothing is downloaded until the first start() or run(). The variables live
// in the worker, across runs, until stop(); `engine.variables` describes them
// (name, type, size, a preview: see src/python/python-helpers.js) and
// onVariables() tells when the list changed. load() hands it the columns of
// a file of the app's, as `sig`, `t` and `fs` or as `df`.
//
// stop() terminates the worker. It is the only way to stop Python that is in
// the middle of a computation: an interrupt it could hear needs a
// SharedArrayBuffer, which needs cross-origin isolation headers the app's
// hosts do not send (see src/core/worker-pool.js). So stopping costs the
// variables, and the next run starts a new interpreter.
import { canUseWorkers, spawnWorker } from '../core/worker-pool.js';
import { PYODIDE_CATALOGUE, PYODIDE_MANIFEST, pyodideIndexUrl, readPyodideManifest } from './pyodide-assets.js';
import { LockedPythonWorker } from './python-network-lock.js';

/** The page cannot start a worker (the portable page opened from file://). */
export const PYTHON_NO_WORKERS = 'PYTHON_NO_WORKERS';
/** The build has no pyodide/ folder (a checkout that never ran the fetch). */
export const PYTHON_NOT_IN_BUILD = 'PYTHON_NOT_IN_BUILD';
/** Pyodide was there and did not start. */
export const PYTHON_START_FAILED = 'PYTHON_START_FAILED';
/** The worker died on its own; out of memory, most often. */
export const PYTHON_WORKER_LOST = 'PYTHON_WORKER_LOST';
/** stop() was called. */
export const PYTHON_STOPPED = 'PYTHON_STOPPED';

export class PythonEngineError extends Error {
    constructor(code, message, options) {
        super(message, options);
        this.name = 'PythonEngineError';
        this.code = code;
    }
}

// `locked`: Python may not reach the internet (src/python/python-network-lock.js).
const defaultSpawn = ({ locked = false, message = '' } = {}) => (locked && typeof document !== 'undefined'
    ? new LockedPythonWorker({ scriptUrl: () => import('./python-worker-url.js').then(module => module.default), message })
    : spawnWorker('python', () => new Worker(new URL('../workers/python-worker.js', import.meta.url), { type: 'module' })));

async function defaultFetchText(url) {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
}

export class PythonEngine {
    /**
     * @param {object} [options] all for the tests; the app passes none
     * @param {string} [options.baseUrl] the page's URL
     * @param {() => Worker} [options.spawn]
     * @param {() => boolean} [options.canSpawn]
     * @param {(url: string) => Promise<string>} [options.fetchText]
     * @param {{ locked: () => boolean, message?: () => string }} [options.network]
     *   whether the next start may not reach the internet, and what Python
     *   reads when it tries (the app's; without it, Python is not locked)
     */
    constructor({ baseUrl, spawn, canSpawn, fetchText, network } = {}) {
        this._baseUrl = baseUrl ?? globalThis.document?.baseURI ?? '';
        this._spawn = spawn || defaultSpawn;
        this._canSpawn = canSpawn || (() => canUseWorkers('python'));
        this._fetchText = fetchText || defaultFetchText;
        this._network = network || null;
        this._worker = null;
        this._starting = null;
        this._startWaiter = null;
        this._manifest = null;
        this._catalogue = null;
        this._runs = new Map();   // id -> { resolve, reject, onOutput }
        this._completions = new Map();   // id -> resolve
        this._helps = new Map();         // id -> resolve
        this._fetches = new Map();   // id -> { resolve, reject }
        this._figureFiles = new Map(); // id -> { resolve, reject }
        this._clears = new Map();   // id -> { resolve, reject }
        this._loads = new Map();   // id -> { waiter: { resolve, reject } | null, onOutput }
        this._seq = 0;
        this._listeners = new Set();
        this._variableListeners = new Set();
        /** The console's variables as of the last run; empty with no interpreter. */
        this.variables = [];
        /** 'off' | 'starting' | 'ready' | 'running' */
        this.state = 'off';
        /** `{ pyodide, python, ms }` once started, null otherwise. */
        this.info = null;
        /**
         * How the running Python reaches the internet: null with no worker;
         * `{ locked: false }`; or `{ locked: true, enforced }`, where enforced
         * is null until the worker has checked that the browser applies the
         * lock, then true or false.
         */
        this.network = null;
    }

    /** Calls `listener(state, engine)` on every change of state; returns the undo. */
    subscribe(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    /** Calls `listener(variables, engine)` when the list of variables changes; returns the undo. */
    onVariables(listener) {
        this._variableListeners.add(listener);
        return () => this._variableListeners.delete(listener);
    }

    _setVariables(list) {
        if (!list.length && !this.variables.length) return;
        this.variables = list;
        for (const listener of [...this._variableListeners]) {
            try { listener(list, this); } catch { /* a listener's own problem */ }
        }
    }

    _setState(state) {
        if (this.state === state) return;
        this.state = state;
        for (const listener of [...this._listeners]) {
            try { listener(state, this); } catch { /* a listener's own problem */ }
        }
    }

    /**
     * What the build shipped, or null when this build has no Python. A null is
     * not kept: the next call asks again.
     */
    manifest() {
        if (!this._manifest) {
            const indexUrl = pyodideIndexUrl(this._baseUrl);
            const reading = (async () => {
                if (!indexUrl) return null;
                try {
                    return readPyodideManifest(JSON.parse(await this._fetchText(`${indexUrl}${PYODIDE_MANIFEST}`)));
                } catch {
                    return null;
                }
            })();
            this._manifest = reading;
            reading.then(manifest => {
                if (!manifest && this._manifest === reading) this._manifest = null;
            });
        }
        return this._manifest;
    }

    /** Starts the interpreter if it is not started. Resolves with `info`. */
    start() {
        if (this._starting) return this._starting;
        const starting = (async () => {
            if (!this._canSpawn()) {
                throw new PythonEngineError(PYTHON_NO_WORKERS, 'This page cannot start a worker, so it has no Python.');
            }
            const manifest = await this.manifest();
            // stop() while the manifest was being read.
            if (this._starting !== starting) throw stoppedError();
            if (!manifest) {
                throw new PythonEngineError(PYTHON_NOT_IN_BUILD, 'This build of the app does not include Python (npm run fetch:pyodide puts it there).');
            }
            let worker = null;
            const locked = !!this._network?.locked?.();
            try {
                worker = this._spawn({ locked, message: locked ? String(this._network.message?.() || '') : '' });
            } catch (cause) {
                throw new PythonEngineError(PYTHON_NO_WORKERS, 'The Python worker could not be started.', { cause });
            }
            this._worker = worker;
            this.network = locked ? { locked: true, enforced: null } : { locked: false };
            const ready = new Promise((resolve, reject) => { this._startWaiter = { resolve, reject }; });
            worker.addEventListener('message', event => {
                if (this._worker === worker) this._onMessage(event.data || {});
            });
            worker.addEventListener('error', event => {
                if (this._worker !== worker) return;
                event?.preventDefault?.();
                const detail = event?.message ? `: ${event.message}` : '';
                this._lost(new PythonEngineError(PYTHON_WORKER_LOST, `The Python worker stopped${detail}`));
            });
            this._setState('starting');
            worker.postMessage({ type: 'init', indexURL: pyodideIndexUrl(this._baseUrl) });
            return ready;
        })();
        this._starting = starting;
        // Whoever called start() or run() gets the rejection; this handler only
        // lets the next call try again, and keeps a start nobody awaited quiet.
        starting.catch(() => {
            if (this._starting === starting) this._starting = null;
        });
        return starting;
    }

    _onMessage(message) {
        if (message.type === 'network') {
            if (this.network?.locked) this.network = { locked: true, enforced: !!message.enforced };
            return;
        }
        if (message.type === 'status') {
            if (message.phase === 'ready') {
                this.info = { pyodide: message.pyodide, python: message.python, ms: message.ms };
                const waiter = this._startWaiter;
                this._startWaiter = null;
                this._setState(this._busy() ? 'running' : 'ready');
                waiter?.resolve(this.info);
            } else if (message.phase === 'failed') {
                this._lost(new PythonEngineError(PYTHON_START_FAILED, `Python did not start: ${message.error?.message || 'unknown error'}`));
            }
            return;
        }
        if (message.type === 'variables') {
            this._setVariables(Array.isArray(message.list) ? message.list : []);
            return;
        }
        if (message.type === 'help') {
            const resolve = this._helps.get(message.id);
            this._helps.delete(message.id);
            resolve?.(message.answer && typeof message.answer === 'object' ? message.answer : { ok: false });
            return;
        }
        if (message.type === 'completions') {
            const resolve = this._completions.get(message.id);
            this._completions.delete(message.id);
            resolve?.(Array.isArray(message.list) ? message.list.map(String) : []);
            return;
        }
        if (message.type === 'fetched') {
            const waiter = this._fetches.get(message.id);
            this._fetches.delete(message.id);
            waiter?.resolve(message.ok
                ? { ok: true, info: message.info || {}, arrays: message.arrays || [] }
                : { ok: false, error: message.error });
            return;
        }
        if (message.type === 'figure-file') {
            const waiter = this._figureFiles.get(message.id);
            this._figureFiles.delete(message.id);
            waiter?.resolve(message.ok
                ? { ok: true, bytes: message.bytes }
                : message.gone ? { ok: false, gone: true } : { ok: false, error: message.error });
            return;
        }
        if (message.type === 'cleared') {
            const waiter = this._clears.get(message.id);
            this._clears.delete(message.id);
            waiter?.resolve(message.ok
                ? { ok: true, removed: message.removed || 0, kept: Array.isArray(message.kept) ? message.kept.map(String) : [] }
                : { ok: false, error: message.error });
            return;
        }
        const load = this._loads.get(message.id);
        if (load) {
            if (message.type === 'load') {
                const waiter = load.waiter;
                load.waiter = null;
                waiter?.resolve(message);
            } else if (message.type === 'stderr' || message.type === 'package') {
                try { load.onOutput?.({ stream: message.type, text: String(message.text ?? '') }); } catch { /* the caller's own problem */ }
            }
            return;
        }
        const run = this._runs.get(message.id);
        if (!run) return;
        if (message.type === 'figure') {
            try { run.onOutput?.({ stream: 'figure', png: message.png, key: message.key || '' }); } catch { /* the caller's own problem */ }
            return;
        }
        if (message.type === 'result') {
            this._runs.delete(message.id);
            if (this._worker && !this._startWaiter) this._setState(this._busy() ? 'running' : 'ready');
            run.resolve(message.ok ? { ok: true, value: message.value ?? null } : { ok: false, error: message.error });
            return;
        }
        if (message.type === 'stdout' || message.type === 'stderr' || message.type === 'package' || message.type === 'value') {
            try { run.onOutput?.({ stream: message.type, text: String(message.text ?? '') }); } catch { /* the caller's own problem */ }
        }
    }

    /**
     * Runs `code` in the console's namespace, after the runs already asked for.
     * @param {string} code
     * @param {object} [options]
     * @param {(chunk: { stream: 'stdout'|'stderr'|'package'|'value', text: string } | { stream: 'figure', png: Uint8Array, key: string }) => void} [options.onOutput]
     * @param {string} [options.filename] the name a traceback gives this code; `<console N>` without one
     * @param {string} [options.shown] the text a traceback reads that file's lines from, when `code` is a piece of it
     * @returns {Promise<{ ok: true, value: string|null } | { ok: false, error: { type: string, message: string } }>}
     */
    async run(code, { onOutput, filename = '', shown = '' } = {}) {
        await this.start();
        const worker = this._worker;
        if (!worker) throw stoppedError();
        const id = ++this._seq;
        return new Promise((resolve, reject) => {
            this._runs.set(id, { resolve, reject, onOutput });
            this._setState('running');
            worker.postMessage({ type: 'run', id, code: String(code ?? ''), filename: String(filename || ''), shown: String(shown || '') });
        });
    }

    /**
     * `pip install` and `pip list`, done by micropip inside Python. Installing
     * is the one thing here that asks another host for anything — PyPI, and
     * the folder Pyodide publishes its builds in — and only when called: the
     * caller has the user's word for it. What is installed lasts until Python
     * stops. A run like any other: it waits its turn, shows what it prints,
     * and Stop ends it.
     * @param {{ action: 'install', requirements: string[] } | { action: 'list' }} request
     * @param {object} [options]
     * @param {(chunk: { stream: 'stdout'|'stderr'|'package', text: string }) => void} [options.onOutput]
     * @returns {Promise<{ ok: true, installed: [string, string][] } | { ok: true, packages: [string, string, string][] }
     *   | { ok: false, code: 'no-wheel'|'not-found'|'network'|'failed', names: string[], message: string }
     *   | { ok: false, error: { type: string, message: string } }>}
     */
    async pip(request, { onOutput } = {}) {
        await this.start();
        const worker = this._worker;
        if (!worker) throw stoppedError();
        const id = ++this._seq;
        const answer = await new Promise((resolve, reject) => {
            this._runs.set(id, { resolve, reject, onOutput });
            this._setState('running');
            worker.postMessage({ type: 'pip', id, request });
        });
        if (!answer.ok) return answer;
        try {
            return JSON.parse(answer.value);
        } catch {
            return { ok: false, code: 'failed', names: [], message: String(answer.value ?? '') };
        }
    }

    /**
     * What Pyodide publishes and this build does not ship (`{ pyodide, remote,
     * packages }`), or null: read from the app itself, to tell which package
     * a module that is missing belongs to.
     */
    async catalogue() {
        const indexUrl = pyodideIndexUrl(this._baseUrl);
        if (!indexUrl) return null;
        if (!this._catalogue) {
            const reading = (async () => {
                try {
                    const value = JSON.parse(await this._fetchText(`${indexUrl}${PYODIDE_CATALOGUE}`));
                    return value && typeof value.packages === 'object' ? value : null;
                } catch {
                    return null;
                }
            })();
            this._catalogue = reading;
            reading.then(value => {
                if (!value && this._catalogue === reading) this._catalogue = null;
            });
        }
        return this._catalogue;
    }

    _busy() {
        return this._runs.size > 0 || this._loads.size > 0;
    }

    /**
     * The values of variables of the console, to draw them: an axis and the
     * signals on it, as Float64Arrays (dates as milliseconds since 1970).
     * After the runs already asked for; never starts Python.
     * @param {object} request
     * @param {{ kind: 'variable', name: string } | { kind: 'loaded' } | { kind: 'rows' } | { kind: 'index', of: string }} request.axis
     *   `loaded`: the time the app handed over with the signals
     * @param {{ name: string, column?: string }[]} request.items
     * @param {number} [request.maxValues] the most numbers to hand back: past it, `info.code` is `too-large`
     * @returns {Promise<{ ok: true, info: object, arrays: Float64Array[] } | { ok: false, error: { type: string, message: string } }>}
     *   `info.ok` false with a `code` when the axis cannot be one; each of
     *   `info.items` says whether that variable came (`arrays[0]` is the
     *   axis, then one array per item that is `ok`).
     */
    fetch(request) {
        const worker = this._worker;
        if (!worker || (this.state !== 'ready' && this.state !== 'running')) return Promise.reject(stoppedError());
        const id = ++this._seq;
        return new Promise((resolve, reject) => {
            this._fetches.set(id, { resolve, reject });
            worker.postMessage({ type: 'fetch', id, request });
        });
    }

    /**
     * A matplotlib figure a run handed over, drawn again as a file of another
     * kind. `key` is the one that came with its PNG. Python keeps the last
     * few figures only, and none across a restart: `gone` says this one is no
     * longer kept. After the runs already asked for; never starts Python.
     * @param {string} key
     * @param {'svg'|'pdf'} format
     * @returns {Promise<{ ok: true, bytes: Uint8Array } | { ok: false, gone: true } | { ok: false, error: { type: string, message: string } }>}
     */
    figureFile(key, format) {
        const worker = this._worker;
        if (!worker || (this.state !== 'ready' && this.state !== 'running')) return Promise.reject(stoppedError());
        const id = ++this._seq;
        return new Promise((resolve, reject) => {
            this._figureFiles.set(id, { resolve, reject });
            worker.postMessage({ type: 'figure-file', id, key: String(key), format: String(format) });
        });
    }

    /** Lets go of the figures Python keeps for figureFile: the console no longer shows them. */
    forgetFigures() {
        if (this._worker && (this.state === 'ready' || this.state === 'running')) this._worker.postMessage({ type: 'figures-forget' });
    }

    /**
     * Deletes the variables the user's code made — what the list of variables
     * shows — and keeps what the app loaded (`sig`, `t`, `fs`, `df`), the
     * modules imported and the functions defined. Python stays as it is: no
     * restart, the packages stay loaded. After the runs already asked for;
     * never starts Python.
     * @returns {Promise<{ ok: true, removed: number, kept: string[] } | { ok: false, error: { type: string, message: string } }>}
     */
    clearVariables() {
        const worker = this._worker;
        if (!worker || (this.state !== 'ready' && this.state !== 'running')) return Promise.reject(stoppedError());
        const id = ++this._seq;
        return new Promise((resolve, reject) => {
            this._clears.set(id, { resolve, reject });
            worker.postMessage({ type: 'clear', id });
        });
    }

    /**
     * Hands the columns of a file over to Python, a chunk at a time, and sets
     * them in the console's namespace when the last one is in: as `sig`
     * (`sig["name"]`), `t` and `fs` — numpy — or as `df` — pandas. Until then
     * the namespace is as it was, and it stays so when the load fails or is
     * cancelled.
     * @param {object} spec
     * @param {'numpy'|'pandas'} spec.form
     * @param {string[]} spec.names the columns, by their name in the app
     * @param {string} spec.timeName
     * @param {'seconds'|'calendar'|'index'} spec.timeKind what the time's values are (calendar: ms since 1970)
     * @param {string} [spec.source] what `sig` says it comes from
     * @param {string} [spec.hint] what assigning to `sig` answers
     * @param {AsyncIterable<{ time: Float64Array, values: Map<string, Float64Array>, rows: number }>} chunks
     *   every chunk owns its arrays: they are transferred to the worker
     * @param {object} [options]
     * @param {AbortSignal} [options.signal] stops the load; rejects with an AbortError
     * @param {(rows: number) => void} [options.onRows] the rows in Python so far
     * @param {(chunk: { stream: 'stderr'|'package', text: string }) => void} [options.onOutput]
     * @returns {Promise<{ ok: true, info: { rows: number, fs: number|null, stepMin: number|null, stepMax: number|null, start: number|null } }
     *   | { ok: false, error: { type: string, message: string } }>}
     */
    async load(spec, chunks, { signal = null, onRows, onOutput } = {}) {
        await this.start();
        const worker = this._worker;
        if (!worker) throw stoppedError();
        const id = ++this._seq;
        const load = { waiter: null, onOutput };
        this._loads.set(id, load);
        this._setState('running');
        const names = (spec.names || []).map(String);
        const step = (message, transfer = []) => new Promise((resolve, reject) => {
            load.waiter = { resolve, reject };
            worker.postMessage({ ...message, id }, transfer);
        });
        const aborted = () => {
            if (!signal?.aborted) return;
            const error = new Error('Aborted');
            error.name = 'AbortError';
            throw error;
        };
        let open = false;
        try {
            aborted();
            let answer = await step({ type: 'load-begin', spec: { ...spec, names } });
            if (!answer.ok) return { ok: false, error: answer.error };
            open = true;
            let rows = 0;
            for await (const chunk of chunks) {
                aborted();
                const columns = names.map(name => chunk.values.get(name));
                answer = await step({ type: 'load-chunk', time: chunk.time, columns }, [chunk.time.buffer, ...columns.map(column => column.buffer)]);
                if (!answer.ok) { open = false; return { ok: false, error: answer.error }; }
                rows += chunk.rows;
                try { onRows?.(rows); } catch { /* the caller's own problem */ }
            }
            aborted();
            answer = await step({ type: 'load-end' });
            open = false;
            return answer.ok ? { ok: true, info: answer.info } : { ok: false, error: answer.error };
        } finally {
            // Python is still there with part of a load: it lets go of it.
            if (open && this._worker === worker) await step({ type: 'load-abort' }).catch(() => {});
            this._loads.delete(id);
            if (this._worker === worker && !this._startWaiter) this._setState(this._busy() ? 'running' : 'ready');
        }
    }

    /**
     * The names that can follow `text` ("np.ar" -> ["np.arange", ...]), asked
     * of the live objects. Never starts Python, never rejects: with no
     * interpreter, or one that is busy for longer than a moment, there is
     * nothing to offer.
     * @param {string} text
     * @param {{ timeoutMs?: number }} [options]
     * @returns {Promise<string[]>}
     */
    complete(text, { timeoutMs = 1500 } = {}) {
        const worker = this._worker;
        if (!worker || this.state !== 'ready') return Promise.resolve([]);
        const id = ++this._seq;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this._completions.delete(id);
                resolve([]);
            }, timeoutMs);
            this._completions.set(id, list => {
                clearTimeout(timer);
                resolve(list);
            });
            worker.postMessage({ type: 'complete', id, text: String(text ?? '') });
        });
    }

    /**
     * What `text` names ("np.linspace", "df.mean", "x"), how it is called and
     * its documentation, asked of the live objects: see help_on in
     * python-helpers.js. Never starts Python, never rejects: with no
     * interpreter the answer is `{ ok: false, reason: 'off' }`, while it
     * starts or runs, or when it does not answer in time, `reason: 'busy'`,
     * and for a name it does not know, `{ ok: false }`.
     * @param {string} text
     * @param {{ timeoutMs?: number }} [options]
     * @returns {Promise<object>}
     */
    help(text, { timeoutMs = 4000 } = {}) {
        const worker = this._worker;
        if (!worker) return Promise.resolve({ ok: false, reason: 'off' });
        if (this.state !== 'ready') return Promise.resolve({ ok: false, reason: 'busy' });
        const id = ++this._seq;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this._helps.delete(id);
                resolve({ ok: false, reason: 'busy' });
            }, timeoutMs);
            this._helps.set(id, answer => {
                clearTimeout(timer);
                resolve(answer);
            });
            worker.postMessage({ type: 'help', id, text: String(text ?? '') });
        });
    }

    /**
     * Stops Python now, whatever it is doing. The variables are lost; every
     * run still waiting rejects with PYTHON_STOPPED.
     * @returns {boolean} whether there was something to stop
     */
    stop() {
        const had = !!this._worker || !!this._starting;
        this._lost(stoppedError());
        return had;
    }

    _lost(error) {
        const worker = this._worker;
        this._worker = null;
        this._starting = null;
        this.info = null;
        this.network = null;
        try { worker?.terminate(); } catch { /* already gone */ }
        const waiter = this._startWaiter;
        this._startWaiter = null;
        const runs = [...this._runs.values()];
        this._runs.clear();
        const loads = [...this._loads.values()];
        this._loads.clear();
        const fetches = [...this._fetches.values()];
        this._fetches.clear();
        const clears = [...this._clears.values()];
        this._clears.clear();
        const figureFiles = [...this._figureFiles.values()];
        this._figureFiles.clear();
        const completions = [...this._completions.values()];
        this._completions.clear();
        for (const resolve of completions) resolve([]);
        const helps = [...this._helps.values()];
        this._helps.clear();
        for (const resolve of helps) resolve({ ok: false, reason: 'off' });
        this._setVariables([]);
        this._setState('off');
        waiter?.reject(error);
        for (const run of runs) run.reject(error);
        for (const load of loads) load.waiter?.reject(error);
        for (const fetch of fetches) fetch.reject(error);
        for (const clear of clears) clear.reject(error);
        for (const file of figureFiles) file.reject(error);
    }
}

function stoppedError() {
    return new PythonEngineError(PYTHON_STOPPED, 'Python was stopped; its variables are gone.');
}

/** The engine the app uses: Pyodide from the app's own folder, in a worker. */
export function createPythonEngine(options) {
    return new PythonEngine(options);
}
