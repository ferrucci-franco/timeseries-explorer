// A link that recreates a generated dataset.
//
// A teacher builds a dataset in "Create data" and hands out one address: every
// student who opens it gets the same dataset, the same numbers — the recipe
// and its seeds are all it takes (docs/data-generator.md). The recipe travels
// in the FRAGMENT of the address (`#data=…`), which a browser never sends to
// a server: the link works with the static site and tells nobody what is in
// it.
//
//     https://www.unditas.com/#d2<length><check><payload>[s<seed>]
//
// THE ADDRESS IS LETTERS AND DIGITS, and nothing else after the `#`. A link is
// sent through WhatsApp, Teams, Moodle, e-mail, and each of them does
// something to text that looks like markup or punctuation: `_…_` is italics
// and the underscores go, a `-`, a `_` or a `.` at the end is left out of the
// link, `&` comes back as `&amp;`, `=` as `%3D`, a long line is wrapped.
// Letters and digits are what none of them touches, so that is the whole
// alphabet (base 62: 0-9, A-Z, a-z), separators included:
//
//     d2          the format and its version (`d3`… is a newer app's)
//     <length>    3 characters: how many characters the payload has
//     <check>     4 characters: a checksum of the length and the payload
//     <payload>   the JSON below, UTF-8, in base 62 (8 bytes → 11 characters;
//                 3 % longer than base64)
//     s<seed>     optionally, the letter s and a student's seed in digits
//
// The length says where the payload ends, so the seed needs no separator a
// messenger could escape, and it says when a part is missing: a link cut on
// the way is told from a link that is not one (SHARE_ERRORS.damaged, "this
// link arrived incomplete"). The checksum catches what was changed in the
// middle. Because the alphabet is closed, the reader drops every other
// character it finds — spaces and line breaks of a wrapped link, brackets,
// quotes, the full stop of the sentence it was in, percent-escapes — before
// it reads: none of them can be part of a link.
//
// The JSON, in short keys and short forms, and nothing the app can work out
// again:
//
//     { n?: name,
//       a: [kind (0 seconds, 1 duration, 2 calendar), start, duration, rate or 0, step or 0],
//       i?: how the axis was typed (the page's fields),
//       g?: [[name, formula, seed?], …]      the formula signals, in order
//       c?: [[name, card, values], …]        the page's controls
//       y?: [[name, 1 stairs + 2 points], …] how a signal is drawn
//       s?: [[id, seed, values], …]          the energy scenarios
//       e?: 1 }                              a different seed for each opening
//
// where, inside `i` and the values, a rhythm `{ mode, value, unit }` is
// `[0 frequency | 1 period, value, unit]` and an amount `{ value, unit }` is
// `[value, unit]`. Values are written in full, defaults included: a link made
// today gives the same data after the defaults have changed.
//
// VERSION 1, `#data=1.<base64url of the long-keyed JSON>[&seed=<n>]`, is still
// read: links already sent keep working. It had `=`, `.`, `&`, and `_` or `-`
// wherever a name had an accent; its reader is now as forgiving as it can be
// (percent-escapes, `&amp;`, what surrounds or follows the link), and a
// payload that starts as one of ours and does not finish is "incomplete".
//
// `e`: each opening draws its own seed S and the dataset is made with every
// seed of the recipe mixed with S (`studentSeed`) — each student gets their
// own noise, their own weather. S is shown, and `sS` at the end of the link
// makes that very dataset again: what a student reports, the teacher opens.
//
// A link is UNTRUSTED INPUT, and being forgiving about what a messenger did
// to it changes nothing of that. Reading one never evaluates anything: the
// JSON is parsed, every field is checked for its type and its range, unknown
// fields are refused, the size limits of src/generator/limits.js apply, and
// the formulas are then compiled by the same parser as formulas typed by
// hand (src/expr). `readShareLink` returns `{ ok: false, reason }` with one
// of the SHARE_ERRORS, never throws, and never returns a partly read recipe.
//
// No DOM here: scripts/test-share-link.mjs runs it in Node.

