// The app's Python engine, with the real interpreter: the Pyodide of
// node_modules runs here in Node, behind a stand-in for the worker.
//
//   node scripts/test-python-engine.mjs
//
// Checked, on src/python/python-runtime.js (what runs inside the worker) and
// src/python/python-engine.js (the page's side) together:
//   · a value comes back as Python's own repr(), None as nothing; an
//     expression alone on its line before the last shows its value where it
//     runs (not one a ";" ends, not a bare string, not inside a block);
//   · one namespace across runs, with nothing of the app's in it;
//   · print() arrives as text, in order, also when a character is split
//     between two writes; stderr is told apart;
//   · an exception is an answer, with a traceback of the user's code only,
//     that shows the line it points at — also for a function an earlier run
//     defined;
//   · the list of variables after each run: the data, not the modules, the
//     functions or the private names; a preview that stays short;
//   · completion of names, attributes, keywords and builtins, asked of the
//     live objects;
//   · help on a name: what it is, its signature and parameters (from the
//     documentation's first line when Python cannot read one), its
//     documentation; never by running what was typed;
//   · runs asked for together run one after the other;
//   · the states the engine goes through;
//   · stop() rejects what was waiting, and the next run starts a new
//     interpreter with an empty namespace;
//   · every way there can be no Python has its own code: no workers, no
//     folder in the build, a start that fails, a worker that dies.
// The packages (numpy, pandas, scipy, matplotlib), the real worker and a
// Python that is stopped in the middle of a loop are checked in a browser:
// scripts/e2e-python-engine.mjs.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PYODIDE_CORE_FILES, PYODIDE_LOCK } from '../src/python/pyodide-assets.js';
import {
    PYTHON_NOT_IN_BUILD,
    PYTHON_NO_WORKERS,
    PYTHON_START_FAILED,
    PYTHON_STOPPED,
    PYTHON_WORKER_LOST,
    PythonEngine,
    PythonEngineError,
    createPythonEngine,
} from '../src/python/python-engine.js';
import { cleanTraceback, createPythonRuntime } from '../src/python/python-runtime.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const packageDir = path.dirname(require.resolve('pyodide/package.json', { paths: [projectRoot] }));
const { loadPyodide } = await import(pathToFileURL(path.join(packageDir, 'pyodide.mjs')).href);
let checks = 0;
const check = async (label, fn) => { await fn(); checks++; };

// ─── The traceback filter ─────────────────────────────────────────────────

await check('traceback', () => {
    const raw = [
        'Traceback (most recent call last):',
        '  File "/lib/python314.zip/_pyodide/_base.py", line 619, in eval_code_async',
        '    await CodeRunner(',
        '          ~~~~~~~~~~^',
        '    ...<6 lines>...',
        '    )',
        '    ^',
        '  File "<app-console-runner>", line 9, in run',
        '  File "/lib/python314.zip/_pyodide/_base.py", line 437, in run_async',
        '    coroutine = eval(self.code, globals, locals)',
        '  File "<console 3>", line 2, in <module>',
        '    half(1)',
        '    ~~~~^^^',
        '  File "<console 1>", line 2, in half',
        '    return v / 0',
        '           ~~^~~',
        'ZeroDivisionError: division by zero',
        '',
    ].join('\n');
    assert.equal(cleanTraceback(raw), [
        'Traceback (most recent call last):',
        '  File "<console 3>", line 2, in <module>',
        '    half(1)',
        '    ~~~~^^^',
        '  File "<console 1>", line 2, in half',
        '    return v / 0',
        '           ~~^~~',
        'ZeroDivisionError: division by zero',
        '',
    ].join('\n'));
    // A frame of the user's own file is kept even when its path has the word.
    const own = 'Traceback (most recent call last):\n  File "my_pyodide_notes.py", line 1, in <module>\n    1/0\nZeroDivisionError: division by zero\n';
    assert.equal(cleanTraceback(own), own);
    assert.equal(cleanTraceback('plain message'), 'plain message');
    assert.equal(cleanTraceback(undefined), '');
});

// ─── A stand-in for the worker, running the same runtime ──────────────────

const MANIFEST = JSON.stringify({
    pyodide: 'x', python: 'x', packages: [],
    files: Object.fromEntries([...PYODIDE_CORE_FILES, PYODIDE_LOCK].map(name => [name, { bytes: 1, sha256: 'x' }])),
});

