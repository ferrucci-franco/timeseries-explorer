/**
 * The AI providers the Assistant panel talks to with the user's own key
 * (stage 3 of docs/ai-control-design.md, section 9.2): one adapter per
 * provider, each turning the same conversation and the same command catalog
 * into that provider's request, and its answer back into text, tool calls and
 * token counts.
 *
 * Plain data in, plain data out: no DOM, no i18n, no network. The page sends
 * the requests (web), or the desktop main process does (it imports this file
 * too, to check each request and to add the key the page never sees).
 *
 * A conversation's history is kept in the provider's own format and only
 * ever appended to: what a model answered goes back to it unchanged (the
 * thinking and reasoning items included), which is what the providers ask.
 */

// The Claude API version sent with every request. No sampling parameters are
// sent, so nothing this version removed is used.
export const ANTHROPIC_VERSION = '2026-10-21';
// Claude models whose refused requests the API may re-run on another model
// (server-side fallbacks); the answer names the model that served it.
const ANTHROPIC_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const ANTHROPIC_FALLBACK_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'];

export const DEFAULT_MAX_TOKENS = 16000;

export const AI_PROVIDERS = [
    {
        id: 'anthropic',
        name: 'Anthropic (Claude)',
        base: 'https://api.anthropic.com',
        // The cheapest of each provider by default: enough to work the app,
        // and a simple request costs a cent or two (the user picks another).
        defaultModel: 'claude-haiku-5-5',
        keyPage: 'https://console.anthropic.com/settings/keys',
        authHeader: 'x-api-key',
    },
    {
        id: 'openai',
        name: 'OpenAI',
        base: 'https://api.openai.com',
        defaultModel: 'gpt-6-luna',
        keyPage: 'https://platform.openai.com/api-keys',
        authHeader: 'authorization',
    },
    {
        id: 'google',
        name: 'Google (Gemini)',
        base: 'https://generativelanguage.googleapis.com',
        // gemini-2.5-flash-lite is cheaper but no longer open to new keys
        // (404 "no longer available to new users", December 2026).
        defaultModel: 'gemini-3.5-flash-lite',
        keyPage: 'https://aistudio.google.com/apikey',
        // A key without billing costs nothing (the chat can say so instead of a price).
        freeTier: true,
        authHeader: 'x-goog-api-key',
    },
    // Services that speak OpenAI's Chat Completions format at their own host,
    // the key as a Bearer token: the same adapter as a local server's
    // (chatCompletions), without streaming. Their hosts are fixed here, as
    // the three above; only "Other" takes an address, and its key goes to
    // that address alone (customBase, and the key stores).
    {
        id: 'mistral',
        name: 'Mistral',
        base: 'https://api.mistral.ai',
        defaultModel: 'mistral-small-latest',
        keyPage: 'https://console.mistral.ai/api-keys',
        authHeader: 'authorization',
        compatible: true,
    },
    {
        id: 'openrouter',
        name: 'OpenRouter',
        base: 'https://openrouter.ai/api',
        // OpenRouter's own router: it picks a model for each request.
        defaultModel: 'openrouter/auto',
        keyPage: 'https://openrouter.ai/settings/keys',
        authHeader: 'authorization',
        compatible: true,
    },
    {
        id: 'groq',
        name: 'Groq',
        base: 'https://api.groq.com/openai',
        defaultModel: 'openai/gpt-oss-20b',
        keyPage: 'https://console.groq.com/keys',
        authHeader: 'authorization',
        compatible: true,
        // A free key without a card, within limits per minute and per day:
        // its tokens a minute are fewer than one request with every tool
        // (~30 000), so it starts with a few (the user picks all).
        fewTools: true,
        freeTier: true,
    },
    {
        id: 'deepseek',
        name: 'DeepSeek',
        base: 'https://api.deepseek.com',
        defaultModel: 'deepseek-flash',
        keyPage: 'https://platform.deepseek.com/api_keys',
        authHeader: 'authorization',
        compatible: true,
        // Its privacy policy: what it receives is stored in the People's
        // Republic of China. The panel says so.
        inChina: true,
    },
    {
        id: 'xai',
        name: 'xAI (Grok)',
        base: 'https://api.x.ai',
        defaultModel: 'grok-4.3',
        keyPage: 'https://console.x.ai',
        authHeader: 'authorization',
        compatible: true,
    },
    {
        // Any other service that speaks the same format, at the address the
        // user gives (customBase): Together, Fireworks, Cerebras, a company's
        // own gateway... The app knows neither its models nor its prices.
        id: 'custom',
        name: 'Other (OpenAI-compatible)',
        base: '',
        defaultModel: '',
        keyPage: '',
        authHeader: 'authorization',
        compatible: true,
        custom: true,
    },
    {
        // A model server on this computer (Ollama, llama.cpp's llama-server,
        // or another that speaks OpenAI's /v1/chat/completions): no key, no
        // cost, and nothing leaves the computer. Its address is the user's,
        // and only an address on this computer is accepted (localBase).
        id: 'local',
        name: 'Local model (Ollama, llama.cpp)',
        base: 'http://127.0.0.1:11434',
        defaultModel: '',
        keyPage: '',
        authHeader: '',
        local: true,
    },
];

/** Ollama's port; llama-server's is the one it prints when it starts. */
export const LOCAL_DEFAULT_BASE = 'http://127.0.0.1:11434';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * A local model server's address as `http://host:port`, or null when it is
 * not one on this computer (only 127.0.0.1, localhost and [::1]). A trailing
 * slash or `/v1` is dropped: the adapters add the paths.
 */
