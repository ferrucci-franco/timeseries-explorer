// A home: the electrical load of a household, minute by minute.
//
// SYNTHETIC DATA, FOR LEARNING THE ANALYSES — not for sizing an installation.
//
// The load is the sum of five parts, each a few lines:
//
//   base       fridge, standby, ventilation: constant
//   activity   lighting, screens, small cooking: a smooth curve of the hour
//              with a morning and an evening peak on working days and a
//              later, flatter shape at weekends; a little more in the dark
//              season; a little more or less from one day to the next
//   appliances kettle, hob and oven, washing machine, dishwasher, water
//              heater, iron: events of a realistic power and duration — full
//              power while they heat up, a fraction of it afterwards — once
//              or twice a day at the most for the big ones, so that the peak
//              of the hourly means stays at three to six times the mean of
//              the year; placed by a seeded point process whose rate follows
//              the occupancy curve (a Poisson number per day and appliance,
//              each start drawn from the curve)
//   thermal    electric heating below a base temperature, or air conditioning
//              above another, proportional to the degrees beyond it (a
//              smooth hinge: the degree-day model, Thom 1954; ASHRAE)
//   — and, when the home has solar panels, their power and the net exchange.
//
// The shapes are those of bottom-up residential load models (Richardson,
// Thomson, Infield & Clifford 2010; Widén & Wäckelgård 2010), without their
// measured occupancy statistics: orders of magnitude a teacher recognises.
//
// EVERY SAMPLE IS THE MEAN POWER OVER ITS INTERVAL [t, t + step), computed
// from the continuous-time process: the events are integrated over the
// interval, the smooth curve too (it is made of Gaussians: their integral is
// Φ). So a kettle shows as a 2 kW spike at a one-minute step and as a ripple
// at one hour, and the energy of a day is the same at any step.
//
// The annual energy is what is asked for: the parts are shares of it, each
// scaled by its own expected value (the events by their rates, the thermal
// part by the degree-hours of the site's climate).

import { fieldAt, normalCdf, uniformAt } from './field.js';
import { DAY_OFFSET, DAY_SWING, weatherSigma } from './climate.js';
import { dayOfYear } from './solar.js';

const DAY = 86400;

// The occupancy of a day: Gaussian bumps [hour, width in hours, weight].
const OCCUPANCY = {
    weekday: [[7.2, 0.9, 0.3], [12.8, 1.6, 0.12], [19.5, 1.9, 0.58]],
    weekend: [[9.5, 1.4, 0.25], [13.5, 2.2, 0.3], [19.8, 2.1, 0.45]],
};
// How much of the activity is flat over the day rather than in the bumps.
const ACTIVITY_FLOOR = 0.25;
// A working day carries a little less activity than a day at home.
const DAY_WEIGHT = { weekday: 0.96, weekend: 1.1 };

// The appliances: segments of [kW, minutes], events per day on a working day
// and at the weekend (for the reference household), and when they start — the
// occupancy curve, or bumps of their own. `most`: how many times a day at the
// most (nobody runs the dishwasher three times): a larger household runs the
// big appliances on more days, not ten times on the same one.
export const APPLIANCES = [
    { id: 'kettle', segments: [[2, 3]], perDay: [4, 5] },
    // A hob or an oven heats up at full power, then its thermostat cycles.
    { id: 'cooking', segments: [[2, 6], [0.9, 24]], perDay: [0.8, 1.1], most: 2, bumps: [[12.6, 0.7, 0.3], [19.2, 0.9, 0.7]] },
    // A washing machine and a dishwasher heat their water, then turn or wait.
    { id: 'washing', segments: [[2, 12], [0.25, 60]], perDay: [0.45, 0.8], most: 2, bumps: [[9.5, 1.5, 0.6], [15, 2, 0.4]] },
    { id: 'dishwasher', segments: [[1.8, 15], [0.15, 45]], perDay: [0.6, 0.7], most: 1, bumps: [[21.5, 1, 1]] },
    { id: 'waterHeater', segments: [[2, 30]], perDay: [0.5, 0.5], most: 1, bumps: [[3, 1.2, 1]] },
    { id: 'iron', segments: [[1, 20]], perDay: [0.3, 0.4], most: 1, bumps: [[16, 3, 1]] },
];
const applianceEnergy = appliance => appliance.segments.reduce((sum, [kw, minutes]) => sum + (kw * minutes) / 60, 0);
// The number of events a day that is expected of a Poisson number of mean
// `lambda` kept at `most` at the most.
function expectedCount(lambda, most) {
    if (!Number.isFinite(most)) return lambda;
    let p = Math.exp(-lambda);
    let expected = 0;
    let below = 0;
    for (let k = 0; k < most; k++) { expected += k * p; below += p; p *= lambda / (k + 1); }
    return expected + most * (1 - below);
}