class StandInWorker {
    constructor(load = loadPyodide) {
        this.listeners = { message: [], error: [] };
        this.dead = false;
        this.load = load;
        this.inits = [];
    }
    addEventListener(type, listener) { this.listeners[type].push(listener); }
    emit(type, event) { for (const listener of this.listeners[type]) listener(event); }
    postMessage(message) {
        if (message.type === 'init') {
            this.inits.push(message.indexURL);
            this.runtime = createPythonRuntime({
                loadPyodide: options => this.load({ ...options, indexURL: `${packageDir}${path.sep}` }),
                indexURL: message.indexURL,
                // As a real worker's messages: later, and never after terminate().
                post: reply => setTimeout(() => { if (!this.dead) this.emit('message', { data: structuredClone(reply) }); }, 0),
            });
            this.runtime.start().catch(() => {});
        } else if (message.type === 'run') {
            this.runtime.run(message.id, message.code, message.filename, message.shown);
        } else if (message.type === 'complete') {
            this.runtime.complete(message.id, message.text);
        } else if (message.type === 'help') {
            this.runtime.help(message.id, message.text);
        } else if (message.type === 'load-begin') {
            this.loadsBegun = (this.loadsBegun || 0) + 1;
            this.runtime.loadBegin(message.id, message.spec);
        } else if (message.type === 'load-abort') {
            this.runtime.loadAbort(message.id);
        } else if (message.type === 'fetch') {
            this.runtime.fetch(message.id, message.request);
        } else if (message.type === 'clear') {
            this.runtime.clear(message.id);
        }
    }
    terminate() { this.dead = true; }
}

function engineWith({ spawn, canSpawn = () => true, fetchText = async () => MANIFEST } = {}) {
    const workers = [];
    const engine = new PythonEngine({
        baseUrl: 'https://example.org/app/',
        canSpawn,
        fetchText,
        spawn: spawn || (() => { const worker = new StandInWorker(); workers.push(worker); return worker; }),
    });
    const states = [];
    engine.subscribe(state => states.push(state));
    return { engine, workers, states };
}
const rejection = promise => promise.then(value => assert.fail(`resolved with ${JSON.stringify(value)}`), err => err);

// ─── No Python to answer ──────────────────────────────────────────────────

await check('no workers', async () => {
    const { engine, states } = engineWith({ canSpawn: () => false });
    const err = await rejection(engine.run('1'));
    assert.ok(err instanceof PythonEngineError);
    assert.equal(err.code, PYTHON_NO_WORKERS);
    assert.equal(engine.state, 'off');
    assert.deepEqual(states, [], 'nothing was started');
});

await check('not in the build', async () => {
    const asked = [];
    let answer = async () => { throw new Error('HTTP 404'); };
    const { engine, workers } = engineWith({ fetchText: url => { asked.push(url); return answer(); } });
    assert.equal((await rejection(engine.run('1'))).code, PYTHON_NOT_IN_BUILD, 'no folder');
    assert.deepEqual(asked, ['https://example.org/app/pyodide/manifest.json'], 'next to the page');
    answer = async () => '<!doctype html><title>the app</title>';
    assert.equal((await rejection(engine.start())).code, PYTHON_NOT_IN_BUILD, 'a page in its place');
    answer = async () => JSON.stringify({ pyodide: 'x', packages: [], files: {} });
    assert.equal((await rejection(engine.start())).code, PYTHON_NOT_IN_BUILD, 'a manifest that lists no interpreter');
    assert.equal(asked.length, 3, 'a missing manifest is asked for again, not remembered');
    assert.equal(workers.length, 0, 'and no worker is started for it');
    assert.equal(await engine.manifest(), null);
});

await check('a start that fails, and one that is lost', async () => {
    const failing = engineWith({ spawn: () => new StandInWorker(async () => { throw new Error('the wasm did not compile'); }) });
    const err = await rejection(failing.engine.run('1'));
    assert.equal(err.code, PYTHON_START_FAILED);
    assert.match(err.message, /the wasm did not compile/);
    assert.equal(failing.engine.state, 'off');
    assert.deepEqual(failing.states, ['starting', 'off']);

    const throwing = engineWith({ spawn: () => { throw new Error('no script'); } });
    assert.equal((await rejection(throwing.engine.start())).code, PYTHON_NO_WORKERS, 'a worker that cannot be created');

    const lost = engineWith();
    await lost.engine.start();
    const waiting = rejection(lost.engine.run('import time\ntime.sleep(0.2)'));
    await new Promise(resolve => setTimeout(resolve, 20));
    lost.workers[0].emit('error', { message: 'out of memory', preventDefault() {} });
    const gone = await waiting;
    assert.equal(gone.code, PYTHON_WORKER_LOST);
    assert.match(gone.message, /out of memory/);
    assert.equal(lost.engine.state, 'off');
    assert.equal(lost.workers[0].dead, true, 'what is left of it is terminated');
});