export function localBase(text) {
    let url;
    try { url = new URL(String(text || '').trim()); } catch (_) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (!/^\/?(v1\/?)?$/.test(url.pathname)) return null;
    return `${url.protocol}//${url.host}`;
}

/**
 * The address of an OpenAI-compatible service the user names ("Other"), as
 * `https://host[/path]` without the `/v1` the adapter adds, or null when it is
 * not one: https only, no user, password, query or fragment. A pasted
 * `/v1/chat/completions` or `/v1` is dropped.
 */
export function customBase(text) {
    let url;
    try { url = new URL(String(text || '').trim()); } catch (_) { return null; }
    if (url.protocol !== 'https:' || !url.hostname) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    const path = url.pathname.replace(/\/+$/, '').replace(/\/v1(\/chat\/completions|\/models)?$/, '');
    if (!/^(\/[A-Za-z0-9._~-]+)*$/.test(path)) return null;
    return `https://${url.host.toLowerCase()}${path}`;
}

/**
 * The tools a small model is offered by default: it chooses badly among all
 * of them. With these it can see what is open, plot, run an analysis, read
 * its result and run Python.
 */
export const FEW_TOOLS = ['get_state', 'add_signal', 'set_analysis', 'get_analysis_result', 'run_python'];

export function aiProviderById(id) {
    return AI_PROVIDERS.find(provider => provider.id === id) || null;
}

// ─── Prices ─────────────────────────────────────────────────────────────────
//
// US dollars per million tokens, from the provider's published price list on
// PRICES_AS_OF. Only Anthropic's are built in; for another provider the user
// types the prices of the model they use, or the panel shows tokens only.
// Where the list gives no cache prices, a cache read is a tenth of an input
// token and a cache write 1.25 input tokens (the usual rates): an estimate.

export const PRICES_AS_OF = '2026-11-03';
// The other providers' prices were checked later.
const PRICES_CHECKED = { openai: '2026-12-20', google: '2026-12-20', mistral: '2026-12-20', groq: '2026-12-20', deepseek: '2026-12-20', xai: '2026-12-20' };

/** The date of a provider's built-in prices. */
export function pricesAsOf(providerId) {
    return PRICES_CHECKED[providerId] || PRICES_AS_OF;
}

const claude = (input, output, cacheRead = input / 10) => ({ input, output, cacheRead, cacheWrite: input * 1.25 });
const plain = (input, output) => ({ input, output, cacheRead: input, cacheWrite: input });

export const MODEL_PRICES = {
    anthropic: {
        'claude-fable-5-2': claude(8, 40, 0.2),
        'claude-fable-5-1': claude(10, 50),
        'claude-fable-5': claude(10, 50),
        'claude-opus-5-5': claude(4, 20, 0.2),
        'claude-opus-5': claude(5, 25),
        'claude-opus-4-8': claude(5, 25),
        'claude-opus-4-7': claude(5, 25),
        'claude-opus-4-6': claude(5, 25),
        'claude-sonnet-5-5': claude(2, 10, 0.1),
        'claude-sonnet-5': claude(2, 10),
        'claude-sonnet-4-6': claude(3, 15),
        // Above 100 000 prompt tokens a request costs more.
        'claude-haiku-5-5': { ...claude(0.1, 0.5), longPrompt: { above: 100000, input: 0.5, output: 2.5 } },
        'claude-haiku-4-5': claude(1, 5),
    },
    // The cheapest models of OpenAI and Google, the panel's defaults there
    // (no charge to write the cache). Checked on 2026-12-20 in LiteLLM's
    // price table, which cites the providers' own pages.
    openai: {
        'gpt-6-luna': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.1 },
    },
    google: {
        'gemini-2.5-flash-lite': { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.1 },
        'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3 },
    },
    // The suggested models of the OpenAI-compatible services, from the same
    // table on 2026-12-20 (it gives no cache prices: a cached token is
    // counted as an input token). OpenRouter's router has no fixed price.
    mistral: {
        'mistral-small-latest': plain(0.15, 0.6),
        'mistral-large-latest': plain(0.7, 2.1),
    },
    groq: {
        'openai/gpt-oss-20b': plain(0.17, 0.36),
        'openai/gpt-oss-120b': plain(0.33, 0.71),
    },
    deepseek: {
        'deepseek-flash': plain(0.3, 1.2),
    },
    xai: {
        'grok-4.3': plain(1.25, 2.5),
        'grok-4.7': plain(2, 6),
    },
};

// The models the panel offers before it has asked the provider for its list.
export const SUGGESTED_MODELS = {
    anthropic: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'],
    openai: ['gpt-6-luna'],
    google: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'],
    mistral: ['mistral-small-latest', 'mistral-large-latest'],
    openrouter: ['openrouter/auto'],
    groq: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'],
    deepseek: ['deepseek-flash'],
    xai: ['grok-4.3', 'grok-4.7'],
    custom: [],
    local: [],
};

/**
 * Where the user's own prices of a provider's models are kept in the
 * settings: under the provider, or for "Other" under the provider and its
 * address, since two services can name the same model and charge differently.
 */
export function priceScope(providerId, base = '') {
    if (!aiProviderById(providerId)?.custom) return providerId;
    const address = customBase(base);
    return address ? `${providerId} ${address}` : null;
}

/**
 * The price of a model: the user's own for it, else the built-in one for its
 * id, or for the id a dated one adds its date to (claude-haiku-4-5-20251001).
 */
