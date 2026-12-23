// What a finger means on a plot, and when the plot stops asking Plotly.
//
// Plotly answers "what does a drag do" for a whole plot at once, with one
// layout attribute: `zoom` draws a rectangle, `pan` moves the view. With a
// mouse the box is the better default, because panning is a modebar click
// away. With a finger there is no second button, and a plot left in `zoom`
// cannot be panned at all.
//
// Two attempts at borrowing Plotly's `pan` for the length of a touch got this
// far and no further:
//
//   * #110 asked the DEVICE — `(pointer: coarse)` — which left out every touch
//     screen with a mouse beside it, and was undone by the next Plotly.react.
//   * #160 asked the GESTURE and borrowed the mode as the finger landed. One
//     finger panned, and two fingers pinched — but only when they landed
//     together. A second finger arriving even slightly late found Plotly
//     already panning from the first one, and the two handlers fought: the
//     pinch was not recognised and the pan glitched.
//
// So the plot no longer hands the gesture to Plotly at all. A touch that lands
// on the plot surface is the app's, start to finish: one finger pans, two
// pinch, and the arithmetic is the same either way (utils/pinch-zoom.js). The
// hand can change mid-gesture — a second finger arriving a second later, one
// of them lifting — and the gesture simply starts again from where the plot is
// now, so there is no moment at which the fingers have to agree.
//
// What is still Plotly's: a tap, which becomes a click, and two taps, which
// become its own reset. Those are not drags and nothing here touches them.

/** How far a finger may wander before the touch is a drag and not a tap. */
export const TOUCH_GESTURE_SLOP_PX = 6;

/**
 * Is this plot's drag mode ours to take over?
 *
 * `zoom` is the default nobody chose, and `pan` is what a finger wants anyway.
 * `select`, `lasso` and the drawing modes are deliberate answers to the same
 * question, and a gesture is not the place to overrule them.
 *
 * @param {string|undefined} dragmode
 * @returns {boolean}
 */
export function touchGestureOwnsDrag(dragmode) {
    if (!dragmode) return true;
    return dragmode === 'zoom' || dragmode === 'pan';
}

/**
 * The point a gesture is about: one finger, or the midpoint of two.
 *
 * @param {Array<{x: number, y: number}>} points
 * @returns {{x: number, y: number}|null}
 */
export function gestureCentre(points) {
    if (!Array.isArray(points) || points.length === 0) return null;
    let sumX = 0;
    let sumY = 0;
    for (const point of points) {
        sumX += Number(point?.x);
        sumY += Number(point?.y);
    }
    const centre = { x: sumX / points.length, y: sumY / points.length };
    return Number.isFinite(centre.x) && Number.isFinite(centre.y) ? centre : null;
}

/**
 * Has the hand moved far enough to mean it?
 *
 * A tap is never perfectly still, and a touch that has not travelled this far
 * is left alone so it can still become a click — which is how a cursor is
 * placed and how Plotly's own double-tap reset is recognised.
 *
 * @param {Array<{x: number, y: number}>} from where the fingers landed
 * @param {Array<{x: number, y: number}>} to where they are now
 * @param {number} [slop]
 * @returns {boolean}
 */
export function movedBeyondSlop(from, to, slop = TOUCH_GESTURE_SLOP_PX) {
    if (!Array.isArray(from) || !Array.isArray(to)) return false;
    const count = Math.min(from.length, to.length);
    for (let i = 0; i < count; i += 1) {
        const dx = Number(to[i]?.x) - Number(from[i]?.x);
        const dy = Number(to[i]?.y) - Number(from[i]?.y);
        if (Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) > slop) return true;
    }
    return false;
}

// ── Window zoom: a slow double tap ──────────────────────────────────────────
//
// A mouse draws a box to zoom; a finger pans instead, so the box needs a
// gesture of its own. It starts with a tap and a second touch soon after,
// close to the first:
//
//   second touch drags or is held   the drag draws the window at once
//   second touch is a slow tap      the plot waits for one drag to draw it
//   second touch is a quick tap     Plotly's own double-tap reset, as before
//
// Which way the drag goes says what the window is — a span of X, a span of Y,
// or a rectangle of both: see windowZoomAxis below for the rule.

/** The longest a touch may last and still be a tap. */
export const TAP_MAX_DURATION_MS = 350;
/** How soon after a tap a second touch still belongs to it. */
export const FOLLOW_UP_TAP_MS = 700;
/** How far from the first tap the second may land. */
export const FOLLOW_UP_TAP_DISTANCE_PX = 60;
/** Faster than this, two taps are Plotly's double click: its reset. */
export const QUICK_DOUBLE_TAP_MS = 300;
/** A second touch held this long starts the window without moving. */
export const WINDOW_ZOOM_HOLD_MS = 280;
/** After a slow double tap, how long the plot waits for the drag. */
export const WINDOW_ZOOM_ARMED_MS = 4000;
/** A window narrower than this is a slip, not a zoom. */
export const WINDOW_ZOOM_MIN_WIDTH_PX = 10;

/**
 * Does this touch follow the last tap closely enough to be its second?
 *
 * @param {{time: number, x: number, y: number}|null} lastTap
 * @param {{time: number, x: number, y: number}} touch
 * @returns {boolean}
 */
