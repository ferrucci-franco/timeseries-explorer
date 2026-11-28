# Create data: generated datasets

Students practise the analyses on data they do not have. **Create data** makes
it in the app: a page with a gallery of signals, a live preview, a few large
controls and one button. This note is the design: what a generated dataset is,
where its recipe lives, why the same recipe always gives the same numbers,
what the limits are and how they were measured, and how the second family (the
energy scenarios) plugs in.

The user's description is in the Help, topic "Create and process signals".

## What a generated dataset is

A file entry like any other — listed with the files, plotted, analysed,
exported, read by the Data Tools — with no source file and one extra field,
its **recipe**:

```js
entry.generated = {
    version: 1,
    family: 'signals',
    axis: { kind: 'seconds', start: 0, duration: 1, rate: 1000 },
}
```

The recipe is the **time axis as a rule** (`src/generator/axis.js`):

| kind | fields | sample *i* |
| --- | --- | --- |
| `seconds` | `start`, `duration`, `rate` (Hz) | `start + i / rate` seconds |
| `calendar` | `start` (epoch ms, UTC), `duration`, `step` (s) | `start + i·step` |

The end is excluded, the way a sampled period is: one second at 1000 Hz is 1000
samples, so a tone with a whole number of periods in the duration falls on a
bin of its spectrum. The page builds `seconds` axes; `calendar` is implemented
and tested for the scenarios.

The **signals** of the `signals` family are not in the recipe. Each is a
formula variable on the dataset's time axis — an ordinary derived variable
(`src/app/methods/derived-methods.js`), kept in `derivedByFile` with its
formula and, when the formula has noise, its seed. That is why a generated
signal stays editable (the ✎ of its row), why renaming, deleting and building
on it work without any code of their own, and why nothing here is a special
case for the plots.

The dataset's metadata carries the same record for whoever reads the data
object: `data.metadata.generated` is the recipe plus `signals` — the name,
formula and seed of each, read when asked for, so it follows edits. The badge
"generated" in the Files list shows it as a tooltip.

Code: `src/app/methods/generated-dataset-methods.js`.

## Where the recipe lives, and what a saved view holds

| | holds |
| --- | --- |
| the file entry | `generated`: the recipe (the axis) |
| `derivedByFile` | each signal: `{ name, formula, seed? }` |
| a saved view (`.json`) | `files[].generated` and `files[].derived`: the two above |
| a saved project (`.zip`) | the same — and no bytes for the dataset |

A view needs no file for a generated dataset: on restore,
`_restoreGeneratedFiles` reuses an open generated dataset with the same name
and axis, or registers a new one from the recipe; the signals then come back
through the normal restore of derived variables. Reload does the same in
place.

A project stores the recipe too, not the rows. This departs from "a project
stores the data as it does for files", for two reasons: the values are
recomputed to the same doubles (next section), so the rows add nothing; and a
project's files are restored by parsing their bytes, which would turn the
dataset into a plain CSV whose signals are no longer formulas. Derived
datasets (resample, cross-correlation) already work this way. The ⤓ button of
the file's row writes the dataset as a CSV when the rows themselves are
wanted.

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

## The signals

`src/generator/signals.js`. A card is data — its controls with their ranges,
its presets — and one function that gives the formula the controls stand for.

| card | formula (defaults) |
| --- | --- |
| Sine | `sin(2*pi*50*time)` |
| Sum of tones | `sin(2*pi*50*time) + 0.5 * sin(2*pi*120*time)` |
| Square | `2 * step(0.5 - mod(50*time, 1)) - 1` |
| Triangle | `1 - 4 * abs(mod(50*time + 0.25, 1) - 0.5)` |
| Sawtooth | `2 * mod(50*time, 1) - 1` |
| Step | `step(time - 0.2)` |
| Ramp | `time` |
| Chirp | `sin(2*pi*(5*time + 47.5*time^2))` |
| White noise | `randn()`, or `2*rand() - 1` |
| Random walk | `cumsum(randn())` |
| Your formula | anything the engine takes |

`floor()` and `mod()` were added to the formula engine for the periodic
shapes: `mod(f*time, 1)` is the position inside the period, which makes a
square wave with a duty cycle a formula a student can read. Both have a SQL
form (`src/expr/sql.js`) and are in `scripts/test-formula-sql.mjs`.

The deterministic cards share an "Add noise" control (`+ σ * randn()`). The
chirp's sweep rate depends on the duration, so its formula is written again
when the duration changes. A dataset that does not start at zero writes
`(time - start)` for the time since its start.

Editing the formula by hand detaches it from the controls: they are disabled,
the page says so, and "Back to the controls" writes their formula again. No
attempt is made to read a typed formula back into slider positions.

## The page

`src/app/methods/create-data-methods.js`, `src/styles/create-data.css`,
`src/ui/mini-plot.js`.

