# Create data: generated datasets

Students practise the analyses on data they do not have. **Create data** makes
it in the app: a page that builds a dataset — a time axis and one or more
signals on it — with a live preview and one button. This note is the design:
what a generated dataset is, where its recipe lives, what `t` is, why the same
recipe always gives the same numbers, the limits and how they were measured,
and how the second family (the energy scenarios) plugs in.

The user's description is in the Help, topic "Create and process signals".

## What a generated dataset is

A file entry like any other — listed with the files, plotted, analysed,
exported, read by the Data Tools — with no source file and one extra field,
its **recipe**:

```js
entry.generated = {
    version: 2,
    family: 'signals',
    axis: { kind: 'calendar', start: 1740787200000, duration: 604800, step: 600 },
    // The page's memory, so that the dataset opens in the page as it was left:
    input: { sampling: { mode: 'period', value: 10, unit: 'min' }, duration: { value: 7, unit: 'day' } },
    cards: [{ name: 'x', card: 'sine', values: { amplitude: 1, frequency: { mode: 'period', value: 1, unit: 'day' }, … } }],
    display: [{ name: 'walk', stairs: true, points: true }],
}
```

Only `axis` is data. The **signals** are not in the recipe: each is a formula
variable on the dataset's time axis — an ordinary derived variable
(`src/app/methods/derived-methods.js`), kept in `derivedByFile` with its
formula and, when the formula has noise, its seed. That is why a generated
signal stays editable (the ✎ of its row), why renaming, deleting and building
on it work without any code of their own, and why nothing here is a special
case for the plots.

`input`, `cards` and `display` are the page's memory. The formula is the
truth: a card is used on reopening only while the formula it writes is still
the signal's formula (a signal whose formula was edited in the side panel
opens unlocked, as typed).

The dataset's metadata carries the record for whoever reads the data object:
`data.metadata.generated` is the recipe plus `signals` — the name, formula and
seed of each, read when asked for, so it follows edits. The badge "generated"
in the Files list shows it as a tooltip.

Code: `src/app/methods/generated-dataset-methods.js`.

### The time axis

`src/generator/axis.js`. The axis is a rule:

| kind | how time is shown | the samples hold |
| --- | --- | --- |
| `seconds` | a number of seconds | `start + t` |
| `duration` | elapsed time (00:00:30) | `start + t` — the same numbers; the file's transform shows them as elapsed time (`numericTimeDisplay: 'duration'`, the display the time-axis panel already offers) |
| `calendar` | dates and times | `start + t·1000`, epoch milliseconds, UTC |

`t(i)`, the seconds since the start, is the same rule in the three kinds, and
is kept the way the sampling was typed:

- a **frequency** (`rate`, Hz): `t(i) = i / rate` — sample 1000 of a 1000 Hz
  axis is exactly 1;
- a **period** (`step`, seconds): `t(i) = i · step` — every sample of a
  30-minute axis is a whole number of seconds.

N is `round(duration · rate)` or `round(duration / step)`. The end is
excluded, the way a sampled period is: one second at 1000 Hz is 1000 samples,
so a tone with a whole number of periods in the duration falls on a bin of
its spectrum.

A calendar start is typed in a `datetime-local` field and read as UTC: what is
typed is what the axis shows, whatever time zone the browser is in
(`e2e:create-data` runs in `Pacific/Tahiti` too).

### `t`, and what `time` means

The formulas of a generated dataset read **`t`: the seconds since the start
of the dataset**. It is the same in the three kinds, so one formula means one
thing in all of them — `sin(2*pi*t/(24*3600))` is a daily cycle whether the
axis shows seconds, a duration or dates — and the axis kind only decides how
time is displayed.

How it is implemented (`src/expr/parse.js`, `HIDDEN_TIME_OPERAND`):

- `t` is a variable of the dataset held in its variable map as a
  **non-enumerable property**. The tokenizer finds it by name like any
  variable, so the engine, the side panel's editor, the full formula editor
  and the phone's editor need no case of their own — while everything that
  lists the file's variables (the tree, the exports, the CSV, a saved view's
  `variableNames`, the Data Tools) does not see it.
- Its samples are the axis array itself where the axis is `t` (seconds or
  duration starting at 0), and are otherwise computed the first time a formula
  reads them (`buildElapsed`).
- Code that copies a variable map keeps it (`keepHiddenOperands`), and
  `_evaluateDerivedFormula` puts it back if a map was rebuilt without it.
  `_derivedFormulaReferences` knows the name, and does not report it as a
  reference: it is nothing a formula can wait for.
