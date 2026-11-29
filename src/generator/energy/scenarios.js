// The energy scenarios: named generators that fill a dataset with several
// related signals on a calendar axis.
//
// A scenario is data — its signals with their units, its controls, its
// presets — and one function, `generate(values, startMs, t, seed)`, which
// gives every signal over the samples `t` (seconds since the start of the
// dataset). Unlike a signal card it writes no formula: its signals are data
// of the dataset, computed again from (scenario, values, seed) whenever the
// dataset is built — on the page's worker, on Reload, when a view is
// restored.
//
// No DOM and no translations here: labels are i18n keys.
// `scripts/test-generator-energy.mjs` checks the physics.

import { CITY_CLIMATES, climateRule } from './climate.js';
import { cityDemand } from './city.js';
import { homeLoad } from './home.js';
import { dayTypeShares, defaultTilt, siteTemperature, solarSite } from './solar.js';
import { windSite } from './wind.js';

// The axis a scenario opens with, and the ones a teacher reaches for.
export const SCENARIO_AXIS = { kind: 'calendar', start: Date.UTC(2025, 0, 1), sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 1, unit: 'year' } };
export const SCENARIO_AXES = [
    { label: 'createDataAxisWeek1Min', sampling: { mode: 'period', value: 1, unit: 'min' }, duration: { value: 1, unit: 'week' } },
    { label: 'createDataAxisYear10Min', sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 1, unit: 'year' } },
    { label: 'createDataAxisFiveYears1H', sampling: { mode: 'period', value: 1, unit: 'h' }, duration: { value: 5, unit: 'year' } },
];

// Cities that spread the latitudes, each with a cloudiness that suits it and
// its climate (typical normals, rounded: climate.js).
export const CITIES = [
    { id: 'papeete', label: 'createDataCityPapeete', values: { latitude: -17.5, cloudiness: 35 } },
    { id: 'singapore', label: 'createDataCitySingapore', values: { latitude: 1.5, cloudiness: 65 } },
    { id: 'capeTown', label: 'createDataCityCapeTown', values: { latitude: -34, cloudiness: 25 } },
    { id: 'buenosAires', label: 'createDataCityBuenosAires', values: { latitude: -34.5, cloudiness: 40 } },
    { id: 'montreal', label: 'createDataCityMontreal', values: { latitude: 45.5, cloudiness: 50 } },
    { id: 'paris', label: 'createDataCityParis', values: { latitude: 49, cloudiness: 60 } },
    { id: 'stockholm', label: 'createDataCityStockholm', values: { latitude: 59.5, cloudiness: 60 } },
].map(city => ({ ...city, values: { ...city.values, tilt: defaultTilt(city.values.latitude), ...CITY_CLIMATES[city.id] } }));

// The controls of a climate, under More options: a city sets them, and so
// does the latitude (to its rule) when it is moved by hand.
const CLIMATE_PARAMS = [
    { id: 'tMean', label: 'createDataClimateMean', unit: '°C', min: -15, max: 32, step: 0.5, default: values => climateRule(values.latitude).tMean, more: true },
    { id: 'tSwing', label: 'createDataClimateSwing', unit: 'K', min: 0, max: 25, step: 0.5, default: values => climateRule(values.latitude).tSwing, more: true },
    { id: 'tRange', label: 'createDataClimateRange', unit: 'K', min: 2, max: 18, step: 0.5, default: values => climateRule(values.latitude).tRange, more: true },
];
const PARIS = CITIES.find(city => city.id === 'paris').values;

// The site of a home or of a city: where it is and what its sky is like — its
// own weather, used when no scenario before it in the dataset brings one.
// Under More options, set by the city presets.
const SITE_PARAMS = [
    { id: 'latitude', label: 'createDataLatitude', unit: '°', min: -66, max: 66, step: 0.5, default: 49, more: true, weather: true, resets: ['tMean', 'tSwing', 'tRange'] },
    { id: 'cloudiness', label: 'createDataCloudiness', unit: '%', min: 0, max: 100, step: 5, default: 50, more: true, weather: true },
    ...CLIMATE_PARAMS.map(param => ({ ...param, default: PARIS[param.id], rule: param.default, weather: true })),
];
const SITE_CITIES = CITIES.map(({ id, label, values }) => ({ id, label, values: { latitude: values.latitude, cloudiness: values.cloudiness, tMean: values.tMean, tSwing: values.tSwing, tRange: values.tRange } }));
const siteOf = values => ({ latitude: values.latitude, cloudiness: values.cloudiness / 100, tMean: values.tMean, tSwing: values.tSwing, tRange: values.tRange });
const climateOf = values => ({ tMean: values.tMean, tSwing: values.tSwing, tRange: values.tRange });

