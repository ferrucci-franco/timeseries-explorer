// A town, a city or a country: the electrical demand of many consumers.
//
// SYNTHETIC DATA, FOR LEARNING THE ANALYSES — not for planning a network.
//
//   demand = P_ref · growth(t) · [ shape(hour, day) · season(n) · (1 + noise)
//                                  + h·hinge(T_heat − T) + c·hinge(T − T_cool) ]
//
//   shape    the smooth curve of a day, relative to its evening peak: a night
//            trough, a morning ramp, a plateau, an evening peak; Saturdays and
//            Sundays start later and stay lower (and a public holiday is a
//            Sunday)
//   season   a little more in the dark season, whatever the temperature
//   thermal  heating below T_heat, cooling above T_cool, each proportional to
//            the degrees beyond its threshold through a smooth hinge: the V —
//            or the hockey stick — a plot of demand against temperature shows
//            (the degree-day models of load forecasting: Thom 1954; Hippert,
//            Pedreira & Souza 2001; Hong & Fan 2016)
//   growth   (1 + g)^(years since the start): what a Trend analysis finds
//   noise    a few per cent, with memory over hours and over days
//
// The demand is sampled at the instant of each sample: it is smooth, so its
// statistics are the same at 10 min and at 1 h. P_ref is set so that the
// peak of the first year is about the peak asked for, from the climate's
// coldest and hottest design temperatures.

import { mixedFieldAt } from './field.js';
import { weatherSigma } from './climate.js';
import { hinge, weekdayOf } from './home.js';
import { dayOfYear } from './solar.js';

const DAY = 86400;
const YEAR = 365 * DAY;

// How the demand answers the temperature, per kelvin, as a share of P_ref.
export const SENSITIVITIES = {
    heating: { heat: 0.022, cool: 0.003 },
    cooling: { heat: 0.003, cool: 0.028 },
    both: { heat: 0.016, cool: 0.022 },
    mild: { heat: 0.004, cool: 0.004 },
};
export const HEAT_BELOW = 15;
export const COOL_ABOVE = 22;
// Saturday and Sunday against a working day.
export const DAY_LEVEL = [1, 1, 1, 1, 1, 0.93, 0.88];
const SEASON = 0.04;
const NOISE = 0.015;
const NOISE_OCTAVES = [[6 * 3600, 0.6], [2 * DAY, 0.8]];
// The fixed dates the simple holiday rule knows: [month, day].
export const HOLIDAYS = [[1, 1], [5, 1], [12, 25]];

export const CITY_DEFAULTS = {
    peak: 1500,          // MW
    sensitivity: 'heating',
    growth: 1,           // % a year
    holidays: 'none',    // 'none' | 'fixed'
};

