// The energy scenarios: the physics of the solar site and of the wind site.
//
//   node scripts/test-generator-energy.mjs        (--report prints the numbers
//                                                  docs/data-generator.md quotes)
//
// The data is synthetic, for learning the analyses; what is checked is that it
// is physically sane and statistically what it says it is:
//
//   · the sun: day length and noon elevation against their closed forms at the
//     solstices and equinoxes, for seven latitudes; the clear sky zero at
//     night, exactly, and its annual irradiation against a fine quadrature of
//     the model itself;
//   · the clouds: GHI between zero and the stated bound of the clear sky; the
//     mean clear-sky index of each climate; the day types' shares and spells;
//   · the temperature: means, annual and daily swings as designed, plausible
//     extremes, warmer on clear days;
//   · the PV array: never above the inverter's rating, zero at night, lower
//     per W/m² when hot, the energy per kWp per year in a plausible band;
//   · the wind: a Weibull fit of the speeds recovers the mean and the shape;
//     the autocorrelation at a given lag in time is the same at 1 min, 10 min
//     and 1 h; the power curve; the capacity factor in a plausible band;
//   · the weather field: standard normal at every instant, correlated as
//     designed, and position-based: whole = in parts = every k-th sample of a
//     finer step, to the bit; the same seed the same doubles, another seed
//     another year;
//   · no dependence on the machine's time zone (run with TZ=Pacific/Tahiti).
import assert from 'node:assert/strict';
import { fieldAt, gamma, mixedFieldAt, normalCdf, uniformAt } from '../src/generator/energy/field.js';
import {
    OVER_IRRADIANCE, annualSwing, clearSkyGhi, clearSkySeries, cosZenith, dayLength, dayOfYear, dayTypeShares, dayTypes,
    declination, meanTemperature, noonElevation, solarSite,
} from '../src/generator/energy/solar.js';
import { WIND_OCTAVES, turbinePower, weibullScale, windParams, windSite } from '../src/generator/energy/wind.js';
import { SCENARIOS, SCENARIO_AXES, generateScenario, normalizeScenarioBlock, scenario, scenarioValues } from '../src/generator/energy/scenarios.js';
import { generateSignals } from '../src/generator/generate.js';
import { amountSeconds, pairSeconds } from '../src/generator/rhythm.js';
import translations from '../src/i18n/translations.js';

