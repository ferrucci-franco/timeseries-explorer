// One look for every zoom box.
//
// A mouse drag on a plot is Plotly's own box zoom, and Plotly draws it its
// way: the plot greyed out around the box, the inside left as it is, corner
// marks. A finger's window (ui/plot-touch-gestures.js) is drawn by the app:
// a light blue fill inside, blue edges, nothing greyed. Two looks for one
// thing, on the same screen of a laptop with a touch screen.
//
// So the mouse's box is drawn as the finger's is. Plotly keeps the whole of
// the zoom — where the box starts and ends, when a thin drag is a span of X
// or of Y alone, the zoom itself on release, the double click that resets it —
// and only its drawing is replaced:
//
//   · Plotly's two paths (`.zoombox`, the grey; `.zoombox-corners`, the
//     marks) are hidden by a rule of content.css, while this is installed;
//   · while a button is down on a plot, the box Plotly has in mind is read
//     from its path at every frame, and the app's band — the element and the
//     styles of the touch window — is laid over it.
//
// The path is `M0,0H<w>V<h>H0V0` (the plotting area, which is what was grey)
// followed by `M<l>,<t>v<h>h<w>v-<h>h-<w>Z` (the box, cut out of it). A box as
// tall as the area is Plotly's span of X: a band with a left and a right
// edge. One as wide as the area is its span of Y: a top and a bottom edge.
// Anything else is a rectangle, with four. A path that does not read this way
// (a plot that is not cartesian) is left to Plotly: its own drawing is shown
// again for that drag.
//
// Nothing here listens to what the drag does, and nothing is asked of Plotly:
// if this were not installed the zoom would work exactly as it does, with
// Plotly's look.

const BAND_CLASS = 'touch-window-zoom-band';
const INSTALLED_CLASS = 'zoom-box-look';
const BOX_PATH = /^M0,0H([-\d.eE+]+)V([-\d.eE+]+)H0V0M([-\d.eE+]+),([-\d.eE+]+)v([-\d.eE+]+)h([-\d.eE+]+)v/;

/**
 * The box of a Plotly zoombox path, in the plotting area's pixels.
 *
 * @param {string} d the path's `d`
 * @returns {{ left, top, width, height, axis: 'x'|'y'|'xy' }|null|undefined}
 *   null while there is no box to show (the drag is still too short);
 *   undefined when the path is not a cartesian zoom box
 */
export function zoomBoxFromPath(d) {
    const text = String(d || '');
    if (/^M0,0H[-\d.eE+]+V[-\d.eE+]+H0V0Z?$/.test(text)) return null;
    const match = BOX_PATH.exec(text);
    if (!match) return undefined;
    const [areaWidth, areaHeight, left, top, height, width] = match.slice(1).map(Number);
    if (![areaWidth, areaHeight, left, top, height, width].every(Number.isFinite)) return undefined;
    if (!(width > 0) || !(height > 0)) return null;
    const fullHeight = Math.abs(top) < 0.5 && Math.abs(height - areaHeight) < 0.5;
    const fullWidth = Math.abs(left) < 0.5 && Math.abs(width - areaWidth) < 0.5;
    // As tall as the area and not as wide: a span of X. The other way: of Y.
    const axis = fullHeight && !fullWidth ? 'x' : (fullWidth && !fullHeight ? 'y' : 'xy');
    return { left, top, width, height, axis };
}

/**
 * Draw every mouse zoom box of the document the way a finger's window is
 * drawn. Once per document.
 *
 * @param {Document} [doc]
 * @returns {boolean} whether it was installed by this call
 */
export function installZoomBoxLook(doc = globalThis.document) {
    const root = doc?.documentElement;
    const view = doc?.defaultView;
    if (!root || !view || root.classList.contains(INSTALLED_CLASS)) return false;
    if (typeof view.requestAnimationFrame !== 'function') return false;
    root.classList.add(INSTALLED_CLASS);

    let plot = null;
    let band = null;
    let frame = 0;
    let shownAgain = [];

    const dropBand = () => {
        band?.remove();
        band = null;
    };
    const stop = () => {
        if (frame) view.cancelAnimationFrame(frame);
        frame = 0;
        plot = null;
        dropBand();
        shownAgain = [];
    };

    const draw = () => {
        frame = 0;
        if (!plot?.isConnected) { stop(); return; }
        frame = view.requestAnimationFrame(draw);
        const path = plot.querySelector('.zoomlayer .zoombox');
        const box = path ? zoomBoxFromPath(path.getAttribute('d')) : null;
        if (box === undefined) {
            // Not a box this can read: Plotly's own drawing, for this drag.
            for (const node of plot.querySelectorAll('.zoomlayer .zoombox, .zoomlayer .zoombox-corners')) {
                if (node.style.visibility === 'visible') continue;
                node.style.visibility = 'visible';
                shownAgain.push(node);
            }
            dropBand();
            return;
        }
        if (!box) { dropBand(); return; }
        // From the path's own pixels to the screen's: whatever the plot is
        // inside of (a scrolled panel, a scaled frame) is in the matrix.
        const matrix = path.getScreenCTM?.();
        const svg = path.ownerSVGElement;
        if (!matrix || !svg) { dropBand(); return; }
        const corner = (x, y) => {
            const point = svg.createSVGPoint();
            point.x = x;
            point.y = y;
            return point.matrixTransform(matrix);
        };
        const from = corner(box.left, box.top);
        const to = corner(box.left + box.width, box.top + box.height);
        if (!band) {
            band = doc.createElement('div');
            band.className = BAND_CLASS;
            band.dataset.source = 'mouse';
            doc.body.appendChild(band);
        }
        band.classList.toggle('is-box', box.axis === 'xy');
        band.classList.toggle('is-vertical', box.axis === 'y');
        band.dataset.axis = box.axis;
        band.style.left = `${Math.min(from.x, to.x)}px`;
        band.style.top = `${Math.min(from.y, to.y)}px`;
        band.style.width = `${Math.abs(to.x - from.x)}px`;
        band.style.height = `${Math.abs(to.y - from.y)}px`;
    };

    // A button (or a pen) down on a plot: its zoom box, if it comes to draw
    // one, is followed until the button is up. A finger is followed too — the
    // app's own gestures take most touches, and where they leave one to
    // Plotly its box gets the same look.
    // (`mousedown` as well as `pointerdown`: whatever presses with one and not
    // the other still gets its box.)
    let presses = 0;
    const press = (event) => {
        const target = event.target?.closest?.('.js-plotly-plot');
        if (!target) return;
        // A press cancels the end of the one before it (a double click).
        presses++;
        if (target === plot) return;
        stop();
        plot = target;
        frame = view.requestAnimationFrame(draw);
    };
    doc.addEventListener('pointerdown', press, true);
    doc.addEventListener('mousedown', press, true);
    // The box is Plotly's to finish: one frame later it is gone from the
    // plot, and the band with it.
    const release = () => {
        if (!plot) return;
        const pressed = presses;
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => { if (presses === pressed) stop(); }));
    };
    view.addEventListener('pointerup', release, true);
    view.addEventListener('mouseup', release, true);
    view.addEventListener('pointercancel', release, true);
    view.addEventListener('blur', stop);
    return true;
}
