# Opening data sent by another app

Bloquitos (<https://ferrucci-lab.com/bloquitos/>, the author's block-diagram
simulator) has a button "Open in unditas": the curves of a simulation open here
with one click, with no file downloaded and none picked. Any other web app can
do the same, with the user's permission. This page is what the web app does for
that; what an app has to do to use it is on the site, at
<https://www.unditas.com/developers/> (`public/developers/`).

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
| unditas | `{ type: 'unditas:ready', v: 1, accepts }` | The page listens. Said once when it starts, and in answer to a ping. `accepts`: what it reads besides `text`, `['blob', 'columns']` ("A file whose numbers are already read"). |
| app | `{ type: 'unditas:ping', v: 1 }` | Are you there? Answered with `unditas:ready`. |
| app | `{ type: 'unditas:open', v: 1, id, name, text }` | Open this file. `id`: any string of the sender's, at most 100 characters, different for each file sent. `name`: the file's name, with the extension of a text table (`.csv`, `.txt`, `.tsv`, `.dat`…). `text`: its content. `format`, optional: how to read it ("How the file is read"). |
| unditas | `{ type: 'unditas:received', id }` | The file arrived and is being opened, or the user is being asked. |
| unditas | `{ type: 'unditas:loaded', id, name }` | It is open, under `name` (see "Never in place of an open file"). |
| unditas | `{ type: 'unditas:error', id, reason }`, with `detail` for `format` | It is not open. `reason`: `invalid` (the message is not one this page reads: no id, no text, a name that is not a text table's), `version` (`v` is newer than the page: it is to be reloaded), `failed` (the reader refused the file, or the user cancelled; the page has said why), `denied` (the user said no to the site), `limit` (too many files of the site), `size` (too long a text), `origin` (the page has no https address). |

A request sent twice with the same `id` is opened once; the second is answered
with what was last said about the first. So a sender that is not sure its
message arrived sends it again.

## How the file is read

Without `format`, as a file picked by hand: separator, decimal mark, time
column, order of the dates and types are found in the text. That is a guess
where the text can be read in two ways (01/02/2026, a column of codes, a column
of years), and a wrong one shows a wrong curve with no warning. So the app that
sends the file may say it, in whole or in part:

| Field | Values | Meaning |
| --- | --- | --- |
| `delimiter` | `','` `';'` `'\t'` `'\|'` | Between cells. |
| `decimal` | `'.'` `','` | In numbers; the other mark then groups thousands. |
| `time` | a header, or `null` | The time column, or none. |
| `dates` | `'YMD'` `'DMY'` `'MDY'` | The order of a date's parts. |
| `types` | `{ header: 'number' \| 'text' }` | What a column holds. |

What is said wins over what the text looks like, and the rest is found as
always. What does not fit the start of the file (no such column, dates that do
not read in that order, 1.5 with a decimal comma) opens nothing: `format`, with
the cause in `detail`, and one sentence here. A field this version does not
know is left out.

`src/parsers/csv-declared-format.js` makes a parsing profile of it, the one the
parsing options make (`profileSource: 'user'`), so the file is read alike in
memory and in memory-saving mode, and its parsing options open on what was said.

## A file whose numbers are already read

Bloquitos holds the curves as numbers. A sweep of 8 runs of 40 000 instants is
85 MB of text, and reading it back into the same numbers took more than 2 GB
for a moment: an iPhone closes the page. So, when "ready" says so in
`accepts`, `unditas:open` may hold, in place of `text`:

- `blob`: the file, as a Blob. Its bytes stay out of the memory of the pages,
  and are handed over without being copied. Any site may send one; the limit of
  size is the same.
- `columns`, with it: one `Float64Array` for each column of the file, in its
  order, the time first; NaN for an empty cell. Read from the author's sites
  only (`standing` is `own`), left out of any other's message.

With `columns`, the names, units, objects and types still come from the file:
from its first MB, as for every CSV, and through the same code
(`CsvParser.fromColumns`). Its first and last rows are read and compared with
the columns. At the first difference, or for a file that is not a plain table
with a numeric time first, the columns are dropped and the file is read as any
other (`src/app/incoming-columns.js`). So what opens is what the file holds,
and a file past the memory-saving limit opens in that mode, as by hand.

## Who may send

The browser states the origin of every message and a page cannot forge it.

| Origin | What happens |
| --- | --- |
| `https://ferrucci-lab.com`, `https://www.ferrucci-lab.com` (`INCOMING_ALLOWED_ORIGINS`) | Opened, with no question. |
| Any other `https` site, or a page served from the user's computer (`http://localhost`, `127.0.0.1`) | The user is asked: Refuse, Always allow this site, Open. |
| Plain `http`, a page opened from the disk, a sandboxed frame (`null`) | Refused (`origin`; a page with no origin cannot be answered). Anybody on the network can alter an http page, and a page with no origin cannot be named in the question. |

"Always allow" is kept in this browser (`localStorage`,
`unditas.incoming.sites`), for that exact origin, and is taken back in
Settings → File loading. "Ready" is said to whoever opened the page: it
carries nothing.

A page served from this computer (a development server) opens what other pages
of this computer send with no question: that is how the feature is developed.

What a site that is not the author's is held to, always allowed or not:

- 5 files waiting, 20 of its files open, 100 MB of text for each
  (`INCOMING_MAX_*` in `src/app/incoming-data.js`);
- one question at a time; a no is a no to all it had already sent, and after
  three refusals or unreadable messages it is not heard until the page is
  loaded again. A site that is always allowed has no such count;
- `unditas:loaded` gives it back the name it sent, not `name (2).csv`: that
  would tell it which files are open.

The file itself is read by the same readers as any file the user opens. Its
names and cells are a stranger's text: whatever shows them has to escape them.
There is no Content-Security-Policy behind that yet
(`docs/security-audit-followups.md`), and a site can now bring such a file with
one click of the user, so a sink that is not escaped matters more than before.

## Never in place of an open file

A file that arrives never replaces one that is open, so pressing the button
again after changing the simulation loses nothing: the tab is the same, the
page is not reloaded, and the new file opens beside the others. When a file
of that name is already open, the new one is `name (2).csv`, then
`name (3).csv`…; `unditas:loaded` says the name it got
(to the author's sites only).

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

`public/developers/unditas-open.js` does all of it, and is what the
developers' page offers to copy: `openInUnditas(name, text)`, called in the
click. What matters in it:

- `window.open` returns `null` when the browser refuses the tab: offer the
  download.
- Never give the tab an address when it may already hold unditas
  (`window.open(url, 'unditas')`): an address that differs from the page's
  loads the page again, and everything open in it is lost. Hence the empty
  address, and `/#receive` given only to a tab that is `about:blank`.
- The message is sent on every `unditas:ready` while it is pending: the page
  may have reloaded itself between two of them.
- No time limit once `unditas:received` has come: the user may be reading the
  question.

**Version 1 is a promise.** Other people's apps depend on it. Fields and
reasons may be added; a change that would break an app is version 2, and
version 1 goes on being read beside it.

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
  read or asked about, the limits, what a request has to hold, the name of a
  second file.
  `npm run test:incoming-data`.
- `src/parsers/csv-declared-format.js` — `format`: checked, and made a parsing
  profile. `npm run test:csv-declared-format`.
- `src/app/incoming-columns.js` — the numbers sent with a file: when they are
  used, and when the file is read instead. `npm run test:incoming-columns`
  (with a path: that CSV too).
- `src/app/methods/incoming-data-methods.js` — the page's side: listening,
  waiting, asking, opening, answering, the list in the settings, and the
  refusal of Reload.
- `public/developers/` — the page for developers, and the file it offers.
- `index.html`, `<script id="incoming-boot">` — "ready", and the keeping of
  what arrives, before the app's code has loaded.
- `scripts/e2e-open-from-app.mjs` (`npm run e2e:open-from-app`) — the whole
  exchange in a browser, the app at its published address and a page at
  `https://ferrucci-lab.com` doing what Bloquitos does, one of another site,
  one with no https, and the developers' page.

Not tested here: Safari. Its rules for a tab in the background (the sender,
once unditas is in front) are the main risk on an iPhone; that is why "ready"
is said so early, and why a page that received nothing says so.
