// The Assistant panel's plumbing (stage 3 of docs/ai-control-design.md, 9.2):
// the provider adapters (src/ai/providers.js), the turn loop
// (src/ai/chat-loop.js), the transport (src/ai/chat-transport.js) and the
// desktop key store (electron/ai-keys.cjs), and the local model server
// (stage 4, 9.3: OpenAI's Chat Completions format, on this computer only). No network: the providers'
// answers are canned, in each provider's documented format.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { briefDescriptions, commandByName, toolList, validationSchemaOf } from '../src/ai/command-catalog.js';
import { validate } from '../src/ai/validate.js';
import {
    AI_PROVIDERS, DEFAULT_EFFORT, FEW_TOOLS, LOCAL_DEFAULT_BASE, MODEL_PRICES, effortParams, SUGGESTED_MODELS, ProviderError, authHeaders,
    chatTools, checkProviderRequest, compactTools, createChatStreamReader, estimateCost, geminiSchema, inlineSchema,
    customBase, localBase, modelPrices, priceScope, promptLooksCut, providerAdapter, readProviderResponse, sendProviderRequest, shortText, toolResult,
} from '../src/ai/providers.js';
import { CHAT_SYSTEM_PROMPT, MALFORMED_NUDGE, MAX_STEPS, retryWait, runChatTurn } from '../src/ai/chat-loop.js';
import { createChatTransport } from '../src/ai/chat-transport.js';
import {
    ALWAYS_LOADED, LOAD_TOOLS, LOAD_TOOLS_PROMPT, SHARED_TYPES_PROMPT, leanTools, loadTools, loadToolsTool,
    PYTHON_TOOLS, privacyPrompt, pythonPrompt, toolsRefusedAt,
} from '../src/ai/lean-catalog.js';

const require = createRequire(import.meta.url);
const { createKeyStore } = require('../electron/ai-keys.cjs');

let count = 0;
async function test(name, fn) {
    await fn();
    count += 1;
    console.log(`ok - ${name}`);
}

const TOOLS = chatTools(toolList());
const IMAGE = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };

// Every schema node, the property names of a `properties` skipped.
const walk = (node, visit) => {
    if (Array.isArray(node)) return node.forEach(item => walk(item, visit));
    if (!node || typeof node !== 'object') return;
    visit(node);
    for (const [name, value] of Object.entries(node)) {
        if (name === 'properties') Object.values(value).forEach(child => walk(child, visit));
        else if (name !== 'enum' && name !== 'default') walk(value, visit);
    }
};

await test('every tool has a self-contained object schema', () => {
    assert.equal(TOOLS.length, toolList().length);
    for (const tool of TOOLS) {
        assert.equal(tool.schema.type, 'object', tool.name);
        walk(tool.schema, (node) => {
            assert.ok(!('$ref' in node), `${tool.name}: $ref left`);
            assert.ok(!('$defs' in node), `${tool.name}: $defs left`);
            assert.ok(!('$schema' in node), `${tool.name}: $schema left`);
        });
    }
});

await test('the inlined schema accepts what the catalog\'s accepts', () => {
    const schema = { $defs: { A: { type: 'string', enum: ['x'] }, B: { type: 'object', properties: { a: { $ref: '#/$defs/A' } } } },
        type: 'object', properties: { b: { $ref: '#/$defs/B', description: 'kept' } } };
    const inlined = inlineSchema(schema);
    assert.deepEqual(inlined.properties.b, { type: 'object', properties: { a: { type: 'string', enum: ['x'] } }, description: 'kept' });
    assert.equal(validate(inlined, { b: { a: 'x' } }).ok, true);
    assert.equal(validate(inlined, { b: { a: 'y' } }).ok, false);
});

await test('Gemini reads only its subset of JSON Schema', () => {
    const allowed = new Set(['type', 'format', 'title', 'description', 'enum', 'items', 'prefixItems', 'minItems', 'maxItems',
        'minimum', 'maximum', 'anyOf', 'properties', 'additionalProperties', 'required', 'minLength', 'maxLength', 'pattern']);
    for (const tool of TOOLS) {
        walk(geminiSchema(tool.schema), (node) => {
            for (const key of Object.keys(node)) assert.ok(allowed.has(key), `${tool.name}: ${key}`);
            if (node.enum) assert.ok(node.enum.every(value => typeof value === 'string'), `${tool.name}: enum of text`);
        });
    }
    const converted = geminiSchema({ type: 'object', properties: { a: { const: 'x' }, b: { oneOf: [{ type: 'number' }] }, c: { type: 'integer', enum: [1, 2] } } });
    assert.deepEqual(converted.properties.a, { enum: ['x'] });
    assert.deepEqual(converted.properties.b, { anyOf: [{ type: 'number' }] });
    assert.equal(converted.properties.c.type, 'integer');
    assert.match(converted.properties.c.description, /Allowed: 1, 2\./);
});

await test('the system prompt and the tools are the same from request to request (cache)', () => {
    for (const provider of AI_PROVIDERS) {
        const adapter = providerAdapter(provider.id);
        const a = adapter.request({ model: 'm', system: CHAT_SYSTEM_PROMPT, tools: TOOLS, history: [] });
        const b = adapter.request({ model: 'm', system: CHAT_SYSTEM_PROMPT, tools: TOOLS, history: [{ role: 'user' }] });
        const strip = ({ body }) => JSON.stringify({ ...body, messages: null, input: null, contents: null });
        assert.equal(strip(a), strip(b), provider.id);
        assert.equal(checkProviderRequest(provider.id, a), null, provider.id);
        assert.equal(checkProviderRequest(provider.id, adapter.models()), null, `${provider.id} models`);
    }
});

await test('Anthropic: request, reply, results with a picture', () => {
    const adapter = providerAdapter('anthropic');
    const request = adapter.request({ model: 'claude-opus-5-5', system: 'S', tools: TOOLS, history: [] });
    assert.equal(request.path, '/v1/messages');
    assert.equal(request.headers['anthropic-version'], '2026-10-21');
    assert.equal(request.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(request.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
    assert.equal(request.body.fallbacks, 'default');
    assert.deepEqual(request.body.cache_control, { type: 'ephemeral' });
    assert.ok(!('temperature' in request.body) && !('thinking' in request.body));
    assert.equal(request.body.tools[0].input_schema.type, 'object');
    const older = adapter.request({ model: 'claude-haiku-4-5', system: 'S', tools: TOOLS, history: [] });
    assert.ok(!('anthropic-beta' in older.headers) && !('fallbacks' in older.body));

    const reply = adapter.parse({
        model: 'claude-opus-5-5',
        stop_reason: 'tool_use',
        content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Looking.' },
            { type: 'tool_use', id: 'toolu_1', name: 'get_state', input: { detail: 'brief' } }],
        usage: { input_tokens: 10, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300, output_tokens: 50 },
    });
    assert.equal(reply.text, 'Looking.');
    assert.equal(reply.stop, 'tools');
    assert.deepEqual(reply.calls, [{ id: 'toolu_1', nativeId: 'toolu_1', name: 'get_state', args: { detail: 'brief' } }]);
    assert.deepEqual(reply.usage, { input: 10, cacheRead: 2000, cacheWrite: 300, output: 50 });
    const history = [];
    adapter.appendUser(history, 'hi');
    adapter.appendAssistant(history, reply);
    // What the model said goes back unchanged, thinking included.
    assert.equal(history[1].content[0].signature, 'sig');
    adapter.appendResults(history, [toolResult(reply.calls[0], { ok: true, files: [], images: [IMAGE] })]);
    const result = history[2].content[0];
    assert.equal(result.type, 'tool_result');
    assert.equal(result.tool_use_id, 'toolu_1');
    assert.deepEqual(JSON.parse(result.content[0].text), { ok: true, files: [] });
    assert.deepEqual(result.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE.data } });
    adapter.appendResults(history, [toolResult(reply.calls[0], { ok: false, error: { code: 'x' } })]);
    assert.equal(history[3].content[0].is_error, true);
    assert.equal(adapter.parse({ stop_reason: 'refusal', content: [] }).stop, 'refusal');
    assert.deepEqual(adapter.modelIds({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }] }), ['claude-opus-5-5', 'claude-sonnet-5-5']);
});