- The autocomplete of the side panel and the pills of the formula editors
  offer it, tagged "time".
- Memory-saving mode: a generated dataset is always in memory (its limit is
  far under where that mode starts), so `t` has no SQL form and needs none.
  A formula variable on a lazy file has no `t`: there it is an unknown
  variable, as before.

**`time` is unchanged**: it is the dataset's axis as the file holds it —
seconds on a seconds or duration axis, epoch milliseconds on a calendar axis,
as on any file with dates. So a formula written by version 1 (PR #450), which
used `time` (and `(time - start)` where the dataset did not start at zero),
gives the doubles it gave, and a version-1 view restores to the same data
(`scripts/test-generator.mjs`, `scripts/e2e-create-data.mjs`). The page writes
`t` in every new formula.

A signal cannot be named `t`, `time`, `pi` or `e`.

## Where the recipe lives, and what a saved view holds

| | holds |
| --- | --- |
| the file entry | `generated`: the recipe |
| `derivedByFile` | each signal: `{ name, formula, seed? }` |
| a saved view (`.json`) | `files[].generated` and `files[].derived`: the two above |
| a saved project (`.zip`) | the same — and no bytes for the dataset |
| the plots of a view | each trace's line shape, each panel's Samples mark |

A view needs no file for a generated dataset: on restore,
`_restoreGeneratedFiles` reuses an open generated dataset with the same name
and axis, or registers a new one from the recipe; the signals then come back
through the normal restore of derived variables. Reload does the same in
place.

**Versions.** `normalizeGeneratedRecipe` reads any version into version 2.
Version 1 had `axis` only, with the kinds `seconds` (a `rate`) and `calendar`
(a `step`): both are valid version-2 axes and give the same samples.

A project stores the recipe too, not the rows: the values are recomputed to
the same doubles (next section), and a project's files are restored by parsing
their bytes, which would turn the dataset into a plain CSV whose signals are
no longer formulas. Derived datasets (resample, cross-correlation) already
work this way. The ⤓ button of the file's row writes the dataset as a CSV when
the rows themselves are wanted.

## Reproducibility

The same recipe gives the same doubles on every run, browser and platform, in
memory and in memory-saving mode. Three things make it so.

**The noise is a function, not a sequence.** `rand()` and `randn()`
(`src/expr/noise.js`) have no generator state walked from sample to sample:
sample *i* depends on (seed, stream, *i*) only.

```
word(i, key) = mix(mix(i mod 2^32) xor key)       mix: the "lowbias32" hash
rand()   = (hi27 · 2^26 + lo26) / 2^53            two words, uniform in [0, 1)
randn()  = ±√(2E) · cos(φ)                        three words, Box–Muller
```

So the series is the same computed whole, in chunks at any offset, in a worker,
or by DuckDB. Each word of each call has its own key, derived from the seed,
the stream (the ordinal of the call in the formula: two `randn()` are
independent) and the word number.

**No library function.** `Math.log` and `Math.cos` differ in the last bit
between JavaScript engines, and from DuckDB's. The normal uses none: the
exponential variate is `g·ln 2 − ln m`, with `g` the number of trailing zero
bits of a word (geometric) and `ln m` a 16-term series for `m` in (0.5, 1);
the cosine is its Taylor series on (0, π/2), the sign a spare bit. Integer
arithmetic on 32 bits and + − × ÷ √, which IEEE 754 fixes exactly, in one
order. The largest value is about 6.76 (the tails beyond, one sample in 10¹¹,
are cut), and the index is taken modulo 2³², so a noise repeats after 4.29
billion rows.

**The same arithmetic in SQL.** On a file in memory-saving mode a formula is
evaluated by DuckDB. `noiseSql` writes the hash with `UBIGINT` (a product of
two 32-bit numbers fits in 64 bits unsigned; DuckDB raises an error on overflow
rather than wrapping) and the rest operation for operation; the row's position
is the row number, a window column like `diff()`'s. `scripts/test-noise.mjs`
and `scripts/test-lazy-noise.mjs` compare the two bit for bit.

**The seed** is 32 bits when the app draws it (short enough to read aloud; any
whole number up to 2⁵³ − 1 may be typed) and lives with the variable's
definition: created with the variable, kept when its formula is edited, saved
with the view. `rand(7)` names its own seed and is the same series in any
formula of any file; it does not take a stream number.

`scripts/test-noise.mjs` pins the first values of several seeds: the generator
cannot change without that test failing, and a change would alter every saved
view.

| over 10⁶ samples, four seeds | checked |
| --- | --- |
| `rand()` | range, mean, variance, χ² over 100 bins |
| `randn()` | mean, variance, skewness, kurtosis, fraction beyond 1, 2, 3, 4 σ, Kolmogorov–Smirnov distance |
| both | autocorrelation at lags 1 to 1024, correlation with the index, between streams, between neighbouring seeds; for `randn()` also of the squares |

## Period and frequency: the pair

`src/generator/rhythm.js`. Period and frequency are one quantity seen two
ways, so wherever the page asks for a rhythm it asks with one control: a
switch **Period | Frequency**, a number and a unit for the side chosen, and
the other side beside it, computed and read-only. A pair is
`{ mode: 'frequency' | 'period', value, unit }`.

It is used for the sampling, for the frequency of every periodic card (sine,
square, triangle, sawtooth, each tone of the sum of tones) and for both ends
of the chirp, which follow one switch. By axis kind only the default side and
the units offered change:

| axis kind | typed by default | period units | frequency units |
| --- | --- | --- | --- |
| seconds | frequency | µs, ms, s | Hz, kHz, MHz |
| duration | period | s, min, h, days | mHz, Hz, kHz |
| calendar | period | min, h, days, weeks, years | µHz, mHz, Hz |

The read-only side is worded in whatever unit reads best, not only those
offered ("frequency: 11.57 µHz" for a day).

**In a formula, the value is written the way it was typed**, so a copied
formula reads like the control: a frequency is `50*t`; a period is
`t/(24*3600)`, the period a readable product of its unit (`30*60`, `24*3600`,
`7*24*3600`, `365*24*3600`; a year is 365 days). The same for a length of
time: `step(t - 6*3600)`.

Switching side keeps the rhythm; the other side is a rounded number (the
frequency of 1 h is 277.778 µHz), so a pair remembers what it was flipped
from, and flipped back untouched is that pair again, exactly.

A card's slider is one slider for both sides: logarithmic over the frequency,
from one period in the window up to the Nyquist frequency, read the other way
round while the period is the side typed.

Three read-only aids go with it: under a rhythm, **the periods in the window**
(duration × frequency); under a phase, **the delay it stands for** (90° of a
day is 6 h — the pair rule again, read-only); and, above half the sampling
frequency, **a Nyquist notice** — "aliasing will show" — which refuses
nothing: a teacher may want to show exactly that.

## The signals

`src/generator/signals.js`. A card is data — its controls with their ranges,
its presets — and one function that gives the formula the controls stand for,
over `t`.

| card | formula (defaults, seconds axis) | on a calendar axis |
| --- | --- | --- |
| Sine | `sin(2*pi*50*t)` | `sin(2*pi*t/(24*3600))` |
| Sum of tones | `sin(2*pi*50*t) + 0.5 * sin(2*pi*120*t)` | a day and half a day |
| Square | `2 * step(0.5 - mod(50*t, 1)) - 1` | `… mod(t/(24*3600), 1) …` |
| Triangle | `1 - 4 * abs(mod(50*t + 0.25, 1) - 0.5)` | |
| Sawtooth | `2 * mod(50*t, 1) - 1` | |
| Step | `step(t - 0.2)` | `step(t - 1.4*24*3600)` |
| Ramp | `t` | `t/(7*24*3600)`: it reaches its height at the end of the window |
| Chirp | `sin(2*pi*(5*t + 47.5*t^2))` | from 2 days to 6 h |
| White noise | `randn()`, or `2*rand() - 1` | |
| Random walk | `cumsum(randn())` | |
| Your formula | anything the engine takes | |

A control is a number with a slider, a choice, a pair, or a length of time
(a number, a unit, a slider over the window). A rhythm's default is given per
axis kind — 50 Hz means something on a second of samples, one day on a week
of them — and when the kind is switched the signals still written by their
controls take the new kind's defaults; a formula typed by hand is left alone
(it reads `t`). Quick starts are per kind too.

`floor()`, `mod()` and `exp()` were added to the formula engine for these
shapes: `mod(f*t, 1)` is the position inside the period, which makes a square
wave with a duty cycle a formula a student can read. Each has a SQL form
(`src/expr/sql.js`) and is in `scripts/test-formula-sql.mjs`.

## The page

`src/app/methods/create-data-methods.js`, `src/styles/create-data.css`,
`src/ui/mini-plot.js`.

One full page over the app (`role="dialog"`, Escape and Back leave it), which
builds a dataset. Top to bottom:

1. **The time axis**, the first block, common to the dataset and in sight
   without scrolling at 1366 × 768: the kind (three buttons), the start date
   on a calendar, the sampling (the pair), the total duration (a number and a
   unit; on a calendar, the end is shown beside it), the number of points and,
   with several signals, the values they add up to.
2. **The signals of the dataset**: a list that starts with one signal, "+ Add
   signal", and for each row its little drawing (the signal itself), its name,
   duplicate and remove. Names are identifiers, each once. A formula may use
   the signals above it by name; one that reads a signal further down, or
   itself, is refused with a sentence saying so, and any other mistake with
   the engine's own words.
3. **The selected signal**: the gallery of shapes, the quick starts, the
   preview with its switches (Line | Stairs, Points, Spectrum, Zoom on the
   start, All signals), the controls, the formula, More options (seed, start
   time).
4. **Create**, or **Update** when the page was opened on an existing dataset.

**The formula is locked, then unlocked on purpose.** While a signal's controls
are in use the formula line is read-only (a lock, a dashed frame, no caret),
with Copy (the app's clipboard helper). "Unlock formula" hands it to the
keyboard: the controls leave the page — not left half-greyed — and the line
becomes an editor with autocomplete: the engine's functions and constants,
`t`, and the signals above. "Back to the formula before unlocking" restores
the formula and the controls exactly as they were, after a confirmation when
something was typed. "Your formula" is a signal that starts unlocked. Nothing
changes mode on a keystroke.

**Line or stairs, points.** Per signal; the preview draws accordingly (points
are marked up to 600 samples on screen, and a note says so beyond). On Create
the choice is carried to the plot by the app's own means: stairs is the
trace's line shape (`trace.lineShape = 'hv'`, the field the View menu's Line
shape sets, handed over through `traceStyle` before the curve is built);
points is the Samples mark of the Marks menu, which belongs to the panel, not
to a trace, so it is turned on for the panel when any of the new signals asked
for it.

**Editing a generated dataset in the page.** The pencil on its row in the
Files list (and "Edit in Create data" on its file page on a phone) opens the
page with the dataset's axis and signals. Update rewrites it in place
(`_updateGeneratedDataset`): the panels that draw a signal still in the list
keep drawing it, new signals join the panel that draws the dataset, a signal
that is gone leaves its panels. A formula that fails leaves the dataset as it
was.

**Layout.** Wide: the axis block across the top; under it the list and the
gallery on the left, the selected signal on the right. Under 900 px, and on
the phone layout: one column in the same order, the cards in a row that
scrolls sideways, the preview kept in sight while the controls scroll, Create
fixed at the bottom, every target at least 44 px tall, the unit drop-downs
native selects (the phone's own picker).

The preview is drawn on a canvas, not by Plotly: it redraws while a slider
moves, on a phone, in a page that scrolls under the finger. A long signal is
reduced to min/max columns, so no peak is lost. Everything the page computes
comes from `generateSignals` (`src/generator/generate.js`) — every signal of
the dataset, in order, a wrong one not stopping the others: on the main
thread for a small dataset, on the compute worker (`generate:signals`) for a
large one (a preview over 50 000 values, a Create over 100 000). The previous
drawing stays until the new one replaces it; a newer request aborts the one in
flight; Create waits for a preview still on its way rather than being
disabled under the pointer, shows what it is doing and can be cancelled.

## Limits

`src/generator/limits.js`. What is counted is the dataset's **values: points
× signals**.

| layout | the page warns above | refused above |
| --- | --- | --- |
| desktop | 4 000 000 values | 16 000 000 values |
| phone | 1 000 000 values | 6 000 000 values |

Five years at one-minute steps is 2 628 000 points. One such signal is under
the desktop warning; a scenario of four or five of them (10.5 M and 13.1 M
values) is under the desktop limit; a phone takes two.

Measured with `npm run bench:create-data` (headless Chromium, 4 vCPU; the page
driven as a user would: axis set, signals added, Create pressed; time to every
signal being drawn, longest main-thread task in between, memory held
afterwards):

| | signals × points | create | longest task | memory |
| --- | --- | --- | --- | --- |
| desktop | 1 × 10⁵ | 0.16–0.19 s | 110–137 ms | 4–5 MB |
| desktop | 1 × 10⁶ | 0.23 s | 118 ms | 19 MB |
| desktop | 1 × 2.6·10⁶ | 0.31–0.33 s | 145–159 ms | 45 MB |
| desktop | 2 × 2.6·10⁶ | 0.50 s | 180–235 ms | 67 MB |
| desktop | 4 × 2.6·10⁶ | 0.77 s | 268–281 ms | 111 MB |
| desktop | 5 × 2.6·10⁶ | 0.89 s | 292–307 ms | 133 MB |
| desktop | 1 × 10⁷ | 0.83–0.86 s | 345–354 ms | 164 MB |
| phone layout, CPU ÷4 | 1 × 10⁵ | 0.59–0.65 s | 531–587 ms | 4 MB |
| phone layout, CPU ÷4 | 1 × 10⁶ | 0.77–0.96 s | 594–761 ms | 19 MB |
| phone layout, CPU ÷4 | 1 × 2.6·10⁶ | 1.1 s | 811–866 ms | 45 MB |
| phone layout, CPU ÷4 | 2 × 2.6·10⁶ | 1.3–1.6 s | 0.9–1.2 s | 67 MB |

(The two numbers are a sine and a noise.) Reading them:

- **Memory is 8 bytes a value, plus 8 bytes a point for the time axis**, which
  the signals share: 45 MB for one signal of 2.6 M points, 22 MB for each
  further one. A scenario of five signals over five years of minutes is
  133 MB.
- **Generation is not what takes the time.** The formulas run on the worker;
  on the main thread, the longest task is the first drawing of the traces by
  the plot — the same task as for a loaded file of that size. It stays under
  250 ms up to about 5 M values (two signals of five years), which is why the
  warning is at 4 M: under it, creating a dataset holds the page no longer
  than CLAUDE.md allows an analysis to (`bench:create-data --check` fails
  otherwise). A four-signal scenario takes 0.77 s and one task of about
  0.28 s.
- **On a slow phone the plot's first drawing is the cost** at every length,
  10⁵ included; the phone limits are about memory — a phone browser tab is
  closed without a word long before a desktop one runs out — not about that.

Not covered: a view with a generated dataset near the limit is restored on the
main thread — the formulas are evaluated there, as for any derived variable on
a restored file — so restoring 10⁷ values holds the page for about half a
second.

## How a scenario will plug in

A scenario is a named generator with a few parameters that returns several
related signals on a calendar axis (a solar site, a wind site, a home, a city).
What is in place for it:

- **The recipe** already has the two fields it needs: `family`, and an
  optional `generator: { id, params, seed }`, kept by
  `normalizeGeneratedRecipe` and written to views as it is.
- **`GENERATED_FAMILIES[family].variables(recipe, time)`** returns the
  variables that are not formulas; `_buildGeneratedData` adds them to the time
  axis. `signals` returns none. A scenario family computes its signals there,
  from `recipe.generator` — with `noiseSeries` or the formula engine for its
  random parts, so it inherits the reproducibility above. Restore, Reload, the
  badge and the CSV export already go through `_buildGeneratedData`.
- **The calendar axis** is built, typed on the page (start date, sampling
  period, duration), registered as a date axis, and tested end to end.
- **The page** already builds a dataset of several signals with one Create,
  counts the limit over all of them, and plots them in one panel. A scenario
  is a way to fill the list at once: a second group of cards whose card adds
  its signals (as data, or as formulas over `t` where they can be written as
  such — a daily cycle, a seasonal swell and a noise are `sin`, `sin` and
  `randn`). The time-axis block, the pair, the preview with "All signals" and
  the limits are shared.
- **The worker**: `generate:signals` takes an axis of any kind; a scenario
  generator that is slow gets an op beside it.

Open for that delivery: the unit of each signal (`description: '[kW]'` on the
variable is how the app carries a unit).

## Tests

| | |
| --- | --- |
| `npm run test:noise` | pinned values, statistics, the grammar, SQL bit for bit |
| `npm run test:lazy-noise` | lazy and in-memory parity through the app's derived-variable code |
| `npm run test:generator` | the axis kinds, the pair, every card and preset on the three kinds, `t`, the dataset, the view round trip, a version-1 view, the in-place update |
| `npm run test:formula-sql` | `floor`, `mod`, `exp` among the engine's functions |
| `npm run e2e:create-data` | the page on a desktop, two phones and a tablet (`CREATE_DATA_TZ=Pacific/Tahiti` for another time zone) |
| `npm run bench:create-data` | the measurements above |
