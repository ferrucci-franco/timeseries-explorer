// Pan, zoom and reset, with fingers (#110).
//
// Plotly gives a plot one drag gesture or the other, never both. Measured on a
// touch context, before any of this:
//
//   dragmode 'zoom' (Plotly's default)   dragmode 'pan'
//     one finger   zooms a box             one finger   pans
//     pinch        zooms                   pinch        does nothing at all
//     two fingers  zoom (read as a pinch)  two fingers  pan by one of them
//
// Borrowing `pan` for the length of a touch (#160) got one finger panning and
// two fingers pinching — but only when the two landed together. A second
// finger arriving late found Plotly already panning from the first, and the
// two handlers fought over the same axes: no pinch, and a pan full of jumps.
//
// So the plot now owns the whole gesture and Plotly is never told a touch
// happened. What this pins is the arithmetic and the wiring; the hand-shaped
// cases — a late second finger, a lifted one, a cancelled one — were measured
// in a browser and are listed in the pull request.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    PINCH_MAX_GESTURE_SCALE,
    PINCH_MIN_SEPARATION_PX,
    panZoomRange,
    pinchScaleUniform,
    pinchScales,
    zoomRangeAbout,
} from '../src/utils/pinch-zoom.js';
import {
    FOLLOW_UP_TAP_DISTANCE_PX,
    FOLLOW_UP_TAP_MS,
    QUICK_DOUBLE_TAP_MS,
    TOUCH_GESTURE_SLOP_PX,
    WINDOW_ZOOM_MIN_WIDTH_PX,
    gestureCentre,
    isFollowUpTap,
    movedBeyondSlop,
    touchGestureOwnsDrag,
    WINDOW_ZOOM_AXIS_LOCK_PX,
    windowZoomAxis,
    windowZoomRange,
    windowZoomTakesAxis,
    windowZoomYAxesAt,
} from '../src/utils/touch-plot-gestures.js';
import { rangeFromLinear, rangeToLinear } from '../src/ui/plot-touch-gestures.js';
import { panUnitsPerPixel } from '../src/ui/plot-3d-gestures.js';
import { zoomBoxFromPath } from '../src/ui/plot-zoom-box.js';

// ── Whose gesture is it ─────────────────────────────────────────────────────
assert.equal(touchGestureOwnsDrag('zoom'), true, 'the box zoom is the default nobody chose');
assert.equal(touchGestureOwnsDrag(undefined), true, 'and a plot that says nothing is in it');
assert.equal(touchGestureOwnsDrag(''), true);
assert.equal(touchGestureOwnsDrag('pan'), true, 'panning is what a finger was going to do anyway');
assert.equal(touchGestureOwnsDrag('select'), false, 'a mode someone chose is not a gesture to overrule');
assert.equal(touchGestureOwnsDrag('lasso'), false);
assert.equal(touchGestureOwnsDrag('drawrect'), false);

// ── Where the hand is ───────────────────────────────────────────────────────
assert.deepEqual(gestureCentre([{ x: 10, y: 20 }]), { x: 10, y: 20 }, 'one finger is its own centre');
assert.deepEqual(gestureCentre([{ x: 0, y: 0 }, { x: 10, y: 20 }]), { x: 5, y: 10 }, 'two is the midpoint');
assert.equal(gestureCentre([]), null, 'no fingers, no gesture');
assert.equal(gestureCentre(null), null);
assert.equal(gestureCentre([{ x: NaN, y: 1 }]), null, 'and nothing useful comes of a bad point');

// ── A tap is not a drag ─────────────────────────────────────────────────────
assert.equal(TOUCH_GESTURE_SLOP_PX, 6);
assert.equal(movedBeyondSlop([{ x: 0, y: 0 }], [{ x: 3, y: 3 }]), false,
    'a tap is never perfectly still, and this one still becomes a click');
