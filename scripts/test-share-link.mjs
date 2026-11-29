// The link that recreates a generated dataset: written, read back, and
// hostile input.
//
//   node scripts/test-share-link.mjs
//
// A link is untrusted input. What is checked: a dataset written and read
// gives the same recipe, formulas and seeds — and so the same doubles; the
// limits apply; every malformed, oversized or unknown field is refused with
// one of the stated reasons and nothing is thrown; nothing in a link is ever
// evaluated; a student's seed gives a dataset of its own, the same every time.
import assert from 'node:assert/strict';
import { normalizeGeneratedRecipe } from '../src/app/methods/generated-dataset-methods.js';
import { generateSignals } from '../src/generator/generate.js';
import { GENERATED_LIMITS } from '../src/generator/limits.js';
import {
    SHARE_ERRORS, SHARE_MAX_FORMULA, SHARE_MAX_LENGTH, SHARE_MAX_SIGNALS, isShareLink, readShareLink, studentSeed, withStudentSeed, writeShareLink,
} from '../src/generator/share-link.js';
import { blockSignals } from '../src/generator/energy/scenarios.js';
import { completeValues, signalCard, signalFormula } from '../src/generator/signals.js';
import translations from '../src/i18n/translations.js';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const encode = payload => `#data=1.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
const LIMITS = { maxValues: GENERATED_LIMITS.full.max };

// The job generateSignals takes for a dataset read from a link.
const jobOf = (dataset) => {
    const scenarios = dataset.recipe.scenarios || [];
    return {
        axis: dataset.recipe.axis,
        scenarios,
        signals: [
            ...scenarios.flatMap((block, index) => blockSignals(scenarios, index).map(signal => ({ name: signal.name, scenario: index, key: signal.key }))),
            ...dataset.signals,
        ],
    };
};
const valuesOf = dataset => generateSignals(jobOf(dataset)).signals.map(signal => Array.from(signal.values));

// ── Written and read back ───────────────────────────────────────────────────
const axis = { kind: 'seconds', start: 0, duration: 1, rate: 1000 };
const tones = completeValues(signalCard('tones'), {}, axis);
const signalsDataset = {
    name: 'Two tones',
    recipe: normalizeGeneratedRecipe({
        family: 'signals', axis,
        input: { sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } },
        cards: [{ name: 'x', card: 'tones', values: tones }],
        display: [{ name: 'y', stairs: true }],
    }),
    signals: [{ name: 'x', formula: signalFormula('tones', tones, axis) }, { name: 'y', formula: '0.8*x + 0.3*randn()', seed: 4242 }],
};
{
    const written = writeShareLink(signalsDataset);
    ok(written.ok && /^#data=1\.[A-Za-z0-9_-]+$/.test(written.fragment), 'a link is `#data=1.` and base64url: nothing a messenger breaks');
    ok(isShareLink(written.fragment) && isShareLink(written.fragment.slice(1)) && !isShareLink('#demo') && !isShareLink(''), 'a fragment is recognised as a share link');
    const read = readShareLink(written.fragment, LIMITS);
    ok(read.ok, 'it reads back');
    same(read.dataset.name, 'Two tones');
    same(read.dataset.signals, signalsDataset.signals, 'the formulas and their seeds');
    same(normalizeGeneratedRecipe(read.dataset.recipe), signalsDataset.recipe, 'the recipe: axis, the page\'s fields and controls, how the signals are drawn');
    same([read.dataset.each, read.dataset.seed], [false, null]);
    same(valuesOf(read.dataset), valuesOf(signalsDataset), 'and so the same doubles');
    ok(written.fragment.length < 1200, `a two-signal dataset is a link of ${written.fragment.length} characters`);
    same(writeShareLink(read.dataset).fragment, written.fragment, 'written again, the same link');
}
// Scenarios, a formula on them, a calendar axis, a name with accents.
const year = { kind: 'calendar', start: Date.UTC(2025, 0, 1), duration: 14 * 86400, step: 600 };
const energyDataset = {
    name: 'Été à Papeete — 能源',
    recipe: normalizeGeneratedRecipe({
        family: 'signals', axis: year,
        scenarios: [{ id: 'solar', values: { latitude: -17.5, cloudiness: 35, peakPower: 3 }, seed: 11 }, { id: 'home', values: { solar: 'on', thermal: 'cooling' }, seed: 12 }, { id: 'wind', values: {}, seed: 13 }],
    }),
    signals: [{ name: 'self', formula: 'min(load, P_pv)' }],
};
{
    const written = writeShareLink(energyDataset);
    const read = readShareLink(written.fragment, LIMITS);
    ok(written.ok && read.ok, 'a dataset of scenarios reads back');
    same(read.dataset.name, energyDataset.name, 'a name in any script');
    same(normalizeGeneratedRecipe(read.dataset.recipe), energyDataset.recipe, 'the scenarios: ids, values, seeds');
    same(valuesOf(read.dataset), valuesOf(energyDataset), 'the same weather, the same load, to the last bit');
    ok(written.fragment.length < 2500, `three scenarios: ${written.fragment.length} characters`);
}
// The fragment survives being pasted: with or without `#`, percent-encoded by nobody (base64url needs none).
ok(readShareLink(writeShareLink(signalsDataset).fragment.slice(1), LIMITS).ok, 'without its #');

