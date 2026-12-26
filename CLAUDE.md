# Notes for Claude Code sessions in this repository

The contributor guide is `CONTRIBUTING.md`; the architecture is in
`docs/architecture.md`. This file holds the rules a session must not miss.

## Every analysis and data tool works in memory-saving (lazy) mode

A file can be open in memory (eager) or in memory-saving mode (lazy: the file
stays in DuckDB-WASM and only an overview is in memory). The app must behave the
same in both. So **whenever you add or change an analysis, a data tool, an
export, or anything else that reads a signal's values**, make it work on a lazy
file too, before the pull request:

1. **Every row in its range, never the overview.** On a lazy file the arrays in
   memory are a decimated overview; reading them gives a wrong answer that looks
   right. Read the file instead:
   - a SQL aggregate or expression in `src/data/duckdb-source.js` when the
     result has a SQL form (correlation, linear fits, integrals, heatmap);
   - a chunked stream (`streamColumns` in `src/data/column-stream.js`) when it
     is computed in JavaScript, with the kernel written to accumulate chunk by
     chunk (`src/plots/methods/histogram-lazy-methods.js`,
     `src/plots/methods/fit-lazy-methods.js`);
   - a kernel that needs several passes over the rows: write it as passes
     (`src/utils/fit-passes.js`);
   - a data tool whose output is a new signal: the chunked executor and its
     sink (`src/data/chunk-executor.js`, `src/app/methods/lazy-data-tools-methods.js`).
2. **The same numbers as in memory.** Run the very same kernel code on both
   paths (the eager path feeds it the whole arrays, the lazy path chunks), so
   the results match bit for bit. Where only SQL can do it, match within a
   stated tolerance.
3. **No silent caps or samples.** A row limit, a sample or a refusal on a lazy
   file is a defect unless the UI says so plainly — and then it is recorded as
   a known gap in `docs/any-size-files.md`. Prefer streaming past a limit over
   refusing.
4. **Long work shows progress and can be cancelled**: the computing pill and
   its Cancel button (next section), an `AbortSignal` through the stream, and
   a newer request replacing the one it supersedes.
5. **A parity test** that loads the same CSV lazily on a real DuckDB-WASM
   engine (the Node build) and in memory, and compares the results:
   `scripts/test-lazy-histogram.mjs` and `scripts/test-lazy-curve-fit.mjs` are
   the models. Register it in `package.json` as a `test:*` script (the release
   suite runs every one). For a UI path, extend the matching
   `scripts/e2e-*.mjs`.

`docs/any-size-files.md` is the plan and the record of what already works in
lazy mode; update it when you close or open a gap.

## Every analysis shows a computing pill with a Cancel button

While an analysis recomputes (a parameter, the range or the data changed), the
user keeps exploring what is on screen. So **every analysis, existing or new**:

1. **Keeps the previous result drawn** until the new one replaces it — never
   clear the plot first. A lazy result that is still coming is drawn from the
   previous one (see `staleResult` in curve-fit, `previous` in the 2D fit).
2. **Shows the shared computing pill** while it works:
   `_setAnalysisComputing(plot, true|false, { label })` in
   `src/plots/methods/analysis-busy-methods.js` — or a status setter that calls
   it when the status is `'loading'`, as every analysis' setter does. Register
   the pane its result is drawn in, in `_analysisComputingTarget`. The pill
   lets the pointer through to the plot; only its **Cancel** button takes it.
3. **Can be stopped:**
   - DuckDB queries carry `this._analysisSignal(plot)` (`DuckDbSource` methods
     take `{ signal }`);
   - streams take the same `signal`; workers are terminated;
   - results are dropped by the analysis' token;
   - list the analysis' token, debounce timer and paint-wait run slot in
     `_dropAnalysisRuns`;
   - an `AbortError` is silent; one the run did not ask for (a shared cached
     query) means: run again.
4. **On Cancel** (`_cancelAnalysisComputation`) the work stops, the result stays,
   **and so do its settings**: every status line that is not `'loading'`
   notes the settings of the result it reports (`_noteAnalysisStatus` →
   `_rememberAnalysisSettings`), and Cancel puts them back in the analysis'
   state, its options panel and its range selection, so the panel never says
   one thing and shows another. The status says "Calculation cancelled — the
   previous result and its settings are back". A new analysis registers where
   its settings live (`STATE_KEY`), how its controls and range are refreshed
   (`_restoreAnalysisSettings`) and its status line (the `switch` in
   `_cancelAnalysisComputation`); a lazy result keyed by its settings is
   re-keyed after the restore (`_rekeyCurveFitsAfterRestore`). Nothing starts
   the cancelled computation again until its inputs change.
5. **Computes off the main thread on a file in memory too.** A kernel that
   runs on the main thread cannot be stopped: the pill shows, but the page
   takes no click until it ends. Write the kernel as a function of plain data
   (`src/compute/analysis/`, or a pure `src/utils/` function), give the
   compute worker an `analysis:*` op that calls it
   (`src/workers/compute-worker.js`), and run it through
   `_analysisKernelOnRows` with the run's signal
   (`src/plots/methods/analysis-busy-methods.js`): a worker job when the rows
   are many, the same function where they are few or there is no worker — so
   the bits are the same. Add the op to `scripts/test-analysis-jobs.mjs` and
   the analysis to `scripts/e2e-analysis-cancel-memory.mjs`. See
   `docs/architecture.md`, "Analysis jobs".
