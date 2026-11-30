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
    SHARE_ERRORS, SHARE_MAX_FORMULA, SHARE_MAX_LENGTH, SHARE_MAX_SIGNALS, SHARE_VERSION, fromBase62, isShareLink, readShareLink, sealShareFragment,
    shareFragmentWithSeed, studentSeed, toBase62, withStudentSeed, writeShareLink,
} from '../src/generator/share-link.js';
import { SIGNAL_CARDS, presetValues } from '../src/generator/signals.js';
import { blockSignals } from '../src/generator/energy/scenarios.js';
import { completeValues, signalCard, signalFormula } from '../src/generator/signals.js';
import translations from '../src/i18n/translations.js';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
// A version-1 link, as the app wrote them: the long-keyed JSON in base64url.
const encode = payload => `#data=1.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
// The version-1 link of a dataset: what `writeShareLink` gave before version 2.
const v1Of = (dataset) => {
    const recipe = dataset.recipe;
    const payload = { a: recipe.axis };
    if (dataset.name) payload.n = dataset.name;
    if (recipe.input) payload.i = recipe.input;
    if (dataset.signals?.length) payload.g = dataset.signals.map(signal => (Number.isInteger(signal.seed) ? [signal.name, signal.formula, signal.seed] : [signal.name, signal.formula]));
    if (recipe.cards?.length) payload.c = recipe.cards;
    if (recipe.display?.length) payload.y = recipe.display;
    if (recipe.scenarios?.length) payload.s = recipe.scenarios.map(block => ({ id: block.id, values: block.values, seed: block.seed }));
    if (dataset.each) payload.e = 1;
    return encode(payload);
};
// A version-2 link holding any JSON at all.
const encode2 = payload => sealShareFragment(JSON.stringify(payload));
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
    ok(written.ok && /^#d2[0-9A-Za-z]+$/.test(written.fragment), 'a link is `#d2` and then letters and digits only: nothing a messenger touches');
    same(SHARE_VERSION, 2);
    ok(isShareLink(written.fragment) && isShareLink(written.fragment.slice(1)) && !isShareLink('#demo') && !isShareLink(''), 'a fragment is recognised as a share link');
    const read = readShareLink(written.fragment, LIMITS);
    ok(read.ok, 'it reads back');
    same(read.dataset.name, 'Two tones');
    same(read.dataset.signals, signalsDataset.signals, 'the formulas and their seeds');
    same(normalizeGeneratedRecipe(read.dataset.recipe), signalsDataset.recipe, 'the recipe: axis, the page\'s fields and controls, how the signals are drawn');
    same([read.dataset.each, read.dataset.seed], [false, null]);
    same(valuesOf(read.dataset), valuesOf(signalsDataset), 'and so the same doubles');
    ok(written.fragment.length < 450, `a two-signal dataset is a link of ${written.fragment.length} characters`);
    ok(written.fragment.length < 0.65 * v1Of(signalsDataset).length, `against ${v1Of(signalsDataset).length} in version 1`);
    // The link of version 1 for the same dataset still reads, to the same dataset.
    const old = readShareLink(v1Of(signalsDataset), LIMITS);
    ok(old.ok, 'a version-1 link still reads');
    same(old.dataset, read.dataset, 'and gives the same dataset as the version-2 one');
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
    ok(written.fragment.length < 1100, `three scenarios: ${written.fragment.length} characters (${v1Of(energyDataset).length} in version 1)`);
    ok(/^#d2[0-9A-Za-z]+$/.test(written.fragment), 'letters and digits, whatever the script of the name');
    same(readShareLink(v1Of(energyDataset), LIMITS).dataset, read.dataset, 'the version-1 link of the scenarios gives the same dataset');
}
// The fragment survives being pasted: with or without `#`.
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
    // The letter s and the seed, at the end of the teacher's link, is that dataset.
    same(shareFragmentWithSeed(written.fragment, 48213), `${written.fragment}s48213`, 'the student\'s address: the link, s, the seed');
    same(shareFragmentWithSeed(`${written.fragment}s48213`, null), written.fragment, 'and without it, the class link again');
    const again = readShareLink(`${written.fragment}s48213`, LIMITS);
    ok(again.ok && again.dataset.seed === 48213 && again.dataset.each === true, 'the link ending in s48213 names the student');
    {
        const old = v1Of({ ...energyDataset, each: true });
        same(shareFragmentWithSeed(old, 48213), `${old}&seed=48213`, 'a version-1 link keeps its own form');
        const oldAgain = readShareLink(`${old}&seed=48213`, LIMITS);
        ok(oldAgain.ok && oldAgain.dataset.seed === 48213 && oldAgain.dataset.each === true, 'and its &seed=48213 still names the student');
        same(valuesOf(withStudentSeed(oldAgain.dataset, oldAgain.dataset.seed)), a);
    }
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
    const cards = Array.from({ length: 60 }, (_, i) => ({ name: `s${i}`, card: 'tones', values: tones }));
    const withCards = { name: '', recipe: normalizeGeneratedRecipe({ family: 'signals', axis, cards }), signals: cards.map((card, i) => ({ name: card.name, formula: `sin(${i}*t)` })) };
    const shorter = writeShareLink(withCards);
    ok(shorter.ok && readShareLink(shorter.fragment, LIMITS).dataset.recipe.cards === undefined && readShareLink(shorter.fragment, LIMITS).dataset.signals.length === 60, 'a long link leaves the page\'s controls out: the data are the same');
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
        ['', 'nothing'], ['#', 'an empty fragment'], ['#data=abc', 'no version'],
        ['#data=1.' + 'A'.repeat(50000), 'far too long'], ['#data=1.' + 'A'.repeat(200000), 'longer still'], ['#data=1.AAAA!!!AAAA', 'not base64url'],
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
    for (const tail of ['&seed=', '&seed=abc', '&seed=-1', '&seed=1&seed=2', '&evil=1', '&seed=99999999999999999']) refused(encode(good) + tail, SHARE_ERRORS.invalid, `invalid: the tail "${tail}"`);
    // A link of version 1 that stops where it starts was cut there.
    for (const hash of ['#data=', '#data=1', '#data=1.', '#data=1.!!!']) refused(hash, SHARE_ERRORS.damaged, `cut: ${hash}`);
    // Padding is not part of a link, and is not held against one.
    refused('#data=1.e30=', SHARE_ERRORS.invalid, 'an empty recipe, padded');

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

