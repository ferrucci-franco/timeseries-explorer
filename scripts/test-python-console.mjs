// What the Python panel decides from text alone (src/python/console-helpers.js):
//
//   node scripts/test-python-console.mjs
//
//   · whether Enter, in the console, runs what was typed or goes to a new line;
//   · where the name under the caret starts, for completion;
//   · Tab, Shift+Tab, Enter, Backspace and Ctrl+/ on the indentation;
//   · which lines "run selection or line" runs, and how a piece of the editor
//     reaches the engine so that a traceback counts the editor's lines;
//   · the sections of a script (`# %%`) and the one the caret is in;
//   · the console's history;
//   · the budget of characters a run may print.
// The panel itself is checked in a browser: scripts/e2e-python-panel.mjs.

import assert from 'node:assert/strict';

import {
    InputHistory,
    activeParameter,
    callAt,
    backspaceEdit,
    commentEdit,
    copyLinesEdit,
    commonPrefix,
    completionLabel,
    completionTarget,
    dedent,
    dotOpensCompletion,
    enterEdit,
    helpQuery,
    helpTarget,
    inStringOrComment,
    inputIsComplete,
    moveLinesEdit,
    narrowCompletion,
    openAtEnd,
    outputBudget,
    pipCommand,
    pieceOfScript,
    runTarget,
    scriptSections,
    sectionAt,
    tabEdit,
} from '../src/python/console-helpers.js';

let checks = 0;
const check = (label, fn) => { fn(); checks++; };

/** The text after an edit, with `|` where the caret is (or around the selection). */
function after(value, edit) {
    const text = value.slice(0, edit.from) + edit.insert + value.slice(edit.to);
    if (edit.start === edit.end) return `${text.slice(0, edit.start)}|${text.slice(edit.start)}`;
    return `${text.slice(0, edit.start)}«${text.slice(edit.start, edit.end)}»${text.slice(edit.end)}`;
}
/** `text` with `|` marking the caret, or `«`…`»` the selection → [value, start, end]. */
function at(marked) {
    if (marked.includes('«')) {
        const start = marked.indexOf('«');
        const end = marked.indexOf('»') - 1;
        return [marked.replace('«', '').replace('»', ''), start, end];
    }
    const caret = marked.indexOf('|');
    return [marked.replace('|', ''), caret, caret];
}

check('what is left open', () => {
    assert.deepEqual(openAtEnd('f(1, [2'), { depth: 2, inString: false, continued: false });
    assert.equal(openAtEnd('f(1, [2])').depth, 0);
    assert.equal(openAtEnd('x = ")"  # (').depth, 0, 'a bracket in a string or a comment does not count');
    assert.equal(openAtEnd("x = '''a\nb").inString, true);
    assert.equal(openAtEnd("x = '''a\nb'''").inString, false);
    assert.equal(openAtEnd('x = "a').inString, false, 'a one-line string left open is the run\'s syntax error');
    assert.equal(openAtEnd('x = 1 + \\').continued, true);
    assert.equal(openAtEnd('x = "\\""').depth, 0);
    assert.equal(openAtEnd(')))').depth, 0, 'never below zero');
});

check('is the input complete', () => {
    assert.equal(inputIsComplete(''), false);
    assert.equal(inputIsComplete('   \n'), false);
    assert.equal(inputIsComplete('x = 1'), true);
    assert.equal(inputIsComplete('print("a:")'), true);
    assert.equal(inputIsComplete('for i in range(3):'), false, 'a block is being opened');
    assert.equal(inputIsComplete('for i in range(3):  # three'), false);
    assert.equal(inputIsComplete('d = {"a": 1}'), true, 'a colon that ends nothing');
    assert.equal(inputIsComplete('x = [1,'), false);
    assert.equal(inputIsComplete('x = [1,\n2]'), true);
    assert.equal(inputIsComplete('s = """one'), false);
    assert.equal(inputIsComplete('x = 1 + \\'), false);
    assert.equal(inputIsComplete('for i in range(3):\n    print(i)'), false, 'a block ends on an empty line');
    assert.equal(inputIsComplete('for i in range(3):\n    print(i)\n'), true);
    assert.equal(inputIsComplete('for i in range(3):\n    print(i)\n    '), true);
    assert.equal(inputIsComplete('a = 1\nb = 2'), true, 'plain lines, pasted');
    assert.equal(inputIsComplete('a = 1\nif a:\n    b = 2'), false);
    assert.equal(inputIsComplete('for i in range(3): print(i)'), true, 'a block on one line');
});

