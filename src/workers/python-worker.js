// The worker Python runs in (src/python/python-runtime.js has the behaviour;
// src/python/python-engine.js is the page's side).
//
// Pyodide is not bundled with the app's code: its loader is imported at run
// time from the app's own pyodide/ folder (scripts/fetch-pyodide.mjs puts it
// there), and the loader fetches the interpreter and the wheels from that same
// folder. So a page that never uses Python downloads none of it, and nothing
// is asked of another host.
//
//   -> { type: 'init', indexURL }      once, before anything else
//   -> { type: 'run', id, code, filename?, shown? }
//   -> { type: 'complete', id, text }
//   -> { type: 'help', id, text }
//   -> { type: 'fetch', id, request }
//   -> { type: 'clear', id }
//   -> { type: 'pip', id, request }     the one message that may ask another host
//   -> { type: 'figure-file', id, key, format } · { type: 'figures-forget' }
//   -> { type: 'load-begin', id, spec } · { type: 'load-chunk', id, time, columns }
//      · { type: 'load-end', id } · { type: 'load-abort', id }
//   <- the messages listed in python-runtime.js
//
// There is no "stop" message: Python running in this thread cannot hear one.
// The page stops a run by terminating the worker, which takes the interpreter
// and every variable with it.
import { createPythonRuntime } from '../python/python-runtime.js';

let runtime = null;

self.onmessage = event => {
    const message = event.data || {};
    if (message.type === 'init') {
        if (runtime) return;
        const indexURL = String(message.indexURL || '');
        runtime = createPythonRuntime({
            indexURL,
            loadPyodide: async options => {
                const { loadPyodide } = await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`);
                return loadPyodide(options);
            },
            post: (reply, transfer) => self.postMessage(reply, transfer || []),
        });
        // A failure is posted as a status; nothing here waits for the start.
        runtime.start().catch(() => {});
        return;
    }
    if (!runtime) return;
    if (message.type === 'run') runtime.run(message.id, message.code, message.filename, message.shown);
    else if (message.type === 'complete') runtime.complete(message.id, message.text);
    else if (message.type === 'help') runtime.help(message.id, message.text);
    else if (message.type === 'fetch') runtime.fetch(message.id, message.request);
    else if (message.type === 'pip') runtime.pip(message.id, message.request);
    else if (message.type === 'figure-file') runtime.figureFile(message.id, message.key, message.format);
    else if (message.type === 'figures-forget') runtime.forgetFigures();
    else if (message.type === 'clear') runtime.clear(message.id);
    else if (message.type === 'load-begin') runtime.loadBegin(message.id, message.spec);
    else if (message.type === 'load-chunk') runtime.loadChunk(message.id, message.time, message.columns);
    else if (message.type === 'load-end') runtime.loadEnd(message.id);
    else if (message.type === 'load-abort') runtime.loadAbort(message.id);
};
