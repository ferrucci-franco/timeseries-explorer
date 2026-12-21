// A formula's error in the language of the interface (Codex re-audit, 2026-12:
// the help after an unexpected character, and every other parse and compile
// error, were built in English only).
//
// The thrown Error keeps its English message (the AI assistant, the tests and
// a worker read it); it also carries { key, params }, and formulaErrorText
// says it in the interface's language. Checked here:
//   · in English the text is exactly the message, for every error;
//   · in the four other languages it is translated, with its values in;
//   · every key the code throws exists in every language;
//   · an error from elsewhere reads as its message.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import translations from '../src/i18n/translations.js';
import { compileFormula } from '../src/expr/compile.js';
import { formulaError, formulaErrorInfo, formulaErrorText } from '../src/expr/errors.js';

const LANGS = ['en', 'fr', 'es', 'it', 'zh'];
const i18nFor = (lang) => ({ t: (key) => translations[lang][key] ?? key });
const variables = { a: { data: [1, 2] }, b: { data: [3, 4] } };
const errorOf = (formula) => {
    try { compileFormula(formula, variables, () => 'series'); } catch (error) { return error; }
    assert.fail(`"${formula}" compiles`);
};

const cases = [
    ['a % b', 'UnexpectedAt', /mod\(x, y\)/],
    ['a < b', 'UnexpectedAt', /step\(a - b\)/],
    ['a + c', 'UnknownVariable', /c/],
    ['a +', 'UnexpectedEnd', null],
    ['(a + b', 'MissingCloseParen', null],
    ['sin(a', 'MissingCloseParenFor', /sin/],
    ['[a, b', 'MissingCloseBracket', null],
    ['`a', 'MissingBacktick', null],
    ['foo(a)', 'UnknownVariable', /foo/],
    ['sin(a, b)', 'ExpectsOneArg', /sin/],
    ['min()', 'AtLeastN', /min/],
    ['[a, b] + 1', 'ListOnlyInMinMax', null],
    ['rand(1, 2)', 'NoiseArgs', /rand/],
    ['a b', 'Unexpected', /b/],
];
for (const [formula, key, carries] of cases) {
    const error = errorOf(formula);
    assert.equal(formulaErrorInfo(error)?.key, key, `"${formula}" throws ${key}: ${error.message}`);
    assert.equal(formulaErrorText(error, i18nFor('en')), error.message, `"${formula}": English is the message`);
    for (const lang of LANGS.slice(1)) {
        const text = formulaErrorText(error, i18nFor(lang));
        assert.notEqual(text, error.message, `"${formula}" in ${lang}`);
        assert.doesNotMatch(text, /\{\w+\}/, `"${formula}" in ${lang}: every value is in: ${text}`);
        if (carries) assert.match(text, carries, `"${formula}" in ${lang} names what it is about: ${text}`);
    }
}
// Through a worker: the message as text and the info beside it.
{
    const error = errorOf('a % b');
    const info = JSON.parse(JSON.stringify(formulaErrorInfo(error)));
    assert.equal(formulaErrorText(error.message, i18nFor('es'), info), formulaErrorText(error, i18nFor('es')));
}
// Any other error is its message.
assert.equal(formulaErrorText(new Error('Out of memory'), i18nFor('fr')), 'Out of memory');
assert.equal(formulaErrorText(formulaError('NoSuchKey', {}, 'English'), i18nFor('fr')), 'English');

// Every key thrown in the code exists in every language.
const used = new Set();
for (const file of ['src/expr/parse.js', 'src/expr/compile.js', 'src/app/methods/formula-editor-methods.js',
    'src/app/methods/compact-derived-methods.js', 'src/app/methods/derived-methods.js']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/formulaError\('(\w+)'/g)) used.add(match[1]);
    for (const match of source.matchAll(/hint = \{([^}]*)\}/g)) for (const h of match[1].matchAll(/'(\w+)'(?=\s*[,}]|$)/g)) if (/^[A-Z]/.test(h[1])) used.add(`Hint${h[1]}`);
}
assert.ok(used.size >= 15, `the keys are found: ${[...used]}`);
for (const key of used) for (const lang of LANGS) assert.ok(translations[lang][`formulaErr${key}`], `formulaErr${key} in ${lang}`);

console.log(`formula errors: ${cases.length} errors said in ${LANGS.length} languages; ${used.size} keys in every language.`);