const REPORT = process.argv.includes('--report');
let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const near = (actual, expected, tolerance, message) => {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}, expected ${expected} ± ${tolerance}`);
    checks++;
};
const bitwise = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: sample ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
    checks++;
};
const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };
const mean = a => sum(a) / a.length;
const sd = (a) => { const m = mean(a); let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2; return Math.sqrt(s / a.length); };
const corr = (a, b, lag = 0) => {
    const n = a.length - lag;
    let ma = 0; let mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i + lag]; }
    ma /= n; mb /= n;
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < n; i++) { ab += (a[i] - ma) * (b[i + lag] - mb); aa += (a[i] - ma) ** 2; bb += (b[i + lag] - mb) ** 2; }
    return ab / Math.sqrt(aa * bb);
};
const samples = (durationSeconds, step) => Float64Array.from({ length: Math.round(durationSeconds / step) }, (_, i) => i * step);
const DAY = 86400;
const YEAR = 365 * DAY;
const START = Date.UTC(2025, 0, 1);
const CITIES = [['Papeete', -17.5, 35], ['Singapore', 1.5, 65], ['Cape Town', -34, 25], ['Buenos Aires', -34.5, 40], ['Montréal', 45.5, 50], ['Paris', 49, 60], ['Stockholm', 59.5, 60]];
const report = [];

// ── The sun ─────────────────────────────────────────────────────────────────
{
    // Day 172 is the June solstice, 355 the December one, 81 and 264 the equinoxes (Cooper).
    near(declination(172) * 180 / Math.PI, 23.45, 0.01, 'the declination at the June solstice');
    near(declination(355) * 180 / Math.PI, -23.45, 0.01, 'the declination at the December solstice');
    near(declination(81) * 180 / Math.PI, 0, 0.01, 'the declination at the March equinox');
    near(declination(264) * 180 / Math.PI, -0.2, 0.25, 'the declination at the September equinox');
    ok(dayOfYear(Math.floor(Date.UTC(2025, 0, 1) / 86400000)) === 1 && dayOfYear(Math.floor(Date.UTC(2025, 11, 31) / 86400000)) === 365
        && dayOfYear(Math.floor(Date.UTC(2024, 11, 31) / 86400000)) === 366 && dayOfYear(Math.floor(Date.UTC(2025, 5, 21) / 86400000)) === 172, 'the day of the year');
    for (const [city, latitude] of CITIES) {
        const phi = latitude * Math.PI / 180;
        for (const [name, n] of [['June solstice', 172], ['December solstice', 355], ['March equinox', 81]]) {
            const delta = declination(n);
            // Closed forms: day length (2/15)·acos(−tan φ tan δ), noon elevation 90 − |φ − δ|.
            const length = (2 / 15) * Math.acos(-Math.tan(phi) * Math.tan(delta)) * 180 / Math.PI;
            near(dayLength(latitude, n), length, 1e-9, `${city}, ${name}: the day length`);
            near(noonElevation(latitude, n), 90 - Math.abs(latitude - delta * 180 / Math.PI), 1e-9, `${city}, ${name}: the noon elevation`);
            // And the model agrees with them: the sun is up for that long, and that high at noon.
            const minute = samples(DAY, 60);
            const cs = clearSkySeries(latitude, START + (n - 1) * 86400000, minute);
            const up = cs.filter(v => v > 0).length / 60;
            near(up, length, 0.05, `${city}, ${name}: hours with the sun up`);
            near(Math.asin(cosZenith(phi, delta, 12)) * 180 / Math.PI, noonElevation(latitude, n), 1e-9, `${city}, ${name}: the elevation at 12:00`);
            near(cs[720], clearSkyGhi(Math.sin(noonElevation(latitude, n) * Math.PI / 180)), 1e-9, `${city}, ${name}: the clear sky at noon`);
            ok(cs.indexOf(Math.max(...cs)) === 720, `${city}, ${name}: the sun is highest at 12:00, local solar time`);
        }
        near(dayLength(latitude, 81), 12, 0.02, `${city}: twelve hours at the equinox`);
    }
    near(dayLength(49, 172), 16, 0.05, 'Paris, the longest day: 16 h (geometric, no refraction)');
    near(dayLength(59.5, 355), 5.68, 0.05, 'Stockholm, the shortest day: under 6 h');
    ok(dayLength(66, 172) > 21 && dayLength(66, 355) < 3 && dayLength(80, 172) === 24 && dayLength(80, 355) === 0, 'towards the polar circle');
    // Haurwitz: 1098·cos z·exp(−0.057/cos z), zero at and below the horizon.
    near(clearSkyGhi(1), 1098 * Math.exp(-0.057), 1e-9, 'the clear sky with the sun overhead');
    near(clearSkyGhi(0.5), 549 * Math.exp(-0.114), 1e-9, 'at 60° from the zenith');
    ok(clearSkyGhi(0) === 0 && clearSkyGhi(-0.3) === 0 && clearSkyGhi(1e-6) < 1e-3, 'zero at night, exactly');
    // The annual clear-sky irradiation, against a fine quadrature of the model.
    for (const [city, latitude] of CITIES) {
        const coarse = sum(clearSkySeries(latitude, START, samples(YEAR, 600))) * 600 / 3.6e6;
        const fine = sum(clearSkySeries(latitude, START, samples(YEAR, 30))) * 30 / 3.6e6;
        near(coarse / fine, 1, 2e-4, `${city}: the clear-sky year at a 10 min step against a 30 s quadrature`);
        const hourly = sum(clearSkySeries(latitude, START, samples(YEAR, 3600))) * 3600 / 3.6e6;
        near(hourly / fine, 1, 3e-3, `${city}: and at 1 h`);
        report.push([city, latitude, Math.round(fine)]);
    }
    ok(report[1][2] > report[0][2] && report[0][2] > report[5][2] && report[5][2] > report[6][2], 'more clear-sky energy the nearer the equator');
}

// ── The weather field ───────────────────────────────────────────────────────
{
    const t = samples(400 * DAY, 300);
    const z = fieldAt(t, 3600, 5, 1);
    near(mean(z), 0, 0.03, 'a field has mean 0');
    near(sd(z), 1, 0.03, 'and variance 1 at every instant');
    // Correlated over one τ, not beyond.
    near(corr(z, z, 1), 0.985, 0.012, 'five minutes apart, an hour-long memory: nearly the same');
    near(corr(z, z, 6), 0.72, 0.05, 'half a correlation time apart');
    near(corr(z, z, 24), 0, 0.03, 'two correlation times apart: independent');
    const mixed = mixedFieldAt(t, WIND_OCTAVES, 5, 1);
    near(sd(mixed), 1, 0.06, 'several fields added are standard normal too');
    let beyond = 0;
    for (const v of mixed) if (Math.abs(v) > 1.96) beyond++;
    near(beyond / mixed.length, 0.05, 0.02, 'with normal tails');
    // Position-based: whole = in parts = every k-th sample of a finer step.
    const whole = fieldAt(samples(3 * DAY, 60), 600, 9, 2);
    const part = fieldAt(samples(3 * DAY, 60).slice(1000, 2000), 600, 9, 2);
    bitwise(part, whole.slice(1000, 2000), 'a part of the samples is that part of the whole');
    const coarse = fieldAt(samples(3 * DAY, 3600), 600, 9, 2);
    bitwise(coarse, whole.filter((_, i) => i % 60 === 0), 'the field at 1 h is every sixtieth sample of the field at 1 min');
    ok(fieldAt(samples(DAY, 600), 600, 10, 2).some((v, i) => v !== whole[i * 10]), 'another seed, another field');
    ok(uniformAt(3, 1, 1) >= 0 && uniformAt(3, 1, 1) < 1 && uniformAt(3, 1, 1) === uniformAt(3, 1, 1) && uniformAt(4, 1, 1) !== uniformAt(3, 1, 1), 'a uniform number per day');
    near(normalCdf(0), 0.5, 1e-7, 'Φ(0)'); near(normalCdf(1.959964), 0.975, 1e-6, 'Φ(1.96)'); near(normalCdf(-1), 0.158655, 1e-6, 'Φ(−1)');
    near(gamma(1.5), 0.886226925, 1e-8, 'Γ(1.5)'); near(gamma(5), 24, 1e-8, 'Γ(5)'); near(gamma(1 + 1 / 3), 0.89297951, 1e-7, 'Γ(4/3)');
}

// ── The solar site ──────────────────────────────────────────────────────────
const t10 = samples(YEAR, 600);
const solarYear = (latitude, cloudiness, seed = 7, more = {}) => solarSite({ latitude, cloudiness: cloudiness / 100, peakPower: 1, ...more }, START, t10, seed);
const kwh = series => sum(series) * 600 / 3.6e6;
{
    // The day types: their shares, and their spells.
    for (const [cloudiness, shares] of [[0.2, [0.66, 0.24, 0.10]], [0.5, [0.36, 0.36, 0.28]], [0.8, [0.14, 0.31, 0.55]]]) {
        assert.deepEqual(dayTypeShares(cloudiness).map(v => Number(v.toFixed(4))), shares, `the day types of cloudiness ${cloudiness}`);
        const types = dayTypes(20000, cloudiness, 3);
        for (let k = 0; k < 3; k++) near(types.filter(v => v === k).length / types.length, shares[k], 0.02, `cloudiness ${cloudiness}: the share of days of type ${k}`);
        let same = 0;
        for (let d = 1; d < types.length; d++) if (types[d] === types[d - 1]) same++;
        const expected = 0.6 + 0.4 * shares.reduce((s, v) => s + v * v, 0);
        near(same / (types.length - 1), expected, 0.02, `cloudiness ${cloudiness}: a day is like the day before`);
    }
    ok(Math.abs(sum(dayTypeShares(0.37)) - 1) < 1e-12 && dayTypeShares(0)[0] > 0.8 && dayTypeShares(1)[2] > 0.7, 'the shares add up to one, from a desert to a fog');

    const rows = [];
    for (const [city, latitude, cloudiness] of CITIES) {
        const clear = clearSkySeries(latitude, START, t10);
        const { GHI, T_air, P_pv } = solarYear(latitude, cloudiness);
        let night = 0; let over = 0; let negative = 0;
        for (let i = 0; i < GHI.length; i++) {
            if (clear[i] === 0 && GHI[i] !== 0) night++;
            if (GHI[i] > OVER_IRRADIANCE * clear[i] + 1e-9) over++;
            if (GHI[i] < 0 || P_pv[i] < 0) negative++;
            if (clear[i] === 0 && P_pv[i] !== 0) night++;
        }
        ok(night === 0, `${city}: GHI and P_pv are zero at night, exactly`);
        ok(over === 0, `${city}: GHI is never above ${OVER_IRRADIANCE} times the clear sky`);
        ok(negative === 0, `${city}: nothing is negative`);
        ok(Math.max(...GHI) < 1098 * OVER_IRRADIANCE && Math.max(...GHI) > 600, `${city}: a midday peak of ${Math.max(...GHI).toFixed(0)} W/m²`);
        const kt = sum(GHI) / sum(clear);
        const tMin = Math.min(...T_air); const tMax = Math.max(...T_air);
        near(mean(T_air), meanTemperature(latitude), 1.2, `${city}: the mean temperature of the year`);
        ok(tMin > -30 && tMax < 46 && tMax - tMin > 10, `${city}: temperatures from ${tMin.toFixed(1)} to ${tMax.toFixed(1)} °C`);
        ok(Math.max(...P_pv) <= 0.9 + 1e-12, `${city}: the power never passes the inverter's rating`);
        // Warmest month and coldest month: half their difference is the annual swing.
        const monthly = Array.from({ length: 12 }, (_, m) => mean(T_air.subarray(Math.floor(m * t10.length / 12), Math.floor((m + 1) * t10.length / 12))));
        near((Math.max(...monthly) - Math.min(...monthly)) / 2, annualSwing(latitude), 2.2, `${city}: the swing of the year`);
        const warmest = monthly.indexOf(Math.max(...monthly));
        if (Math.abs(latitude) > 15) ok(latitude > 0 ? (warmest >= 5 && warmest <= 7) : (warmest <= 1 || warmest === 11), `${city}: summer is in month ${warmest + 1}`);
        rows.push({ city, latitude, cloudiness, clear: kwh(clear), ghi: kwh(GHI), kt, yield: sum(P_pv) * 600 / 3600, tMean: mean(T_air), tMin, tMax });
    }
    // The band a real, well-oriented system lives in is 700 to 1900 kWh/kWp/year;
    // these are horizontal panels, so high latitudes sit low in it.
    for (const row of rows) {
        ok(row.ghi > 700 && row.ghi < 2400, `${row.city}: ${row.ghi.toFixed(0)} kWh/m² a year on the horizontal`);
        ok(row.yield > 550 && row.yield < 1900, `${row.city}: ${row.yield.toFixed(0)} kWh per kWp a year`);
    }
    ok(rows[0].ghi > rows[5].ghi && rows[5].ghi > rows[6].ghi, 'Papeete gets more sun than Paris, Paris than Stockholm');
    report.push(...rows);

    // The clear-sky index of each climate.
    for (const [cloudiness, expected] of [[20, 0.86], [50, 0.71], [80, 0.52]]) {
        const values = [];
        for (const seed of [1, 2, 3]) {
            const { GHI } = solarYear(45, cloudiness, seed);
            values.push(sum(GHI) / sum(clearSkySeries(45, START, t10)));
        }
        near(mean(values), expected, 0.04, `cloudiness ${cloudiness} %: the mean clear-sky index`);
    }
    {
        const sunny = solarYear(45, 20); const cloudy = solarYear(45, 80);
        ok(kwh(sunny.GHI) > 1.4 * kwh(cloudy.GHI), 'a sunny climate gets far more energy than a cloudy one');
        ok(mean(sunny.T_air) > mean(cloudy.T_air), 'and is a little warmer');
    }
    // Seasons: long summer days and short winter ones at the right latitude.
    {
        const { GHI } = solarYear(59.5, 0);
        const june = kwh(GHI.subarray(Math.round(151 * 144), Math.round(181 * 144)));
        const december = kwh(GHI.subarray(Math.round(334 * 144), Math.round(364 * 144)));
        ok(june > 12 * december, `Stockholm: June gets ${(june / december).toFixed(0)} times the sun of December`);
        const tropics = solarYear(-17.5, 0).GHI;
        const j = kwh(tropics.subarray(151 * 144, 181 * 144)); const d = kwh(tropics.subarray(334 * 144, 364 * 144));
        ok(d > j && d < 2 * j, `Papeete: December (summer there) gets ${(d / j).toFixed(2)} times June`);
    }
    // The temperature follows the sun through the day, 2.5 h late.
    {
        const { T_air } = solarYear(45, 20, 4);
        const byHour = new Float64Array(144);
        for (let i = 0; i < T_air.length; i++) byHour[i % 144] += T_air[i] / 365;
        const peak = byHour.indexOf(Math.max(...byHour)) / 6;
        near(peak, 14.5, 0.7, 'the warmest time of day');
        near(byHour.indexOf(Math.min(...byHour)) / 6, 2.5, 0.7, 'the coldest');
        ok(Math.max(...byHour) - Math.min(...byHour) > 5, 'with a daily swing of several degrees');
    }
    // The PV array: P = P_peak·GHI/1000·(1 + γ·(T_cell − 25))·(1 − losses).
    {
        const { GHI, T_air, P_pv } = solarYear(30, 10, 2, { peakPower: 4, inverter: 5, losses: 10, gamma: -0.4, noct: 45 });
        for (const i of [70, 3000, 26000, 40000]) {
            const cell = T_air[i] + (45 - 20) / 800 * GHI[i];
            near(P_pv[i], Math.max(0, 4 * GHI[i] / 1000 * (1 - 0.004 * (cell - 25)) * 0.9), 1e-12, `the PV power of sample ${i}`);
        }
        ok(corr(GHI, P_pv) > 0.995, 'P_pv follows GHI');
        ok(corr(GHI, T_air) > 0.3, 'and the temperature goes with the sun: something to correlate');
        // Hot cells lose power: the same irradiance gives less in summer than in winter.
        const efficiency = (from, to) => { let p = 0; let g = 0; for (let i = from; i < to; i++) if (GHI[i] > 600) { p += P_pv[i]; g += GHI[i]; } return p / g; };
        ok(efficiency(150 * 144, 240 * 144) < efficiency(0, 60 * 144), 'less power per W/m² when it is hot');
        const clipped = solarYear(30, 10, 2, { peakPower: 4, inverter: 0.5 }).P_pv;
        ok(Math.max(...clipped) === 2 && clipped.filter(v => v === 2).length > 500, 'an undersized inverter clips the power at its rating');
    }
    // Reproducible, position-based, and the same weather at any step.
    {
        const params = { latitude: 49, cloudiness: 0.6, peakPower: 5 };
        const t1 = samples(14 * DAY, 60);
        const a = solarSite(params, START, t1, 11);
        const b = solarSite(params, START, t1, 11);
        for (const key of ['GHI', 'T_air', 'P_pv']) bitwise(b[key], a[key], `solar ${key}: the same seed, the same doubles`);
        const part = solarSite(params, START, t1.slice(5000, 9000), 11);
        for (const key of ['GHI', 'T_air', 'P_pv']) bitwise(part[key], a[key].slice(5000, 9000), `solar ${key}: a part is that part of the whole`);
        const hourly = solarSite(params, START, samples(14 * DAY, 3600), 11);
        for (const key of ['GHI', 'T_air', 'P_pv']) bitwise(hourly[key], a[key].filter((_, i) => i % 60 === 0), `solar ${key}: at 1 h, every sixtieth sample of 1 min — the same weather`);
        ok(solarSite(params, START, t1, 12).GHI.some((v, i) => v !== a.GHI[i]), 'another seed: another year of weather');
        // Fast ramps at a 1 min step on a broken day.
        let ramp = 0;
        for (let i = 1; i < a.GHI.length; i++) ramp = Math.max(ramp, Math.abs(a.GHI[i] - a.GHI[i - 1]));
        ok(ramp > 100, `at 1 min a broken sky ramps by ${ramp.toFixed(0)} W/m² in a minute`);
    }
}

