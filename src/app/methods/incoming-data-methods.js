// Data sent by another app ("Open in unditas" in Bloquitos), on the page's
// side. The messages, and who may send them, are in src/app/incoming-data.js;
// docs/open-from-another-app.md describes the whole exchange.
//
//   · `initIncomingData()` — at start. A page that another page opened
//     listens to it: it takes the messages the few lines of index.html
//     (`incoming-boot`) kept while the app's code was loading, then every one
//     that comes after. An address ending in `#receive` says the page was
//     opened to receive something: it says so while it waits, and says so
//     plainly when nothing comes (the other page was put to sleep by the
//     phone, or the browser cut the link between the two).
//   · a file that arrives is opened by `loadFiles`, the very path of a file
//     picked by hand — so the names, the units, the objects and the choice
//     between memory and memory-saving mode are the same. It never replaces a
//     file that is open: a second one of the same name is `name (2).csv`.
//   · the sender is told what became of it: received, loaded, or not.
//
// Not in the guide's frame, and not in the desktop edition, which no web page
// opens.

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { DEMO_MODE } from '../demo-mode.js';
import {
    INCOMING,
    INCOMING_HASH,
    INCOMING_PROTOCOL_VERSION,
    announceReady,
    isAllowedSender,
    isIncomingMessage,
    readOpenRequest,
    senderLabel,
    uniqueIncomingName,
} from '../incoming-data.js';

// How long a page opened to receive something waits before saying that
// nothing came. The sender answers "ready" at once, so a transfer that works
// takes well under a second; this only has to outlast a slow phone.
export const INCOMING_WAIT_MS = 12000;