import { isNoiseSeed } from '../expr/noise.js';
import { AXIS_KINDS, axisLength, normalizeAxis } from './axis.js';
import { normalizeScenarioBlock, scenario } from './energy/scenarios.js';
import { datasetValues } from './limits.js';
import { signalCard } from './signals.js';

export const SHARE_VERSION = 2;
// Version 1's parameter: `#data=1.…`.
export const SHARE_PARAM = 'data';
// What a link starts with: the letter, then the version.
export const SHARE_MARK = 'd';
// Past this many characters an address is cut by messengers and mail clients:
// the page says so instead of handing out a link that will not open.
export const SHARE_MAX_LENGTH = 6000;
export const SHARE_MAX_SIGNALS = 64;
export const SHARE_MAX_FORMULA = 2000;

export const SHARE_ERRORS = {
    unreadable: 'shareLinkUnreadable',   // not a link this app wrote
    damaged: 'shareLinkDamaged',         // one of ours, cut or changed on the way
    version: 'shareLinkVersion',         // written by a newer version
    invalid: 'shareLinkInvalid',         // a field is missing, wrong or unknown
    tooLarge: 'shareLinkTooLarge',       // past the limit of this device
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(['t', 'time', 'pi', 'e']);
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (object, keys) => Object.keys(object).every(key => keys.includes(key));
const finite = value => typeof value === 'number' && Number.isFinite(value);

function fromBase64Url(text) {
    if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url');
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// ─── Base 62 ────────────────────────────────────────────────────────────────
//
// Bytes as letters and digits. Eight bytes are a number below 2^64, which
// eleven base-62 digits hold (62^11 ≈ 5.2e19); the last 1 to 7 bytes take the
// fewest digits that hold them, and that count says how many bytes they were.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DIGIT = new Map([...ALPHABET].map((char, index) => [char, BigInt(index)]));
const TAIL_CHARS = [0, 2, 3, 5, 6, 7, 9, 10];
const BASE = 62n;

function digits(value, count) {
    let text = '';
    let rest = value;
    for (let i = 0; i < count; i++) { text = ALPHABET[Number(rest % BASE)] + text; rest /= BASE; }
    return text;
}

function number(text) {
    let value = 0n;
    for (const char of text) {
        const digit = DIGIT.get(char);
        if (digit === undefined) throw new Error('not base 62');
        value = value * BASE + digit;
    }
    return value;
}

export function toBase62(bytes) {
    let text = '';
    for (let at = 0; at < bytes.length; at += 8) {
        const chunk = bytes.subarray(at, at + 8);
        let value = 0n;
        for (const byte of chunk) value = (value << 8n) | BigInt(byte);
        text += digits(value, chunk.length === 8 ? 11 : TAIL_CHARS[chunk.length]);
    }
    return text;
}

export function fromBase62(text) {
    const tail = TAIL_CHARS.indexOf(text.length % 11);
    if (tail < 0) throw new Error('not a whole number of bytes');
    const bytes = new Uint8Array(Math.floor(text.length / 11) * 8 + tail);
    let out = 0;
    for (let at = 0; at < text.length; at += 11) {
        const part = text.slice(at, at + 11);
        const count = part.length === 11 ? 8 : tail;
        let value = number(part);
        if (value >> BigInt(8 * count)) throw new Error('past the bytes it stands for');
        for (let i = count - 1; i >= 0; i--) { bytes[out + i] = Number(value & 255n); value >>= 8n; }
        out += count;
    }
    return bytes;
}

// FNV-1a, 32 bits, as 4 base-62 characters: enough to tell a link that was
// changed on the way (it is not a defence: the recipe is checked field by
// field whatever the checksum says).
function checksum(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
    return digits(BigInt(hash % 14776336), 4);
}

const LENGTH_CHARS = 3;
const CHECK_CHARS = 4;
const HEAD_CHARS = 2 + LENGTH_CHARS + CHECK_CHARS;

// ─── The short forms of version 2 ───────────────────────────────────────────
const MODES = ['frequency', 'period'];
const hasKeys = (object, keys) => Object.keys(object).length === keys.length && keys.every(key => key in object);

// A rhythm and an amount as arrays, wherever they are in plain data.
function pack(value) {
    if (!isObject(value)) return value;
    if (hasKeys(value, ['mode', 'value', 'unit']) && MODES.includes(value.mode)) return [MODES.indexOf(value.mode), value.value, value.unit];
    if (hasKeys(value, ['value', 'unit'])) return [value.value, value.unit];
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pack(item)]));
}