export function modelPrices(providerId, model, custom = null, base = '') {
    if (aiProviderById(providerId)?.local) return null; // nothing to pay
    const scope = priceScope(providerId, base);
    const own = scope ? custom?.[scope]?.[model] : null;
    if (own && Number.isFinite(own.input) && Number.isFinite(own.output)) {
        return { input: own.input, output: own.output, cacheRead: Number.isFinite(own.cacheRead) ? own.cacheRead : own.input, cacheWrite: own.input };
    }
    const table = MODEL_PRICES[providerId] || {};
    if (table[model]) return table[model];
    const dated = /^(.+)-\d{8}$/.exec(String(model));
    return (dated && table[dated[1]]) || null;
}

export function emptyUsage() {
    return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

/**
 * A reply's usage marked as not reported when the service left out its
 * counts (`json.usage` absent, or without the input or the output count):
 * its zeros are not a measure, and no cost is estimated from them.
 */
function counted(usage, reported) {
    return reported ? usage : { ...usage, unreported: true };
}

const isCount = (value) => Number.isFinite(value);

export function addUsage(total, usage) {
    for (const key of Object.keys(total)) total[key] += usage?.[key] || 0;
    return total;
}

/**
 * Estimated cost in US dollars of one request's usage; null when the price is
 * unknown or the service did not report the usage. `base` is the address of
 * "Other", whose own prices are kept for that address alone.
 */
export function estimateCost(providerId, model, usage, custom = null, base = '') {
    if (!usage || usage.unreported) return null;
    const prices = modelPrices(providerId, model, custom, base);
    if (!prices) return null;
    let { input, output } = prices;
    const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
    if (prices.longPrompt && prompt > prices.longPrompt.above) {
        ({ input, output } = prices.longPrompt);
    }
    return (usage.input * input + usage.cacheRead * prices.cacheRead
        + usage.cacheWrite * prices.cacheWrite + usage.output * output) / 1e6;
}

// ─── How hard the model thinks ──────────────────────────────────────────────
//
// Low by default: working the app needs little reasoning, and reasoning is
// paid as output. Sent only to models known to take it (another refuses the
// request); "medium" leaves a model's own default where it has no such level.

export const EFFORTS = ['low', 'medium', 'high'];
export const DEFAULT_EFFORT = 'low';

const ANTHROPIC_EFFORT_MODELS = /^claude-(fable|mythos|opus-(4-[5-9]|5)|sonnet-(4-[6-9]|5)|haiku-5)/;
const OPENAI_EFFORT_MODELS = /^(gpt-5|gpt-6|o\d)/;
const GEMINI_LEVEL_MODELS = /^gemini-[3-9]/;

/** What a request adds to its body for an effort, by provider and model ({} when nothing). */
export function effortParams(providerId, model, effort) {
    if (!EFFORTS.includes(effort)) return {};
    const id = String(model || '');
    if (providerId === 'anthropic' && ANTHROPIC_EFFORT_MODELS.test(id)) return { output_config: { effort } };
    if (providerId === 'openai' && OPENAI_EFFORT_MODELS.test(id) && !/-chat/.test(id)) return { reasoning: { effort } };
    if (providerId === 'google' && GEMINI_LEVEL_MODELS.test(id) && effort !== 'medium') return { thinkingConfig: { thinkingLevel: effort } };
    return {};
}

// ─── Tools ──────────────────────────────────────────────────────────────────

/** A schema with every `$ref` replaced by what it names, and no `$schema`/`$defs`. */
export function inlineSchema(schema) {
    const defs = schema?.$defs || {};
    const walk = (node, depth) => {
        if (Array.isArray(node)) return node.map(item => walk(item, depth));
        if (!node || typeof node !== 'object') return node;
        if (typeof node.$ref === 'string') {
            const name = node.$ref.replace('#/$defs/', '');
            if (!defs[name] || depth > 20) throw new Error(`Cannot inline ${node.$ref}`);
            const { $ref, ...rest } = node;
            return walk({ ...defs[name], ...rest }, depth + 1);
        }
        const out = {};
        for (const [key, value] of Object.entries(node)) {
            if (key === '$schema' || key === '$defs') continue;
            out[key] = key === 'properties'
                ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child, depth)]))
                : walk(value, depth);
        }
        return out;
    };
    return walk(schema, 0);
}

// What Gemini's function declarations read of a JSON Schema. Everything else
// is left out (the app checks every call against the whole schema anyway).
const GEMINI_KEYS = new Set(['type', 'format', 'title', 'description', 'enum', 'items', 'prefixItems',
    'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'properties', 'additionalProperties', 'required',
    'minLength', 'maxLength', 'pattern']);

/** An inlined schema in the subset Gemini reads: `const` as a one-value enum, `oneOf` as `anyOf`, enums of text. */
export function geminiSchema(schema) {
    const walk = (node) => {
        if (Array.isArray(node)) return node.map(walk);
        if (!node || typeof node !== 'object') return node;
        const source = { ...node };
        if ('const' in source) {
            source.enum = [source.const];
            delete source.const;
        }
        if (source.oneOf) {
            source.anyOf = source.oneOf;
            delete source.oneOf;
        }
        if (Array.isArray(source.enum) && source.enum.some(value => typeof value !== 'string')) {
            const allowed = `Allowed: ${source.enum.map(value => JSON.stringify(value)).join(', ')}.`;
            source.description = source.description ? `${source.description} ${allowed}` : allowed;
            if (!source.type) {
                const kinds = [...new Set(source.enum.map(value => (Number.isInteger(value) ? 'integer' : typeof value)))];
                if (kinds.length === 1) source.type = kinds[0];
            }
            delete source.enum;
        }
        const out = {};
        for (const [key, value] of Object.entries(source)) {
            if (!GEMINI_KEYS.has(key)) continue;
            if (key === 'properties') out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child)]));
            else if (key === 'additionalProperties' && typeof value === 'object') out[key] = walk(value);
            else out[key] = (key === 'items' || key === 'anyOf' || key === 'prefixItems') ? walk(value) : value;
        }
        return out;
    };
    return walk(schema);
}