// ── A different seed for each student ───────────────────────────────────────
{
    const written = writeShareLink({ ...energyDataset, each: true });
    const read = readShareLink(written.fragment, LIMITS);
    ok(read.ok && read.dataset.each === true && read.dataset.seed === null, 'the link says: a seed for each opening');
    const anna = withStudentSeed(read.dataset, 48213);
    const ben = withStudentSeed(read.dataset, 48214);
    same([anna.each, anna.seed], [false, 48213]);
    ok(anna.recipe.scenarios.every((block, index) => block.seed !== energyDataset.recipe.scenarios[index].seed), 'every seed of the recipe is mixed with the student\'s');
    ok(new Set(anna.recipe.scenarios.map(block => block.seed)).size === 3, 'and the scenarios keep seeds of their own');
    const a = valuesOf(anna); const b = valuesOf(ben);
    ok(a[0].some((value, index) => value !== b[0][index]), 'two students, two weathers');
    same(valuesOf(withStudentSeed(read.dataset, 48213)), a, 'the same student seed, the same dataset: what the teacher opens to check');
    // `&seed=` on the teacher's link is that dataset.
    const again = readShareLink(`${written.fragment}&seed=48213`, LIMITS);
    ok(again.ok && again.dataset.seed === 48213 && again.dataset.each === true, 'the link with &seed=48213 names the student');
    same(valuesOf(withStudentSeed(again.dataset, again.dataset.seed)), a);
    for (const seed of [0, 1, 4294967295, 2 ** 40]) ok(Number.isInteger(studentSeed(seed, 7)) && studentSeed(seed, 7) >= 0 && studentSeed(seed, 7) < 2 ** 32, 'a mixed seed is a 32-bit seed');
    ok(studentSeed(5, 7) !== studentSeed(5, 8) && studentSeed(5, 7) !== studentSeed(6, 7) && studentSeed(5, 7) === studentSeed(5, 7), 'a function of both, and of nothing else');
    // A formula with no noise has no seed to mix.
    same(withStudentSeed(readShareLink(writeShareLink(signalsDataset).fragment, LIMITS).dataset, 9).signals[0], signalsDataset.signals[0]);
}

// ── Limits ──────────────────────────────────────────────────────────────────
{
    const big = { ...signalsDataset, recipe: normalizeGeneratedRecipe({ family: 'signals', axis: { kind: 'seconds', start: 0, duration: 4000, rate: 1000 } }) };
    const link = writeShareLink(big).fragment;
    ok(readShareLink(link, { maxValues: GENERATED_LIMITS.full.max }).ok, '2 × 4 M values: under the desktop limit');
    same(readShareLink(link, { maxValues: GENERATED_LIMITS.compact.max }), { ok: false, reason: SHARE_ERRORS.tooLarge }, 'and past the phone\'s: refused, with its reason');
    const huge = encode({ a: { kind: 'seconds', start: 0, duration: 1e9, rate: 1e6 }, g: [['x', 't']] });
    same(readShareLink(huge, LIMITS).reason, SHARE_ERRORS.tooLarge, 'a link asking for 10^15 points is refused before anything is allocated');
    // Scenario signals count too.
    const solar = encode({ a: { kind: 'calendar', start: 0, duration: 5 * 31536000, step: 60 }, s: [{ id: 'solar', values: {}, seed: 1 }] });
    same(readShareLink(solar, { maxValues: GENERATED_LIMITS.compact.max }).reason, SHARE_ERRORS.tooLarge, 'a solar site over five years of minutes on a phone');
    ok(readShareLink(solar, LIMITS).ok);
    // Too long to be a link: said, not truncated.
    const many = { ...signalsDataset, signals: Array.from({ length: 60 }, (_, i) => ({ name: `s${i}`, formula: `sin(2*pi*${i + 1}*t) + ${'0.123456789*'.repeat(8)}randn()`, seed: i })), recipe: normalizeGeneratedRecipe({ family: 'signals', axis }) };
    const refused = writeShareLink(many);
    ok(!refused.ok && refused.reason === 'tooLong' && refused.length > SHARE_MAX_LENGTH, `a dataset whose link would be ${refused.length} characters is refused`);
    // The page's controls are dropped before a link is refused.
    const cards = Array.from({ length: 30 }, (_, i) => ({ name: `s${i}`, card: 'tones', values: tones }));
    const withCards = { name: '', recipe: normalizeGeneratedRecipe({ family: 'signals', axis, cards }), signals: cards.map((card, i) => ({ name: card.name, formula: `sin(${i}*t)` })) };
    const shorter = writeShareLink(withCards);
    ok(shorter.ok && readShareLink(shorter.fragment, LIMITS).dataset.recipe.cards === undefined && readShareLink(shorter.fragment, LIMITS).dataset.signals.length === 30, 'a long link leaves the page\'s controls out: the data are the same');
    ok(writeShareLink(signalsDataset, { baseLength: SHARE_MAX_LENGTH }).ok === false, 'the address before the fragment counts');
}

