// The colours of Python text (src/python/python-highlight.js), decided from the
// text alone:
//
//   node scripts/test-python-highlight.mjs
//
//   · what is a comment, a string, a number, a keyword, a constant, a builtin,
//     the name a def or a class gives, a decorator — and what is none of them;
//   · strings: prefixes, escapes, three quotes over several lines, and one that
//     is still being typed;
//   · the pieces of a part of the text, for the layer that draws only the
//     lines in view, and of code the console ran, with its prompts;
//   · that a long script, or one made to be slow, costs what its length costs.
// The layer itself is checked in a browser: scripts/e2e-python-editor.mjs.

import assert from 'node:assert/strict';

import { TOKEN_KINDS, colourSegments, echoSegments, lineWindow, tokenizePython } from '../src/python/python-highlight.js';

let checks = 0;
function check(name, body) {
    try {
        body();
        checks++;
    } catch (err) {
        console.error(`FAILED: ${name}`);
        throw err;
    }
}

/** The coloured pieces of `text`, as "kind:text". */
const coloured = text => colourSegments(text, tokenizePython(text)).filter(([kind]) => kind).map(([kind, piece]) => `${kind}:${piece}`);
const whole = text => colourSegments(text, tokenizePython(text)).map(([, piece]) => piece).join('');

check('the kinds', () => {
    assert.deepEqual(coloured('import numpy as np  # the arrays'), ['keyword:import', 'keyword:as', 'comment:# the arrays']);
    assert.deepEqual(coloured('def f(x, y=1.5e-3):\n    return x**2 + 0x1F'),
        ['keyword:def', 'definition:f', 'number:1.5e-3', 'keyword:return', 'number:2', 'number:0x1F']);
    assert.deepEqual(coloured('class A(B):\n    @staticmethod\n    def g(): pass'),
        ['keyword:class', 'definition:A', 'decorator:@staticmethod', 'keyword:def', 'definition:g', 'keyword:pass']);
    assert.deepEqual(coloured('ok = True if x is None else False'),
        ['constant:True', 'keyword:if', 'keyword:is', 'constant:None', 'keyword:else', 'constant:False']);
    assert.deepEqual(coloured('print(len(x))'), ['builtin:print', 'builtin:len']);
    assert.deepEqual(coloured('obj.print; x.len'), [], 'an attribute is not the builtin of the same name');
    assert.deepEqual(coloured('x = a @ b'), [], 'the matrix product is not a decorator');
    assert.deepEqual(coloured('@app.route'), ['decorator:@app.route']);
    assert.deepEqual(coloured('señal = 3'), ['number:3'], 'a name is not only ASCII');
    assert.deepEqual(coloured('if x:return'), ['keyword:if', 'keyword:return']);
    assert.deepEqual(coloured('imports = 1; classy = 2; x1 = 3'), ['number:1', 'number:2', 'number:3'], 'a keyword inside a name is a name');
});

check('numbers', () => {
    for (const number of ['0', '42', '1_000', '3.14', '.5', '3.', '1e5', '1.5E-3', '0x1F', '0b1010', '0o17', '2j', '1.5J']) {
        assert.deepEqual(coloured(`x = ${number}`), [`number:${number}`], number);
    }
    assert.deepEqual(coloured('x1.real'), [], 'a digit in a name, a dot before a name');
    assert.deepEqual(coloured('a[1:2]'), ['number:1', 'number:2']);
});

check('match and case are keywords only where a statement starts', () => {
    assert.deepEqual(coloured('match x:\n    case 1:\n        pass'), ['keyword:match', 'keyword:case', 'number:1', 'keyword:pass']);
    assert.deepEqual(coloured('match = 3'), ['number:3']);
    assert.deepEqual(coloured('re.match(a)'), []);
    assert.deepEqual(coloured('case.x = 1'), ['number:1']);
    assert.deepEqual(coloured('y = match'), []);
});

check('strings', () => {
    assert.deepEqual(coloured('s = "a # b" + \'c\''), ['string:"a # b"', "string:'c'"], 'a # in a string is not a comment');
    assert.deepEqual(coloured('f"a {x} b" + r\'\\d\' + b"x" + Rb"y" + u"z"'), ['string:f"a {x} b"', "string:r'\\d'", 'string:b"x"', 'string:Rb"y"', 'string:u"z"']);
    assert.deepEqual(coloured("'it\\'s' + 1"), ["string:'it\\'s'", 'number:1'], 'an escaped quote does not end it');
    assert.deepEqual(coloured('"a\\\\" + 1'), ['string:"a\\\\"', 'number:1'], 'an escaped backslash does not escape the quote');
    assert.deepEqual(coloured('x = """one\ntwo""" + 1'), ['string:"""one\ntwo"""', 'number:1']);
    assert.deepEqual(coloured('x = """a \\""" b""" + 1'), ['string:"""a \\""" b"""', 'number:1']);
    assert.deepEqual(coloured("x = '''a \"\"\" b''' + 1"), ["string:'''a \"\"\" b'''", 'number:1']);
    assert.deepEqual(coloured('d = f("x")'), ['string:"x"'], 'a call of f is not an f-string');
    assert.deepEqual(coloured('ab"x"'), ['string:"x"'], 'nor are two letters that are no prefix');
    // Still being typed.
    assert.deepEqual(coloured('x = "open\ny = 3'), ['string:"open', 'number:3'], 'an open string ends with its line');
    assert.deepEqual(coloured('x = """open\ny = 3'), ['string:"""open\ny = 3'], 'three quotes go on to the end');
    assert.deepEqual(coloured('x = "'), ['string:"']);
    assert.deepEqual(coloured('x = "a\\'), ['string:"a\\']);
    assert.deepEqual(coloured('x = "a\\\nb" + 1'), ['string:"a\\\nb"', 'number:1'], 'a backslash carries a string over the line');
});

