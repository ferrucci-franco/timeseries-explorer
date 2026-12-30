/* Open a CSV of your web app in Unditas (https://www.unditas.com), in one click.
 *
 *   button.addEventListener('click', () => {
 *       openInUnditas('run.csv', 't [s],x [m]\n0,1\n0.1,0.98\n')
 *           .then(() => { ... it is open ... })
 *           .catch((error) => { ... offer the file as a download; error.reason says why ... });
 *   });
 *
 * Copy this file into your site: it needs nothing else. The text goes from
 * your tab to the Unditas tab inside the browser, through no server. The user
 * is asked in Unditas before your site opens a file, unless they always allow it.
 *
 * The CSV: commas between cells, a point for decimals, one header row, the time
 * in the first column (numbers or ISO dates), units in brackets, 'x [m]', a dot
 * to group signals, 'run 1.x [m]', and an empty cell where there is no value.
 *
 * Another separator, dates such as 01/02/2026, codes that look like numbers? Say
 * so in a third argument: openInUnditas(name, text, { format: { dates: 'DMY' } }).
 *
 * How it works, the messages and the limits: https://www.unditas.com/developers/
 *
 */
(function (root) {
    'use strict';
    const TAB = 'unditas';
    const SILENT_MS = 20000;            // no sign of Unditas by then: say so
    const pending = new Map();          // id → { message, origin, resolve, reject, timer, watch }
    let tab = null;
    let count = 0;

    function settle(id, reason, name, detail) {
        const file = pending.get(id);
        if (!file) return;
        pending.delete(id);
        clearTimeout(file.timer);
        clearInterval(file.watch);
        if (!reason) file.resolve({ name });
        else file.reject(Object.assign(new Error('Unditas did not open the file: ' + reason + (detail ? ' (' + detail + ')' : '')), { reason, detail }));
    }

    root.addEventListener('message', (event) => {
        if (!tab || event.source !== tab) return;
        const data = event.data;
        if (!data || typeof data.type !== 'string') return;
        if (data.type === 'unditas:ready') {
            // Said again if the page loads itself again: what is still pending is sent again.
            for (const file of pending.values()) if (event.origin === file.origin) tab.postMessage(file.message, file.origin);
            return;
        }
        const file = pending.get(data.id);
        if (!file || event.origin !== file.origin) return;
        // It arrived. The user may now be reading the question: no time limit from here.
        if (data.type === 'unditas:received') clearTimeout(file.timer);
        if (data.type === 'unditas:loaded') settle(data.id, '', data.name);
        if (data.type === 'unditas:error') settle(data.id, data.reason || 'failed', '', data.detail);
    });

    /**
     * Call it in the click itself: a browser opens a tab only then.
     * @param {string} name - with the extension of a text table: 'run.csv', 'run.txt'…
     * @param {string} text - the content of the file
     * @param {object} [options]
     * @param {object} [options.format] - how to read the text, where it does not say it by itself:
     *   { delimiter: ';', decimal: ',', time: 't [s]', dates: 'DMY', types: { Code: 'text' } }, each optional
     * @param {string} [options.address] - another copy of Unditas, for tests
     * @returns {Promise<{name: string}>} rejected with an Error whose `reason` is 'blocked' (the browser
     *   refused the tab), 'silent' (no answer), 'closed' (its tab was closed), or one of Unditas' own:
     *   'denied', 'limit', 'size', 'origin', 'format' (`detail` says why), 'invalid', 'version', 'failed'
     */
    root.openInUnditas = function (name, text, options) {
        const address = new URL((options && options.address) || 'https://www.unditas.com/');
        const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + '-' + (++count);
        // The tab of an earlier click if it is still there, or a new one. Never
        // give it an address here: one that differs would load the page again,
        // and what is open in it would be lost.
        tab = root.open('', TAB);
        if (!tab) return Promise.reject(Object.assign(new Error('The browser refused the tab'), { reason: 'blocked' }));
        let fresh = false;
        try { fresh = tab.location.href === 'about:blank'; } catch (e) { /* a page of another site: Unditas is there */ }
        const done = new Promise((resolve, reject) => {
            pending.set(id, {
                message: { type: 'unditas:open', v: 1, id, name, text, ...(options && options.format ? { format: options.format } : {}) },
                origin: address.origin,
                resolve,
                reject,
                timer: setTimeout(() => settle(id, 'silent'), SILENT_MS),
                watch: setInterval(() => { if (tab.closed) settle(id, 'closed'); }, 1000),
            });
        });
        if (fresh) {
            address.hash = 'receive';
            tab.location.replace(address.href);
        } else {
            tab.postMessage({ type: 'unditas:ping', v: 1 }, address.origin);
        }
        tab.focus();
        return done;
    };
})(window);
