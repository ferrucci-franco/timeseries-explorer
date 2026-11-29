// Period and frequency: one quantity, seen two ways.
//
// Wherever the "Create data" page asks for a rhythm — the sampling, the
// frequency of a wave, both ends of a chirp — it asks with one control: a
// switch Period | Frequency, a number and a unit for the side chosen, and the
// other side beside it, computed, read-only. This module is that control's
// arithmetic, with no DOM: the units, the value a pair stands for, how a pair
// is written in a formula (the way it was typed, so a copied formula reads
// like the control) and how the read-only side is worded.
//
// A pair is `{ mode: 'frequency' | 'period', value, unit }`.

import { formulaNumber } from './numbers.js';

// Seconds in one of each. A year is 365 days: a round number a formula can
// show, not the length of any particular year.
export const TIME_UNITS = {
    us: 1e-6, ms: 1e-3, s: 1, min: 60, h: 3600, day: 86400, week: 604800, year: 31536000,
};
export const FREQUENCY_UNITS = { uHz: 1e-6, mHz: 1e-3, Hz: 1, kHz: 1e3, MHz: 1e6 };

// What a unit is called on the page: a symbol, or an i18n key for the three
// that are words.
export const UNIT_LABELS = {
    us: 'µs', ms: 'ms', s: 's', min: 'min', h: 'h',
    day: { key: 'createDataUnitDays' }, week: { key: 'createDataUnitWeeks' }, year: { key: 'createDataUnitYears' },
    uHz: 'µHz', mHz: 'mHz', Hz: 'Hz', kHz: 'kHz', MHz: 'MHz',
};

// By axis kind: the side that is typed by default, and the units offered for
// each side. The control is the same in the three; only this changes.
export const RHYTHM_BY_KIND = {
    seconds: { mode: 'frequency', period: ['us', 'ms', 's', 'min', 'h', 'day'], frequency: ['Hz', 'kHz', 'MHz'] },
    duration: { mode: 'period', period: ['ms', 's', 'min', 'h', 'day'], frequency: ['mHz', 'Hz', 'kHz'] },
    calendar: { mode: 'period', period: ['s', 'min', 'h', 'day', 'week', 'year'], frequency: ['uHz', 'mHz', 'Hz'] },
};
// The total duration of the dataset, and any other length of time. Every
// kind reaches from its shortest sensible length to days at least: a slow
// process may be wanted on a plain seconds axis.
export const DURATION_UNITS_BY_KIND = {
    seconds: ['ms', 's', 'min', 'h', 'day'],
    duration: ['s', 'min', 'h', 'day', 'week'],
    calendar: ['min', 'h', 'day', 'week', 'year'],
};

export function rhythmFor(kind) {
    return RHYTHM_BY_KIND[kind] || RHYTHM_BY_KIND.seconds;
}

/** A pair with every field sane, its unit one its mode has. */
export function normalizePair(pair, fallback = { mode: 'frequency', value: 1, unit: 'Hz' }) {
    const mode = pair?.mode === 'period' || pair?.mode === 'frequency' ? pair.mode : fallback.mode;
    const table = mode === 'period' ? TIME_UNITS : FREQUENCY_UNITS;
    const unit = table[pair?.unit] ? pair.unit : (table[fallback.unit] ? fallback.unit : (mode === 'period' ? 's' : 'Hz'));
    const value = Number(pair?.value) > 0 && Number.isFinite(Number(pair?.value)) ? Number(pair.value) : fallback.value;
    return { mode, value, unit };
}

/** The frequency a pair stands for, in Hz. */
export function pairHz(pair) {
    return pair.mode === 'period' ? 1 / (pair.value * TIME_UNITS[pair.unit]) : pair.value * FREQUENCY_UNITS[pair.unit];
}

/** The period a pair stands for, in seconds. */
export function pairSeconds(pair) {
    return pair.mode === 'period' ? pair.value * TIME_UNITS[pair.unit] : 1 / (pair.value * FREQUENCY_UNITS[pair.unit]);
}

/** A length of time, `{ value, unit }`, in seconds. */
export function amountSeconds(amount) {
    return Number(amount?.value) * (TIME_UNITS[amount?.unit] || 1);
}

// The largest unit of `units` in which `x` is at least 1 (else the smallest).
function bestUnit(x, table, units) {
    let best = units[0];
    // A hair under counts as reaching it: 3599.99 s — an hour that went through
    // a rounded frequency and back — is an hour, not 60 minutes.
    for (const unit of units) if (x >= table[unit] * (1 - 1e-5)) best = unit;
    return best;
}