// The weather a scenario works with: the one a scenario before it left in
// `shared` — one temperature for the whole dataset — or its own site's, which
// it then leaves there for the next.
function weatherOf(values, startMs, t, seed, shared) {
    if (!shared.T_air) {
        shared.T_air = siteTemperature(siteOf(values), startMs, t, seed);
        shared.climate = climateOf(values);
        shared.latitude = values.latitude;
        shared.dayShares = dayTypeShares(values.cloudiness / 100);
        shared.own = true;
    } else {
        shared.own = false;
    }
    return shared;
}

export const SCENARIOS = [
    {
        id: 'solar',
        label: 'createDataCardSolar',
        signals: [
            { key: 'GHI', name: 'GHI', unit: 'W/m²', label: 'createDataSignalGhi' },
            { key: 'T_air', name: 'T_air', unit: '°C', label: 'createDataSignalTair' },
            { key: 'P_pv', name: 'P_pv', unit: 'kW', label: 'createDataSignalPpv' },
        ],
        // What the first plot shows, on the left axis and on the right.
        plot: () => ({ left: ['GHI'], right: ['P_pv'] }),
        params: [
            { id: 'latitude', label: 'createDataLatitude', unit: '°', min: -66, max: 66, step: 0.5, default: 49, aid: 'latitude', resets: ['tilt', 'tMean', 'tSwing', 'tRange'] },
            { id: 'cloudiness', label: 'createDataCloudiness', unit: '%', min: 0, max: 100, step: 5, default: 50 },
            { id: 'peakPower', label: 'createDataPeakPower', unit: 'kW', min: 0.5, max: 1000, scale: 'log', default: 5 },
            { id: 'tilt', label: 'createDataTilt', unit: '°', min: 0, max: 90, step: 1, default: PARIS.tilt, rule: values => defaultTilt(values.latitude), more: true, aid: 'tilt' },
            { id: 'inverter', label: 'createDataInverter', unit: '%', min: 50, max: 150, step: 5, default: 90, more: true },
            { id: 'losses', label: 'createDataLosses', unit: '%', min: 0, max: 30, step: 1, default: 14, more: true },
            { id: 'gamma', label: 'createDataGamma', unit: '%/K', min: -0.6, max: 0, step: 0.05, default: -0.4, more: true },
            { id: 'noct', label: 'createDataNoct', unit: '°C', min: 35, max: 60, step: 1, default: 45, more: true },
            ...CLIMATE_PARAMS.map(param => ({ ...param, default: PARIS[param.id], rule: param.default })),
        ],
        initial: PARIS,
        presetGroups: [
            { label: 'createDataCities', presets: CITIES },
            {
                label: 'createDataClimates',
                presets: [
                    { label: 'createDataClimateSunny', values: { cloudiness: 20 } },
                    { label: 'createDataClimateMixed', values: { cloudiness: 50 } },
                    { label: 'createDataClimateCloudy', values: { cloudiness: 80 } },
                ],
            },
        ],
        weather: true,
        generate(values, startMs, t, seed, shared = {}) {
            const out = solarSite({
                latitude: values.latitude,
                cloudiness: values.cloudiness / 100,
                peakPower: values.peakPower,
                inverter: values.inverter / 100,
                losses: values.losses,
                gamma: values.gamma,
                noct: values.noct,
                tilt: values.tilt,
                tMean: values.tMean,
                tSwing: values.tSwing,
                tRange: values.tRange,
            }, startMs, t, seed);
            shared.T_air = out.T_air;
            shared.P_pv = out.P_pv;
            shared.climate = climateOf(values);
            shared.latitude = values.latitude;
            shared.dayShares = dayTypeShares(values.cloudiness / 100);
            return out;
        },
    },
    {
        id: 'home',
        label: 'createDataCardHome',
        weather: true,
        zoomDays: 7,
        // Its samples are means over their interval: a coarser step is not
        // the same samples thinned.
        averaged: true,
        signals: [
            { key: 'load', name: 'load', unit: 'kW', label: 'createDataSignalLoad' },
            { key: 'T_air', name: 'T_air', unit: '°C', label: 'createDataSignalTair' },
            { key: 'P_pv', name: 'P_pv', unit: 'kW', label: 'createDataSignalPpv' },
            { key: 'net', name: 'net', unit: 'kW', label: 'createDataSignalNet' },
        ],
        signalsFor(values, context) {
            return ['load', ...(context.weather ? [] : ['T_air']), ...(values.solar === 'on' && !context.solar ? ['P_pv'] : []), ...(values.solar === 'on' ? ['net'] : [])];
        },
        plot(values, context) {
            return { left: ['load', ...(values.solar === 'on' && !context.solar ? ['P_pv'] : [])], right: context.weather ? [] : ['T_air'] };
        },
        params: [
            { id: 'annual', label: 'createDataAnnual', unit: 'kWh', min: 1000, max: 20000, scale: 'log', default: 3500, aid: 'annual' },
            {
                id: 'thermal', label: 'createDataThermal', type: 'choice', default: 'none',
                choices: [{ value: 'none', label: 'createDataThermalNone' }, { value: 'heating', label: 'createDataThermalHeating' }, { value: 'cooling', label: 'createDataThermalCooling' }],
            },
            {
                id: 'solar', label: 'createDataHomeSolar', type: 'choice', default: 'off', changesSignals: true,
                choices: [{ value: 'off', label: 'createDataHomeSolarOff' }, { value: 'on', label: 'createDataHomeSolarOn' }],
            },
            { id: 'pvPower', label: 'createDataPeakPower', unit: 'kW', min: 0.5, max: 20, step: 0.5, default: 3, when: (values, context) => values.solar === 'on' && !context.solar },
            { id: 'thermalShare', label: 'createDataThermalShare', unit: '%', min: 0, max: 80, step: 5, default: 45, more: true },
            { id: 'baseShare', label: 'createDataBaseShare', unit: '%', min: 0, max: 60, step: 5, default: 30, more: true },
            { id: 'eventShare', label: 'createDataEventShare', unit: '%', min: 0, max: 40, step: 5, default: 35, more: true },
            { id: 'heatingBase', label: 'createDataHeatingBase', unit: '°C', min: 10, max: 22, step: 0.5, default: 16, more: true },
            { id: 'coolingBase', label: 'createDataCoolingBase', unit: '°C', min: 18, max: 30, step: 0.5, default: 24, more: true },
            ...SITE_PARAMS,
        ],
        initial: SITE_CITIES.find(city => city.id === 'paris').values,
        presetGroups: [{ label: 'createDataCities', presets: SITE_CITIES, weather: true }],
        generate(values, startMs, t, seed, shared = {}) {
            const solar = values.solar === 'on';
            let own = null;
            if (!shared.T_air && solar) {
                // Its own panels under its own sky: one model for both.
                own = solarSite({ ...siteOf(values), peakPower: values.pvPower }, startMs, t, seed);
                shared.T_air = own.T_air;
                shared.climate = climateOf(values);
                shared.latitude = values.latitude;
                shared.dayShares = dayTypeShares(values.cloudiness / 100);
            }
            const weather = own ? shared : weatherOf(values, startMs, t, seed, shared);
            const load = homeLoad(values, startMs, t, seed, weather.T_air, weather.climate, weather.latitude, weather.dayShares);
            const out = { load, T_air: weather.T_air };
            if (solar) {
                // The panels of the solar site of the dataset, when there is one.
                const panels = own ? own.P_pv : (shared.P_pv || solarSite({ ...siteOf(values), peakPower: values.pvPower }, startMs, t, seed).P_pv);
                out.P_pv = panels;
                // What the home takes from the grid (positive) or gives it (negative).
                out.net = Float64Array.from(load, (value, index) => value - panels[index]);
            }
            return out;
        },
    },
    {
        id: 'city',
        label: 'createDataCardCity',
        weather: true,
        zoomDays: 7,
        signals: [
            { key: 'demand', name: 'demand', unit: values => (values.peak >= 2000 ? 'GW' : 'MW'), label: 'createDataSignalDemand' },
            { key: 'T_air', name: 'T_air', unit: '°C', label: 'createDataSignalTair' },
        ],
        signalsFor(values, context) {
            return ['demand', ...(context.weather ? [] : ['T_air'])];
        },
        plot(values, context) {
            return { left: ['demand'], right: context.weather ? [] : ['T_air'] };
        },
        params: [
            { id: 'peak', label: 'createDataPeakDemand', unit: 'MW', min: 1, max: 100000, scale: 'log', default: 1500, aid: 'peak', changesSignals: true },
            {
                id: 'sensitivity', label: 'createDataSensitivity', type: 'choice', default: 'heating',
                choices: [
                    { value: 'heating', label: 'createDataSensitivityHeating' }, { value: 'cooling', label: 'createDataSensitivityCooling' },
                    { value: 'both', label: 'createDataSensitivityBoth' }, { value: 'mild', label: 'createDataSensitivityMild' },
                ],
            },
            { id: 'growth', label: 'createDataGrowth', unit: '%', min: -2, max: 6, step: 0.1, default: 1 },
            {
                id: 'holidays', label: 'createDataHolidays', type: 'choice', default: 'none', more: true,
                choices: [{ value: 'none', label: 'createDataHolidaysNone' }, { value: 'fixed', label: 'createDataHolidaysFixed' }],
            },
            ...SITE_PARAMS,
        ],
        initial: SITE_CITIES.find(city => city.id === 'paris').values,
        presetGroups: [
            {
                label: 'createDataScale',
                presets: [
                    { label: 'createDataScaleTown', values: { peak: 20 } },
                    { label: 'createDataScaleCity', values: { peak: 1500 } },
                    { label: 'createDataScaleCountry', values: { peak: 60000 } },
                ],
            },
            { label: 'createDataCities', presets: SITE_CITIES, weather: true },
        ],
        generate(values, startMs, t, seed, shared = {}) {
            const weather = weatherOf(values, startMs, t, seed, shared);
            const gigawatts = values.peak >= 2000;
            const demand = cityDemand({ ...values, peak: gigawatts ? values.peak / 1000 : values.peak }, startMs, t, seed, weather.T_air, weather.climate, weather.latitude);
            return { demand, T_air: weather.T_air };
        },
    },
    {
        id: 'wind',
        label: 'createDataCardWind',
        signals: [
            { key: 'wind', name: 'wind', unit: 'm/s', label: 'createDataSignalWind' },
            { key: 'P_wind', name: 'P_wind', unit: 'kW', label: 'createDataSignalPwind' },
        ],
        plot: () => ({ left: ['wind'], right: ['P_wind'] }),
        params: [
            { id: 'meanSpeed', label: 'createDataMeanSpeed', unit: 'm/s', min: 3, max: 12, step: 0.1, default: 7 },
            { id: 'ratedPower', label: 'createDataRatedPower', unit: 'kW', min: 10, max: 10000, scale: 'log', default: 2000 },
            { id: 'shape', label: 'createDataWeibullShape', unit: 'k', min: 1.2, max: 3.5, step: 0.1, default: 2, more: true },
            { id: 'cutIn', label: 'createDataCutIn', unit: 'm/s', min: 1, max: 6, step: 0.5, default: 3, more: true },
            { id: 'ratedSpeed', label: 'createDataRatedSpeed', unit: 'm/s', min: 8, max: 18, step: 0.5, default: 12, more: true },
            { id: 'cutOut', label: 'createDataCutOut', unit: 'm/s', min: 18, max: 35, step: 1, default: 25, more: true },
            {
                id: 'hemisphere', label: 'createDataHemisphere', type: 'choice', default: 'north', more: true,
                choices: [{ value: 'north', label: 'createDataHemisphereNorth' }, { value: 'south', label: 'createDataHemisphereSouth' }],
            },
        ],
        presetGroups: [
            {
                label: 'createDataWindSites',
                presets: [
                    { label: 'createDataWindInland', values: { meanSpeed: 5.5 } },
                    { label: 'createDataWindCoast', values: { meanSpeed: 7.5 } },
                    { label: 'createDataWindOffshore', values: { meanSpeed: 9.5, ratedPower: 8000 } },
                ],
            },
        ],
        generate(values, startMs, t, seed) {
            return windSite({
                meanSpeed: values.meanSpeed,
                ratedPower: values.ratedPower,
                shape: values.shape,
                cutIn: values.cutIn,
                ratedSpeed: values.ratedSpeed,
                cutOut: values.cutOut,
                south: values.hemisphere === 'south',
            }, startMs, t, seed);
        },
    },
];

