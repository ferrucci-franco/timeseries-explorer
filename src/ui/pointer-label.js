// A small label that follows the pointer (the hover of the Repeated bars and
// of the NaN/Inf strip, which Plotly gives none): beside the pointer where it
// fits, on the other side where it does not, and never past the window's edge.
//
// The strips run along the top of a plot, so a plot at the right edge of the
// window put the label half off screen when it always went to the right.

/**
 * Where a label of `width` × `height` goes for a pointer at (x, y), in a
 * window of `viewportWidth` × `viewportHeight`: right of and below the
 * pointer by `gap`; to its left when there is no room on the right, above it
 * when there is none below; and held `margin` inside the window. Pure.
 */
export function pointerLabelPosition({ x, y, width, height, viewportWidth, viewportHeight, gap = 12, margin = 6 }) {
    const w = Math.max(0, Number(width) || 0);
    const h = Math.max(0, Number(height) || 0);
    const vw = Number(viewportWidth) || 0;
    const vh = Number(viewportHeight) || 0;
    let left = x + gap;
    if (vw > 0 && left + w > vw - margin) left = x - gap - w;
    let top = y + gap;
    if (vh > 0 && top + h > vh - margin) top = y - gap - h;
    // Neither side has room (a label wider than half the window): as far as
    // it can go without leaving the window, the left edge first.
    if (vw > 0) left = Math.min(left, vw - margin - w);
    if (vh > 0) top = Math.min(top, vh - margin - h);
    left = Math.max(margin, left);
    top = Math.max(margin, top);
    return { left: Math.round(left), top: Math.round(top) };
}

/**
 * Shows `label` (position: fixed) beside the pointer of `event`. It is
 * measured at the window's left edge first, so that its width is its own and
 * not what is left between the pointer and the edge.
 */
export function placePointerLabel(label, event, options = {}) {
    if (!label || !event) return;
    label.style.left = '0px';
    label.style.top = '0px';
    label.style.display = 'block';
    const box = label.getBoundingClientRect();
    const { left, top } = pointerLabelPosition({
        x: event.clientX,
        y: event.clientY,
        width: box.width,
        height: box.height,
        viewportWidth: window.innerWidth || document.documentElement?.clientWidth || 0,
        viewportHeight: window.innerHeight || document.documentElement?.clientHeight || 0,
        ...options,
    });
    label.style.left = `${left}px`;
    label.style.top = `${top}px`;
}
