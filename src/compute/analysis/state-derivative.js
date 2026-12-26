// The derivative of a state variable and the signals that may be it, as
// functions of plain data: what the state animation computes for an in-memory
// file, on the main thread or in the compute worker
// (src/workers/compute-worker.js, `analysis:stateDerivative` and
// `analysis:derivativeMatch`). One function each, so the two give the same bits.

import { derivativeMatchSums, numericalDerivative } from '../../utils/state-derivative.js';

const timeOf = (time, kind) => ({ values: time || null, kind: time ? kind : 'index' });

/** d(values)/dt along `time` (null: the samples are counted). */
export function stateDerivativeRows({ values, time = null, kind = 'numeric' }) {
    return numericalDerivative(values, timeOf(time, kind));
}

/**
 * For each state variable, the sums that say which candidate is its
 * derivative (utils/state-derivative.js, derivativeMatchSums).
 * @returns {Array<{ rows: number, sums: Array }>} one per state variable
 */
export function derivativeMatchRows({ states, candidates, time = null, kind = 'numeric' }) {
    const context = timeOf(time, kind);
    return (states || []).map(values => derivativeMatchSums(numericalDerivative(values, context), candidates || []));
}
