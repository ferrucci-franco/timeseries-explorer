// Errors a formula can have, in the user's language.
//
// The parser and the compiler throw an Error whose message is English — the
// AI assistant reads it, the tests match it, and a worker can pass it on as a
// string — and which also carries `formulaError: { key, params }`. A panel
// that shows the error to the user asks formulaErrorText() for it in the
// language of the interface (Codex re-audit: the help after an unexpected
// character was built in English only). An error from elsewhere reads as its
// message.

/**
 * @param {string} key a translations key, without the `formulaErr` prefix
 * @param {Record<string, string|number>} params substituted for {name} …
 * @param {string} english the message, in English
 */
export function formulaError(key, params, english) {
    const error = new Error(english);
    error.formulaError = { key, params: params || {} };
    return error;
}

/** The {key, params} of a formula error, or null: what a worker sends on. */
export function formulaErrorInfo(error) {
    const info = error?.formulaError;
    return info && typeof info.key === 'string' ? { key: info.key, params: { ...(info.params || {}) } } : null;
}

/**
 * The error as the interface says it.
 *
 * @param {Error|string|null} error
 * @param {{ t(key: string): string }} i18n
 * @param {{ key: string, params: object }|null} [info] when the error came
 *   through a worker as text, the info it was sent with
 */
export function formulaErrorText(error, i18n, info = null) {
    const english = typeof error === 'string' ? error : (error?.message || String(error ?? ''));
    const found = info || formulaErrorInfo(error);
    if (!found || !i18n?.t) return english;
    const fullKey = `formulaErr${found.key}`;
    let text = i18n.t(fullKey);
    if (!text || text === fullKey) return english;
    for (const [name, value] of Object.entries(found.params || {})) {
        if (name === 'hint') continue;
        text = text.replaceAll(`{${name}}`, String(value));
    }
    const hint = found.params?.hint;
    if (hint) {
        const hintText = i18n.t(`formulaErrHint${hint}`);
        if (hintText && hintText !== `formulaErrHint${hint}`) text += ` ${hintText}`;
    }
    return text;
}