function unpack(value, depth = 0) {
    if (depth > 6) throw new Error('too deep');
    if (Array.isArray(value)) {
        if (value.length === 3 && (value[0] === 0 || value[0] === 1)) return { mode: MODES[value[0]], value: value[1], unit: value[2] };
        if (value.length === 2) return { value: value[0], unit: value[1] };
        throw new Error('not a short form');
    }
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpack(item, depth + 1)]));
}

// Version 2's payload, as the long-keyed one the checks below read. Only the
// shape is settled here (and anything unexpected throws): every field is
// still checked for its type and range after this.
function expand(short) {
    if (!isObject(short) || !onlyKeys(short, ['n', 'a', 'i', 'g', 'c', 'y', 's', 'e'])) throw new Error('unknown field');
    const out = {};
    if (!Array.isArray(short.a) || short.a.length !== 5 || !short.a.every(finite) || !AXIS_KINDS[short.a[0]]) throw new Error('axis');
    const [kind, start, duration, rate, step] = short.a;
    out.a = { kind: AXIS_KINDS[kind], start, duration, ...(rate ? { rate } : {}), ...(step ? { step } : {}) };
    if (short.n !== undefined) out.n = short.n;
    if (short.i !== undefined) out.i = unpack(short.i);
    if (short.g !== undefined) out.g = short.g;
    const rows = (list, width) => {
        if (!Array.isArray(list) || !list.every(row => Array.isArray(row) && row.length === width)) throw new Error('rows');
        return list;
    };
    if (short.c !== undefined) out.c = rows(short.c, 3).map(([name, card, values]) => ({ name, card, values: unpack(values) }));
    if (short.y !== undefined) {
        out.y = rows(short.y, 2).map(([name, flags]) => {
            if (![1, 2, 3].includes(flags)) throw new Error('flags');
            return { name, ...(flags & 1 ? { stairs: true } : {}), ...(flags & 2 ? { points: true } : {}) };
        });
    }
    if (short.s !== undefined) out.s = rows(short.s, 3).map(([id, seed, values]) => ({ id, values: unpack(values), seed }));
    if (short.e !== undefined) out.e = short.e;
    return out;
}

/**
 * The seed an item of the recipe takes for a student's seed S: a mix of both,
 * so that two signals of the dataset keep different noises, and two students
 * get different ones. 32 bits, like a fresh seed.
 */
export function studentSeed(seed, student) {
    let x = ((Number(seed) % 4294967296) ^ Math.imul(Number(student) >>> 0, 0x9e3779b1)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x21f0aaad) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97) >>> 0;
    return (x ^ (x >>> 15)) >>> 0;
}

/**
 * A payload's text as a fragment: the mark, the version, the length, the
 * checksum, and the text in base 62. (What a payload may hold is the
 * reader's to check, not this function's.)
 */
export function sealShareFragment(text) {
    const body = toBase62(new TextEncoder().encode(text));
    const length = digits(BigInt(body.length), LENGTH_CHARS);
    return `#${SHARE_MARK}${SHARE_VERSION}${length}${checksum(length + body)}${body}`;
}

/**
 * The fragment of a link for a dataset.
 * @param {{ name?: string, recipe: object, signals: Array<{ name, formula, seed? }>, each?: boolean }} dataset
 *   `recipe` as normalizeGeneratedRecipe gives it
 * @returns {{ ok: true, fragment: string } | { ok: false, reason: 'tooLong', length: number }}
 */
