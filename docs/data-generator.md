# Create data: generated datasets

Students practise the analyses on data they do not have. **Create data** makes
it in the app: a page that builds a dataset — a time axis and one or more
signals on it — with a live preview and one button. This note is the design:
what a generated dataset is, where its recipe lives, what `t` is, why the same
recipe always gives the same numbers, the limits and how they were measured,
and the energy scenarios: their models, their references and what they are not.

The user's description is the Help topic "Create data" (`helpSec17…`, with three figures in the manual: the page with a list of signals, a scenario after Create, the page on a phone); the animated guide has two demos of it (`create-data`, signals for the FFT; `create-data-heatmap`, a city's year on the Calendar heatmap).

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
| Square | `2 * (floor(50*t) - floor(50*t - 0.5)) - 1` | `… floor(t/(24*3600)) - floor(t/(24*3600) - 0.5) …` |
| Triangle | `1 - 4 * abs(mod(50*t + 0.25, 1) - 0.5)` | |
| Sawtooth | `2 * mod(50*t, 1) - 1` | |
| Step | `step(t - 0.2)` | `step(t - 1.4*24*3600)` |
| Ramp | `t` | `t/(7*24*3600)`: it reaches its height at the end of the window |
| Chirp | `sin(2*pi*(5*t + 47.5*t^2))` | from 2 days to 6 h |
| Sine PWM | `2 * (floor(50*t) - floor(50*t - (0.5 + 0.4*sin(2*pi*2*t)))) - 1` | switching every 4 h, modulated every 2 days |
| White noise | `randn()`, or `2*rand() - 1` | |
| Random walk | `cumsum(randn())` | |
| Your formula | anything the engine takes | |

**Sine PWM** (SPWM): pulses of the switching frequency, from the bias to the
bias plus the height (−1 to 1 by default), whose duty cycle is
`D + ΔD·sin(2π·fm·t)`, compared at every sample (natural sampling), held
inside 0–100 % where `D ± ΔD` reaches past it. Its edges are the square's,
two `floor()` of the cycles, so they land on their samples. The page warns —
a card's `notices(values, axis)`, `signalNotices` — when a switching period
has fewer than 20 samples (the duty would move in steps of more than 5 %; a
button sets 20 samples a period), when the modulation is not ten times below
the switching frequency, and when the duty is clipped. Its defaults keep 20
samples a period on each kind's default axis (50 Hz at 1 kHz); its quick
starts bring a faster sampling (1 kHz switching at 50 kHz).

A control is a number with a slider, a choice, a pair, or a length of time
(a number, a unit, a slider over the window). A rhythm's default is given per
axis kind — 50 Hz means something on a second of samples, one day on a week
of them — and when the kind is switched the signals still written by their
controls take the new kind's defaults; a formula typed by hand is left alone
(it reads `t`). Quick starts are per kind too.

`floor()`, `mod()` and `exp()` were added to the formula engine for these
shapes: `mod(f*t, 1)` is the position inside the period, and
`floor(f*t) - floor(f*t - d)` is 1 for the first `d` of each period and 0
after it — a square wave with a duty cycle as a formula a student can read.
Each has a SQL form (`src/expr/sql.js`) and is in
`scripts/test-formula-sql.mjs`.

### A jump falls on the sample it was asked for

A sawtooth at 50 Hz sampled at 1 kHz has 20 samples a tooth — and it had one
tooth of 21. At sample 580, `t` is 0.58 and `50*t` is 28.999999999999996 in
doubles, one step of the double under 29: `mod(50*t, 1)` was 0.99999… where 0
was meant, and the sample was +A instead of −A. The same happens to any shape
with a jump, whenever the frequency and the sampling have a whole ratio, which
is how a signal is usually asked for.

The remedy is in the functions, not in the formulas (`src/expr/compile.js`,
`WHOLE_TOLERANCE`), so the formula on screen stays `2 * mod(50*t, 1) - 1` and
a formula typed by hand gets the same reading:

| function | reads |
| --- | --- |
| `floor(q)` | the whole number `q` is to 14 digits, when it is one; the whole number below otherwise |
| `mod(x, y)` | 0 when `x/y` is a whole number to 14 digits; `x − y·floor(x/y)` otherwise |
| `step(a - b)` | 1 from where `a` reaches `b`, the two compared to 14 digits |

"To 14 digits" is a relative tolerance of 1e-14 (never less than 1e-14 for
`floor` and `mod`, whose quotient may be near zero; relative to the larger of
`a` and `b` for `step`). The reasoning: `f*t`, with `t = i/rate` or
`i·step`, carries two or three roundings, a relative error of a few times
1.1e-16; a formula that writes the angle out (`mod(2*pi*f*t, 2*pi)`) a few
more. 1e-14 is some fifty such steps. It is not wider because the functions
are the formula engine's and also read the values of files: at 1e-14 a time in
seconds since 1970 counts as a whole second within 17 µs of one, where 1e-9
would have called every such time whole.

What does not change:

- a value farther than that from a whole number (or from `b`): the same
  double as before, bit for bit;
- `mod()` of two whole numbers, which is exact arithmetic (a count of
  microseconds keeps its remainders);
- `step(x)` of anything that is not written as a difference: the sign of `x`;
- NaN and the infinities; `mod(x, 0)` is NaN.

What does, for a formula that already existed (a derived variable is computed
again from its formula when a file or a view is opened):

- `floor(x)` is one more than before where `x` is under a whole number by
  less than 1e-14 of itself;
- `mod(x, y)` is 0 where `x/y` is within 1e-14 of a whole number: before, a
  hair above gave a tiny remainder and a hair below gave almost `y`;