/** The catalog's tools (`toolList()`), each with a schema every provider reads. */
export function chatTools(toolList) {
    return toolList.map(tool => ({
        name: tool.name,
        description: tool.description,
        schema: inlineSchema(tool.inputSchema),
    }));
}

// What a small local model reads of a schema: the shape (types, names, enums,
// required) and the top level's descriptions, shortened. Bounds, defaults
// and the deeper descriptions are left out: the app checks every call against
// the whole schema anyway, and its error says what was wrong.
const COMPACT_KEYS = new Set(['type', 'enum', 'const', 'properties', 'required', 'items', 'oneOf', 'anyOf', 'description']);

/** A text cut at the end of a sentence within `max` characters (or at `max`). */
export function shortText(text, max) {
    if (typeof text !== 'string' || text.length <= max) return text;
    const cut = text.lastIndexOf('. ', max - 1);
    return cut > max / 3 ? text.slice(0, cut + 1) : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** An inlined schema in the compact form above. */
export function compactSchema(schema) {
    const walk = (node, depth) => {
        if (Array.isArray(node)) return node.map(item => walk(item, depth));
        if (!node || typeof node !== 'object') return node;
        const out = {};
        for (const [key, value] of Object.entries(node)) {
            if (!COMPACT_KEYS.has(key)) continue;
            if (key === 'description') {
                if (depth <= 1 && typeof value === 'string') out[key] = shortText(value, 140);
            } else if (key === 'properties') {
                out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child, depth + 1)]));
            } else {
                out[key] = walk(value, depth + (key === 'items' ? 1 : 0));
            }
        }
        return out;
    };
    return walk(schema, 0);
}

/**
 * The tools as a small local model reads them (the "few" set): each one's
 * short description (`briefs`, else its own cut short) and compact schema.
 */
export function compactTools(tools, briefs = {}) {
    return tools.map(tool => ({
        name: tool.name,
        description: briefs[tool.name] || shortText(tool.description, 400),
        schema: compactSchema(tool.schema),
    }));
}

// ─── What a command answered, as a tool result ──────────────────────────────

/** A call's result for the model: its answer as JSON text, its pictures apart. */
export function toolResult(call, answer) {
    const { images = [], ...rest } = answer || {};
    return {
        id: call.id,
        name: call.name,
        nativeId: call.nativeId,
        isError: answer?.ok === false,
        answer: rest,
        text: JSON.stringify(rest),
        images: images.filter(image => image?.data && image?.mimeType),
    };
}

