# Contributing

Contributions of every size are welcome: bug reports, questions, example files,
documentation fixes and code.

## Reporting problems

Open an issue at
<https://github.com/ferrucci-franco/timeseries-explorer/issues>, or use the
app's Feedback command (see [docs/feedback.md](docs/feedback.md)), which files
one for you from inside the app — screenshots included, and with the app
version and your browser already filled in. It needs no GitHub account.

A useful report says which edition you used (web, Full Desktop or portable),
what you did, what you expected and what happened instead. If a particular file
triggers the problem, attach it or a reduced version of it only if its contents
can be shared publicly; otherwise describe its format and size.

## Asking for help

Questions about how to do something are welcome as issues too; there is no
separate forum. Check the in-app Help first (also at
<https://www.unditas.com/manual/>): it documents every feature and
the file formats in detail. If you have no GitHub account, the Feedback command
sends the question for you.

## Proposing changes

1. For anything larger than a small fix, open an issue first to discuss the
   approach.
2. Fork the repository and create a branch from `main`.
3. Make the change, following the editing rules and checks below, and add or
   update tests in `scripts/test-*.mjs` when behaviour changes.
4. Run `npm run test:release` (and `npm run e2e` for plotting or UI changes).
5. Open a pull request describing what changed and why. CI runs the full test
   suite and a production build on every pull request.

## Local run

Start the local server:

```powershell
.\serve.bat
```

Open the URL shown in the terminal.

Alternative Vite workflow:

```powershell
npm install
npm run dev
```

## Where to change things

### File loading, reload, transforms

Start in:

- `src/app/methods/file-methods.js`

### Top bar, examples, help, drag-and-drop, sidebar resize

Start in:

- `src/app/methods/ui-methods.js`
- `src/ui/app-fullscreen.js` (the full-screen button and its exit pill)
- `src/styles/base.css` (`--top-bar-height`, `--top-bar-control-height`; a
  switch that stays pressed carries `aria-pressed="true"`, which is what
  colours it)

### Derived variables and formula autocomplete

Start in:

- `src/app/methods/derived-methods.js`
- `src/app/methods/compact-derived-methods.js` (the phone layout's editor)

### Create data (generated datasets)

Start in:

- `src/app/methods/create-data-methods.js` (the page) and
  `src/styles/create-data.css`
- `src/generator/` (the time axis, the signal cards, the compute function, the
  limits) and `src/expr/noise.js` (`rand()`, `randn()`)
- `src/app/methods/generated-dataset-methods.js` (the file entry and its
  recipe, sessions)
- `docs/data-generator.md`

### Data tools

Start in:

- `src/app/methods/data-tools-methods.js` (and the tool modules beside it)
- `src/app/methods/compact-tools-methods.js` (the phone layout's pages)

### Variable tree, selection, sidebar tree rendering

Start in:

- `src/app/methods/tree-methods.js`

### Plot logic, Plotly behavior, cursors, hover, 3D controls

Start in:

- `src/plots/plot-manager.js`
- `src/plots/methods/data-methods.js`
- `src/plots/methods/state-methods.js`
- `src/plots/methods/interaction-methods.js`

### Layout split panels

Start in:

- `src/ui/layout-manager.js`

### Modal dialogs

Start in:

- `src/ui/modal.js`

### Parsing `.mat` and `.csv`

Start in:

- `src/parsers/mat-parser.js`
- `src/parsers/mat-v4-stream.js`, `src/parsers/netcdf-columns.js` and
  `src/data/columnar-ingest.js` (a simulation result or a netCDF past its
  limit, read by parts into a memory-saving dataset)
- `src/parsers/csv-parser.js`

### Translations

Start in:

- `src/i18n/translations.js`

### Styling

Start in:

- `src/styles/base.css`
- `src/styles/sidebar.css`
- `src/styles/content.css`
- `src/styles/overlays.css`

## Editing rules for this repo

- Prefer small, localized changes.
- Keep logic in `src/`; avoid growing `app.js`.
- Treat `app.js` as the browser entrypoint only.
- Keep translation keys centralized in `src/i18n/translations.js`.
- If a file starts getting too large, split by responsibility rather than by arbitrary line count.

### New analyses and data tools must work in memory-saving (lazy) mode

A large file can be opened in memory-saving mode: it stays in DuckDB-WASM and
only a decimated overview is held in memory. Every analysis, data tool and
export must give the same result there as for a file loaded in memory, over
every row in its range, never over the overview. When you add or change one:

- read the file, not the overview: SQL in `src/data/duckdb-source.js`, or a
  chunked stream (`streamColumns`, `src/data/column-stream.js`) through a kernel
  that accumulates chunk by chunk (for several passes, `src/utils/fit-passes.js`,
  or `definiteIntegralPasses` in `src/compute/kernels/definite-integral.js`);
- run the same kernel code on both paths, so the results match;
- do not cap or sample silently; prefer streaming past a limit, and if a gap
  remains, say so in the UI and record it in `docs/any-size-files.md`;
- show progress and allow cancelling when it takes time;
- add a parity test on a real DuckDB-WASM engine, like
  `scripts/test-lazy-histogram.mjs` or `scripts/test-lazy-curve-fit.mjs`.

`CLAUDE.md` states the same rule for Claude Code sessions.

### Every analysis shows a computing pill with a Cancel button

While an analysis recomputes, the result already drawn stays on screen and can
still be explored. A pill over it says the analysis is calculating, and its
**Cancel** button stops the calculation and keeps what is shown, with the
settings it was computed with put back in the options panel. A new analysis
does the same:

- show the shared pill (`_setAnalysisComputing` in
  `src/plots/methods/analysis-busy-methods.js`);
- pass `_analysisSignal(plot)` to its DuckDB queries and streams — or, where
  a newer run supersedes the one in flight, a run signal tied to it
  (`_analysisRunSignal(plot, slot)`), aborted from the analysis' schedule
  (`_abortAnalysisRun`), as the FFT, the heatmap, the temporal profile, the
  pair correlation and the integral do;
- register its pane, its tokens and where its settings live there;
- compute off the main thread for a file in memory too: its kernel as a
  function of plain data, run through `_analysisKernelOnRows` (a job on the
  compute worker when the rows are many), so the page and Cancel stay usable;
- extend `scripts/e2e-analysis-cancel.mjs` (lazy files) and
  `scripts/e2e-analysis-cancel-memory.mjs` and `scripts/test-analysis-jobs.mjs`
  (files in memory).
- list it in `scripts/bench-analysis-responsiveness.mjs`: `npm run
  e2e:analysis-responsive-lazy` and `-eager` fail when an action on an analysis runs a
  computation task of more than 250 ms, and when the menus offer an analysis
  it does not measure.

`CLAUDE.md` has the details.

## Sanity checks after changes

At minimum:

1. Run `.\serve.bat`
2. Open the app in the browser
3. Check browser console for errors
4. Smoke test the affected feature

Recommended smoke tests:

1. Load a `.mat` or `.csv` file
2. Drag variables to a panel
3. Change plot mode
4. Toggle theme and language
5. Open help or example menu if the change touched UI behavior

## Automated tests

- `npm run test:release` runs the offline unit suite (every `test:*` script). It
  runs the code against hand-made stubs and needs no browser. Adding a
  `test:*` entry to `package.json` is the whole registration; the suite finds
  it from there.
  It runs four scripts at once (about 230 s for the 261 of them, against 811 s
  one after the other) and runs them all even after one fails, so a run names
  every failure rather than the first — with that script's own output printed
  whole under its name. `-- --concurrency=1` goes back to one at a time, which
  is what to use when a failure might come from two scripts running side by
  side; `-- --verbose` prints the output of the ones that pass too, and
  `-- --timings=times.json` writes how long each took.
  `scripts/release-suite.mjs` holds the list of the slow scripts, which are
  started first so that none is picked up at the end of a run; re-measure it
  with `--timings` when it drifts, and `npm run test:release-runner` fails if
  it names a script that no longer exists.
- `npm run e2e` drives the real app in Chromium through Playwright. It covers
  what the stubs cannot show: Plotly's own behaviour and a browser clock in a
  time zone other than UTC (the A|B cursors on a date axis, #176; the time
  pane an analysis opens on calendar data, `e2e:analysis-timezone` — a number
  given to a Plotly date axis is shown in the browser's zone, a date string is
  not, and CI runs in UTC, where the two agree). Install the
  browser once with `npx playwright install chromium`.
  Every one of those scripts imports `scripts/support/e2e-navigation-log.mjs`
  for its effect: it prints nothing while a run goes well, and names any
  navigation to a new document the script did not ask for — with the address,
  so a `?build=` one reads as the version check and the same address as a
  reload — plus the reason the page gave for it and a renderer that crashed; a
  same-document one (`history.pushState`) replaces nothing and is not named.
  When an evaluate fails with "Execution context was destroyed", it also says
  whether the page was in fact replaced. And it answers every evaluate whose
  function returns a promise from a quiet task: the Chromium of the pinned
  Playwright (141) holds that promise only weakly once it has settled, and a
  garbage collection before Playwright reads it fails the call with "Promise
  was collected", which Playwright reports as a destroyed context —
  `e2e:lazy-mat` lost about one run in three to it (PR #575). A new e2e script
  wants that import line too, and `npm run e2e:navigation-log` is what keeps
  the helper honest.

CI runs both on every pull request and on every push to `main`: the unit
suite in two jobs ("Tests (1/2)", "Tests (2/2) and build", the second of which
also builds; `scripts/release-suite.mjs` deals the scripts out on their
measured seconds, and `npm run test:release -- --shard=1/2` runs one), the
browser checks in twelve jobs side by side ("Browser checks (1/12)" to
"(12/12)"), because one after the other they take over an hour.
`scripts/e2e-groups.mjs` lists every check with the seconds it takes on CI and
deals them out to the twelve groups, longest first, each to the group with the
least time so far, so that the jobs last about the same (some six minutes); `npm run e2e` still runs every check locally, and
`npm run e2e:group -- 2` runs one group. **A new `e2e:*` script has to be
added to that list with its seconds**, or `npm run test:e2e-groups` (in the
release suite) fails: a check that is in no group would never run in CI. Each
job prints how long each check took, which is what to update the seconds with.

Two more jobs, "Tests and build" and "Browser checks", pass only when every job
of their kind did. They are the ones the branch protection rule of `main`
requires, so the number of jobs can change without touching the rule: keep
their names.

## Build check

Before publishing:

```powershell
npm run build
```

This builds the published web app into `dist/` (the same as `npm run build:web`). The stand-alone portable package is a separate, explicit step: `npm run build:portable`.

## The Help and the user manual

The Help texts (`helpSec<n>Title` and `helpSec<n>Body` in
`src/i18n/translations.js`, listed in `src/app/help-topics.js`) are also the
user manual: the build writes them as web pages under `manual/`
(`scripts/manual/render-manual.mjs`). So a feature is documented once, in the
Help, in every language, and `npm run manual:pdf` prints the manual.

A new topic is a `helpSec<n>Title` / `helpSec<n>Body` pair in the five
languages, a line in `src/app/help-topics.js` (its place in the order, an icon
of `HELP_ICON_PATHS` in `src/app/methods/ui-methods.js`, a colour), and its
place in the order checked by `scripts/test-help-layout.mjs`. The first topic
opens with "Who it is for", one entry per kind of user; `README.md` has the
same list.

**The figures** are captures of the real app, listed in `MANUAL_FIGURES`
(`scripts/manual/render-manual.mjs`) with the topic each one sits under:

- a figure with an `example` is a bundled example as the Examples menu opens
  it, captioned "Examples → name";
- any other is a **scene**: a small function of the figure's id in
  `scripts/capture-manual-figures.mjs` that drives the app to the state to show
  (opens a generated file of `scripts/manual/figure-data.mjs`, plots signals,
  turns an analysis on, opens a dialog), and may return a `clip` when the whole
  window would make the subject too small. Its caption is `manualFig_<id>` in
  `src/i18n/translations.js`, one short sentence in each language;
- `device` is `desktop` (the default), `phone`, `tablet` (landscape) or
  `tablet-portrait`. The phone and the tablets are Playwright's device
  profiles, touch included, so the figure shows the layout that device really
  gets. Phone figures are drawn narrow, side by side.

`npm run manual:figures` captures them all (light theme, English, seeded data,
WebP at twice the screen size into `public/manual/img/`), and
`npm run manual:figures -- --only <id>` one of them. Look at a figure after
capturing it: the script cannot tell a half-drawn plot from a good one.
`npm run test:manual` fails for a figure without its file or a caption, a file
no figure uses, or a topic left without a figure. Capture a figure again when a
change to the app makes it mislead. The Live Update topic has no figure yet: it
exists in the desktop edition only, which this script does not drive.

## Related docs

- `README.md`
- `docs/README.md` (index of the documentation)
- `docs/architecture.md`
- `docs/pro-roadmap.md`
