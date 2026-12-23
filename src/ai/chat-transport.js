/**
 * How the Assistant panel's requests reach a provider (docs/ai-control-design.md, 9.2):
 *
 * - web: straight from the page, with the key the user typed (kept in memory,
 *   or in this browser if they asked);
 * - desktop: through the main process, which holds the key and adds it
 *   (electron/main.cjs, "the chat panel's requests"); the page never has it.
 *
 * A local model server (provider `local`) is reached at the user's address on
 * this computer (`getBase`), with no key: from the page on the web, through the
 * main process on the desktop.
 *
 * Either way `send(request, signal, onProgress)` resolves to the provider's
 * JSON answer or throws: an AbortError when stopped, a ProviderError
 * otherwise. A streamed reply (the local server's) tells `onProgress` what has
 * come so far ({ text, thinking, calling }) while it comes.
 */

import { ProviderError, providerAdapter, readProviderResponse, sendProviderRequest } from './providers.js';

function abortError() {
    const error = new Error('The request was stopped.');
    error.name = 'AbortError';
    return error;
}

let requestSeq = 0;

export function createChatTransport({ providerId, desktopChat = null, getKey = () => '', getBase = () => '', fetchImpl = globalThis.fetch }) {
    async function send(request, signal, onProgress = null) {
        if (signal?.aborted) throw abortError();
        if (desktopChat) {
            const id = `chat-${Date.now()}-${++requestSeq}`;
            const onAbort = () => desktopChat.abort(id);
            signal?.addEventListener?.('abort', onAbort, { once: true });
            const stopListening = onProgress && desktopChat.onProgress
                ? desktopChat.onProgress((progress) => { if (progress?.id === id) onProgress(progress); })
                : null;
            let answer;
            try {
                answer = await desktopChat.request(id, providerId, request, getBase() || undefined);
            } finally {
                signal?.removeEventListener?.('abort', onAbort);
                stopListening?.();
            }
            if (signal?.aborted) throw abortError();
            if (!answer) throw new ProviderError('The app did not answer.', { code: 'no_answer' });
            if (answer.error) {
                if (answer.error.name === 'AbortError') throw abortError();
                throw new ProviderError(answer.error.message, { code: answer.error.code || 'network' });
            }
            return readProviderResponse(providerId, answer);
        }
        let answer;
        try {
            answer = await sendProviderRequest({ providerId, request, key: getKey(), base: getBase() || undefined, fetchImpl, signal, onProgress });
        } catch (error) {
            if (error?.name === 'AbortError' || signal?.aborted) throw abortError();
            if (error instanceof ProviderError) throw error;
            // A request the browser refused before it left (offline, CORS).
            throw new ProviderError(String(error?.message || error), { code: 'network' });
        }
        return readProviderResponse(providerId, answer);
    }

    /** The provider's chat models, by id, sorted. */
    async function listModels(signal) {
        const adapter = providerAdapter(providerId);
        const json = await send(adapter.models(), signal);
        return [...new Set(adapter.modelIds(json))].sort();
    }

    return { send, listModels };
}