export function scenario(id) {
    return SCENARIOS.find(item => item.id === id) || null;
}

// The order of the scenarios in a dataset: the solar site first — its weather
// and its panels are the ones the home and the city read — then the home, the
// city, the wind.
export const SCENARIO_ORDER = ['solar', 'home', 'city', 'wind'];

/**
 * What the scenarios before `index` bring to it: a weather (one temperature
 * for the whole dataset), a solar site's panels.
 */
export function scenarioContext(blocks, index) {
    const before = blocks.slice(0, index).map(block => scenario(block.id));
    const provider = before.find(item => item?.weather);
    return { weather: !!provider, provider: provider?.id || null, solar: before.some(item => item?.id === 'solar') };
}

/**
 * The signals block `index` gives in this dataset, each `{ key, name, unit,
 * label }`: all of its own, less the temperature (and the panels) a scenario
 * before it already gives.
 */
export function blockSignals(blocks, index) {
    const block = blocks[index];
    const item = scenario(block?.id);
    if (!item) return [];
    const values = scenarioValues(item, block.values);
    const keys = item.signalsFor ? item.signalsFor(values, scenarioContext(blocks, index)) : item.signals.map(signal => signal.key);
    return keys.map((key) => {
        const signal = item.signals.find(candidate => candidate.key === key);
        return { ...signal, name: block.names?.[key] || signal.name, unit: typeof signal.unit === 'function' ? signal.unit(values) : signal.unit };
    });
}

