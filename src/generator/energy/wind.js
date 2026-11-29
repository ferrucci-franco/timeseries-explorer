// A wind site: the wind speed at hub height and the power of a turbine.
//
// SYNTHETIC DATA, FOR LEARNING THE ANALYSES — not for sizing an installation.
//
//   Wind     A standard normal process z(t) with memory at several scales —
//            turbulence of minutes, gusts of tens of minutes, the passing of
//            hours, the weather of days (src/generator/energy/field.js) —
//            mapped through its own distribution onto a Weibull:
//                v = c·(−ln(1 − Φ(z)))^(1/k)
//            so the histogram of v is Weibull(k, c) exactly, AND consecutive
//            samples are correlated. Weibull is the distribution wind speeds
//            are fitted with (Justus et al. 1978; Seguro & Lambert 2000); k = 2
//            is the Rayleigh case. The scale c follows the mean speed:
//            mean = c·Γ(1 + 1/k), with a mild daily cycle (windier in the
//            afternoon) and a seasonal one (windier in winter).
//   Turbine  P = 0                                   below the cut-in speed
//              = P_rated·(v³ − v_in³)/(v_r³ − v_in³)  from cut-in to rated
//              = P_rated                             from rated to cut-out
//              = 0                                   above the cut-out speed
//            The cubic power curve of the textbooks (Manwell, McGowan & Rogers,
//            Wind Energy Explained, 2009; Carrillo et al. 2013): the curve a
//            student recovers with a 2D plot of P against v and a curve fit.
//
// A sample depends on the seed and on its instant only, so the dataset is the
// same computed whole or in parts, and at any sampling step it is the same
// wind: its statistics do not depend on the step.

import { gamma, mixedFieldAt, normalCdf } from './field.js';
import { dayOfYear } from './solar.js';

const DAY = 86400;

// The memory of the wind: [correlation time in seconds, weight].
export const WIND_OCTAVES = [
    [4 * DAY, 0.62],
    [DAY, 0.5],
    [3 * 3600, 0.45],
    [20 * 60, 0.3],
    [2 * 60, 0.22],
];
// How much the scale swings over the day and over the year.
export const WIND_DAILY = 0.1;
export const WIND_SEASONAL = 0.12;

export const WIND_DEFAULTS = {
    meanSpeed: 7,
    ratedPower: 2000,
    // Under More options.
    shape: 2,
    cutIn: 3,
    ratedSpeed: 12,
    cutOut: 25,
    south: false,
};

export function windParams(params = {}) {
    const number = (value, fallback, min, max) => {
        const v = Number(value);
        return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    const cutIn = number(params.cutIn, WIND_DEFAULTS.cutIn, 0, 20);
    const ratedSpeed = Math.max(cutIn + 0.5, number(params.ratedSpeed, WIND_DEFAULTS.ratedSpeed, 1, 40));
    return {
        meanSpeed: number(params.meanSpeed, WIND_DEFAULTS.meanSpeed, 0.5, 30),
        ratedPower: number(params.ratedPower, WIND_DEFAULTS.ratedPower, 0, 1e7),
        shape: number(params.shape, WIND_DEFAULTS.shape, 1, 4),
        cutIn,
        ratedSpeed,
        cutOut: Math.max(ratedSpeed + 0.5, number(params.cutOut, WIND_DEFAULTS.cutOut, 2, 60)),
        south: !!params.south,
    };
}

/** The power of the turbine at a wind speed: the cubic power curve. */
export function turbinePower(v, p) {
    if (!(v >= p.cutIn) || v >= p.cutOut) return 0;
    if (v >= p.ratedSpeed) return p.ratedPower;
    return p.ratedPower * (v * v * v - p.cutIn ** 3) / (p.ratedSpeed ** 3 - p.cutIn ** 3);
}

/** The Weibull scale whose mean is `mean` for a shape `k`. */
export const weibullScale = (mean, k) => mean / gamma(1 + 1 / k);

/**
 * The wind site over the samples `t` (seconds since the start of the
 * dataset, ascending) of an axis starting at `startMs` (epoch ms).
 * @returns {{ wind: Float64Array, P_wind: Float64Array }}
 */
export function windSite(paramsIn, startMs, t, seed) {
    const p = windParams(paramsIn);
    const n = t.length;
    const z = mixedFieldAt(t, WIND_OCTAVES, seed, 1);
    const wind = new Float64Array(n);
    const P_wind = new Float64Array(n);
    const scale = weibullScale(p.meanSpeed, p.shape);
    const inverse = 1 / p.shape;
    const startSeconds = startMs / 1000;
    let day = -1;
    let seasonal = 0;
    for (let i = 0; i < n; i++) {
        const seconds = startSeconds + t[i];
        const d = Math.floor(seconds / DAY);
        if (d !== day) {
            day = d;
            // Windiest in mid-January in the north, mid-July in the south.
            seasonal = WIND_SEASONAL * Math.cos((2 * Math.PI * (dayOfYear(d) - (p.south ? 197 : 15))) / 365);
        }
        const hour = (seconds - d * DAY) / 3600;
        const c = scale * (1 + seasonal + WIND_DAILY * Math.cos((2 * Math.PI * (hour - 15)) / 24));
        // 1 − Φ(z) never reaches 0: the fastest wind is finite.
        const survival = Math.max(1e-12, 1 - normalCdf(z[i]));
        const v = c * (-Math.log(survival)) ** inverse;
        wind[i] = v;
        P_wind[i] = turbinePower(v, p);
    }
    return { wind, P_wind };
}
