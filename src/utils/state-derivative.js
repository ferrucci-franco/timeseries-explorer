// The derivative of a state variable, for the arrow of dx/dt in the state
// animation (src/plots/methods/state-derivative-methods.js).
//
// A file made by Modelica names it (`der(x)`). Any other file does not, so the
// animation finds it: among the file's signals, the one whose values ARE the
// derivative of the state variable — compared, row by row, with the numerical
// derivative of the variable (the Data tools' centered derivative, the same
// kernel). When no signal is, the numerical derivative itself is drawn.
//
// Everything here is a function of plain data. A file in memory runs it on its
// arrays (on the page or on the compute worker, the same function); a file in
// memory-saving mode accumulates the same three sums in SQL over every row
// (DuckDbSource.getDerivativeMatchSums) and ends in the same derivativeMatch.

import { computeDerivative } from '../compute/kernels/derivative.js';

// A signal is the derivative when the root of the mean square of its
// difference with the numerical derivative is at most this part of the
// derivative's own. Wide enough for the error of a centered difference on a
// simulation's step and for a jump or two; far below any other signal.
export const DERIVATIVE_MATCH_TOLERANCE = 0.05;
// …on at least this part of the rows where the derivative exists (a signal
// with values on a tenth of the rows is not it), and on three of them.
export const DERIVATIVE_MATCH_COVERAGE = 0.9;
export const DERIVATIVE_MATCH_MIN_ROWS = 3;

/**
 * The time axis the derivative is taken along, as the Data tools read it
 * (ViewerApp._getDataToolTimeContext is this function).
 * `expectedLength`: the number of samples of the signal; a time axis of
 * another length is not its axis, and the samples are then counted.
 */
export function derivativeTimeContext(data, expectedLength) {
    const timeName = data?.metadata?.timeName;
    const timeVariable = (timeName && data?.variables?.[timeName])
        || Object.values(data?.variables || {}).find(v => v.kind === 'abscissa')
        || null;
    const values = timeVariable?.data && timeVariable.data.length === expectedLength
        ? timeVariable.data
        : null;
    const metaKind = data?.metadata?.timeKind || timeVariable?.timeKind || '';
    const kind = metaKind === 'datetime'
        ? 'datetime'
        : (metaKind === 'index' || timeVariable?.timeStepMode === 'index' ? 'index' : 'numeric');
    return { values, kind };
}

/** d(values)/dt, one value per sample (NaN where it has none). */
export function numericalDerivative(values, time = null) {
    return computeDerivative(values, time, { method: 'centered' }).values;
}

/**
 * What says whether each candidate is the derivative: over the rows where the
 * derivative `d` and the candidate `c` are both finite, their number and the
 * sums of d² and (c − d)².
 * @returns {{ rows: number, sums: Array<{ n: number, sumD2: number, sumE2: number }> }}
 *   `rows`: the rows where the derivative exists.
 */
export function derivativeMatchSums(derivative, candidates) {
    const n = derivative?.length || 0;
    let rows = 0;
    for (let i = 0; i < n; i++) if (Number.isFinite(derivative[i])) rows++;
    const sums = (candidates || []).map((candidate) => {
        const length = Math.min(n, candidate?.length || 0);
        let count = 0;
        let sumD2 = 0;
        let sumE2 = 0;
        for (let i = 0; i < length; i++) {
            const d = derivative[i];
            const c = candidate[i];
            if (!Number.isFinite(d) || !Number.isFinite(c)) continue;
            const e = c - d;
            count++;
            sumD2 += d * d;
            sumE2 += e * e;
        }
        return { n: count, sumD2, sumE2 };
    });
    return { rows, sums };
}

/**
 * How far a candidate is from the derivative: the relative RMS difference, or
 * null when it cannot be the derivative (too few rows in common, a derivative
 * that is zero everywhere, sums out of the double's range).
 */
