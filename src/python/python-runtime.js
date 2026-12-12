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
//      repr(), taken in Python — what a console shows.
// An exception is an answer, not a failure: it comes back as text, traceback
// included, and the namespace stays as the code left it. So is exit(): it ends
// the run, not the interpreter.
//
// Messages posted (see src/python/python-engine.js for the other side):
//   { type: 'status', phase: 'starting' | 'ready' | 'failed', ... }
//   { type: 'package', id, text }           a package being loaded for a run
//   { type: 'stdout' | 'stderr', id, text }
//   { type: 'result', id, ok: true, value: string | null }
//   { type: 'result', id, ok: false, error: { type, message } }
//
// No worker globals here: the worker hands in how to load Pyodide and where to
// post, and scripts/test-python-engine.mjs runs this same code in Node.

// A frame of Pyodide's own machinery: the code that compiles and runs what the
// user typed. A traceback opens with two or three of them, and they say
// nothing about the user's code.
const INTERNAL_FRAME = /^ {2}File "(?:[^"]*\/_pyodide\/[^"]*|<app-console-runner>)", line \d+/;

// Runs one piece of code and answers with the repr() of its last expression.
// The repr is taken here, in Python: a value handed to JavaScript first is
// converted on the way (1000.0 arrives as the number 1000), and the console
// would show something Python never would.
const RUNNER_FILE = '<app-console-runner>';
const RUNNER_SOURCE = `
import linecache, platform
from pyodide.code import eval_code_async

async def run(source, namespace, filename):
    # So a traceback shows the line of the user's code it points at, also for
    # a function defined by an earlier run: each run has a name of its own.
    linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
    try:
        value = await eval_code_async(source, globals=namespace, filename=filename)
    except (SystemExit, KeyboardInterrupt) as leaving:
        # exit(), sys.exit() and a raised KeyboardInterrupt are meant to end a
        # program. Left alone, the event loop lets them through to the worker,
        # which dies with every variable. In a console they end the run.
        detail = "" if leaving.args in ((), (None,)) else ": " + str(leaving.args[0])
        return ["left", type(leaving).__name__, detail]
    return ["value", None if value is None else repr(value)]

[run, platform.python_version()]
`;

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
 * @param {(message: object) => void} options.post
 */
export function createPythonRuntime({ loadPyodide, indexURL, post }) {
    let pyodide = null;
    let starting = null;
    let runner = null;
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
                const made = instance.runPython(RUNNER_SOURCE, { globals: scope, filename: RUNNER_FILE });
                runner = made.get(0);
                const python = String(made.get(1));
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

    async function execute(id, code, filename) {
        try {
            await start();
        } catch (err) {
            post({ type: 'result', id, ok: false, error: { ...describe(err), engine: true } });
            return;
        }
        currentId = id;
        try {
            await pyodide.loadPackagesFromImports(code, {
                messageCallback: text => post({ type: 'package', id, text: String(text) }),
                errorCallback: text => post({ type: 'stderr', id, text: `${text}\n` }),
            });
            const answer = await runner(code, pyodide.globals, filename || `<console ${++runCount}>`);
            const [kind, first, second] = answer.toJs();
            answer.destroy();
            if (kind === 'left') {
                post({ type: 'result', id, ok: false, error: { type: String(first), message: `${first}${second}\n` } });
            } else {
                post({ type: 'result', id, ok: true, value: first === undefined || first === null ? null : String(first) });
            }
        } catch (err) {
            post({ type: 'result', id, ok: false, error: describe(err) });
        } finally {
            currentId = null;
        }
    }

    return {
        start,
        /**
         * Queues `code`; its messages carry `id`. Never rejects. `filename` is
         * the name a traceback gives the code; without one, `<console N>`.
         */
        run(id, code, filename = '') {
            queue = queue.then(() => execute(id, String(code ?? ''), String(filename || '')));
            return queue;
        },
    };
}