function parseArgs(text) {
    if (text && typeof text === 'object') return text;
    try {
        const value = JSON.parse(text || '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value : { __invalidArguments: String(text) };
    } catch (_) {
        return { __invalidArguments: String(text) };
    }
}

// ─── Adapters ───────────────────────────────────────────────────────────────
//
// request(): { method, path, headers, body } (no key: the transport adds it)
// parse(json): { text, calls: [{ id, name, args }], usage, stop, model, raw }
//   stop: 'end' | 'tools' | 'length' | 'refusal'
// appendUser / appendAssistant / appendResults: add to the history in place.
// models(): the request that lists the models; modelIds(json): their ids.

const anthropic = {
    request({ model, system, tools, history, maxTokens = DEFAULT_MAX_TOKENS, effort }) {
        const fallback = ANTHROPIC_FALLBACK_MODELS.includes(model);
        const headers = {
            'content-type': 'application/json',
            'anthropic-version': ANTHROPIC_VERSION,
            // Asked by Anthropic of a call made from a web page with the
            // user's own key (the web app); harmless from the desktop.
            'anthropic-dangerous-direct-browser-access': 'true',
        };
        if (fallback) headers['anthropic-beta'] = ANTHROPIC_FALLBACK_BETA;
        return {
            method: 'POST',
            path: '/v1/messages',
            headers,
            body: {
                model,
                max_tokens: maxTokens,
                system: [{ type: 'text', text: system }],
                tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.schema })),
                messages: history,
                // The tools, the instructions and the conversation so far are
                // read from the cache on the next request.
                cache_control: { type: 'ephemeral' },
                ...(fallback ? { fallbacks: 'default' } : {}),
                ...effortParams('anthropic', model, effort),
            },
        };
    },
    parse(json) {
        const content = Array.isArray(json?.content) ? json.content : [];
        const usage = json?.usage || {};
        const stops = { tool_use: 'tools', max_tokens: 'length', refusal: 'refusal' };
        const calls = content.filter(block => block.type === 'tool_use')
            .map(block => ({ id: block.id, nativeId: block.id, name: block.name, args: parseArgs(block.input) }));
        return {
            text: content.filter(block => block.type === 'text').map(block => block.text).join('\n\n'),
            calls,
            usage: counted({
                input: usage.input_tokens || 0,
                cacheRead: usage.cache_read_input_tokens || 0,
                cacheWrite: usage.cache_creation_input_tokens || 0,
                output: usage.output_tokens || 0,
            }, isCount(usage.input_tokens) && isCount(usage.output_tokens)),
            stop: stops[json?.stop_reason] || (calls.length ? 'tools' : 'end'),
            model: json?.model || '',
            raw: content,
        };
    },
    appendUser(history, text) {
        history.push({ role: 'user', content: [{ type: 'text', text }] });
    },
    appendAssistant(history, reply) {
        if (reply.raw.length) history.push({ role: 'assistant', content: reply.raw });
    },
    appendResults(history, results) {
        history.push({
            role: 'user',
            content: results.map(result => ({
                type: 'tool_result',
                tool_use_id: result.nativeId,
                content: [
                    { type: 'text', text: result.text },
                    ...result.images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })),
                ],
                ...(result.isError ? { is_error: true } : {}),
            })),
        });
    },
    models() {
        return { method: 'GET', path: '/v1/models?limit=100', headers: { 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' } };
    },
    modelIds(json) {
        return (json?.data || []).map(model => model.id).filter(id => typeof id === 'string');
    },
    errorMessage(json) {
        return json?.error?.message || '';
    },
};

// OpenAI's Responses API, stateless (store: false): the reasoning comes back
// encrypted and goes back with the history.
const OPENAI_SKIP = /(embedding|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|search|instruct|babbage|davinci)/;

const openai = {
    request({ model, system, tools, history, maxTokens = DEFAULT_MAX_TOKENS, effort }) {
        return {
            method: 'POST',
            path: '/v1/responses',
            headers: { 'content-type': 'application/json' },
            body: {
                model,
                instructions: system,
                input: history,
                tools: tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.schema, strict: false })),
                store: false,
                include: ['reasoning.encrypted_content'],
                max_output_tokens: maxTokens,
                ...effortParams('openai', model, effort),
            },
        };
    },
    parse(json) {
        const output = Array.isArray(json?.output) ? json.output : [];
        const texts = [];
        for (const item of output.filter(entry => entry.type === 'message')) {
            for (const part of item.content || []) {
                if (part.type === 'output_text') texts.push(part.text);
                else if (part.type === 'refusal') texts.push(part.refusal);
            }
        }
        const calls = output.filter(item => item.type === 'function_call')
            .map(item => ({ id: item.call_id, nativeId: item.call_id, name: item.name, args: parseArgs(item.arguments) }));
        const usage = json?.usage || {};
        const cached = usage.input_tokens_details?.cached_tokens || 0;
        const refused = output.some(item => item.type === 'message' && (item.content || []).some(part => part.type === 'refusal'));
        let stop = calls.length ? 'tools' : 'end';
        if (json?.status === 'incomplete') {
            stop = json?.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'length';
        } else if (refused && !calls.length) stop = 'refusal';
        return {
            text: texts.join('\n\n'),
            calls,
            usage: counted({ input: Math.max(0, (usage.input_tokens || 0) - cached), cacheRead: cached, cacheWrite: 0, output: usage.output_tokens || 0 },
                isCount(usage.input_tokens) && isCount(usage.output_tokens)),
            stop,
            model: json?.model || '',
            raw: output,
        };
    },
    appendUser(history, text) {
        history.push({ role: 'user', content: text });
    },
    appendAssistant(history, reply) {
        // Items sent back without their ids (nothing is stored), but the
        // reasoning keeps what reads it again: its id and encrypted content.
        for (const item of reply.raw) {
            if (item.type === 'reasoning') {
                history.push({ type: 'reasoning', id: item.id, summary: item.summary || [], ...(item.encrypted_content ? { encrypted_content: item.encrypted_content } : {}) });
            } else if (item.type === 'message') {
                history.push({
                    type: 'message',
                    role: 'assistant',
                    content: (item.content || []).map(part => ({ type: 'output_text', text: part.type === 'refusal' ? part.refusal : part.text || '' })),
                });
            } else if (item.type === 'function_call') {
                history.push({ type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments });
            }
        }
    },
    appendResults(history, results) {
        for (const result of results) {
            history.push({ type: 'function_call_output', call_id: result.nativeId, output: result.text });
        }
        // Pictures go in as the user's, after the results that made them.
        const pictures = results.filter(result => result.images.length);
        if (pictures.length) {
            history.push({
                role: 'user',
                content: pictures.flatMap(result => [
                    { type: 'input_text', text: `Image returned by ${result.name} (call ${result.nativeId}):` },
                    ...result.images.map(image => ({ type: 'input_image', image_url: `data:${image.mimeType};base64,${image.data}` })),
                ]),
            });
        }
    },
    models() {
        return { method: 'GET', path: '/v1/models', headers: {} };
    },
    modelIds(json) {
        return (json?.data || []).map(model => model.id)
            .filter(id => typeof id === 'string' && /^(gpt|o\d|chatgpt)/.test(id) && !OPENAI_SKIP.test(id));
    },
    errorMessage(json) {
        return json?.error?.message || '';
    },
};

const GEMINI_REFUSALS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);
// A call Gemini began but could not write as one (its arguments not valid):
// no call and no text come back, only the reason. The turn asks again.
const GEMINI_MALFORMED = new Set(['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL']);

// Thoughts come flagged and are left out. A small model sometimes writes them
// as a part of plain text that opens with the word "thought" ("thoughtThe plot
// now shows..."), then its answer in another part: that part is left out too.
// So is such a part that comes with calls and no answer: it is the reasoning
// that led to them ("thoughtThe stats show... Wait, looking"), not a reply;
// and so is a bare JSON object beside calls.
const LEAKED_THOUGHT = /^thought(?=[\sA-Z])/;
function geminiText(parts) {
    const texts = parts.filter(part => typeof part.text === 'string' && !part.thought).map(part => part.text);
    if (texts.length > 1 && LEAKED_THOUGHT.test(texts[0]) && texts.slice(1).join('').trim()) texts.shift();
    else if (texts.length === 1 && parts.some(part => part.functionCall)
        && (LEAKED_THOUGHT.test(texts[0]) || isBareJsonObject(texts[0]))) texts.shift();
    return texts.join('');
}