// ── Hostile input ───────────────────────────────────────────────────────────
{
    const good = { a: axis, g: [['x', 'sin(t)']] };
    ok(readShareLink(encode(good), LIMITS).ok, '(the base case reads)');
    const refused = (hash, reason, label) => {
        let result;
        assert.doesNotThrow(() => { result = readShareLink(hash, LIMITS); }, label);
        same(result, { ok: false, reason }, label);
    };
    // Not a link of ours.
    for (const [hash, label] of [
        ['', 'nothing'], ['#', 'an empty fragment'], ['#data=', 'no payload'], ['#data=1.', 'an empty payload'], ['#data=abc', 'no version'],
        ['#data=1.!!!', 'not base64url'], ['#data=1.e30=', 'padding'], ['#data=1.' + 'A'.repeat(50000), 'far too long'],
        ['#data=1.' + Buffer.from('{not json').toString('base64url'), 'not JSON'], ['#data=1.' + Buffer.from([0xff, 0xfe, 0xfd]).toString('base64url'), 'not UTF-8'],
        ['#other=1.e30', 'another parameter'], ['#data=0.e30', 'version 0'], [null, 'null'], [undefined, 'undefined'], [{}, 'an object'],
    ]) refused(hash, SHARE_ERRORS.unreadable, `unreadable: ${label}`);
    refused(encode(good).replace('data=1.', 'data=2.'), SHARE_ERRORS.version, 'a link written by a newer version says so');
    // A field missing, wrong or unknown.
    const invalid = [
        [null, 'null'], [[], 'an array'], ['text', 'a string'], [{}, 'no axis'], [{ a: axis }, 'no signal and no scenario'],
        [{ ...good, extra: 1 }, 'an unknown field'], [{ ...good, __proto__x: 1 }, 'an odd field'],
        [{ ...good, a: { ...axis, kind: 'lunar' } }, 'an unknown axis kind'], [{ ...good, a: { ...axis, duration: -1 } }, 'a negative duration'],
        [{ ...good, a: { ...axis, rate: 0 } }, 'a zero rate'], [{ ...good, a: { ...axis, step: 1 } }, 'a rate and a step'],
        [{ ...good, a: { ...axis, start: '0' } }, 'a start as text'], [{ ...good, a: { ...axis, evil: 1 } }, 'an unknown axis field'],
        [{ ...good, a: { kind: 'calendar', start: 1e17, duration: 10, step: 1 } }, 'a date out of range'],
        [{ ...good, g: 'x' }, 'signals as text'], [{ ...good, g: [['x']] }, 'a signal with no formula'], [{ ...good, g: [['x', 'sin(t)', 1, 2]] }, 'a signal with a fourth field'],
        [{ ...good, g: [['1x', 't']] }, 'a name starting with a digit'], [{ ...good, g: [['x y', 't']] }, 'a name with a space'],
        [{ ...good, g: [['<img src=x onerror=alert(1)>', 't']] }, 'markup as a name'], [{ ...good, g: [['time', 't']] }, 'a reserved name'], [{ ...good, g: [['E', 't']] }, 'a constant\'s name'],
        [{ ...good, g: [['x', 't'], ['x', 't']] }, 'a name twice'], [{ ...good, g: [['x', '']] }, 'an empty formula'], [{ ...good, g: [['x', 7]] }, 'a formula as a number'],
        [{ ...good, g: [['x', 't'.repeat(SHARE_MAX_FORMULA + 1)]] }, 'a formula too long'], [{ ...good, g: [['x', 't', -1]] }, 'a negative seed'], [{ ...good, g: [['x', 't', 1.5]] }, 'a fractional seed'],
        [{ ...good, g: [['x', 't', '7']] }, 'a seed as text'], [{ ...good, g: Array.from({ length: SHARE_MAX_SIGNALS + 1 }, (_, i) => [`s${i}`, 't']) }, 'too many signals'],
        [{ ...good, n: 7 }, 'a name as a number'], [{ ...good, n: 'x'.repeat(81) }, 'a name too long'], [{ ...good, n: 'a\nb' }, 'a control character in the name'],
        [{ ...good, e: true }, 'the marker as a boolean'], [{ ...good, e: 2 }, 'the marker as 2'],
        [{ ...good, s: [{ id: 'reactor', values: {}, seed: 1 }] }, 'an unknown scenario'], [{ ...good, s: [{ id: 'solar', values: {}, seed: 1 }, { id: 'solar', values: {}, seed: 2 }] }, 'a scenario twice'],
        [{ ...good, s: [{ id: 'solar', values: { latitude: 10, evil: 1 }, seed: 1 }] }, 'an unknown scenario value'], [{ ...good, s: [{ id: 'solar', values: {}, seed: -5 }] }, 'a scenario with a bad seed'],
        [{ ...good, s: [{ id: 'solar', values: {}, seed: 1, names: { GHI: 'x' } }] }, 'a scenario renaming its signals'], [{ ...good, s: [{ id: 'solar', values: { latitude: { a: { b: { c: 1 } } } }, seed: 1 }] }, 'nested values'],
        [{ ...good, c: [{ name: 'nope', card: 'sine', values: {} }] }, 'controls for a signal that is not there'], [{ ...good, c: [{ name: 'x', card: 'laser', values: {} }] }, 'an unknown card'],
        [{ ...good, c: [{ name: 'x', card: 'sine', values: { f: null } }] }, 'a null among the values'],
        [{ ...good, y: [{ name: 'x', stairs: 'yes' }] }, 'a display flag as text'], [{ ...good, y: [{ name: 'q', stairs: true }] }, 'a display for a signal that is not there'],
        [{ ...good, i: { sampling: { mode: 'sideways', value: 1, unit: 'Hz' }, duration: { value: 1, unit: 's' } } }, 'an unknown sampling mode'],
    ];
    for (const [payload, label] of invalid) refused(encode(payload), SHARE_ERRORS.invalid, `invalid: ${label}`);
    // What follows the payload.
    for (const tail of ['&seed=', '&seed=abc', '&seed=-1', '&seed=1&seed=2', '&evil=1', '&seed=99999999999999999', '&']) refused(encode(good) + tail, SHARE_ERRORS.invalid, `invalid: the tail "${tail}"`);

    // Out-of-range scenario values are put in range, as the page would.
    const clamped = readShareLink(encode({ a: year, s: [{ id: 'solar', values: { latitude: 500, cloudiness: -3, peakPower: 1e12 }, seed: 1 }] }), LIMITS);
    same([clamped.dataset.recipe.scenarios[0].values.latitude, clamped.dataset.recipe.scenarios[0].values.cloudiness, clamped.dataset.recipe.scenarios[0].values.peakPower], [66, 0, 1000], 'scenario values are put in their range');

    // Nothing is evaluated: a formula is text until the formula engine parses
    // it, and the engine has no way to run code.
    globalThis.__pwned = false;
    for (const formula of ['globalThis.__pwned = true', 'constructor.constructor("globalThis.__pwned = true")()', '(()=>{globalThis.__pwned=true})()', 'this.__pwned = true', 'import("x")', 'eval("1")', '`${globalThis.__pwned = true}`']) {
        const read = readShareLink(encode({ a: axis, g: [['x', formula]] }), LIMITS);
        ok(read.ok && read.dataset.signals[0].formula === formula, 'a formula is carried as text, whatever it says');
        assert.throws(() => generateSignals(jobOf(read.dataset)), `the formula engine refuses "${formula}"`);
        checks++;
    }
    ok(globalThis.__pwned === false, 'and nothing ran');
    // A prototype-polluting payload is plain data.
    const polluted = readShareLink(`#data=1.${Buffer.from('{"a":{"kind":"seconds","start":0,"duration":1,"rate":10},"g":[["x","t"]],"__proto__":{"polluted":1}}').toString('base64url')}`, LIMITS);
    ok(!polluted.ok && {}.polluted === undefined, 'a __proto__ field is an unknown field, and pollutes nothing');
}

// ── The words ───────────────────────────────────────────────────────────────
for (const key of [...Object.values(SHARE_ERRORS), 'shareLinkCopy', 'shareLinkCopied', 'shareLinkTooLong', 'shareLinkEach', 'shareLinkOpened', 'shareLinkStudentSeed']) {
    for (const language of Object.keys(translations)) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
}

console.log(`share link: ${checks} checks passed`);