await test('OpenAI: request, reply, results with a picture', () => {
    const adapter = providerAdapter('openai');
    const request = adapter.request({ model: 'gpt-x', system: 'S', tools: TOOLS, history: [] });
    assert.equal(request.path, '/v1/responses');
    assert.equal(request.body.store, false);
    assert.equal(request.body.instructions, 'S');
    assert.deepEqual(request.body.include, ['reasoning.encrypted_content']);
    assert.equal(request.body.tools[0].type, 'function');
    const reply = adapter.parse({
        model: 'gpt-x',
        status: 'completed',
        output: [
            { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' },
            { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Hi', annotations: [] }] },
            { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_state', arguments: '{"detail":"full"}', status: 'completed' },
        ],
        usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 800 }, output_tokens: 40 },
    });
    assert.equal(reply.text, 'Hi');
    assert.equal(reply.stop, 'tools');
    assert.deepEqual(reply.calls[0].args, { detail: 'full' });
    assert.deepEqual(reply.usage, { input: 200, cacheRead: 800, cacheWrite: 0, output: 40 });
    const history = [];
    adapter.appendAssistant(history, reply);
    assert.deepEqual(history[0], { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' });
    assert.deepEqual(history[1], { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] });
    assert.deepEqual(history[2], { type: 'function_call', call_id: 'call_1', name: 'get_state', arguments: '{"detail":"full"}' });
    adapter.appendResults(history, [toolResult(reply.calls[0], { ok: true, images: [IMAGE] })]);
    assert.deepEqual(history[3], { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' });
    assert.equal(history[4].role, 'user');
    assert.equal(history[4].content[1].image_url, `data:image/png;base64,${IMAGE.data}`);
    assert.equal(adapter.parse({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }).stop, 'length');
    assert.ok(adapter.parse({ output: [{ type: 'function_call', call_id: 'c', name: 'n', arguments: '{oops' }] }).calls[0].args.__invalidArguments);
    assert.deepEqual(adapter.modelIds({ data: [{ id: 'gpt-a' }, { id: 'text-embedding-3' }, { id: 'gpt-a-tts' }, { id: 'o9' }] }), ['gpt-a', 'o9']);
});

await test('Gemini: request, reply, results with a picture', () => {
    const adapter = providerAdapter('google');
    const request = adapter.request({ model: 'gemini-x', system: 'S', tools: TOOLS, history: [] });
    assert.equal(request.path, '/v1beta/models/gemini-x:generateContent');
    assert.deepEqual(request.body.systemInstruction, { parts: [{ text: 'S' }] });
    assert.ok(request.body.tools[0].functionDeclarations[0].parametersJsonSchema);
    const reply = adapter.parse({
        modelVersion: 'gemini-x',
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'thinking', thought: true }, { text: 'Hi' },
            { functionCall: { name: 'get_state', args: { detail: 'brief' } }, thoughtSignature: 'ts' }] } }],
        usageMetadata: { promptTokenCount: 900, cachedContentTokenCount: 500, candidatesTokenCount: 30, thoughtsTokenCount: 20 },
    });
    assert.equal(reply.text, 'Hi');
    assert.equal(reply.stop, 'tools');
    assert.equal(reply.calls[0].name, 'get_state');
    assert.equal(reply.calls[0].nativeId, null);
    assert.deepEqual(reply.usage, { input: 400, cacheRead: 500, cacheWrite: 0, output: 50 });
    const history = [];
    adapter.appendAssistant(history, reply);
    assert.equal(history[0].parts[2].thoughtSignature, 'ts');
    adapter.appendResults(history, [toolResult(reply.calls[0], { ok: true, images: [IMAGE] })]);
    assert.deepEqual(history[1].parts[0], { functionResponse: { name: 'get_state', response: { output: { ok: true } } } });
    assert.deepEqual(history[1].parts[1], { inlineData: { mimeType: 'image/png', data: IMAGE.data } });
    // A thought written as plain text, before the answer in a part of its own, is left out.
    const leaked = (parts) => adapter.parse({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }] }).text;
    assert.equal(leaked([{ text: 'thoughtThe plot shows it. I should confirm.' }, { text: 'Sí, se ven.' }]), 'Sí, se ven.');
    assert.equal(leaked([{ text: 'thought\nCheck the axis.' }, { text: 'Done.' }]), 'Done.');
    assert.equal(leaked([{ text: 'thoughtful answer' }, { text: ' here' }]), 'thoughtful answer here', 'a word that only starts so stays');
    assert.equal(leaked([{ text: 'thought it was' }]), 'thought it was', 'a lone part stays');
    // With calls and no answer, it is the reasoning that led to them.
    const call = { functionCall: { name: 'get_state', args: {} } };
    assert.equal(leaked([{ text: 'thoughtThe stats show run3. Wait, looking' }, call]), '');
    assert.equal(leaked([{ text: 'Let me check.' }, call]), 'Let me check.', 'a plain line before a call stays');
    assert.equal(leaked([{ text: 'thoughtful choice: checking' }, call]), 'thoughtful choice: checking', 'a word that only starts so stays');
    assert.equal(leaked([{ text: '{"comment": "Pick two peaks.", "plot": "plot 1"}' }, call]), '', 'arguments written as text');
    assert.equal(leaked([{ text: '{"a": 1}' }]), '{"a": 1}', 'with no call, it is the reply');
    assert.equal(leaked([{ text: 'Use {"a": 1} here.' }, call]), 'Use {"a": 1} here.', 'JSON inside a sentence stays');
    assert.equal(adapter.parse({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }).stop, 'refusal');
    assert.deepEqual(adapter.modelIds({ models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding-1', supportedGenerationMethods: ['embedContent'] }] }), ['gemini-a']);
});

await test('requests are checked: provider, path, headers', () => {
    const ok = { method: 'POST', path: '/v1/messages', headers: { 'content-type': 'application/json' }, body: {} };
    assert.equal(checkProviderRequest('anthropic', ok), null);
    assert.equal(checkProviderRequest('nobody', ok), 'unknown provider');
    assert.equal(checkProviderRequest('anthropic', { ...ok, path: '/v1/files' }), 'path not allowed');
    assert.equal(checkProviderRequest('anthropic', { ...ok, path: '//evil.example/v1/messages' }), 'path not allowed');
    assert.equal(checkProviderRequest('openai', ok), 'path not allowed');
    assert.equal(checkProviderRequest('anthropic', { ...ok, method: 'DELETE' }), 'method not allowed');
    assert.match(checkProviderRequest('anthropic', { ...ok, headers: { 'X-Api-Key': 'k' } }), /header not allowed/);
    assert.match(checkProviderRequest('openai', { ...ok, path: '/v1/responses', headers: { Authorization: 'Bearer k' } }), /header not allowed/);
    assert.equal(checkProviderRequest('google', { ...ok, path: '/v1beta/models/../x:generateContent' }), 'path not allowed');
});

await test('the key is added by the transport, in the provider\'s own header', async () => {
    assert.deepEqual(authHeaders('anthropic', 'k1'), { 'x-api-key': 'k1' });
    assert.deepEqual(authHeaders('openai', 'k2'), { authorization: 'Bearer k2' });
    assert.deepEqual(authHeaders('google', 'k3'), { 'x-goog-api-key': 'k3' });
    const seen = [];
    const fetchImpl = async (url, init) => {
        seen.push({ url, init });
        return { status: 200, text: async () => '{"data":[{"id":"claude-opus-5-5"}]}' };
    };
    const answer = await sendProviderRequest({ providerId: 'anthropic', request: providerAdapter('anthropic').models(), key: 'secret', fetchImpl });
    assert.equal(seen[0].url, 'https://api.anthropic.com/v1/models?limit=100');
    assert.equal(seen[0].init.headers['x-api-key'], 'secret');
    assert.equal(seen[0].init.body, undefined);
    assert.equal(answer.status, 200);
    await assert.rejects(sendProviderRequest({ providerId: 'anthropic', request: { method: 'POST', path: '/v1/files' }, key: 'k', fetchImpl }), { code: 'request_refused' });
    await assert.rejects(sendProviderRequest({ providerId: 'anthropic', request: providerAdapter('anthropic').models(), key: '', fetchImpl }), { code: 'no_key' });
    assert.equal(seen.length, 1);
});

await test('a provider\'s error says what it said', () => {
    assert.throws(() => readProviderResponse('anthropic', { status: 401, text: '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }),
        (error) => error instanceof ProviderError && error.code === 'bad_key' && error.message === 'invalid x-api-key');
    assert.throws(() => readProviderResponse('openai', { status: 429, text: '{"error":{"message":"slow down"}}' }), { code: 'rate_limited', message: 'slow down' });
    assert.throws(() => readProviderResponse('google', { status: 503, text: 'oops' }), { code: 'provider_down', message: 'oops' });
    assert.deepEqual(readProviderResponse('google', { status: 200, text: '{"a":1}' }), { a: 1 });
});

await test('web transport: lists the models; desktop transport: the main process sends', async () => {
    const web = createChatTransport({
        providerId: 'openai',
        getKey: () => 'k',
        fetchImpl: async () => ({ status: 200, text: async () => '{"data":[{"id":"gpt-b"},{"id":"gpt-a"},{"id":"gpt-a"}]}' }),
    });
    assert.deepEqual(await web.listModels(), ['gpt-a', 'gpt-b']);
    const offline = createChatTransport({ providerId: 'openai', getKey: () => 'k', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    await assert.rejects(offline.send(providerAdapter('openai').models()), { code: 'network' });

    const calls = [];
    const aborted = [];
    const desktopChat = {
        request: async (id, provider, request) => {
            calls.push({ id, provider, request });
            return { status: 200, text: '{"data":[{"id":"claude-opus-5-5"}]}' };
        },
        abort: id => aborted.push(id),
    };
    const desktop = createChatTransport({ providerId: 'anthropic', desktopChat });
    assert.deepEqual(await desktop.listModels(), ['claude-opus-5-5']);
    assert.equal(calls[0].provider, 'anthropic');
    assert.ok(!JSON.stringify(calls[0]).includes('x-api-key'));
    const failing = createChatTransport({ providerId: 'anthropic', desktopChat: { request: async () => ({ error: { code: 'no_key', message: 'No API key' } }), abort() {} } });
    await assert.rejects(failing.send(providerAdapter('anthropic').models()), { code: 'no_key' });

    // Stop while the main process works: it is told, and the turn ends.
    const controller = new AbortController();
    const slow = createChatTransport({
        providerId: 'anthropic',
        desktopChat: {
            request: id => new Promise((resolve) => { desktopChat.pending = { id, resolve }; }),
            abort: (id) => { aborted.push(id); desktopChat.pending.resolve({ error: { name: 'AbortError', message: 'aborted' } }); },
        },
    });
    const sending = slow.send(providerAdapter('anthropic').models(), controller.signal);
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    await assert.rejects(sending, { name: 'AbortError' });
    assert.equal(aborted.length, 1);
});

// A provider that answers from a script: each request gets the next answer.
function scripted(answers) {
    const requests = [];
    return {
        requests,
        send: async (request) => {
            requests.push(JSON.parse(JSON.stringify(request)));
            const next = answers.shift();
            if (!next) throw new Error('no more answers');
            return typeof next === 'function' ? next() : next;
        },
    };
}

const toolUse = (id, name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 5, output_tokens: 5 } });
const textReply = text => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 7, output_tokens: 3 } });

