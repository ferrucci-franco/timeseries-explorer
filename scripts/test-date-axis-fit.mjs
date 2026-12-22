// The labels and title of a date axis fitted to the plot's room
// (utils/date-axis-fit.js). The drawing itself: e2e-date-axis-labels.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    dateAxisTicks, fitDateAxes, fitDateTickUpdate, refitDateAxes, DATE_TICK_LABEL_PX, DATE_TICK_LABEL_WIDE_PX, DATE_TITLE_STANDOFF,
} from '../src/utils/date-axis-fit.js';
import { compactPlotLayout, COMPACT_X_TITLE_STANDOFF } from '../src/utils/compact-plot-layout.js';

assert.equal(dateAxisTicks(1000), undefined, 'a wide axis keeps the number Plotly chooses');
assert.equal(dateAxisTicks(0), undefined, 'a plot not laid out yet is left alone');
for (let width = 160; width <= 1200; width += 7) {
    const count = dateAxisTicks(width) ?? Math.min(9, Math.max(4, width / 80)) + 1;
    assert.ok(width / count >= DATE_TICK_LABEL_PX * 0.9, `every label has its room at ${width} px (${count})`);
}
assert.equal(dateAxisTicks(60), 2, 'never fewer than two');
assert.ok(dateAxisTicks(430, 22) < dateAxisTicks(430, 11), 'a larger font takes more room');

const layout = () => ({
    font: { size: 11 }, margin: { l: 55, r: 15, t: 10, b: 46 },
    xaxis: { type: 'date', tickformat: '%H:%M\n%b %d, %Y', title: { text: 'time', font: { size: 10 } } },
    yaxis: { type: 'linear', title: { text: 'a' } },
});
const given = layout();
const fitted = fitDateAxes(given, { width: 500 });
assert.deepEqual(given, layout(), 'the layout given is not changed');
assert.equal(fitted.xaxis.nticks, Math.floor(430 / DATE_TICK_LABEL_PX));
assert.deepEqual(fitted.xaxis.title, { text: 'time', font: { size: 10 }, standoff: DATE_TITLE_STANDOFF });
assert.equal(fitted.xaxis.automargin, 'height', 'the margin grows down for the labels, never sideways');
assert.equal(fitted.yaxis, given.yaxis);

const chinese = layout();
chinese.xaxis.tickformat = '%H:%M\n%Y年%m月%d日';
assert.equal(fitDateAxes(chinese, { width: 500 }).xaxis.nticks, Math.floor(430 / DATE_TICK_LABEL_WIDE_PX));

const numeric = { ...layout(), xaxis: { type: 'linear', title: { text: 't' } } };
assert.equal(fitDateAxes(numeric, { width: 300 }), numeric, 'a numeric axis is left alone');
const named = { ...layout(), xaxis: { type: 'date', tickmode: 'array', tickvals: [], title: { text: 't' } } };
assert.equal(fitDateAxes(named, { width: 300 }), named, 'and so is one that names its own ticks');

const phone = fitDateAxes(compactPlotLayout(layout()), { width: 360 });
assert.equal(phone.xaxis.title.standoff, COMPACT_X_TITLE_STANDOFF, 'the phone layout keeps its own gap');
assert.equal(phone.xaxis.automargin, true);

// A drawn plot is counted again as a relayout: Plotly draws its ticks again
// for one that names them, not for a layout changed behind its back.
const div = { layout: fitted, clientWidth: 320 };
assert.deepEqual(refitDateAxes(div), { 'xaxis.nticks': Math.floor(250 / DATE_TICK_LABEL_PX) }, 'a narrower plot takes fewer');
div.layout.xaxis.nticks = 3;
assert.deepEqual(refitDateAxes(div), {}, 'nothing to say when nothing changed');
div.clientWidth = 1200;
assert.deepEqual(refitDateAxes(div), { 'xaxis.nticks': null }, 'and a wide one goes back to Plotly');
// Made before it is in the page: no width to count for, until it has one.
const early = { layout: fitDateAxes(layout(), { width: 0 }), clientWidth: 0 };
assert.equal('nticks' in early.layout.xaxis, false);
assert.deepEqual(refitDateAxes(early), {});
early.clientWidth = 430;
assert.equal(refitDateAxes(early)['xaxis.nticks'], dateAxisTicks(360), 'counted as soon as it is in the page');

// A calendar stepped below a millisecond names its own ticks: of the two-line
// ones only those that fit, and all of them again on a wider plot.
const ticktext = Array.from({ length: 7 }, (_, i) => `00:00:00.${i}000<br>2024-01-01 UTC`);
const tickvals = ticktext.map((_, i) => i / 10);
const fine = { ...layout(), xaxis: { type: 'linear', tickmode: 'array', tickvals, ticktext, title: { text: 't' } } };
const fineFitted = fitDateAxes(fine, { width: 500 });
assert.deepEqual(fineFitted.xaxis.tickvals, [0, 0.2, 0.4, 0.6]);
assert.equal(fineFitted.xaxis.ticktext.length, 4);
assert.equal(fineFitted.xaxis.title.standoff, DATE_TITLE_STANDOFF);
assert.equal(fineFitted.xaxis.automargin, 'height');
const fineDiv = { layout: fineFitted, clientWidth: 1200 };
assert.deepEqual(refitDateAxes(fineDiv), { 'xaxis.tickvals': tickvals, 'xaxis.ticktext': ticktext }, 'all of them where they fit');
fineDiv.clientWidth = 300;
const zoomed = { 'xaxis.tickmode': 'array', 'xaxis.tickvals': tickvals.map(v => v + 5), 'xaxis.ticktext': ticktext };
assert.equal(fitDateTickUpdate(zoomed, fineDiv)['xaxis.tickvals'].length, 2, 'a zoom names them again, for the width there is');
assert.equal(zoomed['xaxis.tickvals'].length, 7, 'the update given is not changed');
fineDiv.clientWidth = 1200;
assert.equal(refitDateAxes(fineDiv)['xaxis.tickvals'][0], 5, 'and a resize starts from those of the zoom');
const oneLine = { 'xaxis.tickvals': [1], 'xaxis.ticktext': ['1 h'] };
assert.equal(fitDateTickUpdate(oneLine, fineDiv), oneLine, 'other ticks pass through untouched');

const vendor = readFileSync(new URL('../src/vendor/plotly.js', import.meta.url), 'utf8');
assert.match(vendor, /const layoutFor = [^;]+fitDateAxes\(/, 'every plot drawn');
assert.match(vendor, /Plotly\.register\(\{ moduleType: 'apiMethod', name: 'relayout', fn: relayoutToSize \}\);/,
    'and every resize, Plotly’s own window listener included');
console.log('date axis fit: PASS');
