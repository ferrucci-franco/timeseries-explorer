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
//   · the sender is told what became of it: received, loaded, or not;
//   · a site that is not the author's opens nothing before the user says yes,
//     for this file or for good ("Always allow", kept in this browser and
//     taken back in Settings → Files), and only so many files, so long.
//
// Not in the guide's frame, and not in the desktop edition, which no web page
// opens.

import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import { declaredCsvProfile } from '../../parsers/csv-declared-format.js';
import { DEMO_MODE } from '../demo-mode.js';
import {
    INCOMING,
    INCOMING_HASH,
    INCOMING_MAX_OPEN,
    INCOMING_MAX_QUEUED,
    INCOMING_MAX_STRIKES,
    INCOMING_MAX_TEXT_LENGTH,
    announceReady,
    fillText,
    isIncomingMessage,
    parseAllowedSites,
    readOpenRequest,
    readyMessage,
    senderLabel,
    senderStanding,
    shortName,
    uniqueIncomingName,
} from '../incoming-data.js';

// How long a page opened to receive something waits before saying that
// nothing came. The sender answers "ready" at once, so a transfer that works
// takes well under a second; this only has to outlast a slow phone.
export const INCOMING_WAIT_MS = 12000;

/** Where the sites of "Always allow" are kept. */
export const INCOMING_SITES_KEY = 'unditas.incoming.sites';
// The browser keeps nothing (private mode): for as long as the page is open.
let sitesInMemory = null;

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
            // origin → { queued, strikes, round } for a site that is not the author's
            senders: new Map(),
            chain: Promise.resolve(),
            active: 0,
            waiting: null,
            // Opened to receive something, and nothing has come yet.
            expecting: asked,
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
            announceReady(opener);
        }
        if (this._incoming.expecting) this._incomingWait();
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
        const text = fillText(i18n.t(key), values);
        const before = new Set(document.querySelectorAll('.modal-overlay'));
        Modal.alert(i18n.t('incomingTitle'), text, { icon: '📨' });
        const overlay = [...document.querySelectorAll('.modal-overlay')].find(node => !before.has(node));
        const close = () => overlay?.isConnected && overlay.querySelector('button')?.click();
        close.isOpen = () => !!overlay?.isConnected;
        return close;
    };

    /** The sites the user always allows. Read each time: another tab may have changed them. */
    proto._incomingSites = function() {
        if (sitesInMemory) return [...sitesInMemory];
        try { return parseAllowedSites(globalThis.localStorage?.getItem(INCOMING_SITES_KEY)); } catch (_) { return []; }
    };

    proto._setIncomingSite = function(origin, allowed) {
        const sites = this._incomingSites().filter(site => site !== origin);
        if (allowed) sites.push(origin);
        try {
            globalThis.localStorage.setItem(INCOMING_SITES_KEY, JSON.stringify(sites));
            sitesInMemory = null;
        } catch (_) {
            sitesInMemory = sites;
        }
    };

    proto._incomingStanding = function(origin) {
        return senderStanding(origin, globalThis.location?.hostname, this._incomingSites());
    };

    /** The list of those sites, for Settings → Files, each with a button that takes it off. */
    proto._incomingSitesSettings = function() {
        if (this.capabilities?.isDesktop || globalThis.omvDesktop) return null;
        const box = document.createElement('div');
        box.className = 'incoming-sites';
        const title = document.createElement('div');
        title.className = 'plot-settings-label incoming-sites-title';
        title.textContent = i18n.t('incomingSitesTitle');
        const help = document.createElement('p');
        help.className = 'plot-settings-help';
        help.textContent = i18n.t('incomingSitesHelp');
        const list = document.createElement('ul');
        const draw = () => {
            const sites = this._incomingSites();
            list.replaceChildren(...sites.map((origin) => {
                const row = document.createElement('li');
                const name = document.createElement('span');
                name.textContent = senderLabel(origin);
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'modal-btn modal-btn-cancel';
                remove.textContent = i18n.t('incomingSitesRemove');
                remove.setAttribute('aria-label', `${i18n.t('incomingSitesRemove')}: ${name.textContent}`);
                remove.addEventListener('click', () => { this._setIncomingSite(origin, false); draw(); });
                row.append(name, remove);
                return row;
            }));
            if (!sites.length) {
                const none = document.createElement('li');
                none.className = 'incoming-sites-none';
                none.textContent = i18n.t('incomingSitesNone');
                list.append(none);
            }
        };
        draw();
        box.append(title, help, list);
        return box;
    };

    /** What the page remembers of a site that is not the author's. */
    proto._incomingSender = function(origin) {
        const { senders } = this._incoming;
        if (!senders.has(origin)) senders.set(origin, { queued: 0, strikes: 0, round: 0 });
        return senders.get(origin);
    };

    // Said to the user about a site that is not the author's: never two
    // dialogs one over the other, however many messages it sends.
    proto._incomingExplainSender = function(key, values) {
        const state = this._incoming;
        if (state.senderNotice?.isOpen()) return;
        state.senderNotice = this._incomingExplain(key, values);
    };

    /** Too many files from this site, or too long a text? The reason, or ''. */
    proto._incomingOverLimit = function(origin, size) {
        if (size > INCOMING_MAX_TEXT_LENGTH) return 'size';
        const { queued } = this._incomingSender(origin);
        const open = [...this.files.values()].filter(entry => entry.received?.origin === origin).length;
        return queued >= INCOMING_MAX_QUEUED || open + queued >= INCOMING_MAX_OPEN ? 'limit' : '';
    };

    /** Ask the user about a file of a site that is not always allowed. → may it be opened? */
    proto._askIncoming = async function(request, origin) {
        const source = senderLabel(origin);
        const answer = await Modal.choice(fillText(i18n.t('incomingAskBody'), {
            source,
            name: shortName(request.name),
            size: this._formatFileSize(request.size),
        }), {
            title: i18n.t('incomingAskTitle'),
            icon: '📨',
            className: 'modal-dialog-incoming',
            // Neither a click beside the buttons nor a key pressed out of
            // habit says yes: the question may come up while the user types.
            requireChoice: true,
            choices: [
                { value: 'no', text: i18n.t('incomingAskRefuse'), autoFocus: true },
                { value: 'always', text: i18n.t('incomingAskAlways') },
                { value: 'once', text: i18n.t('incomingAskOpen'), className: 'modal-btn-confirm' },
            ],
        });
        if (answer === 'always') this._setIncomingSite(origin, true);
        return answer === 'always' || answer === 'once';
    };

    proto._onIncomingMessage = function(event) {
        const state = this._incoming;
        if (!state || !event) return;
        const { origin, data } = event;
        if (!isIncomingMessage(data)) return;
        const standing = this._incomingStanding(origin);
        const reply = (message) => {
            try { event.source?.postMessage(message, origin); } catch (_) { /* the sender is gone, or has no address */ }
        };
        const source = senderLabel(origin);
        if (standing === 'refused') {
            // Said here only to a user who is waiting for it.
            if (data.type !== INCOMING.open) return;
            const waited = state.expecting;
            state.expecting = false;
            if (waited) this._incomingStopWaiting({ closeOverlay: true });
            reply({ type: INCOMING.error, id: readOpenRequest(data).id, reason: 'origin' });
            if (waited) this._incomingExplain('incomingOriginBody', { source });
            return;
        }
        if (data.type === INCOMING.ping) {
            reply(readyMessage());
            return;
        }
        // A message of a kind this version does not know: not for it.
        if (data.type !== INCOMING.open) return;

        state.expecting = false;
        const own = standing === 'own';
        const sender = own ? null : this._incomingSender(origin);
        const request = readOpenRequest(data);
        // Two sites may use the same id: each has its own answers.
        const key = `${origin} ${request.id}`;
        const known = request.ok && state.requests.get(key);
        if (known) {
            this._incomingStopWaiting({ closeOverlay: false });
            reply(known);
            return;
        }
        if (standing === 'ask' && sender.strikes >= INCOMING_MAX_STRIKES) {
            this._incomingStopWaiting({ closeOverlay: true });
            reply({ type: INCOMING.error, id: request.id, reason: 'denied' });
            return;
        }
        const reason = !request.ok ? request.reason : own ? '' : this._incomingOverLimit(origin, request.size);
        this._incomingStopWaiting({ closeOverlay: !!reason || standing === 'ask' });
        if (reason) {
            reply({ type: INCOMING.error, id: request.id, reason, ...(request.detail ? { detail: request.detail } : {}) });
            const body = { version: 'incomingVersionBody', limit: 'incomingLimitBody', size: 'incomingSizeBody', format: 'incomingFormatBody' }[reason] || 'incomingInvalidBody';
            const values = { source, count: INCOMING_MAX_OPEN, size: this._formatFileSize(INCOMING_MAX_TEXT_LENGTH) };
            if (own) this._incomingExplain(body, values);
            else {
                // Files that pile up behind an open question are turned down
                // without a dialog over it.
                if (standing === 'ask') sender.strikes += reason === 'limit' ? 0 : 1;
                if (reason !== 'limit' || !sender.queued) this._incomingExplainSender(body, values);
            }
            return;
        }
        const answer = (message) => {
            state.requests.set(key, message);
            reply(message);
        };
        answer({ type: INCOMING.received, id: request.id });
        state.active += 1;
        if (sender) sender.queued += 1;
        const round = sender?.round;
        const open = async () => {
            // Asked again here: the user may have answered for good meanwhile,
            // or taken the site off the list.
            if (this._incomingStanding(origin) === 'ask') {
                // A no is a no to all that was already waiting from this site.
                const yes = round === sender.round && await this._askIncoming(request, origin);
                if (!yes) {
                    if (round === sender.round) {
                        sender.round += 1;
                        sender.strikes += 1;
                    }
                    return { reason: 'denied' };
                }
                sender.strikes = 0;
            }
            const name = await this._openIncomingFile(request, origin);
            // Another site is not told that a file of this name was open.
            return name ? { name: own ? name : request.name } : { reason: 'failed' };
        };
        // One at a time, in the order they came.
        state.chain = state.chain
            .then(open)
            .catch((err) => {
                if (err?.reason === 'format') {
                    this._incomingExplain('incomingFormatBody', { source });
                    return { reason: 'format', detail: err.detail };
                }
                console.error('[incoming data]', err);
                return { reason: 'failed' };
            })
            .then((outcome) => {
                state.active -= 1;
                if (sender) sender.queued -= 1;
                answer(outcome.name
                    ? { type: INCOMING.loaded, id: request.id, name: outcome.name }
                    : { type: INCOMING.error, id: request.id, reason: outcome.reason, ...(outcome.detail ? { detail: outcome.detail } : {}) });
            });
    };

    /**
     * Open a file that was sent, as a file picked by hand is opened.
     * @returns {Promise<string|null>} the name it is open under, or null when
     * it could not be opened (the load has said why) or was cancelled
     * @throws {import('../../parsers/csv-declared-format.js').CsvFormatError} when
     * the format it was sent with does not fit it
     */
    proto._openIncomingFile = async function(request, origin) {
        const openNames = [...this.files.values()].map(entry => this._fileDisplayName(entry));
        const name = uniqueIncomingName(request.name, openNames);
        const file = new File([request.content], name, { type: 'text/plain' });
        const csvProfile = request.format
            ? declaredCsvProfile(this.csvParser, await this._readFileSampleBuffer(file), request.format)
            : null;
        // The numbers, already read: from the author's sites only, and only for a
        // file read the usual way (incoming-columns.js).
        const columns = !csvProfile && this._incomingStanding(origin) === 'own' ? request.columns : null;
        const loaded = await this.loadFiles([{ file, fileHandle: null, csvProfile, columns }]);
        const result = loaded.find(item => this.files.has(item.fileId));
        if (!result) return null;
        const entry = this.files.get(result.fileId);
        // Where it came from: there is no file on disk behind it (see
        // _refuseReloadOfReceivedFile).
        entry.received = { origin, declared: request.format ? Object.keys(request.format) : [] };
        const shown = this._fileDisplayName(entry);
        this._showTransientStatus?.(fillText(i18n.t('incomingOpened'), { name: shown, source: senderLabel(origin) }), 4000);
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
            fillText(i18n.t('incomingReloadBody'), { name: this._fileDisplayName(entry), source: senderLabel(entry.received.origin) }),
            { icon: '🔄' },
        );
        return true;
    };
}
