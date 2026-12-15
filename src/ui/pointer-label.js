// A small label that follows the pointer (the hover of the Repeated bars and
// of the NaN/Inf strip, which Plotly gives none): beside the pointer where it
// fits, on the other side where it does not, and never past the edge of the
// plot it belongs to.
//
// The strips run along the top of a plot, so a plot at the right edge of the
// window put the label half off screen when it always went to the right. The
// edge that counts is the plot's, not the window's: in the phone layout a
// side sheet stands beside the plot, and a label held only inside the window
// went under it.

/**
 * Where a label of `width` × `height` goes for a pointer at (x, y), inside
 * `bounds` ({ left, top, right, bottom }): right of and below the pointer by
 * `gap`; to its left when there is no room on the right, above it when there
 * is none below; and held `margin` inside the bounds. Pure.
 */
export function pointerLabelPosition({ x, y, width, height, bounds, gap = 12, margin = 6 }) {
    const w = Math.max(0, Number(width) || 0);
    const h = Math.max(0, Number(height) || 0);
    const box = bounds || {};
    const known = side => Number.isFinite(box[side]);
    const minLeft = known('left') ? box.left + margin : margin;
    const minTop = known('top') ? box.top + margin : margin;
    let left = x + gap;
    if (known('right') && left + w > box.right - margin) left = x - gap - w;
    let top = y + gap;
    if (known('bottom') && top + h > box.bottom - margin) top = y - gap - h;
    // Neither side has room (a label wider than half the plot): as far as it
    // can go without leaving the bounds, the left edge first.
    if (known('right')) left = Math.min(left, box.right - margin - w);
    if (known('bottom')) top = Math.min(top, box.bottom - margin - h);
    left = Math.max(minLeft, left);
    top = Math.max(minTop, top);
    return { left: Math.round(left), top: Math.round(top) };
}

/**
 * The part of `element` that is on screen, as bounds for pointerLabelPosition:
 * the window when there is no element (or it has no size).
 */
export function visibleBounds(element) {
    const width = window.innerWidth || document.documentElement?.clientWidth || 0;
    const height = window.innerHeight || document.documentElement?.clientHeight || 0;
    const screen = { left: 0, top: 0, right: width || Infinity, bottom: height || Infinity };
    const rect = element?.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return screen;
    return {
        left: Math.max(screen.left, rect.left),
        top: Math.max(screen.top, rect.top),
        right: Math.min(screen.right, rect.right),
        bottom: Math.min(screen.bottom, rect.bottom),
    };
}

/**
 * Shows `label` (position: fixed) beside the pointer of `event`, inside the
 * visible part of `within` (the plot). It is no wider than that part (a longer
 * line ends in "…", content.css), and is measured at the window's left edge
 * first, so that its width is its own and not what is left between the
 * pointer and the edge.
 */
export function placePointerLabel(label, event, { within = null, gap = 12, margin = 6 } = {}) {
    if (!label || !event) return;
    const bounds = visibleBounds(within);
    const room = bounds.right - bounds.left - 2 * margin;
    label.style.maxWidth = Number.isFinite(room) && room > 0 ? `${Math.floor(room)}px` : '';
    label.style.left = '0px';
    label.style.top = '0px';
    label.style.display = 'block';
    const box = label.getBoundingClientRect();
    const { left, top } = pointerLabelPosition({
        x: event.clientX,
        y: event.clientY,
        width: box.width,
        height: box.height,
        bounds,
        gap,
        margin,
    });
    label.style.left = `${left}px`;
    label.style.top = `${top}px`;
}