// ── The wind site ───────────────────────────────────────────────────────────
// Weibull's shape and scale from the moments: cv = σ/μ fixes k, then c.
function weibullFit(v) {
    const m = mean(v); const cv = sd(v) / m;
    let lo = 0.5; let hi = 10;
    for (let i = 0; i < 60; i++) {
        const k = (lo + hi) / 2;
        const model = Math.sqrt(gamma(1 + 2 / k) / gamma(1 + 1 / k) ** 2 - 1);
        if (model > cv) lo = k; else hi = k;
    }
    const k = (lo + hi) / 2;
    return { k, c: m / gamma(1 + 1 / k), mean: m };
}
{
    const five = samples(5 * YEAR, 3600);
    const windRows = [];
    for (const [meanSpeed, shape] of [[5.5, 2], [7, 2], [9.5, 2], [7, 1.6], [7, 2.8]]) {
        const { wind, P_wind } = windSite({ meanSpeed, shape, ratedPower: 2000 }, START, five, 21);
        const fit = weibullFit(wind);
        near(fit.mean / meanSpeed, 1, 0.05, `mean ${meanSpeed} m/s, k ${shape}: the mean of the speeds`);
        // The daily and seasonal cycles of the scale widen the distribution a little.
        near(fit.k / shape, 0.97, 0.07, `mean ${meanSpeed} m/s, k ${shape}: the Weibull shape recovered`);
        ok(Math.min(...wind) >= 0 && Math.max(...wind) < 8 * meanSpeed, `mean ${meanSpeed} m/s: speeds from ${Math.min(...wind).toFixed(2)} to ${Math.max(...wind).toFixed(1)} m/s`);
        const factor = mean(P_wind) / 2000;
        windRows.push({ meanSpeed, shape, mean: fit.mean, k: fit.k, factor });
    }
    ok(windRows[0].factor > 0.08 && windRows[0].factor < 0.22, `inland, 5.5 m/s: a capacity factor of ${windRows[0].factor.toFixed(2)}`);
    ok(windRows[1].factor > 0.2 && windRows[1].factor < 0.36, `a coast, 7 m/s: ${windRows[1].factor.toFixed(2)}`);
    ok(windRows[2].factor > 0.36 && windRows[2].factor < 0.56, `offshore, 9.5 m/s: ${windRows[2].factor.toFixed(2)}`);
    report.push({ wind: windRows });
    // Without the cycles of the scale the marginal is Weibull exactly: checked on the process itself.
    {
        const z = mixedFieldAt(five, WIND_OCTAVES, 21, 1);
        const c = weibullScale(7, 2);
        const v = Float64Array.from(z, value => c * Math.sqrt(-Math.log(Math.max(1e-12, 1 - normalCdf(value)))));
        const fit = weibullFit(v);
        near(fit.k, 2, 0.12, 'the mapping through Φ gives a Weibull of the shape asked for');
        near(fit.mean, 7, 0.3, 'and of the mean asked for');
        near(weibullScale(7, 2), 7 / (Math.sqrt(Math.PI) / 2), 1e-9, 'c = mean / Γ(1 + 1/k)');
    }
    // The power curve.
    const p = windParams({ ratedPower: 2000 });
    ok(turbinePower(0, p) === 0 && turbinePower(2.99, p) === 0 && turbinePower(3, p) === 0, 'nothing below the cut-in speed');
    near(turbinePower(8, p), 2000 * (512 - 27) / (1728 - 27), 1e-9, 'a cube between cut-in and rated');
    ok(turbinePower(12, p) === 2000 && turbinePower(20, p) === 2000 && turbinePower(24.99, p) === 2000, 'the rated power from the rated speed');
    ok(turbinePower(25, p) === 0 && turbinePower(40, p) === 0 && turbinePower(NaN, p) === 0, 'nothing above the cut-out speed');
    {
        const { wind, P_wind } = windSite({ meanSpeed: 8, ratedPower: 3000 }, START, samples(60 * DAY, 600), 5);
        const q = windParams({ meanSpeed: 8, ratedPower: 3000 });
        ok(wind.every((v, i) => P_wind[i] === turbinePower(v, q)), 'P_wind is the power curve of wind, sample by sample: what a 2D plot and a curve fit recover');
        ok(Math.max(...P_wind) === 3000 && Math.min(...P_wind) === 0, 'from standstill to rated');
    }
    // Memory: the correlation at a lag IN TIME does not depend on the step.
    {
        const span = 200 * DAY;
        const at = step => windSite({ meanSpeed: 7 }, START, samples(span, step), 9).wind;
        const minute = at(60); const ten = at(600); const hour = at(3600);
        bitwise(ten, minute.filter((_, i) => i % 10 === 0), 'the wind at 10 min is every tenth sample of the wind at 1 min');
        bitwise(hour, minute.filter((_, i) => i % 60 === 0), 'and at 1 h every sixtieth: the same wind');
        const r = { minute: corr(minute, minute, 60), ten: corr(ten, ten, 6), hour: corr(hour, hour, 1) };
        near(r.minute, r.hour, 0.01, 'the correlation one hour apart, measured at 1 min and at 1 h');
        near(r.ten, r.hour, 0.01, 'and at 10 min');
        ok(r.hour > 0.8 && r.hour < 0.97, `an hour apart the wind is much the same (r = ${r.hour.toFixed(3)})`);
        const day = corr(hour, hour, 24); const week = corr(hour, hour, 24 * 10);
        ok(day > 0.25 && day < 0.65, `a day apart it still resembles itself (r = ${day.toFixed(2)})`);
        ok(Math.abs(week) < 0.15, `ten days apart it does not (r = ${week.toFixed(2)})`);
        ok(corr(minute, minute, 1) > 0.97, 'a minute apart: turbulence, not white noise');
        for (const [name, series] of [['1 min', minute], ['10 min', ten], ['1 h', hour]]) {
            near(mean(series), mean(hour), 0.06, `the mean speed at ${name}`);
            near(sd(series), sd(hour), 0.06, `the spread of the speeds at ${name}`);
        }
        report.push({ lag: { hour: r.hour, day, week } });
    }
    // Windier in winter and in the afternoon.
    {
        const { wind } = windSite({ meanSpeed: 7 }, START, samples(5 * YEAR, 3600), 2);
        const month = m => { let s = 0; let n = 0; for (let i = 0; i < wind.length; i++) if (Math.floor(((i / 24) % 365) / 30.4) === m) { s += wind[i]; n++; } return s / n; };
        ok(month(0) > month(6), 'windier in January than in July, in the north');
        const south = windSite({ meanSpeed: 7, south: true }, START, samples(5 * YEAR, 3600), 2).wind;
        const monthSouth = m => { let s = 0; let n = 0; for (let i = 0; i < south.length; i++) if (Math.floor(((i / 24) % 365) / 30.4) === m) { s += south[i]; n++; } return s / n; };
        ok(monthSouth(6) > monthSouth(0), 'and the other way round in the south');
        const hourOf = h => { let s = 0; let n = 0; for (let i = h; i < wind.length; i += 24) { s += wind[i]; n++; } return s / n; };
        ok(hourOf(15) > hourOf(3), 'windier in the afternoon than at night');
    }
}

