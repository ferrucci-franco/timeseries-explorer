// The energy scenarios, second part: the home and the city.
//
//   node scripts/test-generator-loads.mjs         (--report prints the numbers
//                                                  docs/data-generator.md quotes)
//
// Synthetic data, for learning the analyses; what is checked is that it is
// sane and is what it says it is:
//
//   · the home: the annual energy asked for, at 1 min, 10 min and 1 h — the
//     same energy every day at any step, since a sample is the mean power
//     over its interval; appliance events of the right power and duration at
//     one minute, averaged out at one hour; working days against weekends;
//     the peak-to-mean ratio; electric heating in winter, against the
//     temperature; air conditioning in summer; panels and the net exchange;
//   · the city: the load factor, Saturdays and Sundays, the seasons of each
//     sensitivity, the two slopes of demand against temperature, the growth
//     per year found again over five years, holidays, the same statistics at
//     10 min and at 1 h;
//   · one weather for a dataset: the home and the city read the solar site's;
//   · reproducible, position-based, and no dependence on the time zone.
import assert from 'node:assert/strict';
import { CITY_CLIMATES, airTemperature, climateRule } from '../src/generator/energy/climate.js';
import { COOL_ABOVE, DAY_LEVEL, HEAT_BELOW, SENSITIVITIES, cityDemand, dayShape, isHoliday, referenceFactor } from '../src/generator/energy/city.js';
import { APPLIANCES, eventScaleFor, eventsOfDay, expectedDegreeHours, expectedEventEnergy, hinge, homeLoad, isWeekend, weekdayOf } from '../src/generator/energy/home.js';
import { dayTypes, solarSite } from '../src/generator/energy/solar.js';
import { SCENARIOS, blockSignals, firstPlot, generateScenarios, scenario, scenarioContext, scenarioValues } from '../src/generator/energy/scenarios.js';
import { generateSignals } from '../src/generator/generate.js';
import translations from '../src/i18n/translations.js';

