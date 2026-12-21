// Pure, dependency-free SQL builders + result parsers for lazy (DuckDB) OLS
// fitting of variable pairs (TODO 10 phase 3). Kept out of DuckDbSource (which
// imports the Vite-only WASM engine) so it is unit-testable in Node.
//
// Two passes, mirroring src/utils/regression.js so eager and lazy agree exactly:
//  • Pass 1 — one aggregate row per pair with the pairwise-finite count, means,
//    the central second moments (regr_sxx/syy/sxy), and min/max X. These feed
//    the linear fit directly (via linearFromMoments) and give the centre/scale
//    for the quadratic pass.
//  • Pass 2 — for quadratic pairs only, the sufficient statistics S0..S4,
//    T0..T2, YY in the centred/scaled coordinate u = (x−centerX)/scaleX, so the
//    normal equations stay well conditioned even for huge X (no raw Σx⁴).
//
// pairExprs entries are { i, vx, vy } where vx/vy are DOUBLE SQL value
// expressions with gain/sign/offset already applied by the caller.

export const isFin = (e) => `(${e} IS NOT NULL AND NOT isnan(${e}) AND NOT isinf(${e}))`;

// Build the paired-finite CTE columns shared by both passes: px_i / py_i are the
// value or NULL when either side of the row is non-finite (pairwise deletion).
//
// Exported because lazy correlation needs exactly this CTE. It used to carry a
// character-for-character copy, which meant pairwise-deletion semantics were
// defined twice: a fix to one lazy analytics path could silently miss the other,
// and lazy correlation and lazy regression would then disagree on the same data.
export function pairedCteSql(tableName, where, pairExprs) {
    const valsCols = pairExprs
        .map(p => `${p.vx} AS vx${p.i}, ${p.vy} AS vy${p.i}`)
        .join(',\n                           ');
    const pairedCols = pairExprs.map(p => {
        const both = `${isFin(`vx${p.i}`)} AND ${isFin(`vy${p.i}`)}`;
        return `CASE WHEN ${both} THEN vx${p.i} END AS px${p.i}, `
            + `CASE WHEN ${both} THEN vy${p.i} END AS py${p.i}`;
    }).join(',\n                           ');
    return `
                WITH vals AS (
                    SELECT ${valsCols}
                    FROM ${tableName}
                    WHERE ${where}
                ),
                paired AS (
                    SELECT ${pairedCols}
                    FROM vals
                )`;
}

// Pass 0: an origin per pair, the values of one pair of the range where both
// are finite. The moments of pass 1 are taken about it, as the eager kernel
// takes them about its first pair (src/utils/correlation.js): values with a
// small spread on a large base (X = 1.7e9 + Y·2⁻²²) are small and exact
// about a value of their own, and DuckDB's running means no longer drop
// their steps (Codex re-audit A2: R² 0.33 for an exact line). Any pair of
// the range will do; LIMIT 1 stops the read at the first one.
export function buildPairOriginSql(tableName, where, pairExprs) {
    const cols = pairExprs.map(p => (
        `(SELECT px${p.i} FROM paired WHERE px${p.i} IS NOT NULL LIMIT 1) AS ox${p.i}, `
        + `(SELECT py${p.i} FROM paired WHERE px${p.i} IS NOT NULL LIMIT 1) AS oy${p.i}`
    )).join(',\n                       ');
    return `${pairedCteSql(tableName, where, pairExprs)}
                SELECT ${cols};
            `;
}

// Parse pass 0 → [{ ox, oy }] per pair; 0 where the range has no pair (then
// the moments are about zero, as before, and the count is zero anyway).
export function parsePairOrigins(getScalar, count) {
    const num = (name) => { const v = getScalar(name); const n = v == null ? NaN : Number(v); return Number.isFinite(n) ? n : 0; };
    return Array.from({ length: count }, (_, i) => ({ ox: num(`ox${i}`), oy: num(`oy${i}`) }));
}