// ─── The console ──────────────────────────────────────────────────────────

const { engine, workers, states } = engineWith();
const run = async (code, options) => {
    const output = [];
    const result = await engine.run(code, { onOutput: chunk => output.push(chunk), ...options });
    return { ...result, output };
};
const value = async code => {
    const result = await engine.run(code);
    assert.equal(result.ok, true, result.error?.message);
    return result.value;
};

await check('start', async () => {
    assert.equal(engine.state, 'off');
    assert.equal(engine.info, null);
    const info = await engine.start();
    assert.equal(engine.state, 'ready');
    assert.equal(info, engine.info);
    assert.match(info.python, /^3\.\d+\.\d+$/);
    assert.equal(info.pyodide, require(path.join(packageDir, 'package.json')).version);
    assert.equal(await engine.start(), info, 'a second start is the same start');
    assert.equal(workers.length, 1);
    assert.deepEqual(workers[0].inits, ['https://example.org/app/pyodide/'], 'the worker is told where the app keeps Pyodide');
    assert.deepEqual(states, ['starting', 'ready']);
});

await check('values', async () => {
    assert.equal(await value('1 + 1'), '2');
    assert.equal(await value('1000.0'), '1000.0', 'a float stays a float');
    assert.equal(await value('2 ** 100'), '1267650600228229401496703205376', 'an int keeps every digit');
    assert.equal(await value('"text"'), "'text'");
    assert.equal(await value('True'), 'True');
    assert.equal(await value('[1, 2.5, None]'), '[1, 2.5, None]');
    assert.equal(await value('None'), null, 'None shows nothing');
    assert.equal(await value('x = 5'), null, 'a statement has no value');
    assert.equal(await value('x;'), null, 'a trailing semicolon hides it');
    assert.equal(await value(''), null, 'nothing to run');
    assert.equal(await value('import asyncio\nawait asyncio.sleep(0.01, "awaited")'), "'awaited'", 'top-level await');
});

await check('one namespace, and only the user\'s names in it', async () => {
    assert.equal(await value('x * 2'), '10', 'x is still there');
    await value('def twice(v):\n    return v * 2');
    assert.equal(await value('twice(x)'), '10');
    const names = JSON.parse((await value('import json\njson.dumps(sorted(k for k in globals() if not k.startswith("_")))')).slice(1, -1));
    assert.deepEqual(names, ['asyncio', 'json', 'twice', 'x'], 'nothing the app used to run the code');
    assert.equal(await value('__name__'), "'__main__'");
});

await check('output', async () => {
    const printed = await run('print("one")\nprint("tw", end="")\nprint("o")\nprint("é ∑ 𝄞")\n7');
    assert.equal(printed.value, '7');
    assert.ok(printed.output.every(chunk => chunk.stream === 'stdout'));
    assert.equal(printed.output.map(chunk => chunk.text).join(''), 'one\ntwo\né ∑ 𝄞\n');
    // A character written in two halves arrives whole.
    const split = await run('import sys\nb = "é".encode()\nsys.stdout.buffer.write(b[:1])\nsys.stdout.flush()\nsys.stdout.buffer.write(b[1:])\nsys.stdout.flush()\nNone');
    assert.equal(split.output.filter(chunk => chunk.stream === 'stdout').map(chunk => chunk.text).join(''), 'é');
    const both = await run('import sys\nprint("out")\nprint("careful", file=sys.stderr)');
    assert.deepEqual(both.output, [{ stream: 'stdout', text: 'out\n' }, { stream: 'stderr', text: 'careful\n' }]);
    // A listener that throws does not take the run with it.
    assert.deepEqual(await engine.run('print("x")\n1', { onOutput() { throw new Error('mine'); } }), { ok: true, value: '1' });
});

