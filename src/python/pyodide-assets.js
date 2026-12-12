// Where the app gets its Python.
//
// Python in the app is Pyodide: CPython compiled to WebAssembly, with numpy,
// pandas, scipy and matplotlib as wheels of that same build. The npm package
// `pyodide` carries the interpreter only; the wheels are published beside it
// on a CDN. The app must work with no network and must not ask a third party
// for anything (the desktop app cancels every request that is not to its own
// origin), so the build puts all of it inside the app, under pyodide/
// (scripts/fetch-pyodide.mjs), and the worker loads it from there
// (src/workers/python-worker.js).
//
// Nothing of this is downloaded by a page until Python is first used.
//
// Pure on purpose: the build script and the tests import it without a browser.

/** Folder of the app, relative to its page, that holds Pyodide. */
export const PYODIDE_DIR = 'pyodide';

/** File in that folder listing what the build put there. */
export const PYODIDE_MANIFEST = 'manifest.json';

/** The lock file Pyodide reads to know which wheels exist and what they need. */
export const PYODIDE_LOCK = 'pyodide-lock.json';

/**
 * The interpreter: copied from the npm package. `pyodide.mjs` is the loader the
 * worker imports; it fetches the other three and the lock from the same folder.
 */
export const PYODIDE_CORE_FILES = Object.freeze([
    'pyodide.mjs',
    'pyodide.asm.mjs',
    'pyodide.asm.wasm',
    'python_stdlib.zip',
]);

/**
 * The packages the app ships. Each brings what it depends on (pandas brings
 * python-dateutil and pytz; matplotlib brings pillow, fonttools, ...): see
 * packageClosure.
 */
export const PYODIDE_PACKAGES = Object.freeze(['numpy', 'pandas', 'scipy', 'matplotlib']);

/** Where Pyodide publishes the wheels of one version. */
export function pyodideRemote(version) {
    return `https://cdn.jsdelivr.net/pyodide/v${version}/full`;
}

/**
 * The packages to ship for `names`: those and everything they depend on, by
 * the lock's own `depends` lists. Sorted, so the manifest is stable.
 *
 * @param {{packages: Record<string, {depends?: string[]}>}} lock
 * @param {readonly string[]} names
 * @returns {string[]}
 */
export function packageClosure(lock, names) {
    const packages = lock?.packages || {};
    const seen = new Set();
    const pending = [...names];
    while (pending.length) {
        const name = pending.pop();
        if (seen.has(name)) continue;
        const entry = packages[name];
        if (!entry) throw new Error(`pyodide: the lock file has no package "${name}"`);
        seen.add(name);
        pending.push(...(entry.depends || []));
    }
    return [...seen].sort();
}

/**
 * The lock the app ships: the published one, with only the packages that are
 * in the app. With the whole list, `import sklearn` would make Pyodide ask the
 * app for a wheel that is not there and report a failed download; with this
 * one Python says what is true, `ModuleNotFoundError`.
 */
export function trimmedLock(lock, names) {
    const packages = {};
    for (const name of packageClosure(lock, names)) packages[name] = lock.packages[name];
    return { ...lock, packages };
}

/**
 * The folder URL to hand Pyodide as `indexURL`. Absolute, with a trailing
 * slash: the worker's base URL is the worker script's, not the page's, so a
 * relative path would point somewhere else.
 *
 * @param {string} baseUrl the page's URL (document.baseURI)
 * @returns {string|null} null when there is no page URL to resolve against
 */
export function pyodideIndexUrl(baseUrl) {
    if (!baseUrl) return null;
    try {
        return new URL(`${PYODIDE_DIR}/`, baseUrl).href;
    } catch {
        return null;
    }
}

/**
 * The manifest the build wrote, or null for anything else: a missing file, or
 * the page a development server answers in its place.
 *
 * The manifest is written last, and only when everything it lists is there,
 * so "there is a manifest" means "Python is whole in this build".
 *
 * @param {unknown} value the parsed JSON, or the text that would not parse
 * @returns {{pyodide: string, python: string, packages: {name: string, version: string}[], files: object}|null}
 */
export function readPyodideManifest(value) {
    if (!value || typeof value !== 'object') return null;
    const { pyodide, files, packages } = /** @type {any} */ (value);
    if (typeof pyodide !== 'string' || !pyodide) return null;
    if (!files || typeof files !== 'object') return null;
    if (!Array.isArray(packages)) return null;
    for (const name of [...PYODIDE_CORE_FILES, PYODIDE_LOCK]) {
        if (!files[name]) return null;
    }
    return /** @type {any} */ (value);
}
