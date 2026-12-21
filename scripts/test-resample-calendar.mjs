// The resample's calendar grid: one value per UTC day, week, month or year
// (src/compute/kernels/regrid.js, gridMode 'calendar'; issue #585).
//
//   node scripts/test-resample-calendar.mjs
//
// Checked against means worked out by hand from the rows of each period:
//   · the monthly mean of a daily series over a leap February, a month with
//     NaN in it and a month with no rows at all (NaN, and counted empty);
//   · the bins are [start, next start), half-open, labelled at the start:
//     a sample at 00:00 on the 1st belongs to its own month, not the last;
//   · weeks start on Monday; years; median, min and max;
//   · the period edges are the integral's (utcPeriodStart / utcPeriodEnd);
//   · fed a chunk at a time (createResampler, the lazy path) in odd-sized
//     chunks, the same doubles as the whole arrays, bit for bit;
//   · the refusals: a point method, an axis that is not a calendar, a
//     recording within one period, a grid past the point limit.
import assert from 'node:assert/strict';
import {
    buildResampleGrid,
    createResampler,
    normalizeResampleParams,
    planResampleGrid,
    RESAMPLE_BIN_METHODS,
    RESAMPLE_CALENDAR_PERIODS,
    RESAMPLE_GRID_MODES,
    RESAMPLE_METHODS,
    resampleGridLayout,
    resampleGridValue,
    resampleValues,
} from '../src/compute/kernels/regrid.js';
import { runResample } from '../src/compute/kernels/index.js';
import { utcPeriodEnd, utcPeriodStart } from '../src/compute/kernels/definite-integral.js';

