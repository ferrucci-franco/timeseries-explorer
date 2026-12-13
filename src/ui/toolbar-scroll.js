// A toolbar that does not fit its row scrolls sideways instead of losing its
// last controls: the bar of each plot panel (ui/layout-manager.js) and the bar
// of the Python panel (app/methods/python-panel-methods.js).
//
// The style sheet gives the bar `overflow-x: auto` and a thin scrollbar. This
// adds what CSS cannot: a mouse wheel over the bar scrolls it sideways (a
// mouse has no other way to), and the classes that say where it can go —
// `is-scrollable`, `can-scroll-left`, `can-scroll-right`.

/**
 * @param {HTMLElement} toolbar the element that scrolls
 */
export function bindToolbarScroll(toolbar) {
    if (toolbar._scrollBound) return;
    toolbar._scrollBound = true;

    const updateScrollHints = () => {
        const max = Math.max(0, toolbar.scrollWidth - toolbar.clientWidth);
        toolbar.classList.toggle('can-scroll-left', toolbar.scrollLeft > 1);
        toolbar.classList.toggle('can-scroll-right', toolbar.scrollLeft < max - 1);
        toolbar.classList.toggle('is-scrollable', max > 1);
    };

    toolbar.addEventListener('wheel', (e) => {
        const max = Math.max(0, toolbar.scrollWidth - toolbar.clientWidth);
        if (max <= 1) return;

        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!delta) return;

        const before = toolbar.scrollLeft;
        toolbar.scrollLeft = Math.max(0, Math.min(max, before + delta));
        if (toolbar.scrollLeft !== before) {
            e.preventDefault();
            e.stopPropagation();
            updateScrollHints();
        }
    }, { passive: false });

    toolbar.addEventListener('scroll', updateScrollHints, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(updateScrollHints);
        ro.observe(toolbar);
        toolbar._scrollResizeObserver = ro;
    }

    const mo = new MutationObserver(() => requestAnimationFrame(updateScrollHints));
    mo.observe(toolbar, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    toolbar._scrollMutationObserver = mo;

    requestAnimationFrame(updateScrollHints);
}
