// The desktop app's MCP server (electron/ai-mcp-server.cjs) and its stdio
// bridge (electron/mcp-stdio-bridge.cjs), without Electron: the server runs
// with a stand-in for the page, and is driven by the official MCP client over
// HTTP and, through the bridge, over stdio. docs/ai-control-design.md, 12.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createAiMcpServer, hostIsLoopback, originIsLoopback } = require(path.join(root, 'electron', 'ai-mcp-server.cjs'));
const catalogUrl = pathToFileURL(path.join(root, 'src', 'ai', 'command-catalog.js')).href;
const catalog = await import(catalogUrl);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tse-mcp-'));
const endpointFile = path.join(dir, 'mcp.json');
const token = 'test-token-0123456789-0123456789-abcdef';
const calls = [];
let release = null;

const server = createAiMcpServer({
    preferredPort: 18977,
    getToken: () => token,
    endpointFile,
    endpointCheckMs: 50,
    version: '9.9.9',
    loadCatalog: () => import(catalogUrl),
    dispatch: async (call) => {
        calls.push(call);
        if (call.name === 'close_file' && call.args.file === 'f9') {
            return { ok: false, error: { code: 'file_not_found', message: 'No file "f9".' } };
        }
        if (call.name === 'run_python') {
            // Held until the test lets go or the client cancels.
            await new Promise((resolve) => {
                release = resolve;
                call.signal?.addEventListener('abort', resolve, { once: true });
            });
            return { ok: true, result: { stdout: 'hi\n' }, images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }] };
        }
        return { ok: true, result: { echo: call.name, args: call.args, client: call.client } };
    },
});

let failures = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`ok   ${name}`);
    } catch (error) {
        failures += 1;
        console.error(`FAIL ${name}\n     ${error?.stack || error}`);
    }
}

const status = await server.start();
const url = status.url;

await test('the server listens on the loopback only, on a port of its own', async () => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.ok(status.running);
});

await test('the endpoint file says where, with the token, for the user alone', async () => {
    const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
    assert.equal(endpoint.url, url);
    assert.equal(endpoint.token, token);
    assert.equal(endpoint.pid, process.pid);
    if (process.platform !== 'win32') assert.equal(fs.statSync(endpointFile).mode & 0o777, 0o600);
});

await test('Host and Origin checks (DNS rebinding)', async () => {
    const port = Number(new URL(url).port);
    assert.ok(hostIsLoopback(`127.0.0.1:${port}`, port));
    assert.ok(hostIsLoopback(`localhost:${port}`, port));
    assert.ok(!hostIsLoopback(`evil.example:${port}`, port));
    assert.ok(!hostIsLoopback(`127.0.0.1:${port + 1}`, port));
    assert.ok(originIsLoopback(undefined));
    assert.ok(originIsLoopback('http://localhost:3000'));
    assert.ok(!originIsLoopback('https://evil.example'));
});

const rawPost = (headers = {}, body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
});

await test('no token, or a wrong one: 401', async () => {
    assert.equal((await rawPost()).status, 401);
    assert.equal((await rawPost({ authorization: 'Bearer nope' })).status, 401);
});

await test('a foreign Origin: 403, even with the token', async () => {
    const response = await rawPost({ authorization: `Bearer ${token}`, origin: 'https://evil.example' });
    assert.equal(response.status, 403);
});

await test('GET (no server stream: stateless): 405', async () => {
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 405);
});

const client = new Client({ name: 'test-client', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
}));

await test('tools/list answers the catalog, schemas and annotations included', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), catalog.COMMAND_NAMES);
    const close = tools.find(tool => tool.name === 'close_file');
    assert.equal(close.annotations.destructiveHint, true);
    const state = tools.find(tool => tool.name === 'get_state');
    assert.equal(state.annotations.readOnlyHint, true);
    assert.equal(state.inputSchema.type, 'object');
});

await test('tools/call goes to the page, named by the client, and its answer comes back', async () => {
    const answer = await client.callTool({ name: 'get_state', arguments: { detail: 'brief' } });
    assert.ok(!answer.isError);
    assert.deepEqual(answer.structuredContent, { echo: 'get_state', args: { detail: 'brief' }, client: 'test-client' });
    assert.equal(answer.content[0].type, 'text');
    assert.equal(calls.at(-1).client, 'test-client');
});

await test('an error of a command is a tool error (isError), not a protocol error', async () => {
    const answer = await client.callTool({ name: 'close_file', arguments: { file: 'f9' } });
    assert.equal(answer.isError, true);
    assert.equal(answer.structuredContent.error.code, 'file_not_found');
    assert.match(answer.content[0].text, /file_not_found/);
});

await test('an unknown tool is refused before the page sees it', async () => {
    const before = calls.length;
    const answer = await client.callTool({ name: 'delete_everything', arguments: {} });
    assert.equal(answer.isError, true);
    assert.equal(calls.length, before);
});

