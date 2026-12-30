# Architecture Notes

## Entry flow

1. `index.html` loads `app.js`.
2. `app.js` instantiates `OpenModelicaViewer` from `src/app/viewer-app.js`.
3. `OpenModelicaViewer` composes:
   - `MatParser`
   - `CsvParser`
   - `LayoutManager`
   - `PlotManager`
   - `i18n`

## Folder roles

### `src/app`

Owns top-level app orchestration and browser-facing workflows.

- `viewer-app.js`
  - main application class
  - shared state container for files, language, theme, and UI workflow
- `constants.js`
  - app-level constants and example definitions
- `methods/file-methods.js`
  - file load/reload/remove/transform logic
- `methods/ui-methods.js`
  - event listeners, examples, help, drag/drop, sidebar resize
- `methods/derived-methods.js`
  - derived-variable parser, evaluator, autocomplete
- `methods/tree-methods.js`
  - variable-tree rendering and selection behavior
- `methods/data-tool-form.js`
  - the one door through which the Data tools panel reads its form
    (`formValue`, `formChecked`, `formRadio`, `formFileId`): the DOM, or,
    inside `withDataToolForm` (synchronous only), the fields a command gave —
    so `run_data_tool` builds its configuration with the panel's own code
    without touching what the user is typing
- `methods/generated-dataset-methods.js`, `methods/create-data-methods.js`
  - a dataset made in the app (Create data): a file entry with a recipe — its
    time axis — whose signals are formula variables; and the page that makes
    one. The pure parts are in `src/generator/`. See
    [data-generator.md](data-generator.md)
- `methods/session-methods.js`
  - saved views (JSON) and projects (ZIP); matching a view's files to the
    open ones, and the dialog (`src/ui/session-file-remap-dialog.js`) that
    lets another open file stand in for one the view was saved with
- `methods/tab-methods.js`
  - tabs (web and Full Desktop): only the tab on screen has panels; the others are kept
    as a saved view keeps them (layout tree + plot sessions) and put back
    through the same restore code