export function writeShareLink(dataset, { baseLength = 0 } = {}) {
    const recipe = dataset.recipe || {};
    const build = (withPage) => {
        const axis = recipe.axis || {};
        const payload = { a: [Math.max(0, AXIS_KINDS.indexOf(axis.kind)), axis.start, axis.duration, axis.rate || 0, axis.step || 0] };
        if (dataset.name) payload.n = String(dataset.name);
        if (withPage && recipe.input) payload.i = pack(recipe.input);
        if (dataset.signals?.length) {
            payload.g = dataset.signals.map(signal => (isNoiseSeed(signal.seed) ? [signal.name, signal.formula, signal.seed] : [signal.name, signal.formula]));
        }
        if (withPage && recipe.cards?.length) payload.c = recipe.cards.map(card => [card.name, card.card, pack(card.values ?? {})]);
        const drawn = (recipe.display || []).filter(item => item.stairs || item.points);
        if (drawn.length) payload.y = drawn.map(item => [item.name, (item.stairs ? 1 : 0) + (item.points ? 2 : 0)]);
        if (recipe.scenarios?.length) payload.s = recipe.scenarios.map(block => [block.id, block.seed, pack(block.values ?? {})]);
        if (dataset.each) payload.e = 1;
        return sealShareFragment(JSON.stringify(payload));
    };
    // The page's memory of its controls is the first thing to go when the
    // link is long: the data are the same without it.
    let fragment = build(true);
    if (baseLength + fragment.length > SHARE_MAX_LENGTH) fragment = build(false);
    if (baseLength + fragment.length > SHARE_MAX_LENGTH) return { ok: false, reason: 'tooLong', length: baseLength + fragment.length };
    return { ok: true, fragment };
}

// ─── What arrives ───────────────────────────────────────────────────────────
//
// The fragment as the browser hands it over, after whatever carried the link:
// percent-escapes undone (twice at most: an escaped escape is the work of two
// carriers), `&amp;` back to `&`.
function arrived(hash) {
    let text = String(hash || '');
    for (let pass = 0; pass < 2 && /%[0-9A-Fa-f]{2}/.test(text); pass++) {
        try { text = decodeURIComponent(text); } catch (_) {
            // One escape was cut in two: undo the whole ones.
            text = text.replace(/%([0-9A-Fa-f]{2})/g, (whole, hex) => (parseInt(hex, 16) < 0x80 ? String.fromCharCode(parseInt(hex, 16)) : whole));
            break;
        }
    }
    return text.replace(/&amp;/gi, '&');
}

// Version 2: every character that is not a letter or a digit is something a
// carrier added, wherever it is.
const lettersAndDigits = text => text.replace(/[^0-9A-Za-z]/g, '');
const V2_START = new RegExp(`^${SHARE_MARK}[2-9]`);
// Version 1: `data=`, after whatever precedes a link in a sentence.
const V1_START = new RegExp(`^[\\s#<(\\[\"'«]*${SHARE_PARAM}=`, 'i');

/** Whether an address fragment is a share link at all. */
export function isShareLink(hash) {
    const text = arrived(hash);
    if (V1_START.test(text)) return true;
    // A link of version 2 is at least its head; shorter, it is some other
    // fragment that happens to start with a d and a digit.
    const token = lettersAndDigits(text);
    return V2_START.test(token) && token.length >= HEAD_CHARS;
}

/**
 * The fragment of the same link with a student's seed: what the address bar
 * shows once a link "for each student" is opened.
 */
export function shareFragmentWithSeed(hash, seed) {
    const text = arrived(hash);
    if (V1_START.test(text)) {
        const first = text.replace(/^[^d]*/i, '').split('&')[0].replace(/[^A-Za-z0-9_-]+$/, '').replace(/\s+/g, '');
        return `#${first}${seed === null || seed === undefined ? '' : `&seed=${seed}`}`;
    }
    const token = lettersAndDigits(text);
    const length = Number(number(token.slice(2, 2 + LENGTH_CHARS)));
    return `#${token.slice(0, HEAD_CHARS + length)}${seed === null || seed === undefined ? '' : `s${seed}`}`;
}

