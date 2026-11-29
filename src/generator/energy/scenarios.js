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

import { solarSite } from './solar.js';
import { windSite } from './wind.js';

// The axis a scenario opens with, and the ones a teacher reaches for.
export const SCENARIO_AXIS = { kind: 'calendar', start: Date.UTC(2025, 0, 1), sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 1, unit: 'year' } };
export const SCENARIO_AXES = [
    { label: 'createDataAxisWeek1Min', sampling: { mode: 'period', value: 1, unit: 'min' }, duration: { value: 1, unit: 'week' } },
    { label: 'createDataAxisYear10Min', sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 1, unit: 'year' } },
    { label: 'createDataAxisFiveYears1H', sampling: { mode: 'period', value: 1, unit: 'h' }, duration: { value: 5, unit: 'year' } },
];

// Cities that spread the latitudes, each with a cloudiness that suits it.
const CITIES = [
    { label: 'createDataCityPapeete', values: { latitude: -17.5, cloudiness: 35 } },
    { label: 'createDataCitySingapore', values: { latitude: 1.5, cloudiness: 65 } },
    { label: 'createDataCityCapeTown', values: { latitude: -34, cloudiness: 25 } },
    { label: 'createDataCityBuenosAires', values: { latitude: -34.5, cloudiness: 40 } },
    { label: 'createDataCityMontreal', values: { latitude: 45.5, cloudiness: 50 } },
    { label: 'createDataCityParis', values: { latitude: 49, cloudiness: 60 } },
    { label: 'createDataCityStockholm', values: { latitude: 59.5, cloudiness: 60 } },
];

export const SCENARIOS = [
    {
        id: 'solar',
        label: 'createDataCardSolar',
        signals: [
            { key: 'GHI', name: 'GHI', unit: 'W/m²', label: 'createDataSignalGhi' },
            { key: 'T_air', name: 'T_air', unit: '°C', label: 'createDataSignalTair' },
            { key: 'P_pv', name: 'P_pv', unit: 'kW', label: 'createDataSignalPpv' },
        ],
        // What the first plot shows.
        plot: ['GHI', 'P_pv'],
        params: [
            { id: 'latitude', label: 'createDataLatitude', unit: '°', min: -66, max: 66, step: 0.5, default: 49, aid: 'latitude' },
            { id: 'cloudiness', label: 'createDataCloudiness', unit: '%', min: 0, max: 100, step: 5, default: 50 },
            { id: 'peakPower', label: 'createDataPeakPower', unit: 'kW', min: 0.5, max: 1000, scale: 'log', default: 5 },
            { id: 'inverter', label: 'createDataInverter', unit: '%', min: 50, max: 150, step: 5, default: 90, more: true },
            { id: 'losses', label: 'createDataLosses', unit: '%', min: 0, max: 30, step: 1, default: 14, more: true },
            { id: 'gamma', label: 'createDataGamma', unit: '%/K', min: -0.6, max: 0, step: 0.05, default: -0.4, more: true },
            { id: 'noct', label: 'createDataNoct', unit: '°C', min: 35, max: 60, step: 1, default: 45, more: true },
        ],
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
        generate(values, startMs, t, seed) {
            return solarSite({
                latitude: values.latitude,
                cloudiness: values.cloudiness / 100,
                peakPower: values.peakPower,
                inverter: values.inverter / 100,
                losses: values.losses,
                gamma: values.gamma,
                noct: values.noct,
            }, startMs, t, seed);
        },
    },
    {
        id: 'wind',
        label: 'createDataCardWind',
        signals: [
            { key: 'wind', name: 'wind', unit: 'm/s', label: 'createDataSignalWind' },
            { key: 'P_wind', name: 'P_wind', unit: 'kW', label: 'createDataSignalPwind' },
        ],
        plot: ['wind', 'P_wind'],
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

/** A scenario's values with every one present, a number in its range. */
export function scenarioValues(item, values = {}) {
    const out = {};
    for (const param of item?.params || []) {
        const given = values?.[param.id];
        if (param.type === 'choice') {
            out[param.id] = param.choices.some(choice => choice.value === given) ? given : param.default;
        } else {
            const v = Number(given);
            out[param.id] = given !== undefined && given !== null && Number.isFinite(v) ? Math.min(param.max, Math.max(param.min, v)) : param.default;
        }
    }
    return out;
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
export function generateScenario(block, axis, t) {
    const item = scenario(block?.id);
    if (!item) throw new Error(`Unknown scenario "${block?.id}".`);
    const seed = Number.isInteger(block.seed) ? block.seed : 0;
    return item.generate(scenarioValues(item, block.values), scenarioStart(axis), t, seed);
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