await test('a turn runs the calls through the command layer until the model answers in text', async () => {
    const provider = scripted([toolUse('t1', 'get_state', {}), toolUse('t2', 'add_signal', { plot: 'p1' }), textReply('Done.')]);
    const ran = [];
    const events = [];
    const history = [];
    const outcome = await runChatTurn({
        adapter: providerAdapter('anthropic'),
        model: 'claude-opus-5-5',
        tools: TOOLS,
        history,
        text: 'Plot it',
        send: provider.send,
        runTool: async (name, args) => { ran.push([name, args]); return { ok: true, name }; },
        onEvent: event => events.push(event.type),
    });
    assert.equal(outcome.stop, 'end');
    assert.equal(outcome.steps, 3);
    assert.deepEqual(outcome.usage, { input: 17, cacheRead: 0, cacheWrite: 0, output: 13 });
    assert.deepEqual(ran, [['get_state', {}], ['add_signal', { plot: 'p1' }]]);
    assert.deepEqual(events, ['reply', 'tool', 'reply', 'tool', 'reply']);
    assert.deepEqual(history.map(message => message.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    // Each request sends the history so far, unchanged: only appended to.
    assert.equal(provider.requests[1].body.messages.length, 3);
    assert.deepEqual(provider.requests[1].body.messages.slice(0, 2), provider.requests[2].body.messages.slice(0, 2));
    assert.equal(provider.requests[0].body.system[0].text, CHAT_SYSTEM_PROMPT);
});

await test('Stop during a call: the call ends, the history stays whole, the turn throws AbortError', async () => {
    const controller = new AbortController();
    const provider = scripted([{ stop_reason: 'tool_use', content: [
        { type: 'tool_use', id: 't1', name: 'run_python', input: { code: 'x' } },
        { type: 'tool_use', id: 't2', name: 'get_state', input: {} },
    ], usage: {} }]);
    const ran = [];
    const history = [];
    await assert.rejects(runChatTurn({
        adapter: providerAdapter('anthropic'),
        model: 'claude-opus-5-5',
        tools: TOOLS,
        history,
        text: 'go',
        send: provider.send,
        signal: controller.signal,
        runTool: async (name, args, signal) => {
            ran.push(name);
            controller.abort();
            assert.ok(signal.aborted);
            return { ok: false, error: { code: 'cancelled_by_user' } };
        },
    }), { name: 'AbortError' });
    assert.deepEqual(ran, ['run_python']);
    const results = history.at(-1).content;
    assert.deepEqual(results.map(block => block.tool_use_id), ['t1', 't2']);
    assert.match(results[1].content[0].text, /cancelled_by_user/);
});

await test('a cut-off reply\'s calls do not run; bad arguments do not run', async () => {
    const provider = scripted([
        { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 't1', name: 'get_state', input: {} }], usage: {} },
        textReply('ok'),
    ]);
    const ran = [];
    const history = [];
    await runChatTurn({ adapter: providerAdapter('anthropic'), model: 'm', tools: TOOLS, history, text: 'x', send: provider.send, runTool: async (name) => { ran.push(name); return { ok: true }; } });
    assert.deepEqual(ran, []);
    assert.match(history[2].content[0].content[0].text, /reply_cut_off/);

    const openai = scripted([
        { output: [{ type: 'function_call', call_id: 'c1', name: 'get_state', arguments: 'not json' }], usage: {} },
        { output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }], usage: {} },
    ]);
    const openaiHistory = [];
    await runChatTurn({ adapter: providerAdapter('openai'), model: 'm', tools: TOOLS, history: openaiHistory, text: 'x', send: openai.send, runTool: async (name) => { ran.push(name); return { ok: true }; } });
    assert.deepEqual(ran, []);
    assert.match(openaiHistory.find(item => item.type === 'function_call_output').output, /invalid_arguments/);
});

await test('the step limit ends the turn with its results kept, and says so', async () => {
    const answers = Array.from({ length: 3 }, (_, index) => toolUse(`t${index}`, 'get_state', {}));
    const provider = scripted(answers);
    const history = [];
    const outcome = await runChatTurn({ adapter: providerAdapter('anthropic'), model: 'm', tools: TOOLS, history, text: 'x', send: provider.send, runTool: async () => ({ ok: true }), maxSteps: 3 });
    assert.equal(outcome.stop, 'steps');
    assert.equal(outcome.steps, 3);
    assert.equal(history.at(-1).content[0].type, 'tool_result');
    assert.ok(MAX_STEPS >= 10);
});

await test('cost: built-in Claude prices, dated ids, long prompts, the user\'s own prices', () => {
    for (const id of SUGGESTED_MODELS.anthropic) assert.ok(MODEL_PRICES.anthropic[id], id);
    const usage = { input: 1000, cacheRead: 100000, cacheWrite: 20000, output: 2000 };
    // claude-opus-5-5: $4 in, $20 out, $0.20 cache read, $5 cache write per million.
    assert.ok(Math.abs(estimateCost('anthropic', 'claude-opus-5-5', usage) - (0.004 + 0.02 + 0.1 + 0.04)) < 1e-12);
    assert.equal(modelPrices('anthropic', 'claude-haiku-4-5-20251001'), MODEL_PRICES.anthropic['claude-haiku-4-5']);
    assert.equal(modelPrices('anthropic', 'claude-opus-5-50'), null);
    assert.equal(modelPrices('anthropic', 'claude-opus-5-6'), null);
    const long = { input: 150000, cacheRead: 0, cacheWrite: 0, output: 1000 };
    assert.ok(Math.abs(estimateCost('anthropic', 'claude-haiku-5-5', long) - (0.075 + 0.0025)) < 1e-12);
    assert.equal(estimateCost('openai', 'gpt-x', usage), null);
    const custom = { openai: { 'gpt-x': { input: 2, output: 10 } } };
    assert.ok(Math.abs(estimateCost('openai', 'gpt-x', usage, custom) - (0.002 + 0.2 + 0.04 + 0.02)) < 1e-12);
});

for (const api of ['async', 'sync']) await test(`desktop keys (${api} safeStorage): encrypted when remembered, in memory otherwise, never in the status`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-ai-keys-'));
    const file = path.join(dir, 'ai-keys.json');
    let backend = 'gnome_libsecret';
    const encryptString = text => Buffer.from(`enc:${[...text].reverse().join('')}`);
    const decryptString = buffer => [...buffer.toString().slice(4)].reverse().join('');
    // Electron 45 deprecates the synchronous calls: the store uses the
    // asynchronous ones where they exist, and they read the same bytes.
    const safeStorage = api === 'async'
        ? {
            isEncryptionAvailable: () => { throw new Error('deprecated call used'); },
            encryptString: () => { throw new Error('deprecated call used'); },
            decryptString: () => { throw new Error('deprecated call used'); },
            isAsyncEncryptionAvailable: async () => true,
            getSelectedStorageBackend: () => backend,
            encryptStringAsync: async text => encryptString(text),
            decryptStringAsync: async buffer => ({ shouldReEncrypt: false, result: decryptString(buffer) }),
        }
        : { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => backend, encryptString, decryptString };
    const store = createKeyStore({ file, safeStorage });
    const none = Object.fromEntries(['anthropic', 'openai', 'google', 'mistral', 'openrouter', 'groq', 'deepseek', 'xai', 'custom'].map(id => [id, null]));
    assert.deepEqual(await store.status(), { keys: none, bases: {}, canRemember: true });
    assert.equal((await store.set('anthropic', 'sk-ant-secret-1', true)).ok, true);
    const onDisk = fs.readFileSync(file, 'utf8');
    assert.ok(!onDisk.includes('sk-ant-secret-1'));
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(await store.get('anthropic'), 'sk-ant-secret-1');
    assert.equal((await store.set('openai', 'sk-openai-2', false)).ok, true);
    const status = await store.status();
    assert.deepEqual(status.keys, { ...none, anthropic: 'saved', openai: 'session' });
    assert.ok(!JSON.stringify(status).includes('secret'));
    assert.ok(!fs.readFileSync(file, 'utf8').includes('openai'));
    // A second store (the next run) has the saved key, not the session one.
    const next = createKeyStore({ file, safeStorage });
    assert.equal(await next.get('anthropic'), 'sk-ant-secret-1');
    assert.equal(await next.get('openai'), '');
    assert.equal((await store.set('anthropic', 'has space', false)).reason, 'invalid-key');
    assert.equal((await store.set('nobody', 'abcdefghij', false)).reason, 'unknown-provider');
    await store.forget('anthropic');
    assert.equal(fs.existsSync(file), false);
    // No real encryption (Linux without a keyring): nothing is remembered.
    backend = 'basic_text';
    const weak = await store.set('google', 'AIza-key-123', true);
    assert.equal(weak.ok, false);
    assert.equal(weak.reason, 'no-encryption');
    assert.equal(weak.canRemember, false);
    fs.rmSync(dir, { recursive: true, force: true });
});