/** kWh a day the appliances are expected to take with their rates multiplied by `scale`, over the week. */
export function expectedEventEnergy(scale) {
    return APPLIANCES.reduce((sum, appliance) => {
        const most = appliance.most || Infinity;
        return sum + applianceEnergy(appliance) * (5 * expectedCount(appliance.perDay[0] * scale, most) + 2 * expectedCount(appliance.perDay[1] * scale, most)) / 7;
    }, 0);
}

// A household is at most this many times the reference one in its use of
// appliances: past it, the rest of the energy asked for is activity.
const MAX_EVENT_SCALE = 3;

/** The multiple of the reference rates that gives `energy` kWh a day of appliance events. */
export function eventScaleFor(energy) {
    if (!(energy > 0)) return 0;
    if (expectedEventEnergy(MAX_EVENT_SCALE) <= energy) return MAX_EVENT_SCALE;
    let lo = 0;
    let hi = MAX_EVENT_SCALE;
    for (let i = 0; i < 50; i++) {
        const mid = (lo + hi) / 2;
        if (expectedEventEnergy(mid) < energy) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
}

export const HOME_DEFAULTS = {
    annual: 3500,        // kWh a year
    thermal: 'none',     // 'none' | 'heating' | 'cooling'
    // Under More options.
    thermalShare: 45,    // % of the annual energy that is heating or cooling
    baseShare: 35,       // % of the rest that is base load
    eventShare: 25,      // % of the rest that is appliance events
    heatingBase: 16,     // °C: heating below it
    coolingBase: 24,     // °C: cooling above it
};

export function homeParams(params = {}) {
    const number = (value, fallback, min, max) => {
        const v = Number(value);
        return value !== undefined && value !== null && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    };
    return {
        annual: number(params.annual, HOME_DEFAULTS.annual, 100, 1e6),
        thermal: ['none', 'heating', 'cooling'].includes(params.thermal) ? params.thermal : HOME_DEFAULTS.thermal,
        thermalShare: number(params.thermalShare, HOME_DEFAULTS.thermalShare, 0, 90),
        baseShare: number(params.baseShare, HOME_DEFAULTS.baseShare, 0, 80),
        eventShare: number(params.eventShare, HOME_DEFAULTS.eventShare, 0, 80),
        heatingBase: number(params.heatingBase, HOME_DEFAULTS.heatingBase, 5, 25),
        coolingBase: number(params.coolingBase, HOME_DEFAULTS.coolingBase, 15, 35),
    };
}

/** Monday 0 … Sunday 6, of a day counted from the epoch (a Thursday). */
export const weekdayOf = epochDay => (((epochDay + 3) % 7) + 7) % 7;
export const isWeekend = epochDay => weekdayOf(epochDay) >= 5;

// A smooth hinge: zero well below 0, x well above, in K.
const HINGE_WIDTH = 1.5;
export const hinge = x => (x > 30 ? x : HINGE_WIDTH * Math.log1p(Math.exp(x / HINGE_WIDTH)));

// Gauss–Hermite, five nodes, for a standard normal.
const NODES = [[0, 0.5333333333], [0.9585724646, 0.2220759220], [-0.9585724646, 0.2220759220], [2.0201828705, 0.0112574113], [-2.0201828705, 0.0112574113]];

/**
 * The degree-hours of a year the climate is expected to give beyond `base`
 * (`sign` +1: below it, heating; −1: above it, cooling), in K·h: the hinge of
 * the temperature's deterministic part, averaged over its weather.
 */
export function expectedDegreeHours(climate, south, base, sign, dayShares = [0.36, 0.36, 0.28]) {
    const sigma = weatherSigma(climate);
    let total = 0;
    for (let n = 1; n <= 365; n++) {
        const seasonal = climate.tSwing * Math.cos((2 * Math.PI * (n - (south ? 20 : 201))) / 365);
        for (let hour = 0.5; hour < 24; hour++) {
            const daily = (climate.tRange / 2) * Math.cos((2 * Math.PI * (hour - 14.5)) / 24);
            // The three kinds of day (climate.js): how much they swing, how warm they are.
            for (let type = 0; type < 3; type++) {
                const t = climate.tMean + seasonal + DAY_SWING[type] * daily + DAY_OFFSET[type];
                for (const [z, weight] of NODES) total += dayShares[type] * weight * hinge(sign * (base - (t + sigma * 2 * Math.tanh(z / 2))));
            }
        }
    }
    return total;
}

// Below this many degree-hours a year the climate has too little heating (or
// cooling) to carry its share of the energy: the share shrinks with them, so
// that electric heating in the tropics is next to nothing rather than a huge
// power on the rare cool hour.
export const FULL_THERMAL_DEGREE_HOURS = 20000;

// The mean over [a, b] (hours of the day) of a day's bumps, each a Gaussian
// density per hour, with its copies a day before and after.
function bumpsMean(bumps, a, b) {
    let sum = 0;
    for (const [mu, sigma, weight] of bumps) {
        for (const shift of [-24, 0, 24]) {
            sum += weight * (normalCdf((b - mu - shift) / sigma) - normalCdf((a - mu - shift) / sigma));
        }
    }
    return sum / (b - a);
}

// A Poisson number from one uniform draw.
function poisson(lambda, u) {
    let k = 0;
    let p = Math.exp(-lambda);
    let cumulative = p;
    while (u > cumulative && k < 40) { k++; p *= lambda / k; cumulative += p; }
    return k;
}

/**
 * The appliance events that start on a day: [start, end, kW] in seconds from
 * the start of that day. A function of (seed, day) alone.
 */
export function eventsOfDay(epochDay, scale, seed) {
    const weekend = isWeekend(epochDay);
    const out = [];
    APPLIANCES.forEach((appliance, j) => {
        const bumps = appliance.bumps || OCCUPANCY[weekend ? 'weekend' : 'weekday'];
        const key = epochDay * 8 + j;
        const count = Math.min(appliance.most || Infinity, poisson(appliance.perDay[weekend ? 1 : 0] * scale, uniformAt(key, seed, 31)));
        for (let e = 0; e < count; e++) {
            const at = key * 64 + e;
            // Which bump, then where in it (Box–Muller).
            let pick = uniformAt(at, seed, 32);
            let bump = bumps[bumps.length - 1];
            for (const candidate of bumps) { if (pick < candidate[2]) { bump = candidate; break; } pick -= candidate[2]; }
            const z = Math.sqrt(-2 * Math.log(1 - uniformAt(at, seed, 33))) * Math.cos(2 * Math.PI * uniformAt(at, seed, 34));
            let start = (((bump[0] + bump[1] * z) % 24) + 24) % 24 * 3600;
            for (const [kw, minutes] of appliance.segments) {
                out.push([start, start + minutes * 60, kw]);
                start += minutes * 60;
            }
        }
    });
    return out;
}

/**
 * The load of the home over the samples `t` (seconds since `startMs`, evenly
 * spaced): the mean power over each sample's interval, kW.
 * @param {Float64Array} temperature the air temperature at each sample, °C
 * @param {{ tMean, tSwing, tRange }} climate the climate that temperature is
 *   of: it scales the thermal part to its share of the year
 * @param {number} latitude for the dark season
 */
export function homeLoad(paramsIn, startMs, t, seed, temperature, climate, latitude, dayShares = undefined) {
    const p = homeParams(paramsIn);
    const n = t.length;
    const load = new Float64Array(n);
    if (!n) return load;
    const step = n > 1 ? t[1] - t[0] : 3600;
    const stepHours = step / 3600;
    const startSeconds = startMs / 1000 + t[0];
    const south = latitude < 0;

    const heating = p.thermal === 'heating';
    const thermalBase = heating ? p.heatingBase : p.coolingBase;
    const degreeHours = p.thermal === 'none' ? 0 : expectedDegreeHours(climate, south, thermalBase, heating ? 1 : -1, dayShares);
    const thermalEnergy = p.thermal === 'none' ? 0 : (p.annual * p.thermalShare / 100) * Math.min(1, degreeHours / FULL_THERMAL_DEGREE_HOURS);
    const rest = p.annual - thermalEnergy;
    const baseEnergy = rest * p.baseShare / 100;
    // The appliances take their share as far as a household can use them.
    const eventScale = eventScaleFor(rest * Math.min(p.eventShare, 100 - p.baseShare) / 100 / 365);
    const eventEnergy = expectedEventEnergy(eventScale) * 365;
    const activityEnergy = rest - baseEnergy - eventEnergy;
    const basePower = baseEnergy / 8760;
    const activityPerDay = activityEnergy / 365;
    const thermalGain = degreeHours > 1 ? thermalEnergy / degreeHours : 0;
    const dark = 0.15 * Math.min(1, Math.abs(latitude) / 45);

    // One day at a time: its smooth activity, then its events.
    const firstDay = Math.floor(startSeconds / DAY);
    const lastDay = Math.floor((startSeconds + (n - 1) * step + step) / DAY);
    const dayStarts = Float64Array.from({ length: lastDay - firstDay + 2 }, (_, index) => (firstDay - 1 + index) * DAY);
    const mood = fieldAt(dayStarts, DAY, seed, 30);
    for (let d = firstDay - 1; d <= lastDay; d++) {
        const dayStart = d * DAY - startSeconds;         // seconds from the first sample
        const kind = isWeekend(d) ? 'weekend' : 'weekday';
        if (d >= firstDay) {
            const season = 1 + dark * Math.cos((2 * Math.PI * (dayOfYear(d) - (south ? 172 : 355))) / 365);
            const energy = activityPerDay * DAY_WEIGHT[kind] * season * (1 + 0.12 * Math.tanh(mood[d - firstDay + 1]));
            const from = Math.max(0, Math.ceil(dayStart / step - 1e-9));
            const to = Math.min(n, Math.ceil((dayStart + DAY) / step - 1e-9));
            for (let i = from; i < to; i++) {
                const a = (i * step - dayStart) / 3600;
                const b = Math.min(24, a + stepHours);
                load[i] += basePower + energy * (ACTIVITY_FLOOR / 24 + (1 - ACTIVITY_FLOOR) * bumpsMean(OCCUPANCY[kind], a, b));
            }
        }
        // The events that start on this day, spread over the samples they cover.
        if (eventScale > 0) {
            for (const [start, end, kw] of eventsOfDay(d, eventScale, seed)) {
                const s = dayStart + start;
                const e = dayStart + end;
                const first = Math.max(0, Math.floor(s / step));
                const last = Math.min(n - 1, Math.floor((e - 1e-9) / step));
                for (let i = first; i <= last; i++) {
                    const overlap = Math.min(e, (i + 1) * step) - Math.max(s, i * step);
                    if (overlap > 0) load[i] += (kw * overlap) / step;
                }
            }
        }
    }
    if (thermalGain > 0) {
        const sign = heating ? 1 : -1;
        for (let i = 0; i < n; i++) load[i] += thermalGain * hinge(sign * (thermalBase - temperature[i]));
    }
    return load;
}
