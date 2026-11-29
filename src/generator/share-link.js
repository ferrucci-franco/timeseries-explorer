// A link that recreates a generated dataset.
//
// A teacher builds a dataset in "Create data" and hands out one address: every
// student who opens it gets the same dataset, the same numbers — the recipe
// and its seeds are all it takes (docs/data-generator.md). The recipe travels
// in the FRAGMENT of the address (`#data=…`), which a browser never sends to
// a server: the link works with the static site and tells nobody what is in
// it.
//
//     https://www.unditas.com/#data=1.<payload>[&seed=<n>]
//
// `1` is the version of the format; the payload is the JSON below in base64url
// (UTF-8). Short keys, and nothing the app can work out again:
//
//     { n?: name,
//       a: axis { kind, start, duration, rate | step },
//       i?: how the axis was typed (the page's fields),
//       g?: [[name, formula, seed?], …]      the formula signals, in order
//       c?: [{ name, card, values }, …]      the page's controls
//       y?: [{ name, stairs?, points? }, …]  how a signal is drawn
//       s?: [{ id, values, seed }, …]        the energy scenarios
//       e?: 1 }                              a different seed for each opening
//
// `e`: each opening draws its own seed S and the dataset is made with every
// seed of the recipe mixed with S (`studentSeed`) — each student gets their
// own noise, their own weather. S is shown, and `&seed=S` after the payload
// makes that very dataset again: what a student reports, the teacher opens.
//
// A link is UNTRUSTED INPUT. Reading one never evaluates anything: the JSON
// is parsed, every field is checked for its type and its range, unknown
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

export const SHARE_VERSION = 1;
export const SHARE_PARAM = 'data';
// Past this many characters an address is cut by messengers and mail clients:
// the page says so instead of handing out a link that will not open.
export const SHARE_MAX_LENGTH = 6000;
export const SHARE_MAX_SIGNALS = 64;
export const SHARE_MAX_FORMULA = 2000;

export const SHARE_ERRORS = {
    unreadable: 'shareLinkUnreadable',   // not a link this app wrote
    version: 'shareLinkVersion',         // written by a newer version
    invalid: 'shareLinkInvalid',         // a field is missing, wrong or unknown
    tooLarge: 'shareLinkTooLarge',       // past the limit of this device
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(['t', 'time', 'pi', 'e']);
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (object, keys) => Object.keys(object).every(key => keys.includes(key));
const finite = value => typeof value === 'number' && Number.isFinite(value);

function toBase64Url(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
    if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url');
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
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
 * The fragment of a link for a dataset.
 * @param {{ name?: string, recipe: object, signals: Array<{ name, formula, seed? }>, each?: boolean }} dataset
 *   `recipe` as normalizeGeneratedRecipe gives it
 * @returns {{ ok: true, fragment: string } | { ok: false, reason: 'tooLong', length: number }}
 */
export function writeShareLink(dataset, { baseLength = 0 } = {}) {
    const recipe = dataset.recipe || {};
    const build = (withPage) => {
        const payload = { a: recipe.axis };
        if (dataset.name) payload.n = String(dataset.name);
        if (withPage && recipe.input) payload.i = recipe.input;
        if (dataset.signals?.length) {
            payload.g = dataset.signals.map(signal => (isNoiseSeed(signal.seed) ? [signal.name, signal.formula, signal.seed] : [signal.name, signal.formula]));
        }
        if (withPage && recipe.cards?.length) payload.c = recipe.cards;
        if (recipe.display?.length) payload.y = recipe.display;
        if (recipe.scenarios?.length) payload.s = recipe.scenarios.map(block => ({ id: block.id, values: block.values, seed: block.seed }));
        if (dataset.each) payload.e = 1;
        return `#${SHARE_PARAM}=${SHARE_VERSION}.${toBase64Url(JSON.stringify(payload))}`;
    };
    // The page's memory of its controls is the first thing to go when the
    // link is long: the data are the same without it.
    let fragment = build(true);
    if (baseLength + fragment.length > SHARE_MAX_LENGTH) fragment = build(false);
    if (baseLength + fragment.length > SHARE_MAX_LENGTH) return { ok: false, reason: 'tooLong', length: baseLength + fragment.length };
    return { ok: true, fragment };
}

/** Whether an address fragment is a share link at all (`#data=…`). */
export function isShareLink(hash) {
    return new RegExp(`^#?${SHARE_PARAM}=`).test(String(hash || ''));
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
 * @returns {{ ok: true, dataset: { name, recipe, signals, each, seed } } | { ok: false, reason: string }}
 */
export function readShareLink(hash, { maxValues = Infinity } = {}) {
    const fail = reason => ({ ok: false, reason });
    try {
        const text = String(hash || '').replace(/^#/, '');
        if (text.length > 4 * SHARE_MAX_LENGTH) return fail(SHARE_ERRORS.unreadable);
        const parts = text.split('&');
        const first = parts.shift();
        if (!first.startsWith(`${SHARE_PARAM}=`)) return fail(SHARE_ERRORS.unreadable);
        const match = /^(\d{1,4})\.([A-Za-z0-9_-]+)$/.exec(first.slice(SHARE_PARAM.length + 1));
        if (!match) return fail(SHARE_ERRORS.unreadable);
        if (Number(match[1]) !== SHARE_VERSION) return fail(Number(match[1]) > SHARE_VERSION ? SHARE_ERRORS.version : SHARE_ERRORS.unreadable);
        // What follows the payload: `seed=<n>`, and nothing else.
        let seed = null;
        for (const part of parts) {
            const given = /^seed=(\d{1,16})$/.exec(part);
            if (!given || seed !== null || !isNoiseSeed(Number(given[1]))) return fail(SHARE_ERRORS.invalid);
            seed = Number(given[1]);
        }
        let payload;
        try { payload = JSON.parse(fromBase64Url(match[2])); } catch (_) { return fail(SHARE_ERRORS.unreadable); }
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
