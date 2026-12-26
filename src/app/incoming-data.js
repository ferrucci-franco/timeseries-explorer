// Data sent to this page by another app of the same author, with one button
// there ("Open in unditas" in Bloquitos, ferrucci-lab.com/bloquitos).
//
// The other app opens this page in a tab of its own (`window.open`), and the
// two pages then talk through `postMessage`: nothing goes through a server,
// nothing is put in the address. What arrives is the text of a file and its
// name, and it is opened exactly as if the user had picked that file by hand.
//
// The messages (all plain objects, `type` always present):
//
//   this page → the app that opened it
//     { type: 'unditas:ready', v: 1 }                 the page listens: said once when it
//                                                     starts, and in answer to a ping
//     { type: 'unditas:received', id }                the file arrived and is being opened
//     { type: 'unditas:loaded', id, name }            it is open, under `name`
//     { type: 'unditas:error', id, reason }           it is not: 'invalid' (the message is
//                                                     not one this page reads), 'version'
//                                                     (made for a newer page), 'failed'
//                                                     (the file could not be opened, or
//                                                     the user cancelled)
//
//   the app → this page
//     { type: 'unditas:ping', v: 1 }                  are you there? → 'unditas:ready'
//     { type: 'unditas:open', v: 1, id, name, text }  open this file
//
// Only pages of the origins below are listened to; a message from anywhere
// else is dropped without an answer. The browser states the origin of a
// message, and a page cannot forge it.
//
// This module is the logic only (no DOM, so it runs in Node:
// scripts/test-incoming-data.mjs). The page's side is
// src/app/methods/incoming-data-methods.js, and the few lines of index.html
// (`incoming-boot`) that say "ready" before the app's code has loaded.
// The whole of it is described in docs/open-from-another-app.md.

import { TEXT_TABLE_EXTENSIONS } from './text-file-formats.js';

export const INCOMING_PROTOCOL_VERSION = 1;

/** The sites whose pages may send data. */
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
 * May a page of `origin` send data to this one, served from `ownHostname`?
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
 * control character, not endless. '' when nothing usable is left.
 */
export function cleanIncomingName(name) {
    if (typeof name !== 'string') return '';
    const text = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]+/g, '_').trim();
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
 * @returns {{ok: true, id: string, name: string, text: string} | {ok: false, id: string, reason: 'invalid'|'version'}}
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
    if (typeof data.text !== 'string' || !data.text.trim()) return refuse('invalid');
    return { ok: true, id, name, text: data.text };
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

/**
 * Tell the page that opened this one that it listens. The message carries
 * nothing, and is addressed to each site that may send: a page of any other
 * origin never sees it. (A page served from this computer says it to whoever
 * opened it, since a local sender's port cannot be known.)
 */
export function announceReady(opener, ownHostname = '') {
    if (!opener || typeof opener.postMessage !== 'function') return;
    const message = { type: INCOMING.ready, v: INCOMING_PROTOCOL_VERSION };
    const targets = isLoopbackHost(ownHostname) ? ['*'] : INCOMING_ALLOWED_ORIGINS;
    for (const target of targets) {
        try { opener.postMessage(message, target); } catch { /* that page is gone */ }
    }
}
