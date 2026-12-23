// The labels and the title of a date axis, fitted to the plot's room, for
// every plot of the app at once (src/vendor/plotly.js applies this to every
// layout it draws and every resize).
//
// A date label is two lines, the clock over the date. Plotly thins the labels
// of an automatic date axis, but down to 80 px a label on a wide axis and to
// five labels whatever the width: on two plots side by side a full date did
// not fit in that, so the labels turned 30 degrees, ran into the title and
// were cut at the bottom of the panel. Here such an axis is told how many
// labels it has room for (`nticks`, the most Plotly may draw).
//
// The X title sat against the second line, or over it: the fixed margin holds
// one line and a title. It gets a gap below the labels, and the margin may
// grow by what the labels need. The phone layout has its own, wider one
// (compact-plot-layout.js), applied before this.
//
// A generated calendar stepped below a millisecond is finer than a Plotly date,
// so the app names its ticks, also two lines ("00:00:00.0002<br>2024-01-01
// UTC"): of those, only as many are drawn as fit. Any other axis that names its
// own ticks is not touched: see axis-ticks.js.

import { fitAxisTicks } from './axis-ticks.js';

// A full date ("Jan 01, 2023", 68 px) and the air beside it, at the 11 px font
// of the plot builders; a date written in Chinese is wider.
export const DATE_TICK_LABEL_PX = 78;
export const DATE_TICK_LABEL_WIDE_PX = 100;
export const DATE_TITLE_STANDOFF = 6;

const LABEL_FONT = 11;
const X_AXIS_KEY = /^xaxis\d*$/;
const PLOTLY_MARGIN = 80;

// Room per character of a tick label at the 11 px font, and beside a label.
const CHAR_PX = 6.4;
const LABEL_AIR_PX = 10;

const isAutomaticDateAxis = axis => !!axis && typeof axis === 'object'
    && axis.type === 'date' && axis.tickmode !== 'array';

const isTwoLineTicks = texts => Array.isArray(texts) && texts.length > 0
    && texts.every(text => typeof text === 'string' && text.includes('<br>'));
const isNamedDateAxis = axis => !!axis && typeof axis === 'object'
    && axis.tickmode === 'array' && isTwoLineTicks(axis.ticktext);

/**
 * The most labels a date axis `width` px long may draw, or undefined where
 * Plotly's own number (one per 80 px, 5 to 10) already leaves them room.
 */
export function dateAxisTicks(width, fontSize = LABEL_FONT, labelPx = DATE_TICK_LABEL_PX) {
    if (!(width > 0)) return undefined;
    const automatic = Math.min(9, Math.max(4, width / 80)) + 1;
    const fits = Math.max(2, Math.floor(width / (labelPx * fontSize / LABEL_FONT)));
    return fits < automatic ? fits : undefined;
}

const axisWidth = (layout, axis, width) => {
    const [from, to] = Array.isArray(axis.domain) ? axis.domain : [0, 1];
    return (width - (layout.margin?.l ?? PLOTLY_MARGIN) - (layout.margin?.r ?? PLOTLY_MARGIN)) * (to - from);
};

const ticksFor = (layout, axis, width) => dateAxisTicks(
    axisWidth(layout, axis, width),
    axis.tickfont?.size ?? layout.font?.size ?? LABEL_FONT,
    /[\u4e00-\u9fff]/.test(axis.tickformat || '') ? DATE_TICK_LABEL_WIDE_PX : DATE_TICK_LABEL_PX,
);

// Of the two-line ticks an axis names, those that fit. All of them are kept
// beside, for a wider plot to draw them again.
const fitNamedTicks = (layout, axis, width, all) => {
    const lines = all.ticktext.flatMap(text => text.split('<br>'));
    const labelPx = Math.max(...lines.map(line => line.length)) * CHAR_PX + LABEL_AIR_PX;
    const fontSize = axis.tickfont?.size ?? layout.font?.size ?? LABEL_FONT;
    const { tickvals, ticktext } = fitAxisTicks(all.tickvals, all.ticktext, {
        sizePx: axisWidth(layout, axis, width),
        labelPx: labelPx * fontSize / LABEL_FONT,
    });
    return { tickvals, ticktext, _allDateTicks: all };
};

/** A layout with its date X axes fitted to a plot `width` px wide. */
export function fitDateAxes(layout, { width } = {}) {
    if (!layout || typeof layout !== 'object') return layout;
    let out = layout;
    for (const [key, axis] of Object.entries(layout)) {
        const named = isNamedDateAxis(axis);
        if (!X_AXIS_KEY.test(key) || !(named || isAutomaticDateAxis(axis))) continue;
        const fitted = { ...axis };
        if (named) {
            Object.assign(fitted, fitNamedTicks(layout, axis, width, { tickvals: axis.tickvals, ticktext: axis.ticktext }));
        } else {
            const nticks = ticksFor(layout, axis, width);
            if (nticks && axis.nticks == null) fitted.nticks = nticks;
        }
        if (axis.title?.text) {
            if (axis.title.standoff == null) fitted.title = { ...axis.title, standoff: DATE_TITLE_STANDOFF };
            // The height only: a label over the plot's side must not move it.
            if (axis.automargin == null) fitted.automargin = 'height';
        }
        if (out === layout) out = { ...layout };
        out[key] = fitted;
    }
    return out;
}

/**
 * The labels of a drawn plot, counted again for the width it has now: what of
 * them changes, as a relayout. Handed to Plotly rather than written in the
 * layout: a plot made before it is in the page has no width to count for, and
 * by the time it is counted Plotly may have sized it already, and then draws
 * its ticks again only for a relayout that names them.
 */
export function refitDateAxes(div) {
    const update = {};
    const layout = div?.layout;
    const width = div?.clientWidth;
    if (!layout || !(width > 0)) return update;
    for (const [key, axis] of Object.entries(layout)) {
        if (!X_AXIS_KEY.test(key)) continue;
        if (isNamedDateAxis(axis) && axis._allDateTicks) {
            const { tickvals, ticktext } = fitNamedTicks(layout, axis, width, axis._allDateTicks);
            if (tickvals.length === axis.tickvals.length && tickvals.every((value, i) => value === axis.tickvals[i])) continue;
            update[`${key}.tickvals`] = tickvals;
            update[`${key}.ticktext`] = ticktext;
        } else if (isAutomaticDateAxis(axis)) {
            const nticks = ticksFor(layout, axis, width) ?? null;
            if (nticks !== (axis.nticks ?? null)) update[`${key}.nticks`] = nticks;
        }
    }
    return update;
}

/** A relayout that names an X axis' two-line ticks, down to those that fit. */
export function fitDateTickUpdate(update, div) {
    const width = div?.clientWidth;
    if (!update || typeof update !== 'object' || !div?.layout || !(width > 0)) return update;
    let out = update;
    for (const key of Object.keys(update)) {
        const axisKey = key.endsWith('.ticktext') ? key.slice(0, -'.ticktext'.length) : '';
        const axis = div.layout[axisKey];
        if (!X_AXIS_KEY.test(axisKey) || !axis || !isTwoLineTicks(update[key])) continue;
        const fitted = fitNamedTicks(div.layout, axis, width, { tickvals: update[`${axisKey}.tickvals`], ticktext: update[key] });
        axis._allDateTicks = fitted._allDateTicks;
        if (out === update) out = { ...update };
        out[`${axisKey}.tickvals`] = fitted.tickvals;
        out[key] = fitted.ticktext;
    }
    return out;
}
