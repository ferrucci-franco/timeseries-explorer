// The Python the app runs, as seen from inside its worker: one interpreter,
// one namespace, one piece of code at a time.
//
// It is a console, not a function call: the namespace lives as long as the
// interpreter, so a variable made by one run is there for the next (the
// "common console" of docs/python-scripting-scope-notes.md, section 3).
//
// What a run does, in order:
//   1. the packages its `import` lines name are loaded, when the app ships
//      them and they are not loaded yet (numpy alone starts in a quarter of
//      the time the four take, so nothing is loaded before it is asked for);
//   2. the code runs; what it prints is posted as it is printed;
//   3. the value of its last expression, if it is not None, comes back as its
//      repr(), taken in Python — what a console shows;
//   4. the figures it left open leave as images, and the list of variables
//      is posted again.
// An exception is an answer, not a failure: it comes back as text, traceback
// included, and the namespace stays as the code left it. So is exit(): it ends
// the run, not the interpreter.
//
// Messages posted (see src/python/python-engine.js for the other side):
//   { type: 'status', phase: 'starting' | 'ready' | 'failed', ... }
//   { type: 'package', id, text }           a package being loaded for a run
//   { type: 'stdout' | 'stderr' | 'value', id, text }
//   { type: 'figure', id, png: Uint8Array, key } a matplotlib figure the run left open;
//                                           `key` asks for it again (figureFile)
//   { type: 'figure-file', id, ok, bytes }  that figure as SVG or PDF; `gone` when
//                                           Python no longer keeps it
//   { type: 'variables', list }             after every run: see python-helpers.js
//   { type: 'result', id, ok: true, value: string | null }
//   { type: 'result', id, ok: false, error: { type, message } }
//   { type: 'completions', id, list }       the answer to complete()
//   { type: 'help', id, answer }            the answer to help(): see help_on in python-helpers.js
//   { type: 'fetched', id, ok: true, info, arrays }   the answer to fetch(): Float64Arrays, transferred
//   { type: 'fetched', id, ok: false, error: { type, message } }
//   { type: 'cleared', id, ok: true, removed, kept }  the answer to clear(): how many variables went, and the names that stayed
//   { type: 'cleared', id, ok: false, error: { type, message } }
//   { type: 'load', id, step, ok: true, rows?, info? }   a step of a load done
//   { type: 'load', id, step, ok: false, error: { type, message } }
//
// A load hands the columns of a file of the app's over, a chunk at a time
// (loadBegin, loadChunk…, loadEnd — or loadAbort), and sets them in the
// namespace at the end, as `sig`, `t` and `fs` or as `df`: see Load in
// python-helpers.js. Its steps wait in the same queue as the runs, and each
// is answered, so whoever sends the chunks sends the next when the last one
// is in — the page never holds more than a chunk waiting to cross.
//
// No worker globals here: the worker hands in how to load Pyodide and where to
// post, and scripts/test-python-engine.mjs runs this same code in Node.
import { HELPERS_FILE, HELPERS_SOURCE } from './python-helpers.js';
import { PYODIDE_CATALOGUE, PYPI_HOST, catalogueEntries } from './pyodide-assets.js';

