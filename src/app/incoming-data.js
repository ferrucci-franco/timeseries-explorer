// Data sent to this page by another web app, with one button there ("Open in
// unditas" in Bloquitos, ferrucci-lab.com/bloquitos, or in anybody's app).
//
// The other app opens this page in a tab of its own (`window.open`), and the
// two pages then talk through `postMessage`: nothing goes through a server,
// nothing is put in the address. What arrives is the text of a file and its
// name, and it is opened exactly as if the user had picked that file by hand.
//
// The messages (all plain objects, `type` always present):
//
//   this page → the app that opened it
//     { type: 'unditas:ready', v: 1, accepts }        the page listens: said once when it
//                                                     starts, and in answer to a ping.
//                                                     `accepts`: what it can read besides
//                                                     `text` ('blob', 'columns')
//     { type: 'unditas:received', id }                the file arrived and is being opened
//     { type: 'unditas:loaded', id, name }            it is open, under `name`
//     { type: 'unditas:error', id, reason }           it is not: 'invalid' (the message is
//                                                     not one this page reads), 'version'
//                                                     (made for a newer page), 'failed'
//                                                     (the file could not be opened, or
//                                                     the user cancelled), 'denied' (the
//                                                     user said no to this site), 'limit'
//                                                     (too many files from this site),
//                                                     'size' (too long a text), 'origin'
//                                                     (not an https site), 'format' (the
//                                                     declared format does not fit the
//                                                     file: `detail` says why)
//
//   the app → this page
//     { type: 'unditas:ping', v: 1 }                  are you there? → 'unditas:ready'
//     { type: 'unditas:open', v: 1, id, name, text }  open this file; with `format`, read as
//                                                     it says (csv-declared-format.js).
//                                                     `blob`, a Blob, may take the place of
//                                                     `text`. With it, from the author's sites
//                                                     only, `columns`: the numbers of the file,
//                                                     already read (incoming-columns.js)
//
// The author's sites (INCOMING_ALLOWED_ORIGINS) open files with no question.
// Any other site may send too, but the user is asked before anything of it is
// opened, and what it can send is limited. The browser states the origin of a
// message, and a page cannot forge it.
//
// This module is the logic only (no DOM, so it runs in Node:
// scripts/test-incoming-data.mjs). The page's side is
// src/app/methods/incoming-data-methods.js, and the few lines of index.html
// (`incoming-boot`) that say "ready" before the app's code has loaded.
// The whole of it is described in docs/open-from-another-app.md.

import { TEXT_TABLE_EXTENSIONS } from './text-file-formats.js';
import { readDeclaredFormat } from '../parsers/csv-declared-format.js';

export const INCOMING_PROTOCOL_VERSION = 1;

/** What an 'unditas:open' may hold besides `text`. Mirrored in index.html (`incoming-boot`). */
export const INCOMING_ACCEPTS = Object.freeze(['blob', 'columns']);

/** The sites whose pages may send data with no question asked. */
export const INCOMING_ALLOWED_ORIGINS = Object.freeze([
    'https://ferrucci-lab.com',
    'https://www.ferrucci-lab.com',
]);

/** What the address ends with when the page is opened to receive something. */
export const INCOMING_HASH = '#receive';

export const INCOMING = Object.freeze({
    ready: 'unditas:ready',
    received: 'unditas:received',
    loaded: 'unditas:loaded',
    error: 'unditas:error',
    ping: 'unditas:ping',
    open: 'unditas:open',
});

// What a site that is not the author's may do, even one the user always allows.
/** Its files waiting to be opened, or for an answer of the user. */
export const INCOMING_MAX_QUEUED = 5;
/** Its files open at the same time. */
export const INCOMING_MAX_OPEN = 20;
/** The length of a text it sends, in characters. */
export const INCOMING_MAX_TEXT_LENGTH = 100 * 1024 * 1024;
/** Refusals and unusable messages of a site not allowed yet, before it is no longer heard (until the page is loaded again). */
export const INCOMING_MAX_STRIKES = 3;

const MAX_ID_LENGTH = 100;
const MAX_NAME_LENGTH = 200;

/** A page served from this computer: a development server, a local build, a test. */
export function isLoopbackHost(hostname) {
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(String(hostname || ''));
}

function originHost(origin) {
    try {
        const url = new URL(String(origin));
        return /^https?:$/.test(url.protocol) ? url.hostname : '';
    } catch {
        return '';
    }
}

/**
 * May the user be asked about this site? An https site, or a page served from
 * this computer (a notebook, a program's own page). Not a page over plain http,
 * which anybody on the network can alter, nor one with no site of its own
 * (a file opened from the disk, a sandboxed frame: 'null'), which cannot be
 * named in the question nor told from another.
 */
export function isAskableOrigin(origin) {
    if (typeof origin !== 'string') return false;
    try {
        const url = new URL(origin);
        if (url.origin !== origin) return false;
        return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname));
    } catch {
        return false;
    }
}

/**
 * What is done with a message of `origin`: 'own' (opened with no question),
 * 'allowed' (the user always allows this site), 'ask', or 'refused'.
 */
export function senderStanding(origin, ownHostname = '', allowedSites = []) {
    if (isAllowedSender(origin, ownHostname)) return 'own';
    if (!isAskableOrigin(origin)) return 'refused';
    return allowedSites.includes(origin) ? 'allowed' : 'ask';
}