// ── The scenarios as the page uses them ─────────────────────────────────────
{
    const languages = Object.keys(translations);
    const translated = (key) => {
        for (const language of languages) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
    };
    assert.deepEqual(SCENARIOS.map(item => item.id), ['solar', 'wind']);
    const names = new Set();
    for (const item of SCENARIOS) {
        translated(item.label);
        for (const signal of item.signals) {
            translated(signal.label);
            ok(/^[A-Za-z_][A-Za-z0-9_]*$/.test(signal.name) && !names.has(signal.name) && signal.unit.length > 0, `${item.id}.${signal.key}: a name a formula can read, and a unit`);
            names.add(signal.name);
        }
        ok(item.plot.every(key => item.signals.some(signal => signal.key === key)), `${item.id}: its first plot shows its own signals`);
        const values = scenarioValues(item);
        for (const param of item.params) {
            translated(param.label);
            if (param.type === 'choice') { param.choices.forEach(choice => translated(choice.label)); continue; }
            ok(param.min < param.max && values[param.id] >= param.min && values[param.id] <= param.max, `${item.id}.${param.id}: the default is in its range`);
            if (param.scale === 'log') ok(param.min > 0, `${item.id}.${param.id}: a logarithmic slider starts above zero`);
        }
        const inSight = item.params.filter(param => !param.more).length;
        ok(inSight >= 2 && inSight <= 3, `${item.id}: ${inSight} controls in sight, the rest under More options`);
        for (const group of item.presetGroups) {
            translated(group.label);
            for (const preset of group.presets) {
                translated(preset.label);
                const merged = scenarioValues(item, { ...values, ...preset.values });
                for (const [id, value] of Object.entries(preset.values)) ok(merged[id] === value, `${item.id}, ${preset.label}: ${id} is in range`);
            }
        }
        equal(scenario(item.id), item);
    }
    function equal(a, b, message) { assert.equal(a, b, message); checks++; }
    for (const axis of SCENARIO_AXES) {
        translated(axis.label);
        const points = amountSeconds(axis.duration) / pairSeconds(axis.sampling);
        ok(points >= 10000 && points <= 60000, `${axis.label}: ${points} points`);
    }
    // Out-of-range or missing values are put right; an unknown scenario is refused.
    assert.deepEqual(scenarioValues(scenario('solar'), { latitude: 99, cloudiness: 'x', peakPower: 2 }), { latitude: 66, cloudiness: 50, peakPower: 2, inverter: 90, losses: 14, gamma: -0.4, noct: 45 });
    assert.deepEqual(normalizeScenarioBlock({ id: 'wind', values: { meanSpeed: 8 }, seed: 5, names: { wind: 'v', P_wind: '2bad' } }),
        { id: 'wind', values: { meanSpeed: 8, ratedPower: 2000, shape: 2, cutIn: 3, ratedSpeed: 12, cutOut: 25, hemisphere: 'north' }, seed: 5, names: { wind: 'v', P_wind: 'P_wind' } });
    equal(normalizeScenarioBlock({ id: 'nope' }), null);
    checks += 2;

    // Through generateSignals: scenario signals are data; formulas read them by name.
    const axis = { kind: 'calendar', start: Date.UTC(2025, 5, 1), duration: 14 * DAY, step: 600 };
    const job = {
        axis,
        scenarios: [{ id: 'solar', values: { latitude: 49, peakPower: 3 }, seed: 4 }, { id: 'wind', values: {}, seed: 4 }],
        signals: [
            { name: 'GHI', scenario: 0, key: 'GHI' }, { name: 'T_air', scenario: 0, key: 'T_air' }, { name: 'P_pv', scenario: 0, key: 'P_pv' },
            { name: 'wind', scenario: 1, key: 'wind' }, { name: 'P_wind', scenario: 1, key: 'P_wind' },
            { name: 'E', formula: 'cumsum(P_pv) * 600 / 3600' }, { name: 'net', formula: 'P_wind - P_pv' },
        ],
    };
    const result = generateSignals(job);
    const direct = generateScenario(job.scenarios[0], axis, result.time.map(ms => (ms - axis.start) / 1000));
    bitwise(result.signals[0].values, direct.GHI, 'a scenario signal through generateSignals');
    bitwise(result.signals[2].values, direct.P_pv, 'each of them');
    let energy = 0;
    bitwise(result.signals[5].values, direct.P_pv.map(v => (energy += v) * 600 / 3600), 'a formula built on a scenario signal: the energy in kWh');
    bitwise(result.signals[6].values, result.signals[4].values.map((v, i) => v - direct.P_pv[i]), 'and on signals of two scenarios');
    ok(result.signals.slice(0, 5).every(signal => signal.usesSeed), 'scenario signals draw from the scenario\'s seed');
    const again = generateSignals(job);
    for (let i = 0; i < 7; i++) bitwise(again.signals[i].values, result.signals[i].values, `signal ${i}: the same job, the same doubles`);
    // The preview's coarser axis shows the same weather: every sixth sample.
    const coarse = generateSignals({ ...job, axis: { ...axis, step: 3600 } });
    bitwise(coarse.signals[0].values, result.signals[0].values.filter((_, i) => i % 6 === 0), 'at a coarser step the preview is the dataset, thinned');
    bitwise(coarse.signals[3].values, result.signals[3].values.filter((_, i) => i % 6 === 0), 'for the wind too');
    // Off a calendar axis t counts from the first of January 2025, solar time.
    const seconds = generateSignals({ axis: { kind: 'seconds', start: 0, duration: 2 * DAY, step: 600 }, scenarios: [{ id: 'solar', values: {}, seed: 4 }], signals: [{ name: 'GHI', scenario: 0, key: 'GHI' }] });
    ok(seconds.signals[0].values[0] === 0 && seconds.signals[0].values[72] > 100, 'on a seconds axis the first sample is a midnight of January');
    ok(/Unknown scenario/.test(generateSignals({ axis, tolerant: true, scenarios: [{ id: 'x' }], signals: [{ name: 'a', scenario: 0, key: 'GHI' }] }).signals[0].error), 'an unknown scenario is its signal\'s error');
}