6. **Is tested:** add the analysis to `scripts/e2e-analysis-cancel.mjs`. That e2e
   changes a setting with the analysis' queries hanging until aborted, presses
   Cancel, and checks that the work stopped, the previous result stayed and
   the setting is back.
7. **Does not hold the page:** no action on it may run a computation task of
   more than 250 ms, in memory or lazy. `npm run e2e:analysis-responsive-lazy`
   and `-eager` (`scripts/bench-analysis-responsiveness.mjs --check`, one per
   mode, in the `e2e` chain) measure every analysis of the menus on a 1.2
   M-row file and fail otherwise — and fail for an analysis the menus offer
   that they do not list, so add a new one to its `TIME_ANALYSES` or `PAIR_ANALYSES`.
   `docs/analysis-responsiveness.md`, "The check".

In the Analysis menu, picking the analysis that is already on changes
nothing; only None turns it off.

## Every feature can be used by the AI, by both routes

The app is driven by an AI assistant in two ways: the assistant inside the app
(an API key; `src/ai/`) and a desktop AI app through the desktop app's MCP
server (`electron/ai-mcp-server.cjs`; `docs/ai-control-design.md`). Both read the same catalog of
commands (`src/ai/command-catalog.js`, run by `src/ai/commands.js`). So
**whenever you add a feature or change how something works**, decide in the
same pull request how an assistant does it and reads it:

1. **Do it**: a command (a new one, or an argument of the one that already
   covers that part of the app) for whatever the user can do with a click, a
   drag or a menu. It calls the same code as the UI, so the result is the
   same and the controls on screen follow.
2. **Read it**: what the feature shows or decides is in an answer —
   `get_state`, the command's own answer or `get_analysis_result` — in words
   an assistant can act on (where a value comes from, what was chosen, what
   is still being computed), never only in the pixels.
3. **Say it** in the command's description in the catalog: it is all a model
   knows of the feature. The MCP server publishes the same catalog; nothing
   else is needed for the desktop route unless the feature needs a new
   capability there (`scripts/test-ai-mcp-server.mjs` tells).
4. **Test it**: `scripts/test-ai-catalog.mjs` for the schema, and the
   matching `scripts/e2e-ai-*.mjs` for the command in the real app.
5. **Write it down** in `docs/ai-control-design.md` (the table of commands).

A feature an assistant cannot reach or cannot see is unfinished, the same as
one that does not work in memory-saving mode. If it truly makes no sense for
an assistant (a pointer gesture, say), the pull request says so.

## Not the `plot-interactions` skill

The owner's other apps (ferrucci-lab.com, repo `ferrucci-franco/electronics`) follow a skill named
`plot-interactions` (plugin `ferrucci-lab@ferrucci-skills`, or a copy in a repo's `.claude/skills/`). It was
derived from this app, but this repo keeps **its own** implementation: `src/ui/plot-touch-gestures.js`,
`src/ui/legend-toggle.js`, `src/ui/plot-3d-gestures.js` and the code around them. So:

- Do not apply that skill or its conventions here, and do not replace or "align" this code with its modules
  (`plot-interactions.js`, `fullscreen.js`, `share-export.js`), even when a request about gestures, legends,
  full screen or exports looks like what it covers — unless the owner names the skill in the request.
- If the owner asks for one named piece of it, port only that piece, into this repo's architecture
  (translations in `src/i18n/translations.js`, tests, docs), and leave everything else as it is.

## Other standing rules

- **An axis that names its own ticks is thinned.** Plotly thins the labels of
  an automatic axis; one given `tickmode: 'array'` with its own
  `tickvals`/`ticktext` draws every label it is handed, and on a short subplot
  or a narrow panel they land on top of each other. Pass them through
  `fitAxisTicks` (`src/utils/axis-ticks.js`) with the pixels the axis has, or
  build a small bounded list of round values for the span the way
  `_durationTickValues` and `periodTickValues` do.
  `scripts/test-axis-ticks.mjs` fails for a plot that does neither.
- Every piece of work ends with a pull request merged to `main`, with CI green
  (every job: the two of tests and build, the twelve groups of browser checks, and the two that sum them up —
  a new `e2e:*` script goes in the list of `scripts/e2e-groups.mjs` with the
  seconds it takes; the groups are dealt out from it).
- User-visible text goes in `src/i18n/translations.js`, in every language there
  (en, fr, es, it, zh).
- Update the docs a change makes stale.

## Issues `ai-qa`: reported by Codex

Codex tests the AI assistant as a real user (web and desktop/MCP) and files
what fails as issues labelled `ai-qa` and `codex` — under the owner's account,
each ending with "Reportado por Codex". Codex does not change code (its rules:
`AGENTS.md`). A session that fixes one follows `docs/ai-qa/README.md`,
section 5: reproduce, fix under the rules above with a test, `Closes #n` in
the pull request; a `modelo` finding is fixed, if at all, in the command's
description or error, never with a special case for one request.
