# Opening data sent by another app

Bloquitos (<https://ferrucci-lab.com/bloquitos/>, the author's block-diagram
simulator) has a button "Open in unditas": the curves of a simulation open here
with one click, with no file downloaded and none picked. This page is what the
web app does for that, and what an app has to do to use it.

## What happens

1. The other app opens this page in a tab of its own, called `unditas`
   (`window.open`), at `https://www.unditas.com/#receive`.
2. This page tells the page that opened it "ready" — from a few lines of
   `index.html`, before the app's code has loaded.
3. The other app sends the text of a CSV and its name (`postMessage`).
4. The file is opened by `loadFiles`, the very path of a file picked by hand:
   the same names, units and objects (`k = 10 N/m.x [m]` is the signal `x`,
   in metres, of the object `k = 10 N/m`), the same choice between memory and
   memory-saving mode. Nothing is plotted, as after opening a file.
5. The other app is told what became of it: received, loaded, or not.

The data goes from one tab to the other inside the browser. Nothing goes
through a server, and nothing is written in the address, which is back to
`https://www.unditas.com/` as soon as the page has read `#receive`.

## The messages

Plain objects, sent with `postMessage`. `v` is the version of this exchange, 1.

| From | Message | Meaning |
| --- | --- | --- |
| unditas | `{ type: 'unditas:ready', v: 1 }` | The page listens. Said once when it starts, and in answer to a ping. |
| app | `{ type: 'unditas:ping', v: 1 }` | Are you there? Answered with `unditas:ready`. |
| app | `{ type: 'unditas:open', v: 1, id, name, text }` | Open this file. `id`: any string of the sender's, at most 100 characters, different for each file sent. `name`: the file's name, with the extension of a text table (`.csv`, `.txt`, `.tsv`, `.dat`…). `text`: its content. |
| unditas | `{ type: 'unditas:received', id }` | The file arrived and is being opened. |
| unditas | `{ type: 'unditas:loaded', id, name }` | It is open, under `name` (see "Never in place of an open file"). |
| unditas | `{ type: 'unditas:error', id, reason }` | It is not open. `reason`: `invalid` (the message is not one this page reads: no id, no text, a name that is not a text table's), `version` (`v` is newer than the page: it is to be reloaded), `failed` (the reader refused the file, or the user cancelled; the page has said why). |

A request sent twice with the same `id` is opened once; the second is answered
with what was last said about the first. So a sender that is not sure its
message arrived sends it again.

## Who may send

Only pages of `https://ferrucci-lab.com` (and `https://www.ferrucci-lab.com`).
The browser states the origin of every message and a page cannot forge it; a
message from any other origin is dropped without an answer, and "ready" is
addressed to those origins alone, so a page of another site that opens unditas
hears nothing from it. The list is `INCOMING_ALLOWED_ORIGINS` in
`src/app/incoming-data.js`, and again in the `incoming-boot` lines of
`index.html` (`npm run test:incoming-data` checks the two agree).

A page served from this computer (`localhost`, `127.0.0.1`) also listens to
pages of this computer: that is how the feature is developed and tested. The
published site never does.

The file itself is read by the same readers as any file the user opens, with
the same limits.

## Never in place of an open file

A file that arrives never replaces one that is open, so pressing the button
again after changing the simulation loses nothing: the tab is the same, the
page is not reloaded, and the new file opens beside the others. When a file
of that name is already open, the new one is `name (2).csv`, then
`name (3).csv`…; `unditas:loaded` says the name it got.

## When it does not work

- **Nothing arrives.** A page opened with `#receive` says "Receiving data…"
  while it waits, and after 12 seconds (`INCOMING_WAIT_MS`) says that nothing
  arrived and that the file can be downloaded in the other app and opened
  here. What arrives later is still opened, and the notice goes away. The
  usual cause is a phone that put the other app's tab to sleep.
- **The two pages cannot talk.** The browser built into some apps (a chat, a
  mail client) opens the new page with no link to the one that opened it.
  The page then says so at once.
- **A message it cannot read**, or one made for a newer version: one sentence
  here, `unditas:error` there.
- **The file cannot be opened**: the dialog every failed load shows, and
  `unditas:error` with `failed`.
- **Reload** has no file on disk to read for a file that was sent, and says
  so instead of asking the user to pick one.
- **A new version of the web app.** A page that is waiting for a file, or
  opening one, is not reloaded for a new build (`_versionCheckBusy`).

## What an app has to do

```js
const UNDITAS = 'https://www.unditas.com';
let tab = null;        // the unditas tab
let pending = null;    // the message to send, until unditas says it is loaded

window.addEventListener('message', (event) => {
    if (event.origin !== UNDITAS || event.source !== tab) return;
    const message = event.data;
    if (message.type === 'unditas:ready' && pending) tab.postMessage(pending, UNDITAS);
    if (message.type === 'unditas:loaded' && message.id === pending?.id) pending = null;   // open, as message.name
    if (message.type === 'unditas:error' && message.id === pending?.id) pending = null;    // offer the file as a download
});

// In the click of the button (a browser only opens a tab from a click):
function openInUnditas(name, text) {
    pending = { type: 'unditas:open', v: 1, id: String(Date.now()), name, text };
    // The tab of an earlier click if it is still open — the page in it is
    // not touched, and the browser brings it forward — a new one otherwise.
    tab = window.open('', 'unditas');
    let fresh = false;
    try { void tab.location.href; fresh = true; } catch { /* another site's page: unditas is there */ }
    if (fresh) tab.location.replace(`${UNDITAS}/#receive`);
    else tab.postMessage({ type: 'unditas:ping', v: 1 }, UNDITAS);
    // No 'unditas:received' after some twenty seconds: say so, and offer the download.
}
```

- `window.open` returns `null` when the browser refuses the tab: offer the
  download.
- Never give the tab an address when it may already hold unditas
  (`window.open(url, 'unditas')`): an address that differs from the page's
  loads the page again, and everything open in it is lost. Hence the empty
  address above, and the address given only to a tab that is new.
- The message is sent on every `unditas:ready` while it is pending: the page
  may have reloaded itself between two of them.

## Constraints

- **No cross-origin isolation.** The exchange needs the page to keep its
  opener. `Cross-Origin-Opener-Policy: same-origin` — the header
  `docs/optimization-blueprint.md` proposes in step 1.1 — would cut it:
  `window.opener` would be `null`, and the button would stop working. If
  that step is ever taken, this has to be solved first.
- **Text tables only.** The message carries text. Another format would need a
  new field (bytes), under a new version of the exchange.
- **The web app only.** Full Desktop and the portable page are opened by no
  web page.

## Where it is

- `src/app/incoming-data.js` — the rules, with no DOM: whose messages are
  read, what a request has to hold, the name of a second file.
  `npm run test:incoming-data`.
- `src/app/methods/incoming-data-methods.js` — the page's side: listening,
  waiting, opening, answering, and the refusal of Reload.
- `index.html`, `<script id="incoming-boot">` — "ready", and the keeping of
  what arrives, before the app's code has loaded.
- `scripts/e2e-open-from-app.mjs` (`npm run e2e:open-from-app`) — the whole
  exchange in a browser, the app at its published address and a page at
  `https://ferrucci-lab.com` doing what Bloquitos does.

Not tested here: Safari. Its rules for a tab in the background (the sender,
once unditas is in front) are the main risk on an iPhone; that is why "ready"
is said so early, and why a page that received nothing says so.