/** The signals the first plot of a dataset shows: `{ left, right }`, names. */
export function firstPlot(blocks) {
    const item = scenario(blocks[0]?.id);
    if (!item) return { left: [], right: [] };
    const shown = item.plot(scenarioValues(item, blocks[0].values), scenarioContext(blocks, 0));
    const name = key => blocks[0].names?.[key] || item.signals.find(signal => signal.key === key).name;
    return { left: shown.left.map(name), right: shown.right.map(name) };
}

/**
 * A scenario's values with every one present, a number in its range. A value
 * that is missing takes its default, or its rule from the values before it
 * (the tilt and the climate follow the latitude). `item.initial` is what a new
 * scenario opens with: a city.
 */
export function scenarioValues(item, values = {}) {
    const out = {};
    for (const param of item?.params || []) {
        const given = values?.[param.id];
        const fallback = param.rule ? param.rule(out) : param.default;
        if (param.type === 'choice') {
            out[param.id] = param.choices.some(choice => choice.value === given) ? given : fallback;
        } else {
            const v = Number(given);
            out[param.id] = given !== undefined && given !== null && Number.isFinite(v) ? Math.min(param.max, Math.max(param.min, v)) : fallback;
        }
    }
    return out;
}

/**
 * The values after the control `id` was set by hand: the ones that follow it
 * (`resets`: the tilt and the climate follow the latitude) go back to their
 * rule.
 */