export function derivativeMatchError(sum, rows) {
    if (!sum || !(sum.n >= DERIVATIVE_MATCH_MIN_ROWS)) return null;
    if (!(sum.n >= DERIVATIVE_MATCH_COVERAGE * rows)) return null;
    if (!(sum.sumD2 > 0) || !Number.isFinite(sum.sumD2) || !Number.isFinite(sum.sumE2)) return null;
    return Math.sqrt(sum.sumE2 / sum.sumD2);
}

/**
 * The candidate that is the derivative, or null: the closest of those within
 * the tolerance (the first of them, in the order given, when two are as close).
 * @param {string[]} names the candidates' names, in the order of `sums`
 * @returns {{ name: string, error: number } | null}
 */
export function derivativeMatch(names, sums, rows) {
    let best = null;
    (names || []).forEach((name, index) => {
        const error = derivativeMatchError(sums?.[index], rows);
        if (error === null || error > DERIVATIVE_MATCH_TOLERANCE) return;
        if (!best || error < best.error) best = { name, error };
    });
    return best;
}

/**
 * The signals of a file that may be the derivative of `stateName`: every
 * signal of numbers with one value per sample, the variable itself and the
 * time axis left out.
 */
export function derivativeCandidates(data, stateName) {
    const state = data?.variables?.[stateName];
    const length = state?.data?.length || 0;
    const names = [];
    for (const [name, variable] of Object.entries(data?.variables || {})) {
        if (name === stateName || !variable) continue;
        if (variable.kind === 'abscissa' || variable.kind === 'parameter') continue;
        if (variable.dataType === 'string' || variable.plottable === false) continue;
        if ((variable.data?.length || 0) !== length) continue;
        names.push(name);
    }
    return names;
}

// Where the derivative of each state variable comes from.
//   der       the file names it (Modelica's der(x))
//   match     a signal of the file is it (found by derivativeMatch)
//   calc      no signal is: the numerical derivative
//   signal    the signal the user chose
//   computed  the numerical derivative, chosen by the user
//   none      no derivative, chosen by the user (the arrow is not drawn)
export const DERIVATIVE_SOURCES = ['der', 'match', 'calc', 'signal', 'computed', 'none'];
export const isComputedSource = source => source === 'calc' || source === 'computed';
export const isAutomaticSource = source => source === 'der' || source === 'match' || source === 'calc';

/**
 * The derivative of each state variable, from what the user chose and what
 * the file holds.
 * @param {object} input
 * @param {string[]} input.x the state variables
 * @param {object} [input.choices] by state variable: { source: 'signal', name } |
 *   { source: 'computed' } | { source: 'none' }
 * @param {(name: string) => boolean} input.has whether the file has the signal
 * @param {(name: string) => string|null} input.named the derivative the file names
 * @param {(name: string) => string|null|undefined} input.matched the signal found
 *   to be the derivative (null: none is; undefined: not looked for yet)
 * @returns {{ dx: Array<string|null>, sources: string[], unknown: string[] }}
 *   `unknown`: the state variables whose derivative is still to be looked for.
 */
export function resolveStateDerivatives({ x = [], choices = {}, has, named, matched }) {
    const dx = [];
    const sources = [];
    const unknown = [];
    for (const name of x) {
        const choice = choices?.[name];
        if (choice?.source === 'signal' && choice.name && has(choice.name)) {
            dx.push(choice.name);
            sources.push('signal');
            continue;
        }
        if (choice?.source === 'computed' || choice?.source === 'none') {
            dx.push(null);
            sources.push(choice.source);
            continue;
        }
        const inFile = named(name);
        if (inFile) {
            dx.push(inFile);
            sources.push('der');
            continue;
        }
        const found = matched(name);
        if (found && has(found)) {
            dx.push(found);
            sources.push('match');
            continue;
        }
        if (found === undefined) unknown.push(name);
        dx.push(null);
        sources.push('calc');
    }
    return { dx, sources, unknown };
}