await check('values on the way', async () => {
    // An expression alone on its line shows its value where it runs, between
    // what is printed; the last one is the run's value, as before.
    const many = await run('25+25+25.25*9\nprint("one")\n2 ** 10\nz = 3\nz * 2\nNone\nz + 100');
    assert.deepEqual(many.output, [
        { stream: 'value', text: '277.25\n' },
        { stream: 'stdout', text: 'one\n' },
        { stream: 'value', text: '1024\n' },
        { stream: 'value', text: '6\n' },
    ]);
    assert.equal(many.value, '103');
    // Not one a ";" ends, not a bare string, not what matplotlib-like code
    // returns while drawing; print("…", end="") comes before the value.
    const quiet = await run('"a docstring"\n1 + 1;\n3 + 3 ;  # comment\n"é" + "x"; 4 + 4\nprint("no newline", end="")\n[5, 6]\n...\n7');
    assert.deepEqual(quiet.output.map(chunk => [chunk.stream, chunk.text]), [
        ['value', '8\n'],
        ['stdout', 'no newline'],
        ['value', '[5, 6]\n'],
    ]);
    assert.equal(quiet.value, '7');
    // Only the top: nothing inside a block. Indented code (a piece of a
    // block) still runs, and the line of a traceback is the line of the code.
    const block = await run('for i in range(2):\n    i\nif True:\n    "x"\n8');
    assert.deepEqual(block.output, []);
    assert.equal(block.value, '8');
    const indented = await run('    a = 2\n    a * 21\n    a');
    assert.deepEqual(indented.output, [{ stream: 'value', text: '42\n' }]);
    assert.equal(indented.value, '2');
    const failed = await run('1 + 2\nundefined_name\n3', { filename: 'script.py' });
    assert.deepEqual(failed.output, [{ stream: 'value', text: '3\n' }]);
    assert.match(failed.error.message, /File "script\.py", line 2, in <module>\n\s+undefined_name/);
    // The name the call goes through is not the user's.
    assert.equal(await value('"__app_show_value__" in globals()'), 'False');
    await value('del a, i, z');
});

