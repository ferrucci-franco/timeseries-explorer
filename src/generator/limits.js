// How large a generated dataset may be.
//
// What is counted is the dataset's values: points × signals. Measured in
// Chromium (docs/data-generator.md, "Limits"), a value is 8 bytes, the time
// axis another 8 bytes a point, and every plot of a signal keeps a copy while
// it draws. Past the soft limit the page says so and still creates; the hard
// limit is refused. The phone layout gets a lower pair: a phone browser tab is
// closed without a word well before a desktop one runs out.
//
//   desktop   warns above  4 000 000 values, refuses above 16 000 000
//   phone     warns above  1 000 000 values, refuses above  6 000 000
//
// Five years at one-minute steps is 2 628 000 points: one such signal is under
// the desktop warning, and five of them (13.1 M values, about 126 MB) are
// under the desktop limit; a phone takes two.

export const GENERATED_LIMITS = {
    full: { warn: 4_000_000, max: 16_000_000 },
    compact: { warn: 1_000_000, max: 6_000_000 },
};

export function generatedLimits(compact = false) {
    return compact ? GENERATED_LIMITS.compact : GENERATED_LIMITS.full;
}

/** The values a dataset holds: its points times its signals. */
export function datasetValues(points, signals) {
    return Math.max(0, points) * Math.max(1, signals);
}

// At or under this many values a dataset is computed where it is asked for; a
// larger one goes to a worker, so the page keeps answering (CLAUDE.md, the
// 250 ms rule).
export const GENERATE_INLINE_SAMPLES = 100_000;
