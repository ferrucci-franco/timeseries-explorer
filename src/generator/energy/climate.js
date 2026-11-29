// The air temperature of a site: what the solar site, the home and the city
// share, so a dataset holding several of them has one weather.
//
// SYNTHETIC DATA, FOR LEARNING THE ANALYSES.
//
// A climate is three numbers, the ones a table of climate normals gives:
//
//   mean     the mean temperature of the year, °C
//   swing    half the difference between the mean of the warmest month and
//            the mean of the coldest, K
//   range    the mean daily range (mean daily maximum − mean daily minimum), K
//
//   T = mean + swing·cos(2π(n − n_warm)/365)                    the seasons
//         + (range/2)·a(day)·cos(2π(hour − 14.5)/24)            the day
//         + weather of the days + a breeze of hours             bounded
//         + 0.5 K on a clear day, − 0.5 K under an overcast
//
// The warmest day n_warm is a month after the summer solstice (20 July in the
// north, 20 January in the south). a(day) is 1.15 on a clear day, 1 on a
// partly cloudy one, 0.7 under an overcast: clear days swing more (a day takes
// over from the one before around 04:00, smoothly, not at midnight). The
// weather is a field of three days (src/generator/energy/field.js) of
// standard deviation 0.5 + 0.2·swing K — a steadier temperature where the
// seasons are flat — passed through 2·tanh(z/2), so it never moves the
// temperature by more than twice that: the extremes stay plausible however
// long the dataset.
//
// The cities of the page carry their climate (CITY_CLIMATES): typical
// climatological normals, rounded — orders of magnitude, not a reference. A
// latitude with no city falls back on a rule halfway between a maritime and a
// continental curve (climateRule).

import { fieldAt } from './field.js';
import { dayOfYear } from './solar.js';

const DAY = 86400;

// Typical climatological normals, rounded: annual mean (°C), half the gap
// between the warmest and coldest month means (K), mean daily range (K).
export const CITY_CLIMATES = {
    papeete: { tMean: 26.5, tSwing: 1.5, tRange: 6 },
    singapore: { tMean: 27.5, tSwing: 1, tRange: 6.5 },
    capeTown: { tMean: 17, tSwing: 4.5, tRange: 9 },
    buenosAires: { tMean: 18, tSwing: 7, tRange: 9.5 },
    montreal: { tMean: 7, tSwing: 15.5, tRange: 9 },
    paris: { tMean: 12, tSwing: 7.5, tRange: 8 },
    stockholm: { tMean: 7.5, tSwing: 10.5, tRange: 7 },
};

const half = value => Math.round(value * 2) / 2;

/**
 * The climate of a latitude with no city: the mean falls with the square of
 * the latitude (27.5 − 0.0058·φ² °C); the swing of the seasons is halfway
 * between a maritime curve, 0.6 + 7·g, and a continental one, 1 + 19·g, with
 * g = 1 − exp(−(φ/42)²); the daily range is 8 K. Rounded to half a degree.
 */
export function climateRule(latitude) {
    const g = 1 - Math.exp(-((latitude / 42) ** 2));
    return {
        tMean: half(27.5 - 0.0058 * latitude * latitude),
        tSwing: half(((0.6 + 7 * g) + (1 + 19 * g)) / 2),
        tRange: 8,
    };
}

/** A climate with every number present and in range; what is missing follows the latitude. */
export function climateParams(params = {}, latitude = 0) {
    const rule = climateRule(latitude);
    const number = (value, fallback, min, max) => {
        const v = Number(value);
        return value !== undefined && value !== null && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    return {
        tMean: number(params.tMean, rule.tMean, -15, 32),
        tSwing: number(params.tSwing, rule.tSwing, 0, 25),
        tRange: number(params.tRange, rule.tRange, 2, 18),
    };
}

// How much the temperature swings over a day of each type (clear, partly
// cloudy, overcast), and how much warmer the day is.
export const DAY_SWING = [1.15, 1, 0.7];
export const DAY_OFFSET = [0.5, 0, -0.5];
/** The standard deviation of the weather of the days, K. */
export const weatherSigma = climate => 0.5 + 0.2 * climate.tSwing;
/** The most the weather and the breeze together move the temperature, K. */
export const weatherBound = climate => 2 * weatherSigma(climate) + 0.5;

/**
 * The air temperature over the samples `t` (seconds since `startMs`).
 * @param {{ tMean, tSwing, tRange }} climate
 * @param {boolean} south the southern hemisphere: the seasons the other way
 * @param {Uint8Array|null} types the type of each day from the first day of
 *   the dataset (0 clear, 1 partly cloudy, 2 overcast), or null for partly
 *   cloudy days throughout
 */
export function airTemperature(climate, south, startMs, t, seed, types = null) {
    const n = t.length;
    const out = new Float64Array(n);
    const weather = fieldAt(t, 3 * DAY, seed, 5);
    const breeze = fieldAt(t, 3 * 3600, seed, 6);
    const sigma = weatherSigma(climate);
    const startSeconds = startMs / 1000;
    const firstDay = Math.floor(startSeconds / DAY);
    const halfRange = climate.tRange / 2;
    let day = -1;
    let seasonal = 0;
    let swingToday = 1;
    let offsetToday = 0;
    let swingBefore = 1;
    let offsetBefore = 0;
    for (let i = 0; i < n; i++) {
        const seconds = startSeconds + t[i];
        const d = Math.floor(seconds / DAY);
        if (d !== day) {
            day = d;
            seasonal = climate.tSwing * Math.cos((2 * Math.PI * (dayOfYear(d) - (south ? 20 : 201))) / 365);
            const type = types ? types[d - firstDay] : 1;
            const before = types && d > firstDay ? types[d - firstDay - 1] : type;
            swingToday = DAY_SWING[type];
            offsetToday = DAY_OFFSET[type];
            swingBefore = DAY_SWING[before];
            offsetBefore = DAY_OFFSET[before];
        }
        const hour = (seconds - d * DAY) / 3600;
        // A day takes over from the one before through the small hours,
        // around 04:00, not in a step at midnight.
        let swing = swingToday;
        let offset = offsetToday;
        if (hour < 9 && (swingToday !== swingBefore)) {
            const taken = 1 / (1 + Math.exp(-(hour - 4) / 0.8));
            swing = taken * swingToday + (1 - taken) * swingBefore;
            offset = taken * offsetToday + (1 - taken) * offsetBefore;
        }
        out[i] = climate.tMean + seasonal + halfRange * swing * Math.cos((2 * Math.PI * (hour - 14.5)) / 24)
            + sigma * 2 * Math.tanh(weather[i] / 2) + 0.5 * Math.tanh(breeze[i] / 2) + offset;
    }
    return out;
}