assert.equal(movedBeyondSlop([{ x: 0, y: 0 }], [{ x: 10, y: 0 }]), true);
assert.equal(movedBeyondSlop([{ x: 0, y: 0 }], [{ x: 0, y: -10 }]), true, 'either way, either axis');
assert.equal(movedBeyondSlop([{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 0, y: 0 }, { x: 130, y: 0 }]), true,
    'one finger spreading is the hand moving');
assert.equal(movedBeyondSlop([{ x: 0, y: 0 }], [{ x: 20, y: 0 }], 50), false, 'the slop is a parameter');
assert.equal(movedBeyondSlop(null, null), false);

// ── How far the fingers spread ──────────────────────────────────────────────
const pair = (ax, ay, bx, by) => [{ x: ax, y: ay }, { x: bx, y: by }];
{
    // Horizontal spread: x zooms, y says nothing (the fingers are level).
    const scales = pinchScales(pair(100, 300, 200, 300), pair(50, 300, 250, 300));
    assert.equal(scales.x, 2, '100 px apart to 200 is twice as close a look');
    assert.equal(scales.y, null, 'and the amplitude axis was never part of the gesture');
}
{
    const scales = pinchScales(pair(100, 200, 100, 400), pair(100, 100, 100, 500));
    assert.equal(scales.y, 2, 'the same, the other way round');
    assert.equal(scales.x, null);
}
{
    const scales = pinchScales(pair(100, 100, 200, 200), pair(50, 50, 250, 250));
    assert.equal(scales.x, 2, 'a diagonal pinch is both');
    assert.equal(scales.y, 2);
}
{
    // Two fingers moving together, not spreading: no zoom — but the caller
    // still pans by the anchor, which is the gesture every map has.
    const scales = pinchScales(pair(100, 300, 200, 300), pair(200, 300, 300, 300));
    assert.equal(scales.x, 1, 'the separation did not change');
}
assert.equal(pinchScales(pair(0, 0, PINCH_MIN_SEPARATION_PX - 1, 0), pair(0, 0, 200, 0)).x, null,
    'two fingers side by side say nothing about that axis, whatever they do next');
assert.equal(pinchScales(pair(0, 0, 200, 0), pair(0, 0, PINCH_MIN_SEPARATION_PX - 1, 0)).x, null,
    'and neither does a pinch that closes to nothing');
assert.equal(pinchScales(pair(0, 0, 30, 0), pair(0, 0, 30000, 0)).x, PINCH_MAX_GESTURE_SCALE,
    'nonsense input is bounded');
assert.deepEqual(pinchScales(null, null), { x: null, y: null });

// ── Where the range ends up ─────────────────────────────────────────────────
assert.deepEqual(zoomRangeAbout([0, 10], 5, 2), [2.5, 7.5], 'zoom in about the middle');
assert.deepEqual(zoomRangeAbout([0, 10], 0, 2), [0, 5], 'about the left edge, which stays put');
assert.deepEqual(zoomRangeAbout([0, 10], 5, 0.5), [-5, 15], 'and out again');
assert.equal(zoomRangeAbout([5, 5], 5, 2), null, 'a range of no width has nothing to scale');
assert.equal(zoomRangeAbout([0, 10], NaN, 2), null);

// One finger is a pinch that does not spread: scale 1, same formula.
assert.deepEqual(panZoomRange([0, 10], 5, 0.5, 1), [0, 10], 'not moved, not scaled');
assert.deepEqual(panZoomRange([0, 10], 5, 0.25, 1), [2.5, 12.5],
    'the value the finger holds moved a quarter of the way in, so the view moved with it');
assert.deepEqual(panZoomRange([0, 10], 5, 0.5, 2), [2.5, 7.5], 'pinch about a still centre');
assert.deepEqual(panZoomRange([0, 10], 2, 0, 2), [2, 7], 'and a pinch that also slides');
assert.equal(panZoomRange([0, 10], 5, 0.5, 0), null, 'a scale of nothing is not a scale');

