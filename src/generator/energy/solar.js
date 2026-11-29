// A solar site: irradiance, air temperature and the power of a PV array.
//
// SYNTHETIC DATA, FOR LEARNING THE ANALYSES — not for sizing an installation.
// The models are the simple standard ones, each with its reference; what they
// are for is a year of data that looks like the real thing: a daily bell, long
// summer days and short winter ones at the right latitude, clear days and
// broken ones, a temperature that lags the sun, a PV power that follows the
// irradiance and loses a little when the cells are hot.
//
// Time is LOCAL SOLAR TIME: the sun is highest at 12:00 every day. There is no
// longitude, no time zone and no equation of time. The calendar axis holds
// epoch milliseconds, and its UTC reading is that local solar time.
//
//   Sun      declination        δ = 23.45°·sin(2π·(284 + n)/365)      Cooper (1969)
//            hour angle         ω = 15°·(hour − 12)
//            zenith angle       cos z = sin φ·sin δ + cos φ·cos δ·cos ω
//   Clear    GHI_cs = 1098·cos z·exp(−0.057 / cos z)  W/m², 0 below the horizon
//            Haurwitz (1945), as evaluated by Reno, Hansen & Stein (2012)
//   Clouds   GHI = kt·GHI_cs, the clear-sky index kt from a day type (clear,
//            partly cloudy, overcast: a Markov chain over the days) and a
//            variation within the day with memory (src/generator/energy/field.js)
//   Air      T = mean(φ) + annual cycle + daily cycle (peak 2.5 h after noon)
//            + weather over days, a little warmer on clear days — the means
//            and swings simple functions of the latitude (below), close to
//            the climate normals of sea-level cities
//   Cells    T_cell = T_air + (NOCT − 20)/800·GHI                    Ross (1976)
//   PV       P = P_peak·GHI/1000·(1 + γ·(T_cell − 25))·(1 − losses), γ = −0.4 %/K,
//            clipped at the inverter's rating     (Evans 1981; Skoplaki & Palyvos 2009)
//
// The panel is horizontal (it sees GHI): no tilt, no tracking.
//
// A sample depends on the seed and on its instant only (field.js), so the
// dataset is the same computed whole or in parts, and at any sampling step it
// is the same weather.

import { fieldAt, mixedFieldAt, uniformAt } from './field.js';

const RAD = Math.PI / 180;
const DAY = 86400;