// The payload and the seed of a version-1 fragment, or the reason it has none.
function openV1(text, fail) {
    // What surrounds a link in a message, and what a carrier put inside it.
    const inner = text.replace(/\s+/g, '').replace(/^[^d]*/i, '').replace(/[^A-Za-z0-9_-]+$/, '');
    const parts = inner.split('&');
    const first = parts.shift();
    const match = /^(\d{1,4})\.([A-Za-z0-9_-]*)$/.exec(first.slice(SHARE_PARAM.length + 1));
    if (!match) return fail(/^\d{0,4}\.?$/.test(first.slice(SHARE_PARAM.length + 1)) ? SHARE_ERRORS.damaged : SHARE_ERRORS.unreadable);
    if (Number(match[1]) !== 1) return fail(Number(match[1]) > 1 ? SHARE_ERRORS.version : SHARE_ERRORS.unreadable);
    // What follows the payload: `seed=<n>`, and nothing else.
    let seed = null;
    for (const part of parts) {
        const given = /^seed=(\d{1,16})$/.exec(part);
        if (!given || seed !== null || !isNoiseSeed(Number(given[1]))) return fail(SHARE_ERRORS.invalid);
        seed = Number(given[1]);
    }
    try {
        return { payload: JSON.parse(fromBase64Url(match[2])), seed };
    } catch (_) {
        // Not JSON. One of ours that lost its end, or characters inside (the
        // underscores a messenger took for italics), still starts as one: the
        // base64 of `{"` and a letter is `eyJ`.
        return fail('eyJ'.startsWith(match[2].slice(0, 3)) ? SHARE_ERRORS.damaged : SHARE_ERRORS.unreadable);
    }
}

// The same for version 2.
function openV2(token, fail) {
    if (token[1] !== String(SHARE_VERSION)) return fail(SHARE_ERRORS.version);
    const lengthText = token.slice(2, 2 + LENGTH_CHARS);
    const length = Number(number(lengthText));
    const body = token.slice(HEAD_CHARS, HEAD_CHARS + length);
    // Shorter than it says it is: the end did not arrive. As long, with
    // another checksum: something in the middle was changed.
    if (body.length < length || checksum(lengthText + body) !== token.slice(2 + LENGTH_CHARS, HEAD_CHARS)) {
        // How much of it arrived: what the person who sent it can act on.
        return { ...fail(SHARE_ERRORS.damaged), received: Math.min(token.length, HEAD_CHARS + length), expected: HEAD_CHARS + length };
    }
    let seed = null;
    const tail = token.slice(HEAD_CHARS + length);
    if (tail) {
        const given = /^s(\d{1,16})$/.exec(tail);
        if (!given || !isNoiseSeed(Number(given[1]))) return fail(SHARE_ERRORS.invalid);
        seed = Number(given[1]);
    }
    try {
        return { payload: expand(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase62(body)))), seed };
    } catch (_) {
        // The checksum held and the content is not a recipe: not damage.
        return fail(SHARE_ERRORS.invalid);
    }
}

function readAxis(value) {
    if (!isObject(value) || !onlyKeys(value, ['kind', 'start', 'duration', 'rate', 'step'])) return null;
    if (!AXIS_KINDS.includes(value.kind) || !finite(value.start) || !finite(value.duration) || !(value.duration > 0)) return null;
    const byRate = finite(value.rate) && value.rate > 0;
    const byStep = finite(value.step) && value.step > 0;
    if (byRate === byStep) return null;
    if (value.kind === 'calendar' && Math.abs(value.start) > 8.64e15) return null;
    const axis = normalizeAxis(value);
    return Number.isFinite(axisLength(axis)) && axisLength(axis) >= 2 ? axis : null;
}