const DAY = 86_400_000;
const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
function assertBitwise(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: length`);
    for (let i = 0; i < expected.length; i++) {
        if (!same(actual[i], expected[i])) assert.fail(`${label}: row ${i} is ${actual[i]}, expected ${expected[i]}`);
    }
}
const datetime = values => ({ values: Float64Array.from(values), kind: 'datetime' });

assert.ok(RESAMPLE_GRID_MODES.has('calendar'));
assert.deepEqual([...RESAMPLE_CALENDAR_PERIODS], ['day', 'week', 'month', 'year']);

// ── A daily series, 1983-12-01 … 1984-04-10, by hand ────────────────────────
// January 1984 has NaN on the 10th and 11th; all of March 1984 is absent.
const x = [];
const y = [];
for (let t = Date.UTC(1983, 11, 1); t <= Date.UTC(1984, 3, 10); t += DAY) {
    const d = new Date(t);
    if (d.getUTCMonth() === 2) continue;
    x.push(t);
    const v = d.getUTCDate() + 100 * d.getUTCMonth();
    y.push(d.getUTCMonth() === 0 && (d.getUTCDate() === 10 || d.getUTCDate() === 11) ? NaN : v);
}
{
    const result = runResample({ columns: [Float64Array.from(y)], time: datetime(x), params: { gridMode: 'calendar', period: 'month', method: 'mean' } });
    assertBitwise(result.grid, [Date.UTC(1983, 11, 1), Date.UTC(1984, 0, 1), Date.UTC(1984, 1, 1), Date.UTC(1984, 2, 1), Date.UTC(1984, 3, 1)], 'month starts');
    const meanOf = (month, days, skip = []) => {
        let sum = 0;
        let n = 0;
        for (let d = 1; d <= days; d++) if (!skip.includes(d)) { sum += d + 100 * month; n++; }
        return sum / n;
    };
    const values = result.columns[0];
    assert.equal(values[0], meanOf(11, 31), 'December 1983');
    assert.equal(values[1], meanOf(0, 31, [10, 11]), 'January 1984, its NaN left out');
    assert.equal(values[2], meanOf(1, 29), 'February 1984: 29 days');
    assert.ok(Number.isNaN(values[3]), 'March 1984: no rows, NaN');
    assert.equal(values[4], meanOf(3, 10), 'April 1984, up to the last sample');
    assert.deepEqual(result.emptyCounts, [1], 'the empty month is counted');
    assert.deepEqual([result.bridgedCounts[0], result.gapLeftCounts[0]], [0, 0], 'a bin never bridges');
    // The gap policy changes nothing.
    const bridged = runResample({ columns: [Float64Array.from(y)], time: datetime(x), params: { gridMode: 'calendar', period: 'month', method: 'mean', gapPolicy: 'bridge' } });
    assertBitwise(bridged.columns[0], values, 'gap policy is irrelevant');
    // The nominal step is the mean length of the periods.
    assert.equal(result.step, (Date.UTC(1984, 4, 1) - Date.UTC(1983, 11, 1)) / 5);

    const median = runResample({ columns: [Float64Array.from(y)], time: datetime(x), params: { gridMode: 'calendar', period: 'month', method: 'median' } }).columns[0];
    const min = runResample({ columns: [Float64Array.from(y)], time: datetime(x), params: { gridMode: 'calendar', period: 'month', method: 'min' } }).columns[0];
    const max = runResample({ columns: [Float64Array.from(y)], time: datetime(x), params: { gridMode: 'calendar', period: 'month', method: 'max' } }).columns[0];
    assert.equal(median[2], 115, 'February median: the 15th');
    assert.equal(median[1], 17, 'January median of 29 days, 10 and 11 left out: the 15th of them, the 17th');
    assert.deepEqual([min[0], max[0], min[2], max[2]], [1101, 1131, 101, 129]);
    assert.ok(Number.isNaN(median[3]) && Number.isNaN(min[3]) && Number.isNaN(max[3]));
}

// ── The edges: half-open, labelled at the start ────────────────────────────
{
    // Hourly over three days around a month boundary: 00:00 on the 1st opens
    // the new month and is not in the old one.
    const hx = [];
    const hy = [];
    for (let t = Date.UTC(2023, 0, 30); t <= Date.UTC(2023, 1, 1, 23); t += 3600e3) { hx.push(t); hy.push(t >= Date.UTC(2023, 1, 1) ? 2 : 1); }
    const r = runResample({ columns: [Float64Array.from(hy)], time: datetime(hx), params: { gridMode: 'calendar', period: 'month', method: 'max' } });
    assertBitwise(r.grid, [Date.UTC(2023, 0, 1), Date.UTC(2023, 1, 1)], 'two months');
    assertBitwise(r.columns[0], [1, 2], 'midnight on the 1st belongs to February');
    const days = runResample({ columns: [Float64Array.from(hy)], time: datetime(hx), params: { gridMode: 'calendar', period: 'day', method: 'mean' } });
    assertBitwise(days.grid, [Date.UTC(2023, 0, 30), Date.UTC(2023, 0, 31), Date.UTC(2023, 1, 1)], 'days');
    assertBitwise(days.columns[0], [1, 1, 2], 'one value a day');
}

// ── Weeks start on Monday; years ───────────────────────────────────────────
{
    // 2024-01-01 is a Monday; start on Wednesday 2023-12-27.
    const wx = [];
    const wy = [];
    for (let t = Date.UTC(2023, 11, 27); t < Date.UTC(2024, 0, 15); t += DAY) { wx.push(t); wy.push(new Date(t).getUTCDay()); }
    const r = runResample({ columns: [Float64Array.from(wy)], time: datetime(wx), params: { gridMode: 'calendar', period: 'week', method: 'min' } });
    assertBitwise(r.grid, [Date.UTC(2023, 11, 25), Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 8)], 'weeks open on Monday');
    for (const t of r.grid) assert.equal(new Date(t).getUTCDay(), 1, 'a Monday');
    // Wed..Sun of the first week: getUTCDay 3,4,5,6,0 → min 0 (Sunday is in it).
    assertBitwise(r.columns[0], [0, 0, 0], 'a week runs Monday to Sunday');
    const firstWeekMean = runResample({ columns: [Float64Array.from(wy)], time: datetime(wx), params: { gridMode: 'calendar', period: 'week', method: 'mean' } }).columns[0][0];
    assert.equal(firstWeekMean, (3 + 4 + 5 + 6 + 0) / 5, 'the first week holds Wednesday to Sunday');

    const yx = [Date.UTC(1990, 5, 1), Date.UTC(1991, 0, 1), Date.UTC(1991, 11, 31, 23), Date.UTC(1993, 2, 1)];
    const yr = runResample({ columns: [Float64Array.from([1, 2, 4, 8])], time: datetime(yx), params: { gridMode: 'calendar', period: 'year', method: 'mean' } });
    assertBitwise(yr.grid, [Date.UTC(1990, 0, 1), Date.UTC(1991, 0, 1), Date.UTC(1992, 0, 1), Date.UTC(1993, 0, 1)], 'years');
    assertBitwise(yr.columns[0], [1, 3, NaN, 8], 'one value a year, 1992 empty');
    assert.deepEqual(yr.emptyCounts, [1]);
}

// ── The edges are the integral's ───────────────────────────────────────────
{
    const start = Date.UTC(1999, 10, 17, 13);
    for (const period of RESAMPLE_CALENDAR_PERIODS) {
        const layout = resampleGridLayout(start, start + 900 * DAY, { gridMode: 'calendar', period, method: 'mean' });
        assert.equal(resampleGridValue(layout, 0), utcPeriodStart(start, period), `${period}: the first period`);
        for (let i = 0; i + 1 < layout.count; i++) {
            assert.equal(resampleGridValue(layout, i + 1), utcPeriodEnd(resampleGridValue(layout, i), period), `${period}: period ${i} ends where ${i + 1} starts`);
        }
        assert.equal(resampleGridValue(layout, layout.count - 1), utcPeriodStart(start + 900 * DAY, period), `${period}: the last period holds the last sample`);
    }
}

// ── A chunk at a time, bit for bit ─────────────────────────────────────────
{
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    // Irregular, 1–9 h apart, over three years, with a repeated stamp now and
    // then, a 40-day hole and NaN.
    const cx = [];
    const ca = [];
    const cb = [];
    let t = Date.UTC(1987, 1, 26, 5, 17);
    for (let i = 0; i < 6000; i++) {
        if (i % 333 !== 50) t += Math.round((1 + random() * 8) * 3600e3);
        if (i === 3000) t += 40 * DAY;
        cx.push(t);
        ca.push(i % 41 === 3 ? NaN : Math.sin(i / 50) + random());
        cb.push(i % 7);
    }
    const X = Float64Array.from(cx);
    const A = Float64Array.from(ca);
    const B = Float64Array.from(cb);
    const cutPlans = [1, 2, 3, 7, 97, 1000, 5999, () => 1 + Math.floor(random() * 300)];
    let runs = 0;
    for (const period of RESAMPLE_CALENDAR_PERIODS) {
        for (const method of RESAMPLE_BIN_METHODS) {
            const params = { gridMode: 'calendar', period, method };
            const whole = runResample({ columns: [A, B], time: datetime(X), params });
            const { grid } = buildResampleGrid(X, params);
            assertBitwise(grid, whole.grid, `${period} ${method}: grid`);
            const layout = resampleGridLayout(X[0], X[X.length - 1], params, NaN, { maxPoints: Infinity });
            assert.equal(layout.count, grid.length);
            for (const plan of cutPlans) {
                const resampler = createResampler(layout, params, { columns: 2 });
                const ts = [];
                const as = [];
                const bs = [];
                const take = ({ t: tt, columns }) => { ts.push(...tt); as.push(...columns[0]); bs.push(...columns[1]); };
                for (let at = 0, k = 0; at < X.length; k++) {
                    const size = typeof plan === 'function' ? plan(k) : plan;
                    const to = Math.min(X.length, at + size);
                    take(resampler.push(X.subarray(at, to), [A.subarray(at, to), B.subarray(at, to)]));
                    at = to;
                }
                take(resampler.flush());
                const label = `${period} ${method} cut ${typeof plan === 'function' ? 'random' : plan}`;
                assertBitwise(ts, whole.grid, `${label}: grid`);
                assertBitwise(as, whole.columns[0], `${label}: a`);
                assertBitwise(bs, whole.columns[1], `${label}: b`);
                assert.deepEqual(resampler.report().emptyCounts, whole.emptyCounts, `${label}: empty counts`);
                runs++;
            }
        }
    }
    // A piece of the grid gives the whole grid's piece.
    const params = { gridMode: 'calendar', period: 'month', method: 'mean' };
    const whole = runResample({ columns: [A], time: datetime(X), params });
    const piece = resampleValues(A, X, whole.grid.subarray(5, 12), { ...params, closeLastBin: false });
    assertBitwise(piece.values, whole.columns[0].subarray(5, 12), 'a piece of the periods');
    console.log(`resample calendar: the chunked resampler matches the arrays bit for bit (${runs} runs)`);
}

// ── Refusals ───────────────────────────────────────────────────────────────
{
    const code = c => err => err?.code === c;
    for (const method of RESAMPLE_METHODS) {
        if (RESAMPLE_BIN_METHODS.has(method)) continue;
        const params = { gridMode: 'calendar', period: 'month', method };
        assert.throws(() => runResample({ columns: [Float64Array.from(y)], time: datetime(x), params }), code('dataToolResampleCalendarBinOnly'), `${method}: refused`);
        assert.throws(() => planResampleGrid({ span: 100 * DAY, first: x[0], params }), code('dataToolResampleCalendarBinOnly'), `${method}: the plan refuses`);
        assert.throws(() => resampleValues(y, x, [x[0]], params), code('dataToolResampleCalendarBinOnly'), `${method}: the values refuse`);
    }
    // Only a calendar axis has periods.
    assert.throws(() => runResample({ columns: [Float64Array.from(y)], time: { values: Float64Array.from(x), kind: 'numeric' }, params: { gridMode: 'calendar', period: 'month', method: 'mean' } }),
        code('dataToolResampleCalendarNotDatetime'));
    assert.throws(() => runResample({ columns: [Float64Array.from(y)], time: { values: null, kind: 'index' }, params: { gridMode: 'calendar', period: 'month', method: 'mean' } }),
        code('dataToolResampleCalendarNotDatetime'));
    // One period holds it all.
    assert.throws(() => runResample({ columns: [Float64Array.from([1, 2, 3])], time: datetime([Date.UTC(2020, 4, 2), Date.UTC(2020, 4, 9), Date.UTC(2020, 4, 30)]), params: { gridMode: 'calendar', period: 'month', method: 'mean' } }),
        code('dataToolResampleCalendarOnePeriod'));
    // Too many periods for memory; none for a lazy file.
    assert.throws(() => planResampleGrid({ span: 1000 * DAY, first: 0, params: { gridMode: 'calendar', period: 'day', method: 'mean' }, maxPoints: 500 }), code('dataToolResampleTooManyPoints'));
    assert.equal(planResampleGrid({ span: 1000 * DAY, first: 0, params: { gridMode: 'calendar', period: 'day', method: 'mean' }, maxPoints: Infinity }).count, 1001);
    // The period travels with the calendar grid only, and defaults to month.
    assert.equal(normalizeResampleParams({ gridMode: 'calendar', period: 'quarter' }).period, 'month');
    assert.equal(normalizeResampleParams({ gridMode: 'calendar', period: 'week' }).period, 'week');
    assert.ok(!('period' in normalizeResampleParams({ gridMode: 'step', period: 'week' })), 'no period on a uniform grid');
}

console.log('resample calendar tests passed');
