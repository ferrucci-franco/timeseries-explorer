// How long a generated signal may be.
//
// Measured in Chromium (docs/data-generator.md, "Limits"): a signal is 8 bytes
// a sample and the time axis another 8, and every plot of it keeps a copy while
// it draws. Past the soft limit the page says so and still creates; the hard
// limit is refused. The phone layout gets a lower pair: a phone browser tab is
// killed without a word well before a desktop one runs out.

export const GENERATED_LIMITS = {
    full: { warn: 3_000_000, max: 10_000_000 },
    compact: { warn: 1_000_000, max: 3_000_000 },
};

export function generatedLimits(compact = false) {
    return compact ? GENERATED_LIMITS.compact : GENERATED_LIMITS.full;
}

// At or under this many samples a signal is computed where it is asked for; a
// longer one goes to a worker, so the page keeps answering (CLAUDE.md, the
// 250 ms rule).
export const GENERATE_INLINE_SAMPLES = 100_000;