/** The day of the year, 1…366, of a day counted from the epoch (UTC). */
export function dayOfYear(epochDay) {
    const date = new Date(epochDay * 86400000);
    return Math.floor((epochDay * 86400000 - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000) + 1;
}

/** The sun's declination on day `n` of the year, in radians (Cooper 1969). */
export function declination(n) {
    return 23.45 * RAD * Math.sin((2 * Math.PI * (284 + n)) / 365);
}

/** cos z at `hour` (local solar time) for a latitude and a declination, in radians. */
export function cosZenith(latitude, delta, hour) {
    return Math.sin(latitude) * Math.sin(delta) + Math.cos(latitude) * Math.cos(delta) * Math.cos(15 * RAD * (hour - 12));
}

/** The hours between sunrise and sunset: (2/15)·acos(−tan φ·tan δ). */
export function dayLength(latitudeDegrees, n) {
    const x = -Math.tan(latitudeDegrees * RAD) * Math.tan(declination(n));
    if (x >= 1) return 0;
    if (x <= -1) return 24;
    return (2 / 15) * Math.acos(x) / RAD;
}

/** The sun's elevation at solar noon, in degrees: 90 − |φ − δ|. */
export function noonElevation(latitudeDegrees, n) {
    return 90 - Math.abs(latitudeDegrees - declination(n) / RAD);
}

/** Clear-sky global horizontal irradiance, W/m² (Haurwitz 1945). */
export function clearSkyGhi(cosZ) {
    return cosZ > 0 ? 1098 * cosZ * Math.exp(-0.057 / cosZ) : 0;
}

// GHI is never more than this many times the clear sky's: the edge of a
// cloud can lift it a little above (cloud enhancement), not without bound.
export const OVER_IRRADIANCE = 1.1;

// The share of clear, partly cloudy and overcast days for a cloudiness c in
// [0, 1], through three climates a teacher can name: sunny (0.2), mixed (0.5),
// cloudy (0.8).
const CLIMATES = [
    [0, [0.86, 0.11, 0.03]],
    [0.2, [0.66, 0.24, 0.10]],
    [0.5, [0.36, 0.36, 0.28]],
    [0.8, [0.14, 0.31, 0.55]],
    [1, [0.04, 0.22, 0.74]],
];
// A day is the type of the day before with this probability, and is otherwise
// drawn afresh: weather comes in spells.
const DAY_PERSISTENCE = 0.6;

export function dayTypeShares(cloudiness) {
    const c = Math.min(1, Math.max(0, Number(cloudiness) || 0));
    for (let i = 1; i < CLIMATES.length; i++) {
        if (c <= CLIMATES[i][0]) {
            const [c0, a] = CLIMATES[i - 1];
            const [c1, b] = CLIMATES[i];
            const u = (c - c0) / (c1 - c0);
            return a.map((share, k) => share + u * (b[k] - share));
        }
    }
    return CLIMATES[CLIMATES.length - 1][1];
}

// The clear-sky index by day type: [what it is under a cloud, how much the
// sun adds when it is out, how readily it is out, the correlation times (s)
// and weights of its variation].
const DAY_TYPES = [
    // Clear: the sun all day, a little haze.
    { base: 0.93, swing: 0.07, bias: 2.2, width: 0.6, octaves: [[3 * 3600, 1]] },
    // Partly cloudy: in and out of the sun, with fast ramps.
    { base: 0.32, swing: 0.76, bias: 0.15, width: 0.22, octaves: [[5 * 60, 0.75], [40 * 60, 0.65], [3 * 3600, 0.35]] },
    // Overcast: a low, slowly changing sky.
    { base: 0.16, swing: 0.3, bias: -0.6, width: 0.7, octaves: [[20 * 60, 0.45], [2 * 3600, 0.9]] },
];

export const SOLAR_DEFAULTS = {
    latitude: 48.9,
    cloudiness: 0.5,
    peakPower: 5,
    // Under More options.
    inverter: 0.9,       // the inverter's rating, as a share of the peak power
    gamma: -0.4,         // % of power per kelvin of cell temperature above 25 °C
    noct: 45,            // nominal operating cell temperature, °C
    losses: 14,          // % lost in wiring, soiling, the inverter
};

export function solarParams(params = {}) {
    const number = (value, fallback, min, max) => {
        const v = Number(value);
        return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    return {
        latitude: number(params.latitude, SOLAR_DEFAULTS.latitude, -66, 66),
        cloudiness: number(params.cloudiness, SOLAR_DEFAULTS.cloudiness, 0, 1),
        peakPower: number(params.peakPower, SOLAR_DEFAULTS.peakPower, 0, 1e6),
        inverter: number(params.inverter, SOLAR_DEFAULTS.inverter, 0.1, 2),
        gamma: number(params.gamma, SOLAR_DEFAULTS.gamma, -1, 0),
        noct: number(params.noct, SOLAR_DEFAULTS.noct, 20, 80),
        losses: number(params.losses, SOLAR_DEFAULTS.losses, 0, 50),
    };
}

/** The mean air temperature of the year at a latitude, °C: 27 − 0.0055·φ². */
export const meanTemperature = latitude => 27 - 0.0055 * latitude * latitude;
/**
 * Half the difference between the warmest and the coldest month, °C:
 * 0.3 + 11·(1 − exp(−(φ/38)²)) — next to nothing at the equator, about 9 °C
 * at 49°, levelling off towards the poles.
 */
export const annualSwing = latitude => 0.3 + 11 * (1 - Math.exp(-((latitude / 38) ** 2)));
/** How much the weather of the days moves the temperature, °C (one σ): 0.8 + 0.035·|φ|. */
export const weatherSwing = latitude => 0.8 + 0.035 * Math.abs(latitude);

/**
 * The type of each day of a run of days (0 clear, 1 partly cloudy,
 * 2 overcast): a Markov chain from the first day of the dataset.
 */
export function dayTypes(days, cloudiness, seed) {
    const shares = dayTypeShares(cloudiness);
    const draw = (u) => (u < shares[0] ? 0 : (u < shares[0] + shares[1] ? 1 : 2));
    const out = new Uint8Array(days);
    for (let d = 0; d < days; d++) {
        const stay = d > 0 && uniformAt(d, seed, 1) < DAY_PERSISTENCE;
        out[d] = stay ? out[d - 1] : draw(uniformAt(d, seed, 2));
    }
    return out;
}

/**
 * The solar site over the samples `t` (seconds since the start of the
 * dataset, ascending) of an axis starting at `startMs` (epoch ms).
 * @returns {{ GHI: Float64Array, T_air: Float64Array, P_pv: Float64Array }}
 */
export function solarSite(paramsIn, startMs, t, seed) {
    const p = solarParams(paramsIn);
    const n = t.length;
    const latitude = p.latitude * RAD;
    const startSeconds = startMs / 1000;
    const firstDay = Math.floor(startSeconds / DAY);
    // The day types are a chain from the dataset's first day: every day up to
    // the last one asked for, however few samples are.
    const lastDay = n ? Math.floor((startSeconds + t[n - 1]) / DAY) : firstDay;
    const types = dayTypes(lastDay - firstDay + 1, p.cloudiness, seed);
    const south = p.latitude < 0;

    // One variation of the sky per day type, each with its own memory, and
    // the weather of the days for the temperature.
    const sky = DAY_TYPES.map((type, index) => mixedFieldAt(t, type.octaves, seed, 10 + index));
    const weather = fieldAt(t, 3 * DAY, seed, 5);
    const breeze = fieldAt(t, 3 * 3600, seed, 6);

    const GHI = new Float64Array(n);
    const T_air = new Float64Array(n);
    const P_pv = new Float64Array(n);
    const tMean = meanTemperature(p.latitude);
    const tYear = annualSwing(p.latitude);
    const tWeather = weatherSwing(p.latitude);
    const cellRise = (p.noct - 20) / 800;
    const gamma = p.gamma / 100;
    const derate = 1 - p.losses / 100;
    const rating = p.inverter * p.peakPower;

    let day = -1;
    let delta = 0;
    let type = DAY_TYPES[0];
    let typeIndex = 0;
    let seasonal = 0;
    for (let i = 0; i < n; i++) {
        const seconds = startSeconds + t[i];
        const d = Math.floor(seconds / DAY);
        if (d !== day) {
            day = d;
            const nYear = dayOfYear(d);
            delta = declination(nYear);
            typeIndex = types[d - firstDay];
            type = DAY_TYPES[typeIndex];
            // Warmest about a month after the summer solstice: 20 July in the
            // north (day 201), 20 January in the south.
            seasonal = tYear * Math.cos((2 * Math.PI * (nYear - (south ? 20 : 201))) / 365);
        }
        const hour = (seconds - d * DAY) / 3600;
        const cosZ = cosZenith(latitude, delta, hour);
        const clear = clearSkyGhi(cosZ);
        // The sun is out when the sky's variation is above the day's bias.
        const out = 1 / (1 + Math.exp(-(sky[typeIndex][i] + type.bias) / type.width));
        const kt = Math.min(OVER_IRRADIANCE, type.base + type.swing * out);
        const ghi = clear * kt;
        GHI[i] = ghi;

        // A clear day swings more and is a little warmer; an overcast one is flat.
        const clearness = typeIndex === 0 ? 1 : (typeIndex === 1 ? 0.6 : 0.25);
        const daily = (1.5 + 3 * clearness) * Math.cos((2 * Math.PI * (hour - 14.5)) / 24);
        const air = tMean + seasonal + daily + tWeather * weather[i] + 0.5 * breeze[i] + 1.5 * (clearness - 0.6);
        T_air[i] = air;

        const cell = air + cellRise * ghi;
        const power = p.peakPower * (ghi / 1000) * (1 + gamma * (cell - 25)) * derate;
        P_pv[i] = power <= 0 ? 0 : (power > rating ? rating : power);
    }
    return { GHI, T_air, P_pv };
}

/** The clear sky alone over the same samples: what the clouds are measured against. */
export function clearSkySeries(latitudeDegrees, startMs, t) {
    const out = new Float64Array(t.length);
    const latitude = latitudeDegrees * RAD;
    const startSeconds = startMs / 1000;
    let day = -1;
    let delta = 0;
    for (let i = 0; i < t.length; i++) {
        const seconds = startSeconds + t[i];
        const d = Math.floor(seconds / DAY);
        if (d !== day) { day = d; delta = declination(dayOfYear(d)); }
        out[i] = clearSkyGhi(cosZenith(latitude, delta, (seconds - d * DAY) / 3600));
    }
    return out;
}
