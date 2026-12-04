// A floating help popover never runs off the bottom of the window: once it is
// placed, its height is capped to the room left below its top, and what does
// not fit scrolls inside it — with the app's own slim scrollbar (base.css, in
// every engine), not the system one.
//
// Every popover of this kind is placed by its own code (beside a button, above
// it when there is no room below, beside the sidebar…); this runs after that,
// on whatever top it ended at. Pure DOM, no layout of its own.

/**
 * The highest a floating popover may start: below the app's top bar, which
 * is drawn above everything (z-index 1300) and would hide the popover's first
 * lines, and `margin` from the window's edge. The bar may be folded away
 * (then it takes no room) or scrolled off on a phone.
 */
export function popoverTopLimit(margin = 8) {
    if (typeof document === 'undefined') return margin;
    const bar = document.querySelector('.top-bar');
    const bottom = bar && bar.getClientRects().length ? bar.getBoundingClientRect().bottom : 0;
    return Math.max(margin, bottom > 0 ? bottom + margin : 0);
}

export function fitPopoverToViewport(popover, { margin = 8, minHeight = 120 } = {}) {
    if (!popover || popover.hidden || typeof window === 'undefined') return;
    // The viewport may report zero on a window not composited yet: then the
    // honest answer is "unknown", and nothing is capped.
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    popover.classList.add('popover-fits-viewport');
    if (!viewportHeight) return;
    // Measured at its own height first, so a cap left by an earlier opening
    // (a taller window, a shorter text) does not decide where it now sits.
    popover.style.maxHeight = '';
    const top = Math.max(0, popover.getBoundingClientRect().top);
    const room = Math.floor(viewportHeight - top - margin);
    popover.style.maxHeight = `${Math.max(minHeight, room)}px`;
}