check('a key being typed, and a name after a subscript', () => {
    const key = (text, caret = text.length) => completionTarget(text, caret);
    assert.deepEqual(key('df["'), { from: 0, to: 4, token: 'df["', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key('df["sp'), { from: 0, to: 6, token: 'df["sp', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key("x = sig['mot"), { from: 4, to: 12, token: "sig['mot", kind: 'key', head: 'sig', quote: "'" });
    assert.deepEqual(key('np.sin(df["x'), { from: 7, to: 12, token: 'df["x', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key('y = df[ "sp'), { from: 4, to: 11, token: 'df["sp', kind: 'key', head: 'df', quote: '"' }, 'the spaces after the bracket are not part of what is asked');
    assert.deepEqual(key('d["a"]["b'), { from: 0, to: 9, token: 'd["a"]["b', kind: 'key', head: 'd["a"]', quote: '"' }, 'a key of what a key gives');
    assert.deepEqual(key('a.b["k"].c["'), { from: 0, to: 12, token: 'a.b["k"].c["', kind: 'key', head: 'a.b["k"].c', quote: '"' });
    assert.deepEqual(key('df["a\\"b'), { from: 0, to: 8, token: 'df["a\\"b', kind: 'key', head: 'df', quote: '"' }, 'an escaped quote is part of the key');
    assert.deepEqual(key('d["it\'s'), { from: 0, to: 7, token: 'd["it\'s', kind: 'key', head: 'd', quote: '"' }, 'so is the other quote');
    // The quote and the bracket that are already there are replaced with the answer.
    assert.deepEqual(key('df["sp"]', 6), { from: 0, to: 8, token: 'df["sp', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key('df[""]', 4), { from: 0, to: 6, token: 'df["', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key('df["sp" + 1', 6), { from: 0, to: 7, token: 'df["sp', kind: 'key', head: 'df', quote: '"' });
    assert.deepEqual(key("df['sp\"]", 6), { from: 0, to: 6, token: "df['sp", kind: 'key', head: 'df', quote: "'" }, 'not a quote of the other kind');
    // A name after a subscript that is written out: a string or a whole number.
    assert.deepEqual(key('df["a b"].me'), { from: 0, to: 12, token: 'df["a b"].me' });
    assert.deepEqual(key('df["a.b"].va'), { from: 0, to: 12, token: 'df["a.b"].va' }, 'a dot in a key is not a dot of the name');
    assert.deepEqual(key('x[0].re'), { from: 0, to: 7, token: 'x[0].re' });
    assert.deepEqual(key('x[-1].'), { from: 0, to: 6, token: 'x[-1].' });
    assert.equal(key('x[1:2].re'), null, 'a slice is not a key');
    assert.equal(key('f(x)["'), null, 'a key of what a call gives is not asked');
    // What the list shows.
    assert.equal(completionLabel('np.linalg.norm', completionTarget('np.linalg.no', 12)), 'norm');
    assert.equal(completionLabel('df["motor speed"]', key('df["mo')), 'motor speed');
    assert.equal(completionLabel('d["a"]["b.c"]', key('d["a"]["')), 'b.c');
    assert.equal(completionLabel('df["a.b"].mean', key('df["a.b"].me')), 'mean');
    // Only the caret's line is read, and not without end.
    assert.deepEqual(key('df["a\nb'), { from: 6, to: 7, token: 'b' }, 'a key does not go over a line');
    const long = `x = ${'a.'.repeat(5000)}b`;
    const started = performance.now();
    completionTarget(long, long.length);
    assert.ok(performance.now() - started < 200, 'a very long line is not read whole');
});

check('the name under the caret', () => {
    assert.deepEqual(completionTarget('np.ar', 5), { from: 0, to: 5, token: 'np.ar' });
    assert.deepEqual(completionTarget('x = np.linalg.no', 16), { from: 4, to: 16, token: 'np.linalg.no' });
    assert.deepEqual(completionTarget('print(sig', 9), { from: 6, to: 9, token: 'sig' });
    assert.deepEqual(completionTarget('np.ar + other', 5), { from: 0, to: 5, token: 'np.ar' }, 'up to the caret only');
    assert.deepEqual(completionTarget('señal.me', 8), { from: 0, to: 8, token: 'señal.me' }, 'a name is not only ASCII');
    assert.deepEqual(completionTarget('df.', 3), { from: 0, to: 3, token: 'df.' });
    assert.equal(completionTarget('x = ', 4), null);
    assert.equal(completionTarget('3.14', 4), null, 'a number is not a name');
    assert.equal(completionTarget('f(', 2), null);
    assert.equal(completionTarget('', 0), null);
    assert.deepEqual(completionTarget('2*x1', 4), { from: 2, to: 4, token: 'x1' });
    assert.equal(completionTarget('1e5', 3), null, 'nor is the end of one');
    assert.equal(completionTarget('a..b', 4), null);
    assert.equal(completionTarget('f(x).re', 7), null, 'not after a call: there is no object to ask without running it');
    assert.equal(completionTarget('x[i].me', 7), null, 'nor after a subscript that is not written out');
    assert.deepEqual(completionTarget('a = 1\nnp.ar', 11), { from: 6, to: 11, token: 'np.ar' }, 'on its own line');
    assert.equal(commonPrefix(['np.arange', 'np.argmax', 'np.argmin']), 'np.ar');
    assert.equal(commonPrefix(['abc']), 'abc');
    assert.equal(commonPrefix(['abc', 'xyz']), '');
    assert.equal(commonPrefix([]), '');
});

check('a list follows the typing at once', () => {
    const t = text => completionTarget(text, text.length);
    const forXa = ['x.all', 'x.any', 'x.argmax', 'x.argmin', 'x.argpartition', 'x.argsort', 'x.astype'];
    // The CI flake of e2e:python-panel: the answer for `x.a` was still listed
    // after `x.arg` and Tab, until Python's next answer came back.
    assert.deepEqual(narrowCompletion(forXa, t('x.a'), t('x.arg')), ['x.argmax', 'x.argmin', 'x.argpartition', 'x.argsort']);
    assert.deepEqual(narrowCompletion(forXa, t('x.a'), t('x.argm')), ['x.argmax', 'x.argmin']);
    assert.deepEqual(narrowCompletion(forXa, t('x.a'), t('x.a')), forXa, 'the same token keeps the list');
    assert.deepEqual(narrowCompletion(forXa, t('x.a'), t('x.az')), [], 'nothing left: the list hides until Python says');
    assert.deepEqual(narrowCompletion(['np.arange', 'np.argmax'], t('np.'), t('np.arg')), ['np.argmax'], 'from a list the dot opened');
    assert.deepEqual(narrowCompletion(['df["speed"]', 'df["sum"]'], t('df["s'), t('df["sp')), ['df["speed"]'], 'a key being typed');
    assert.equal(narrowCompletion(forXa, t('x.a'), t('x.'), ), null, 'a shorter token: Python is asked');
    assert.equal(narrowCompletion(forXa, t('x.a'), t('x.all.')), null, 'a new dot is another object');
    assert.equal(narrowCompletion(['np.arange'], t('np.'), t('np._')), null, 'the names with an underscore were left out of the old answer');
    assert.equal(narrowCompletion(forXa, t('x.a'), t('y = x.ar')), null, 'another place');
    assert.equal(narrowCompletion(forXa, t('x.a'), null), null);
    assert.equal(narrowCompletion(forXa, null, t('x.ar')), null);
    assert.equal(narrowCompletion(['df["sp"]'], t('df["s'), t('df["s"')), null, 'a closing quote');
});

check('a dot typed opens the list', () => {
    const typed = text => dotOpensCompletion(text, text.length);
    assert.equal(typed('np.'), true);
    assert.equal(typed('t = np.'), true);
    assert.equal(typed('x = np.linalg.'), true);
    assert.equal(typed('df["speed"].'), true, 'after a subscript that is written out');
    assert.equal(typed('a = 1\n    sig.'), true, 'on its own line, indented');
    assert.equal(typed('señal.'), true);
    assert.equal(typed('3.'), false, 'a number');
    assert.equal(typed('x = 1e5.'), false);
    assert.equal(typed('f(x).'), false, 'after a call');
    assert.equal(typed('a..'), false);
    assert.equal(typed('.'), false);
    assert.equal(typed('np'), false, 'no dot');
    assert.equal(typed('name = "file.'), false, 'in a string');
    assert.equal(typed("name = 'np."), false);
    assert.equal(typed('"""a docstring\nabout np.'), false, 'in a triple-quoted string over lines');
    assert.equal(typed('# see np.'), false, 'in a comment');
    assert.equal(typed('x = 1  # np.'), false);
    assert.equal(typed('s = "a" + np.'), true, 'after a string that is closed');
    assert.equal(typed('# a comment\nnp.'), true, 'after a comment on the line before');
    assert.equal(typed('s = "it\\"s" + np.'), true, 'an escaped quote does not close a string');
    assert.equal(dotOpensCompletion('np. + 1', 3), true, 'where the caret is, not at the end');
    assert.equal(inStringOrComment('x = "a', 6), true);
    assert.equal(inStringOrComment('x = "a"\ny', 9), false);
    assert.equal(inStringOrComment('x = "a\ny', 8), false, 'a one-line string ends with its line');
});

check('the name the help is about', () => {
    const at = (text, position) => helpTarget(text, position)?.token ?? null;
    const line = 'x = np.linspace(0, 1)';
    assert.equal(at(line, 8), 'np.linspace', 'in the middle of the last word');
    assert.equal(at(line, 15), 'np.linspace', 'at its end');
    assert.equal(at(line, 5), 'np', 'on the first word: that word');
    assert.equal(at(line, 4), 'np', 'at its start');
    assert.deepEqual(helpTarget(line, 8), { from: 4, to: 15, token: 'np.linspace' });
    assert.equal(at(line, 17), 'np.linspace', 'on an argument that is a number: the call');
    assert.equal(at(line, 19), 'np.linspace', 'after a comma');
    assert.equal(at('np.linspace(x', 13), 'x', 'on a name inside a call: the name');
    assert.equal(at('df["speed"].mean()', 14), 'df["speed"].mean', 'through a written subscript');
    assert.equal(at('x = ', 4), null);
    assert.equal(at('', 0), null);
    assert.equal(at('df["sp', 6), null, 'in a key being written');
    assert.equal(at('np.', 3), 'np', 'a dot at the end is not part of the name');
});

check('the call the caret is in', () => {
    const call = text => callAt(text, text.length);
    assert.deepEqual(call('np.linspace('), { callee: 'np.linspace', from: 0, open: 11, index: 0, keyword: '' });
    assert.deepEqual(call('y = np.linspace(0, 1, num='), { callee: 'np.linspace', from: 4, open: 15, index: 2, keyword: 'num' });
    assert.equal(call('f(a, g(b, c').callee, 'g', 'the innermost call');
    assert.equal(call('f(a, g(b, c').index, 1);
    assert.equal(call('f(a, g(b), c').callee, 'f', 'a call that is closed is left');
    assert.equal(call('f(a, g(b), c').index, 2);
    assert.equal(call('f(x[1, 2], ').index, 1, 'commas in a bracket are not the call\'s');
    assert.equal(call('f(x[1, ').callee, 'f', 'in a bracket inside a call');
    assert.equal(call('f(x[1, ').index, 0);
    assert.equal(call('f("a, b", ').index, 1, 'nor are commas in a string');
    assert.equal(call('f("(", ').callee, 'f', 'nor brackets');
    assert.equal(call('f(a == b').keyword, '', '== is not a keyword');
    assert.equal(call('f(\n    a,\n    b=').keyword, 'b', 'over several lines');
    assert.equal(call('f(x)'), null, 'closed');
    assert.equal(call('x = [1, '), null, 'a list is not a call');
    assert.equal(call('f(x)('), null, 'a function with no name');
    assert.equal(call('print("f('), null, 'in a string');
    assert.equal(call('f(  # a comment'), null, 'in a comment');
    assert.equal(call('(1 + '), null);
});

check('the parameter an argument goes to', () => {
    const p = (name, kind = 'POSITIONAL_OR_KEYWORD') => ({ name, kind });
    const linspace = [p('start'), p('stop'), p('num'), p('endpoint'), p('dtype', 'KEYWORD_ONLY')];
    assert.equal(activeParameter(linspace, 0), 0);
    assert.equal(activeParameter(linspace, 2), 2);
    assert.equal(activeParameter(linspace, 4), -1, 'a keyword-only parameter has no place');
    assert.equal(activeParameter(linspace, 0, 'dtype'), 4, 'by its name');
    assert.equal(activeParameter(linspace, 1, 'nope'), -1);
    const star = [p('x', 'POSITIONAL_ONLY'), p('args', 'VAR_POSITIONAL'), p('k', 'KEYWORD_ONLY'), p('more', 'VAR_KEYWORD')];
    assert.equal(activeParameter(star, 0), 0);
    assert.equal(activeParameter(star, 5), 1, '*args takes every place after');
    assert.equal(activeParameter(star, 0, 'x'), 3, 'a positional-only name goes to **more');
    assert.equal(activeParameter(star, 0, 'k'), 2);
    assert.equal(activeParameter(null, 0), -1);
});

check('name? in the console', () => {
    assert.equal(helpQuery('np.linspace?'), 'np.linspace');
    assert.equal(helpQuery('  np.linspace ? '), 'np.linspace');
    assert.equal(helpQuery('?df.mean'), 'df.mean');
    assert.equal(helpQuery('df["speed"].mean?'), 'df["speed"].mean');
    assert.equal(helpQuery('np.linspace'), '');
    assert.equal(helpQuery('x = 1 if a else b?'), '');
    assert.equal(helpQuery('f(x)?'), '', 'not a call');
    assert.equal(helpQuery('print("why?")'), '');
    assert.equal(helpQuery('?'), '');
});

check('Tab', () => {
    const tab = (marked, options) => { const [value, start, end] = at(marked); return after(value, tabEdit(value, start, end, options)); };
    assert.equal(tab('|x'), '    |x');
    assert.equal(tab('ab|'), 'ab  |', 'to the next stop, not four more');
    assert.equal(tab('    x = 1|'), '    x = 1   |');
    assert.equal(tab('a\n«b\nc»\nd'), 'a\n«    b\n    c»\nd', 'a selection of lines moves in');
    assert.equal(tab('«a\n\nb»'), '«    a\n\n    b»', 'an empty line stays empty');
    assert.equal(tab('a\n«    b\n      c»\nd', { shift: true }), 'a\n«b\n  c»\nd');
    assert.equal(tab('    x|', { shift: true }), 'x|');
    assert.equal(tab('  x|', { shift: true }), 'x|', 'what there is, when it is less than a stop');
    assert.equal(tab('x|', { shift: true }), 'x|');
    assert.equal(tab('«a\n»b'), '«    a»\nb', 'a selection that ends at the start of a line leaves that line');
});

check('Enter', () => {
    const enter = marked => { const [value, start, end] = at(marked); return after(value, enterEdit(value, start, end)); };
    assert.equal(enter('x = 1|'), 'x = 1\n|');
    assert.equal(enter('    x = 1|'), '    x = 1\n    |', 'the new line starts where this one does');
    assert.equal(enter('def f(v):|'), 'def f(v):\n    |');
    assert.equal(enter('    if a:  # why|'), '    if a:  # why\n        |');
    assert.equal(enter('    return v|'), '    return v\n|', 'after return, one stop back');
    assert.equal(enter('        pass|'), '        pass\n    |');
    assert.equal(enter('d = {"a":|'), 'd = {"a":\n    |');
    assert.equal(enter('ab|cd'), 'ab\n|cd');
    assert.equal(enter('x = [1]\n    y|z'), 'x = [1]\n    y\n    |z');
});

check('Backspace', () => {
    const back = marked => { const [value, start, end] = at(marked); const edit = backspaceEdit(value, start, end); return edit ? after(value, edit) : null; };
    assert.equal(back('        |x'), '    |x', 'a whole stop');
    assert.equal(back('      |x'), '    |x', 'back to the stop');
    assert.equal(back('    |'), '|');
    assert.equal(back('x   |'), null, 'not in the indentation: the browser\'s own');
    assert.equal(back('|x'), null);
    assert.equal(back('  «ab»'), null, 'a selection: the browser\'s own');
});

check('Ctrl+/', () => {
    const comment = marked => { const [value, start, end] = at(marked); return after(value, commentEdit(value, start, end)); };
    assert.equal(comment('x = 1|'), '«# x = 1»');
    assert.equal(comment('# x = 1|'), '«x = 1»');
    assert.equal(comment('«    a = 1\n\n        b = 2»'), '«    # a = 1\n\n    #     b = 2»', 'at the depth of the shallowest line');
    assert.equal(comment('«    # a = 1\n    #     b = 2»'), '«    a = 1\n        b = 2»');
    assert.equal(comment('«# a\nb»'), '«# # a\n# b»', 'not all commented: all are');
});

check('run selection or line', () => {
    const run = marked => { const [value, start, end] = at(marked); return { value, ...runTarget(value, start, end) }; };
    assert.equal(run('a = 1\nb |= 2\nc = 3').code, 'b = 2');
    assert.equal(run('a = 1\nb« = 2\nc =» 3').code, 'b = 2\nc = 3', 'whole lines, whatever part is selected');
    assert.equal(run('def f():\n    x| = 1\n    return x').code, 'x = 1', 'without the indentation it had');
    assert.equal(run('def f():\n«    x = 1\n    if x:\n        x = 2»\n').code, 'x = 1\nif x:\n    x = 2');
    // A caret on the line that opens a block takes the block.
    const block = run('a = 1\nfor i |in range(3):\n    print(i)\n\n    print(a)\nb = 2');
    assert.equal(block.code, 'for i in range(3):\n    print(i)\n\n    print(a)');
    assert.equal(block.value.slice(block.next), 'b = 2', 'and the caret goes to the next line with code');
    assert.equal(run('if a|:\n    b = 1\nelif c:\n    b = 2\nelse:\n    b = 3\nd = 4').code, 'if a:\n    b = 1\nelif c:\n    b = 2\nelse:\n    b = 3');
    assert.equal(run('try|:\n    f()\nexcept ValueError:\n    pass\nfinally:\n    g()\n\nh()').code, 'try:\n    f()\nexcept ValueError:\n    pass\nfinally:\n    g()');
    // A bracket left open takes the lines up to where it closes.
    assert.equal(run('x = |[\n    1,\n    2,\n]\ny = 3').code, 'x = [\n    1,\n    2,\n]');
    assert.equal(run('def f(a,|\n      b):\n    return a\n\nz = 1').code, 'def f(a,\n      b):\n    return a');
    // The last line: the caret stays at the end.
    const last = run('a = 1\nb = 2|');
    assert.equal(last.code, 'b = 2');
    assert.equal(last.next, last.value.length);
    // An empty line runs nothing and moves on.
    const empty = run('a = 1\n|\n\nb = 2');
    assert.equal(empty.code.trim(), '');
    assert.equal(empty.value.slice(empty.next), 'b = 2');
    assert.equal(dedent('    a\n\n      b'), 'a\n\n  b');
    assert.equal(dedent('a\n    b'), 'a\n    b');
});

check('a piece of the script', () => {
    const [value, start, end] = at('def f(v):\n    return v / 0\n\nif True:\n    y| = f(1)\n');
    const piece = pieceOfScript(value, runTarget(value, start, end));
    assert.equal(piece.code, '\n\n\n\ny = f(1)', 'empty lines in front: the traceback counts the editor\'s lines');
    assert.equal(piece.firstLine, 5);
    assert.equal(piece.lastLine, 5);
    assert.equal(piece.shown, 'def f(v):\n    return v / 0\n\nif True:\ny = f(1)\n', 'the text the traceback reads, with the piece as it ran');
    assert.equal(piece.shown.split('\n').length, value.split('\n').length);
    const [text, from, to] = at('a = 1\n«b = 2\nc = 3»\nd = 4');
    const two = pieceOfScript(text, runTarget(text, from, to));
    assert.deepEqual([two.firstLine, two.lastLine, two.code], [2, 3, '\nb = 2\nc = 3']);
});

check('sections', () => {
    assert.deepEqual(scriptSections('a = 1\nb = 2'), [], 'no mark: one piece');
    assert.deepEqual(sectionAt('a = 1\nb = 2', 3), { from: 0, to: 11, code: 'a = 1\nb = 2', title: '', index: 0, count: 0, line: 1, lastLine: 2 });
    const text = 'import numpy as np\n\n# %% Load\nx = 1\n#%%\ny = 2\n   # %%   Plot it  \nz = 3\n';
    const sections = scriptSections(text);
    assert.deepEqual(sections.map(section => [section.line, section.lastLine, section.title, section.marked]), [
        [1, 2, '', false],
        [3, 4, 'Load', true],
        [5, 6, '', true],
        [7, 9, 'Plot it', true],
    ], 'what is above the first mark is a section too; #%% and an indented mark count');
    assert.deepEqual(sections.map(section => text.slice(section.from, section.to)), [
        'import numpy as np\n',
        '# %% Load\nx = 1',
        '#%%\ny = 2',
        '   # %%   Plot it  \nz = 3\n',
    ]);
    const caret = marked => { const [value, start] = at(marked); return sectionAt(value, start); };
    assert.equal(caret('a\n# %% one\nb|\n# %% two\nc').code, '# %% one\nb');
    assert.equal(caret('a\n|# %% one\nb\n# %% two\nc').title, 'one', 'on the mark: its own section');
    assert.equal(caret('a\n# %% one\nb\n# %% two\nc|').title, 'two');
    assert.deepEqual([caret('a|\n# %% one\nb').code, caret('a|\n# %% one\nb').index, caret('a|\n# %% one\nb').count], ['a', 0, 2]);
    assert.deepEqual(scriptSections('# %%\nx').map(section => section.line), [1], 'a mark on the first line: no section above it');
    assert.equal(scriptSections('x = "# %%"\n# not %% a mark\n#%%%').length, 2, '#%%% is a mark; text before it, a section');
    // A section runs as a piece of the script: its lines are the editor's.
    const [value, start] = at('a = 1\n# %% two\nb = 2\nc = 3|\n# %% three\nd = 4');
    const piece = pieceOfScript(value, sectionAt(value, start));
    assert.deepEqual([piece.firstLine, piece.lastLine, piece.code], [2, 4, '\n# %% two\nb = 2\nc = 3']);
});

check('history', () => {
    const history = new InputHistory(['a', 'b', '', 7, 'c']);
    assert.deepEqual(history.items, ['a', 'b', 'c'], 'only text, and not the empty');
    // An empty line walks every entry.
    assert.equal(history.previous(''), 'c');
    assert.equal(history.previous('c'), 'b');
    assert.equal(history.previous('b'), 'a');
    assert.equal(history.previous('a'), null, 'the top');
    assert.equal(history.next(), 'b');
    assert.equal(history.next(), 'c');
    assert.equal(history.next(), '', 'back to what was being typed');
    assert.equal(history.next(), null);
    history.add('c');
    assert.deepEqual(history.items, ['a', 'b', 'c'], 'not twice in a row');
    history.add('d  \n');
    assert.deepEqual(history.items, ['a', 'b', 'c', 'd']);
    assert.equal(history.previous(''), 'd', 'after a run, from the end again');
    const short = new InputHistory([], 3);
    for (const entry of ['1', '2', '3', '4', '5']) short.add(entry);
    assert.deepEqual(short.items, ['3', '4', '5'], 'the oldest go first');
});

check('history, by what the line starts with', () => {
    const history = new InputHistory(['x = 1', 'y = 2', 'x.mean()', 'print(x)', 'x = 1', 'z']);
    assert.equal(history.previous('x'), 'x = 1', 'the most recent that starts with x');
    assert.equal(history.previous('x = 1'), 'x.mean()', 'the same line is not offered twice in a row');
    assert.equal(history.previous('x.mean()'), 'x = 1', 'an older run of the same line is its own entry');
    assert.equal(history.previous('x = 1'), null, 'the top of those that start with x');
    assert.equal(history.next('x = 1'), 'x.mean()');
    assert.equal(history.next('x.mean()'), 'x = 1');
    assert.equal(history.next('x = 1'), 'x', 'back to what was typed');
    assert.equal(history.next('x'), null);
    // An entry that is exactly what is typed is not an answer.
    assert.equal(new InputHistory(['z', 'zz']).previous('zz'), null);
    assert.equal(new InputHistory(['z', 'zz']).previous('z'), 'zz');
    // Nothing starts with it: the line stays as it is.
    assert.equal(history.previous('q'), null);
    // A recalled line edited is something newly typed: the walk starts again.
    assert.equal(history.previous('pr'), 'print(x)');
    assert.equal(history.previous('y'), 'y = 2', 'edited to "y" since: the entries that start with y');
    assert.equal(history.next('y = 2'), 'y');
    assert.equal(history.previous('pr'), 'print(x)');
    assert.equal(history.next('edited'), null, 'edited since: there is no walk to go down');
    assert.equal(history.previous(''), 'z', 'and an empty line walks everything');
    // Escape (reset) forgets the walk.
    assert.equal(history.previous('z'), 'x = 1');
    history.reset();
    assert.equal(history.next('x = 1'), null);
    assert.equal(history.previous(''), 'z');
});

check('move and copy lines (Alt+↑/↓, Shift+Alt+↑/↓)', () => {
    // The text after the edit, with the selection marked as at() reads it.
    const after = (make, marked, options) => {
        const [text, start, end] = at(marked);
        const edit = make(text, start, end, options);
        if (!edit) return null;
        const result = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
        if (edit.start === edit.end) return `${result.slice(0, edit.start)}|${result.slice(edit.start)}`;
        return `${result.slice(0, edit.start)}«${result.slice(edit.start, edit.end)}»${result.slice(edit.end)}`;
    };
    assert.equal(after(moveLinesEdit, 'a\nb|b\nc'), 'a\nc\nb|b');
    assert.equal(after(moveLinesEdit, 'a\nb|b\nc', { up: true }), 'b|b\na\nc');
    assert.equal(after(moveLinesEdit, 'a\n«bb\nc»c\nd'), 'a\nd\n«bb\nc»c', 'every line the selection touches');
    assert.equal(after(moveLinesEdit, 'a\n«bb\nc»c\nd', { up: true }), '«bb\nc»c\na\nd');
    assert.equal(after(moveLinesEdit, 'a\n«bb\n»c'), 'a\nc\n«bb»', 'a selection ending at the start of a line leaves that line');
    assert.equal(after(moveLinesEdit, 'a\nb|'), null, 'nothing below the last line');
    assert.equal(after(moveLinesEdit, '|a\nb', { up: true }), null, 'nothing above the first');
    assert.equal(after(moveLinesEdit, 'a\n\nb|', { up: true }), 'a\nb|\n', 'past an empty line');
    assert.equal(after(copyLinesEdit, 'a\nb|b\nc'), 'a\nbb\nb|b\nc', 'the copy below, the caret on it');
    assert.equal(after(copyLinesEdit, 'a\nb|b\nc', { up: true }), 'a\nb|b\nbb\nc', 'the copy above, the caret on it');
    assert.equal(after(copyLinesEdit, '«a\nb»'), 'a\nb\n«a\nb»');
    assert.equal(after(copyLinesEdit, 'x|'), 'x\nx|', 'the last line');
});

check('the output budget', () => {
    const budget = outputBudget(10);
    assert.equal(budget.take('12345'), '12345');
    assert.equal(budget.cut, false);
    assert.equal(budget.take('67890abc'), '67890');
    assert.equal(budget.cut, true);
    assert.equal(budget.take('more'), '');
    const exact = outputBudget(4);
    assert.equal(exact.take('abcd'), 'abcd');
    assert.equal(exact.cut, false, 'what fits exactly is not cut');
    assert.equal(exact.take(''), '');
    assert.equal(exact.cut, false);
    assert.equal(exact.take('e'), '');
    assert.equal(exact.cut, true);
});

check('pip, typed in the console', () => {
    const install = requirements => ({ action: 'install', requirements });
    assert.deepEqual(pipCommand('pip install control'), install(['control']));
    assert.deepEqual(pipCommand('  pip   install  control  scikit-learn '), install(['control', 'scikit-learn']));
    // The ways notebooks and shells spell it.
    for (const line of ['%pip install control', '!pip install control', 'pip3 install control']) {
        assert.deepEqual(pipCommand(line), install(['control']), line);
    }
    // Versions and extras, quoted as a shell would need or not.
    assert.deepEqual(pipCommand('pip install control==0.10.2'), install(['control==0.10.2']));
    assert.deepEqual(pipCommand('pip install "pandas>=2,<4" \'requests[socks]~=2.31\''), install(['pandas>=2,<4', 'requests[socks]~=2.31']));
    assert.deepEqual(pipCommand('pip install zope.interface ruamel_yaml'), install(['zope.interface', 'ruamel_yaml']));

    assert.deepEqual(pipCommand('pip list'), { action: 'list' });
    assert.deepEqual(pipCommand('pip freeze'), { action: 'list' });

    // What it cannot do says so, rather than failing as Python.
    assert.deepEqual(pipCommand('pip install'), { action: 'invalid', reason: 'nothing', what: '' });
    assert.deepEqual(pipCommand('pip install -U numpy'), { action: 'invalid', reason: 'option', what: '-U' });
    assert.deepEqual(pipCommand('pip install numpy --upgrade'), { action: 'invalid', reason: 'option', what: '--upgrade' });
    assert.deepEqual(pipCommand('pip install ./local.whl'), { action: 'invalid', reason: 'name', what: './local.whl' });
    assert.deepEqual(pipCommand('pip install https://example.org/x-1.0-py3-none-any.whl'), { action: 'invalid', reason: 'name', what: 'https://example.org/x-1.0-py3-none-any.whl' },
        'a file from any address is not something this pip fetches');
    assert.deepEqual(pipCommand('pip install git+https://example.org/x'), { action: 'invalid', reason: 'name', what: 'git+https://example.org/x' });
    assert.deepEqual(pipCommand('pip install a;b'), { action: 'invalid', reason: 'name', what: 'a;b' });
    assert.deepEqual(pipCommand('pip uninstall control'), { action: 'unsupported', what: 'uninstall' });
    assert.deepEqual(pipCommand('pip show numpy'), { action: 'unsupported', what: 'show' });

    // Python that only looks like it stays Python.
    for (const line of ['pip', 'pip = 3', 'pip + 1', 'pip.main()', 'pip(install)', 'pipe install x', 'x = pip install', 'print("pip install x")',
        '# pip install control', 'pip install control\nimport control', 'pip\ninstall', '', null, undefined]) {
        assert.equal(pipCommand(line), null, JSON.stringify(line));
    }
});

console.log(`python console: ${checks} checks passed`);