// ── No dependence on the machine's time zone ────────────────────────────────
{
    // Pinned: the same doubles whatever TZ this process runs in.
    const { GHI, T_air } = solarSite({ latitude: 49, cloudiness: 0.5, peakPower: 5 }, Date.UTC(2025, 5, 21), Float64Array.from([0, 6 * 3600, 12 * 3600, 18 * 3600]), 1);
    ok(GHI[0] === 0 && GHI[2] > 200 && GHI[1] > 0 && GHI[3] > 0, 'midnight, 06:00, noon and 18:00 of the June solstice in Paris');
    near(clearSkySeries(49, Date.UTC(2025, 5, 21), Float64Array.from([12 * 3600]))[0], 1098 * Math.sin(64.45 * Math.PI / 180) * Math.exp(-0.057 / Math.sin(64.45 * Math.PI / 180)), 0.01, 'noon is noon: 64.45° of elevation');
    ok(Number.isFinite(T_air[0]), `(TZ=${process.env.TZ || 'unset'}, offset ${new Date().getTimezoneOffset()} min)`);
}

if (REPORT) {
    console.log('\nClear-sky year (Haurwitz), kWh/m²:');
    for (const row of report.filter(Array.isArray)) console.log(`  ${row[0].padEnd(13)} ${String(row[1]).padStart(6)}°  ${row[2]}`);
    console.log('\nSolar site, one year at 10 min (seed 7):');
    for (const row of report.filter(item => item.city)) {
        console.log(`  ${row.city.padEnd(13)} ${String(row.latitude).padStart(6)}°  cloudiness ${row.cloudiness} %  GHI ${row.ghi.toFixed(0)} kWh/m²  kt ${row.kt.toFixed(2)}  ${row.yield.toFixed(0)} kWh/kWp  T ${row.tMin.toFixed(1)} / ${row.tMean.toFixed(1)} / ${row.tMax.toFixed(1)} °C`);
    }
    console.log('\nWind site, five years at 1 h (seed 21):');
    for (const row of report.find(item => item.wind).wind) console.log(`  mean ${row.meanSpeed} m/s, k ${row.shape}:  fitted mean ${row.mean.toFixed(2)}, k ${row.k.toFixed(2)}, capacity factor ${row.factor.toFixed(3)}`);
    const lag = report.find(item => item.lag).lag;
    console.log(`  autocorrelation: 1 h ${lag.hour.toFixed(3)}, 1 day ${lag.day.toFixed(3)}, 10 days ${lag.week.toFixed(3)}`);
}
console.log(`generator, energy: ${checks} checks passed`);