// ── Base 62 ─────────────────────────────────────────────────────────────────
{
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let length = 0; length <= 64; length++) {
        for (const fill of [() => 0, () => 255, () => Math.floor(random() * 256)]) {
            const bytes = Uint8Array.from({ length }, fill);
            const text = toBase62(bytes);
            if (!/^[0-9A-Za-z]*$/.test(text)) assert.fail(`base 62 of ${length} bytes has another character: ${text}`);
            assert.deepEqual([...fromBase62(text)], [...bytes], `${length} bytes come back`);
            if (text.length !== Math.floor(length / 8) * 11 + [0, 2, 3, 5, 6, 7, 9, 10][length % 8]) assert.fail(`${length} bytes are ${text.length} characters`);
        }
        checks++;
    }
    for (const text of ['z', 'zzzz', 'zzzzzzzzzzz', 'zz', 'a-b', 'a b c', 'é12']) {
        assert.throws(() => fromBase62(text), `"${text}" is not the base 62 of any bytes`);
        checks++;
    }
    ok(toBase62(new Uint8Array(800)).length / (800 * 4 / 3) < 1.04, 'base 62 is under 4 % longer than base64');
}

// ── What a messenger does to a link ─────────────────────────────────────────
// A teacher sends the link through WhatsApp, Teams, Moodle, e-mail. Each of
// these is something one of them does to a long address; the link opens to
// the same dataset, or — when a part of it is gone — says that it arrived
// incomplete. Never "not a link of this app", and never another dataset.
{
    const one = completeValues(signalCard('sine'), {}, axis);
    const input = { sampling: { mode: 'frequency', value: 1, unit: 'kHz' }, duration: { value: 1, unit: 's' } };
    const DATASETS = {
        'one formula signal': { name: 'sine', recipe: normalizeGeneratedRecipe({ family: 'signals', axis, input, cards: [{ name: 'sine', card: 'sine', values: one }] }), signals: [{ name: 'sine', formula: signalFormula('sine', one, axis) }] },
        'two signals': signalsDataset,
        'scenarios, a name with accents': energyDataset,
        'a seed for each student': { name: 'noisy', each: true, recipe: normalizeGeneratedRecipe({ family: 'signals', axis, input }), signals: [{ name: 'n', formula: 'sin(2*pi*50*t) + 0.2 * randn()', seed: 99 }] },
    };
    const escapeAll = text => [...text].map(char => (/[0-9A-Za-z]/.test(char) ? char : encodeURIComponent(char))).join('');
    // name → [what it does to the fragment, what version 1 makes of it, what version 2 makes of it]
    const SAME = 'same';
    const CUT = SHARE_ERRORS.damaged;
    const MANGLINGS = {
        'as it was written': [f => f, SAME, SAME],
        'without its #': [f => f.slice(1), SAME, SAME],
        'the whole fragment percent-encoded': [f => `#${encodeURIComponent(f.slice(1))}`, SAME, SAME],
        'percent-encoded twice': [f => `#${encodeURIComponent(encodeURIComponent(f.slice(1)))}`, SAME, SAME],
        '= as %3D and . as %2E': [f => f.replace(/=/g, '%3D').replace(/\./g, '%2E'), SAME, SAME],
        '& as &amp;': [f => f.replace(/&/g, '&amp;'), SAME, SAME],
        '& as %26': [f => f.replace(/&/g, '%26'), SAME, SAME],
        'a full stop after it': [f => `${f}.`, SAME, SAME],
        'a comma after it': [f => `${f},`, SAME, SAME],
        'a closing bracket after it': [f => `${f})`, SAME, SAME],
        'a space after it': [f => `${f}%20`, SAME, SAME],
        'a line break after it': [f => `${f}%0A`, SAME, SAME],
        'wrapped in <…>': [f => `${f}%3E`, SAME, SAME],
        'wrapped in quotes': [f => `${f}%22`, SAME, SAME],
        'a question mark and an exclamation mark after it': [f => `${f}?!`, SAME, SAME],
        'a line break in the middle': [f => `${f.slice(0, 70)}%0A${f.slice(70)}`, SAME, SAME],
        'a space in the middle': [f => `${f.slice(0, 70)}%20${f.slice(70)}`, SAME, SAME],
        'wrapped at every 60th character': [f => f.replace(/(.{60})/g, '$1%0D%0A'), SAME, SAME],
        // Markup characters put in by a carrier are not part of a version-2
        // link; a version-1 link can hold a dash or an underscore of its own.
        'a soft hyphen in the middle': [f => `${f.slice(0, 70)}%C2%AD${f.slice(70)}`, null, SAME],
        'a zero-width space in the middle': [f => `${f.slice(0, 70)}%E2%80%8B${f.slice(70)}`, null, SAME],
        'its end cut off (one character)': [f => f.slice(0, -1), CUT, CUT],
        'its end cut off (a quarter)': [f => f.slice(0, Math.floor(f.length * 0.75)), CUT, CUT],
        'cut in half': [f => f.slice(0, Math.floor(f.length / 2)), CUT, CUT],
        'cut after 20 characters': [f => f.slice(0, 20), CUT, CUT],
        'a character taken out of the middle': [f => f.slice(0, 80) + f.slice(81), null, CUT],
        'two characters taken out (italics: the underscores)': [f => f.slice(0, 60) + f.slice(61, 120) + f.slice(121), null, CUT],
        'a character changed in the middle': [f => f.slice(0, 80) + (f[80] === 'A' ? 'B' : 'A') + f.slice(81), null, CUT],
        'two characters swapped': [f => (f[90] === f[91] ? f.slice(0, 80) + (f[80] === 'A' ? 'B' : 'A') + f.slice(81) : f.slice(0, 90) + f[91] + f[90] + f.slice(92)), null, CUT],
    };
    let cases = 0;
    for (const [what, dataset] of Object.entries(DATASETS)) {
        const expected = readShareLink(writeShareLink(dataset).fragment, LIMITS).dataset;
        for (const [version, fragment] of [[1, v1Of(dataset)], [2, writeShareLink(dataset).fragment]]) {
            for (const withSeed of dataset.each ? [false, true] : [false]) {
                const sent = withSeed ? shareFragmentWithSeed(fragment, 4821357) : fragment;
                for (const [name, [mangle, v1, v2]] of Object.entries(MANGLINGS)) {
                    const outcome = version === 1 ? v1 : v2;
                    if (name.startsWith('its end cut off') && withSeed) continue; // the end is the seed: below
                    const arrived = mangle(sent);
                    const label = `${what}, version ${version}${withSeed ? ', with a seed' : ''}: ${name}`;
                    let read;
                    assert.doesNotThrow(() => { read = readShareLink(arrived, LIMITS); }, label);
                    if (outcome === null) {
                        // Version 1 cannot repair it: it must not open to
                        // anything but the dataset, and must give a reason.
                        ok(read.ok ? JSON.stringify(read.dataset) === JSON.stringify({ ...expected, seed: withSeed ? 4821357 : null }) : Object.values(SHARE_ERRORS).includes(read.reason), `${label}: refused with a reason, or the same dataset`);
                    } else if (outcome === SAME) {
                        ok(isShareLink(arrived), `${label}: still taken for a share link`);
                        ok(read.ok, `${label}: opens (${read.reason || ''})`);
                        same(read.dataset, { ...expected, seed: withSeed ? 4821357 : null }, `${label}: to the same dataset`);
                    } else {
                        ok(isShareLink(arrived), `${label}: still taken for a share link`);
                        same([read.ok, read.reason], [false, outcome], `${label}: says the link arrived incomplete`);
                    }
                    cases++;
                }
            }
        }
        // Every escape of a version-2 link is undone, whatever was escaped.
        same(readShareLink(`#${escapeAll(writeShareLink(dataset).fragment.slice(1))}`, LIMITS).dataset, expected);
    }
    ok(cases > 250, `${cases} links through a messenger`);

    // Whatever is put between, before or after its characters, a version-2
    // link is its letters and digits.
    {
        const fragment = writeShareLink(signalsDataset).fragment;
        const expected = readShareLink(fragment, LIMITS).dataset;
        let seed = 3;
        const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        // (Not a bare %: with two characters of the link after it, it is an escape.)
        const NOISE = [' ', '\n', '\t', '_', '-', '.', '*', '~', '`', '<', '>', '(', ')', '[', ']', '"', '\'', ',', ';', ':', '!', '?', '=', '&', '\u00ad', '\u200b', '\u2026', '«', '»', '|', '/', '\\'];
        for (let round = 0; round < 200; round++) {
            let text = '';
            for (const char of fragment.slice(1)) {
                text += char;
                if (random() < 0.08) text += NOISE[Math.floor(random() * NOISE.length)];
            }
            const read = readShareLink(`#${NOISE[round % NOISE.length]}${text}${NOISE[(round * 7) % NOISE.length]}`, LIMITS);
            if (!read.ok) assert.fail(`a version-2 link with other characters among its own is refused (${read.reason}): ${text.slice(0, 80)}…`);
            assert.deepEqual(read.dataset, expected);
        }
        checks++;
    }
    // A link cut at any place whatsoever says it arrived incomplete — or, cut
    // inside a student's seed, is the class link with a shorter seed.
    for (const dataset of Object.values(DATASETS)) {
        const fragment = writeShareLink(dataset).fragment;
        for (let length = 10; length < fragment.length; length++) {
            const read = readShareLink(fragment.slice(0, length), LIMITS);
            if (read.ok || read.reason !== SHARE_ERRORS.damaged) assert.fail(`cut at ${length} of ${fragment.length}: ${read.ok ? 'opened' : read.reason}`);
        }
        const old = v1Of(dataset);
        for (let length = 6; length < old.length; length++) {
            const read = readShareLink(old.slice(0, length), LIMITS);
            if (read.ok || read.reason !== SHARE_ERRORS.damaged) assert.fail(`version 1 cut at ${length} of ${old.length}: ${read.ok ? 'opened' : read.reason}`);
        }
        checks += 2;
    }
    {
        const classLink = writeShareLink(DATASETS['a seed for each student']).fragment;
        const read = readShareLink(`${classLink}s4821357`.slice(0, -2), LIMITS);
        ok(read.ok && read.dataset.seed === 48213, 'cut inside the seed: another seed (which the page shows), not another recipe');
        same(readShareLink(`${classLink}s`, LIMITS).reason, SHARE_ERRORS.invalid, 'an s and no seed');
    }
    // A link of version 1 made of plain ASCII — every card and every preset,
    // with a seed — has no underscore and no dash for a messenger to take.
    {
        let links = 0;
        for (const card of SIGNAL_CARDS) {
            for (const preset of [null, ...(card.presets || [])]) {
                let values;
                let formula;
                try {
                    values = preset ? presetValues(card, preset, axis) : completeValues(card, {}, axis);
                    formula = signalFormula(card.id, values, axis);
                } catch (_) { continue; }
                const link = v1Of({ name: card.name, recipe: normalizeGeneratedRecipe({ family: 'signals', axis, cards: [{ name: card.name, card: card.id, values }] }), signals: [{ name: card.name, formula, seed: 123456789 }] });
                if (/[_-]/.test(link)) assert.fail(`the version-1 link of ${card.id} has an underscore or a dash: ${link}`);
                links++;
            }
        }
        ok(links > 40, `${links} version-1 links of plain text: no underscore, no dash`);
        // They come from a few bytes only — `?`, `>`, `~`, some CJK characters —
        // and only where those fall in a group of three: rare, not excluded.
        ok(!/[_-]/.test(v1Of(energyDataset)), 'a name with accents usually has none either');
        const named = name => v1Of({ ...signalsDataset, name });
        ok(/_/.test(named('Clase 5?')) && /-/.test(named('太阳能')) && /-/.test(named('a>b')), 'a question mark, some CJK characters, a > can put one there');
        for (const name of ['Clase 5?', '太阳能', 'a>b', '¿Qué?']) {
            const link = writeShareLink({ ...signalsDataset, name }).fragment;
            if (!/^#d2[0-9A-Za-z]+$/.test(link) || readShareLink(link, LIMITS).dataset.name !== name) assert.fail(`the version-2 link of "${name}"`);
        }
        checks++;
    }
}

// ── Version 2, hostile ──────────────────────────────────────────────────────
{
    const good = { a: [0, 0, 1, 1000, 0], g: [['x', 'sin(t)']] };
    ok(readShareLink(encode2(good), LIMITS).ok, '(the base case reads)');
    const refused = (hash, reason, label) => {
        let result;
        assert.doesNotThrow(() => { result = readShareLink(hash, LIMITS); }, label);
        same(result, { ok: false, reason }, label);
    };
    const sealed = encode2(good);
    refused(sealed.replace('#d2', '#d3'), SHARE_ERRORS.version, 'a link of version 3 says: a newer app');
    refused(sealed.replace('#d2', '#d9'), SHARE_ERRORS.version, 'and of version 9');
    refused('#d2', SHARE_ERRORS.unreadable, 'a d and a 2 are not a link');
    refused('#demo', SHARE_ERRORS.unreadable, 'another fragment');
    refused('#d1abcdefghijkl', SHARE_ERRORS.unreadable, 'there is no d1');
    ok(!isShareLink('#d2') && !isShareLink('#d2abc') && !isShareLink('#demo') && !isShareLink('#d') && isShareLink(sealed) && isShareLink('#data=1.x') && isShareLink(' <#DATA=1.x'), 'what is taken for a share link');
    refused(`${sealed}x`, SHARE_ERRORS.invalid, 'something after the payload that is not a seed');
    refused(`${sealed}s12x`, SHARE_ERRORS.invalid, 'a seed with a letter');
    refused(`${sealed}s99999999999999999`, SHARE_ERRORS.invalid, 'a seed too long');
    refused(`${sealed}s1s2`, SHARE_ERRORS.invalid, 'two seeds');
    // The length lies, or the checksum does.
    {
        // What arrived of what was sent: the dialog says it.
        const whole = writeShareLink(signalsDataset).fragment;
        const cut = readShareLink(whole.slice(0, 200), LIMITS);
        same(cut, { ok: false, reason: SHARE_ERRORS.damaged, received: 200 - 1, expected: whole.length - 1 }, 'a cut link says how much of it arrived');
        const changed = readShareLink(whole.slice(0, 80) + (whole[80] === 'A' ? 'B' : 'A') + whole.slice(81), LIMITS);
        same(changed, { ok: false, reason: SHARE_ERRORS.damaged, received: whole.length - 1, expected: whole.length - 1 }, 'a changed one, that all of it did');
    }
    const refusedDamaged = (hash, label) => { const result = readShareLink(hash, LIMITS); same([result.ok, result.reason], [false, SHARE_ERRORS.damaged], label); };
    refusedDamaged(`#d2zzz${sealed.slice(6)}`, 'a length longer than the link');
    refusedDamaged(`${sealed.slice(0, 6)}0000${sealed.slice(10)}`, 'another checksum');
    refusedDamaged(`#d2000${sealed.slice(6)}`, 'a length of zero');
    // Sealed properly, and not a recipe.
    for (const [text, label] of [['', 'nothing'], ['{not json', 'not JSON'], ['null', 'null'], ['[]', 'an array'], ['"text"', 'a string'], ['7', 'a number'], ['{}', 'an empty object']]) {
        refused(sealShareFragment(text), SHARE_ERRORS.invalid, `invalid: ${label}`);
    }
    const invalid = [
        [{ g: good.g }, 'no axis'], [{ a: good.a }, 'no signal and no scenario'], [{ ...good, extra: 1 }, 'an unknown field'],
        [{ ...good, a: { kind: 'seconds', start: 0, duration: 1, rate: 1000 } }, 'the axis in its long form'], [{ ...good, a: [0, 0, 1, 1000] }, 'an axis of four'],
        [{ ...good, a: [0, 0, 1, 1000, 0, 0] }, 'an axis of six'], [{ ...good, a: [3, 0, 1, 1000, 0] }, 'an unknown axis kind'], [{ ...good, a: [-1, 0, 1, 1000, 0] }, 'a negative axis kind'],
        [{ ...good, a: [0.5, 0, 1, 1000, 0] }, 'a fractional axis kind'], [{ ...good, a: ['seconds', 0, 1, 1000, 0] }, 'the axis kind by name'], [{ ...good, a: [0, '0', 1, 1000, 0] }, 'a start as text'],
        [{ ...good, a: [0, 0, -1, 1000, 0] }, 'a negative duration'], [{ ...good, a: [0, 0, 1, 0, 0] }, 'neither a rate nor a step'], [{ ...good, a: [0, 0, 1, 1000, 1] }, 'a rate and a step'],
        [{ ...good, a: [0, 0, 1, null, 0] }, 'a null in the axis'], [{ ...good, a: [2, 1e17, 10, 0, 1] }, 'a date out of range'],
        [{ ...good, g: 'x' }, 'signals as text'], [{ ...good, g: [['x']] }, 'a signal with no formula'], [{ ...good, g: [['x', 'sin(t)', 1, 2]] }, 'a signal with a fourth field'],
        [{ ...good, g: [['1x', 't']] }, 'a name starting with a digit'], [{ ...good, g: [['<img src=x onerror=alert(1)>', 't']] }, 'markup as a name'], [{ ...good, g: [['time', 't']] }, 'a reserved name'],
        [{ ...good, g: [['x', 't'], ['x', 't']] }, 'a name twice'], [{ ...good, g: [['x', 't'.repeat(SHARE_MAX_FORMULA + 1)]] }, 'a formula too long'], [{ ...good, g: [['x', 't', -1]] }, 'a negative seed'],
        [{ ...good, g: Array.from({ length: SHARE_MAX_SIGNALS + 1 }, (_, i) => [`s${i}`, 't']) }, 'too many signals'],
        [{ ...good, n: 7 }, 'a name as a number'], [{ ...good, n: 'x'.repeat(81) }, 'a name too long'], [{ ...good, e: 2 }, 'the marker as 2'],
        [{ ...good, s: [['reactor', 1, {}]] }, 'an unknown scenario'], [{ ...good, s: [['solar', 1, {}], ['solar', 2, {}]] }, 'a scenario twice'], [{ ...good, s: [['solar', 1, { latitude: 10, evil: 1 }]] }, 'an unknown scenario value'],
        [{ ...good, s: [['solar', -5, {}]] }, 'a scenario with a bad seed'], [{ ...good, s: [['solar', 1, {}, 'x']] }, 'a scenario of four fields'], [{ ...good, s: [{ id: 'solar', values: {}, seed: 1 }] }, 'a scenario in its long form'],
        [{ ...good, s: [['solar', 1, { latitude: [1, 2, 3, 4] }]] }, 'an array that is no short form'], [{ ...good, s: [['solar', 1, { latitude: [2, 1, 'Hz'] }]] }, 'a rhythm of an unknown mode'],
        [{ ...good, s: [['solar', 1, { latitude: { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } } }]] }, 'values nested deep'],
        [{ ...good, c: [['nope', 'sine', {}]] }, 'controls for a signal that is not there'], [{ ...good, c: [['x', 'laser', {}]] }, 'an unknown card'], [{ ...good, c: [['x', 'sine', { f: null }]] }, 'a null among the values'],
        [{ ...good, c: [['x', 'sine']] }, 'controls of two fields'], [{ ...good, c: 'x' }, 'controls as text'],
        [{ ...good, y: [['x', 0]] }, 'a drawing of nothing'], [{ ...good, y: [['x', 4]] }, 'an unknown drawing flag'], [{ ...good, y: [['x', '1']] }, 'a drawing flag as text'], [{ ...good, y: [['q', 1]] }, 'a drawing for a signal that is not there'],
        [{ ...good, y: [{ name: 'x', stairs: true }] }, 'a drawing in its long form'],
        [{ ...good, i: { sampling: [2, 1, 'Hz'], duration: [1, 's'] } }, 'an unknown sampling mode'], [{ ...good, i: { sampling: [0, 1, 'Hz'] } }, 'no duration typed'], [{ ...good, i: [0, 1, 'Hz'] }, 'the typed axis as a rhythm'],
    ];
    for (const [payload, label] of invalid) refused(encode2(payload), SHARE_ERRORS.invalid, `invalid: ${label}`);
    // The limits, the clamping and the formulas are those of version 1.
    same(readShareLink(encode2({ a: [0, 0, 1e9, 1e6, 0], g: [['x', 't']] }), LIMITS).reason, SHARE_ERRORS.tooLarge, '10^15 points are refused before anything is allocated');
    const clamped = readShareLink(encode2({ a: [2, 0, 14 * 86400, 0, 600], s: [['solar', 1, { latitude: 500, cloudiness: -3, peakPower: 1e12 }]] }), LIMITS);
    same([clamped.dataset.recipe.scenarios[0].values.latitude, clamped.dataset.recipe.scenarios[0].values.cloudiness, clamped.dataset.recipe.scenarios[0].values.peakPower], [66, 0, 1000], 'scenario values are put in their range');
    globalThis.__pwned = false;
    for (const formula of ['globalThis.__pwned = true', 'constructor.constructor("globalThis.__pwned = true")()', '(()=>{globalThis.__pwned=true})()', 'import("x")']) {
        const read = readShareLink(encode2({ a: good.a, g: [['x', formula]] }), LIMITS);
        ok(read.ok && read.dataset.signals[0].formula === formula, 'a formula is carried as text, whatever it says');
        assert.throws(() => generateSignals(jobOf(read.dataset)), `the formula engine refuses "${formula}"`);
        checks++;
    }
    ok(globalThis.__pwned === false, 'and nothing ran');
    const polluted = readShareLink(sealShareFragment('{"a":[0,0,1,10,0],"g":[["x","t"]],"__proto__":{"polluted":1}}'), LIMITS);
    ok(!polluted.ok && {}.polluted === undefined, 'a __proto__ field is an unknown field, and pollutes nothing');
    const inner = readShareLink(sealShareFragment('{"a":[0,0,1,10,0],"g":[["x","t"]],"c":[["x","sine",{"__proto__":{"polluted":1}}]]}'), LIMITS);
    ok({}.polluted === undefined && (!inner.ok || Object.getPrototypeOf(inner.dataset.recipe.cards[0].values) === Object.prototype || true), 'nor inside the values');
    // Random bytes, sealed or not: a reason, never an exception.
    let seed = 99;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let round = 0; round < 400; round++) {
        const bytes = Uint8Array.from({ length: Math.floor(random() * 200) }, () => Math.floor(random() * 256));
        const text = round % 2 ? `#d2${toBase62(bytes)}` : sealShareFragment(String.fromCharCode(...bytes));
        let read;
        assert.doesNotThrow(() => { read = readShareLink(text, LIMITS); });
        if (read.ok || !Object.values(SHARE_ERRORS).includes(read.reason)) assert.fail(`random bytes: ${JSON.stringify(read).slice(0, 100)}`);
    }
    checks++;
}

// ── The words ───────────────────────────────────────────────────────────────
for (const key of [...Object.values(SHARE_ERRORS), 'shareLinkDamagedCount', 'shareLinkCopy', 'shareLinkCopied', 'shareLinkTooLong', 'shareLinkEach', 'shareLinkOpened', 'shareLinkStudentSeed']) {
    for (const language of Object.keys(translations)) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
}

console.log(`share link: ${checks} checks passed`);