// Pass 1: means, central second moments, count and the X and Y spans per
// pair. With `origins` ([{ ox, oy }] per pair and `lit`, a DOUBLE literal),
// the moments are taken about each pair's origin and parseRegressionPass1
// adds it back to the means. The Y span tells a variance that underflowed
// from a Y that is constant (momentsInRange; Codex re-audit M3).
export function buildRegressionPass1Sql(tableName, where, pairExprs, origins = null, lit = String) {
    const about = (col, p, key) => (origins ? `(${col}${p.i} - ${lit(origins[p.i]?.[key] ?? 0)})` : `${col}${p.i}`);
    const aggCols = pairExprs.map(p => {
        const x = about('px', p, 'ox');
        const y = about('py', p, 'oy');
        return `regr_count(${y}, ${x})::BIGINT AS n${p.i}, `
            + `regr_avgx(${y}, ${x}) AS ax${p.i}, regr_avgy(${y}, ${x}) AS ay${p.i}, `
            + `regr_sxx(${y}, ${x}) AS sxx${p.i}, regr_syy(${y}, ${x}) AS syy${p.i}, `
            + `regr_sxy(${y}, ${x}) AS sxy${p.i}, `
            + `min(px${p.i}) AS mnx${p.i}, max(px${p.i}) AS mxx${p.i}, `
            + `min(py${p.i}) AS mny${p.i}, max(py${p.i}) AS mxy${p.i}`;
    }).join(',\n                       ');
    return `${pairedCteSql(tableName, where, pairExprs)}
                SELECT COUNT(*)::BIGINT AS n_scope,
                       ${aggCols}
                FROM paired;
            `;
}

// Parse pass 1 → per-pair moments { n, nExcluded, meanX, meanY, m2x, m2y,
// cMoment, minX, maxX } plus centerX/scaleX for the quadratic pass.
export function parseRegressionPass1(getScalar, count, origins = null) {
    const num = (name) => { const v = getScalar(name); return v == null ? NaN : Number(v); };
    const rawScope = num('n_scope');
    const nScope = Number.isFinite(rawScope) ? rawScope : 0;
    const out = [];
    for (let i = 0; i < count; i++) {
        const rawN = num(`n${i}`);
        const n = Number.isFinite(rawN) ? rawN : 0;
        const m2x = num(`sxx${i}`);
        const centerX = num(`ax${i}`) + (origins?.[i]?.ox ?? 0);
        // Sample stddev from the central second moment (matches the eager scale).
        const scaleX = n >= 2 && m2x > 0 ? Math.sqrt(m2x / (n - 1)) : NaN;
        out.push({
            nScope,
            moments: {
                n,
                nExcluded: Math.max(0, nScope - n),
                meanX: centerX,
                meanY: num(`ay${i}`) + (origins?.[i]?.oy ?? 0),
                m2x,
                m2y: num(`syy${i}`),
                cMoment: num(`sxy${i}`),
                minX: num(`mnx${i}`),
                maxX: num(`mxx${i}`),
                minY: num(`mny${i}`),
                maxY: num(`mxy${i}`),
                ...(origins ? {
                    originX: origins[i]?.ox ?? 0,
                    originY: origins[i]?.oy ?? 0,
                    meanXAbout: num(`ax${i}`),
                    meanYAbout: num(`ay${i}`),
                } : {}),
            },
            centerX,
            scaleX,
        });
    }
    return out;
}

// Pass 2: centred/scaled sufficient statistics for quadratic pairs.
// quadExprs entries are { i, vx, vy, centerX, scaleX, lit } where lit(n) formats
// a numeric literal (so centre/scale are inlined as constants → u is O(1)).
export function buildRegressionPass2Sql(tableName, where, quadExprs, lit) {
    const uOf = (p) => `((px${p.i} - ${lit(p.centerX)}) / ${lit(p.scaleX)})`;
    const aggCols = quadExprs.map(p => {
        const u = uOf(p);
        return `sum(${u}) AS s1_${p.i}, sum(${u}*${u}) AS s2_${p.i}, `
            + `sum(${u}*${u}*${u}) AS s3_${p.i}, sum(${u}*${u}*${u}*${u}) AS s4_${p.i}, `
            + `count(px${p.i})::BIGINT AS s0_${p.i}, `
            + `sum(py${p.i}) AS t0_${p.i}, sum(${u}*py${p.i}) AS t1_${p.i}, `
            + `sum(${u}*${u}*py${p.i}) AS t2_${p.i}, sum(py${p.i}*py${p.i}) AS yy_${p.i}`;
    }).join(',\n                       ');
    return `${pairedCteSql(tableName, where, quadExprs)}
                SELECT ${aggCols}
                FROM paired;
            `;
}

// Parse pass 2 → { S0..S4, T0..T2, YY } per quadratic pair (keyed by its i).
export function parseRegressionPass2(getScalar, quadExprs) {
    const num = (name) => { const v = getScalar(name); return v == null ? NaN : Number(v); };
    const map = new Map();
    for (const p of quadExprs) {
        map.set(p.i, {
            S0: num(`s0_${p.i}`), S1: num(`s1_${p.i}`), S2: num(`s2_${p.i}`),
            S3: num(`s3_${p.i}`), S4: num(`s4_${p.i}`),
            T0: num(`t0_${p.i}`), T1: num(`t1_${p.i}`), T2: num(`t2_${p.i}`),
            YY: num(`yy_${p.i}`),
        });
    }
    return map;
}