// ─── A local model (stage 4) ────────────────────────────────────────────────

await test('a local model server: only an address on this computer', () => {
    assert.equal(LOCAL_DEFAULT_BASE, 'http://127.0.0.1:11434');
    assert.equal(localBase('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
    assert.equal(localBase(' http://localhost:8080/ '), 'http://localhost:8080');
    assert.equal(localBase('http://127.0.0.1:9931/v1'), 'http://127.0.0.1:9931');
    assert.equal(localBase('http://[::1]:11434/v1/'), 'http://[::1]:11434');
    assert.equal(localBase('https://LOCALHOST:1234'), 'https://localhost:1234');
    for (const refused of [
        'http://192.168.1.5:11434', 'http://example.com:11434', 'http://127.0.0.1.example.com',
        'ftp://127.0.0.1', 'http://user:pw@127.0.0.1:11434', 'http://127.0.0.1:11434/api/chat',
        'http://127.0.0.1:11434/?x=1', '127.0.0.1:11434', '', null,
    ]) {
        assert.equal(localBase(refused), null, String(refused));
    }
});

await test('local: Chat Completions request, reply with tool calls, results without pictures', () => {
    const adapter = providerAdapter('local');
    const history = [];
    adapter.appendUser(history, 'Plot it');
    const request = adapter.request({ model: 'qwen3:8b', system: 'S', tools: TOOLS.slice(0, 2), history });
    assert.equal(request.path, '/v1/chat/completions');
    assert.deepEqual(request.body.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: 'Plot it' }]);
    assert.equal(request.body.tools[0].type, 'function');
    assert.equal(request.body.tools[0].function.name, TOOLS[0].name);
    assert.deepEqual(request.body.tools[0].function.parameters, TOOLS[0].schema);
    assert.equal(request.body.stream, true, 'streamed, to show it as it comes');
    assert.deepEqual(request.body.stream_options, { include_usage: true });
    assert.equal(checkProviderRequest('local', request), null);
    // Ollama sends the arguments as a JSON string; some servers as an object.
    const reply = adapter.parse({
        model: 'qwen3:8b',
        choices: [{
            finish_reason: 'tool_calls',
            message: {
                role: 'assistant', content: '',
                tool_calls: [
                    { id: 'call_a', type: 'function', function: { name: 'get_state', arguments: '{}' } },
                    { type: 'function', function: { name: 'run_python', arguments: { code: 'print(1)' } } },
                ],
            },
        }],
        usage: { prompt_tokens: 900, completion_tokens: 30 },
    });
    assert.equal(reply.stop, 'tools');
    assert.deepEqual(reply.calls.map(call => [call.id, call.name, call.args]), [['call_a', 'get_state', {}], ['call_2', 'run_python', { code: 'print(1)' }]]);
    assert.deepEqual(reply.usage, { input: 900, cacheRead: 0, cacheWrite: 0, output: 30 });
    adapter.appendAssistant(history, reply);
    assert.deepEqual(history[1], {
        role: 'assistant', content: '',
        tool_calls: [
            { id: 'call_a', type: 'function', function: { name: 'get_state', arguments: '{}' } },
            { id: 'call_2', type: 'function', function: { name: 'run_python', arguments: '{"code":"print(1)"}' } },
        ],
    });
    adapter.appendResults(history, [
        toolResult(reply.calls[0], { ok: true, files: [] }),
        toolResult(reply.calls[1], { ok: true, output: '1\n', images: [IMAGE] }),
    ]);
    assert.deepEqual(history[2], { role: 'tool', tool_call_id: 'call_a', content: '{"ok":true,"files":[]}' });
    assert.deepEqual(JSON.parse(history[3].content), { ok: true, output: '1\n', images_not_sent: 1 });
    assert.equal(history.length, 4, 'no picture message');
    const text = adapter.parse({ choices: [{ finish_reason: 'stop', message: { content: 'Done.' } }] });
    assert.equal(text.stop, 'end');
    assert.equal(text.text, 'Done.');
    assert.equal(adapter.parse({ choices: [{ finish_reason: 'length', message: { content: 'Do' } }] }).stop, 'length');
    assert.deepEqual(adapter.modelIds({ data: [{ id: 'qwen3:8b' }, { id: 'llama3.2' }] }), ['qwen3:8b', 'llama3.2']);
    assert.equal(adapter.errorMessage({ error: 'model "x" not found, try pulling it first' }), 'model "x" not found, try pulling it first');
    assert.equal(adapter.errorMessage({ error: { message: 'no such model' } }), 'no such model');
    assert.equal(modelPrices('local', 'qwen3:8b', { local: { 'qwen3:8b': { input: 1, output: 1 } } }), null, 'nothing to pay');
    assert.equal(estimateCost('local', 'qwen3:8b', { input: 1e6, cacheRead: 0, cacheWrite: 0, output: 1e6 }), null);
});

await test('local: sent to the user\'s address on this computer, with no key; anywhere else refused', async () => {
    const sent = [];
    const fetchImpl = async (url, init) => {
        sent.push({ url, headers: init.headers });
        return { status: 200, text: async () => '{"data":[{"id":"llama3.2"}]}' };
    };
    const request = providerAdapter('local').models();
    await sendProviderRequest({ providerId: 'local', request, base: 'http://127.0.0.1:8080/v1', fetchImpl });
    await sendProviderRequest({ providerId: 'local', request, fetchImpl });
    assert.deepEqual(sent.map(entry => entry.url), ['http://127.0.0.1:8080/v1/models', 'http://127.0.0.1:11434/v1/models']);
    assert.deepEqual(sent[0].headers, {}, 'no key header');
    await assert.rejects(
        sendProviderRequest({ providerId: 'local', request, base: 'http://10.0.0.2:11434', fetchImpl }),
        error => error.code === 'request_refused',
    );
    // The base counts for the local server only: a provider's host is its own.
    await sendProviderRequest({ providerId: 'openai', request: providerAdapter('openai').models(), key: 'sk-12345678', base: 'http://127.0.0.1:1', fetchImpl });
    assert.equal(sent.at(-1).url, 'https://api.openai.com/v1/models');
    assert.equal(sent.length, 3);
    // Desktop: the address goes to the main process with the request.
    const calls = [];
    const desktopChat = {
        request: async (id, provider, req, base) => { calls.push({ provider, base }); return { status: 200, text: '{"data":[{"id":"b"},{"id":"a"}]}' }; },
        abort() {},
    };
    const transport = createChatTransport({ providerId: 'local', desktopChat, getBase: () => 'http://127.0.0.1:9931' });
    assert.deepEqual(await transport.listModels(), ['a', 'b']);
    assert.deepEqual(calls, [{ provider: 'local', base: 'http://127.0.0.1:9931' }]);
});

await test('a few tools for small models; a tool not offered does not run', async () => {
    assert.deepEqual(FEW_TOOLS, ['get_state', 'add_signal', 'set_analysis', 'get_analysis_result', 'run_python']);
    const few = TOOLS.filter(tool => FEW_TOOLS.includes(tool.name));
    assert.equal(few.length, FEW_TOOLS.length, 'every one is in the catalog');
    const replies = [
        { choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'close_file', arguments: '{"file":"f1"}' } }] } }] },
        { choices: [{ finish_reason: 'stop', message: { content: 'I cannot close files here.' } }] },
    ];
    const requests = [];
    const ran = [];
    const history = [];
    const outcome = await runChatTurn({
        adapter: providerAdapter('local'),
        model: 'llama3.2',
        tools: few,
        history,
        text: 'Close the file',
        send: async (request) => { requests.push(request); return replies.shift(); },
        runTool: async (name) => { ran.push(name); return { ok: true }; },
    });
    assert.equal(outcome.stop, 'end');
    assert.deepEqual(ran, [], 'close_file did not run');
    assert.equal(requests[0].body.tools.length, FEW_TOOLS.length);
    const answer = JSON.parse(history.find(message => message.role === 'tool').content);
    assert.equal(answer.error.code, 'unknown_tool');
    assert.match(answer.error.message, /get_state, add_signal/);
});