// ── Wired in once, for every plot the app makes ─────────────────────────────
const vendor = readFileSync(new URL('../src/vendor/plotly.js', import.meta.url), 'utf8');
assert.match(vendor, /Plotly\.newPlot = \(div, data, layout, \.\.\.rest\) => nativeNewPlot\(div, (?:fillReadouts\(data(?:, div)?\)|data), layoutFor\(layout(?:, div)?\), \.\.\.rest\)\s*(?:\.then\(drawn => unsqueeze\(drawn, div\)\)\s*)?\.then\(drawn => withTouchGestures\(drawn, div\)\);/,
    'a plot created with newPlot gets the gestures');
assert.match(vendor, /Plotly\.react = \(div, data, layout, \.\.\.rest\) => nativeReact\(div, (?:fillReadouts\(data(?:, div)?\)|data), layoutFor\(layout(?:, div)?\), \.\.\.rest\)\s*(?:\.then\(drawn => unsqueeze\(drawn, div\)\)\s*)?\.then\(drawn => withTouchGestures\(drawn, div\)\);/,
    'and so does a pane that only ever exists through react, which is how the analysis panes redraw');
assert.doesNotMatch(vendor, /dragmode/, 'nothing about the drag mode is written into a layout any more');

const installer = readFileSync(new URL('../src/ui/plot-touch-gestures.js', import.meta.url), 'utf8');
assert.match(installer, /if \(!div \|\| div\._touchGesturesInstalled \|\| !isTouchCapable\(\)\) return false;/,
    'installed once per plot, on any device that has a finger — a touch screen with a mouse has both');
assert.doesNotMatch(installer, /pointer: coarse/, 'which is the question the first attempt got wrong');
assert.doesNotMatch(installer, /dragmode = /,
    'and the second one borrowed a drag mode from Plotly, which is what the two handlers then fought over');
assert.match(installer, /const onPlotSurface = \(target\) => typeof target\?\.closest === 'function' && !!target\.closest\('\.draglayer'\);/,
    'only touches on the plot itself: the legend and the modebar keep their taps');
assert.match(installer, /\.filter\(touch => onPlotSurface\(touch\.target\)\)/,
    'a finger resting elsewhere on the page is not part of this gesture');
assert.match(installer, /\.slice\(0, 2\)/, 'and a third one — a palm on the bezel — is not either');
assert.match(installer, /gesture = baseline\(points, gesture\?\.moved \?\? false\);/,
    'a finger arriving starts the gesture again from where the plot is now, however late it is');
assert.match(installer, /if \(points\.length !== gesture\.points\.length\) \{ gesture = baseline\(points, gesture\.moved\); return; \}/,
    'and so does one leaving');
assert.match(installer, /gesture = points\.length \? baseline\(points, moved\) : null;/,
    'a cancelled touch leaves the rest of the hand on the glass');
assert.match(installer, /if \(!gesture\.moved && !movedBeyondSlop\(gesture\.points, points\)\) return;/,
    'a tap is left alone, so it still reaches Plotly as a click');
assert.match(installer, /const scales = points\.length === 2\s*\? \(div\._touchUniformPinch === true \? pinchScaleUniform : pinchScales\)\(gesture\.points, points\)\s*: \{ x: 1, y: 1 \};/,
    'one finger is the same arithmetic with nothing to scale; a map pinches both axes alike');
