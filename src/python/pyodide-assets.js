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
// One thing does leave the app, and only when the user asks for it:
// `pip install name` in the console (python-runtime.js). The installer,
// micropip, is shipped like the rest; the package it installs comes from PyPI
// or from the folder Pyodide publishes its own builds in. So that Python knows
// what Pyodide builds without asking anyone, the build also ships the
// published list of them: the catalogue.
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

/**
 * What the app ships beside them and does not list as a library: micropip,
 * which `pip install` runs. It is loaded the first time it is needed.
 */
export const PYODIDE_TOOLS = Object.freeze(['micropip']);

/**
 * File in that folder with what Pyodide publishes and the app does not ship:
 * `{ pyodide, remote, packages }`, the entries as the published lock has them.
 * Read by `pip install`, and to name the package of a module that is missing.
 */
export const PYODIDE_CATALOGUE = 'catalogue.json';

/** Where Python's own package index is asked about a name, and where its files are. */
export const PYPI_HOST = 'pypi.org';
export const PYPI_FILES_HOST = 'files.pythonhosted.org';

/** Where Pyodide publishes the wheels of one version. */
export const PYODIDE_REMOTE_HOST = 'cdn.jsdelivr.net';
export function pyodideRemote(version) {
    return `https://${PYODIDE_REMOTE_HOST}/pyodide/v${version}/full`;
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

/** A package's name as Python compares them: `Scikit_Learn` is `scikit-learn`. */
export function normalisedPackage(name) {
    return String(name ?? '').toLowerCase().replace(/[-_.]+/g, '-');
}

/**
 * The package of the catalogue that brings the module `name` (`sklearn` →
 * `scikit-learn`, `yaml` → `pyyaml`), or '' when none does.
 *
 * @param {{packages?: Record<string, {name?: string, imports?: string[]}>}|null} catalogue
 * @param {string} name the module's top-level name
 */
export function packageOfModule(catalogue, name) {
    const module = String(name ?? '');
    if (!module) return '';
    let found = '';
    for (const [key, entry] of Object.entries(catalogue?.packages || {})) {
        if (!Array.isArray(entry?.imports) || !entry.imports.includes(module)) continue;
        const own = String(entry.name || key);
        // The package named like its module, before one that only carries it.
        if (normalisedPackage(own) === normalisedPackage(module)) return own;
        if (!found || own.length < found.length) found = own;
    }
    return found;
}

/**
 * The catalogue: every package of the published lock that the app does not
 * ship, as published, and where its file is.
 *
 * @param {{packages: Record<string, object>}} lock the published lock
 * @param {readonly string[]} shipped the names the app ships (packageClosure)
 * @param {string} version Pyodide's version
 */
export function packageCatalogue(lock, shipped, version) {
    const own = new Set(shipped);
    const packages = {};
    for (const name of Object.keys(lock?.packages || {}).sort()) {
        if (!own.has(name)) packages[name] = lock.packages[name];
    }
    return { pyodide: String(version), remote: pyodideRemote(version), packages };
}

/**
 * The lock entries to add to a running Pyodide so that it can load what the
 * catalogue lists: each with its file's whole URL, and none that Pyodide
 * already knows (what the app ships keeps coming from the app).
 *
 * @param {{remote?: string, packages?: Record<string, {file_name?: string}>}} catalogue
 * @param {Record<string, unknown>} known the lock entries Pyodide has
 * @returns {Record<string, object>}
 */
export function catalogueEntries(catalogue, known = {}) {
    const remote = String(catalogue?.remote || '').replace(/\/+$/, '');
    const entries = {};
    if (!/^https:\/\//.test(remote)) return entries;
    for (const [name, entry] of Object.entries(catalogue?.packages || {})) {
        if (Object.hasOwn(known, name) || !entry?.file_name || /[\\/]/.test(entry.file_name)) continue;
        entries[name] = { ...entry, file_name: `${remote}/${entry.file_name}` };
    }
    return entries;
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