- `version-check.js`, `methods/version-check-methods.js`
  - the web app moving itself onto a newer deploy (#374): see
    [Web updates](#web-updates) below
- `incoming-data.js`, `methods/incoming-data-methods.js`
  - a file handed to the web app by another web app ("Open in unditas" in
    Bloquitos, or anybody's), from tab to tab with `postMessage`, opened by
    `loadFiles` as a file picked by hand, once the user has said yes to a
    site that is not the author's: see
    [open-from-another-app.md](open-from-another-app.md)

### `src/plots`

Owns plot state and every Plotly-driven behavior.

- `plot-manager.js`
  - main plot state owner
  - plot lifecycle
  - public plot API used by the app
- `methods/data-methods.js`
  - transforms, downsampling, trace and layout builders
- `methods/state-methods.js`
  - state animation mode
- `methods/interaction-methods.js`
  - hover sync, cursors, 3D controls, toolbar actions
- `methods/cursor-lazy-methods.js`
  - the A|B cursors on a lazy file: the file's rows around each cursor
    (`fetchSourceWindow`), transformed as the panel's, read with the
    in-memory interpolation; provisional (≈) from the drawn curve until they
    come; the file's (or the crop's) ends as the cursors' bounds
- `methods/analysis-range-methods.js`
  - the range section every analysis shows (Full / Selection, and the two
    bounds with their sliders): one builder and one sync, so a new analysis
    gets the block rather than a copy of it
  - and one refresh, `_syncAnalysisRangeControls`, for when the range changes
    with nobody touching the controls — the automatic preview widened back to
    the whole file once the measured pass proves it affordable
    (`_reconsiderAutoLimitedRange`). Without it the block describes the range
    that was cut while the panel draws the whole file (#387). One line per
    analysis; `scripts/test-analysis-range.mjs` fails for a new analysis that
    does not add its own
  - whose range it is: every range gesture (Full / Selection, a bound, a
    slider, the band dragged, Reset) notes `rangeByUser` on the analysis'
    state. The automatic preview is offered to a range nobody set; every later
    build of the panel — its data read again, a Python dataset refreshed by
    Run, a transform, the analysis left and entered again — also asks the
    limiters (`_autoLimitAnalysisRange`, `_prepareFftAutoRange`) as an
    opening, and they leave a range of the user's alone. Without it, a Full
    the user had asked for went back to the 262 144-sample block when a
    script was run again. `scripts/test-large-analysis-responsiveness.mjs`
    fails for a range gesture that does not note it;
    `npm run e2e:analysis-range-mode` rebuilds a Fourier panel over a signal
    long enough to be cut
  - a band drawn over the time pane asks `div._fullLayout` first: that is
    Plotly still owning the div, and a relayout on one it has already torn
    down — the panel rebuilt under a range press, a result arriving late —
    throws inside Plotly (#399). The same test fails for an updater that
    does not ask
- `methods/analysis-fit-methods.js`
  - whose the toolbar's Fit X / Fit Y / Fit all are: the time series while it
    is on screen, and the analysis' own pane when it is folded away — which
    is also why that pane carries three floating buttons of its own while
    both are shown
- `methods/trace-style-methods.js` (and `trace-style.js`, its pure part)
  - a trace's colour and its place among the plot's traces, from the legend's
    context menu (built once, in `_showLegendTraceMenu`, for every mode) and
    from a trace's row on the phone; both live in the trace state, so every
    analysis drawn from the series, a saved view and an export follow
- `methods/analysis-busy-methods.js`
  - the computing pill every analysis shows, its Cancel, and the settings
    Cancel puts back; `_analysisPool()` is where an analysis asks for workers
- `../utils/axis-ticks.js`
  - the tick thinning Plotly does for an automatic axis but not for one given
    its own `tickvals`/`ticktext`. An axis that names its own ticks — the
    Heatmap's rows and dates, the Temporal profile's days and months — draws
    every label it is handed, however little room there is, and they run into
    each other on a short subplot or a narrow panel. `fitAxisTicks` keeps
    every nth so what is drawn fits what there is to draw it in. Any new axis
    with `tickmode: 'array'` goes through it, or writes a small bounded list
    of its own (`_durationTickValues`, `periodTickValues`);
    `scripts/test-axis-ticks.mjs` fails for one that does neither
- `analysis-side.js`
  - an analysis' side panel: its own buttons (V/H, hide the time series,
    Reset, Options, status) as the header of its options drawer, rather than
    a bar across the whole panel above the plots
- `methods/dashboard-methods.js`
  - Dashboard mode: the panel's traces as cards with their value (the last
    one read, or the one at the instant of a time slider); a card's unit is
    written into the variable's description and saved with the file

### Analysis jobs

An analysis of a file held in memory computes off the main thread, so the page
— and the Cancel button — stay usable while it does.

- `src/core/analysis-pool.js` — the workers: the Data Tools' worker script
  (`src/workers/compute-worker.js`) in a pool of its own, an
  `ExclusiveWorkerPool` (`src/core/worker-pool.js`). One task per worker; a
  task whose `AbortSignal` fires while it runs has its worker terminated,
  which is the only way to stop synchronous work, and the next task starts a
  fresh one. The Data Tools' `WorkerPool` instead lets a stale task finish and
  drops its result, which suits kernels that take milliseconds.
- `src/compute/analysis/*.js` — each analysis' kernel as one function of plain
  data. The worker's `analysis:*` op and the main thread call the same
  function, so the results are the same bits
  (`scripts/test-analysis-jobs.mjs`).
- In the panel, an in-memory result that is computed on the worker arrives the
  way a lazy file's does: the previous result stays drawn, the pill shows, the
  run's signal stops it, Cancel puts the settings back. A range of few rows
  (`ANALYSIS_INLINE_ROWS`) is computed where it is, and so is everything where
  workers cannot start (Node, a page opened from `file://` without the
  portable build's bundled workers): `_analysisPool()` returns null and the
  same function runs on the main thread.
- The rows a job needs are copied once for it, a block at a time
  (`_analysisRowsForWorker`), and their buffers handed over.
- `_analysisKernelOnRows` is the one place a kernel over in-memory rows is
  run from: a worker job when the rows are many, the function itself
  otherwise; `_analysisSpan` finds the rows of a range without copying them.
- A lazy file's fit with no SQL form uses the same ops: its rows are read as a
  stream and handed over in the chunks they arrive in
  (`_collectLazyFitRows`, `_lazyFitJob`), and `analysis:joined` joins them in
  the worker before running the kernel.
- Every analysis computes this way for a file in memory: Curve fit, Trend,
  Histogram, Heatmap, Temporal profile and Integral on a time series; Curve
  fit and Correlation on a 2D plot (the `analysis:*` ops of the worker). The
  FFT has its own worker. A new analysis does the same, and is added to
  `scripts/e2e-analysis-cancel-memory.mjs` and
  `scripts/test-analysis-jobs.mjs`.
- The state animation's derivative uses the same road
  (`src/plots/methods/state-derivative-methods.js`): looking among a file's
  signals for the one that is the derivative of a state variable
  (`analysis:derivativeMatch`) and computing the derivative when none is
  (`analysis:stateDerivative`), both from `src/utils/state-derivative.js`. On
  a lazy file the search is a SQL aggregate over every row
  (`getDerivativeMatchSums` in `src/data/duckdb-source.js`), and the animation
  plays rows read from the file, not the overview
  (`src/plots/methods/state-trajectory-methods.js`, `getStateTrajectory`):
  every row up to `STATE_ANIM_FRAMES`, else one of every n, said in the bar
  and in `set_animation`'s answer; the derivative is read on those rows (the
  signal's values, or the derivative over the file's neighbouring rows).
  `_stateSeries` and `_stateTimes` are what the animation plays, in memory or
  lazy; `getDerivativeAtTimes` serves the overview when the rows cannot be
  read (a file not in time order). Where each component of dx/dt is read from is
  `plot.stateSlots.dxSource`; what the user or an assistant chose,
  `plot.stateSlots.dxChoice`, saved with a view.

### `src/parsers`

Normalizes input files into a common structure:

- `variables`
- `metadata`
- `tree`

This lets the rest of the app treat MAT and CSV similarly.

A simulation result (`.mat`, MAT v4 trajectory) past its full-load limit is not
parsed whole: `mat-v4-stream.js` reads it by parts — a "columnar reader" — and
`src/data/columnar-ingest.js` copies it into tables of the DuckDB engine, adopted
as a memory-saving (lazy) dataset with the same three members plus `_duckdb`. A
reader of another format that gives the same shape is opened lazily by the same
ingest (`docs/any-size-files.md`, "resultados `.mat` en lazy"):
`src/parsers/netcdf-columns.js` is the second one, streaming the series a netCDF
file would otherwise have held in memory (same doc, "las series de un netCDF por
trozos"). A declared variable may carry `extra` for what the generic shape has
no field for, and a reader `timeKind` for a calendar axis and `buildTree` for a
format that groups its series its own way.

Every file shares one DuckDB connection, which holds one open result: a
statement run before the last row of another was read empties that one, with no
error. `src/data/serial-statements.js` gives each statement its turn on the
shared connection, `send()` and its reads included; a stream has a connection of
its own. A file read with no rows is an error (`loadErrorNoRows`), never an entry
with 0 points.

A lazy dataset with a time column of its own, shown against its row number
("Row index"), is read in **row mode** (`DuckDbSource.enterRowAxis` /
`leaveRowAxis`, driven by `_syncLazyRowAxis` in `data-methods.js` whenever the
file or its axis changes): its `_duckdb` description becomes that of a file with
no time column (`generatedTime`, the time the row number of each row that has
one) and its overview is read again, numbered, so every query names rows as an
in-memory file numbers them. Leaving puts the time column's description and
overview back (`docs/any-size-files.md`, "Eje como número de fila").

### `src/ui`

Reusable UI building blocks outside the main app class.

- `layout-manager.js`
  - recursive split-panel workspace
- `toolbar-scroll.js`
  - a toolbar that does not fit scrolls sideways instead of losing controls:
    the mouse wheel over it, and the classes that say where it can go. The bar
    of each plot panel and the bar of the Python panel use it; their style
    sheets give the thin scrollbar, in the theme's colours.
- `modal.js`
  - custom modal dialogs
- `app-fullscreen.js`
  - the app's own full screen (the top bar's screen button, and F11 where the
    browser lets a page take it): the page's Fullscreen API, so the top edge
    shows no browser bar, and an amber pill there to leave it. The one piece
    ported from the owner's other apps; texts in `translations.js`, styles in
    `src/styles/base.css`. The phone layout lists it in its More sheet
    (`_compactSyncFullscreenEntry` in `compact-methods.js`), a row that goes
    both ways

### `src/generator` and `src/expr/noise.js`

Data made in the app, with no DOM and no translations:

- `axis.js` — a time axis as a rule: seconds, duration or calendar, sampled
  by a frequency or by a period; and `t`, the seconds since its start
- `rhythm.js` — period and frequency as one pair: units, the read-only twin,
  and how a pair is written in a formula
- `signals.js` — the signal cards: controls, presets and the formula they
  write
- `generate.js` — the axis and the formulas, computed: the function the page,
  the compute worker (`generate:signals`) and the tests share
- `limits.js` — how long a generated signal may be
- `energy/` — the energy scenarios, named generators whose signals are data
  of the dataset: `field.js` (a weather field that is a function of the
  instant, so the same at any step), `climate.js` (the air temperature, one
  for a dataset), `solar.js` (clear sky, clouds, tilted PV array), `wind.js`
  (Weibull wind with memory, power curve), `home.js` (a household's load:
  base, activity, appliance events, heating or cooling), `city.js` (the
  demand of a city or a country), `scenarios.js` (their controls, presets,
  units, order and what each reads from the one before)
- `../expr/noise.js` — `rand()` and `randn()`: a function of (seed, stream,
  row), in JavaScript and as SQL, the same doubles in both

### `src/python`

Python in the app (Pyodide): an engine, and a panel that uses it (the button
with the Python logo, in the top bar — `src/ui/python-logo.js` draws the logo,
unaltered and with its "™", as the PSF's trademark policy asks). `docs/python-scripting-engine.md` has the measurements, what the
panel does and what is next.

- `pyodide-assets.js` — what the build ships (the interpreter; numpy,
  pandas, scipy and matplotlib with what they need; micropip, which runs
  `pip install`; and the catalogue of what Pyodide publishes and the app does
  not ship) and where the app looks for it: `pyodide/`, beside the page.
  `scripts/fetch-pyodide.mjs` puts it there at build time, each wheel checked
  against its published hash
- `python-runtime.js` — one interpreter, one namespace, one run at a time:
  packages loaded when imported, the last expression's `repr()`, an exception
  as an answer, the figures a run left open as PNGs, the list of variables
  after each run. No worker globals, so the tests run it in Node. Its `pip`
  is the one thing in the app that asks another host for anything, and only
  when the user types `pip install` and has said yes to the notice: the
  catalogue's entries are added to Pyodide's lock with the whole URL of each
  file, then micropip installs (`docs/python-scripting-engine.md`, section 9).
  An `import` still downloads nothing by itself
- `python-helpers.js` — the Python that runs beside the user's, in a namespace
  of its own: what runs a piece of code, describes the variables, hands over
  the figures and completes a name
- `../workers/python-worker.js` — the worker around it. It imports Pyodide's
  loader at run time from `pyodide/`: Pyodide is not in the app's bundle, and
  a page that never uses Python downloads none of it
- `python-network-lock.js` — Python without the internet, on the web: the
  worker starts from a `blob:` URL in a hidden `srcdoc` frame whose
  Content-Security-Policy lets it reach only the app and the package indexes
  of `pip install`; its bootstrap wraps the network calls so a refusal says
  why, checks that the browser applies the policy, and talks to the page
  through a `MessageChannel`. `python-worker-url.js` gives it the worker
  script's URL. The user's box in the note on Python opens it
  (`docs/python-scripting-engine.md`, section 9 bis)
- `python-engine.js` — the page's side: `run()`, `stop()` (terminates the
  worker, the only way to stop Python mid-computation; the variables go with
  it), `complete()`, `load()`, `variables`, the states, and a code for each way there
  can be no Python. `app._pythonEngine()` is the app's one engine
- `console-helpers.js` — what the panel decides from text alone, as plain
  functions of strings and offsets: is the console's input complete, the name
  under the caret (or the key of a subscript being typed), the edits of Tab,
  Enter and Backspace, which lines "run the line" means, the console's
  history, and what a line that starts with `pip` asks for (`pipCommand`)
- `python-highlight.js` — what to colour in Python text (comments, strings,
  numbers, keywords, builtins, definitions, decorators): a one-pass scanner
  of the text alone. The panel draws it as a layer of `<span>`s over each
  `<textarea>`, which stays the browser's own
- `../app/methods/python-panel-methods.js` — the panel: a dock under the plots
  (a sibling of `#plots-area` in `.content-area`, so the plots shrink and stay
  visible) with an editor, a console and the variables; it can be
  put away to its toolbar alone, one line under the plots. The editor holds
  several scripts, one tab each, a `<textarea>` per tab (its text, caret and
  undo stay its own); the tab shown is what Run, Run section, Run selection, Save and the
  keys act on, and the tabs are kept in the browser (`omv.python.tabs`).
  `# %%` lines cut a script into sections (`scriptSections`, `sectionAt` in
  `../python/console-helpers.js`), drawn in the layer of colours; Run section
  runs the one the caret is in. A
  small internal API is there for the AI layer: `_pythonOpenTab({ name, text,
  saved, activate })` → id, `_pythonRunTab(id, { tap, answer })` (the path of
  Run, answering what it printed and how it ended), `_pythonTabText(id)`,
  `_pythonReplaceTabText(id, text)`, `_pythonTabs()`, `_pythonTabIsDirty(id)`,
  `_pythonCloseTab(id, { force })` — so an assistant leaves its script in a
  tab of its own (`run_python`'s `script`). Output
  reaches the page once per frame and is capped per run, so a loop that prints
  for ever leaves Stop within reach. Keys typed in it do not propagate to the
  app's shortcuts, and `_versionCheckBusy` counts a running Python
- `../app/methods/python-load-methods.js`, `../ui/python-load-dialog.js` —
  signals into Python: which file, which signals, as numpy (`sig["name"]`, `t`,
  `fs`) or pandas (`df`). What is loaded is what is seen, every row, from
  `PlotManager._seenColumns` (`src/plots/methods/seen-columns-methods.js`: the
  plots' pipeline for a file in memory, the file itself read in chunks for a
  lazy one); `engine.load()` hands each chunk to the worker and waits for it
  before the next is read. Stop cancels a load without stopping Python. One
  load carries at most 50 million numbers, and the dialog says so
- `../app/methods/python-plot-methods.js`, `../ui/python-axis-dialog.js`,
  `python-drag.js` — Python variables onto the plots: a row of the list of
  variables dragged to a panel (the plot manager's `onPythonVariableDrop`).
  The axis is asked ("X axis for …") or known (the loaded time, a pandas
  index), and its class comes from what it is. It can be the time of an open
  file with as many rows: the app reads it from the file itself
  (`_pythonFileTime` over `_seenColumns`: every row as seen, in memory or
  lazy), so nothing of the file goes into Python. The values come from
  `engine.fetch()` and live in a dataset per axis, "Python · f": a file entry
  with `entry.python` (the axis and each variable's source, so they can be
  asked again). They are snapshots — refreshed by Run, "Refresh plots", the
  dataset's Reload — marked out of date when the file the signals came from, or
  the file whose time is their axis, changes, and never saved: a view holds the script

### `src/ai`

The commands an AI assistant can call, and the app's side of the MCP server
of the desktop edition (design and plan: `ai-control-design.md`).

- `command-catalog.js` — the commands: names, descriptions for the model,
  JSON Schemas of their arguments, MCP annotations, whether they ask the user
  first, and the privacy level their answer needs. Pure, no DOM: the Electron
  main process reads it to answer `tools/list`, the page to run a call. A
  schema's top-level `allOf`/`oneOf` (which params go with which analysis;
  `signals` or `pairs`) is checked by the runner (`validationSchemaOf`) and
  left out of what `tools/list` publishes (`inputSchemaOf`): the Claude API
  refuses a tool whose schema has one at its root.
- `validate.js` — the subset of JSON Schema the catalog uses, without
  dependencies.
- `state-summary.js` — `get_state`: files, plots, analyses and Python as
  names, counts, ranges and settings, never values (a lazy file's ends are
  `_lazyTimeExtent`'s, or, with a crop, read from the file first:
  `lazyTimeExtents` → `_lazyTimeExtentExact`); `variableRows`, a file's
  variables as `get_state` and `list_variables` list them.
- `result-summary.js` — bounded summaries of results the app has computed
  (spectral peaks, histogram bins, a heatmap's extreme cells, a temporal
  profile, an integral's export rows, the rows of a fit's or trend's summary
  CSV, correlation's pairs), and axis values in and out (ISO dates on a calendar axis).
- `commands.js` — `createCommandRunner(app, hooks)`: validates, checks the
  privacy level and Pause, asks the user where the catalog says, and calls the
  code the GUI calls (`_handleVariableDrop`, `_requestModeChange`, the options
  setters `_setFftOptions` / `_setHistogramOptions` /
  `_setCalendarHeatmapOptions` / `_setTemporalProfileOptions` /
  `_setIntegralOptions`, the list setters `_setCurveFits` / `_setTrends`,
  and the range setters, then
  `whenAnalysisSettled`; `_pythonLoadFile`, the Signals… button's load, for
  `run_python`'s `load`, then `_pythonRunCode` (or, with `script`, the
  assistant's own tab and `_pythonRunTab`); `_pythonPlotVariable` with the
  X axis `_pythonAxisOptions` picks, for `plot_python_variable`; `splitPanel`, `resetToGrid`, `closePanel`,
  `_clearPanel`, the analyses' `removeTrace`, `_setTimeseriesXRange`,
  `undoView`, the View toggles, `_requestModeChange` / `_setMode` and the
  export's `_plotImageDataUrl` for the plot commands; `removeFile`;
  `whenAnalysisSettled` for `get_analysis_result` and the pill's
  `_cancelAnalysisComputation` for `cancel_analysis`; the panel Σ's
  `seriesStats`, or `_readLazyPanelStats` on a lazy file, for
  `describe_signal`'s `stats`; the file panel's `_updateFileTransform` for
  `set_file_transform`; `_runDataToolFromFields`, the Data tools panel's
  Create with the command's settings, and `_runFileDataToolFromFields`, its
  resample / xcorr / collapse split into `_prepare…Commit` and
  `_finish…Commit`, for `run_data_tool`; `_createFormulaVariableFor` for
  `create_formula`; `_removeDerivedVariable` for `delete_variable`;
  `_cursorReadout`, the numbers the cursor box draws, and `_setCursorsFor`
  for `get_cursors` / `set_cursors`; the export dialog's `_runExport` for
  `export`; `saveViewSession` / `saveProjectSession` for `save_view`, and
  `saveInMemoryFile` with `download` (no save dialog: a command has no click
  to open one with) for its `kind: "file"`; `_runDataToolFromFields` with
  `edit` (the ✎ of a made signal: `_updateDataToolVariable`) for
  `run_data_tool`'s `edit`; the copy buttons themselves (`.cursor-copy-btn`,
  `.copy-results-btn`, whose `copied` class says the clipboard took it) for
  `copy_to_clipboard`; `showHelp` and its topic tabs, `openGuide`,
  `showSupportedFormats` (with `Modal.alertSink` held off, so the user sees
  it) and `showFeedbackForm` for `show_help`; each overlay legend's own
  button (`legend-toggle.js`) for `set_view`'s `legend`;
  `loadExample`, or `_openLocalPaths` (the desktop Open dialog's path) for
  `open_file`; for `set_layout`, the layout's own setters — `setPanelShare`
  (a split's ratio, as a drag of its handle), `setPanelScrollHeight` (a
  plot's height in the scrollable area), `reset`, `_setScrollablePlotArea`,
  `toggleSidebar` / `setSidebarWidth`, `toggleTopBar`, the Python panel's
  `_pythonSetDock` and the Assistant panel's `_aiChatSetGeometry`; and
  `state-summary.js`'s `layoutSummary` reads every size back, for
  `get_state` with `detail: "full"`); for `set_app_options`, each switch of
  the Options set and its `change` fired, each corner button pressed,
  `toggleTheme`, `chooseLanguage`, the full-screen control,
  `_setDisplaySettings` (`ui-methods.js`, which the Display settings dialog
  calls too), the desktop's `setZoom`, `_setCompactLayoutOverride` and the
  storage's `clearKeptResults`; for `set_tab`, the tab strip's `switchTab`, `addTab`,
  `duplicateTab`, `closeTab`, `closeAllTabs`, `renameTab` and `moveTab`;
  for `set_trace`, the legend menu's `_setTimeseriesLegendSelection` /
  `_setPhaseLegendSelection`, `_setTraceStyleColor`, `_moveTraceStyle`,
  `_moveTimeseriesTraceToAxis` and `_setTimeseriesTraceLineShape`; for
  `set_view`, the toolbar's `_autoScalePlot` / `_autoScalePlotAxis`,
  `_setPlotAxisRange` (an axis' range in its own units, as a drag of it),
  `_setCamera` and `_animateRotation`; for `set_plot_options` on a pair
  plot, the View menu's display, marker, 1:1, log and projection setters;
  `_compareAcrossFiles` for `compare_across_files`; for
  `set_analysis_view`, each analysis' own bar and drawer setters
  (`_set…Layout`, `_toggle…TimeSeries`, `_toggle…Options`, `_reset…View`,
  `_setCurveFitActive`, `_setTrendActive`, `_zoomTrendSegment`,
  `_invertCorrelationPair`, the FFT's `_applyFftAxisLimits`), the splitter's
  `_setAnalysisSplit` (`analysis-fit-methods.js`) and `_fitAnalysisPane`;
  `_saveCurveFitSignal` for `save_fit_as_signal`; the state animation's bar
  controls for `set_animation`; the dashboard's `_setDashboard…`,
  `_addDashboardSeparator` and `_moveDashboardItem` for `set_dashboard`; the
  export dialog's WAV path (`_exportWav`) and the fit CSV's table, given
  instead of asked, for `export`; for `set_file`, `setActiveFile`, the
  Reload button's `reloadActiveFile` / `reloadActiveFileAsNewVersion`,
  `openExcelSheet`, `_setGapSettings`, `_materializeTimeAxisVariable` and the
  live menu's `_setLiveUpdateInterval` / `_setLiveViewPolicies`; for
  `set_variable`, `setVariableUnit`, `setVariableSignInverted`,
  `_renameVariable`, the formula editor's ✎ edit and
  `_transposeMatlabMatrixNode`; for `set_audio`, the audio strip's own
  controls (the same events a click sends) and `_audioSeekToDataTime`; for
  `python_panel`, the Python panel's tab and toolbar methods
  (`_pythonActivateTab`, `_pythonOpenTab`, `_pythonCloseTab`,
  `_pythonReplaceTabText`, `_pythonRunTab`, `_pythonStop`, `_pythonRestart`,
  `_pythonClearConsole`, `_pythonClearVariables`, `_pythonRefreshPlots`,
  `_pythonReloadAndRun`, `_pythonSaveScript`, `_pythonStepTextSize`); for
  `create_dataset`, `_createSharedDataset`, the path Create and a shared
  link take; the integral's `_setIntegralPieSplit`; for `set_map`, the
  gridded map's own controls (`#gridded-view`: the variable, level, time,
  stride, speed, palette and scale inputs, the same events), `_openGriddedMap`,
  `_griddedCloseMap`, `_griddedStep`, `_griddedAutofit`, `_griddedZoomTo`,
  `_griddedPinAt`, `_griddedExtractPoint`, `_griddedExtractRegion` and
  `_griddedPlotChecked`; for `remove_map_places`, the list's
  `_griddedRemoveGroup` and `_griddedRemoveSet`; for `export_map`,
  `_griddedExportMap` and `_griddedExportSeries` with the dialog's answer
  given). So a command on a lazy
  file reads every row, shows the computing pill, and the user's Cancel works.
  While a command that changes the app runs, `Modal.alertSink` takes the
  app's notices (`Modal.alert`): they go back in the answer's `app_notices`
  instead of a dialog that waits for a click; questions are still shown.
  One command that changes the app at a time; `get_state`,
  `get_analysis_result`, `cancel_analysis`, `list_variables`,
  `describe_signal` and `get_cursors` do not wait behind it. Each call, once
  answered, goes to `hooks.onActivity` with its arguments, the questions the
  user was asked with their answers, and the whole answer that went back.
- `../app/methods/ai-methods.js` — the glue: the calls the main process hands
  over (`omvDesktop.ai`), the confirmation (`Modal.confirm` with `requester`,
  `focusCancel`, `timeoutMs`), the settings dialog ("Connect your AI app":
  a card with the on/off switch, `role="switch"`, and the pause beside it;
  the app to connect; **Privacy and permissions** folded under a line that
  says what is chosen, open while the server is off, the level as three
  radio cards and the removals allowed in advance; the activity log from a
  link at its foot), the activity log (the last 200 calls, in the page's memory only: each opens
  on what came in, what the user was asked and exactly what went back) and
  the server's state as a dot on the top bar's AI button
  (`_aiTopbarServerState`; the button is drawn by `_aiChatSyncTopbar`).
- `../app/methods/ai-menu-methods.js` — how the two AI features are
  reached: the top bar's AI button (✦, `#ai-chat-btn`) opens a chooser
  (`#ai-menu`, a `role="menu"` with arrow keys and Escape) between **Chat
  here** (the chat panel, with the user's API key) and **Connect your AI
  app** (this dialog, over MCP, with the AI app's own subscription), each
  with its state (`_aiConnectSummary`: off, on, at work, paused; the chat
  open) and, under them, **Which one suits me?** (`openAiWhich`): a
  dialog over the blurred page that compares the two (what each needs, who
  is paid, where it works, what it is good for), each with its button and a
  link to its demo in the animated guide (`openGuide('ai-chat')`,
  `openGuide('ai-connect')`, where the guide is offered), the
  free Gemini key from Google AI Studio for whoever has neither, and the
  Help's AI topic. On the web the second entry stays,
  marked "Desktop version only", and `openAiConnect` says what it is and
  offers the desktop download. While the button is not on screen (no room
  for it in the bar, `top-bar-scroll.js`), and only then, ☰ ends with the
  same entries under an **AI** heading (`_renderExtraMenu`, `extraAiChat`,
  `extraAiAssistants` and `aiWhichButton`); and the phone layout's More has an **AI** section
  (`MENU_GROUPS` in `compact-methods.js`).
- `../../electron/ai-mcp-server.cjs`, `../../electron/mcp-stdio-bridge.cjs` —
  the server (official SDK, stateless Streamable HTTP on 127.0.0.1 with a
  token) and the stdio bridge; see `desktop-security.md`.
- `clients.js` — the AI apps the dialog's "Connect an app" list offers, in
  order: those connected in a click, those set up by hand with a snippet
  (`clientSnippet` writes the stdio bridge's entry in each app's own format:
  `mcpServers`, VS Code's `servers`, Zed's `context_servers`, Codex's TOML),
  the one over HTTP, and the ones still to come (listed greyed out).
- `../../electron/ai-clients.cjs` — the apps connected in a click, and the
  IPC behind the dialog's buttons (`omv:ai-clients`,
  `omv:ai-client-connect`, `omv:ai-client-disconnect`):
  `claude-code-setup.cjs` finds `claude` and runs `claude mcp add -s user …`
  (and `remove`), reading `~/.claude.json` for the status;
  `claude-desktop-setup.cjs` edits the `time-series-explorer` entry of
  `claude_desktop_config.json`, after a `.bak` copy.

The Assistant panel (a chat with the user's own key, stage 3 of the design)
uses the same runner:

- `providers.js` — one adapter per provider (Anthropic Messages, OpenAI
  Responses, Gemini `generateContent`, and Chat Completions for a local
  model server, whose address `localBase` accepts only on this computer;
  `FEW_TOOLS`, the tools a small model is offered): the request for a turn, its answer
  as text, tool calls and token counts, and the history appended in the
  provider's own format (never edited: thinking and reasoning go back as
  they came). The catalog's tools with their `$ref`s inlined (`chatTools`;
  Gemini's subset in `geminiSchema`), the requests a provider may receive
  (`checkProviderRequest`), the key's header (`authHeaders`), and the
  built-in Claude prices for the cost estimate (`estimateCost`). For a small
  local model: the few tools short (`compactTools`, with the catalog's
  `briefDescriptions`), its streamed reply put back together
  (`createChatStreamReader`, read in `sendProviderRequest` with an
  `onProgress`) and a context too small noticed (`promptLooksCut`).
- `lean-catalog.js` — the catalog as the panel sends it: every tool lean
  (`leanTools`: the argument types many tools share named in each schema and
  said once in the instructions, `SHARED_TYPES_PROMPT`; keywords that only
  bound a value left to the runner's check), about a fifth smaller; and the
  tools on demand (`loadToolsTool`, `loadTools`): get_state and load_tools,
  whose description lists every tool in a line, the others offered once the
  model loads them.
- `chat-loop.js` — one turn: request, run the calls through the runner,
  return the answers, until the model answers in text, Stop, or
  `MAX_STEPS`; every call gets an answer, run or not, so the history stays
  whole. `CHAT_SYSTEM_PROMPT`, the same in every request (cache). The tools
  may be a function, asked at each step (tools loaded on demand).
- `chat-transport.js` — the web sends from the page with the user's key;
  the desktop hands each request to the main process
  (`omvDesktop.ai.chat.request`), which checks it, adds the key kept by
  `../../electron/ai-keys.cjs` (`safeStorage`) and sends it (a streamed
  reply's progress comes back on `omv:ai-chat-progress`); see
  `desktop-security.md`, "AI assistants (chat panel)".

The panel itself is `src/app/methods/ai-chat-methods.js` (AI ▸ Chat here
from the top bar's ✦; the sign is `src/ui/ai-icon.js`, the same on
the web and the desktop app): its settings (provider, model, key, prices, privacy level), the
conversation, a line per command call, the token and cost lines, Stop and
Continue. `openAiActivityLog` in `ai-methods.js` opens the activity log on
its own; the "Connect your AI app" dialog opens it from its foot. The panel
floats over the plots, or is docked (◨): moved into `.main-container` as a
column after the content area, so the plots resize to the room it leaves
(`_aiChatPlaceDock`, width from its left edge, kept in `omv-ai-chat-dock`);
on a phone it is a sheet either way.

### `src/i18n`

- `index.js`
  - active language and DOM translation updates
- `translations.js`
  - all translation strings

### `src/styles`

Split CSS source by concern:

- `base.css`
- `sidebar.css`
- `content.css`
- `overlays.css`
- `index.css`

## Web updates

GitHub Pages serves every file, `index.html` included, with
`Cache-Control: max-age=600`, so after a deploy a browser can keep starting
the old build for a while. The build therefore writes its commit to
`dist/version.json` (`{ "sha", "date" }`, a small plugin in `vite.config.js`;
the dev server answers the same path with its own build). On start, and when
the tab comes back into view (at most once every 15 minutes), the app fetches
it with `cache: 'no-store'` and a throwaway query, and compares it with its
own `__GIT_SHA__`:

- same build, or no answer (offline, a 404): nothing happens;
- a different build and nothing open: the page loads again at its own address
  plus `?build=<sha>`. That address is in no cache, the browser's or the CDN's,
  so the new `index.html` comes back for certain, where a plain
  `location.reload()` could get the cached old one. The new page removes the
  query from the address bar;
- a different build with files open (or a dialog, or a load in progress): a
  notice offers the reload, and says it closes the open files.

A reload is recorded in `sessionStorage` before it starts. If the page that
comes back is still the old build, the server is still handing it out, and the
app does not reload again for that build for 30 minutes: never a loop. The
check is off in Full Desktop (it updates through its releases), in the guide's
frame, on `file://` and in a build without a commit. The decisions are in
`src/app/version-check.js` (`npm run test:version-check`); the browser side is
`npm run e2e:version-check`.

## Design intent

The structure is optimized for:

- smaller files with narrower responsibility
- easier human maintenance
- smaller context windows for coding agents
- safer refactors than the original monolithic files

## Editing guidance

- If the issue is about file loading, start in `src/app/methods/file-methods.js`.
- If it is about panel layout or split behavior, start in `src/ui/layout-manager.js`.
- If it is about traces, axes, cursors, hover, or Plotly behavior, start in `src/plots`.
- If it is about labels or translations, start in `src/i18n/translations.js`.
- If it is about tree rendering or sidebar variable selection, start in `src/app/methods/tree-methods.js`.