// A call's arguments written out as text beside the call itself
// ({"comment": "...", "plot": "plot 1", ...}): no reply to read.
function isBareJsonObject(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
    try {
        const value = JSON.parse(trimmed);
        return !!value && typeof value === 'object' && !Array.isArray(value);
    } catch {
        return false;
    }
}

const google = {
    request({ model, system, tools, history, maxTokens = DEFAULT_MAX_TOKENS, effort }) {
        return {
            method: 'POST',
            path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            headers: { 'content-type': 'application/json' },
            body: {
                systemInstruction: { parts: [{ text: system }] },
                contents: history,
                tools: [{ functionDeclarations: tools.map(tool => ({ name: tool.name, description: tool.description, parametersJsonSchema: geminiSchema(tool.schema) })) }],
                generationConfig: { maxOutputTokens: maxTokens, ...effortParams('google', model, effort) },
            },
        };
    },
    parse(json) {
        const candidate = json?.candidates?.[0];
        const parts = candidate?.content?.parts || [];
        const calls = parts.filter(part => part.functionCall).map((part, index) => ({
            id: part.functionCall.id || `call_${index + 1}`,
            nativeId: part.functionCall.id || null,
            name: part.functionCall.name,
            args: parseArgs(part.functionCall.args),
        }));
        const usage = json?.usageMetadata || {};
        const cached = usage.cachedContentTokenCount || 0;
        let stop = calls.length ? 'tools' : 'end';
        if (candidate?.finishReason === 'MAX_TOKENS') stop = 'length';
        else if (GEMINI_REFUSALS.has(candidate?.finishReason) || json?.promptFeedback?.blockReason) stop = 'refusal';
        else if (!calls.length && GEMINI_MALFORMED.has(candidate?.finishReason)) stop = 'malformed';
        return {
            text: geminiText(parts),
            calls,
            // Gemini leaves out a count that is zero (no output): only the prompt's is required.
            usage: counted({
                input: Math.max(0, (usage.promptTokenCount || 0) + (usage.toolUsePromptTokenCount || 0) - cached),
                cacheRead: cached,
                cacheWrite: 0,
                output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
            }, isCount(usage.promptTokenCount)),
            stop,
            model: json?.modelVersion || '',
            raw: parts,
        };
    },
    appendUser(history, text) {
        history.push({ role: 'user', parts: [{ text }] });
    },
    appendAssistant(history, reply) {
        // The parts as they came, their thought signatures with them.
        if (reply.raw.length) history.push({ role: 'model', parts: reply.raw });
    },
    appendResults(history, results) {
        history.push({
            role: 'user',
            parts: [
                ...results.map(result => ({
                    functionResponse: {
                        name: result.name,
                        ...(result.nativeId ? { id: result.nativeId } : {}),
                        response: result.isError ? { error: result.answer } : { output: result.answer },
                    },
                })),
                ...results.flatMap(result => result.images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } }))),
            ],
        });
    },
    models() {
        return { method: 'GET', path: '/v1beta/models?pageSize=200', headers: {} };
    },
    modelIds(json) {
        return (json?.models || [])
            .filter(model => (model.supportedGenerationMethods || []).includes('generateContent'))
            .map(model => String(model.name || '').replace(/^models\//, ''))
            .filter(id => /^gemini/.test(id));
    },
    errorMessage(json) {
        return json?.error?.message || '';
    },
};

// ─── A streamed Chat Completions reply ──────────────────────────────────────

// A reasoning model's thoughts, when the server leaves them in the text.
const THINK_BLOCK = /^\s*<think>[\s\S]*?(<\/think>\s*|$)/;

/**
 * Puts a streamed Chat Completions reply (server-sent events) back together
 * as the one JSON answer the same request without streaming gets. A server
 * that answers with plain JSON (it does not stream) is read as such.
 * push(text) takes the next piece; progress() says what has come so far:
 * { text, thinking (characters of reasoning), calling (the tool being
 * written) }; result() is the whole answer.
 */
export function createChatStreamReader() {
    let raw = '';
    let pending = '';
    let streamed = null;
    const state = { model: '', content: '', reasoning: '', calls: [], finish: null, usage: null, error: null };
    const take = (data) => {
        if (data === '[DONE]') return;
        let json;
        try { json = JSON.parse(data); } catch (_) { return; }
        if (json?.error) state.error = json.error;
        if (typeof json?.model === 'string' && json.model) state.model = json.model;
        if (json?.usage) state.usage = json.usage;
        const choice = Array.isArray(json?.choices) ? json.choices[0] : null;
        if (!choice) return;
        const delta = choice.delta || choice.message || {};
        if (typeof delta.content === 'string') state.content += delta.content;
        const thought = delta.reasoning_content ?? delta.reasoning;
        if (typeof thought === 'string') state.reasoning += thought;
        for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
            const name = call?.function?.name;
            let slot = state.calls[Number.isInteger(call?.index) ? call.index : state.calls.length];
            // A server that sends each call whole, all at index 0: a new name is a new call.
            if (!slot || (name && slot.function.name) || (call.id && slot.id && call.id !== slot.id)) {
                slot = { id: '', type: 'function', function: { name: '', arguments: '' } };
                state.calls.push(slot);
            }
            if (call.id) slot.id = call.id;
            if (name) slot.function.name = name;
            const args = call?.function?.arguments;
            if (args != null) slot.function.arguments += typeof args === 'string' ? args : JSON.stringify(args);
        }
        if (choice.finish_reason) state.finish = choice.finish_reason;
    };
    return {
        push(text) {
            raw += text;
            if (streamed === null) {
                const first = raw.trimStart()[0];
                if (!first) return;
                streamed = first !== '{';
            }
            if (!streamed) return;
            pending += text;
            const lines = pending.split(/\r?\n/);
            pending = lines.pop();
            for (const line of lines) if (line.startsWith('data:')) take(line.slice(5).trim());
        },
        progress() {
            const inThought = /^\s*<think>(?![\s\S]*<\/think>)/.test(state.content);
            const text = inThought ? '' : state.content.replace(THINK_BLOCK, '');
            const thinking = state.reasoning.length + (inThought ? state.content.length : 0);
            return { text, thinking, calling: state.calls.at(-1)?.function.name || '' };
        },
        result() {
            if (!streamed) return JSON.parse(raw);
            if (pending.startsWith('data:')) take(pending.slice(5).trim());
            pending = '';
            if (state.error) return { error: state.error };
            const calls = state.calls.filter(call => call.function.name);
            const message = { role: 'assistant', content: state.content };
            if (calls.length) message.tool_calls = calls;
            const answer = {
                object: 'chat.completion',
                model: state.model,
                choices: [{ index: 0, message, finish_reason: state.finish || (calls.length ? 'tool_calls' : 'stop') }],
            };
            if (state.usage) answer.usage = state.usage;
            return answer;
        },
    };
}

