// Demo mode: the copy of the app that runs inside the animated guide's frame
// (src/ui/guide.js), opened as `index.html?demo&lang=…&theme=…`.
//
// A script drives that copy to show a feature, and the frame is loaded afresh
// for every run. So it must behave like a first visit every time, and leave no
// trace: nothing read from or written to the browser's storage, no page view
// counted, no first-visit hints, the desktop layout whatever the screen, and
// the in-memory CSV reader (the query engine keeps a database in the origin's
// private file system, which the app around the frame is already using).
//
// Two demos show the app under a finger, in a frame the size of the device:
//
//   ?demo&layout=compact&touch=1   a phone: the phone layout, whatever the screen
//   ?demo&layout=auto&touch=1      a tablet: the layout the app's own rule gives
//                                  a window of the frame's size (compact-layout.js)
//
// `touch=1` makes that copy take itself for a touch screen: the guide plays it
// with a finger (touch events) on a computer that may have none, and the plots
// and the tree only listen to fingers where there is a touch screen. `?demo`
// alone is the desktop layout played with a mouse, as it always was.
//
// `ai=1` offers the AI there (the ✦ button, the chat): two demos show it. What
// the model says is scripted by the demo (src/ui/guide-ai-model.js); without
// `ai=1` there is no AI in the frame, and no request ever leaves it.

const params = (() => {
    try {
        return new URLSearchParams(globalThis.location?.search || '');
    } catch (_) {
        return new URLSearchParams('');
    }
})();

export const DEMO_MODE = params.has('demo');

/**
 * The layout choice of the guide's frame: 'full' (desktop, whatever the
 * screen), 'compact' (the phone layout, whatever the screen) or 'auto' (what
 * the frame's size gives).
 */
export const DEMO_LAYOUT = DEMO_MODE && ['compact', 'auto'].includes(params.get('layout')) ? params.get('layout') : 'full';

/** The guide's frame is played with a finger. */
export const DEMO_TOUCH = DEMO_MODE && params.get('touch') === '1';

/** The guide's frame shows the AI: the ✦ button and the chat are there. */
export const DEMO_AI = DEMO_MODE && params.get('ai') === '1';

// isTouchCapable() (src/ui/touch-drag.js) asks for this property, or for
// touch points the browser reports; a script cannot give it the second.
if (DEMO_TOUCH && typeof window !== 'undefined' && !('ontouchstart' in window)) {
    window.ontouchstart = null;
}

export function demoParam(name) {
    return DEMO_MODE ? params.get(name) : null;
}

/**
 * A per-viewer convenience kept in the browser's storage — a collapsed
 * section, a panel's height, a hint already seen.
 *
 * In demo mode these do nothing and read nothing: the frame shares its origin
 * with the app around it, so a write here would be a trace left in the real
 * app's storage, and a read would make the demo depend on what that person
 * happened to do before (`scripts/e2e-guide.mjs` checks both). Storage can
 * also be unavailable or full, so every call is guarded.
 */
export function readLocal(key) {
    if (DEMO_MODE) return null;
    try { return globalThis.localStorage?.getItem(key) ?? null; } catch (_) { return null; }
}

export function writeLocal(key, value) {
    if (DEMO_MODE) return;
    try { globalThis.localStorage?.setItem(key, String(value)); } catch (_) { /* not kept */ }
}

export function removeLocal(key) {
    if (DEMO_MODE) return;
    try { globalThis.localStorage?.removeItem(key); } catch (_) { /* not kept */ }
}

/** Storage's own calls over a Map: what a demo's frame uses for storage. */
function memoryStorage() {
    const kept = new Map();
    return {
        getItem: key => (kept.has(String(key)) ? kept.get(String(key)) : null),
        setItem: (key, value) => { kept.set(String(key), String(value)); },
        removeItem: (key) => { kept.delete(String(key)); },
    };
}

const demoLocal = DEMO_MODE ? memoryStorage() : null;
const demoSession = DEMO_MODE ? memoryStorage() : null;

/**
 * The browser's storage for settings the app reads back as it goes — the AI
 * chat's provider, key and conversation. In demo mode it is a storage of the
 * frame's own, in memory: it starts empty, works as the real one while the
 * demo plays, and goes with the frame, so a demo neither sees the person's
 * key nor leaves its own behind. Outside the guide, the browser's: it can be
 * unavailable, and then reading the property throws, so callers guard it.
 */
export function localStore() {
    return demoLocal || globalThis.localStorage;
}

/** The same for what the browser keeps with the tab (sessionStorage). */
export function sessionStore() {
    return demoSession || globalThis.sessionStorage;
}