// A frame of Pyodide's own machinery: the code that compiles and runs what the
// user typed. A traceback opens with two or three of them, and they say
// nothing about the user's code.
const INTERNAL_FRAME = /^ {2}File "(?:[^"]*\/_pyodide\/[^"]*|<app-console-runner>)", line \d+/;


/**
 * A traceback without Pyodide's own frames: what Python itself would print
 * for the same code in a console.
 * @param {string} text
 * @returns {string}
 */
export function cleanTraceback(text) {
    const kept = [];
    let skipping = false;
    for (const line of String(text ?? '').split('\n')) {
        if (INTERNAL_FRAME.test(line)) {
            skipping = true;
            continue;
        }
        // A frame's own lines (the source line, the carets under it) are
        // indented deeper than its `File` line.
        if (skipping && /^ {4}/.test(line)) continue;
        skipping = false;
        kept.push(line);
    }
    return kept.join('\n');
}

/**
 * @param {object} options
 * @param {(options: object) => Promise<any>} options.loadPyodide
 * @param {string} options.indexURL the folder that holds Pyodide, with a trailing slash
 * @param {(message: object, transfer?: Transferable[]) => void} options.post
 */
export function createPythonRuntime({ loadPyodide, indexURL, post }) {
    let pyodide = null;
    let starting = null;
    let helpers = null;   // { run, variables, figures, complete, Load, fetch, clear, figureFile, forgetFigures, pip, helpOn }
    const loads = new Map();   // id -> the Python Load of a load on its way in
    let currentId = null;
    let runCount = 0;
    // Runs wait for each other: the interpreter does one thing at a time, and
    // two pieces of code awaiting in turns would share stdout.
    let queue = Promise.resolve();

    // print() hands over bytes, and a character can be split between two
    // writes: each stream keeps its own decoder.
    function writer(type) {
        const decoder = new TextDecoder('utf-8');
        return {
            write(bytes) {
                const text = decoder.decode(bytes, { stream: true });
                if (text) post({ type, id: currentId, text });
                return bytes.length;
            },
        };
    }

    function start() {
        if (!starting) {
            starting = (async () => {
                post({ type: 'status', phase: 'starting' });
                const started = Date.now();
                const instance = await loadPyodide({
                    indexURL,
                    // A worker has no window to draw in: matplotlib renders to
                    // memory, and a figure leaves as an image.
                    env: { MPLBACKEND: 'Agg' },
                });
                instance.setStdout(writer('stdout'));
                instance.setStderr(writer('stderr'));
                // In a namespace of its own: nothing of the app's shows up
                // among the user's variables.
                const scope = instance.toPy({});
                const made = instance.runPython(HELPERS_SOURCE, { globals: scope, filename: HELPERS_FILE });
                helpers = { run: made.get(0), variables: made.get(1), figures: made.get(2), complete: made.get(3), Load: made.get(5), fetch: made.get(6), clear: made.get(7), figureFile: made.get(8), forgetFigures: made.get(9), pip: made.get(10), helpOn: made.get(11) };
                const python = String(made.get(4));
                made.destroy();
                scope.destroy();
                pyodide = instance;
                post({
                    type: 'status',
                    phase: 'ready',
                    pyodide: String(instance.version || ''),
                    python,
                    ms: Date.now() - started,
                });
            })().catch(err => {
                starting = null;
                post({ type: 'status', phase: 'failed', error: describe(err) });
                throw err;
            });
        }
        return starting;
    }

    function describe(err) {
        return {
            // Pyodide's PythonError carries the exception's class in `type`
            // and the whole traceback in `message`.
            type: String(err?.type || err?.name || 'Error'),
            message: cleanTraceback(String(err?.message || err)),
        };
    }

    async function execute(id, code, filename, shown) {
        try {
            await start();
        } catch (err) {
            post({ type: 'result', id, ok: false, error: { ...describe(err), engine: true } });
            return;
        }
        currentId = id;
        try {
            // Code that installs with micropip itself (a script, the
            // assistant) finds the packages Pyodide builds as `pip install`
            // does: the list is added before micropip first reads the lock,
            // which the import just below may be.
            if (/\bmicropip\b/.test(code)) await readCatalogue().catch(() => {});
            await pyodide.loadPackagesFromImports(code, {
                messageCallback: text => post({ type: 'package', id, text: String(text) }),
                errorCallback: text => post({ type: 'stderr', id, text: `${text}\n` }),
            });
            // The value of an expression that stands alone before the last
            // line is shown where it runs, between what is printed.
            const show = text => post({ type: 'value', id, text: String(text) });
            const answer = await helpers.run(code, pyodide.globals, filename || `<console ${++runCount}>`, shown, show);
            const [kind, first, second] = answer.toJs();
            answer.destroy();
            afterRun(id);
            if (kind === 'left') {
                post({ type: 'result', id, ok: false, error: { type: String(first), message: `${first}${second}\n` } });
            } else {
                post({ type: 'result', id, ok: true, value: first === undefined || first === null ? null : String(first) });
            }
        } catch (err) {
            afterRun(id);
            post({ type: 'result', id, ok: false, error: describe(err) });
        } finally {
            currentId = null;
        }
    }

    // What a run leaves behind, posted before its result so that whoever waits
    // for the result finds the figures shown and the variables up to date.
    function afterRun(id) {
        try {
            const images = helpers.figures();
            const list = images.toJs();
            images.destroy();
            for (let index = 0; index + 1 < list.length; index += 2) {
                const png = list[index + 1];
                post({ type: 'figure', id, png, key: String(list[index]) }, [png.buffer]);
            }
        } catch { /* a figure that cannot be drawn is not the run's failure */ }
        postVariables();
    }

    function postVariables() {
        try {
            post({ type: 'variables', list: JSON.parse(String(helpers.variables(pyodide.globals))) });
        } catch { /* the list stays as it was */ }
    }

    async function completeText(id, text) {
        let list = [];
        try {
            await start();
            list = JSON.parse(String(helpers.complete(text, pyodide.globals)));
        } catch { /* nothing to offer */ }
        post({ type: 'completions', id, list });
    }

    async function helpText(id, text) {
        let answer = { ok: false, name: text };
        try {
            await start();
            answer = JSON.parse(String(helpers.helpOn(text, pyodide.globals)));
        } catch { /* no help to give */ }
        post({ type: 'help', id, answer });
    }

    // ── pip ──
    // `pip install name` is the one thing that asks another host for
    // anything, and only because the user typed it. micropip (shipped with the
    // app) finds a pure-Python package on PyPI. The packages with compiled
    // parts are the ones Pyodide builds: the app ships the published list of
    // them (the catalogue), and here they are added to the lock Pyodide
    // reads, each with the whole URL of its file — so micropip finds them and
    // Pyodide's own loader downloads them, checks them against the published
    // SHA-256 and resolves what they need (numpy and the rest still come from
    // the app). Nothing in this changes what an `import` loads by itself: a
    // package is downloaded only when it is installed.
    let catalogueRead = false;
    async function readCatalogue() {
        if (catalogueRead) return;
        const known = pyodide._api?.lockfile_packages;
        if (!known) throw new Error('This Python has no list of packages to add to.');
        const response = await fetch(`${indexURL}${PYODIDE_CATALOGUE}`);
        if (!response.ok) throw new Error(`The list of packages (${PYODIDE_CATALOGUE}) is not in this copy of the app.`);
        Object.assign(known, catalogueEntries(await response.json(), known));
        catalogueRead = true;
    }

    // Whether Python's package index answers at all: tells "no such package"
    // from "no way to ask" when micropip could not read about a name.
    async function reachesIndex() {
        try {
            const response = await fetch(`https://${PYPI_HOST}/simple/pip/`, { headers: { accept: 'application/vnd.pypi.simple.v1+json' } });
            return response.ok;
        } catch {
            return false;
        }
    }

    async function pip(id, request) {
        try {
            await start();
        } catch (err) {
            post({ type: 'result', id, ok: false, error: { ...describe(err), engine: true } });
            return;
        }
        currentId = id;
        try {
            // Before micropip is first imported: it reads the lock once. A
            // list needs no catalogue, but may be what imports micropip.
            if (request?.action === 'install') await readCatalogue();
            else await readCatalogue().catch(() => {});
            await pyodide.loadPackage('micropip', {
                messageCallback: () => {},
                errorCallback: text => post({ type: 'stderr', id, text: `${text}\n` }),
            });
            const answer = JSON.parse(String(await helpers.pip(JSON.stringify(request || {}))));
            if (!answer.ok && answer.code === 'not-found' && !(await reachesIndex())) answer.code = 'network';
            post({ type: 'result', id, ok: true, value: JSON.stringify(answer) });
        } catch (err) {
            post({ type: 'result', id, ok: false, error: describe(err) });
        } finally {
            currentId = null;
        }
    }

    // A figure the console shows, as a file of another kind: see figure_file
    // in python-helpers.js.
    async function figureFile(id, key, format) {
        let answer = null;
        try {
            await start();
            answer = helpers.figureFile(String(key), String(format));
            if (answer === undefined || answer === null) {
                post({ type: 'figure-file', id, ok: false, gone: true });
                return;
            }
            const bytes = answer.toJs();
            post({ type: 'figure-file', id, ok: true, bytes }, [bytes.buffer]);
        } catch (err) {
            post({ type: 'figure-file', id, ok: false, error: describe(err) });
        } finally {
            try { answer?.destroy?.(); } catch { /* already gone */ }
        }
    }

    // The user's variables deleted: see clear in python-helpers.js.
    async function clearVariables(id) {
        try {
            await start();
            const answer = JSON.parse(String(helpers.clear(pyodide.globals)));
            postVariables();
            post({ type: 'cleared', id, ok: true, removed: Number(answer.removed) || 0, kept: answer.kept || [] });
        } catch (err) {
            post({ type: 'cleared', id, ok: false, error: describe(err) });
        }
    }

    // The values of variables, for a plot: see fetch in python-helpers.js.
    async function fetchValues(id, request) {
        let answer = null;
        try {
            await start();
            answer = helpers.fetch(pyodide.globals, JSON.stringify(request || {}));
            const [info, ...arrays] = answer.toJs({ create_pyproxies: false });
            post({ type: 'fetched', id, ok: true, info: JSON.parse(String(info)), arrays }, arrays.map(array => array.buffer));
        } catch (err) {
            post({ type: 'fetched', id, ok: false, error: describe(err) });
        } finally {
            try { answer?.destroy(); } catch { /* already gone */ }
        }
    }

    function dropLoad(id) {
        const load = loads.get(id);
        loads.delete(id);
        try { load?.destroy(); } catch { /* already gone */ }
    }

    // One step of a load; whatever fails ends the load and is its answer.
    async function loadStep(id, step, work) {
        try {
            await start();
        } catch (err) {
            post({ type: 'load', id, step, ok: false, error: { ...describe(err), engine: true } });
            return;
        }
        try {
            post({ type: 'load', id, step, ok: true, ...(await work()) });
        } catch (err) {
            dropLoad(id);
            post({ type: 'load', id, step, ok: false, error: describe(err) });
        }
    }

    async function loadBegin(id, spec) {
        const form = spec.form === 'pandas' ? 'pandas' : 'numpy';
        await pyodide.loadPackage(form === 'pandas' ? ['numpy', 'pandas'] : ['numpy'], {
            messageCallback: text => post({ type: 'package', id, text: String(text) }),
            errorCallback: text => post({ type: 'stderr', id, text: `${text}\n` }),
        });
        dropLoad(id);
        loads.set(id, helpers.Load(form, spec.names || [], spec.timeName || 'time', spec.timeKind || 'seconds', spec.source || '', spec.hint || ''));
        return {};
    }

    function loadChunk(id, time, columns) {
        const load = loads.get(id);
        if (!load) throw new Error('This load is not open.');
        return { rows: Number(load.push(time, columns)) };
    }

    function loadEnd(id) {
        const load = loads.get(id);
        if (!load) throw new Error('This load is not open.');
        try {
            const info = JSON.parse(String(load.finish(pyodide.globals)));
            postVariables();
            return { info };
        } finally {
            dropLoad(id);
        }
    }

    return {
        start,
        /** The values of variables: `{ axis, items }` in, `{ info, arrays }` out, after the runs already asked for. */
        fetch(id, request) {
            queue = queue.then(() => fetchValues(id, request));
            return queue;
        },
        /** `pip install` and `pip list`: `{ action, requirements? }` in, a `result` whose value is the answer as JSON. */
        pip(id, request) {
            queue = queue.then(() => pip(id, request));
            return queue;
        },
        /** A figure of an earlier run as `format` ('svg', 'pdf'), after the runs already asked for. */
        figureFile(id, key, format) {
            queue = queue.then(() => figureFile(id, key, format));
            return queue;
        },
        /** The figures kept for figureFile are let go (the console was cleared). */
        forgetFigures() {
            queue = queue.then(() => {
                try { helpers?.forgetFigures(); } catch { /* nothing kept */ }
            });
            return queue;
        },
        /** Deletes the variables the user's code made, after the runs already asked for; what the app loaded stays. */
        clear(id) {
            queue = queue.then(() => clearVariables(id));
            return queue;
        },
        /** Opens a load: `{ form: 'numpy'|'pandas', names, timeName, timeKind, source, hint }`. */
        loadBegin(id, spec) {
            queue = queue.then(() => loadStep(id, 'begin', () => loadBegin(id, spec || {})));
            return queue;
        },
        /** The next rows: the time and one Float64Array per name, in the names' order. */
        loadChunk(id, time, columns) {
            queue = queue.then(() => loadStep(id, 'chunk', async () => loadChunk(id, time, columns)));
            return queue;
        },
        /** Sets what was loaded in the namespace; answers with `{ rows, fs, stepMin, stepMax, start }`. */
        loadEnd(id) {
            queue = queue.then(() => loadStep(id, 'end', async () => loadEnd(id)));
            return queue;
        },
        /** Forgets a load that will not be finished; the namespace is as it was. */
        loadAbort(id) {
            queue = queue.then(() => loadStep(id, 'abort', async () => { dropLoad(id); return {}; }));
            return queue;
        },
        /**
         * Queues `code`; its messages carry `id`. Never rejects. `filename` is
         * the name a traceback gives the code; without one, `<console N>`.
         * `shown` is the text a traceback reads that file's lines from, when
         * the code is a piece of something longer (the editor's selection).
         */
        run(id, code, filename = '', shown = '') {
            queue = queue.then(() => execute(id, String(code ?? ''), String(filename || ''), String(shown || '')));
            return queue;
        },
        /** The names that can follow `text`, after the runs already asked for. */
        complete(id, text) {
            queue = queue.then(() => completeText(id, String(text ?? '')));
            return queue;
        },
        /** What `text` names, how it is called and its documentation. */
        help(id, text) {
            queue = queue.then(() => helpText(id, String(text ?? '')));
            return queue;
        },
    };
}
