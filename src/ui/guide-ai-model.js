// The model of the app's AI chat, for the guide's demo of it: a script.
//
// The demo shows the app's own chat panel (src/app/methods/ai-chat-methods.js)
// and its own loop (src/ai/chat-loop.js), running the app's own commands. The
// one thing it cannot have is a model: that takes a key, a network and money,
// and answers something else every time. So this answers in its place, in the
// provider's format (Gemini's, the provider the demo picks), one step per
// request: a call to a command, or a text.
//
// A step is a function of what the commands answered so far, so a number the
// "model" says is the one the app measured, never one written here.
//
// Nothing leaves the frame: in demo mode the chat has no other way to send
// (_aiChatTransport), and a request past the last step is an error, which
// stops the demo.

/** The last answer of each command in the conversation, by the command's name. */
function answersIn(request) {
    const answers = {};
    for (const turn of request?.body?.contents || []) {
        for (const part of turn.parts || []) {
            const response = part.functionResponse;
            if (response) answers[response.name] = response.response?.output ?? response.response?.error ?? null;
        }
    }
    return answers;
}

/**
 * @param {object} d the demo: its waits, so that Pause stops the model too
 * @param {Array<(answers: object) => ({ call?: string, args?: object, text?: string, ms?: number })>} steps
 *   what the model answers, request by request; `ms` how long it thinks
 * @returns {(request: object, signal?: AbortSignal) => Promise<object>} the
 *   `send` of the chat's transport
 */
export function createScriptedModel(d, steps) {
    let at = 0;
    return async (request) => {
        const step = steps[at++];
        if (!step) throw new Error('guide: the scripted model has no more to say');
        let reply;
        try {
            reply = step(answersIn(request));
        } catch (error) {
            // (the chat would show it as the provider's error, and the demo
            // would go on to its next caption)
            d.modelError = error;
            throw error;
        }
        await d.wait(reply.ms ?? 900);
        const parts = reply.call
            ? [{ functionCall: { name: reply.call, args: reply.args || {} } }]
            : [{ text: reply.text }];
        // About four characters a token: what a request of this size counts.
        const tokens = value => Math.max(1, Math.round(JSON.stringify(value).length / 4));
        return {
            candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }],
            usageMetadata: { promptTokenCount: tokens(request.body), candidatesTokenCount: tokens(parts) },
        };
    };
}