await check('exceptions', async () => {
    await value('def half(v):\n    return v / 0');
    const failed = await run('y = 1\nhalf(y)');
    assert.equal(failed.ok, false);
    assert.equal(failed.error.type, 'ZeroDivisionError');
    assert.match(failed.error.message, /^Traceback \(most recent call last\):\n {2}File "<console \d+>", line 2, in <module>\n {4}half\(y\)\n/);
    assert.match(failed.error.message, / {2}File "<console \d+>", line 2, in half\n {4}return v \/ 0\n/, 'the line of the run that defined it');
    assert.match(failed.error.message, /ZeroDivisionError: division by zero\n$/);
    assert.doesNotMatch(failed.error.message, /_pyodide|app-console-runner/, 'none of the machinery');
    assert.equal(await value('y'), '1', 'what ran before the exception stays');

    const syntax = await run('def broken(:\n    pass');
    assert.equal(syntax.error.type, 'SyntaxError');
    assert.match(syntax.error.message, /File "<console \d+>", line 1\n {4}def broken\(:/);

    const named = await run('raise ValueError("no")', { filename: 'analysis.py' });
    assert.match(named.error.message, /File "analysis\.py", line 1, in <module>\n {4}raise ValueError\("no"\)\nValueError: no\n$/);

    // A piece of a longer text, run alone: the traceback counts the lines of
    // the whole, and shows the line of a function that the piece did not carry.
    const whole = 'def third(v):\n    return v / 0\n\nthird(1)\n';
    await engine.run('def third(v):\n    return v / 0', { filename: 'script.py', shown: whole });
    const piece = await run('\n\n\nthird(1)', { filename: 'script.py', shown: whole });
    assert.match(piece.error.message, /File "script\.py", line 4, in <module>\n {4}third\(1\)\n/);
    assert.match(piece.error.message, /File "script\.py", line 2, in third\n {4}return v \/ 0\n/);

    // Meant to end a program; in a console they end the run.
    assert.deepEqual((await run('import sys\nprint("before")\nsys.exit(3)\nprint("after")')),
        { ok: false, error: { type: 'SystemExit', message: 'SystemExit: 3\n' }, output: [{ stream: 'stdout', text: 'before\n' }] });
    assert.deepEqual((await engine.run('raise SystemExit')).error, { type: 'SystemExit', message: 'SystemExit\n' });
    assert.deepEqual((await engine.run('raise KeyboardInterrupt')).error, { type: 'KeyboardInterrupt', message: 'KeyboardInterrupt\n' });
    assert.equal(await value('x'), '5', 'and the console is still there');
});

await check('variables', async () => {
    const seen = [];
    const undo = engine.onVariables(list => seen.push(list.map(row => row.name)));
    await value('speed = 2.5\nlabel = "motor"\nsamples = [1, 2, 3]\n_hidden = 1\nclass Kind: pass\nthing = Kind()');
    undo();
    assert.equal(seen.length, 1, 'told once per run');
    const names = engine.variables.map(row => row.name);
    // Not the modules imported, the functions and classes defined, or the
    // names that start with an underscore.
    assert.deepEqual(names, ['b', 'label', 'samples', 'speed', 'thing', 'x', 'y'], 'the data, sorted');
    const row = name => engine.variables.find(item => item.name === name);
    assert.deepEqual(row('speed'), { name: 'speed', type: 'float', kind: 'scalar', size: '', preview: '2.5' });
    assert.deepEqual(row('label'), { name: 'label', type: 'str', kind: 'scalar', size: '', preview: "'motor'" });
    assert.deepEqual(row('samples'), { name: 'samples', type: 'list', kind: 'other', size: '3', preview: '[1, 2, 3]' });
    assert.equal(row('thing').type, 'Kind');
    // A long value is cut short, and a repr that fails does not take the list with it.
    await value('long = list(range(1000))\ntext = "a" * 500\nclass Bad:\n    def __repr__(self): raise RuntimeError("no")\nbad = Bad()');
    assert.ok(row('long').preview.length <= 70 && row('long').preview.includes('...'), row('long').preview);
    assert.equal(row('long').size, '1000');
    assert.ok(row('text').preview.length <= 70, row('text').preview);
    assert.match(row('bad').preview, /^<Bad instance at /);
    // After a run that fails, the list is as the code left it.
    await engine.run('fresh = 1\nraise ValueError("stop")');
    assert.ok(row('fresh'), 'a variable made before the exception is listed');
    await value('del long, text, bad, fresh, speed, label, samples, thing');
});

await check('completion', async () => {
    const namesNow = () => value('sorted(k for k in globals() if not k.startswith("_"))');
    const before = await namesNow();
    assert.deepEqual(await engine.complete('tw'), ['twice'], 'a name of the user\'s, without the parenthesis');
    const methods = await engine.complete('x.bit');
    assert.deepEqual(methods, ['x.bit_count', 'x.bit_length'], 'asked of the live object');
    assert.ok((await engine.complete('impo')).includes('import'), 'a keyword');
    assert.ok((await engine.complete('pri')).includes('print'), 'a builtin');
    assert.deepEqual(await engine.complete('zzzz'), []);
    assert.deepEqual(await engine.complete('x.nothing_like_it'), []);
    assert.deepEqual(await engine.complete('missing.attr'), [], 'what cannot be completed is nothing, not an error');
    await value('half_life = 3\nhalf_done = True');
    assert.deepEqual((await engine.complete('hal')).slice(0, 3), ['half', 'half_done', 'half_life'], 'the user\'s own names first');
    await value('del half_life, half_done');
    // While Python is busy there is nothing to ask it.
    const busy = engine.run('import asyncio\nawait asyncio.sleep(0.05)');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(engine.state, 'running');
    assert.deepEqual(await engine.complete('tw'), []);
    await busy;
    assert.equal(await namesNow(), before, 'completion leaves no name behind');
});

await check('help on a name', async () => {
    const namesNow = () => value('sorted(k for k in globals() if not k.startswith("_"))');
    await value([
        'import json, math',
        'def scaled(v, factor=2.0, *, offset=0):',
        '    """Scale v.',
        '',
        '    The longer text."""',
        '    return v * factor + offset',
        'class Thing:',
        '    """A thing."""',
        '    def __init__(self, size, /, name="x"):',
        '        self.size = size',
        'class Opaque:',
        '    """opaque(x, /, y=1, *, z=2, **more)',
        '',
        '    Documented by its first line."""',
        '    __signature__ = 5',
        '    def __call__(self, *args, **kwargs):',
        '        return 0',
        'opaque = Opaque()',
        'level = 3.5',
        'box = {"inner": scaled}',
    ].join('\n'));
    const before = await namesNow();
    const fn = await engine.help('scaled');
    assert.equal(fn.ok, true);
    assert.equal(fn.kind, 'function');
    assert.equal(fn.signature, '(v, factor=2.0, *, offset=0)');
    assert.deepEqual(fn.params.map(p => [p.name, p.kind]), [['v', 'POSITIONAL_OR_KEYWORD'], ['factor', 'POSITIONAL_OR_KEYWORD'], ['offset', 'KEYWORD_ONLY']]);
    assert.deepEqual(fn.params.map(p => p.text), ['v', 'factor=2.0', 'offset=0']);
    assert.equal(fn.doc, 'Scale v.\n\nThe longer text.', 'the documentation, without its indentation');
    const cls = await engine.help('Thing');
    assert.equal(cls.kind, 'class');
    assert.equal(cls.signature, "(size, /, name='x')", 'a class is called as its __init__');
    assert.equal(cls.doc, 'A thing.');
    const module = await engine.help('json');
    assert.equal(module.kind, 'module');
    assert.equal(module.signature, null);
    assert.match(module.doc, /JSON/);
    assert.equal((await engine.help('json.dumps')).params[0].name, 'obj', 'a dotted name');
    assert.equal((await engine.help('box["inner"]')).signature, '(v, factor=2.0, *, offset=0)', 'through a written subscript');
    const builtin = await engine.help('math.sin');
    assert.equal(builtin.kind, 'function');
    assert.equal(builtin.signature, '(x, /)');
    // No signature Python can read: the first line of the documentation.
    const opaque = await engine.help('opaque');
    assert.equal(opaque.kind, 'function');
    assert.equal(opaque.signature, '(x, /, y=1, *, z=2, **more)');
    assert.deepEqual(opaque.params.map(p => [p.name, p.kind]), [['x', 'POSITIONAL_ONLY'], ['y', 'POSITIONAL_OR_KEYWORD'], ['z', 'KEYWORD_ONLY'], ['more', 'VAR_KEYWORD']]);
    // A value: what it is, and the documentation of its type.
    const data = await engine.help('level');
    assert.equal(data.kind, 'value');
    assert.equal(data.type, 'float');
    assert.equal(data.value, '3.5');
    assert.match(data.doc, /floating[- ]point number/i);
    assert.equal((await engine.help('nothing_here')).ok, false, 'a name Python does not know');
    assert.equal((await engine.help('scaled(1)')).ok, false, 'a call is never run to find its help');
    assert.equal(await namesNow(), before, 'help leaves no name behind');
    // While Python is busy it is not asked.
    const busy = engine.run('import asyncio\nawait asyncio.sleep(0.05)');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(await engine.help('scaled'), { ok: false, reason: 'busy' });
    await busy;
    await value('del scaled, Thing, Opaque, opaque, level, box, json, math');
});

await check('completion of keys, and through a subscript', async () => {
    await value([
        'import collections',
        'table = {"motor speed": [1, 2, 3], "motor torque": 4.5, "it\'s": 0, "back\\\\slash": 0, 7: "not text"}',
        'nested = {"inner": table, "list": [1.5, "text"]}',
        'made = collections.defaultdict(list)',
        'made["one"].append(1)',
        'class Counting:',
        '    asked = 0',
        '    def __getitem__(self, key):',
        '        Counting.asked += 1',
        '        return {"a": 1}',
        '    def keys(self):',
        '        Counting.asked += 1',
        '        return ["a"]',
        'counting = Counting()',
    ].join('\n'));
    assert.deepEqual(await engine.complete('table["'), ['table["motor speed"]', 'table["motor torque"]', 'table["it\'s"]', 'table["back\\\\slash"]'],
        'the text keys, in the dict\'s order, each a whole subscript');
    assert.deepEqual(await engine.complete('table["motor t'), ['table["motor torque"]']);
    assert.deepEqual(await engine.complete("table['"), ["table['motor speed']", "table['motor torque']", "table['it\\'s']", "table['back\\\\slash']"], 'with the quote that was typed');
    assert.deepEqual(await engine.complete('table["zz'), []);
    assert.deepEqual(await engine.complete('nested["inner"]["motor s'), ['nested["inner"]["motor speed"]'], 'a key of what a key gives');
    assert.deepEqual(await engine.complete('nested["inner"]["motor speed"].cou'), ['nested["inner"]["motor speed"].count'], 'a name after a subscript');
    assert.deepEqual(await engine.complete('nested["list"][1].upp'), ['nested["list"][1].upper'], 'a whole number is a key too');
    assert.deepEqual(await engine.complete('nested["list"][-1].upp'), ['nested["list"][-1].upper']);
    assert.deepEqual(await engine.complete('nested["nothing"].x'), [], 'a key that is not there is nothing, not an error');
    assert.deepEqual(await engine.complete('nested["list"][5].x'), []);
    // Asking must not run the user's code, nor change what it asks about.
    assert.deepEqual(await engine.complete('made["'), ['made["one"]']);
    assert.deepEqual(await engine.complete('made["two"].app'), []);
    assert.equal(await value('sorted(made)'), "['one']", 'a defaultdict is not made to add the key it was asked for');
    assert.deepEqual(await engine.complete('counting["'), []);
    assert.deepEqual(await engine.complete('counting["a"].ke'), []);
    assert.equal(await value('Counting.asked'), '0', 'a class of the user\'s is not called');
    assert.deepEqual(await engine.complete('len(table)["'), [], 'nor is a call');
    await value('del table, nested, made, counting, Counting, collections');
});

await check('runs wait for each other', async () => {
    const order = [];
    const first = engine.run('import asyncio\nprint("a1")\nawait asyncio.sleep(0.05)\nprint("a2")', { onOutput: chunk => order.push(chunk.text.trim()) });
    const second = engine.run('print("b")', { onOutput: chunk => order.push(chunk.text.trim()) });
    assert.equal(engine.state, 'ready', 'asked for, not yet sent: run() first waits for the start');
    await Promise.all([first, second]);
    assert.deepEqual(order, ['a1', 'a2', 'b']);
    assert.equal(engine.state, 'ready');
});

await check('stop', async () => {
    states.length = 0;
    const waiting = rejection(engine.run('import asyncio\nawait asyncio.sleep(30)'));
    const queued = rejection(engine.run('1'));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(engine.state, 'running');
    assert.equal(engine.stop(), true);
    assert.equal((await waiting).code, PYTHON_STOPPED);
    assert.equal((await queued).code, PYTHON_STOPPED, 'what was waiting behind it too');
    assert.equal(engine.state, 'off');
    assert.equal(engine.info, null);
    assert.equal(workers[0].dead, true, 'the worker is terminated');
    assert.equal(engine.stop(), false, 'nothing left to stop');
    assert.deepEqual(engine.variables, [], 'no interpreter, no variables');
    assert.deepEqual(await engine.complete('x'), [], 'and nothing to complete: asking does not start Python');
    assert.equal(engine.state, 'off');

    const fresh = await run('x');
    assert.equal(fresh.ok, false, 'a new interpreter');
    assert.equal(fresh.error.type, 'NameError', 'with an empty namespace');
    assert.equal(workers.length, 2);
    assert.deepEqual(states, ['running', 'off', 'starting', 'ready', 'running', 'ready']);
    engine.stop();
});

await check('a load called off before it begins', async () => {
    // The load itself needs numpy, which this test has no copy of: it is
    // checked in a browser (npm run e2e:python-load). Here, what the engine
    // does around it.
    const { engine: own, workers: started } = engineWith();
    await own.run('kept = 7');
    const controller = new AbortController();
    controller.abort();
    let asked = 0;
    const chunks = (async function* never() { asked++; })();
    const err = await rejection(own.load({ form: 'numpy', names: ['a'], timeName: 't', timeKind: 'seconds' }, chunks, { signal: controller.signal }));
    assert.equal(err.name, 'AbortError');
    assert.equal(asked, 0, 'no chunk is read');
    assert.ok(!started[0].loadsBegun, 'and Python is told nothing');
    assert.equal(own.state, 'ready', 'Python is idle again');
    assert.deepEqual(await own.run('kept'), { ok: true, value: '7' }, 'with its variables');
    own.stop();
});

await check('the values of variables, for a plot', async () => {
    // The values themselves need numpy, which this test has no copy of: they
    // are checked in a browser (npm run e2e:python-plot). Here, what the
    // engine does around them.
    const { engine: own } = engineWith();
    assert.equal((await rejection(own.fetch({ axis: { kind: 'rows' }, items: [] }))).code, PYTHON_STOPPED, 'nothing to ask of a Python that is off');
    await own.run('kept = 7');
    // Asked beside a run, both are answered: Python does one thing at a time.
    const running = own.run('kept = 8');
    const answer = await own.fetch({ axis: { kind: 'rows' }, items: [{ name: 'kept' }] });
    assert.deepEqual(await running, { ok: true, value: null });
    // Without numpy the helper cannot answer: said as an error, not thrown.
    assert.equal(answer.ok, false);
    assert.match(answer.error.type, /ModuleNotFoundError|ImportError/);
    assert.deepEqual(await own.run('kept'), { ok: true, value: '8' }, 'and Python goes on');
    // A stop while one waits: it is told, as a run is.
    const waiting = rejection(own.fetch({ axis: { kind: 'rows' }, items: [] }));
    own.stop();
    assert.equal((await waiting).code, PYTHON_STOPPED);
});

await check('the variables cleared', async () => {
    const { engine: own } = engineWith();
    assert.equal((await rejection(own.clearVariables())).code, PYTHON_STOPPED, 'nothing to clear in a Python that is off');
    await own.run('import math\ndef double(v):\n    return 2 * v\nclass Box:\n    pass\na = 1\nb = [1, 2]\n_hidden = 3');
    const lists = [];
    const undo = own.onVariables(list => lists.push(list.map(row => row.name)));
    assert.deepEqual(await own.clearVariables(), { ok: true, removed: 2, kept: [] });
    assert.deepEqual(lists.at(-1), [], 'the list is posted again, empty');
    undo();
    // What the list never showed stays: imports, functions, classes, _names.
    assert.deepEqual(await own.run('(math.floor(2.5), double(4), Box.__name__, _hidden)'), { ok: true, value: "(2, 8, 'Box', 3)" });
    assert.equal((await own.run('a')).error.type, 'NameError');
    assert.deepEqual(await own.clearVariables(), { ok: true, removed: 0, kept: [] }, 'nothing left to clear');
    // Asked beside a run, both are answered: Python does one thing at a time.
    const running = own.run('late = 5');
    const cleared = await own.clearVariables();
    assert.deepEqual(await running, { ok: true, value: null });
    assert.equal(cleared.ok, true);
    // A stop while one waits: it is told, as a run is.
    const waiting = rejection(own.clearVariables());
    own.stop();
    assert.equal((await waiting).code, PYTHON_STOPPED);
});

await check('stop before the start', async () => {
    let release;
    const { engine: slow, workers: none } = engineWith({ fetchText: () => new Promise(resolve => { release = () => resolve(MANIFEST); }) });
    const starting = rejection(slow.start());
    assert.equal(slow.stop(), true);
    release();
    assert.equal((await starting).code, PYTHON_STOPPED);
    assert.equal(none.length, 0, 'no worker is started for a start that was called off');
    assert.equal(slow.state, 'off');
});

await check('a Python without the internet', async () => {
    // Whether the worker is locked is asked at each start
    // (src/python/python-network-lock.js has the lock itself).
    const asked = [];
    let locked = true;
    const engine = new PythonEngine({
        baseUrl: 'https://example.org/app/',
        canSpawn: () => true,
        fetchText: async () => MANIFEST,
        network: { locked: () => locked, message: () => 'no internet here' },
        spawn: options => { asked.push(options); return new StandInWorker(); },
    });
    assert.equal(engine.network, null, 'nothing to say before a start');
    await engine.start();
    assert.deepEqual(asked, [{ locked: true, message: 'no internet here' }]);
    assert.deepEqual(engine.network, { locked: true, enforced: null }, 'not yet checked');
    engine._onMessage({ type: 'network', locked: true, enforced: true });
    assert.deepEqual(engine.network, { locked: true, enforced: true }, 'the worker says the browser applies it');
    assert.equal((await engine.run('1 + 1')).value, '2', 'and Python runs as before');
    engine.stop();
    assert.equal(engine.network, null, 'gone with the worker');
    locked = false;
    await engine.start();
    assert.deepEqual(asked[1], { locked: false, message: '' }, 'asked again at the next start');
    engine._onMessage({ type: 'network', locked: true, enforced: false });
    assert.deepEqual(engine.network, { locked: false }, 'an open Python is not made to look locked');
    engine.stop();

    const open = engineWith();
    await open.engine.start();
    assert.deepEqual(open.engine.network, { locked: false }, 'without the option, Python is not locked');
    open.engine.stop();
});

await check('the app\'s own engine', () => {
    // In Node there is no page and no Worker: it must say so, not throw on creation.
    const own = createPythonEngine();
    assert.equal(own.state, 'off');
    return rejection(own.run('1')).then(err => assert.equal(err.code, PYTHON_NO_WORKERS));
});

console.log(`python engine: ${checks} checks passed`);
process.exit(0);