export function cityParams(params = {}) {
    const number = (value, fallback, min, max) => {
        const v = Number(value);
        return value !== undefined && value !== null && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    return {
        peak: number(params.peak, CITY_DEFAULTS.peak, 0.001, 1e7),
        sensitivity: SENSITIVITIES[params.sensitivity] ? params.sensitivity : CITY_DEFAULTS.sensitivity,
        growth: number(params.growth, CITY_DEFAULTS.growth, -5, 10),
        holidays: params.holidays === 'fixed' ? 'fixed' : 'none',
    };
}

const logistic = x => 1 / (1 + Math.exp(-x));
const bump = (hour, mu, sigma) => Math.exp(-0.5 * ((hour - mu) / sigma) ** 2);

/**
 * The shape of a day at `hour`, relative to a working day's evening peak:
 * `late` (0 on a working day, 1 at the weekend) moves the morning ramp from
 * 06:30 to 08:30 and takes the morning bump away.
 */
export function dayShape(hour, late = 0) {
    const up = logistic((hour - (6.5 + 2 * late)) / 0.9);
    const down = 1 - logistic((hour - 21.8) / 0.75);
    // The night before midnight joins the night after it.
    const night = 0.6 + 0.04 * Math.cos((2 * Math.PI * (hour - 22)) / 24);
    return night + (0.94 - night) * up * down - 0.05 * up * down * (1 - bump(hour, 9.5, 2.2) * (1 - late))
        + 0.07 * bump(hour, 19.3, 1.4) - 0.03 * bump(hour, 14.5, 1.6);
}

/** Whether a day is one of the fixed public holidays. */
export function isHoliday(epochDay) {
    const date = new Date(epochDay * 86400000);
    return HOLIDAYS.some(([month, day]) => date.getUTCMonth() + 1 === month && date.getUTCDate() === day);
}

/**
 * P_ref for a peak of 1: one over the largest the bracket is expected to be
 * in a year — a winter evening at the coldest design temperature, or a summer
 * afternoon at the hottest.
 */
export function referenceFactor(sensitivity, climate) {
    const s = SENSITIVITIES[sensitivity];
    const spread = weatherSigma(climate);
    const coldEvening = climate.tMean - climate.tSwing - 0.2 * climate.tRange - spread;
    const hotAfternoon = climate.tMean + climate.tSwing + 0.45 * climate.tRange + spread;
    const winter = (1 + SEASON) * dayShape(19.3) + s.heat * hinge(HEAT_BELOW - coldEvening) + s.cool * hinge(coldEvening - COOL_ABOVE);
    const summer = (1 - SEASON) * dayShape(15) + s.cool * hinge(hotAfternoon - COOL_ABOVE) + s.heat * hinge(HEAT_BELOW - hotAfternoon);
    const summerEvening = (1 - SEASON) * dayShape(19.3) + s.cool * hinge(hotAfternoon - 0.25 * climate.tRange - COOL_ABOVE);
    return 1 / Math.max(winter, summer, summerEvening);
}

/**
 * The demand over the samples `t` (seconds since `startMs`), in the unit of
 * `peak`.
 * @param {Float64Array} temperature the air temperature at each sample, °C
 */
export function cityDemand(paramsIn, startMs, t, seed, temperature, climate, latitude) {
    const p = cityParams(paramsIn);
    const n = t.length;
    const demand = new Float64Array(n);
    const s = SENSITIVITIES[p.sensitivity];
    const reference = p.peak * referenceFactor(p.sensitivity, climate);
    const noise = mixedFieldAt(t, NOISE_OCTAVES, seed, 40);
    const startSeconds = startMs / 1000;
    const south = latitude < 0;
    const rate = Math.log(1 + p.growth / 100) / YEAR;
    const kindOf = d => (p.holidays === 'fixed' && isHoliday(d) ? 6 : weekdayOf(d));
    let day = -1;
    let level = 1;
    let late = 0;
    let levelBefore = 1;
    let lateBefore = 0;
    let season = 1;
    for (let i = 0; i < n; i++) {
        const seconds = startSeconds + t[i];
        const d = Math.floor(seconds / DAY);
        if (d !== day) {
            day = d;
            level = DAY_LEVEL[kindOf(d)];
            late = kindOf(d) >= 5 ? 1 : 0;
            levelBefore = DAY_LEVEL[kindOf(d - 1)];
            lateBefore = kindOf(d - 1) >= 5 ? 1 : 0;
            season = 1 + SEASON * Math.cos((2 * Math.PI * (dayOfYear(d) - (south ? 172 : 355))) / 365);
        }
        const hour = (seconds - d * DAY) / 3600;
        const temp = temperature[i];
        // A day takes over from the one before in the small hours, around
        // 03:00, not in a step at midnight.
        let shape = dayShape(hour, late) * level;
        if (hour < 8 && (level !== levelBefore || late !== lateBefore)) {
            const taken = logistic((hour - 3) / 0.6);
            shape = taken * shape + (1 - taken) * dayShape(hour, lateBefore) * levelBefore;
        }
        const bracket = shape * season * (1 + NOISE * 2 * Math.tanh(noise[i] / 2))
            + s.heat * hinge(HEAT_BELOW - temp) + s.cool * hinge(temp - COOL_ABOVE);
        demand[i] = reference * Math.exp(rate * t[i]) * bracket;
    }
    return demand;
}