/**
 * Whether a local server read less of the prompt than was sent: its context
 * is smaller than the conversation, and it cuts the start off (Ollama's
 * default is 4096 tokens). `promptTokens` is what it says it read,
 * `promptChars` what was sent; a token is 3 to 4 characters of this text,
 * so reading under 0.7 of chars/4 means some was dropped.
 * Returns { read, sent } (tokens, the second an estimate) or null.
 */
export function promptLooksCut(promptTokens, promptChars) {
    const sent = Math.round(promptChars / 4);
    if (!(promptTokens > 0) || !(sent > 0) || promptTokens >= 0.7 * sent) return null;
    return { read: promptTokens, sent };
}

// OpenAI's Chat Completions format, which local model servers speak (Ollama,
// llama-server, LM Studio, vLLM). Pictures are not sent: most local models
// read none, and a server whose model reads none refuses the request.
const chatCompletions = {
    request({ model, system, tools, history, maxTokens = DEFAULT_MAX_TOKENS }) {
        return {
            method: 'POST',
            path: '/v1/chat/completions',
            headers: { 'content-type': 'application/json' },
            body: {
                model,
                messages: [{ role: 'system', content: system }, ...history],
                tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.schema } })),
                max_tokens: maxTokens,
                // The reply streams in (sendProviderRequest puts it together),
                // so the panel shows it as a slow model on a CPU writes it.
                stream: true,
                stream_options: { include_usage: true },
            },
        };
    },
    parse(json) {
        // A streamed reply whose server failed part way (createChatStreamReader).
        if (json?.error && !Array.isArray(json.choices)) {
            throw new ProviderError(chatCompletions.errorMessage(json) || 'The model server stopped with an error.', { code: 'provider_error' });
        }
        const choice = Array.isArray(json?.choices) ? json.choices[0] || {} : {};
        const message = choice.message || {};
        const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : [])
            .filter(call => call?.function?.name)
            .map((call, index) => {
                const id = call.id || `call_${index + 1}`;
                return { id, nativeId: id, name: call.function.name, args: parseArgs(call.function.arguments) };
            });
        const usage = json?.usage || {};
        const cached = usage.prompt_tokens_details?.cached_tokens || 0;
        let stop = calls.length ? 'tools' : 'end';
        if (choice.finish_reason === 'length') stop = 'length';
        else if (choice.finish_reason === 'content_filter') stop = 'refusal';
        const content = typeof message.content === 'string' ? message.content.replace(THINK_BLOCK, '') : '';
        return {
            text: content,
            calls,
            usage: counted({ input: Math.max(0, (usage.prompt_tokens || 0) - cached), cacheRead: cached, cacheWrite: 0, output: usage.completion_tokens || 0 },
                isCount(usage.prompt_tokens) && isCount(usage.completion_tokens)),
            stop,
            model: json?.model || '',
            raw: { content, calls },
        };
    },
    appendUser(history, text) {
        history.push({ role: 'user', content: text });
    },
    appendAssistant(history, reply) {
        const message = { role: 'assistant', content: reply.raw.content || '' };
        if (reply.raw.calls.length) {
            message.tool_calls = reply.raw.calls.map(call => ({
                id: call.nativeId,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args?.__invalidArguments !== undefined ? {} : call.args) },
            }));
        }
        history.push(message);
    },
    appendResults(history, results) {
        for (const result of results) {
            const text = result.images.length
                ? JSON.stringify({ ...result.answer, images_not_sent: result.images.length })
                : result.text;
            history.push({ role: 'tool', tool_call_id: result.nativeId, content: text });
        }
    },
    models() {
        return { method: 'GET', path: '/v1/models', headers: {} };
    },
    modelIds(json) {
        return (json?.data || []).map(model => model.id).filter(id => typeof id === 'string' && id);
    },
    errorMessage(json) {
        if (typeof json?.error === 'string') return json.error;
        return json?.error?.message || '';
    },
};

// The same format at an online service: the whole reply at once (not every
// service takes stream_options, and some refuse a field they do not know).
const compatibleChat = {
    ...chatCompletions,
    request(options) {
        const request = chatCompletions.request(options);
        const { stream: _stream, stream_options: _options, ...body } = request.body;
        // 8192: the most a few of them take (DeepSeek); a reply here is short.
        body.max_tokens = Math.min(body.max_tokens, 8192);
        return { ...request, body };
    },
};

