// The sign the app gives its AI assistants: two four-pointed sparkles, the
// mark most AI tools now share. Drawn where the app says "this is the AI": the
// AI button of the top bar and its "Chat here", ☰ → AI → AI chat, and the AI chat panel's
// title. One drawing, so the web and the desktop app show the same sign.
//
// The sparkles are filled with a gradient. Each drawing gets a gradient of its
// own: an SVG that points at another's gradient shows nothing once that other
// one is hidden.

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * A four-pointed sparkle centred on (cx, cy), its points `r` away. Its sides
 * curve in towards a point `fullness * r` along each diagonal: the larger,
 * the fuller the star, which keeps it readable at the size of a button.
 */
export function sparklePath(cx, cy, r, fullness = 0.3) {
    const f = n => Math.round(n * 100) / 100;
    const at = (x, y) => `${f(x)} ${f(y)}`;
    const d = fullness * r;
    const side = (sx, sy, x, y) => `C${at(cx + sx * d, cy + sy * d)} ${at(cx + sx * d, cy + sy * d)} ${at(x, y)}`;
    return [
        `M${at(cx, cy - r)}`,
        side(1, -1, cx + r, cy),
        side(1, 1, cx, cy + r),
        side(-1, 1, cx - r, cy),
        side(-1, -1, cx, cy - r),
        'Z',
    ].join('');
}

/** The two sparkles, in a 24 × 24 box: a large one, and a small one above it to the right. */
export const AI_ICON_SHAPES = Object.freeze([sparklePath(10, 13.5, 9), sparklePath(19.2, 4.9, 4.3)]);

/** The gradient's colours, from the top left to the bottom right. */
export const AI_ICON_COLOURS = Object.freeze(['#3d7bff', '#8a5cff', '#e2589f']);

let drawn = 0;

/**
 * The sign, for one place of the page. It is decoration there: the control it
 * sits in has its own name ("Assistant").
 * @param {string} [className] a class of the place, beside `ai-icon`
 * @returns {HTMLSpanElement}
 */
export function aiIcon(className = '') {
    const root = document.createElement('span');
    root.className = className ? `ai-icon ${className}` : 'ai-icon';
    root.setAttribute('aria-hidden', 'true');
    const art = document.createElementNS(SVG_NS, 'svg');
    art.setAttribute('class', 'ai-icon-art');
    art.setAttribute('viewBox', '0 0 24 24');
    art.setAttribute('focusable', 'false');
    const id = `ai-icon-gradient-${++drawn}`;
    const defs = document.createElementNS(SVG_NS, 'defs');
    const gradient = document.createElementNS(SVG_NS, 'linearGradient');
    gradient.setAttribute('id', id);
    gradient.setAttribute('x1', '4');
    gradient.setAttribute('y1', '3');
    gradient.setAttribute('x2', '19');
    gradient.setAttribute('y2', '22');
    gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
    AI_ICON_COLOURS.forEach((colour, i) => {
        const stop = document.createElementNS(SVG_NS, 'stop');
        stop.setAttribute('offset', String(i / (AI_ICON_COLOURS.length - 1)));
        stop.setAttribute('stop-color', colour);
        gradient.append(stop);
    });
    defs.append(gradient);
    art.append(defs);
    for (const d of AI_ICON_SHAPES) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        path.setAttribute('fill', `url(#${id})`);
        art.append(path);
    }
    root.append(art);
    return root;
}