await test('small models read the few tools short; the app still checks the whole schema', () => {
    const briefs = briefDescriptions();
    assert.deepEqual(Object.keys(briefs).sort(), [...FEW_TOOLS].sort(), 'a short description for each of the few');
    const few = TOOLS.filter(tool => FEW_TOOLS.includes(tool.name));
    const compact = compactTools(few, briefs);
    const size = list => list.reduce((total, tool) => total + tool.description.length + JSON.stringify(tool.schema).length, 0);
    assert.ok(size(compact) < 10000, `the few tools are short (${size(compact)} characters)`);
    assert.ok(size(compact) < size(few) / 2, 'less than half the whole');
    for (const tool of compact) {
        assert.equal(tool.description, briefs[tool.name]);
        assert.ok(tool.description.length <= 400, `${tool.name}: a short description`);
        assert.equal(tool.schema.type, 'object');
    }
    // The shape stays: names, enums, required; bounds and defaults go.
    const analysis = compact.find(tool => tool.name === 'set_analysis').schema;
    assert.ok(analysis.properties.analysis.enum.includes('fft'));
    assert.ok(analysis.properties.params.anyOf.some(option => option.properties?.windowType?.enum?.includes('hann')));
    assert.ok(!JSON.stringify(analysis).includes('"default"'));
    const python = compact.find(tool => tool.name === 'run_python').schema;
    assert.deepEqual(Object.keys(python.properties).sort(), Object.keys(few.find(tool => tool.name === 'run_python').schema.properties).sort());
    // A tool with no brief is cut at a sentence.
    const [other] = compactTools([TOOLS.find(tool => tool.name === 'create_plot')]);
    assert.ok(other.description.length <= 400 && /[.…]$/.test(other.description));
    assert.equal(shortText('One. Two. Three.', 10), 'One. Two.');
    assert.equal(shortText('short', 10), 'short');
    // A call the compact schema lets through is still checked against the whole one.
    const whole = toolList().find(tool => tool.name === 'set_analysis').inputSchema;
    assert.equal(validate(whole, { plot: 'active', analysis: 'fft', params: { zeroPaddingFactor: 3 } }).ok, false, 'the whole schema refuses it');
    assert.equal(validate(whole, { plot: 'active', analysis: 'fft', params: { zeroPaddingFactor: 4 } }).ok, true);
});