- `step(a - b)` is 1, not 0, where `a` is under `b` by less than 1e-14 of the
  larger;
- past 1e14 the tolerance is a whole unit: `floor()` is the plain floor
  there, and `mod()` of a quotient that large which is not of two whole
  numbers is 0 (it had no digits left to give).

The Square card's formula changed with it, from
`2 * step(d - mod(f*t, 1)) - 1`: a test of the position against the duty has
two fractions for sides, and the hair it has to forgive is the size of the
cycle count, which neither side shows. Two `floor()`s of the cycle count have
it. The edge sample now belongs to what follows it (50 % over 20 samples is
10 up, 10 down; it was 11 and 9 where the arithmetic was exact).

In memory and in SQL the operations are the same in the same order, and the
doubles the same (`scripts/test-formula-sql.mjs`, on rows a hair off a whole
cycle among others). `scripts/test-generator-breakpoints.mjs` is the test that
would have caught the tooth: every periodic card at commensurate pairs (50 Hz
@ 1 kHz, 60 Hz @ 44.1 kHz, a day @ 10 min…), the square's duty edge, and
steps and ramps starting on a sample.

The energy scenarios do not use these functions (they are computed in
JavaScript on whole seconds) and are unchanged.

## The page

`src/app/methods/create-data-methods.js`, `src/styles/create-data.css`,
`src/ui/mini-plot.js`.

One full page over the app (`role="dialog"`, Escape and Back leave it), which
builds a dataset. What to make comes first; what all the signals share, and
what fewer people need, after. (The first design asked for the shape first;
the redesign of #451 put the time axis and the list at the top, and the owner,
trying it on a phone, found that less intuitive: this is the order he asked
for.) Top to bottom:

1. **The preview**, with its switches (Line | Stairs, Points, Spectrum, Zoom
   on the start, All signals). It stays in sight while anything below it is
   changed — the time axis included: pinned under the header on a phone
   (compact, with `scroll-padding-top` so a field brought into view stops
   under it), sticky at the top of the column on a wide screen.
2. **The cards**, under two fixed titles — **Signals** and **Energy** — that
   say what the selected signal is. A card changes the SELECTED signal: a
   shape card on a scenario replaces the scenario by that shape, an Energy
   card on a scenario replaces it by the other, an Energy card on a shape left
   as it came takes its place (a shape that was worked on stays, and the
   scenario joins it). To have more, **Add signal** first, then a card.
3. **The selected signal**: its quick starts, its controls, its formula, More
   options (seed, start time).
4. **The time axis**, common to the dataset: the kind (three buttons), the
   start date on a calendar, the sampling (the pair), the total duration (a
   number and a unit; on a calendar, the end is shown beside it), the number
   of points and, with several signals, the values they add up to. Periods
   and durations reach days on every kind of axis (a slow process on a plain
   seconds axis: a point a minute for two days).
   Every field of the block is built alike — a label line, a control, a line
   under it — on shared heights, so across a row the labels, the controls and
   the lines under them are each on one level. The sampling's Period |
   Frequency switch is small, at the end of its label line: the field starts
   where the others start. The points are a field of the row like the others.
   The fields are two groups — how time is shown (the kind, a calendar's
   start) and how much of it there is (sampling, duration, points): one row
   at the block's full width, the second under the first, whole, when it is
   narrower; a field does not end up alone at the end of a row (the line
   under the points folds in two first). On the phone layout the block is
   one column and the switch a control with a thumb's height, as it was.
   `scripts/e2e-create-data.mjs`, section 1b, measures it for the three
   kinds at three widths.
5. **The signals of the dataset**: the list, "+ Add signal", and for each row
   its little drawing (the signal itself), its name, duplicate and remove.
   Selecting a row, or adding one, takes the page back to the top, where what
   it is is chosen. Names are identifiers, each once. A formula may use the
   signals above it by name; one that reads a signal further down, or itself,
   is refused with a sentence saying so, and any other mistake with the
   engine's own words.
6. **Share**: Copy link and "A different seed for each student", for who wants
   them — not in the footer, where they took room from everybody.

The footer keeps the count and **Create** (**Update** when the page was opened
on an existing dataset). **Reset**, in the header, restores the page's
defaults: the axis of the dataset's family and the controls of the selected
signal or scenario; the other signals, the names and the seeds stay.

**The axis follows the family.** A dataset is of the energy family as soon as
it holds a scenario, of the shapes family otherwise. When it changes family —
a scenario takes the place of the shape, or the last scenario leaves — the
axis of the family it leaves is remembered and the axis becomes the one last
used in the family it enters, or that family's default: 1 kHz for a second is
not kept for a solar site, a year at 10 min is not kept for a sine, and going
back finds what was set. A dataset that holds both a scenario and formula
signals is of the energy family: it keeps its calendar, and a formula signal
added to it takes rhythms that suit a calendar. Across openings of the page
the shapes' axis is remembered; a scenario opens on its default every time.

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
are marked up to 600 samples on screen, and a note says so beyond). The
switches decide in both views: zoomed on the start the signal is a line, or
stairs, and its samples are marked only when Points is on — the zoom does not
mark them on its own, however few they are. On Create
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

**A generated signal changed outside the page.** A formula signal of a
generated dataset is an ordinary derived variable, so the sidebar's editor
(the pencil on its row in the list of variables) can change its formula, give
it another name, or delete it; a scenario's signals (GHI, demand…) are data,
not formulas, and have no pencil. The page reads the dataset as it is when it
opens (`openCreateData({ fileId })`), and the formula is the truth:

| what was done outside the page | what the page shows when it opens again |
| --- | --- |
| the formula was edited | that formula, as one typed by hand: unlocked, no controls, and no "Back to the formula before unlocking" (the form's formula is not the signal's any more; the card it came from is one click away in the cards) |
| the signal was renamed | the new name, with its controls and its stairs or points: the page's memory (`cards`, `display`) follows a rename (`_renameVariable`) |
| the signal was deleted | no such signal |
| a formula was added in the sidebar | one more signal, typed by hand |
| a Data Tools output was built on a signal | nothing: an output is not a signal of the recipe, and is not listed |

Update then rewrites the dataset from what the page lists. What Data Tools
built on a signal that is still listed is computed again from its new values
and stays in its panels; an analysis stays on its panel. When the list no
longer has a signal a Data Tools output was built on — taken off the list, or
given another name in the page, which is a new signal — nothing could compute
that output again, so Update says which outputs would go and asks (the
wording of deleting a variable from the list); refused, the page stays open
and nothing is touched. A link copied afterwards carries the signals as they
are — the edited formula, the new name — and no Data Tools output, as before.
`scripts/e2e-create-data.mjs`, section 10b.

**Layout.** Wide: the cards in a column on the left, which scrolls on its own;
the rest in a column beside it, under the sticky preview. Under 900 px, and on
the phone layout: one column in the order above — the column's blocks become
the page's own (`display: contents`), so the preview is pinned over the whole
page — the cards in rows that scroll sideways, Create fixed at the bottom,
every target at least 44 px tall, the unit drop-downs native selects (the
phone's own picker).

The preview is drawn on a canvas, not by Plotly: it redraws while a slider
moves, on a phone, in a page that scrolls under the finger. A long signal is
reduced to min/max columns, so no peak is lost. Everything the page computes
comes from `generateSignals` (`src/generator/generate.js`) — every signal of
the dataset, in order, a wrong one not stopping the others: on the main
thread for a small dataset, on the compute worker (`generate:signals`) for a
large one (a preview over 50 000 values, a Create over 100 000). The previous
drawing stays until the new one replaces it; a newer request aborts the one in
flight as soon as it is scheduled (a result of the page as it was is never
drawn in the moment before the new computation starts); Create waits for a preview still on its way rather than being
disabled under the pointer, shows what it is doing and can be cancelled.

## Limits

`src/generator/limits.js`. What is counted is the dataset's **values: points
× signals**.

| layout | the page warns above | refused above |
| --- | --- | --- |
| desktop | 4 000 000 values | 16 000 000 values |
| phone | 1 000 000 values | 6 000 000 values |

Five years at one-minute steps is 2 628 000 points. One such signal is under
the desktop warning; a solar site of three of them (7.9 M values) or four or
five such signals (10.5 M and 13.1 M) are under the desktop limit; a phone
takes two (a wind site).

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

## The energy scenarios

A **scenario** is a named generator with a few parameters that fills the
dataset with several related signals on a calendar axis. The Energy group of
the gallery has two:

| Scenario | Signals | In sight | Under More options |
| --- | --- | --- | --- |
| **Solar site** | `GHI` W/m², `T_air` °C, `P_pv` kW | city or latitude (66° S to 66° N), cloudiness, installed power | tilt of the array, inverter rating, system losses, power temperature coefficient, NOCT, the climate (annual mean, seasons, daily range) |
| **Home** | `load` kW, `T_air` °C; with panels `P_pv` kW and `net` kW | annual consumption, heating/cooling preset, solar panels (and their power) | the shares of the year (thermal, base, appliances), heating and cooling base temperatures, the site (latitude, cloudiness, climate) |
| **City or country** | `demand` MW (GW from 2 GW of peak), `T_air` °C | scale and peak demand, climate sensitivity, growth per year | public holidays, the site |
| **Wind site** | `wind` m/s, `P_wind` kW | mean wind speed, rated power | Weibull shape k, cut-in, rated and cut-out speeds, windier season |

**The data is synthetic.** It is made for learning the analyses — a Temporal
profile, a Calendar heatmap, an Integral in kWh, a histogram, a power curve in
a 2D plot — on data that behaves like the real thing, with a seed, the same on
every computer. It is not measured, it is not a typical meteorological year,
and it must not be used to size an installation. The page says so under the
controls of every scenario, and so does the Help.

**Local solar time.** There is no longitude, no time zone and no equation of
time: the calendar axis reads as the site's local solar time, and the sun is
highest at 12:00 every day. The page says it in one line. So a Temporal
profile of GHI peaks at noon at every latitude, which is what a student
expects before learning why real data does not.

### The models

All of it is in `src/generator/energy/`, pure functions of plain data.

**The weather field** (`field.js`). Every random part is built from one brick:
a standard normal value at each knot of a grid of spacing τ (drawn from the
seed and the knot's index, `src/expr/noise.js`), and between two knots
`cos(πu/2)·a + sin(πu/2)·b`. The weights' squares add up to one, so the field
is N(0, 1) at every instant, is correlated over about τ, and — the point of
it — is a function of the instant: at a 1 h step it is every sixtieth sample
of what it is at a 1 min step. Several τ added (weights normalised) give
memory at several scales. Nothing is an AR(1) recursion over the samples,
whose statistics would change with the step.

**The sun** (`solar.js`).

- Declination, Cooper (1969): `δ = 23.45°·sin(2π(284 + n)/365)`; hour angle
  `ω = 15°·(hour − 12)`; `cos z = sin φ sin δ + cos φ cos δ cos ω`.
- Clear sky, Haurwitz (1945) as evaluated by Reno, Hansen & Stein (2012,
  Sandia report SAND2012-2389): `GHI_cs = 1098·cos z·exp(−0.057/cos z)` W/m²,
  zero below the horizon. A zenith-only model: no altitude, no turbidity.
- Clouds: `GHI = kt·GHI_cs`. Each day has a type — clear, partly cloudy,
  overcast — from a Markov chain (a day repeats the day before with
  probability 0.6, and is otherwise drawn from the climate's shares; the
  three-state day classification follows the clearness-index classes of Liu &
  Jordan 1960). **Cloudiness** is one slider that moves the shares: 66/24/10 %
  at 20 % (Sunny), 36/36/28 % at 50 % (Mixed), 14/31/55 % at 80 % (Cloudy).
  Within a day `kt = base + swing·σ((z + bias)/width)` with `z` a weather
  field and σ the logistic function: nearly constant on a clear day, in and out of the sun with ramps of
  minutes on a partly cloudy one, low and slow under an overcast. `kt` is
  bounded: GHI is never negative and never above **1.1 × the clear sky** (a
  little cloud enhancement, as measured irradiance shows).
- Air temperature (`climate.js`, shared by every scenario that has one). A
  climate is the three numbers a table of normals gives — the annual mean, half
  the gap between the warmest and the coldest month, the mean daily range:
  `T = mean + swing·cos(2π(n − n_warm)/365) + (range/2)·a·cos(2π(hour − 14.5)/24)
  + weather + 0.5 K on a clear day (−0.5 K under an overcast)`. The warmest day
  is a month after the summer solstice; the day swings more when it is clear
  (a = 1.15, 1, 0.7), and a day takes over from the one before smoothly,
  around 04:00, so the temperature has no step at midnight. The weather is a field of three days of standard
  deviation `0.5 + 0.2·swing` K passed through `2·tanh(z/2)`, so it never moves
  the temperature by more than twice that: extremes stay plausible however
  long the dataset.
  **The cities carry their climate** — typical climatological normals,
  rounded; orders of magnitude, not a reference:

  | | mean | swing | daily range |
  | --- | --- | --- | --- |
  | Papeete | 26.5 °C | 1.5 K | 6 K |
  | Singapore | 27.5 | 1 | 6.5 |
  | Cape Town | 17 | 4.5 | 9 |
  | Buenos Aires | 18 | 7 | 9.5 |
  | Montréal | 7 | 15.5 | 9 |
  | Paris | 12 | 7.5 | 8 |
  | Stockholm | 7.5 | 10.5 | 7 |

  A latitude moved by hand has no city: its climate falls back on a rule —
  mean `27.5 − 0.0058·φ²` °C, swing halfway between a maritime curve
  `0.6 + 7g` and a continental one `1 + 19g` with `g = 1 − e^{−(φ/42)²}`, daily
  range 8 K — and the three numbers are sliders under More options. (The first
  version made the mean and the swing functions of the latitude alone: it gave
  Papeete 38 °C and Montréal a winter at −1 °C.)
- PV array (Evans 1981; Skoplaki & Palyvos 2009; cell temperature after Ross
  1976), **tilted towards the equator** — by default at the latitude, kept
  between 10° and 60°; one slider under More options. The plane-of-array
  irradiance comes from GHI by the standard simple transposition: the diffuse
  share from the clearness index `k_t = GHI/G_0h` (Erbs, Klein & Duffie 1982),
  then an isotropic sky (Liu & Jordan 1963):
  `G_poa = B_h·cos θ/cos z + D_h·(1 + cos β)/2 + GHI·ρ·(1 − cos β)/2`, ρ = 0.2,
  the beam not transposed below 3° of elevation. Then
  `T_cell = T_air + (NOCT − 20)/800·G_poa`,
  `P = P_peak·G_poa/1000·(1 + γ(T_cell − 25))·(1 − losses)`, clipped at the
  inverter's rating. Defaults: γ = −0.4 %/K, NOCT 45 °C, losses 14 %, inverter
  90 % of the installed power. `GHI` stays the horizontal signal. No tracking,
  no shading, no horizon; an isotropic sky slightly underrates a tilted plane
  under a clear sky (no circumsolar term).

**The wind** (`wind.js`).

- Speed: a weather field with memory at 2 min, 20 min, 3 h, 1 day and 4 days,
  mapped through its own distribution onto a Weibull:
  `v = c·(−ln(1 − Φ(z)))^{1/k}`. The histogram is Weibull(k, c) — the
  distribution wind speeds are fitted with (Justus et al. 1978; Seguro &
  Lambert 2000), k = 2 by default (Rayleigh) — and consecutive samples are
  correlated (the translation of a Gaussian process through a marginal, as in
  Brown, Katz & Murphy 1984). `c = mean/Γ(1 + 1/k)`, with a ±10 % daily cycle
  (windier in the afternoon) and a ±12 % seasonal one (windier in winter;
  More options chooses the hemisphere).
- Turbine: the textbook cubic power curve (Manwell, McGowan & Rogers, *Wind
  Energy Explained*, 2009; Carrillo et al. 2013): zero below the cut-in speed
  (3 m/s), `P_rated·(v³ − v_in³)/(v_r³ − v_in³)` up to the rated speed
  (12 m/s), `P_rated` up to the cut-out speed (25 m/s), zero above. `P_wind`
  is exactly that function of `wind`, so a 2D plot draws the curve and a curve
  fit recovers it.

**The home** (`home.js`). The load of a household, the sum of five parts
that are shares of the annual energy asked for:

- a base load (fridge, standby), constant;
- activity (lighting, screens): a smooth curve of the hour made of Gaussian
  bumps — a morning and an evening peak on working days, a later and flatter
  day at weekends (which carry 10 % more) — a little more in the dark season
  (±15 % at 45° of latitude and beyond), a little more or less from one day to
  the next;
- appliances: kettle (2 kW, 3 min), hob and oven (2 kW for 6 min, then 0.9 kW
  for 24 while the thermostat cycles), washing machine (2 kW for 12 min, then
  0.25 kW for an hour), dishwasher (1.8 kW for 15 min, then 0.15 kW for 45),
  water heater (2 kW, 30 min, in the night), iron (1 kW, 20 min) — events
  placed by a seeded point process: a Poisson number per day and appliance,
  each start drawn from the occupancy curve (or from the appliance's own
  hours). A big appliance runs once or twice a day at the most; the rates
  scale with the household's energy up to three times the reference
  household's, the expected energy of the capped counts is worked out exactly
  (`expectedEventEnergy`), and what the appliances cannot take is activity.
  By default the appliances are 25 % of the non-thermal energy, the base load
  35 %, the activity 40 %;
- a thermal part, with a preset: electric heating proportional to the degrees
  below a base temperature (16 °C), or air conditioning to the degrees above
  another (24 °C), through a smooth hinge — the degree-day model (Thom 1954;
  ASHRAE Fundamentals). Its gain is set from the degree-hours the site's
  climate is expected to give, so that it carries its share of the year (45 %
  by default); where the climate has too few (heating in Papeete), the share
  shrinks with them instead of becoming a huge power on a rare cool hour;
- with solar panels, `P_pv` from the solar-site model at the home's own site
  and `net = load − P_pv` (import positive, export negative).

The shapes are those of bottom-up residential load models (Richardson,
Thomson, Infield & Clifford 2010; Widén & Wäckelgård 2010), without their
measured occupancy statistics. **Each sample is the mean power over its
interval `[t, t + step)`**, computed from the continuous-time process: events
are integrated over the interval, and so is the smooth curve (the integral of
a Gaussian is Φ). A kettle is a 2 kW spike at one minute and a ripple at one
hour, and the energy of a day is the same at any step. (So the home at 1 h is
*not* every sixtieth sample of the home at 1 min: it is their mean.)

**The city or country** (`city.js`). The demand of many consumers:
`demand = P_ref · growth · [shape(hour, day) · season · (1 + noise) +
h·hinge(15 − T) + c·hinge(T − 22)]`. The shape of a day is smooth — a night
trough at 0.62 of the evening peak, a morning ramp, a plateau that dips after
lunch, an evening peak; a weekend day ramps up two hours later and is lower
(Saturday 0.93, Sunday 0.88), taking over from the day before around 03:00,
not in a step at midnight. The thermal terms are the degree-day terms of load
forecasting (Thom 1954; Hippert, Pedreira & Souza 2001; Hong & Fan 2016), per
kelvin as a share of P_ref: heating-driven 2.2 % and 0.3 %, cooling-driven
0.3 % and 2.8 %, both 1.6 % and 2.2 %, mild 0.4 % and 0.4 %. Growth is
`(1 + g)^years`; the noise is 1.5 % with memory over hours and days; public
holidays are optional and simple (1 January, 1 May, 25 December behave as
Sundays; off by default). P_ref is set so that the first year's peak is about
the peak asked for. The demand is sampled at the instant of each sample.

**One weather for a dataset.** The air temperature is one model
(`climate.js`), and a dataset has one: the scenarios are kept in a fixed
order — solar site, home, city, wind — and a scenario reads the temperature
the first of them left (and the home, the solar site's panels) instead of
making its own. Then it does not list `T_air` (or `P_pv`) again, and its site
controls and city presets leave the page, replaced by one line saying whose
weather it is. Alone, a home or a city has its own site: the temperature it
gives is the very one a solar site at the same place with the same seed would
give.

### What the models give, against real figures

`node scripts/test-generator-energy.mjs --report`, one year at 10 min, seed 7,
each city with its own preset, 1 kWp with the default losses, the array at its
default tilt. "Typical" is the order of magnitude of published long-term
figures (Global Solar Atlas / PVGIS class) as remembered, not looked up: given
so the gap is visible, not as a validation.

| City | Clear-sky year | GHI | Typical GHI | Tilt | PV yield | (horizontal) | Typical yield | T min / mean / max | Coldest / warmest month |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Papeete 17.5° S | 2561 kWh/m² | 1991 | about 1900–2000 | 18° | 1586 kWh/kWp | 1540 | about 1450–1550 | 20.6 / 26.8 / 33.6 °C | 25.5 / 28.5 °C |
| Singapore 1.5° N | 2683 | 1633 | about 1600–1650 | 10° | 1246 | 1265 | about 1200–1300 | 22.0 / 27.5 / 34.0 | 26.4 / 28.8 |
| Cape Town 34° S | 2236 | 1819 | about 1900–2000 | 34° | 1620 | 1465 | about 1600–1700 | 5.9 / 17.5 / 29.9 | 13.3 / 22.4 |
| Buenos Aires 34.5° S | 2223 | 1631 | about 1650–1750 | 35° | 1456 | 1312 | about 1400–1500 | 3.5 / 18.4 / 34.5 | 11.9 / 25.9 |
| Montréal 45.5° N | 1910 | 1380 | about 1300–1400 | 46° | 1258 | 1145 | about 1150–1250 | −17.2 / 7.7 / 33.8 | −6.9 / 23.4 |
| Paris 49° N | 1800 | 1224 | about 1150–1250 | 49° | 1100 | 1012 | about 1000–1150 | −2.1 / 12.3 / 27.8 | 5.2 / 20.1 |
| Stockholm 59.5° N | 1456 | 1012 | about 950–1000 | 60° | 931 | 851 | about 900–1000 | −9.6 / 7.9 / 26.6 | −2.0 / 18.7 |

The irradiation lands in the right band because each city's cloudiness was
chosen for it. With the array tilted the yields now sit inside the typical
bands at mid and high latitudes (8 to 11 % above a horizontal array from 34°
up); Papeete and Montréal come out at the top of theirs or a little above. The
temperatures are those of the cities' normals by construction; the extremes
are bounded, so a heat wave or a cold snap of the record books does not
happen (Paris never passes 28 °C here, Montréal stops near −20 °C), and one
month can be a degree or two off its normal, as months are. Papeete over five
years stays between 20 and 34 °C, 98 % of the time between 21 and 32 °C. The
mean clear-sky index is 0.86 / 0.71 / 0.52 for the Sunny / Mixed / Cloudy
climates.

Wind, five years at 1 h: a mean of 5.5, 7 and 9.5 m/s is recovered as 5.43,
6.91 and 9.38, the Weibull shape 2 as 1.93 (the daily and seasonal cycles of
the scale widen the distribution a little), and the capacity factor of the
default turbine is 0.16, 0.29 and 0.47 — the bands of an inland, a coastal and
an offshore site. The autocorrelation of the speed is 0.82 at one hour, 0.48
at one day and 0.05 at ten days, **the same measured at 1 min, 10 min or 1 h**.
A single year differs from the long-run mean by several per cent, as years do.

Home, one year (`node scripts/test-generator-loads.mjs --report`):

| Asked for | Preset, city | Year at 1 min, 10 min, 1 h | Peak at 1 min / 10 min / 1 h |
| --- | --- | --- | --- |
| 3 500 kWh | none, Paris | 3 517 kWh at each | 7.4 / 4.7 / 2.2 kW |
| 1 500 | none, Papeete | 1 508 | 4.2 / 3.6 / 1.4 |
| 9 000 | none, Montréal | 9 021 | 10.1 / 6.2 / 3.2 |
| 6 000 | heating, Paris | 6 155 | 8.0 / 4.7 / 2.3 |
| 12 000 | heating, Montréal | 12 284 | 10.9 / 7.0 / 3.8 |
| 5 000 | cooling, Singapore | 4 971 | 7.5 / 5.0 / 2.5 |
| 4 000 | cooling, Papeete | 3 953 | 6.1 / 4.7 / 2.2 |

The year is within 1 % of what was asked without a thermal part and within
3 % with one (the temperature of one year is not its expectation); the three
steps agree to the last digit without a thermal part. For the default
household the peak is about 18 times the mean at one minute and **4.7 to 5.8
times the mean at one hour** over twelve city-and-seed years (real households:
10 to 30 at one minute, 3 to 6 at one hour) — `test:generator-loads` keeps the
hourly ratio between 3 and 6. (The first version ran appliances at full power
for their whole duration and as often as a Poisson draw said: its hourly peak
was 9 to 13 times the mean.) With electric heating in Paris, January–February
take 2.8 times July–August and the daily load follows the daily temperature
with r = −0.97.

City, one year at 1 h, a peak of 1 000 MW asked for: the peak of the year
comes out between 950 and 1 070; the load factor (mean/peak) is 0.63 to 0.77
(real systems: about 0.55 to 0.80); Saturdays are 0.90 and Sundays 0.85 of a
working day; winter against summer is 1.36 for a heating-driven Paris, 1.73
for Montréal, 0.96 for a cooling-driven Buenos Aires, about 1 in the tropics.
A fit of demand against temperature on working days recovers the slopes:
−1.8 % and +2.1 % per kelvin for "both" in Montréal (1.6 and 2.2 asked),
−2.5 % for a heating-driven Paris (2.2), +2.5 % for a cooling-driven Buenos
Aires (2.8). **Growth**: with 1 % a year asked, the energies of five
successive years give 0.8 to 1.1 %; a straight line through five years of
hours gives 0.9 to 1.0 % for "mild" but 0.5 to 0.8 % for "heating-driven" —
a line through a seasonal series that starts and ends in its high season is
biased, which is itself something to teach.

The models alone take 2.0 s (home, with panels) and 0.7 s (city) for five
years of minutes.

### How a scenario is stored, and shown

- **The recipe** gains `scenarios: [{ id, values, seed, names }]`
  (`normalizeScenarioBlock`): the scenario's id, every value complete and in
  range, its seed, the names of its signals. That is all a view or a project
  stores; the values are computed again, to the same doubles.
- **The signals are data**, not formulas: `_buildGeneratedData` adds them to
  the dataset as variables like a file's columns, each with a description that
  carries its unit (`Global horizontal irradiance [W/m²]`), which is how every
  analysis reads a unit — the Integral of `P_pv` reads in kW·h. They are not
  derived variables, so they cannot be edited as formulas; **Edit in Create
  data** changes their scenario's controls.
- **A formula may use them.** A signal added under them (`cumsum(P_pv)/6`,
  `P_wind − P_pv`) reads them by name: `generateSignals` takes
  `scenarios` and signals `{ name, scenario: index, key }` beside the formulas,
  and computes a scenario once for all its signals.
- **On the page** a scenario's signals are read-only rows — name, unit,
  "generated by Solar site" — placed before the formula signals. Selecting any
  of them shows the scenario's block: city, climate and time-axis presets, its
  three (or two) controls, More options, the two plain statements. The trash
  on the first row removes the scenario with all its signals. Two scenarios
  can share a dataset. A scenario switches the axis to Calendar; opened on the
  page's untouched first signal, it replaces it and sets one year at 10 min.
- **The preview** is one small plot per signal (each has its own unit) on one
  time axis; Spectrum, All signals and Line/Stairs are left to the formula
  signals. A dataset made of scenarios only and longer than 16 000 points is
  previewed from one sample in k — the same weather, since it is a function of
  time — and says so ("The preview draws one sample in 4; the dataset keeps
  them all"); **Zoom on the start** computes the first three days at the true
  step. With a formula signal in the dataset the preview is computed whole, on
  the worker.
- **After Create** the scenario's two telling signals are drawn — GHI and
  P_pv, or wind and P_wind — the second on the right axis, since the units
  differ. The others are in the variables list. **A long calendar dataset
  opens on its first week** (longer than a month, sampled faster than daily —
  the signals family too): a year at 10 min drawn whole is a wall of ink. The
  data are all there; the app's transient status line says so once, and the
  fit-X button shows everything. Mechanism: a one-shot `_openingTimeSpanMs` on
  the empty panel, read when its chart is created (`plot-manager.js`); a
  restored view or a window shared with linked panels wins.
- **The power curve.** The app's 2D plot joins consecutive samples with a
  line; View ▸ Display ▸ Points shows `wind` against `P_wind` as the curve it
  is. The default is the app's and is not changed for a scenario; the Help
  says where the switch is.
- **Seeds.** A scenario has one seed for all its signals; New realization
  draws another. The random streams inside it are numbered, so the clouds, the
  day types and the temperature do not share a sequence.

### Performance

Measured in Chromium on this machine (`node scripts/bench-create-data.mjs
--energy`), from the press on Create to the plot:

| | Create | Longest task | Memory |
| --- | --- | --- | --- |
| Solar site, 1 year at 10 min (3 × 52 560) | 0.39 s | 225 ms | +6 MB |
| Solar site, 5 years at 1 min (3 × 2 628 000) | 1.7 s | 203 ms | +88 MB |
| Wind site, 5 years at 1 min (2 × 2 628 000) | 1.2 s | 203 ms | +67 MB |
| Phone (CPU ÷4), solar, 1 year at 10 min | 1.1 s | 0.86 s | +6 MB |
| Phone (CPU ÷4), wind, 5 years at 1 min | 2.1 s | 0.94 s | +67 MB |

The models alone take 0.7 s (solar) and 0.5 s (wind) for 2 628 000 points.
Above 100 000 values the dataset is computed on the compute worker
(`generate:signals`), with the busy line and its Cancel; the arrays are handed
over, not copied. Five years of minutes of a solar site is 7.9 M values: over
the desktop warning (4 M), under its limit (16 M), and refused on a phone
(6 M) — where the refusal now offers the way in: "5 years fit at a step of
2 min", with a button that applies it (`fittingStep` in
`src/generator/rhythm.js`: the shortest round period of the axis kind's units
at which the duration fits; on any layout, for any dataset past its limit).

A view saved with the first version of the solar site (PR #452) holds no tilt
and no climate: it loads with the latitude's rules, and its temperature and PV
power are those of the models above, not the ones it was saved with.

A signal cannot be called `E` or `PI`: the formula engine reads its constants
without regard to case (`src/expr/parse.js`), so the page keeps refusing a
name that differs from one only by case.

Known gaps: Reload and a restored view compute a scenario on the main thread
(about a second for five years of minutes); a generated dataset is held in
memory, never in memory-saving mode.

## The link that recreates a dataset

A teacher with many students wants one thing to hand out. **Copy link** — on
the Create data page beside Create, and on a generated dataset's row beside
the pencil (on a phone: in the file's page, and through the share sheet) —
gives an address that opens the app with that dataset made: the same numbers
on every device, since the recipe and its seeds are all it takes.

    https://www.unditas.com/#d2<length><check><payload>[s<seed>]

- **In the fragment**, which a browser never sends to a server: the static
  site needs nothing new, and nobody is told what a link holds.
- **Letters and digits, and nothing else after the `#`.** A link is sent
  through WhatsApp, Teams, Moodle, e-mail, and each does something to text
  that looks like markup or punctuation: `_…_` is italics and the underscores
  go, a `-`, `_` or `.` at the end is left out of the link, `&` comes back as
  `&amp;`, `=` as `%3D`, a long line is wrapped. Letters and digits are what
  none of them touches, so they are the whole alphabet, separators included
  (`src/generator/share-link.js`):

  | part | what it is |
  | --- | --- |
  | `d2` | the format and its version (`d3`… is a newer app's) |
  | `<length>` | 3 characters: how many characters the payload has |
  | `<check>` | 4 characters: a checksum (FNV-1a) of the length and the payload |
  | `<payload>` | the JSON of the recipe, UTF-8, in base 62 (0-9, A-Z, a-z; 8 bytes → 11 characters, 3 % longer than base64) |
  | `s<seed>` | optionally, the letter s and a student's seed in digits |

  The length says where the payload ends — the seed needs no separator a
  messenger could escape — and when a part is missing; the checksum, when
  something in the middle was changed.
- **Short.** The JSON has short keys and short forms: the axis is
  `[kind, start, duration, rate or 0, step or 0]`, a rhythm
  `[0 frequency | 1 period, value, unit]`, an amount `[value, unit]`, the
  formula signals `[name, formula, seed?]`, the page's controls
  `[name, card, values]`, the drawing `[name, 1 stairs + 2 points]`, the
  scenarios `[id, seed, values]`. Values are written in full, defaults
  included, so a link made today gives the same data after a default has
  changed. No compression library. Measured, the fragment alone:

  | dataset | version 1 | version 2 |
  | --- | --- | --- |
  | one sine, with its controls | 468 | 291 |
  | two signals (tones, and a formula on them) | 696 | 412 |
  | a solar site | 371 | 301 |
  | one noisy formula, a seed for each student | 302 | 195 |

- **A forgiving reader, where it is safe.** Since no other character can be
  part of a link, the reader drops every character that is not a letter or a
  digit before it reads — the spaces and line breaks of a wrapped link, the
  brackets, quotes or full stop of the sentence it was in — after undoing
  percent-escapes (twice at most) and `&amp;`. What it cannot repair it
  names: a link shorter than its length says, or whose checksum does not
  hold, **arrived incomplete** (`SHARE_ERRORS.damaged`: "a part of the
  address was cut off or changed on the way… ask for the link again, and
  copy or open it whole", and for version 2 how many of its characters
  arrived, of how many), which is not the same as a link that was never
  one. None of this weakens what follows: the recipe that comes out is
  checked field by field as before.
- **Version 1 is still read**: `#data=1.<base64url of the long-keyed
  JSON>[&seed=<n>]`, the format of the links already sent. Its reader got the
  same forgiveness as far as its alphabet allows (percent-escapes, `&amp;`,
  spaces inside, what surrounds or follows the link), and a payload that
  starts as one of ours and does not finish is "arrived incomplete". What it
  cannot survive is what version 2 was made for: an underscore or a dash
  taken out of the middle. A version-1 link of plain ASCII text has neither
  (`scripts/test-share-link.mjs` checks it over every card and preset), and
  most accented names have none either: they come from a few bytes only — a
  `?`, a `>`, a `~`, some CJK characters — where those fall in a group of
  three.
- **Too long is said, not cut.** Past 6 000 characters the page's controls are
  left out (the data are the same without them: the signals then open
  unlocked in Create data); if that is not enough the app says the dataset
  does not fit in a link and suggests a saved view.
- **Untrusted input.** `readShareLink` parses the JSON and checks every field
  for its type and range; an unknown field, a name that is not a name, a
  formula over 2 000 characters, more than 64 signals, an unknown scenario or
  scenario value, anything after the payload other than `s<seed>`: refused.
  The size limit of the device applies before anything is allocated
  (`src/generator/limits.js`). The formulas are then compiled by the same
  parser as formulas typed by hand — nothing is ever evaluated as code — and
  a formula the engine refuses refuses the link. A refusal is one sentence in
  a dialog (not a link of the app, arrived incomplete, made by a newer
  version, not valid, too large for this device); nothing is created, and the
  address is cleared.
- **Opening** goes through the functions Create uses (the worker above
  100 000 values), plots what Create plots, and leaves the link in the address
  bar: a reload gives the same dataset again.
- **A different seed for each student** (one checkbox beside Copy link). The
  link carries a marker; each opening draws a seed S and every seed of the
  recipe is mixed with it (`studentSeed`), so each student gets the same
  signals with their own noise and their own weather. The page shows S for
  twelve seconds, keeps it in what hovering the dataset's badge says, and
  rewrites the address to `…sS` (the letter s, then the seed) — so a reload
  keeps the student's data, and the teacher opens the class link with `sS`
  at its end to see exactly what that student has. (A link cut inside those
  digits is another seed, not an error: the seed on screen is what tells.) A student's own Copy link is a plain link to their copy.
- **Where it points.** Always the published site, from the desktop edition
  too: a link is something to send, and what it opens is the web app (the
  desktop edition registers no address of its own). Served from another host
  — a local build, a test — the link is that host's.
- **Not carried**: the name of the file is; the Data Tools' outputs, the
  panels, the analyses and the file's time-axis changes are not — that is
  what a saved view is for.

## Tests

| | |
| --- | --- |
| `npm run test:noise` | pinned values, statistics, the grammar, SQL bit for bit |
| `npm run test:lazy-noise` | lazy and in-memory parity through the app's derived-variable code |
| `npm run test:generator` | the axis kinds, the pair, every card and preset on the three kinds, `t`, the dataset, the view round trip, a version-1 view, the in-place update |
| `npm run test:formula-sql` | `floor`, `mod`, `exp` among the engine's functions |
| `npm run test:generator-breakpoints` | a shape's jumps fall on their samples: `floor()`, `mod()` and `step(a - b)` at a hair from a whole number and away from it, the compiled formula against their definition, every periodic card at commensurate pairs of frequency and sampling, the square's duty edge, steps and ramps starting on a sample, and nothing changed where the ratio is not whole |
| `npm run test:generator-energy` | the sun's geometry against closed forms, the clear sky, GHI's bounds, the climates, the temperatures, the PV yield per city, the Weibull fit, the step-independent memory, the power curve, whole = in parts = thinned, the scenarios as the page uses them (`--report` prints the tables above; run it with `TZ=Pacific/Tahiti` too) |
| `npm run test:share-link` | the link written and read back to the same doubles, the limits, some sixty hostile inputs each refused with its reason, nothing evaluated, a student's seed |
| `npm run e2e:create-data-share` | copy the link, open it in a fresh page with the same values, the row's link, two students with two seeds and the teacher's check, refusals, the phone's share sheet |
| `npm run test:generator-loads` | the home (the annual energy at three steps, the same energy every day, appliance events, working days and weekends, peaks, heating and cooling) and the city (load factor, weekends, seasons, the two slopes against temperature, growth, holidays), one weather for a dataset, reproducibility (`--report` prints the figures above; run it with `TZ=Pacific/Tahiti` too) |
| `npm run e2e:create-data` | the page on a desktop, two phones and a tablet, then the energy scenarios: presets, Create, units, the Temporal profile of GHI, the Integral in kW·h, the wind's histogram, the power curve, views, Edit, a long dataset with Cancel, the phone (`CREATE_DATA_TZ=Pacific/Tahiti` for another time zone) |
| `npm run bench:create-data` | the measurements above |
