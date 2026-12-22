// The desktop's save dialog is titled "Save As", in the UI language, whatever
// is exported. Every export of the page (view, project, PNG, SVG, CSV, WAV) is
// a download, and Electron titled its dialog with the download's address:
// "blob:http://127.0.0.1:8876/…".
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import translations from '../src/i18n/translations.js';

const require = createRequire(import.meta.url);
const { DEFAULT_TITLE, titleSaveDialogs } = require('../electron/save-dialog.cjs');
const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

const session = new EventEmitter();
let title = '';
titleSaveDialogs(session, () => title);
const download = () => {
    const given = [];
    session.emit('will-download', {}, { setSaveDialogOptions: options => given.push(options) });
    assert.equal(given.length, 1);
    return given[0];
};
assert.deepEqual(download(), { title: DEFAULT_TITLE }, 'before the page has said its language');
for (const [lang, strings] of Object.entries(translations)) {
    title = strings.desktopSaveDialogTitle;
    assert.ok(title, `${lang}: the title is translated`);
    // The title alone: the suggested name and the folder are still Electron's.
    assert.deepEqual(download(), { title }, `${lang}: read at each download`);
}
assert.equal(new Set(Object.values(translations).map(strings => strings.desktopSaveDialogTitle)).size, 5);

// The wiring: the page sends the title at startup and at each change of
// language (with the spellchecker's), and the main process keeps it.
assert.match(read('src/app/viewer-app.js'), /_syncSpellcheckLanguage\(\)\s*\{[\s\S]*?setSaveDialogTitle\?\.\(i18n\.t\('desktopSaveDialogTitle'\)\)/);
assert.match(read('electron/preload.cjs'), /setSaveDialogTitle: title => ipcRenderer\.send\('omv:set-save-dialog-title'/);
const main = read('electron/main.cjs');
assert.match(main, /ipcMain\.on\('omv:set-save-dialog-title', \(event, title\) => \{\s*if \(!fromMainWindow\(event\)\) return;/);
assert.match(main, /titleSaveDialogs\(session\.defaultSession, \(\) => saveDialogTitle\)/);

// Parquet files are written by the main process, through a dialog of their
// own: every caller gives it a translated title.
const files = read('src/app/methods/file-methods.js');
const parquetPickers = files.match(/await picker\(\{\s*title: [^\n]*/g) || [];
assert.equal(parquetPickers.length, (files.match(/omvDesktop\?\.selectParquetOutputPath/g) || []).length);
for (const call of parquetPickers) assert.match(call, /title: i18n\.t\('largeCsvPreflightSaveDialogTitle'\)/);

console.log('Desktop save dialog checks passed.');