check('comments', () => {
    assert.deepEqual(coloured('a = 3 # x "str" def'), ['number:3', 'comment:# x "str" def']);
    assert.deepEqual(coloured('# one\n# two\nx'), ['comment:# one', 'comment:# two']);
    assert.deepEqual(coloured('#'), ['comment:#']);
});

check('the pieces are the text', () => {
    const samples = [
        '', '\n', 'x', 'def f():\n\treturn "a"\n', '"""never closed', "x = 'a' # b\n\n\n", 'é = "ü" # ñ', '@', '@\n', '.', '1.', '0x', '"\\',
        'for i in range(3):\n    print(i, "a")  # c\n',
    ];
    for (const text of samples) assert.equal(whole(text), text, JSON.stringify(text));
    // Every token inside the text, in order, none empty.
    for (const text of samples) {
        const tokens = tokenizePython(text);
        let at = 0;
        for (let index = 0; index < tokens.length; index += 3) {
            assert.ok(tokens[index] >= at && tokens[index + 1] > tokens[index] && tokens[index + 1] <= text.length, JSON.stringify(text));
            assert.ok(TOKEN_KINDS[tokens[index + 2]], 'a kind that exists');
            at = tokens[index + 1];
        }
    }
    assert.deepEqual(tokenizePython(null), []);
    assert.deepEqual(tokenizePython(undefined), []);
});

check('a part of the text', () => {
    const text = 'a = 1\ns = """two\nthree\nfour"""\nb = 2\n';
    const tokens = tokenizePython(text);
    // A string that started above the part and ends below it.
    const third = lineWindow(text, 2, 3);
    assert.deepEqual(third, { from: 17, to: 23, first: 2, last: 3 });
    assert.deepEqual(colourSegments(text, tokens, third.from, third.to), [['string', 'three\n']]);
    const lastTwo = lineWindow(text, 3, 5);
    assert.deepEqual(colourSegments(text, tokens, lastTwo.from, lastTwo.to), [['string', 'four"""'], ['', '\nb = '], ['number', '2'], ['', '\n']]);
    assert.deepEqual(colourSegments(text, tokens, 0, 5), [['', 'a = '], ['number', '1']]);
    assert.deepEqual(colourSegments(text, tokens, 5, 5), []);
    assert.deepEqual(colourSegments(text, tokens, 1000, 2000), []);
    // Lines: past the end, the last line; an empty text is one empty line.
    assert.deepEqual(lineWindow('a\nb\nc', 0, 10), { from: 0, to: 5, first: 0, last: 3 });
    assert.deepEqual(lineWindow('a\nb\nc', 1, 2), { from: 2, to: 4, first: 1, last: 2 });
    assert.deepEqual(lineWindow('a\nb\nc\n', 2, 5), { from: 4, to: 6, first: 2, last: 4 });
    assert.deepEqual(lineWindow('a\nb', 7, 9), { from: 2, to: 3, first: 1, last: 2 }, 'asked past the end: the last line');
    assert.deepEqual(lineWindow('', 0, 3), { from: 0, to: 0, first: 0, last: 1 });
});

check('code the console ran', () => {
    const text = pieces => pieces.map(([, piece]) => piece).join('');
    assert.deepEqual(echoSegments('x = 1'), [['prompt', '>>> '], ['', 'x = '], ['number', '1']]);
    const block = echoSegments('for i in x:\n    print("""a\nb""")');
    assert.equal(text(block), '>>> for i in x:\n...     print("""a\n... b""")', 'a prompt before each line, also inside a string');
    assert.deepEqual(block.filter(([kind]) => kind === 'string'), [['string', '"""a'], ['string', 'b"""']]);
    assert.equal(text(echoSegments('if x:\n\n    y = 1')), '>>> if x:\n... \n...     y = 1', 'an empty line has its prompt');
    assert.equal(text(echoSegments('')), '>>> ');
});

check('what a long text costs', () => {
    const line = 'x = np.sin(2 * np.pi * 50.0 * t) + "str"  # comment\n';
    const text = line.repeat(8000);
    let started = performance.now();
    const tokens = tokenizePython(text);
    const whole = performance.now() - started;
    assert.equal(tokens.length / 3, 8000 * 4, "two numbers, a string and a comment on each line");
    assert.ok(whole < 1500, `${text.length} characters scanned in ${whole.toFixed(0)} ms`);
    // A part in the middle does not cost the whole.
    started = performance.now();
    for (let round = 0; round < 200; round++) colourSegments(text, tokens, 200000, 204000);
    const part = (performance.now() - started) / 200;
    assert.ok(part < 5, `a part in ${part.toFixed(2)} ms`);
    // Texts made to make a careless scanner go back over itself.
    for (const evil of ['"""' + '\\"""'.repeat(40000), '1'.repeat(200000) + 'e', '"' + '\\'.repeat(200001), 'a.'.repeat(100000), '@'.repeat(100000), '#'.repeat(200000)]) {
        started = performance.now();
        tokenizePython(evil);
        const took = performance.now() - started;
        assert.ok(took < 1500, `${evil.slice(0, 8)}… (${evil.length} characters) in ${took.toFixed(0)} ms`);
    }
});

console.log(`python highlight: ${checks} checks passed`);
