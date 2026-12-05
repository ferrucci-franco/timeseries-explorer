// Which language the app opens in.
//
//   1. the one the user picked by hand in the language menu, if they ever did
//      (remembered by the browser; on the desktop also in the app's own
//      settings file, since the renderer's origin — and with it localStorage —
//      changes when a second instance takes the next port);
//   2. otherwise the browser's own, the first of navigator.languages that the
//      app speaks, by its primary subtag (es-AR → es, fr-CA → fr, any zh → zh,
//      the only Chinese the app has);
//   3. otherwise English.
//
// Only a choice made in the menu is remembered: a session that carries its own
// language applies it for that time, and the next start goes back to the
// user's. Pure, so the order can be tested without a browser.

export const APP_LANGUAGES = ['en', 'fr', 'es', 'it', 'zh'];
export const DEFAULT_LANGUAGE = 'en';
export const LANGUAGE_STORAGE_KEY = 'omv_ui_language';

/** A language the app speaks, or null. Accepts 'es', 'ES', 'es-AR', 'zh_TW'. */
export function appLanguageOf(tag) {
    const primary = String(tag ?? '').trim().toLowerCase().split(/[-_]/)[0];
    return APP_LANGUAGES.includes(primary) ? primary : null;
}

/** The first of the browser's languages, in its order, that the app speaks. */
export function languageFromBrowser(languages) {
    const list = Array.isArray(languages) ? languages : (languages ? [languages] : []);
    for (const tag of list) {
        const lang = appLanguageOf(tag);
        if (lang) return lang;
    }
    return null;
}

/**
 * The language to open in: `stored` (a hand-made choice, from either store),
 * else the browser's (`browserLanguages`, navigator.languages or
 * [navigator.language]), else English.
 */
export function startupLanguage({ stored = [], browserLanguages = [] } = {}) {
    for (const value of Array.isArray(stored) ? stored : [stored]) {
        const lang = appLanguageOf(value);
        // Only an exact code was ever written: anything else is not ours.
        if (lang && lang === String(value).trim().toLowerCase()) return lang;
    }
    return languageFromBrowser(browserLanguages) || DEFAULT_LANGUAGE;
}