/** The sites kept by "Always allow", as read from the browser's storage: only what could have been put there. */
export function parseAllowedSites(stored) {
    try {
        const list = JSON.parse(stored || '[]');
        return Array.isArray(list) ? [...new Set(list.filter(isAskableOrigin))] : [];
    } catch {
        return [];
    }
}

/** Put values in a text of the app, once each: a value that holds `{name}` or `$&` is shown as it is. */
export function fillText(text, values = {}) {
    return String(text).replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));
}

/** A name short enough for a sentence: its start and its end. */
export function shortName(name, max = 80) {
    const chars = [...String(name)];
    return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 21).join('')}…${chars.slice(-20).join('')}`;
}

/**
 * May a page of `origin` send data to this one, served from `ownHostname`, with no question?
 * The author's sites, always. A page of this computer too, but only when this
 * page is itself served from this computer: that is how the feature is
 * developed and tested, and the published site never accepts it.
 */
export function isAllowedSender(origin, ownHostname = '') {
    if (typeof origin !== 'string' || !origin) return false;
    if (INCOMING_ALLOWED_ORIGINS.includes(origin)) return true;
    return isLoopbackHost(ownHostname) && isLoopbackHost(originHost(origin));
}

/** Is this one of the messages above (whatever its sender)? */
export function isIncomingMessage(data) {
    return !!data && typeof data === 'object' && typeof data.type === 'string' && data.type.startsWith('unditas:');
}

/** The site a message came from, as the user is told it: 'ferrucci-lab.com'. */
export function senderLabel(origin) {
    try {
        return new URL(String(origin)).host || String(origin);
    } catch {
        return String(origin || '');
    }
}

/**
 * A file name as it was sent, made safe to show and to use: no folder, no
 * control character (nor one that reverses the order of the letters: a name
 * must read as it is), not endless. '' when nothing usable is left.
 */
export function cleanIncomingName(name) {
    if (typeof name !== 'string') return '';
    const text = name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/[\\/]+/g, '_').trim();
    if (!text || text.length > MAX_NAME_LENGTH) return '';
    return text;
}

function extensionOf(name) {
    const match = String(name).toLowerCase().match(/\.[^.]+$/);
    return match ? match[0] : '';
}

/**
 * Read an 'unditas:open' message. The text is opened by the readers of text
 * tables, so the name has to be one of theirs (`.csv`, `.txt`…).
 * `content` is the text, or the Blob sent in its place; `size` its length.
 * `columns` is handed on as it came: incoming-columns.js says whether it is used.
 * @returns {{ok: true, id: string, name: string, content: string|Blob, size: number, columns: *, format: object|null}
 *   | {ok: false, id: string, reason: 'invalid'|'version'|'format', detail?: string}}
 */
export function readOpenRequest(data) {
    const id = typeof data?.id === 'string' && data.id && data.id.length <= MAX_ID_LENGTH ? data.id : '';
    const refuse = reason => ({ ok: false, id, reason });
    if (!data || typeof data !== 'object' || data.type !== INCOMING.open) return refuse('invalid');
    if (!Number.isInteger(data.v) || data.v < 1) return refuse('invalid');
    if (data.v > INCOMING_PROTOCOL_VERSION) return refuse('version');
    if (!id) return refuse('invalid');
    const name = cleanIncomingName(data.name);
    if (!name || !TEXT_TABLE_EXTENSIONS.includes(extensionOf(name))) return refuse('invalid');
    // A Blob is the file itself: the browser keeps its bytes out of the page's
    // memory, and hands it over without copying them.
    const isBlob = typeof Blob === 'function' && data.blob instanceof Blob;
    const content = isBlob ? data.blob : data.text;
    if (isBlob ? !content.size : typeof content !== 'string' || !content.trim()) return refuse('invalid');
    try {
        return { ok: true, id, name, content, size: isBlob ? content.size : content.length, columns: data.columns ?? null, format: readDeclaredFormat(data.format) };
    } catch (error) {
        return { ...refuse('format'), detail: error.detail };
    }
}

/**
 * The name a received file is opened under: its own, or, when a file of that
 * name is already open, the first free one of `name (2).csv`, `name (3).csv`…
 * — the file already open is kept, and the two can be told apart.
 * @param {string} name - as sent, cleaned
 * @param {Iterable<string>} openNames - the names of the files that are open, extension included
 */
export function uniqueIncomingName(name, openNames = []) {
    const taken = new Set(openNames);
    if (!taken.has(name)) return name;
    const extension = extensionOf(name);
    const base = extension ? name.slice(0, -extension.length) : name;
    const tail = extension ? name.slice(-extension.length) : '';
    for (let n = 2; ; n++) {
        const candidate = `${base} (${n})${tail}`;
        if (!taken.has(candidate)) return candidate;
    }
}

/** "Ready": this page listens, and what it can read. */
export function readyMessage() {
    return { type: INCOMING.ready, v: INCOMING_PROTOCOL_VERSION, accepts: [...INCOMING_ACCEPTS] };
}

/**
 * Tell the page that opened this one that it listens. The message carries
 * nothing, and is said to whoever that is: any site may send, and the browser
 * does not tell this page which one opened it.
 */
export function announceReady(opener) {
    if (!opener || typeof opener.postMessage !== 'function') return;
    const message = readyMessage();
    try { opener.postMessage(message, '*'); } catch { /* that page is gone */ }
}