export function scenarioValuesAfter(item, values, id, value) {
    const next = { ...values, [id]: value };
    for (const other of item.params.find(param => param.id === id)?.resets || []) delete next[other];
    return scenarioValues(item, next);
}

/** The epoch milliseconds the scenario's first sample is at. */
export function scenarioStart(axis) {
    // Off a calendar axis, t counts from the first of January 2025.
    return axis.kind === 'calendar' ? axis.start : Date.UTC(2025, 0, 1) + (Number(axis.start) || 0) * 1000;
}

/**
 * Every signal of a scenario over the samples `t`.
 * @param {{ id: string, values?: object, seed?: number }} block
 * @returns {Object<string, Float64Array>} by signal key
 */
export function generateScenario(block, axis, t, shared = {}) {
    const item = scenario(block?.id);
    if (!item) throw new Error(`Unknown scenario "${block?.id}".`);
    const seed = Number.isInteger(block.seed) ? block.seed : 0;
    return item.generate(scenarioValues(item, block.values), scenarioStart(axis), t, seed, shared);
}

/**
 * Every scenario of a dataset, in order, each reading what the ones before
 * it left: `out[i][key]`.
 */
export function generateScenarios(blocks, axis, t) {
    const shared = {};
    return (blocks || []).map(block => generateScenario(block, axis, t, shared));
}

/** What a recipe keeps of a scenario: complete, and nothing else. */
export function normalizeScenarioBlock(block) {
    const item = scenario(block?.id);
    if (!item) return null;
    const names = {};
    for (const signal of item.signals) {
        const name = block.names?.[signal.key];
        names[signal.key] = typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : signal.name;
    }
    return { id: item.id, values: scenarioValues(item, block.values), seed: Number.isInteger(block.seed) ? block.seed : 0, names };
}