/** `seconds` as `{ value, unit }` in the unit of `units` that reads best. */
export function secondsAsAmount(seconds, units = Object.keys(TIME_UNITS)) {
    const unit = bestUnit(Math.abs(seconds), TIME_UNITS, units);
    return { value: Number((seconds / TIME_UNITS[unit]).toPrecision(6)), unit };
}

export function hzAsAmount(hz, units = Object.keys(FREQUENCY_UNITS)) {
    const unit = bestUnit(Math.abs(hz), FREQUENCY_UNITS, units);
    return { value: Number((hz / FREQUENCY_UNITS[unit]).toPrecision(6)), unit };
}

/**
 * The same rhythm typed the other way, in a unit that reads well.
 *
 * The other side is a rounded number (the period of 1 h is 277.778 µHz), so
 * the result remembers what it was flipped from: flipped back untouched, it
 * is that pair again, exactly — a look at the other side changes nothing.
 */
export function flipPair(pair, kind = 'seconds') {
    if (pair.from && pair.from.mode !== pair.mode && pair.at?.value === pair.value && pair.at?.unit === pair.unit) {
        return { mode: pair.from.mode, value: pair.from.value, unit: pair.from.unit };
    }
    const units = rhythmFor(kind);
    const flipped = pair.mode === 'period'
        ? { mode: 'frequency', ...hzAsAmount(pairHz(pair), units.frequency) }
        : { mode: 'period', ...secondsAsAmount(pairSeconds(pair), units.period) };
    return { ...flipped, from: { mode: pair.mode, value: pair.value, unit: pair.unit }, at: { value: flipped.value, unit: flipped.unit } };
}

/**
 * The read-only side of a pair: the period of a frequency, the frequency of a
 * period, as `{ value, unit }` in whatever unit reads best (not limited to the
 * units the control offers: 11.6 µHz is the frequency of a day).
 */
export function pairTwin(pair) {
    return pair.mode === 'period' ? hzAsAmount(pairHz(pair)) : secondsAsAmount(pairSeconds(pair));
}

// ─── In a formula ───────────────────────────────────────────────────────────

// A length of time as a formula writes it: seconds, as a readable product of
// its unit — 30*60, 24*3600, 7*24*3600 — so the formula reads like the field.
const TIME_FACTORS = { min: '60', h: '3600', day: '24*3600', week: '7*24*3600', year: '365*24*3600' };

export function timeProduct(amount) {
    const factor = TIME_FACTORS[amount.unit];
    if (!factor) return formulaNumber(amount.value * TIME_UNITS[amount.unit]);
    return amount.value === 1 ? factor : `${formulaNumber(amount.value)}*${factor}`;
}

const isProduct = text => /[*/]/.test(text);

/**
 * How many periods have gone by at time `t`, as a formula: `50*t` for a
 * frequency, `t/(24*3600)` for a period.
 */
export function cyclesExpression(pair, t = 't') {
    if (pair.mode === 'period') {
        const period = timeProduct(pair);
        return `${t}/${isProduct(period) ? `(${period})` : period}`;
    }
    return `${formulaNumber(pair.value * FREQUENCY_UNITS[pair.unit])}*${t}`;
}

/** `t - 6*3600`, the time since an instant given as a length of time. */
export function sinceExpression(amount, t = 't') {
    if (!(amountSeconds(amount) > 0)) return t;
    const product = timeProduct(amount);
    return `${t} - ${product}`;
}

// Round sampling periods a person would type: 1, 2, 5, 10, 15, 20, 30 of a
// unit (and 3, 6, 12 hours), up to the next unit.
const ROUND_STEPS = [1, 2, 3, 5, 6, 10, 12, 15, 20, 30, 50, 100, 200, 500];

/**
 * The shortest round sampling period, in the units of this kind of axis, at
 * which `duration` seconds of `signals` signals hold at most `maxValues`
 * values — what the page offers when a dataset is past its limit.
 * @returns {{ value: number, unit: string, seconds: number }|null}
 */
export function fittingStep(kind, duration, signals, maxValues) {
    const needed = (duration * Math.max(1, signals)) / maxValues;
    const units = rhythmFor(kind).period;
    let best = null;
    units.forEach((unit, index) => {
        const next = units[index + 1] ? TIME_UNITS[units[index + 1]] : Infinity;
        for (const value of ROUND_STEPS) {
            const seconds = value * TIME_UNITS[unit];
            if (seconds >= next || seconds >= duration) break;
            // As the page counts them: round(duration / step) points.
            if (Math.round(duration / seconds) * Math.max(1, signals) > maxValues || seconds < needed * 0.999) continue;
            if (!best || seconds < best.seconds) best = { value, unit, seconds };
            break;
        }
    });
    return best;
}