const REPORT = process.argv.includes('--report');
let checks = 0;
// LOADS_ALL=1 lists every failed check instead of stopping at the first.
const ALL = !!process.env.LOADS_ALL;
const failures = [];
const check = (condition, message) => {
    if (!condition && ALL) failures.push(message);
    else assert.ok(condition, message);
    checks++;
};
const ok = check;
const near = (actual, expected, tolerance, message) => check(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}, expected ${expected} ± ${tolerance}`);
const bitwise = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: sample ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
    checks++;
};
const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };
const mean = a => sum(a) / a.length;
const maxOf = (a) => { let m = -Infinity; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; };
const minOf = (a) => { let m = Infinity; for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i]; return m; };
const corr = (a, b) => {
    const ma = mean(a); const mb = mean(b);
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < a.length; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; }
    return ab / Math.sqrt(aa * bb);
};
// Least squares: y = a + b·x.
const slope = (x, y) => {
    const mx = mean(x); const my = mean(y);
    let xy = 0; let xx = 0;
    for (let i = 0; i < x.length; i++) { xy += (x[i] - mx) * (y[i] - my); xx += (x[i] - mx) ** 2; }
    return xy / xx;
};
const samples = (durationSeconds, step) => Float64Array.from({ length: Math.round(durationSeconds / step) }, (_, i) => i * step);
const DAY = 86400;
const YEAR = 365 * DAY;
// 2025-01-01 is a Wednesday.
const START = Date.UTC(2025, 0, 1);
const FIRST_DAY = START / 86400000;
const report = {};
const temperature = (city, latitude, t, seed = 5, cloudiness = 0.5) => airTemperature(CITY_CLIMATES[city], latitude < 0, START, t, seed, dayTypes(Math.ceil((t[t.length - 1] + 1) / DAY) + 1, cloudiness, seed));
const dailyMeans = (series, perDay) => Float64Array.from({ length: Math.floor(series.length / perDay) }, (_, d) => mean(series.subarray(d * perDay, (d + 1) * perDay)));

// ── The calendar ────────────────────────────────────────────────────────────
{
    ok(weekdayOf(FIRST_DAY) === 2 && weekdayOf(Date.UTC(2025, 0, 6) / 86400000) === 0 && weekdayOf(Date.UTC(2025, 0, 5) / 86400000) === 6, '1 January 2025 is a Wednesday, the 6th a Monday');
    ok(!isWeekend(FIRST_DAY) && isWeekend(FIRST_DAY + 3) && isWeekend(FIRST_DAY + 4) && !isWeekend(FIRST_DAY + 5), 'Saturday and Sunday are the weekend');
    ok(weekdayOf(-1) === 2 && weekdayOf(0) === 3, 'the epoch was a Thursday');
    ok(isHoliday(FIRST_DAY) && isHoliday(Date.UTC(2027, 4, 1) / 86400000) && isHoliday(Date.UTC(2025, 11, 25) / 86400000) && !isHoliday(FIRST_DAY + 1), 'the fixed holidays: 1 January, 1 May, 25 December');
    near(hinge(10), 10, 0.01, 'the hinge is x well above zero'); near(hinge(-10), 0, 0.01, 'and zero well below'); ok(hinge(0) > 0.9 && hinge(0) < 1.2, 'smooth at the threshold');
}

// ── The home ────────────────────────────────────────────────────────────────
const home = (params, city, latitude, step, seed = 5) => {
    const t = samples(YEAR, step);
    const T = temperature(city, latitude, t, seed);
    return { t, T, load: homeLoad(params, START, t, seed, T, CITY_CLIMATES[city], latitude) };
};
const kwh = (load, step) => sum(load) * step / 3600;
{
    // The annual energy asked for, at any step — and the same energy every day.
    const rows = [];
    for (const [annual, thermal, city, latitude] of [[3500, 'none', 'paris', 49], [1500, 'none', 'papeete', -17.5], [9000, 'none', 'montreal', 45.5], [6000, 'heating', 'paris', 49], [12000, 'heating', 'montreal', 45.5], [5000, 'cooling', 'singapore', 1.5], [4000, 'cooling', 'papeete', -17.5]]) {
        const minute = home({ annual, thermal }, city, latitude, 60);
        const ten = home({ annual, thermal }, city, latitude, 600);
        const hour = home({ annual, thermal }, city, latitude, 3600);
        const energy = [kwh(minute.load, 60), kwh(ten.load, 600), kwh(hour.load, 3600)];
        for (const [index, name] of ['1 min', '10 min', '1 h'].entries()) near(energy[index] / annual, 1, thermal === 'none' ? 0.03 : 0.06, `${annual} kWh, ${thermal}, ${city}: the year at ${name}`);
        near(energy[1] / energy[0], 1, thermal === 'none' ? 1e-9 : 0.01, `${annual} kWh, ${thermal}, ${city}: 10 min against 1 min`);
        near(energy[2] / energy[0], 1, thermal === 'none' ? 1e-9 : 0.02, `${annual} kWh, ${thermal}, ${city}: 1 h against 1 min`);
        ok(minute.load.every(v => v >= 0) && minOf(hour.load) > 0, 'never negative, never off');
        rows.push({ annual, thermal, city, energy, peak: [maxOf(minute.load), maxOf(ten.load), maxOf(hour.load)], mean: mean(hour.load) });
    }
    report.home = rows;
    {
        // Without a thermal part the energy of every single day is the same at any step.
        const minute = home({ annual: 3500 }, 'paris', 49, 60).load;
        const hour = home({ annual: 3500 }, 'paris', 49, 3600).load;
        let worst = 0;
        // (An event that runs past midnight puts its end in the next day at any step.)
        for (let d = 0; d < 365; d++) worst = Math.max(worst, Math.abs(sum(minute.subarray(d * 1440, (d + 1) * 1440)) / 60 - sum(hour.subarray(d * 24, (d + 1) * 24))));
        ok(worst < 1e-9, `the energy of each day at 1 min and at 1 h differ by at most ${worst.toExponential(1)} kWh`);
        // An hour is the mean of its sixty minutes.
        let off = 0;
        for (let h = 0; h < 24 * 60; h++) off = Math.max(off, Math.abs(mean(minute.subarray(h * 60, (h + 1) * 60)) - hour[h]));
        ok(off < 1e-9, 'a sample at 1 h is the mean of its sixty minutes');

        // Peaks: the appliances show at one minute and average out at one hour.
        const ratioMinute = maxOf(minute) / mean(minute);
        const ratioHour = maxOf(hour) / mean(hour);
        ok(ratioMinute > 8 && ratioMinute < 30, `the peak is ${ratioMinute.toFixed(1)} times the mean at 1 min`);
        ok(ratioHour > 3 && ratioHour < 0.85 * ratioMinute, `and ${ratioHour.toFixed(1)} times at 1 h`);
        // At one minute the load moves in steps of the appliances' powers.
        let jumps = 0;
        for (let i = 1; i < minute.length; i++) if (Math.abs(minute[i] - minute[i - 1]) > 1.2) jumps++;
        ok(jumps > 2000 && jumps < 20000, `${jumps} switchings of more than 1.2 kW in a year of minutes`);
        report.homePeaks = { ratioMinute, ratioHour, jumps };
        // The peak of the hourly means, for the default household: three to
        // six times the mean of the year, whatever the seed and the city —
        // what a smart meter read every hour shows. (A minute sees far more.)
        const ratios = [];
        for (const [name, latitude] of [['paris', 49], ['papeete', -17.5], ['montreal', 45.5]]) {
            for (const seed of [5, 6, 7, 8]) {
                const hourly = home({}, name, latitude, 3600, seed).load;
                const ratio = maxOf(hourly) / mean(hourly);
                ok(ratio >= 3 && ratio <= 6, `${name}, seed ${seed}: the peak of the hourly means is ${ratio.toFixed(1)} times the mean`);
                ratios.push(ratio);
            }
        }
        const perMinute = home({}, 'paris', 49, 60, 6).load;
        ok(maxOf(perMinute) / mean(perMinute) > 10, 'while a minute still sees the appliances: more than ten times the mean');
        report.hourlyRatios = ratios;
        // A big appliance runs so many times a day at the most; a large
        // household runs it on more days, and the energy asked for is still there.
        for (let d = 0; d < 400; d++) {
            const starts = {};
            for (const [, , kw] of eventsOfDay(FIRST_DAY + d, 3, 4)) starts[kw] = (starts[kw] || 0) + 1;
            if ((starts[1.8] || 0) > 1 || (starts[1] || 0) > 1) assert.fail(`day ${d}: the dishwasher or the iron ran more than once`);
        }
        checks++;
        ok(eventScaleFor(0) === 0 && eventScaleFor(1e6) === 3 && Math.abs(expectedEventEnergy(eventScaleFor(2)) - 2) < 1e-6, 'the rates are scaled to the appliances\' share, as far as a household can use them');
        const large = home({ annual: 20000 }, 'paris', 49, 3600).load;
        near(kwh(large, 3600) / 20000, 1, 0.03, 'a household of 20 000 kWh: the appliances are capped, the year is still the year asked for');

        // Working days against weekends: the mean profile of each.
        const profile = (weekend) => {
            const out = new Float64Array(24); let days = 0;
            for (let d = 0; d < 365; d++) if (isWeekend(FIRST_DAY + d) === weekend) { days++; for (let h = 0; h < 24; h++) out[h] += hour[d * 24 + h]; }
            return out.map(v => v / days);
        };
        const week = profile(false); const rest = profile(true);
        const top = a => a.indexOf(maxOf(a));
        ok(top(week) >= 18 && top(week) <= 20, `a working day peaks in the evening (${top(week)} h)`);
        ok(week[7] > 1.25 * week[10] && week[7] > 1.5 * week[5], 'with a morning peak before leaving');
        ok(rest[7] < 0.75 * week[7] && rest[10] > 1.15 * week[10] && rest[13] > 1.2 * week[13], 'a weekend starts later and is busier through the day');
        near(mean(rest) / mean(week), 1.1 / 0.96, 0.08, 'and carries a little more energy');
        ok(minOf(week) > 0.1 && week[0] < 0.6 * mean(week) && week[3] > week[0], 'the night is the base load, and the water heater at three');
        report.homeProfile = { week: Array.from(week), rest: Array.from(rest) };
    }
    {
        // The appliance events: realistic power and duration, placed by the occupancy.
        const day = Date.UTC(2025, 2, 4) / 86400000;
        const events = eventsOfDay(day, 1, 9);
        assert.deepEqual(events, eventsOfDay(day, 1, 9), 'the events of a day are a function of the seed and the day');
        ok(JSON.stringify(eventsOfDay(day, 1, 10)) !== JSON.stringify(events) && JSON.stringify(eventsOfDay(day + 1, 1, 9)) !== JSON.stringify(events), 'another seed, another day: other events');
        const powers = new Set(APPLIANCES.flatMap(appliance => appliance.segments.map(([kw]) => kw)));
        let count = 0; let energy = 0;
        const starts = new Float64Array(24);
        for (let d = 0; d < 2000; d++) {
            for (const [start, end, kw] of eventsOfDay(day + d, 1, 9)) {
                count++; energy += kw * (end - start) / 3600;
                starts[Math.floor(start / 3600) % 24]++;
                if (!(powers.has(kw) && end - start >= 179.999 && end - start <= 3600.001 && start >= 0 && start < 2 * DAY)) assert.fail(`an event of ${kw} kW for ${end - start} s at ${start}`);
            }
        }
        const expected = expectedEventEnergy(1);
        near(energy / 2000 / expected, 1, 0.03, 'the events carry the energy their rates say');
        ok(count / 2000 > 6 && count / 2000 < 12, `${(count / 2000).toFixed(1)} switchings a day for the reference household`);
        ok(starts[19] + starts[20] > 3 * (starts[0] + starts[1]) && starts[3] > starts[5], 'more of them in the evening; the water heater in the night');
        checks++;
        // At one minute a kettle is a 2 kW step of three minutes.
        const { load } = home({ annual: 3500, eventShare: 40, baseShare: 30 }, 'paris', 49, 60);
        let days = 0;
        for (let d = 0; d < 365; d++) if (maxOf(load.subarray(d * 1440, (d + 1) * 1440)) > 2.1) days++;
        ok(days > 330, `on ${days} days of the year an appliance shows at its full power`);
        let whole = 0;
        for (let i = 0; i < load.length; i++) if (load[i] > 1.9) whole++;
        ok(whole / load.length > 0.01 && whole / load.length < 0.12, `above 1.9 kW ${(100 * whole / load.length).toFixed(1)} % of the time: events, not a level`);
    }
    {
        // Electric heating: more in winter, against the temperature.
        const plain = home({ annual: 6000, thermal: 'none' }, 'paris', 49, 3600);
        const heated = home({ annual: 6000, thermal: 'heating' }, 'paris', 49, 3600);
        const winter = series => mean(series.subarray(0, 59 * 24)); const summer = series => mean(series.subarray(181 * 24, 243 * 24));
        ok(winter(heated.load) > 2.2 * summer(heated.load), `electric heating: January and February take ${(winter(heated.load) / summer(heated.load)).toFixed(1)} times July and August`);
        near(winter(plain.load) / summer(plain.load), 1.1, 0.12, 'without it the seasons differ by the lighting only');
        const r = corr(dailyMeans(heated.load, 24), dailyMeans(heated.T, 24));
        ok(r < -0.85, `the daily load goes against the daily temperature (r = ${r.toFixed(2)})`);
        ok(Math.abs(corr(dailyMeans(plain.load, 24), dailyMeans(plain.T, 24))) < 0.45, 'which it hardly does without heating');
        // The slope below the base temperature is the model's gain.
        const cold = []; const power = [];
        const daily = dailyMeans(heated.load, 24); const dailyT = dailyMeans(heated.T, 24);
        for (let d = 0; d < 365; d++) if (dailyT[d] < 11) { cold.push(dailyT[d]); power.push(daily[d]); }
        const gain = 6000 * 0.45 / expectedDegreeHours(CITY_CLIMATES.paris, false, 16, 1);
        near(-slope(cold, power) / gain, 1, 0.2, 'a fit of load against temperature on cold days recovers the kW per kelvin');
        // Air conditioning: the other way, where it is hot.
        const cooled = home({ annual: 5000, thermal: 'cooling' }, 'singapore', 1.5, 3600);
        ok(corr(cooled.load, cooled.T) > 0.45, 'air conditioning follows the temperature through the day');
        const tropicsHeated = home({ annual: 4000, thermal: 'heating' }, 'papeete', -17.5, 3600);
        ok(maxOf(tropicsHeated.load) < 9 && Math.abs(kwh(tropicsHeated.load, 3600) / 4000 - 1) < 0.03, 'electric heating in Papeete: next to nothing, and the year is still the year asked for');
        ok(expectedDegreeHours(CITY_CLIMATES.papeete, true, 16, 1) < 200 && expectedDegreeHours(CITY_CLIMATES.montreal, false, 16, 1) > 80000, 'degree-hours: none in Papeete, many in Montréal');
        report.heating = { ratio: winter(heated.load) / summer(heated.load), r };
    }
    {
        // Reproducible, position-based.
        const t = samples(21 * DAY, 60);
        const T = temperature('paris', 49, t);
        const a = homeLoad({ annual: 3500 }, START, t, 7, T, CITY_CLIMATES.paris, 49);
        bitwise(homeLoad({ annual: 3500 }, START, t, 7, T, CITY_CLIMATES.paris, 49), a, 'home: the same seed, the same doubles');
        const from = 5 * 1440;
        const part = homeLoad({ annual: 3500 }, START, t.slice(from, from + 4000), 7, T.slice(from, from + 4000), CITY_CLIMATES.paris, 49);
        for (let i = 0; i < 4000; i++) if (Math.abs(part[i] - a[from + i]) > 1e-9) assert.fail(`home: sample ${from + i} computed in a part is ${part[i]}, whole ${a[from + i]}`);
        checks++;
        ok(homeLoad({ annual: 3500 }, START, t, 8, T, CITY_CLIMATES.paris, 49).some((v, i) => Math.abs(v - a[i]) > 0.5), 'another seed: other evenings');
    }
}

// ── The city ────────────────────────────────────────────────────────────────
const city = (params, name, latitude, step, years = 1, seed = 5) => {
    const t = samples(years * YEAR, step);
    const T = temperature(name, latitude, t, seed);
    return { t, T, demand: cityDemand({ growth: 0, ...params }, START, t, seed, T, CITY_CLIMATES[name], latitude) };
};
{
    // The shape of a day.
    const shape = Array.from({ length: 96 }, (_, i) => dayShape(i / 4));
    const weekend = Array.from({ length: 96 }, (_, i) => dayShape(i / 4, 1));
    const top = shape.indexOf(maxOf(shape)) / 4; const low = shape.indexOf(minOf(shape)) / 4;
    ok(top > 18.5 && top < 20 && low > 2 && low < 5, `a working day: its trough at ${low} h, its peak at ${top} h`);
    near(maxOf(shape), 0.95, 0.03, 'the evening peak is the reference'); near(minOf(shape), 0.62, 0.03, 'the night is two thirds of it');
    ok(shape[9 * 4] > 0.9 && shape[14 * 4] > 0.82 && shape[14 * 4] < shape[9 * 4], 'a morning ramp, then a plateau that dips after lunch');
    ok(weekend[7 * 4] < shape[7 * 4] - 0.12 && Math.abs(weekend[20 * 4] - shape[20 * 4]) < 0.01, 'a weekend ramps up two hours later, and has the same evening');
    near(dayShape(0), dayShape(23.99), 0.02, 'midnight joins midnight');
    ok(shape.every((v, i) => i === 0 || Math.abs(v - shape[i - 1]) < 0.035), 'smooth: no step from one quarter of an hour to the next');
    assert.deepEqual(DAY_LEVEL, [1, 1, 1, 1, 1, 0.93, 0.88]);
    checks++;

    const rows = [];
    for (const [name, latitude] of [['paris', 49], ['montreal', 45.5], ['papeete', -17.5], ['singapore', 1.5], ['buenosAires', -34.5]]) {
        for (const sensitivity of Object.keys(SENSITIVITIES)) {
            const { demand, T } = city({ peak: 1000, sensitivity }, name, latitude, 3600);
            const peak = maxOf(demand);
            const factor = mean(demand) / peak;
            near(peak, 1000, 120, `${name}, ${sensitivity}: the peak of the year is about the peak asked for`);
            ok(factor > 0.55 && factor < 0.82, `${name}, ${sensitivity}: a load factor of ${factor.toFixed(2)}`);
            ok(minOf(demand) > 0.25 * peak, `${name}, ${sensitivity}: the night trough is ${(minOf(demand) / peak).toFixed(2)} of the peak`);
            const daily = dailyMeans(demand, 24);
            const winterDays = latitude > 0 ? [0, 59] : [181, 243]; const summerDays = latitude > 0 ? [181, 243] : [0, 59];
            const season = (from, to) => mean(daily.subarray(from, to));
            rows.push({ name, sensitivity, peak, factor, seasonal: season(...winterDays) / season(...summerDays), tMean: mean(T) });
        }
    }
    report.city = rows;
    const row = (name, sensitivity) => rows.find(item => item.name === name && item.sensitivity === sensitivity);
    ok(row('paris', 'heating').seasonal > 1.25 && row('montreal', 'heating').seasonal > 1.5, `heating-driven: winter is ${row('paris', 'heating').seasonal.toFixed(2)} times summer in Paris, ${row('montreal', 'heating').seasonal.toFixed(2)} in Montréal`);
    ok(row('singapore', 'cooling').factor > row('montreal', 'heating').factor, 'a flat climate gives a flatter year');
    ok(row('buenosAires', 'cooling').seasonal < 1 && row('buenosAires', 'cooling').seasonal < row('buenosAires', 'heating').seasonal - 0.15, `cooling-driven: winter is ${row('buenosAires', 'cooling').seasonal.toFixed(2)} times summer in Buenos Aires, ${row('buenosAires', 'heating').seasonal.toFixed(2)} when heating-driven`);
    near(row('paris', 'mild').seasonal, 1.1, 0.08, 'mild: the seasons are the lighting, and little else');
    ok(row('montreal', 'both').seasonal > 1.2, 'both: where winters are hard, winter still wins');

    // Saturdays and Sundays.
    {
        const { demand } = city({ peak: 1000, sensitivity: 'mild' }, 'paris', 49, 3600);
        const daily = dailyMeans(demand, 24);
        const by = Array.from({ length: 7 }, () => []);
        daily.forEach((value, d) => by[weekdayOf(FIRST_DAY + d)].push(value));
        const level = by.map(values => mean(Float64Array.from(values)));
        const working = mean(Float64Array.from(level.slice(0, 5)));
        // A weekend day is lower (DAY_LEVEL) and starts later (its shape).
        const quarter = Array.from({ length: 96 }, (_, i) => i / 4);
        const later = mean(Float64Array.from(quarter, h => dayShape(h, 1))) / mean(Float64Array.from(quarter, h => dayShape(h)));
        ok(later > 0.93 && later < 0.99, `starting two hours later takes ${(100 * (1 - later)).toFixed(1)} % off a day`);
        near(level[5] / working, 0.93 * later, 0.025, 'a Saturday against a working day');
        near(level[6] / working, 0.88 * later, 0.025, 'a Sunday');
        ok(maxOf(level.slice(0, 5)) / minOf(level.slice(0, 5)) < 1.02, 'the five working days are alike');
        report.week = level.map(value => value / working);
        // A public holiday is a Sunday, when the rule is on.
        const plain = city({ peak: 1000, sensitivity: 'mild' }, 'paris', 49, 3600).demand;
        const holidays = city({ peak: 1000, sensitivity: 'mild', holidays: 'fixed' }, 'paris', 49, 3600).demand;
        const may = (Date.UTC(2025, 4, 1) - START) / 3600000;
        near(mean(holidays.subarray(may, may + 24)) / mean(plain.subarray(may, may + 24)), 0.88 * later, 0.02, '1 May 2025, a Thursday, as a Sunday');
        bitwise(holidays.subarray(may + 32, may + 240), plain.subarray(may + 32, may + 240), 'and the days after it as they were, from their morning on');
        { let step = 0; for (let i = may - 24; i < may + 48; i++) step = Math.max(step, Math.abs(holidays[i + 1] - holidays[i])); ok(step < 130, `no step at midnight around it: ${step.toFixed(0)} MW at most from one hour to the next`); }
    }
    // Demand against temperature: the two slopes.
    {
        const fit = (name, latitude, sensitivity) => {
            const { demand, T } = city({ peak: 1000, sensitivity }, name, latitude, 3600, 2);
            const reference = 1000 * referenceFactor(sensitivity, CITY_CLIMATES[name]);
            // Working days, one point per day at the same hour: 19:00 for
            // the cold side, 15:00 for the hot one.
            const cold = [[], []]; const hot = [[], []]; const between = [];
            for (let d = 0; d < 730; d++) {
                if (isWeekend(FIRST_DAY + d)) continue;
                const evening = d * 24 + 19; const afternoon = d * 24 + 15;
                if (T[evening] < HEAT_BELOW - 4) { cold[0].push(T[evening]); cold[1].push(demand[evening] / reference); }
                if (T[afternoon] > COOL_ABOVE + 4) { hot[0].push(T[afternoon]); hot[1].push(demand[afternoon] / reference); }
                if (T[evening] > HEAT_BELOW + 2 && T[evening] < COOL_ABOVE - 2) between.push(demand[evening] / reference);
            }
            return { cold: cold[0].length > 30 ? slope(cold[0], cold[1]) : null, hot: hot[0].length > 30 ? slope(hot[0], hot[1]) : null, between, counts: [cold[0].length, hot[0].length] };
        };
        const montreal = fit('montreal', 45.5, 'both');
        near(montreal.cold, -SENSITIVITIES.both.heat, 0.004, 'Montréal, both: the heating slope, per kelvin below 15 °C');
        near(montreal.hot, SENSITIVITIES.both.cool, 0.008, 'and the cooling slope above 22 °C: a V');
        const paris = fit('paris', 49, 'heating');
        near(paris.cold, -SENSITIVITIES.heating.heat, 0.005, 'Paris, heating-driven: a hockey stick');
        const buenosAires = fit('buenosAires', -34.5, 'cooling');
        near(buenosAires.hot, SENSITIVITIES.cooling.cool, 0.008, 'Buenos Aires, cooling-driven: the stick the other way');
        ok(Math.abs(fit('paris', 49, 'mild').cold) < 0.008, 'mild: hardly a slope');
        report.slopes = { montreal: [montreal.cold, montreal.hot], paris: paris.cold, buenosAires: buenosAires.hot };
    }
    // The growth per year, found again.
    for (const growth of [1, 3, -1, 0]) {
        const { t, demand } = city({ peak: 1000, sensitivity: 'heating', growth }, 'paris', 49, 3600, 5);
        // Year on year: each year's energy against the one before.
        const years = Array.from({ length: 5 }, (_, y) => sum(demand.subarray(y * 8760, (y + 1) * 8760)));
        const fitted = (Math.exp(slope(Float64Array.from([0, 1, 2, 3, 4]), Float64Array.from(years, Math.log))) - 1) * 100;
        near(fitted, growth, 0.5, `a growth of ${growth} % a year, found in the energy of five years`);
        // And by a straight line through the hourly demand, as the Trend analysis does.
        const line = slope(Float64Array.from(t, value => value / YEAR), demand) / mean(demand) * 100;
        near(line, growth, 0.7, `and by a line through five years of hours (${line.toFixed(2)} % a year)`);
        if (growth === 1) report.growth = { fitted, line };
    }
    // The same at 10 min and at 1 h; reproducible; position-based.
    {
        const ten = city({ peak: 1000, sensitivity: 'both' }, 'paris', 49, 600);
        const hour = city({ peak: 1000, sensitivity: 'both' }, 'paris', 49, 3600);
        bitwise(hour.demand, ten.demand.filter((_, i) => i % 6 === 0), 'the demand at 1 h is every sixth sample of the demand at 10 min');
        near(mean(ten.demand) / mean(hour.demand), 1, 0.003, 'the same mean'); near(maxOf(ten.demand) / maxOf(hour.demand), 1, 0.01, 'the same peak');
        const part = cityDemand({ peak: 1000, sensitivity: 'both', growth: 0 }, START, ten.t.slice(7000, 9000), 5, ten.T.slice(7000, 9000), CITY_CLIMATES.paris, 49);
        bitwise(part, ten.demand.slice(7000, 9000), 'a part is that part of the whole');
        ok(city({ peak: 1000 }, 'paris', 49, 3600, 1, 6).demand.some((v, i) => Math.abs(v - hour.demand[i]) > 5), 'another seed, another year');
        near(cityDemand({ peak: 60, growth: 0 }, START, hour.t, 5, hour.T, CITY_CLIMATES.paris, 49)[100] / cityDemand({ peak: 1000, growth: 0 }, START, hour.t, 5, hour.T, CITY_CLIMATES.paris, 49)[100], 0.06, 1e-12, 'the peak is a scale and nothing else');
    }
}

// ── The scenarios in a dataset: one weather ─────────────────────────────────
{
    const axis = { kind: 'calendar', start: START, duration: 28 * DAY, step: 600 };
    const t = samples(28 * DAY, 600);
    const languages = Object.keys(translations);
    for (const id of ['home', 'city']) {
        const item = scenario(id);
        const keys = [item.label, ...item.signals.map(signal => signal.label), ...item.params.flatMap(param => [param.label, ...(param.choices || []).map(choice => choice.label)]),
            ...item.presetGroups.flatMap(group => [group.label, ...group.presets.map(preset => preset.label)])];
        for (const key of keys) for (const language of languages) ok(typeof translations[language][key] === 'string' && translations[language][key].length > 0, `"${key}" is translated to ${language}`);
        ok(SCENARIOS.includes(item) && item.weather === true, `${id} has a weather of its own`);
    }
    // Alone, a home gives its load and its temperature; with panels, their power and the net exchange.
    const names = (blocks, index) => blockSignals(blocks, index).map(signal => `${signal.name} ${signal.unit}`);
    assert.deepEqual(names([{ id: 'home', values: {} }], 0), ['load kW', 'T_air °C']);
    assert.deepEqual(names([{ id: 'home', values: { solar: 'on' } }], 0), ['load kW', 'T_air °C', 'P_pv kW', 'net kW']);
    assert.deepEqual(names([{ id: 'city', values: {} }], 0), ['demand MW', 'T_air °C']);
    assert.deepEqual(names([{ id: 'city', values: { peak: 60000 } }], 0), ['demand GW', 'T_air °C'], 'a country is in GW');
    // After a solar site: its temperature and its panels are the dataset's.
    const three = [{ id: 'solar', values: { latitude: -17.5, cloudiness: 35, peakPower: 3 }, seed: 3 }, { id: 'home', values: { solar: 'on', thermal: 'cooling' }, seed: 4 }, { id: 'city', values: { sensitivity: 'cooling' }, seed: 5 }];
    assert.deepEqual([0, 1, 2].map(index => names(three, index)), [['GHI W/m²', 'T_air °C', 'P_pv kW'], ['load kW', 'net kW'], ['demand MW']], 'one T_air and one P_pv in the dataset');
    assert.deepEqual(scenarioContext(three, 1), { weather: true, provider: 'solar', solar: true });
    assert.deepEqual(scenarioContext(three, 0), { weather: false, provider: null, solar: false });
    assert.deepEqual(firstPlot(three), { left: ['GHI'], right: ['P_pv'] });
    assert.deepEqual(firstPlot([{ id: 'home', values: { solar: 'on' } }]), { left: ['load', 'P_pv'], right: ['T_air'] });
    assert.deepEqual(firstPlot([{ id: 'city', values: {} }]), { left: ['demand'], right: ['T_air'] });
    checks += 9;
    const out = generateScenarios(three, axis, t);
    ok(out[1].T_air === out[0].T_air && out[2].T_air === out[0].T_air, 'the home and the city read the solar site\'s temperature');
    ok(out[1].P_pv === out[0].P_pv, 'and the home its panels');
    bitwise(out[1].net, out[1].load.map((value, index) => value - out[0].P_pv[index]), 'net = load − P_pv: import positive, export negative');
    ok(minOf(out[1].net) < -0.5 && maxOf(out[1].net) > 0.5, 'a home with panels exports at noon and imports in the evening');
    // The home's load is the one the solar site's climate gives.
    const site = solarSite({ latitude: -17.5, cloudiness: 0.35, peakPower: 3 }, START, t, 3);
    bitwise(out[0].T_air, site.T_air, 'the weather is the solar site\'s own');
    ok(corr(out[2].demand, out[0].T_air) > 0.3, 'a cooling-driven city follows that temperature');
    // A home alone with panels: its own sky, the same model — the temperature a solar site there would give.
    const alone = generateScenarios([{ id: 'home', values: { solar: 'on', latitude: 49, cloudiness: 60, pvPower: 3, ...CITY_CLIMATES.paris }, seed: 8 }], axis, t)[0];
    const there = solarSite({ latitude: 49, cloudiness: 0.6, peakPower: 3, ...CITY_CLIMATES.paris }, START, t, 8);
    bitwise(alone.T_air, there.T_air, 'a home alone: the temperature of a solar site at the same place, with the same seed');
    bitwise(alone.P_pv, there.P_pv, 'and its panels');
    // Without panels it needs no sun, and the temperature is still that one.
    const plain = generateScenarios([{ id: 'home', values: { latitude: 49, cloudiness: 60, ...CITY_CLIMATES.paris }, seed: 8 }], axis, t)[0];
    bitwise(plain.T_air, there.T_air, 'the same temperature without panels');
    ok(plain.P_pv === undefined && plain.net === undefined, 'and no panel signal');
    // A home, then a city: the city reads the home's weather.
    const pair = generateScenarios([{ id: 'home', values: {}, seed: 8 }, { id: 'city', values: {}, seed: 9 }], axis, t);
    ok(pair[1].T_air === pair[0].T_air, 'a city after a home shares its weather');
    // Through generateSignals, with a formula on them.
    const job = {
        axis,
        scenarios: three,
        signals: [
            { name: 'GHI', scenario: 0, key: 'GHI' }, { name: 'T_air', scenario: 0, key: 'T_air' }, { name: 'P_pv', scenario: 0, key: 'P_pv' },
            { name: 'load', scenario: 1, key: 'load' }, { name: 'net', scenario: 1, key: 'net' }, { name: 'demand', scenario: 2, key: 'demand' },
            { name: 'self', formula: 'min(load, P_pv)' },
        ],
    };
    const result = generateSignals(job);
    bitwise(result.signals[3].values, out[1].load, 'the home through generateSignals');
    bitwise(result.signals[5].values, out[2].demand, 'the city');
    bitwise(result.signals[6].values, out[1].load.map((value, index) => Math.min(value, out[0].P_pv[index])), 'a formula on the scenarios\' signals: the self-consumption');
    // Asked for in another order, a scenario is still computed after the ones before it.
    const late = generateSignals({ axis, scenarios: three, signals: [{ name: 'demand', scenario: 2, key: 'demand' }] });
    bitwise(late.signals[0].values, out[2].demand, 'the city alone is asked for: the solar site is computed first all the same');
    // The country in GW is the city in MW, a thousand times smaller in number.
    const mw = generateScenarios([{ id: 'city', values: { peak: 1999 }, seed: 2 }], axis, t)[0].demand;
    const gw = generateScenarios([{ id: 'city', values: { peak: 60000 }, seed: 2 }], axis, t)[0].demand;
    near(maxOf(gw) / maxOf(mw), 60 / 1999, 1e-9, 'a country of 60 000 MW is given in GW');
    ok(scenarioValues(scenario('home'), {}).annual === 3500 && scenarioValues(scenario('city'), {}).growth === 1, 'the defaults: 3 500 kWh a year, 1 % of growth');
}

// ── No dependence on the machine's time zone ────────────────────────────────
{
    const t = samples(2 * DAY, 3600);
    const T = Float64Array.from(t, () => 10);
    // Without the appliance events, a day is its smooth curve.
    const load = homeLoad({ annual: 3500, eventShare: 0 }, START, t, 1, T, CITY_CLIMATES.paris, 49);
    // Pinned: a Wednesday of January in Paris, hour by hour, whatever TZ this runs in.
    ok(load[19] > 1.5 * load[10] && load[7] > 1.2 * load[10] && load[3] < 0.6 * load[19], `a working day's mornings and evenings (TZ=${process.env.TZ || 'unset'})`);
    const demand = cityDemand({ peak: 1000, growth: 0 }, START, t, 1, T, CITY_CLIMATES.paris, 49);
    ok(demand.indexOf(maxOf(demand.subarray(0, 24))) === 19 && demand.indexOf(minOf(demand.subarray(0, 24))) >= 2 && demand.indexOf(minOf(demand.subarray(0, 24))) <= 5, 'the city peaks at 19:00 and is lowest before dawn');
    ok(climateRule(49).tMean === 13.5, 'the climate of a latitude');
}

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(`generator, loads: ${checks} checks passed`);
if (REPORT) console.log(JSON.stringify(report, (key, value) => (typeof value === 'number' ? Number(value.toFixed(3)) : value)));
