// Python, from the page's side: starts the worker, sends it code, hands back
// what it printed and what it answered, and stops it.
//
//   const engine = createPythonEngine();
//   const out = await engine.run('import numpy as np\nnp.arange(5).sum()', {
//       onOutput: ({ stream, text }) => ...   // 'stdout' | 'stderr' | 'package'
//   });
//   out  ->  { ok: true, value: '10' }
//        ->  { ok: false, error: { type: 'ZeroDivisionError', message: <traceback> } }
//
// A Python exception is an answer (`ok: false`), as in any console. run()
// rejects only when there is no Python to answer: a PythonEngineError whose
// `code` says why.
//
// Nothing is downloaded until the first start() or run(). The variables live
// in the worker, across runs, until stop().
//
// stop() terminates the worker. It is the only way to stop Python that is in
// the middle of a computation: an interrupt it could hear needs a
// SharedArrayBuffer, which needs cross-origin isolation headers the app's
// hosts do not send (see src/core/worker-pool.js). So stopping costs the
// variables, and the next run starts a new interpreter.
import { canUseWorkers, spawnWorker } from '../core/worker-pool.js';
import { PYODIDE_MANIFEST, pyodideIndexUrl, readPyodideManifest } from './pyodide-assets.js';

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

const defaultSpawn = () => spawnWorker('python', () => new Worker(new URL('../workers/python-worker.js', import.meta.url), { type: 'module' }));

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
     */
    constructor({ baseUrl, spawn, canSpawn, fetchText } = {}) {
        this._baseUrl = baseUrl ?? globalThis.document?.baseURI ?? '';
        this._spawn = spawn || defaultSpawn;
        this._canSpawn = canSpawn || (() => canUseWorkers('python'));
        this._fetchText = fetchText || defaultFetchText;
        this._worker = null;
        this._starting = null;
        this._startWaiter = null;
        this._manifest = null;
        this._runs = new Map();   // id -> { resolve, reject, onOutput }
        this._seq = 0;
        this._listeners = new Set();
        /** 'off' | 'starting' | 'ready' | 'running' */
        this.state = 'off';
        /** `{ pyodide, python, ms }` once started, null otherwise. */
        this.info = null;
    }

    /** Calls `listener(state, engine)` on every change of state; returns the undo. */
    subscribe(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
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
            try {
                worker = this._spawn();
            } catch (cause) {
                throw new PythonEngineError(PYTHON_NO_WORKERS, 'The Python worker could not be started.', { cause });
            }
            this._worker = worker;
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
        if (message.type === 'status') {
            if (message.phase === 'ready') {
                this.info = { pyodide: message.pyodide, python: message.python, ms: message.ms };
                const waiter = this._startWaiter;
                this._startWaiter = null;
                this._setState(this._runs.size ? 'running' : 'ready');
                waiter?.resolve(this.info);
            } else if (message.phase === 'failed') {
                this._lost(new PythonEngineError(PYTHON_START_FAILED, `Python did not start: ${message.error?.message || 'unknown error'}`));
            }
            return;
        }
        const run = this._runs.get(message.id);
        if (!run) return;
        if (message.type === 'result') {
            this._runs.delete(message.id);
            if (this._worker && !this._startWaiter) this._setState(this._runs.size ? 'running' : 'ready');
            run.resolve(message.ok ? { ok: true, value: message.value ?? null } : { ok: false, error: message.error });
            return;
        }
        if (message.type === 'stdout' || message.type === 'stderr' || message.type === 'package') {
            try { run.onOutput?.({ stream: message.type, text: String(message.text ?? '') }); } catch { /* the caller's own problem */ }
        }
    }

    /**
     * Runs `code` in the console's namespace, after the runs already asked for.
     * @param {string} code
     * @param {object} [options]
     * @param {(chunk: { stream: 'stdout'|'stderr'|'package', text: string }) => void} [options.onOutput]
     * @param {string} [options.filename] the name a traceback gives this code; `<console N>` without one
     * @returns {Promise<{ ok: true, value: string|null } | { ok: false, error: { type: string, message: string } }>}
     */
    async run(code, { onOutput, filename = '' } = {}) {
        await this.start();
        const worker = this._worker;
        if (!worker) throw stoppedError();
        const id = ++this._seq;
        return new Promise((resolve, reject) => {
            this._runs.set(id, { resolve, reject, onOutput });
            this._setState('running');
            worker.postMessage({ type: 'run', id, code: String(code ?? ''), filename: String(filename || '') });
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
        try { worker?.terminate(); } catch { /* already gone */ }
        const waiter = this._startWaiter;
        this._startWaiter = null;
        const runs = [...this._runs.values()];
        this._runs.clear();
        this._setState('off');
        waiter?.reject(error);
        for (const run of runs) run.reject(error);
    }
}

function stoppedError() {
    return new PythonEngineError(PYTHON_STOPPED, 'Python was stopped; its variables are gone.');
}

/** The engine the app uses: Pyodide from the app's own folder, in a worker. */
export function createPythonEngine(options) {
    return new PythonEngine(options);
}