export function installIncomingDataMethods(TargetClass) {
    const proto = TargetClass.prototype;

    proto.initIncomingData = function() {
        if (this._incoming || DEMO_MODE) return;
        if (this.capabilities?.isDesktop || globalThis.omvDesktop) return;
        const location = globalThis.location;
        if (!location || !/^https?:$/.test(location.protocol)) return;

        // Read once, then taken out of the address: a reload, a bookmark or a
        // link copied later is not a page waiting for data.
        const asked = location.hash === INCOMING_HASH;
        if (asked) {
            try { globalThis.history?.replaceState?.(globalThis.history.state, '', `${location.pathname}${location.search}`); } catch (_) { /* the address stays */ }
        }
        let opener = null;
        try { opener = globalThis.opener && globalThis.opener !== globalThis ? globalThis.opener : null; } catch (_) { /* no opener */ }
        if (!opener) {
            // Opened to receive, by a page this one cannot hear: the browser
            // of an app (a chat, a mail) often opens links that way.
            if (asked) this._incomingExplain('incomingNoSenderBody');
            return;
        }

        this._incoming = {
            // id → the last message sent about it: a request sent twice is
            // answered again, and opened once.
            requests: new Map(),
            chain: Promise.resolve(),
            active: 0,
            waiting: null,
            notice: null,
        };
        const onMessage = event => this._onIncomingMessage(event);
        globalThis.addEventListener('message', onMessage);
        // What arrived while the app's code was loading.
        const boot = globalThis.__unditasIncoming;
        if (boot && Array.isArray(boot.queue)) {
            if (boot.listener) globalThis.removeEventListener('message', boot.listener);
            for (const event of boot.queue.splice(0)) onMessage(event);
        } else {
            announceReady(opener, location.hostname);
        }
        if (asked && !this._incoming.requests.size) this._incomingWait();
    };

    /** Is something being received, or awaited? (A reload now would lose it.) */
    proto._incomingBusy = function() {
        const state = this._incoming;
        if (state && (state.active > 0 || state.waiting)) return true;
        return (globalThis.__unditasIncoming?.queue?.length || 0) > 0;
    };

    // The page was opened to receive something, and it is not here yet.
    proto._incomingWait = function() {
        const state = this._incoming;
        const overlay = this._showBusyOverlay({ title: i18n.t('incomingWaitingTitle'), hint: i18n.t('incomingWaitingHint') });
        const timer = setTimeout(() => {
            this._incomingStopWaiting({ closeOverlay: true });
            state.notice = this._incomingExplain('incomingNothingBody');
        }, INCOMING_WAIT_MS);
        state.waiting = { timer, overlay };
    };

    // A file's own loading overlay takes the waiting one's place (the same
    // element, see _showFileLoadingOverlay), so it is closed here only when
    // no load follows.
    proto._incomingStopWaiting = function({ closeOverlay = false } = {}) {
        const state = this._incoming;
        const waiting = state?.waiting;
        if (waiting) {
            clearTimeout(waiting.timer);
            state.waiting = null;
            if (closeOverlay) waiting.overlay.close();
        }
        // "Nothing arrived" is no longer true.
        state?.notice?.();
        if (state) state.notice = null;
    };

    // One plain sentence, in a dialog. Returns a function that closes it.
    proto._incomingExplain = function(key, values = {}) {
        let text = i18n.t(key);
        for (const [name, value] of Object.entries(values)) text = text.replace(`{${name}}`, value);
        const before = new Set(document.querySelectorAll('.modal-overlay'));
        Modal.alert(i18n.t('incomingTitle'), text, { icon: '📨' });
        const overlay = [...document.querySelectorAll('.modal-overlay')].find(node => !before.has(node));
        return () => overlay?.isConnected && overlay.querySelector('button')?.click();
    };

    proto._onIncomingMessage = function(event) {
        const state = this._incoming;
        if (!state || !event) return;
        // Only the author's sites are listened to; anything else is dropped
        // without a word, so a page that tries learns nothing.
        if (!isAllowedSender(event.origin, globalThis.location?.hostname)) return;
        const data = event.data;
        if (!isIncomingMessage(data)) return;
        const reply = (message) => {
            try { event.source?.postMessage(message, event.origin); } catch (_) { /* the sender is gone */ }
        };
        if (data.type === INCOMING.ping) {
            reply({ type: INCOMING.ready, v: INCOMING_PROTOCOL_VERSION });
            return;
        }
        // A message of a kind this version does not know: not for it.
        if (data.type !== INCOMING.open) return;

        const request = readOpenRequest(data);
        const source = senderLabel(event.origin);
        this._incomingStopWaiting({ closeOverlay: !request.ok });
        if (!request.ok) {
            reply({ type: INCOMING.error, id: request.id, reason: request.reason });
            this._incomingExplain(request.reason === 'version' ? 'incomingVersionBody' : 'incomingInvalidBody', { source });
            return;
        }
        const known = state.requests.get(request.id);
        if (known) {
            reply(known);
            return;
        }
        const answer = (message) => {
            state.requests.set(request.id, message);
            reply(message);
        };
        answer({ type: INCOMING.received, id: request.id });
        state.active += 1;
        // One at a time, in the order they came.
        state.chain = state.chain
            .then(() => this._openIncomingFile(request, event.origin))
            .then(
                name => answer(name
                    ? { type: INCOMING.loaded, id: request.id, name }
                    : { type: INCOMING.error, id: request.id, reason: 'failed' }),
                (err) => {
                    console.error('[incoming data]', err);
                    answer({ type: INCOMING.error, id: request.id, reason: 'failed' });
                },
            )
            .finally(() => { state.active -= 1; });
    };

    /**
     * Open a file that was sent, as a file picked by hand is opened.
     * @returns {Promise<string|null>} the name it is open under, or null when
     * it could not be opened (the load has said why) or was cancelled
     */
    proto._openIncomingFile = async function(request, origin) {
        const openNames = [...this.files.values()].map(entry => this._fileDisplayName(entry));
        const name = uniqueIncomingName(request.name, openNames);
        const file = new File([request.text], name, { type: 'text/plain' });
        const loaded = await this.loadFiles([{ file, fileHandle: null }]);
        const result = loaded.find(item => this.files.has(item.fileId));
        if (!result) return null;
        const entry = this.files.get(result.fileId);
        // Where it came from: there is no file on disk behind it (see
        // _refuseReloadOfReceivedFile).
        entry.received = { origin };
        const shown = this._fileDisplayName(entry);
        this._showTransientStatus?.(i18n.t('incomingOpened').replace('{name}', shown).replace('{source}', senderLabel(origin)), 4000);
        return shown;
    };

    /**
     * Reload has nothing to read for a file another app sent: there is no
     * file on disk, and the app that sent it may have moved on. Said plainly
     * instead of asking the user to pick a file that does not exist.
     */
    proto._refuseReloadOfReceivedFile = async function(entry) {
        if (!entry?.received) return false;
        await Modal.alert(
            i18n.t('fileInMemoryReloadTitle'),
            i18n.t('incomingReloadBody')
                .replace('{name}', this._fileDisplayName(entry))
                .replace('{source}', senderLabel(entry.received.origin)),
            { icon: '🔄' },
        );
        return true;
    };
}
