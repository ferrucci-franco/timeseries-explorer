// Numbers as a formula writes them.

/** At most 6 significant digits, plain digits for the sizes people type. */
export function formulaNumber(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return '0';
    if (v === 0) return '0';
    const rounded = Number(v.toPrecision(6));
    const abs = Math.abs(rounded);
    if (abs >= 1e-4 && abs < 1e9) {
        let text = rounded.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
        if (text === '-0') text = '0';
        return text;
    }
    // Very small and very large: a mantissa and an exponent, as on paper.
    return rounded.toExponential().replace('e+', 'e');
}