function readInput(value) {
    if (!isObject(value) || !onlyKeys(value, ['sampling', 'duration'])) return null;
    const pair = value.sampling;
    const duration = value.duration;
    if (!isObject(pair) || !onlyKeys(pair, ['mode', 'value', 'unit', 'from', 'at']) || !['frequency', 'period'].includes(pair.mode) || !finite(pair.value) || typeof pair.unit !== 'string' || pair.unit.length > 8) return null;
    if (!isObject(duration) || !onlyKeys(duration, ['value', 'unit']) || !finite(duration.value) || typeof duration.unit !== 'string' || duration.unit.length > 8) return null;
    return JSON.parse(JSON.stringify(value));
}

// Plain data of a card's values: numbers, short strings, and one level of
// objects of those (a pair, an amount).
function plainValues(value, depth = 0) {
    if (!isObject(value) || Object.keys(value).length > 40) return false;
    return Object.entries(value).every(([key, item]) => key.length <= 40
        && (finite(item) || (typeof item === 'string' && item.length <= 40) || typeof item === 'boolean'
            || (depth < 2 && isObject(item) && plainValues(item, depth + 1))));
}

/**
 * Read the fragment of an address.
 * @param {string} hash `location.hash`
 * @param {{ maxValues: number }} limits the limit of this device, in values
 * @returns {{ ok: true, dataset: { name, recipe, signals, each, seed } } | { ok: false, reason: string, received?: number, expected?: number }}
 *   a version-2 link that arrived damaged also says how many of its
 *   characters arrived, of how many
 */