// A map keeps equal degrees on both axes (scaleanchor, constrain 'domain'):
// scaled per axis, Plotly shrank the drawing to keep the proportion, a
// little more at every pinch. One factor, the spread of the fingers.
{
    const start = [{ x: 100, y: 100 }, { x: 200, y: 110 }];
    const spread = [{ x: 50, y: 95 }, { x: 250, y: 115 }];
    const uniform = pinchScaleUniform(start, spread);
    assert.equal(uniform.x, uniform.y, 'one scale for both axes');
    assert.ok(Math.abs(uniform.x - Math.hypot(200, 20) / Math.hypot(100, 10)) < 1e-12, 'the ratio of the distances between the fingers');
    assert.deepEqual(pinchScaleUniform([{ x: 0, y: 0 }, { x: 5, y: 5 }], spread), { x: null, y: null }, 'fingers too close say nothing');
    assert.notEqual(pinchScales(start, spread).y, uniform.y, 'where pinchScales would have scaled the axes apart');
}
assert.match(installer, /if \(div\._touchOwnsEveryDrag !== true && !touchGestureOwnsDrag\(div\._fullLayout\?\.dragmode\)\)/,
    'a plot can keep finger pan and pinch whatever its dragmode (the map in Region draws with the mouse)');
// The map's region tool: tap, then touch again and drag, draws a rectangle
// handed to the plot in data units, not a zoom.
assert.match(installer, /const box = options\?\.box === true && typeof options\.onBox === 'function';/, 'a plot asks for a box');
assert.match(installer, /if \(selection\.box\) \{[\s\S]*?selection\.options\.onBox\(\{ x0: x\(from\.x\), x1: x\(to\.x\), y0: y\(from\.y\), y1: y\(to\.y\) \}\);/,
    'and gets its corners, not a relayout');
assert.match(installer, /followUp = \{ x: point\.x, y: point\.y, gap: time - lastTap\.time, options \};/, 'the second touch remembers what the plot asked for');
assert.match(installer, /div\.addEventListener\('touchstart', onTouchStart, \{ capture: true, passive: false \}\);/,
    'in the capture phase, before Plotly sees any of it');
assert.match(installer, /put\('yaxis2', y2, gesture\.ranges\.y2, gesture\.anchors\.y2, scales\.y, true\);/,
    'the right-hand axis is under the same fingers as the left one');
assert.match(installer, /requestAnimationFrame\(apply\)/, 'and the plot is asked to redraw once a frame, not once an event');

// Something else on the plot can want the touch: a finger that landed on a
// measurement cursor is grabbing it (see methods/interaction-methods.js).
assert.match(installer, /if \(spokenFor\(div, event\)\) \{/, 'the plot asks before it pans');
assert.match(installer, /export function claimTouchGestures\(div, claim\) \{/,
    'and more than one thing can answer: the cursors and the analysis band are both drags of their own');
assert.match(installer, /const claims = div\._touchGestureClaims \|\| \(div\._touchGestureClaims = new Set\(\)\);/);
assert.match(installer, /claimed = true;/, 'and stands aside for the whole touch, not just its first event');
assert.match(installer, /if \(claimed\) return;/,
    'without stopping it: the drag that claimed it follows the finger on document listeners');
assert.match(installer, /if \(\(event\.touches\?\.length \|\| 0\) === 0\) claimed = false;/,
    'and takes it back when the last finger lifts');

// The hover label a tap leaves behind, which nothing on a touch screen ever
// clears, and which a redraw brings back in the middle of a gesture.
assert.match(installer, /div\.classList\.add\(GESTURE_CLASS\);/, 'a moving gesture hides the hover label');
assert.match(installer, /if \(moved\) clearPlotHover\(div, plotly\);/, 'and clears it when it is over');
assert.match(installer, /div\._fullLayout\._hoversubplot = null;/,
    'for good: Plotly redraws the last label after every redraw until a mouseout, which a finger never sends');
assert.doesNotMatch(installer, /if \(!moved\) plotly/, 'a tap is left to put one there, which is how a finger reads a value');

// ── Every kind of axis moves, the calendar one included ─────────────────────
// Plotly keeps a date axis's range as strings. Read as numbers they were NaN,
// every x update was dropped, and on a file with calendar time a finger moved
// the amplitude and nothing else: no sideways pan, no horizontal pinch.
const hour = 3600e3;
const dateAxis = {
    range: ['1970-01-01', '1970-01-05 03:00'],
    r2l: (v) => Date.parse(`${String(v).replace(' ', 'T')}Z`),
    l2r: (ms) => `ms:${ms}`,
};
assert.deepEqual(rangeToLinear(dateAxis), [0, 99 * hour], 'a date range is read in ms');
const panned = panZoomRange(rangeToLinear(dateAxis), 0, 0.25, 1);
assert.deepEqual(rangeFromLinear(dateAxis, panned), [`ms:${-24.75 * hour}`, `ms:${74.25 * hour}`],
    'and written back the way the axis keeps it');
assert.deepEqual(rangeToLinear({ range: [-1, 2] }), [-1, 2], 'a plain numeric range is itself');
assert.deepEqual(rangeFromLinear({ range: [-1, 2] }, [0, 1]), [0, 1]);
assert.equal(rangeToLinear({ range: ['not a date', 'either'], r2l: () => NaN }), null,
    'and one that cannot be read is left alone');
assert.equal(rangeToLinear({}), null);
assert.match(installer, /if \(typeof axis\.p2l === 'function'\) return Number\(axis\.p2l\(local\)\);/,
    'the anchor is linearised too: p2c answers in data values on a log axis, not the log10 its range is in');
assert.match(installer, /ranges: \{ x: rangeToLinear\(x\), y: rangeToLinear\(y\), y2: rangeToLinear\(y2\) \},/);
assert.match(installer, /update\[`\$\{key\}\.range`\] = rangeFromLinear\(axis, next\);/);

// The browser must not be able to claim the gesture first: that is what made a
// late second finger arrive as a touchcancel instead of a pinch.
const content = readFileSync(new URL('../src/styles/content.css', import.meta.url), 'utf8');
assert.match(content, /\.js-plotly-plot \{\s+touch-action: none;/,
    'every plot tells the browser it has no gesture of its own here');
assert.match(content, /\.js-plotly-plot\.touch-gesture \.hoverlayer \{\s+display: none;/,
    'and hides the label left over from the last tap while it is being moved');

const translations = readFileSync(new URL('../src/i18n/translations.js', import.meta.url), 'utf8');
for (const line of translations.split('\n')) {
    if (!line.trim().startsWith('touchHintZoom:')) continue;
    assert.doesNotMatch(line, /zoom into a range|zoomer sur une plage|acercarte a un rango|zoomare su un intervallo/,
        'the hint no longer describes the gesture one finger used to have');
}

// ── A slow double tap draws a window ────────────────────────────────────────
{
    const tap = { time: 1000, x: 100, y: 200 };
    assert.equal(isFollowUpTap(tap, { time: 1400, x: 110, y: 205 }), true, 'a second touch soon after, close by, follows the tap');
    assert.equal(isFollowUpTap(tap, { time: 1000 + FOLLOW_UP_TAP_MS + 1, x: 100, y: 200 }), false, 'too late is a new touch');
    assert.equal(isFollowUpTap(tap, { time: 1200, x: 100 + FOLLOW_UP_TAP_DISTANCE_PX + 5, y: 200 }), false, 'too far is a new touch');
    assert.equal(isFollowUpTap(tap, { time: 900, x: 100, y: 200 }), false, 'and time does not run backwards');
    assert.equal(isFollowUpTap(null, { time: 1200, x: 100, y: 200 }), false, 'nothing to follow');
    assert.ok(QUICK_DOUBLE_TAP_MS < FOLLOW_UP_TAP_MS, 'a quick double tap (the reset) fits inside the window a slow one has');

    const p2l = (px) => px / 10;
    assert.deepEqual(windowZoomRange(50, 150, p2l), [5, 15], 'the window, in the axis units');
    assert.deepEqual(windowZoomRange(150, 50, p2l), [5, 15], 'drawn either way');
    assert.equal(windowZoomRange(100, 100 + WINDOW_ZOOM_MIN_WIDTH_PX - 1, p2l), null, 'a slip is not a zoom');
    assert.equal(windowZoomRange(NaN, 100, p2l), null);
    assert.deepEqual(windowZoomRange(0, 100, px => 100 - px), [0, 100], 'an axis running the other way still gives lowest first');
}
assert.match(installer, /div\._touchWindowZoom/, 'only where a plot asks for it');
assert.match(installer, /update\['xaxis\.range'\] = rangeFromLinear\(xa, range\);/, 'sideways, it zooms the horizontal axis');
// Up or down, the same window is a span of Y — and of the right-hand axis,
// which shares the plot's height.
assert.equal(windowZoomAxis(80, 10), 'x', 'sideways is X');
assert.equal(windowZoomAxis(-80, 30), 'x');
assert.equal(windowZoomAxis(10, 80), 'y', 'up or down is Y');
assert.equal(windowZoomAxis(20, -60), 'y');
assert.equal(windowZoomAxis(0, 0), 'x', 'before it moves, X, as it always was');
// The rule is Plotly's own for a mouse, with a finger's threshold: less than
// 32 px up or down it is a span of X, less than 32 px sideways a span of Y,
// more both ways a rectangle of exactly what was dragged.
assert.equal(WINDOW_ZOOM_AXIS_LOCK_PX, 32);
assert.ok(WINDOW_ZOOM_AXIS_LOCK_PX > 20, 'a finger gets more than the 20 px Plotly gives a mouse');
assert.ok(WINDOW_ZOOM_AXIS_LOCK_PX >= 2 * WINDOW_ZOOM_MIN_WIDTH_PX, 'and a rectangle is never a slip');
{
    const T = WINDOW_ZOOM_AXIS_LOCK_PX;
    // A drag along a line, with the wobble of a finger: the line.
    for (const [dx, dy] of [[80, 0], [200, 10], [400, 25], [600, T - 1], [T, 0], [1500, 31]]) assert.equal(windowZoomAxis(dx, dy), 'x', `${dx} across, ${dy} down: a span of X`);
    for (const [dx, dy] of [[0, 80], [10, 200], [25, 400], [T - 1, 600], [0, T], [31, 1500]]) assert.equal(windowZoomAxis(dx, dy), 'y', `${dx} across, ${dy} down: a span of Y`);
    // A rectangle of any shape: square, tall and narrow, wide and flat. (By
    // its angle, the last two were a span of one axis: 5° and 85°.)
    for (const [dx, dy] of [[T, T], [100, 100], [40, 400], [T, 900], [400, 40], [900, T], [60, 35], [35, 60]]) {
        assert.equal(windowZoomAxis(dx, dy), 'xy', `${dx} across, ${dy} down: a rectangle`);
    }
    // On either side of the threshold.
    assert.equal(windowZoomAxis(300, T - 0.5), 'x');
    assert.equal(windowZoomAxis(300, T), 'xy');
    assert.equal(windowZoomAxis(T - 0.5, 300), 'y');
    assert.equal(windowZoomAxis(T, 300), 'xy');
    // Whichever way it is drawn: left, right, up, down.
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        assert.equal(windowZoomAxis(80 * sx, 10 * sy), 'x');
        assert.equal(windowZoomAxis(60 * sx, 60 * sy), 'xy', 'across is both');
        assert.equal(windowZoomAxis(40 * sx, 300 * sy), 'xy', 'tall and narrow is both');
        assert.equal(windowZoomAxis(10 * sx, 80 * sy), 'y');
    }
    // No memory: the same point is the same answer however the finger got
    // there, so the window drawn is the one a release zooms to.
    assert.equal(windowZoomAxis(100, 5), 'x');
    assert.equal(windowZoomAxis(100, 80), 'xy', 'a drag that set off sideways and swung down is a rectangle');
    assert.equal(windowZoomAxis(20, 100), 'y', 'and one that came back under the start is a span of Y');
    // A short drag, under the threshold both ways, is read by its longer side.
    assert.equal(windowZoomAxis(25, 12), 'x');
    assert.equal(windowZoomAxis(12, 25), 'y');
    assert.equal(windowZoomAxis(20, 20), 'x', 'a tie is X');
    // Shorter than a slip both ways there is no direction to read: X, which zooms nothing.
    assert.equal(windowZoomAxis(4, 6), 'x');
    assert.equal(windowZoomAxis(0, WINDOW_ZOOM_MIN_WIDTH_PX - 1), 'x');
    assert.equal(windowZoomAxis(0, WINDOW_ZOOM_MIN_WIDTH_PX), 'y');
    // A subplot whose y axis takes no window: X whichever way the finger goes.
    assert.equal(windowZoomAxis(10, 80, { allowY: false }), 'x');
    assert.equal(windowZoomAxis(60, 60, { allowY: false }), 'x');
    assert.equal(windowZoomAxis(40, 400, { allowY: false }), 'x');
    assert.equal(windowZoomAxis(NaN, undefined), 'x');
}
// ── A mouse's zoom box is drawn like a finger's window ──────────────────────
// Plotly's path is the plotting area, then the box cut out of it
// (ui/plot-zoom-box.js): what the band laid over it is, and which edges it has.
{
    const area = 'M0,0H800V400H0V0';
    assert.equal(zoomBoxFromPath(`${area}Z`), null, 'no box yet');
    assert.equal(zoomBoxFromPath(`${area}M120,400v0h0v-0h-0Z`), null, 'a drag still too short has no box');
    assert.deepEqual(zoomBoxFromPath(`${area}M120,0v400h260v-400h-260Z`), { left: 120, top: 0, width: 260, height: 400, axis: 'x' }, 'as tall as the area: a span of X');
    assert.deepEqual(zoomBoxFromPath(`${area}M0,90v130h800v-130h-800Z`), { left: 0, top: 90, width: 800, height: 130, axis: 'y' }, 'as wide as the area: a span of Y');
    assert.deepEqual(zoomBoxFromPath(`${area}M120.5,90.25v130.5h260v-130.5h-260Z`), { left: 120.5, top: 90.25, width: 260, height: 130.5, axis: 'xy' }, 'anything else: a rectangle');
    assert.deepEqual(zoomBoxFromPath(`${area}M0,0v400h800v-400h-800Z`).axis, 'xy', 'the whole area is a rectangle');
    assert.equal(zoomBoxFromPath('M250,250L300,200A70,70 0 0,1 320,260Z'), undefined, 'a path that is not a cartesian box is left to Plotly');
    assert.equal(zoomBoxFromPath(''), undefined);
    assert.equal(zoomBoxFromPath(null), undefined);
    const look = readFileSync(new URL('../src/ui/plot-zoom-box.js', import.meta.url), 'utf8');
    assert.match(look, /const BAND_CLASS = 'touch-window-zoom-band';/, 'the band is the touch window\'s: one element, one set of styles');
    assert.doesNotMatch(look, /relayout|preventDefault|stopPropagation/, 'and the zoom itself stays Plotly\'s: nothing is asked of it, nothing is kept from it');
    assert.match(content, /\.zoom-box-look \.js-plotly-plot \.zoomlayer \.zoombox,\s+\.zoom-box-look \.js-plotly-plot \.zoomlayer \.zoombox-corners \{\s+visibility: hidden;/, 'Plotly\'s own drawing is hidden only while ours is installed');
    const vendor = readFileSync(new URL('../src/vendor/plotly.js', import.meta.url), 'utf8');
    assert.match(vendor, /installZoomBoxLook\(\);/, 'installed with Plotly, for every plot');
}
// Which y axes a window may zoom, and which are under the finger.
{
    const p2l = px => px;
    const left = { _offset: 20, _length: 200, type: 'linear', p2l };
    const right = { _offset: 20, _length: 200, type: 'log', overlaying: 'y', p2l };
    const lanes = { _offset: 240, _length: 60, type: 'linear', fixedrange: true, p2l };
    const names = { _offset: 20, _length: 200, type: 'category', p2l };
    assert.equal(windowZoomTakesAxis(left), true);
    assert.equal(windowZoomTakesAxis(right), true, 'a log axis is zoomed in its own units');
    assert.equal(windowZoomTakesAxis({ ...left, type: 'date' }), true);
    assert.equal(windowZoomTakesAxis(lanes), false, 'an axis the plot holds still is left alone');
    assert.equal(windowZoomTakesAxis(names), false, 'a span of names is not a zoom');
    assert.equal(windowZoomTakesAxis({ ...left, type: 'multicategory' }), false);
    assert.equal(windowZoomTakesAxis({ ...left, p2l: undefined }), false);
    assert.equal(windowZoomTakesAxis({ ...left, _length: 0 }), false);
    assert.equal(windowZoomTakesAxis(null), false);
    const axes = [{ key: 'yaxis', axis: left }, { key: 'yaxis2', axis: right }, { key: 'yaxis3', axis: lanes }];
    assert.deepEqual(windowZoomYAxesAt(axes, 100).map(a => a.key), ['yaxis', 'yaxis2'], 'the left axis and the right one laid over it');
    assert.deepEqual(windowZoomYAxesAt(axes, 260).map(a => a.key), ['yaxis3'], 'a subplot below is its own');
    assert.deepEqual(windowZoomYAxesAt(axes, 230), [], 'the gap between two subplots is nobody’s');
    assert.deepEqual(windowZoomYAxesAt(axes, 20).map(a => a.key), ['yaxis', 'yaxis2'], 'its edge is still in');
    assert.deepEqual(windowZoomYAxesAt(axes, NaN), []);
    assert.deepEqual(windowZoomYAxesAt(null, 100), []);
    // Each by its own scale: the same band of pixels, worth what each axis says.
    assert.deepEqual(windowZoomRange(50, 150, px => 10 - px / 20), [2.5, 7.5]);
    assert.deepEqual(windowZoomRange(50, 150, px => 3 - px / 100), [1.5, 2.5]);
}
assert.match(installer, /const ys = under\.filter\(\(\{ axis \}\) => windowZoomTakesAxis\(axis\)\);/, 'Y is the zoomable y axes of the subplot under the finger');
assert.match(installer, /allowY: ys\.length > 0/, 'and X alone where there is none');
assert.match(installer, /update\[`\$\{key\}\.range`\] = rangeFromLinear\(ya, range\);/, 'each y axis by its own scale');
assert.match(installer, /if \(selection\.box\) \{[\s\S]{0,700}selection\.options\.onBox\(/, 'a plot that asks for a box still gets its box');

// ── Two fingers pan a 3D scene: how far per pixel ───────────────────────────
// Read off the projection, so what is under the fingers stays under them.
assert.equal(panUnitsPerPixel({ ortho: true, projectionYScale: 0.5, distance: 9, heightPx: 400 }), 0.01,
    'orthographic: the visible height (2 / P[5]) over the pixels, whatever the distance');
assert.equal(panUnitsPerPixel({ ortho: false, projectionYScale: 2, distance: 4, heightPx: 400 }), 0.01,
    'perspective: the visible height at the centre\'s depth (2·d / P[5]) over the pixels');
assert.equal(panUnitsPerPixel({ ortho: false, projectionYScale: 2, distance: 8, heightPx: 400 }), 0.02, 'twice as far, twice as much');
assert.equal(panUnitsPerPixel({ ortho: true, projectionYScale: 0, distance: 1, heightPx: 400 }), 0, 'no projection yet: no pan');
assert.equal(panUnitsPerPixel({ ortho: true, projectionYScale: 1, distance: 1, heightPx: 0 }), 0);

console.log('Touch plot-gesture checks passed.');