// A streamed Chat Completions reply, as Ollama and llama-server send it.
const sse = chunks => chunks.map(chunk => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`).join('');

await test('local: a streamed reply is put back together as the one answer', () => {
    const reader = createChatStreamReader();
    const text = sse([
        { model: 'qwen3:8b', choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'Let me ' } }] },
        { choices: [{ index: 0, delta: { reasoning: 'think.' } }] },
        { choices: [{ index: 0, delta: { content: 'Plotting ' } }] },
        { choices: [{ index: 0, delta: { content: 'it.' } }] },
        // OpenAI's way: one call in pieces, its name once.
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'add_signal', arguments: '{"plot":' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"active"}' } }] } }] },
        // Ollama's way: each call whole, at index 0.
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_b', type: 'function', function: { name: 'get_state', arguments: '{}' } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 3000, completion_tokens: 40 } },
        '[DONE]',
    ]);
    // In pieces that cut lines and characters anywhere.
    const progress = [];
    for (let at = 0; at < text.length; at += 17) {
        reader.push(text.slice(at, at + 17));
        progress.push(reader.progress());
    }
    assert.ok(progress.some(entry => entry.thinking > 0 && !entry.text), 'thinking first');
    assert.ok(progress.some(entry => entry.text === 'Plotting it.'));
    assert.equal(progress.at(-1).calling, 'get_state');
    const json = reader.result();
    const reply = providerAdapter('local').parse(json);
    assert.equal(reply.text, 'Plotting it.');
    assert.equal(reply.stop, 'tools');
    assert.deepEqual(reply.calls.map(call => [call.id, call.name, call.args]), [['call_a', 'add_signal', { plot: 'active' }], ['call_b', 'get_state', {}]]);
    assert.deepEqual(reply.usage, { input: 3000, cacheRead: 0, cacheWrite: 0, output: 40 });
    assert.equal(reply.model, 'qwen3:8b');

    // Thoughts left in the text, between <think> tags: not shown, not kept.
    const thinker = createChatStreamReader();
    thinker.push(sse([{ choices: [{ delta: { content: '<think>Hmm, the user' } }] }]));
    assert.deepEqual(thinker.progress(), { text: '', thinking: '<think>Hmm, the user'.length, calling: '' });
    thinker.push(sse([{ choices: [{ delta: { content: ' wants it.</think>\n\nDone.' }, finish_reason: 'stop' }] }]));
    assert.equal(thinker.progress().text, 'Done.');
    assert.equal(providerAdapter('local').parse(thinker.result()).text, 'Done.');

    // A server that does not stream answers plain JSON: read as such.
    const plain = createChatStreamReader();
    plain.push('  {"choices":[{"finish_reason":"stop","message":{"content":"Hi"}}]}');
    assert.equal(providerAdapter('local').parse(plain.result()).text, 'Hi');

    // An error part way: said.
    const broken = createChatStreamReader();
    broken.push(sse([{ choices: [{ delta: { content: 'Pl' } }] }, { error: { message: 'model ran out of memory' } }]));
    assert.throws(() => providerAdapter('local').parse(broken.result()), /out of memory/);
});

await test('local: the stream is read as it comes and told to the page', async () => {
    const body = sse([
        { choices: [{ delta: { content: 'Hello ' } }] },
        { choices: [{ delta: { content: 'there.' }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } },
        '[DONE]',
    ]);
    const bytes = new TextEncoder().encode(body);
    const fetchImpl = async () => ({
        status: 200,
        body: new ReadableStream({
            start(controller) {
                for (let at = 0; at < bytes.length; at += 9) controller.enqueue(bytes.slice(at, at + 9));
                controller.close();
            },
        }),
        text: async () => { throw new Error('read as a stream'); },
    });
    const request = providerAdapter('local').request({ model: 'm', system: 'S', tools: [], history: [{ role: 'user', content: 'hi' }] });
    const told = [];
    const answer = await sendProviderRequest({ providerId: 'local', request, fetchImpl, onProgress: progress => told.push(progress) });
    assert.equal(answer.status, 200);
    assert.ok(told.length >= 1, 'told at least once');
    const reply = providerAdapter('local').parse(readProviderResponse('local', answer));
    assert.equal(reply.text, 'Hello there.');
    assert.equal(reply.usage.input, 10);
    // An error status is read whole, not as a stream.
    const refused = await sendProviderRequest({ providerId: 'local', request, fetchImpl: async () => ({ status: 404, text: async () => '{"error":"model \\"m\\" not found"}' }) });
    assert.throws(() => readProviderResponse('local', refused), /not found/);
    // Desktop: the main process tells the page, for this request only.
    const listeners = new Set();
    const desktopChat = {
        request: async (id) => {
            for (const listener of listeners) {
                listener({ id: 'another', text: 'not mine' });
                listener({ id, text: 'Hello', thinking: 0, calling: '' });
            }
            return { status: 200, text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Hello.' } }] }) };
        },
        abort() {},
        onProgress: (callback) => { listeners.add(callback); return () => listeners.delete(callback); },
    };
    const heard = [];
    const transport = createChatTransport({ providerId: 'local', desktopChat });
    await transport.send(request, undefined, progress => heard.push(progress.text));
    assert.deepEqual(heard, ['Hello']);
    assert.equal(listeners.size, 0, 'no longer listening');
});

await test('local: a context smaller than the conversation is noticed', async () => {
    // Ollama's default context, 4096 tokens, and 20,000 characters sent.
    assert.deepEqual(promptLooksCut(2050, 20000), { read: 2050, sent: 5000 });
    assert.equal(promptLooksCut(5600, 20000), null, 'read whole (3.5 characters a token)');
    assert.equal(promptLooksCut(4000, 20000), null, 'an efficient tokenizer');
    assert.equal(promptLooksCut(0, 20000), null, 'no usage reported');
    // The turn says how much it sent, and passes the stream's progress on.
    const events = [];
    await runChatTurn({
        adapter: providerAdapter('local'),
        model: 'm',
        tools: [],
        history: [],
        text: 'Hi',
        send: async (request, signal, onProgress) => {
            onProgress({ text: 'Hel', thinking: 0, calling: '' });
            return { choices: [{ finish_reason: 'stop', message: { content: 'Hello' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } };
        },
        runTool: async () => ({ ok: true }),
        onEvent: event => events.push(event),
    });
    assert.deepEqual(events.map(event => event.type), ['progress', 'reply']);
    assert.equal(events[0].text, 'Hel');
    assert.ok(events[1].promptChars > CHAT_SYSTEM_PROMPT.length);
});

await test('the cheapest model of each provider by default, thinking little', () => {
    const defaults = Object.fromEntries(AI_PROVIDERS.map(provider => [provider.id, provider.defaultModel]));
    assert.deepEqual(defaults, {
        anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna', google: 'gemini-3.5-flash-lite',
        mistral: 'mistral-small-latest', openrouter: 'openrouter/auto', groq: 'openai/gpt-oss-20b', deepseek: 'deepseek-flash', xai: 'grok-4.3',
        custom: '', local: '',
    });
    // OpenRouter's router has no fixed price; "Other" no known model.
    for (const provider of AI_PROVIDERS.filter(entry => MODEL_PRICES[entry.id])) {
        assert.equal(SUGGESTED_MODELS[provider.id][0], provider.defaultModel, `${provider.id}: the default first`);
        for (const id of SUGGESTED_MODELS[provider.id]) assert.ok(MODEL_PRICES[provider.id][id], `${id} has a price`);
        // The default is the cheapest model with a price that a new key can
        // use (Google answers 404 for gemini-2.5-flash-lite to new keys).
        const closed = new Set(['gemini-2.5-flash-lite']);
        const cheapest = Object.entries(MODEL_PRICES[provider.id]).filter(([id]) => !closed.has(id))
            .sort((a, b) => a[1].input + a[1].output - b[1].input - b[1].output)[0][0];
        assert.equal(provider.defaultModel, cheapest, `${provider.id}: the cheapest`);
    }
    assert.equal(DEFAULT_EFFORT, 'low');
    // Sent only to models that take it; a model without it gets nothing.
    assert.deepEqual(effortParams('anthropic', 'claude-haiku-5-5', 'low'), { output_config: { effort: 'low' } });
    assert.deepEqual(effortParams('anthropic', 'claude-opus-5-5', 'high'), { output_config: { effort: 'high' } });
    assert.deepEqual(effortParams('anthropic', 'claude-sonnet-4-6', 'low'), { output_config: { effort: 'low' } });
    assert.deepEqual(effortParams('anthropic', 'claude-haiku-4-5', 'low'), {}, 'refused by Haiku 4.5');
    assert.deepEqual(effortParams('anthropic', 'claude-sonnet-4-5', 'low'), {});
    assert.deepEqual(effortParams('openai', 'gpt-6-luna', 'low'), { reasoning: { effort: 'low' } });
    assert.deepEqual(effortParams('openai', 'gpt-4.1-nano', 'low'), {}, 'not a reasoning model');
    assert.deepEqual(effortParams('google', 'gemini-3.5-flash-lite', 'low'), { thinkingConfig: { thinkingLevel: 'low' } });
    assert.deepEqual(effortParams('google', 'gemini-3.5-flash-lite', 'medium'), {}, 'its own default');
    assert.deepEqual(effortParams('google', 'gemini-2.5-flash-lite', 'low'), {}, 'a thinking budget, not a level');
    assert.deepEqual(effortParams('local', 'qwen3:8b', 'low'), {});
    assert.deepEqual(effortParams('anthropic', 'claude-haiku-5-5', 'max'), {}, 'only the levels offered');
    // In each provider's request.
    const ask = (id, model) => providerAdapter(id).request({ model, system: 'S', tools: TOOLS.slice(0, 1), history: [], effort: 'low' }).body;
    assert.deepEqual(ask('anthropic', 'claude-haiku-5-5').output_config, { effort: 'low' });
    assert.deepEqual(ask('openai', 'gpt-6-luna').reasoning, { effort: 'low' });
    assert.deepEqual(ask('google', 'gemini-3.5-flash-lite').generationConfig, { maxOutputTokens: 16000, thinkingConfig: { thinkingLevel: 'low' } });
    assert.deepEqual(ask('google', 'gemini-2.5-flash-lite').generationConfig, { maxOutputTokens: 16000 });
    assert.ok(!('reasoning' in ask('local', 'qwen3:8b')));
    // Haiku 5.5 for a simple request: about a cent (9,000 tokens written to the cache, then read).
    const simple = estimateCost('anthropic', 'claude-haiku-5-5', { input: 2000, cacheRead: 36000, cacheWrite: 9000, output: 3000 });
    assert.ok(simple < 0.01, `a simple request: US$${simple}`);
});

await test('OpenAI-compatible services: their own host, a Bearer key, the whole reply at once', async () => {
    const fixed = { mistral: 'https://api.mistral.ai', openrouter: 'https://openrouter.ai/api', groq: 'https://api.groq.com/openai', deepseek: 'https://api.deepseek.com', xai: 'https://api.x.ai' };
    const sent = [];
    const fetchImpl = async (url, init) => {
        sent.push({ url, headers: init.headers, body: init.body && JSON.parse(init.body) });
        return { status: 200, text: async () => '{"data":[{"id":"m"}]}' };
    };
    for (const [id, base] of Object.entries(fixed)) {
        const adapter = providerAdapter(id);
        const request = adapter.request({ model: 'm', system: 'S', tools: TOOLS.slice(0, 1), history: [], effort: 'low' });
        assert.equal(checkProviderRequest(id, request), null);
        assert.ok(!('stream' in request.body) && !('stream_options' in request.body), `${id}: not streamed`);
        assert.ok(request.body.max_tokens <= 8192, `${id}: a length every service takes`);
        assert.ok(!('reasoning' in request.body), `${id}: no effort`);
        // The page's base never counts for them.
        await sendProviderRequest({ providerId: id, request, key: 'key-12345678', base: 'https://evil.example', fetchImpl });
        assert.equal(sent.at(-1).url, `${base}/v1/chat/completions`);
        assert.equal(sent.at(-1).headers.authorization, 'Bearer key-12345678');
        await sendProviderRequest({ providerId: id, request: adapter.models(), key: 'key-12345678', fetchImpl });
        assert.equal(sent.at(-1).url, `${base}/v1/models`);
        await assert.rejects(sendProviderRequest({ providerId: id, request, key: '', fetchImpl }), { code: 'no_key' });
    }
    // Larger than a free key may send (Groq's tokens a minute): said as such.
    assert.throws(() => readProviderResponse('groq', { status: 413, text: '{"error":{"message":"Request too large for model on tokens per minute (TPM): Limit 8000, Requested 30000"}}' }),
        error => error.code === 'too_large' && /Limit 8000/.test(error.message));
    assert.equal(AI_PROVIDERS.find(provider => provider.id === 'groq').fewTools, true, 'Groq starts with a few tools');
    // A reply in the same format as a local server's, read the same way.
    const reply = providerAdapter('mistral').parse({ model: 'm', choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_state', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 5 } });
    assert.deepEqual(reply.calls.map(call => call.name), ['get_state']);
    assert.deepEqual(reply.usage, { input: 100, cacheRead: 0, cacheWrite: 0, output: 5 });
    assert.ok(Math.abs(estimateCost('mistral', 'mistral-small-latest', reply.usage) - (100 * 0.15 + 5 * 0.6) / 1e6) < 1e-15);
});

await test('"Other": the address the user gives, https only, and its key goes there alone', async () => {
    assert.equal(customBase('https://api.together.xyz/v1'), 'https://api.together.xyz');
    assert.equal(customBase(' https://API.Example.com/openai/v1/chat/completions '), 'https://api.example.com/openai');
    assert.equal(customBase('https://gw.example.com:8443/llm/'), 'https://gw.example.com:8443/llm');
    for (const bad of ['http://api.example.com', 'https://user:pw@api.example.com', 'https://api.example.com/v1?x=1', 'https://api.example.com/#a', 'ftp://x', '', 'not a url']) {
        assert.equal(customBase(bad), null, bad);
    }
    const sent = [];
    const fetchImpl = async (url, init) => { sent.push({ url, headers: init.headers }); return { status: 200, text: async () => '{"data":[]}' }; };
    const request = providerAdapter('custom').models();
    await sendProviderRequest({ providerId: 'custom', request, key: 'key-12345678', base: 'https://api.together.xyz/v1', fetchImpl });
    assert.equal(sent[0].url, 'https://api.together.xyz/v1/models');
    assert.equal(sent[0].headers.authorization, 'Bearer key-12345678');
    await assert.rejects(sendProviderRequest({ providerId: 'custom', request, key: 'key-12345678', base: 'http://api.together.xyz', fetchImpl }), { code: 'request_refused' });
    await assert.rejects(sendProviderRequest({ providerId: 'custom', request, key: 'key-12345678', fetchImpl }), { code: 'request_refused' });
    assert.equal(sent.length, 1);
    // Desktop: its key is kept with the address it was given for.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omv-ai-keys-'));
    const file = path.join(dir, 'ai-keys.json');
    const safeStorage = {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: text => Buffer.from(`enc:${text}`),
        decryptString: buffer => buffer.toString().slice(4),
    };
    const store = createKeyStore({ file, safeStorage });
    assert.equal((await store.set('custom', 'key-12345678', false)).reason, 'invalid-base', 'no address, no key');
    assert.equal((await store.set('custom', 'key-12345678', false, 'http://x.example')).reason, 'invalid-base');
    assert.equal((await store.set('custom', 'key-12345678', false, 'https://api.together.xyz')).ok, true);
    assert.equal(store.base('custom'), 'https://api.together.xyz');
    assert.deepEqual((await store.status()).bases, { custom: 'https://api.together.xyz' });
    assert.equal((await store.set('custom', 'key-87654321', true, 'https://gw.example.com/llm')).ok, true);
    const next = createKeyStore({ file, safeStorage });
    assert.equal(await next.get('custom'), 'key-87654321');
    assert.equal(next.base('custom'), 'https://gw.example.com/llm');
    assert.equal(next.base('mistral'), '', 'only "Other" is bound');
    await next.forget('custom');
    assert.equal(fs.existsSync(file), false, 'nothing left on disk');
    fs.rmSync(dir, { recursive: true, force: true });
});

await test('the lean catalog: every tool, a fifth smaller, nothing the model needs left out', () => {
    const lean = leanTools(toolList());
    assert.deepEqual(lean.map(tool => tool.name), TOOLS.map(tool => tool.name));
    const leanSize = JSON.stringify(lean).length + SHARED_TYPES_PROMPT.length;
    const fullSize = JSON.stringify(TOOLS).length;
    assert.ok(leanSize < fullSize * 0.85, `lean ${leanSize} of ${fullSize}`);
    for (const [index, tool] of lean.entries()) {
        const full = TOOLS[index];
        assert.equal(tool.description, full.description, `${tool.name}: its description whole`);
        assert.equal(tool.schema.type, 'object', tool.name);
        assert.deepEqual(Object.keys(tool.schema.properties || {}), Object.keys(full.schema.properties || {}), `${tool.name}: every argument`);
        assert.deepEqual(tool.schema.required || [], full.schema.required || [], `${tool.name}: what is required`);
        const keys = new Set();
        const enums = [];
        walk(tool.schema, node => { Object.keys(node).forEach(key => keys.add(key)); if (node.enum) enums.push(node.enum); });
        for (const gone of ['$ref', '$defs', 'pattern', 'minLength', 'maxLength', 'additionalProperties', 'minItems', 'maxItems']) {
            assert.equal(keys.has(gone), false, `${tool.name}: no ${gone}`);
        }
        const fullEnums = [];
        walk(full.schema, node => { if (node.enum) fullEnums.push(node.enum); });
        assert.deepEqual(enums, fullEnums, `${tool.name}: every enum`);
        // Every provider reads it.
        geminiSchema(tool.schema);
    }
    // A shared type: named, with its shape; its text said once, in the instructions.
    const addSignal = lean.find(tool => tool.name === 'add_signal').schema;
    assert.match(addSignal.properties.plot.description, /PlotRef/);
    assert.ok(addSignal.properties.plot.anyOf);
    assert.equal(addSignal.properties.signals.items.description, 'SignalRef');
    for (const name of ['PlotRef', 'FileRef', 'SignalRef', 'AxisValue', 'Range', 'NumberRange', 'Wait']) {
        assert.match(SHARED_TYPES_PROMPT, new RegExp(`^${name}: `, 'm'), name);
    }
    // The same each time (a provider's cache).
    assert.equal(JSON.stringify(leanTools(toolList())), JSON.stringify(lean));
    for (const provider of AI_PROVIDERS) {
        assert.equal(checkProviderRequest(provider.id, providerAdapter(provider.id).request({ model: 'm', system: 'S', tools: lean, history: [] })), null, provider.id);
    }
});

await test('the lean schemas accept what the catalog accepts', () => {
    const lean = leanTools(toolList());
    const call = (name, args) => {
        assert.equal(validate(validationSchemaOf(commandByName(name)), args).ok, true, `${name}: the catalog accepts it`);
        const schema = lean.find(tool => tool.name === name).schema;
        assert.equal(validate(schema, args).ok, true, `${name}: so does the lean schema`);
    };
    call('add_signal', { plot: 'active', signals: [{ file: 'f1', name: 'wave' }] });
    call('set_x_range', { plot: { index: 1 }, range: { start: 0, end: 2 } });
    call('set_analysis', { plot: 'p_ab12', analysis: 'fft' });
});

await test('on demand: get_state and load_tools, the list in its description', () => {
    const tool = loadToolsTool(toolList());
    assert.equal(tool.name, LOAD_TOOLS);
    const names = toolList().map(entry => entry.name).filter(name => !ALWAYS_LOADED.includes(name));
    assert.deepEqual(tool.schema.properties.names.items.enum, names);
    for (const name of names) assert.match(tool.description, new RegExp(`^- ${name}: .+`, 'm'), name);
    const size = JSON.stringify(tool).length;
    assert.ok(size < 12000, `about 3,000 tokens (${size} characters)`);
    assert.match(LOAD_TOOLS_PROMPT, /load_tools/);
    geminiSchema(tool.schema);
    // Loading: the names known are added; the others said.
    const loaded = new Set();
    const known = toolList().map(entry => entry.name);
    assert.deepEqual(loadTools({ names: ['add_signal', 'set_analysis', 'no_such'] }, loaded, known),
        { ok: true, loaded: ['add_signal', 'set_analysis'], unknown: ['no_such'], note: 'They are offered from your next step on: call them now.' });
    assert.deepEqual([...loaded], ['add_signal', 'set_analysis']);
    assert.equal(loadTools({ names: ['no_such'] }, loaded, known).error.code, 'unknown_tool');
    assert.equal(loadTools({}, loaded, known).error.code, 'invalid_arguments');
});

await test('a turn offers the tools a function gives, anew at each step', async () => {
    const provider = scripted([toolUse('t1', LOAD_TOOLS, { names: ['add_signal'] }), toolUse('t2', 'add_signal', { plot: 'active' }), textReply('Done.')]);
    const lean = leanTools(toolList());
    const loaded = new Set();
    const ran = [];
    const outcome = await runChatTurn({
        adapter: providerAdapter('anthropic'),
        model: 'claude-opus-5-5',
        tools: () => [loadToolsTool(toolList()), ...lean.filter(tool => ALWAYS_LOADED.includes(tool.name) || loaded.has(tool.name))],
        history: [],
        text: 'Plot it',
        send: provider.send,
        runTool: async (name, args) => {
            ran.push(name);
            return name === LOAD_TOOLS ? loadTools(args, loaded) : { ok: true };
        },
    });
    assert.equal(outcome.stop, 'end');
    assert.deepEqual(ran, [LOAD_TOOLS, 'add_signal'], 'add_signal ran once loaded');
    assert.deepEqual(provider.requests[0].body.tools.map(tool => tool.name), [LOAD_TOOLS, 'get_state']);
    assert.deepEqual(provider.requests[1].body.tools.map(tool => tool.name), [LOAD_TOOLS, 'get_state', 'add_signal']);
});

await test('the privacy level: the tools it refuses are not offered, and the instructions say which', () => {
    assert.deepEqual(toolsRefusedAt('python'), []);
    assert.deepEqual(toolsRefusedAt('results'), ['capture_plot', 'run_python', 'python_panel']);
    assert.deepEqual(toolsRefusedAt('structure'), ['get_cursors', 'set_cursors', 'capture_plot', 'set_analysis', 'get_analysis_result', 'run_python', 'python_panel']);
    assert.equal(privacyPrompt('python', []), '');
    assert.match(privacyPrompt('results', toolsRefusedAt('results')), /\("results"\), these tools are not offered: capture_plot, run_python, python_panel\. .*raise the level/);
    // On demand: the list leaves them out, and loading one is refused as such.
    const allowed = toolList().filter(tool => !toolsRefusedAt('results').includes(tool.name));
    assert.equal(loadToolsTool(allowed).schema.properties.names.items.enum.includes('run_python'), false);
    const loaded = new Set();
    const known = toolList().map(tool => tool.name);
    assert.equal(loadTools({ names: ['run_python'] }, loaded, known, ['run_python']).error.code, 'not_offered');
    assert.deepEqual(loadTools({ names: ['run_python', 'add_signal'] }, loaded, known, ['run_python']),
        { ok: true, loaded: ['add_signal'], not_allowed: ['run_python'], note: 'They are offered from your next step on: call them now.' });
    assert.deepEqual([...loaded], ['add_signal']);
});

await test('Python: said to be there for what the app cannot do, and how the user lets it run', () => {
    assert.equal(pythonPrompt({ offered: true, allowed: true }), '', 'run_python itself says it');
    const refused = pythonPrompt({ offered: true, allowed: false, setting: 'What the AI app can see', level: 'Python and pictures too' });
    assert.match(refused, /^The app has Python \(numpy, scipy, pandas, matplotlib, in its Python panel\) for what its own tools cannot do, but the privacy level/);
    assert.match(refused, /allow it in this panel's settings \(⚙\), "What the AI app can see": "Python and pictures too"\.$/);
    const phone = pythonPrompt({ offered: false, allowed: true });
    assert.match(phone, /not in this window \(on a phone.*the app on a computer/);
    assert.equal(pythonPrompt({ offered: false, allowed: false }), phone, 'no Python here: the level is beside the point');
    assert.deepEqual(PYTHON_TOOLS, ['run_python', 'python_panel', 'plot_python_variable']);
    for (const name of PYTHON_TOOLS) assert.ok(toolList().some(tool => tool.name === name), name);
});

await test('usage the service did not report: no counts, no cost; a reported zero is a zero', () => {
    const price = { custom: { 'm': { input: 1, output: 1 } } };
    const compatible = providerAdapter('custom');
    const answer = (usage) => ({ model: 'm', choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }], ...(usage ? { usage } : {}) });
    // Omitted: the zeros are no measure.
    const omitted = compatible.parse(answer(null)).usage;
    assert.equal(omitted.unreported, true);
    assert.equal(estimateCost('custom', 'm', omitted, { [priceScope('custom', 'https://a.example')]: price.custom }, 'https://a.example'), null);
    assert.equal(estimateCost('anthropic', 'claude-opus-5-5', { ...omitted }), null, 'a known price, still no cost');
    // Partial: the output count missing.
    assert.equal(compatible.parse(answer({ prompt_tokens: 12 })).usage.unreported, true);
    // Explicit zeros: a measure.
    const zero = compatible.parse(answer({ prompt_tokens: 0, completion_tokens: 0 })).usage;
    assert.equal(zero.unreported, undefined);
    assert.equal(estimateCost('anthropic', 'claude-opus-5-5', zero), 0);
    // The other formats.
    assert.equal(providerAdapter('anthropic').parse({ content: [{ type: 'text', text: 'Hi' }] }).usage.unreported, true);
    assert.equal(providerAdapter('anthropic').parse({ content: [], usage: { input_tokens: 3, output_tokens: 1 } }).usage.unreported, undefined);
    assert.equal(providerAdapter('openai').parse({ output: [] }).usage.unreported, true);
    assert.equal(providerAdapter('openai').parse({ output: [], usage: { input_tokens: 3, output_tokens: 0 } }).usage.unreported, undefined);
    assert.equal(providerAdapter('google').parse({ candidates: [] }).usage.unreported, true);
    // Gemini leaves out a zero count: the prompt's alone is enough.
    assert.equal(providerAdapter('google').parse({ candidates: [], usageMetadata: { promptTokenCount: 5 } }).usage.unreported, undefined);
    // A streamed reply without its usage chunk.
    const reader = createChatStreamReader();
    reader.push('data: {"model":"m","choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    assert.equal(compatible.parse(reader.result()).usage.unreported, true);
});

await test('"Other": the user\'s own prices are those of its address', () => {
    assert.equal(priceScope('openai'), 'openai');
    assert.equal(priceScope('custom', 'https://a.example/v1'), 'custom https://a.example');
    assert.equal(priceScope('custom', 'https://A.example/v1/chat/completions'), priceScope('custom', 'https://a.example'), 'the same address, written two ways');
    assert.equal(priceScope('custom', 'http://a.example'), null, 'no address, no prices');
    const usage = { input: 1e6, cacheRead: 0, cacheWrite: 0, output: 1e6 };
    const prices = {
        [priceScope('custom', 'https://a.example')]: { m: { input: 1, output: 2 } },
        [priceScope('custom', 'https://b.example')]: { m: { input: 5, output: 7 } },
        // As kept before prices had an address: not used for any.
        custom: { m: { input: 100, output: 100 } },
    };
    assert.equal(estimateCost('custom', 'm', usage, prices, 'https://a.example'), 3);
    assert.equal(estimateCost('custom', 'm', usage, prices, 'https://b.example/v1'), 12);
    assert.equal(estimateCost('custom', 'm', usage, prices, 'https://c.example'), null);
    assert.equal(estimateCost('custom', 'm', usage, prices), null);
});


// Found with a real Gemini key on the free tier (21 Dec 2026): "high demand"
// (503) and per-minute limits (429) came every few requests, and each one
// ended the turn between two tool calls.
await test('a busy provider (5xx, 429 within a minute) is asked again after a wait; the turn goes on', async () => {
    const busy = new ProviderError('This model is currently experiencing high demand.', { status: 503, code: 'provider_down' });
    const limited = new ProviderError('Quota exceeded for metric: generate_content_free_tier_requests. Please retry in 0.2s.', { status: 429, code: 'rate_limited' });
    const provider = scripted([() => { throw busy; }, toolUse('t1', 'get_state', {}), () => { throw limited; }, textReply('Done.')]);
    const events = [];
    const ran = [];
    const outcome = await runChatTurn({
        adapter: providerAdapter('anthropic'), model: 'm', tools: TOOLS, history: [], text: 'go', send: provider.send,
        runTool: async (name) => { ran.push(name); return { ok: true }; },
        onEvent: event => events.push(event.type === 'retry' ? `retry:${event.code}:${event.attempt}/${event.total}` : event.type),
        retryDelays: [1, 1, 1],
    });
    assert.equal(outcome.stop, 'end');
    assert.deepEqual(ran, ['get_state']);
    assert.deepEqual(events, ['retry:provider_down:1/3', 'reply', 'tool', 'retry:rate_limited:1/3', 'reply']);
    // The same request went again, unchanged.
    assert.deepEqual(provider.requests[0], provider.requests[1]);
    assert.deepEqual(provider.requests[2], provider.requests[3]);
});

await test('asking again stops after the waits run out, at a daily quota, and at errors that are not busy', async () => {
    const busy = () => { throw new ProviderError('overloaded', { status: 503, code: 'provider_down' }); };
    const provider = scripted([busy, busy, busy]);
    await assert.rejects(runChatTurn({
        adapter: providerAdapter('anthropic'), model: 'm', tools: TOOLS, history: [], text: 'go', send: provider.send,
        runTool: async () => ({ ok: true }), retryDelays: [1, 1],
    }), error => error.code === 'provider_down');
    assert.equal(provider.requests.length, 3);
    const err = (code, message) => ({ code, message });
    assert.equal(retryWait(err('provider_down', 'x'), 0), 5000);
    assert.equal(retryWait(err('provider_down', 'x'), 3), null);
    assert.equal(retryWait(err('rate_limited', 'Please retry in 34.2s.'), 0), 34700, "the provider's own wait");
    assert.equal(retryWait(err('rate_limited', 'Please retry in 600s.'), 0), null, 'not past a minute');
    // Gemini's per-minute token quota, as it answered in the session: the
    // half second of margin must not push a wait of nearly a minute out.
    assert.equal(retryWait(err('rate_limited', 'Please retry in 59.516693268s.'), 0), 60017, 'a per-minute quota is waited for');
    assert.equal(retryWait(err('rate_limited', 'Please retry in 60s.'), 0), 60500, 'a whole minute too');
    assert.equal(retryWait(err('rate_limited', 'Please retry in 61s.'), 0), null, 'past it, not');
    assert.equal(retryWait(err('rate_limited', 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), 0), null, 'a daily quota');
    for (const code of ['bad_key', 'too_large', 'provider_error', 'network']) assert.equal(retryWait(err(code, 'x'), 0), null, code);
    // Stop during the wait ends the turn at once.
    const controller = new AbortController();
    const slow = scripted([busy]);
    const turn = runChatTurn({
        adapter: providerAdapter('anthropic'), model: 'm', tools: TOOLS, history: [], text: 'go', send: slow.send,
        runTool: async () => ({ ok: true }), signal: controller.signal, retryDelays: [60000],
    });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(turn, error => error.name === 'AbortError');
});

await test('Gemini: a call it could not write (MALFORMED_FUNCTION_CALL) is asked for again; the turn never ends blank', async () => {
    const malformed = {
        candidates: [{ content: { role: 'model', parts: [{ text: '', thoughtSignature: 'sig' }] }, finishReason: 'MALFORMED_FUNCTION_CALL', finishMessage: 'Malformed function call: call:default_api:run_python{code: ...' }],
        usageMetadata: { promptTokenCount: 100 },
    };
    const call = { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'get_state', args: {} } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5 } };
    const text = t => ({ candidates: [{ content: { role: 'model', parts: [{ text: t }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5 } });
    assert.equal(providerAdapter('google').parse(malformed).stop, 'malformed');
    const provider = scripted([malformed, call, text('Done.')]);
    const events = [];
    const history = [];
    const outcome = await runChatTurn({
        adapter: providerAdapter('google'), model: 'gemini', tools: TOOLS, history, text: 'go', send: provider.send,
        runTool: async () => ({ ok: true }), onEvent: event => events.push(event.type === 'retry' ? `retry:${event.code}` : event.type),
    });
    assert.equal(outcome.stop, 'end');
    assert.deepEqual(events, ['reply', 'retry:malformed', 'reply', 'tool', 'reply']);
    // The empty reply is not kept; the model is told what went wrong.
    assert.deepEqual(provider.requests[1].body.contents.map(c => c.role), ['user', 'user']);
    assert.equal(provider.requests[1].body.contents[1].parts[0].text, MALFORMED_NUDGE);
    // Malformed every time: the turn says so after asking again twice.
    const stubborn = scripted([malformed, malformed, malformed]);
    const given = await runChatTurn({
        adapter: providerAdapter('google'), model: 'gemini', tools: TOOLS, history: [], text: 'go', send: stubborn.send, runTool: async () => ({ ok: true }),
    });
    assert.equal(given.stop, 'malformed');
    assert.equal(stubborn.requests.length, 3);
    // Neither text nor a call: 'empty', not a silent end.
    const blank = scripted([text('')]);
    const nothing = await runChatTurn({
        adapter: providerAdapter('google'), model: 'gemini', tools: TOOLS, history: [], text: 'go', send: blank.send, runTool: async () => ({ ok: true }),
    });
    assert.equal(nothing.stop, 'empty');
});

console.log(`${count} tests passed`);
