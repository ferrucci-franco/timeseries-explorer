// Which language the app opens in (src/i18n/language-preference.js): the one
// picked by hand, else the browser's, else English — and the wiring that
// keeps a session's language from becoming the remembered choice.
//
//   node scripts/test-language-preference.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    APP_LANGUAGES,
    DEFAULT_LANGUAGE,
    LANGUAGE_STORAGE_KEY,
    appLanguageOf,
    languageFromBrowser,
    startupLanguage,
} from '../src/i18n/language-preference.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

assert.deepEqual(APP_LANGUAGES, ['en', 'fr', 'es', 'it', 'zh']);
assert.equal(DEFAULT_LANGUAGE, 'en');
assert.equal(LANGUAGE_STORAGE_KEY, 'omv_ui_language');

// ── A tag → a language the app speaks ──
for (const [tag, want] of [
    ['es', 'es'], ['es-AR', 'es'], ['ES-ar', 'es'], ['fr-CA', 'fr'], ['it-CH', 'it'], ['en-GB', 'en'],
    ['zh', 'zh'], ['zh-CN', 'zh'], ['zh-TW', 'zh'], ['zh-Hant-HK', 'zh'], ['zh_SG', 'zh'],
    ['de-DE', null], ['pt-BR', null], ['', null], [null, null], [undefined, null], ['e', null],
]) assert.equal(appLanguageOf(tag), want, `${tag} → ${want}`);

// ── The browser's languages, in their order ──
assert.equal(languageFromBrowser(['de-DE', 'es-AR', 'en-US']), 'es', 'the first the app speaks, skipping the others');
assert.equal(languageFromBrowser(['fr-FR', 'es']), 'fr', 'in the browser\'s order');
assert.equal(languageFromBrowser(['de', 'pt']), null, 'none it speaks');
assert.equal(languageFromBrowser('it-IT'), 'it', 'navigator.language alone');
assert.equal(languageFromBrowser([]), null);
assert.equal(languageFromBrowser(undefined), null);

// ── The order: picked by hand, else the browser, else English ──
assert.equal(startupLanguage({ stored: ['fr'], browserLanguages: ['es-AR'] }), 'fr', 'a choice made by hand wins');
assert.equal(startupLanguage({ stored: ['zh', 'fr'], browserLanguages: ['es'] }), 'zh', 'the desktop\'s settings file before the browser\'s storage');
assert.equal(startupLanguage({ stored: [], browserLanguages: ['es-AR', 'en'] }), 'es', 'no choice: the browser');
assert.equal(startupLanguage({ stored: [], browserLanguages: ['de-DE'] }), 'en', 'a browser in another language: English');
assert.equal(startupLanguage({}), 'en', 'nothing known: English');
assert.equal(startupLanguage({ stored: ['de'], browserLanguages: ['it'] }), 'it', 'a stored value the app does not speak is ignored');
assert.equal(startupLanguage({ stored: ['es-AR'], browserLanguages: ['it'] }), 'it', 'only an exact code was ever stored: anything else is not ours');
assert.equal(startupLanguage({ stored: 'es', browserLanguages: [] }), 'es', 'one stored value');

// ── The wiring ──
{
    const app = read('src/app/viewer-app.js');
    assert.match(app, /DEMO_MODE \? demoParam\('lang'\) : this\._startupLanguage\(\)/, 'the guide frame neither reads nor follows a preference');
    assert.match(app, /chooseLanguage\(lang\) \{\s+this\.setLanguage\(lang\);\s+writeLocal\(LANGUAGE_STORAGE_KEY/, 'a choice by hand is remembered');
    assert.match(app, /omvDesktop\?\.setUiLanguage/, 'and on the desktop, in its settings file');
    const setLanguage = app.slice(app.indexOf('    setLanguage(lang) {'), app.indexOf('\n    }\n', app.indexOf('    setLanguage(lang) {')));
    assert.doesNotMatch(setLanguage, /writeLocal|setUiLanguage/, 'setLanguage itself (a session\'s language) remembers nothing');
    assert.match(read('src/app/methods/ui-methods.js'), /this\.chooseLanguage\(e\.currentTarget\.getAttribute\('data-lang'\)\)/, 'the language menu chooses');
    assert.match(read('src/app/methods/compact-methods.js'), /\(\) => this\.chooseLanguage\(lang\)/, 'and the phone\'s settings');
    assert.match(read('src/app/methods/session-methods.js'), /if \(settings\.language\) this\.setLanguage\(settings\.language\)/, 'a session applies its language without choosing it');
    const main = read('electron/main.cjs');
    assert.match(main, /ipcMain\.on\('omv:set-ui-language'/, 'the desktop remembers it');
    assert.match(main, /additionalArguments: \[`--omv-ui-language=\$\{storedUiLanguage\(\)\}`\]/, 'and hands it to the preload at startup');
    assert.match(read('electron/preload.cjs'), /--omv-ui-language=/, 'which exposes it to the app');
}

console.log('language preference tests passed');