await test('images (Python figures) travel as image content', async () => {
    const pending = client.callTool({ name: 'run_python', arguments: { code: 'print("hi")' } });
    while (!release) await new Promise(resolve => setTimeout(resolve, 10));
    release();
    const answer = await pending;
    assert.equal(answer.content[1].type, 'image');
    assert.equal(answer.content[1].mimeType, 'image/png');
    release = null;
});

await test('a client that cancels aborts the page\'s work', async () => {
    const controller = new AbortController();
    const pending = client.callTool({ name: 'run_python', arguments: { code: 'while True: pass' } }, undefined, { signal: controller.signal });
    while (!release) await new Promise(resolve => setTimeout(resolve, 10));
    const call = calls.at(-1);
    controller.abort();
    await assert.rejects(pending);
    for (let i = 0; i < 100 && !call.signal.aborted; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(call.signal.aborted, true);
    release = null;
});

await test('the status lists the connection that called', async () => {
    const connections = server.status().connections;
    assert.ok(connections.some(entry => entry.client === 'test-client' && entry.calls > 0));
});

await client.close();

// ─── The stdio bridge ───────────────────────────────────────────────────────

function startBridge(endpoint) {
    const child = spawn(process.execPath, [path.join(root, 'electron', 'mcp-stdio-bridge.cjs'), '--endpoint', endpoint], {
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buffer = '';
    const waiting = new Map();
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            if (!line.trim()) continue;
            const message = JSON.parse(line);
            waiting.get(message.id)?.(message);
            waiting.delete(message.id);
        }
    });
    let seq = 0;
    const request = (method, params) => new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 10000);
        waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    return { child, request, notify, stop: () => child.stdin.end() };
}

await test('bridge: initialize, tools/list and tools/call over stdio', async () => {
    const bridge = startBridge(endpointFile);
    try {
        const init = await bridge.request('initialize', {
            protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', title: 'Claude', version: '1' },
        });
        assert.equal(init.result.protocolVersion, '2025-06-18');
        assert.equal(init.result.serverInfo.name, 'time-series-explorer');
        assert.equal(init.result.serverInfo.version, '9.9.9');
        bridge.notify('notifications/initialized');
        const list = await bridge.request('tools/list', {});
        assert.deepEqual(list.result.tools.map(tool => tool.name), catalog.COMMAND_NAMES);
        const call = await bridge.request('tools/call', { name: 'add_signal', arguments: { plot: 'active', signals: [{ name: 'x' }] } });
        assert.ok(!call.result.isError);
        assert.equal(call.result.structuredContent.echo, 'add_signal');
        // The bridge names the client and its own connection.
        assert.equal(calls.at(-1).client, 'Claude');
        assert.match(calls.at(-1).connection, /^[0-9a-f-]{36}$/);
        assert.equal((await bridge.request('ping')).result && true, true);
        assert.equal((await bridge.request('resources/list', {})).error.code, -32601);
    } finally {
        bridge.stop();
    }
});

await test('two copies of the app: when the other one closes, this one is reachable again', async () => {
    const waitFor = async (check, what) => {
        for (let i = 0; i < 100; i++) {
            if (check()) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.fail(what);
    };
    const pid = () => { try { return JSON.parse(fs.readFileSync(endpointFile, 'utf8')).pid; } catch (_) { return 0; } };
    // The other copy, still open: its file is left alone.
    fs.writeFileSync(endpointFile, JSON.stringify({ url: 'http://127.0.0.1:1/mcp', token, pid: process.ppid }));
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(pid(), process.ppid);
    // It closed and took the file with it.
    fs.rmSync(endpointFile);
    await waitFor(() => pid() === process.pid, 'the file was not written again');
    assert.equal(JSON.parse(fs.readFileSync(endpointFile, 'utf8')).url, url);
    // It was killed and left the file behind.
    const ended = spawnSync(process.execPath, ['-e', '']).pid;
    fs.writeFileSync(endpointFile, JSON.stringify({ url: 'http://127.0.0.1:1/mcp', token, pid: ended }));
    await waitFor(() => pid() === process.pid, 'the file of an ended copy stayed');
});

await server.stop();
// The check must not bring it back.
await new Promise(resolve => setTimeout(resolve, 150));

await test('stopping removes the endpoint file', async () => {
    assert.equal(fs.existsSync(endpointFile), false);
});

await test('bridge: with the app not running, the tools are listed and a call says so', async () => {
    const bridge = startBridge(endpointFile);
    try {
        const init = await bridge.request('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
        assert.equal(init.result.protocolVersion, '2025-11-25');
        const list = await bridge.request('tools/list', {});
        assert.equal(list.result.tools.length, catalog.COMMAND_NAMES.length);
        const call = await bridge.request('tools/call', { name: 'get_state', arguments: {} });
        assert.equal(call.result.isError, true);
        assert.equal(call.result.structuredContent.error.code, 'app_not_running');
    } finally {
        bridge.stop();
    }
});

fs.rmSync(dir, { recursive: true, force: true });
if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
}
console.log('\nAI MCP server tests passed.');