export function isFollowUpTap(lastTap, touch) {
    if (!lastTap || !touch) return false;
    const gap = Number(touch.time) - Number(lastTap.time);
    if (!Number.isFinite(gap) || gap < 0 || gap > FOLLOW_UP_TAP_MS) return false;
    const distance = Math.hypot(Number(touch.x) - Number(lastTap.x), Number(touch.y) - Number(lastTap.y));
    return Number.isFinite(distance) && distance <= FOLLOW_UP_TAP_DISTANCE_PX;
}

/**
 * The range a finger drew along one axis, in the axis's own linear units.
 *
 * @param {number} fromPx where the window started, in pixels along the axis
 * @param {number} toPx where it ends
 * @param {(pixel: number) => number} pixelToLinear the axis's p2l
 * @returns {[number, number]|null} lowest first; null for a slip
 */
// What a window drag means, read from the drag itself: how far the finger is
// now from where it came down, sideways and up or down, in pixels. It is the
// rule of Plotly's own box zoom with a mouse, with a threshold a finger's
// size:
//
//   - less than WINDOW_ZOOM_AXIS_LOCK_PX (32 px) up or down: 'x', a span of X
//     (a band the plot's height), however far it went sideways;
//   - less than 32 px sideways: 'y', a span of Y (a band the plot's width);
//   - 32 px or more both ways: 'xy', a rectangle of exactly what was dragged,
//     which zooms both — tall and narrow, wide and flat, whatever its shape.
//     (An angle, as this once was, asked for a box about as wide as tall.)
//   - less than 32 px both ways, the drag is short and is read by its longer
//     side: X unless it went further up or down than sideways.
//
// Why 32 px. Plotly gives a mouse 20. A fingertip on glass is 8 to 10 mm
// across, 32 to 40 CSS pixels (a CSS pixel is 1/96 in), and a finger drawn
// along a line strays from it by a part of its own width, where a mouse
// strays by a few pixels: 32 px, one fingertip, is the least that keeps a
// drag meant as a line a line, and the smallest side a rectangle can then
// have is about the size of the finger that draws it.
//
// It is read again at every move and never remembered: the answer depends on
// nothing but where the finger is now, so the window drawn is at every moment
// the one a release would zoom to, and a hand that set off one way can still
// swing to another. A span shorter than a slip (WINDOW_ZOOM_MIN_WIDTH_PX)
// zooms nothing on release, whatever its direction. With `allowY` false —
// nothing under the finger has a y axis a window can zoom — it is 'x'
// whichever way the finger goes.
export const WINDOW_ZOOM_AXIS_LOCK_PX = 32;

/**
 * @param {number} dx pixels moved sideways since the window started
 * @param {number} dy pixels moved up or down
 * @param {{allowY?: boolean}} [options]
 * @returns {'x'|'y'|'xy'}
 */
export function windowZoomAxis(dx, dy, { allowY = true } = {}) {
    const across = Math.abs(Number(dx) || 0);
    const along = Math.abs(Number(dy) || 0);
    // Shorter than a slip both ways there is nothing to read yet: X, as the
    // window always started, which zooms nothing.
    if (!allowY || (across < WINDOW_ZOOM_MIN_WIDTH_PX && along < WINDOW_ZOOM_MIN_WIDTH_PX)) return 'x';
    const flat = along < WINDOW_ZOOM_AXIS_LOCK_PX;
    const narrow = across < WINDOW_ZOOM_AXIS_LOCK_PX;
    if (flat && narrow) return along > across ? 'y' : 'x';
    if (flat) return 'x';
    if (narrow) return 'y';
    return 'xy';
}

/**
 * Can a window zoom this y axis? Not one the plot holds still (`fixedrange`:
 * the calendar heatmap's rows, the lanes of the state bands), and not one of
 * names rather than numbers (a category axis): a span of those is not a zoom.
 *
 * @param {object|null|undefined} axis a Plotly full-layout axis
 * @returns {boolean}
 */
export function windowZoomTakesAxis(axis) {
    if (!axis || axis.fixedrange === true) return false;
    if (axis.type === 'category' || axis.type === 'multicategory') return false;
    return typeof axis.p2l === 'function' && Number(axis._length) > 0;
}

/**
 * The y axes of the subplot a finger is over: those whose span of pixels holds
 * it. A right-hand axis laid over the left one shares its span and comes with
 * it; a subplot stacked above or below does not.
 *
 * @param {Array<{key: string, axis: object}>} axes every y axis of the plot
 * @param {number} localY the finger, in pixels from the top of the plot's div
 * @returns {Array<{key: string, axis: object}>}
 */
export function windowZoomYAxesAt(axes, localY) {
    const y = Number(localY);
    if (!Array.isArray(axes) || !Number.isFinite(y)) return [];
    return axes.filter(({ axis }) => {
        const top = Number(axis?._offset) || 0;
        const length = Number(axis?._length) || 0;
        return length > 0 && y >= top && y <= top + length;
    });
}

export function windowZoomRange(fromPx, toPx, pixelToLinear) {
    const a = Number(fromPx);
    const b = Number(toPx);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(b - a) < WINDOW_ZOOM_MIN_WIDTH_PX) return null;
    const ends = [pixelToLinear(Math.min(a, b)), pixelToLinear(Math.max(a, b))].map(Number);
    if (!ends.every(Number.isFinite) || ends[0] === ends[1]) return null;
    return ends[0] < ends[1] ? ends : [ends[1], ends[0]];
}