One full page over the app (`role="dialog"`, Escape and Back leave it). Wide:
the gallery on the left; beside it the quick starts and the preview's two
switches, the preview, the controls, the formula, the time axis, More options
(name, seed, start time); the footer with Create, and "Add to …" when a
generated dataset has the same time axis. Under 900 px, and on the phone
layout: the same blocks in one column, the cards in a row that scrolls
sideways, the preview kept in sight while the controls scroll, Create fixed at
the bottom, every target at least 44 px tall.

The preview is drawn on a canvas, not by Plotly: it redraws while a slider
moves, on a phone, in a page that scrolls under the finger. A Plotly chart
takes tens of milliseconds to redraw and takes the touches the page needs.
The canvas draws a few thousand points in a millisecond or two and takes no
pointer events. A long signal is reduced to min/max columns, so no peak is
lost.

Everything the page computes comes from `generateSignals`
(`src/generator/generate.js`): on the main thread for a short signal, on the
compute worker (`generate:signals`, through the analysis pool, whose tasks are
stopped by terminating their worker) for a long one — a preview over 50 000
samples, a Create over 100 000. The previous drawing stays until the new one
replaces it; a newer request aborts the one in flight; Create shows what it is
doing and can be cancelled.

## Limits

`src/generator/limits.js`, per signal:

| layout | the page warns above | refused above |
| --- | --- | --- |
| desktop | 3 000 000 points | 10 000 000 points |
| phone | 1 000 000 points | 3 000 000 points |

Five years at one-minute steps is 2 628 000 points: under the warning on a
desktop, and allowed on a phone.

Measured with `npm run bench:create-data` (headless Chromium 4 vCPU, the page
driven as a user would: axis set, Create pressed; time to the signal being
drawn, longest main-thread task in between, memory held afterwards):

| | points | sine: create | longest task | noise: create | longest task | memory |
| --- | --- | --- | --- | --- | --- | --- |
| desktop | 10⁵ | 0.21 s | 158 ms | 0.18 s | 123 ms | 5 MB |
| desktop | 10⁶ | 0.27 s | 105 ms | 0.34 s | 136 ms | 19 MB |
| desktop | 2.6·10⁶ | 0.40 s | 138 ms | 0.41 s | 152 ms | 45 MB |
| desktop | 10⁷ | 0.91 s | 336 ms | 1.02 s | 344 ms | 164 MB |
| phone layout, CPU ÷4 | 10⁵ | 0.65 s | 561 ms | 0.68 s | 587 ms | 4 MB |
| phone layout, CPU ÷4 | 10⁶ | 0.95 s | 625 ms | 0.90 s | 559 ms | 19 MB |
| phone layout, CPU ÷4 | 2.6·10⁶ | 1.13 s | 816 ms | 1.24 s | 792 ms | 45 MB |

Reading them:

- **Memory is 16 to 17 bytes a point**: 8 for the signal and 8 for the time
  axis, which every further signal of the dataset shares. A scenario of five
  signals over five years of minutes is about 6 × 8 × 2.6 M ≈ 125 MB.
- **Generation is not what takes the time.** The formula runs on the worker;
  on the main thread, the longest task is the first drawing of the trace by
  the plot, which is the same task as for a loaded file of that length. It is
  about 0.15 s up to the warning limit and passes 250 ms near 10⁷, which is
  why the warning is where it is: under it, creating a signal holds the page
  no longer than CLAUDE.md allows an analysis to (`bench:create-data --check`
  fails otherwise).
- **On a slow phone the plot's first drawing is the cost** at every length,
  10⁵ included; the phone limits are about memory — a phone browser tab is
  closed without a word long before a desktop one runs out — not about that.

The limits are per signal. A scenario family should count every signal it
makes against them (the total, not each).

Not covered: a view with a generated dataset near the limit is restored on the
main thread — the formulas are evaluated there, as for any derived variable on
a restored file — so restoring 10⁷ points holds the page for about half a
second per signal.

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
- **The calendar axis** is built, registered as a date axis, and tested.
- **The page**: the gallery is a list of groups with a heading; a second group
  ("Energy") is a second heading and its cards. A scenario card has its own
  controls (built by the same `_createDataControl`) and no formula line; the
  preview, More options, the limits and Create are shared. The time-axis strip
  needs a calendar variant (start date, step, duration).
- **The worker**: `generate:signals` takes an axis of either kind; a scenario
  generator that is slow gets an op beside it.

Open for that delivery: whether scenario signals should also be editable (they
are data, not formulas — a formula variable built on them is), and the unit of
each signal (`description: '[kW]'` on the variable is how the app carries a
unit).

## Tests

| | |
| --- | --- |
| `npm run test:noise` | pinned values, statistics, the grammar, SQL bit for bit |
| `npm run test:lazy-noise` | lazy and in-memory parity through the app's derived-variable code |
| `npm run test:generator` | the axis, every card and preset, the dataset, the view round trip |
| `npm run test:formula-sql` | `floor`, `mod` among the engine's functions |
| `npm run e2e:create-data` | the page on a desktop, two phones and a tablet |
| `npm run bench:create-data` | the measurements above |