const ADAPTERS = {
    anthropic, openai, google, local: chatCompletions,
    ...Object.fromEntries(AI_PROVIDERS.filter(provider => provider.compatible).map(provider => [provider.id, compatibleChat])),
};

export function providerAdapter(providerId) {
    return ADAPTERS[providerId] || null;
}

// ─── Sending ────────────────────────────────────────────────────────────────

/** The header that carries the key, as each provider wants it. */
export function authHeaders(providerId, key) {
    const provider = aiProviderById(providerId);
    if (!provider || !key) return {};
    if (provider.authHeader === 'authorization') return { authorization: `Bearer ${key}` };
    return { [provider.authHeader]: key };
}

// What a request may ask of each provider: its paths, and its headers (never
// one that carries a key: only the transport adds that).
const ALLOWED_PATHS = {
    anthropic: [/^\/v1\/messages$/, /^\/v1\/models(\?limit=\d+)?$/],
    openai: [/^\/v1\/responses$/, /^\/v1\/models$/],
    google: [/^\/v1beta\/models\/[A-Za-z0-9._-]+:generateContent$/, /^\/v1beta\/models(\?pageSize=\d+)?$/],
    local: [/^\/v1\/chat\/completions$/, /^\/v1\/models$/],
};
for (const provider of AI_PROVIDERS) if (provider.compatible) ALLOWED_PATHS[provider.id] = ALLOWED_PATHS.local;
const ALLOWED_HEADERS = new Set(['content-type', 'anthropic-version', 'anthropic-beta', 'anthropic-dangerous-direct-browser-access']);

/**
 * Why a request may not go to a provider, or null when it may. The desktop
 * main process asks this of every request the page hands it.
 */
export function checkProviderRequest(providerId, request) {
    if (!ADAPTERS[providerId]) return 'unknown provider';
    if (!request || typeof request !== 'object') return 'no request';
    if (!['GET', 'POST'].includes(request.method)) return 'method not allowed';
    if (typeof request.path !== 'string' || !ALLOWED_PATHS[providerId].some(pattern => pattern.test(request.path))) return 'path not allowed';
    for (const name of Object.keys(request.headers || {})) {
        if (!ALLOWED_HEADERS.has(name.toLowerCase())) return `header not allowed: ${name}`;
    }
    if (request.method === 'GET' && request.body != null) return 'a GET has no body';
    return null;
}

export class ProviderError extends Error {
    constructor(message, { status = 0, code = 'provider_error' } = {}) {
        super(message);
        this.name = 'ProviderError';
        this.status = status;
        this.code = code;
    }
}

/**
 * Sends one request to a provider with the key, and returns { status, text }.
 * `fetchImpl` is the page's fetch (web) or Node's (desktop main process).
 */
export async function sendProviderRequest({ providerId, request, key, base, fetchImpl = globalThis.fetch, signal, onProgress = null }) {
    const problem = checkProviderRequest(providerId, request);
    if (problem) throw new ProviderError(`Request refused: ${problem}.`, { code: 'request_refused' });
    const provider = aiProviderById(providerId);
    // A local server: the user's address, on this computer only, no key.
    // "Other": the address the user gave, https only (the desktop sends it
    // only to the one its key was given for). Any other provider: its own
    // host, never one from the request.
    const origin = provider.local ? localBase(base || provider.base)
        : provider.custom ? customBase(base)
            : provider.base;
    if (!origin) {
        throw new ProviderError(provider.custom
            ? 'Request refused: the address of the service must be an https address.'
            : 'Request refused: a local model server must be on this computer (127.0.0.1, localhost or [::1]).', { code: 'request_refused' });
    }
    if (!key && !provider.local) throw new ProviderError('No API key for this provider.', { code: 'no_key' });
    const response = await fetchImpl(`${origin}${request.path}`, {
        method: request.method,
        headers: { ...(request.headers || {}), ...(provider.local ? {} : authHeaders(providerId, key)) },
        body: request.body == null ? undefined : JSON.stringify(request.body),
        signal,
    });
    if (!request.body?.stream || response.status < 200 || response.status >= 300) {
        return { status: response.status, text: await response.text() };
    }
    return { status: response.status, text: await readStreamedReply(response, onProgress) };
}

// A streamed reply read as it comes, put back together as one JSON answer;
// onProgress hears what has come at most every 150 ms.
async function readStreamedReply(response, onProgress) {
    const reader = createChatStreamReader();
    const body = response.body?.getReader?.();
    if (!body) {
        reader.push(await response.text());
    } else {
        const decoder = new TextDecoder();
        let told = 0;
        for (;;) {
            const { done, value } = await body.read();
            if (done) break;
            reader.push(decoder.decode(value, { stream: true }));
            if (onProgress && Date.now() - told >= 150) {
                told = Date.now();
                try { onProgress(reader.progress()); } catch (_) { /* the page's business */ }
            }
        }
        reader.push(decoder.decode());
    }
    try {
        return JSON.stringify(reader.result());
    } catch (_) {
        return '';
    }
}

/** A provider's answer as JSON, or a ProviderError that says what it said. */
export function readProviderResponse(providerId, { status, text }) {
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not JSON: said below */ }
    if (status >= 200 && status < 300 && json) return json;
    const said = (json && providerAdapter(providerId)?.errorMessage(json)) || String(text || '').slice(0, 300);
    const code = status === 401 || status === 403 ? 'bad_key'
        : status === 429 ? 'rate_limited'
            // Larger than the key may send (Groq: tokens a minute on a free key).
            : status === 413 ? 'too_large'
            : status >= 500 ? 'provider_down'
                : 'provider_error';
    throw new ProviderError(said || `HTTP ${status}`, { status, code });
}