export function readShareLink(hash, { maxValues = Infinity } = {}) {
    const fail = reason => ({ ok: false, reason });
    try {
        if (String(hash || '').length > 12 * SHARE_MAX_LENGTH) return fail(SHARE_ERRORS.unreadable);
        const text = arrived(hash);
        let opened;
        if (V1_START.test(text)) opened = openV1(text, fail);
        else {
            const token = lettersAndDigits(text);
            // As isShareLink: shorter than a link's head, it is some other fragment.
            if (!V2_START.test(token) || token.length < HEAD_CHARS) return fail(SHARE_ERRORS.unreadable);
            opened = openV2(token, fail);
        }
        if (opened.ok === false) return opened;
        const { payload, seed } = opened;
        if (!isObject(payload) || !onlyKeys(payload, ['n', 'a', 'i', 'g', 'c', 'y', 's', 'e'])) return fail(SHARE_ERRORS.invalid);

        const axis = readAxis(payload.a);
        if (!axis) return fail(SHARE_ERRORS.invalid);
        if (payload.n !== undefined && (typeof payload.n !== 'string' || payload.n.length > 80 || /[\u0000-\u001f]/.test(payload.n))) return fail(SHARE_ERRORS.invalid);
        if (payload.e !== undefined && payload.e !== 1) return fail(SHARE_ERRORS.invalid);

        // The scenarios: known ones, each once, values as plain data — put in
        // range by the scenario's own rules.
        const scenarios = [];
        if (payload.s !== undefined) {
            if (!Array.isArray(payload.s) || payload.s.length > 8) return fail(SHARE_ERRORS.invalid);
            for (const block of payload.s) {
                if (!isObject(block) || !onlyKeys(block, ['id', 'values', 'seed']) || !scenario(block.id) || !isNoiseSeed(block.seed)) return fail(SHARE_ERRORS.invalid);
                if (!plainValues(block.values ?? {}) || scenarios.some(other => other.id === block.id)) return fail(SHARE_ERRORS.invalid);
                const known = scenario(block.id).params.map(param => param.id);
                if (!onlyKeys(block.values ?? {}, known)) return fail(SHARE_ERRORS.invalid);
                scenarios.push(normalizeScenarioBlock({ id: block.id, values: block.values, seed: block.seed }));
            }
        }
        // The formula signals: a name a formula can read, a formula as text.
        const signals = [];
        const names = new Set();
        if (payload.g !== undefined) {
            if (!Array.isArray(payload.g) || payload.g.length > SHARE_MAX_SIGNALS) return fail(SHARE_ERRORS.invalid);
            for (const item of payload.g) {
                if (!Array.isArray(item) || item.length < 2 || item.length > 3) return fail(SHARE_ERRORS.invalid);
                const [name, formula, signalSeed] = item;
                if (typeof name !== 'string' || !NAME.test(name) || name.length > 60 || RESERVED.has(name.toLowerCase()) || names.has(name)) return fail(SHARE_ERRORS.invalid);
                if (typeof formula !== 'string' || !formula.trim() || formula.length > SHARE_MAX_FORMULA) return fail(SHARE_ERRORS.invalid);
                if (signalSeed !== undefined && !isNoiseSeed(signalSeed)) return fail(SHARE_ERRORS.invalid);
                names.add(name);
                signals.push({ name, formula, ...(signalSeed !== undefined ? { seed: signalSeed } : {}) });
            }
        }
        if (!signals.length && !scenarios.length) return fail(SHARE_ERRORS.invalid);

        let input;
        if (payload.i !== undefined) { input = readInput(payload.i); if (!input) return fail(SHARE_ERRORS.invalid); }
        let cards = [];
        if (payload.c !== undefined) {
            if (!Array.isArray(payload.c) || payload.c.length > SHARE_MAX_SIGNALS) return fail(SHARE_ERRORS.invalid);
            for (const card of payload.c) {
                if (!isObject(card) || !onlyKeys(card, ['name', 'card', 'values']) || !names.has(card.name) || !signalCard(card.card) || !plainValues(card.values ?? {})) return fail(SHARE_ERRORS.invalid);
            }
            cards = JSON.parse(JSON.stringify(payload.c));
        }
        let display = [];
        if (payload.y !== undefined) {
            if (!Array.isArray(payload.y) || payload.y.length > SHARE_MAX_SIGNALS) return fail(SHARE_ERRORS.invalid);
            for (const item of payload.y) {
                if (!isObject(item) || !onlyKeys(item, ['name', 'stairs', 'points']) || !names.has(item.name)
                    || (item.stairs !== undefined && typeof item.stairs !== 'boolean') || (item.points !== undefined && typeof item.points !== 'boolean')) return fail(SHARE_ERRORS.invalid);
            }
            display = JSON.parse(JSON.stringify(payload.y));
        }
        // The size, counted as the page counts it: points × signals. (The
        // scenarios' signals are at most all of theirs.)
        const scenarioSignals = scenarios.reduce((sum, block) => sum + scenario(block.id).signals.length, 0);
        if (datasetValues(axisLength(axis), signals.length + scenarioSignals) > maxValues) return fail(SHARE_ERRORS.tooLarge);

        return {
            ok: true,
            dataset: {
                name: payload.n || '',
                recipe: {
                    family: 'signals',
                    axis,
                    ...(input ? { input } : {}),
                    ...(cards.length ? { cards } : {}),
                    ...(display.length ? { display } : {}),
                    ...(scenarios.length ? { scenarios } : {}),
                },
                signals,
                each: payload.e === 1,
                seed,
            },
        };
    } catch (_) {
        return fail(SHARE_ERRORS.unreadable);
    }
}

/**
 * The dataset a student's seed gives: every seed of the recipe mixed with it.
 */
export function withStudentSeed(dataset, student) {
    return {
        ...dataset,
        each: false,
        seed: student,
        signals: dataset.signals.map(signal => (isNoiseSeed(signal.seed) ? { ...signal, seed: studentSeed(signal.seed, student) } : signal)),
        recipe: {
            ...dataset.recipe,
            ...(dataset.recipe.scenarios ? { scenarios: dataset.recipe.scenarios.map(block => ({ ...block, seed: studentSeed(block.seed, student) })) } : {}),
        },
    };
}
