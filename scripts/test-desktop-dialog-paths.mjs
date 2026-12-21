// Electron 44+ opens a file dialog given no defaultPath in Downloads and no
// longer brings back the user's last folder; electron/dialog-paths.cjs does.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createDialogPaths } = require('../electron/dialog-paths.cjs');

const root = path.resolve('/data/run');
const picked = path.join(root, 'signals.csv');
const other = path.resolve('/elsewhere/out.parquet');

const paths = createDialogPaths();
assert.equal(paths.defaultPath(), undefined, 'first dialog: the system decides');
assert.equal(paths.defaultPath('out.parquet'), 'out.parquet', 'a bare name before any pick is passed on');
assert.equal(paths.defaultPath(other), other, 'a full path is kept');
paths.remember(picked);
assert.equal(paths.lastDirectory, root);
assert.equal(paths.defaultPath(), root, 'the next dialog starts where the user was');
assert.equal(paths.defaultPath(''), root);
assert.equal(paths.defaultPath('out.parquet'), path.join(root, 'out.parquet'), 'a suggested name goes into that folder');
assert.equal(paths.defaultPath(other), other, 'a place the page names wins');
paths.remember('relative/thing.csv');
paths.remember(undefined);
assert.equal(paths.lastDirectory, root, 'only an absolute pick counts');

// main.cjs routes both of its file dialogs through it.
const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
assert.equal((main.match(/dialogPaths\.defaultPath\(/g) || []).length, 2, 'open and save dialogs take their defaultPath from dialogPaths');
assert.equal((main.match(/dialogPaths\.remember\(/g) || []).length, 2, 'open and save dialogs note the folder picked');
assert.equal((main.match(/dialog\.show(Open|Save)Dialog\(/g) || []).length, 2, 'a new file dialog must use dialogPaths too');

console.log('Desktop dialog path tests passed.');
